import { adjustmentPreviewToken, buildSaleAdjustment } from './core.js?v=116';
import { adjustSaleCommission, readBook } from '../commissions/core.js?v=116';
import { analyzeCustomerCredit } from '../utils.js?v=116';
import { toCents } from '../financial-core-v70.js?v=116';
import { evaluateTermEntryRules } from '../payment-settings.js?v=116';

const requireThat = (value, message) => { if (!value) throw new Error(message); };

// Venda e estoque são gravados juntos. Uma falha ou uma disputa não deixa metade da troca gravada.
export async function saveSaleAdjustment(env, request) {
  return env.runTransaction(env.db, async transaction => {
    const reference = env.saleRef(request.saleId);
    const snapshot = await transaction.get(reference);
    requireThat(snapshot.exists() && snapshot.data().deleted !== true, 'A venda não foi encontrada.');
    const sale = { ...snapshot.data(), id: request.saleId };
    const profile = await transaction.get(env.profileRef);
    requireThat(profile.exists(), 'O cadastro da loja não foi encontrado.');
    requireThat(profile.data().approved === true && !['blocked', 'deleted'].includes(profile.data().status),
      'O acesso à loja foi revogado. Nenhum ajuste foi gravado.');
    const settings = profile.data().paymentSettings || {};
    const selectedIds = (sale.items || []).filter((item, index) => Number(item.quantity) > 0 && (request.mode === 'total'
      || request.selections?.some(selection => selection.index === index))).map(item => item.productId).filter(Boolean);
    const ids = [...new Set([...selectedIds, ...(request.replacements || []).map(item => item.productId)])];
    const references = ids.map(id => env.productRef(id));
    const snapshots = await Promise.all(references.map(ref => transaction.get(ref)));
    const products = new Map(snapshots.map((document, index) => {
      requireThat(document.exists(), 'Um produto não foi encontrado. Nenhum ajuste foi gravado.');
      return [ids[index], { ...document.data(), id: ids[index] }];
    }));
    const replacements = (request.replacements || []).map(item => {
      const product = products.get(item.productId);
      return { ...item, productName: product.name || item.productName || 'Produto', productCode: product.code || '', unitCost: product.costPrice ?? 0 };
    });
    const plan = buildSaleAdjustment(sale, { ...request, replacements }, settings);
    requireThat(!request.expectedPreview || adjustmentPreviewToken(plan) === request.expectedPreview,
      'Os valores ou as taxas foram atualizados. Confira a prévia novamente antes de confirmar.');
    for (const change of plan.stockChanges) {
      const product = products.get(change.productId), quantity = Number(product?.quantity);
      requireThat(Number.isSafeInteger(quantity) && quantity >= 0, 'O estoque de um produto está inválido. Nenhum ajuste foi gravado.');
      requireThat(Number.isSafeInteger(quantity + change.quantity) && quantity + change.quantity >= 0,
        (product.name || 'Produto') + ': estoque insuficiente para esta troca. Nenhum ajuste foi gravado.');
    }
    if (plan.quote.method === 'prazo' && toCents(plan.quote.charged) > 0) {
      const customerId = sale.customerId || request.creditCustomerId;
      requireThat(customerId, 'Selecione o cliente que assumirá o crediário da diferença.');
      const customerSnapshot = await transaction.get(env.customerRef(customerId));
      requireThat(customerSnapshot.exists(), 'O cliente do crediário não foi encontrado.');
      const customer = { ...customerSnapshot.data(), id: customerId };
      const analysis = analyzeCustomerCredit(customer, plan.quote.charged,
        [...(env.sales || []).filter(item => item.id !== sale.id), sale]);
      const entryRule = evaluateTermEntryRules({ settings, customer, sales: env.sales || [], entryAmount: 0,
        totalCost: Math.max(0, toCents(plan.update.totalCost) - toCents(sale.totalCost)) / 100 });
      requireThat(analysis.approved && entryRule.approved || request.manualCreditReason?.trim(),
        (analysis.reason || entryRule.reasons?.join(' ') || 'Crédito não aprovado.') + ' Informe o motivo da liberação manual ou escolha receber a diferença à vista.');
      plan.update.customerId = customer.id; plan.update.customerName = customer.name;
      plan.update.customerPhone = customer.phone || ''; plan.update.anonymousSale = false;
      plan.event.creditAnalysis = { approvedBySystem: analysis.approved && entryRule.approved,
        manualApprovalReason: request.manualCreditReason?.trim() || '', reason: analysis.reason || '', entryRule };
    }
    if (sale.commission) plan.update.commission = adjustSaleCommission(sale, { ...sale, ...plan.update },
      readBook(profile.data().financialData?.commissionBook), env.stamp(request.date, request.at), plan.event);
    plan.update.financialUpdatedAt = env.serverTimestamp();
    if (plan.update.status === 'canceled') plan.update.canceledAt = env.serverTimestamp();
    transaction.update(reference, plan.update);
    plan.stockChanges.forEach(change => transaction.update(env.productRef(change.productId), {
      quantity: Number(products.get(change.productId).quantity) + change.quantity, inventoryUpdatedAt: env.serverTimestamp()
    }));
    return { ...sale, ...plan.update };
  });
}
