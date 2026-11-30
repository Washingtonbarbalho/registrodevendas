import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adjustmentPreviewToken, allocateCancellationCents, buildSaleAdjustment, cancellationFingerprint, quoteExchangeDifference } from '../sale-adjustments/core.js';
import { saveSaleAdjustment } from '../sale-adjustments/store.js';
import { applyInstallmentPayment, applySelectedInstallmentsPayment, fromCents, buildFinancialLedger, buildSalePaymentEvents, getRealizedSalesProfit, getSaleOriginalValues,
  getSalesAccrualSummary, projectSalesAsOf, reverseInstallmentPayment, splitMoney, sumMoney, summarizeFinancialLedger, toCents } from '../financial-core-v70.js';
import { adjustSaleCommission, portfolio, readBook } from '../commissions/core.js';
import { buildReport, buildProductAbcClassification } from '../reports-engine-v73.js';

const day = '2026-11-30', at = day + 'T18:00:00.000Z';
const line = (id, value, quantity = 1, cost = value / 2) => ({ productId: id, productName: 'Produto ' + id, quantity,
  unitPrice: value / quantity, unitCost: cost / quantity, unitDiscount: 0, price: value, cost });
const fixture = (extra = {}) => ({ id: 'sale-test', saleType: 'prazo', customerId: 'c', customerName: 'Cliente de teste', saleDate: '2026-01-10',
  status: 'active', productsTotal: 300, totalPrice: 300, totalCost: 150, totalDiscount: 0, entryAmount: 100,
  items: [line('a', 100), line('b', 100), line('c', 100)],
  installments: splitMoney(200, 3).map((amount, index) => ({ number: index + 1, dueDate: `2026-12-${10 + index}`,
    amount, originalAmount: amount, paid: false, history: [] })), ...extra });
const request = (extra = {}) => ({ id: 'adjust-test', mode: 'partial', purpose: 'refund', date: day, at,
  reason: 'Produto devolvido pelo cliente', selections: [{ index: 0, quantity: 1 }], ...extra });
const apply = (sale, options = {}, settings = {}) => {
  const original = structuredClone(sale), plan = buildSaleAdjustment(sale, request(options), settings);
  assert.deepEqual(sale, original, 'O cálculo da prévia não pode modificar a venda.');
  return { ...plan, sale: { ...sale, ...plan.update } };
};
const cash = sale => summarizeFinancialLedger(buildFinancialLedger({ sales: [sale] }), '', day).balance;
const accrued = sale => getSalesAccrualSummary([sale], '', day);
const open = sale => sumMoney((sale.installments || []).filter(item => !item.paid), item => item.amount);

let result = apply(fixture());
assert.equal(result.sale.entryAmount, 100); assert.equal(result.pendingAfter, 100); assert.equal(result.sale.totalPrice, 200);
assert.equal(result.event.customerRefundAmount, 0); assert.equal(cash(result.sale), 100);
assert.equal(sumMoney(result.installmentChanges, item => item.reduction), 100);
assert.equal(getSaleOriginalValues(result.sale).totalPrice, 300);
assert.equal(accrued(result.sale).gross, 200); assert.equal(accrued(result.sale).cost, 100);
assert.equal(getSalesAccrualSummary([result.sale], '2026-01-01', '2026-01-31').gross, 300, 'O faturamento anterior permanece registrado no mês original.');
assert.equal(getSalesAccrualSummary([result.sale], day, day).gross, -100);
assert.equal(open(projectSalesAsOf([result.sale], '2026-10-31')[0]), 200, 'A carteira anterior ao cancelamento mantém as parcelas originais.');
assert.equal(open(projectSalesAsOf([result.sale], day)[0]), 100);
assert.equal(getRealizedSalesProfit([result.sale], '', day), 0);

const noEntry = fixture({ entryAmount: 0, installments: [100,100,100].map((amount, index) => ({ number: index + 1, amount, originalAmount: amount, paid: false, dueDate: '2026-12-10', history: [] })) });
result = apply(noEntry); assert.equal(open(result.sale), 200); assert.equal(result.event.customerRefundAmount, 0);

const paid = fixture({ entryAmount: 50, totalPrice: 350, productsTotal: 350, totalCost: 175,
  items: [line('a', 250), line('b', 100)], installments: [
    { number: 1, amount: 0, originalAmount: 100, paid: true, paidAt: '2026-02-10', dueDate: '2026-02-10' },
    { number: 2, amount: 50, originalAmount: 100, paid: false, dueDate: '2026-12-10', history: [{ amount: 50, type: 'partial', date: '2026-03-10' }] },
    { number: 3, amount: 100, originalAmount: 100, paid: false, dueDate: '2026-12-20', history: [] }
  ] });
result = apply(paid);
assert.equal(result.event.customerRefundAmount, 100, 'O excedente depois de quitar o saldo aberto volta para o cliente.');
assert.equal(open(result.sale), 0); assert.equal(result.sale.entryAmount, 50);
assert.deepEqual(result.sale.installments[0], paid.installments[0]);
assert.deepEqual(result.sale.installments[1].history, paid.installments[1].history);
assert.equal(sumMoney(buildSalePaymentEvents(result.sale), item => item.amount), 200, 'Nenhum cancelamento é registrado como um novo pagamento.');
assert.equal(cash(result.sale), 100); assert.equal(result.sale.totalPrice, 100);
assert.equal(result.sale.installments[2].paidAt, null, 'Uma parcela zerada pelo cancelamento não recebe data fictícia de pagamento.');
const paidAll = fixture({ entryAmount: 300, installments: [] });
result = apply(paidAll); assert.equal(result.event.customerRefundAmount, 100); assert.equal(cash(result.sale), 200);

const interest = fixture({ totalPrice: 320, installmentInterest: { value: 20, baseAmount: 200, percent: 10, applied: true },
  installments: [{ amount: 220, originalAmount: 220, paid: false, dueDate: '2026-12-30', history: [] }] });
result = apply(interest); assert.equal(result.sale.totalPrice, 210); assert.equal(open(result.sale), 110);
assert.equal(result.sale.installmentInterest.value, 10); assert.equal(result.sale.entryAmount, 100);

const discounted = fixture({ totalPrice: 270, productsTotal: 270, items: [{ ...line('a', 90, 1, 50), unitDiscount: 10 }, line('b', 90, 1, 50), line('c', 90, 1, 50)],
  totalDiscount: 10, installments: [{ amount: 170, originalAmount: 170, paid: false, history: [], dueDate: '2026-12-30' }] });
result = apply(discounted); assert.equal(result.event.canceledContractValue, 90); assert.equal(result.sale.totalDiscount, 0);

const direct = fixture({ saleType: 'direct', paymentMethod: 'money', status: 'completed', entryAmount: 0, netReceived: 300, installments: [] });
for (const method of ['money','pix','debit','credit']) {
  result = apply({ ...direct, paymentMethod: method });
  assert.equal(result.event.customerRefundAmount, 100); assert.equal(result.sale.netReceived, 200); assert.equal(cash(result.sale), 200);
}
result = apply({ ...direct, netReceived: 285, feeConfig: { type: 'sem_juros', value: 15, storeAbsorbedFeeValue: 15 } });
assert.equal(result.event.customerRefundAmount, 100); assert.equal(result.event.storeImpactAmount, 95); assert.equal(cash(result.sale), 190);
result = apply({ ...direct, totalPrice: 315, netReceived: 300, paymentMethod: 'credit', feeConfig: { type: 'com_juros', value: 15 } });
assert.equal(result.event.customerRefundAmount, 105); assert.equal(cash(result.sale), 200);

const exchange = { purpose: 'exchange', replacements: [line('new', 150)], differencePayment: { method: 'money' } };
// O formulário de troca envia preço e custo unitários, e não totais digitados pelo operador.
exchange.replacements = [{ productId: 'new', productName: 'Produto novo', quantity: 1, unitPrice: 150, unitCost: 60 }];
result = apply(fixture(), exchange);
assert.equal(result.sale.totalPrice, 350); assert.equal(open(result.sale), 200); assert.equal(result.sale.entryAmount, 100);
assert.equal(result.sale.additionalReceipts[0].amount, 50); assert.equal(cash(result.sale), 150);
assert.equal(accrued(result.sale).gross, 350); assert.equal(accrued(result.sale).net, 350); assert.equal(accrued(result.sale).cost, 160);
assert.equal(getRealizedSalesProfit([result.sale], '', day), 0);
assert.deepEqual(result.stockChanges, [{ productId: 'a', quantity: 1 }, { productId: 'new', quantity: -1 }]);
assert.equal(getSalesAccrualSummary([result.sale], '2026-01-01', '2026-01-31').gross, 300);
const productDirectory = ['a','b','c','new'].map(id => ({ id, name: 'Produto ' + id, quantity: 5, costPrice: 50 }));
const abc = buildProductAbcClassification({ sales: [result.sale], products: productDirectory, startDate: '2026-01-01', endDate: day });
assert.equal(abc.find(item => item.product.id === 'a').unitsSold, 0); assert.equal(abc.find(item => item.product.id === 'new').unitsSold, 1);
assert.equal(sumMoney(abc, item => item.revenue), 350, 'Os produtos recebidos e entregues na troca devem conciliar com a receita.');
const report = buildReport({ reportId: 'products', sales: [result.sale], products: productDirectory, startDate: '2026-01-01', endDate: day });
assert.ok(report.rows.some(row => row.includes('Produto novo')));

result = apply(fixture(), { ...exchange, replacements: [{ productId: 'new', quantity: 1, unitPrice: 100, unitCost: 40 }] });
assert.equal(result.sale.totalPrice, 300); assert.equal(open(result.sale), 200); assert.equal(cash(result.sale), 100);
assert.equal(result.event.canceledContractValue, 0); assert.equal(result.sale.additionalReceipts, undefined);
result = apply(fixture(), { ...exchange, replacements: [{ productId: 'new', quantity: 1, unitPrice: 50, unitCost: 20 }] });
assert.equal(result.sale.totalPrice, 250); assert.equal(open(result.sale), 150); assert.equal(result.event.customerRefundAmount, 0);
result = apply(paidAll, { ...exchange, replacements: [{ productId: 'new', quantity: 1, unitPrice: 50, unitCost: 20 }] });
assert.equal(result.event.customerRefundAmount, 50); assert.equal(cash(result.sale), 250);

const financed = { method: 'prazo', installments: 2, frequency: 'monthly', firstDueDate: '2026-12-30' };
result = apply(direct, { ...exchange, differencePayment: financed });
assert.equal(result.sale.saleType, 'prazo'); assert.equal(result.sale.entryAmount, 300); assert.equal(open(result.sale), 50);
assert.deepEqual(result.sale.installments.map(item => item.amount), [25,25]); assert.equal(cash(result.sale), 300);
assert.equal(getSaleOriginalValues(result.sale).saleType, 'direct');
assert.equal(projectSalesAsOf([result.sale], '2026-10-31')[0].saleType, 'direct');
assert.equal(projectSalesAsOf([result.sale], '2026-10-31')[0].installments.length, 0);
assert.equal(accrued(result.sale).gross, 350); assert.equal(getRealizedSalesProfit([result.sale], '', day), 140);
let changed = result.sale;
result = apply(changed, { id: 'full-after-exchange', mode: 'total' });
assert.equal(result.event.customerRefundAmount, 300); assert.equal(open(result.sale), 0); assert.equal(cash(result.sale), 0);
assert.equal(accrued(result.sale).gross, 0); assert.equal(getRealizedSalesProfit([result.sale], '', day), 0);
assert.equal(getSaleOriginalValues(result.sale).totalPrice, 300);

const card = quoteExchangeDifference(100, { method: 'credit', installments: 1, feeType: 'com_juros' }, { card: { presencial: { credito: { visa_master: [0, 5] } } } }, day);
assert.equal(card.charged, 105.26); assert.equal(card.net, 100); assert.equal(card.fee, 5.26);
for (const method of ['money','pix','debit','credit']) {
  result = apply(fixture(), { ...exchange, differencePayment: { method } });
  assert.equal(result.sale.entryAmount, 100); assert.equal(open(result.sale), 200);
  assert.equal(toCents(cash(result.sale)), 10000 + toCents(result.quote.net));
}

const feesReport = buildReport({ reportId: 'card-fees', sales: [result.sale], products: productDirectory, startDate: day, endDate: day });
assert.ok(feesReport.rows.some(row => row.some(value => String(value).includes('diferença de troca'))));
assert.equal(feesReport.metrics.find(metric => metric.label === 'Taxas da administradora').value, result.quote.fee);

const grouped = applySelectedInstallmentsPayment(noEntry.installments, [0,1], 50, '2026-10-01', '2026-10-01T12:00:00Z');
const groupedSale = { ...noEntry, installments: grouped.installments, totalPrice: 250, settlementDiscountTotal: 50 };
const groupedReturn = apply(groupedSale).sale;
const groupedReverse = reverseInstallmentPayment(groupedReturn.installments, 0, 0, grouped.historyItems[0].historyItem.timestamp,
  { discountCap: groupedReturn.settlementDiscountTotal });
assert.equal(groupedReverse.reversedDiscount, 33.33);
assert.equal(groupedReverse.remainingBalance, 200, 'O estorno não pode recolocar na venda o desconto correspondente ao produto já cancelado.');
const freeItem = apply(fixture({ totalCost: 150, items: [line('a', 0, 1, 20), line('b', 100, 1, 50), line('c', 200, 1, 80)] })).sale;
assert.equal(freeItem.totalPrice, 300); assert.equal(freeItem.totalCost, 130);
assert.equal(freeItem.cancellations[0].customerRefundAmount, 0);

const partialReceipt = applyInstallmentPayment(noEntry.installments, 0, 60, '2026-10-01', '2026-10-01T12:00:00Z');
result = apply({ ...noEntry, installments: partialReceipt.installments });
const reverse = reverseInstallmentPayment(result.sale.installments, 0, 0, partialReceipt.historyItem.timestamp);
assert.equal(reverse.remainingBalance, 200, 'Estornar um pagamento preserva o abatimento do produto cancelado.');

for (let sample = 1; sample <= 180; sample += 1) {
  const value = sample * 17 + 1, weights = [sample, sample + 3, sample * 7];
  const allocation = allocateCancellationCents(value, weights);
  assert.equal(allocation.reduce((a,b) => a+b,0), value); assert.ok(allocation.every(Number.isSafeInteger));
  const tiny = fixture({ totalPrice: sample / 100 + 0.03, productsTotal: sample / 100 + 0.03, totalCost: 0, entryAmount: 0,
    items: [line('a', sample / 100, 1, 0), line('b', 0.03, 1, 0)],
    installments: splitMoney(sample / 100 + 0.03, 3).map(amount => ({ amount, originalAmount: amount, paid: amount === 0, dueDate: '2026-12-30', history: [] })) });
  const adjusted = apply(tiny).sale;
  assert.equal(toCents(adjusted.totalPrice), 3); assert.equal(toCents(open(adjusted)), 3); assert.equal(toCents(accrued(adjusted).gross), 3);
}
assert.throws(() => apply(fixture(), { selections: [{ index: 0, quantity: 2 }] }), /quantidade/);
assert.throws(() => apply(fixture(), { selections: [{ index: 0, quantity: 0.5 }] }), /quantidade/);
assert.throws(() => apply(fixture(), { selections: [{ index: 0, quantity: 1 }, { index: 0, quantity: 1 }] }), /duas vezes/);
assert.throws(() => apply(fixture(), { expectedFingerprint: 'desatualizada' }), /atualizada/);
assert.throws(() => quoteExchangeDifference(10, { ...financed, firstDueDate: '2026-02-30' }, {}, day), /vencimento/);

const stamp = { date: day, at, actor: 'tester', by: 'Teste' };
const commission = { sellerId: 'seller', sellerName: 'Vendedor', expenseCents: 0,
  grants: [{ id: 'g', mode: 'fixed', units: 3000, amount: 3000, base: 30000, kind: 'sale', reason: 'Comissão', date: '2026-01-10', at }], history: [] };
let prior = { ...direct, commission };
result = apply(prior);
const book = readBook({ payouts: [{ id: 'p', date: day, at, cash: 3000, lines: [{ grantId: 'g', amount: 3000 }], offsets: [] }] });
result.sale.commission = adjustSaleCommission(prior, result.sale, book, stamp, result.event);
let position = portfolio([result.sale], book).rows[0];
assert.equal(position.amount, 2000); assert.equal(position.paid, 3000); assert.equal(position.recoverable, 1000);
assert.equal(position.available, 0);

// Exercita a função real de persistência com transações e falhas simuladas.
function harness(sale = fixture()) {
  const records = new Map([['sale', structuredClone(sale)], ['profile', { approved: true, paymentSettings: {}, financialData: {} }],
    ['customer:c', { name: 'Cliente de teste', creditEnabled: true, creditLimit: 10000 }],
    ...['a','b','c','new'].map(id => ['product:' + id, { name: 'Produto ' + id, quantity: 5, salePrice: id === 'new' ? 150 : 100, costPrice: id === 'new' ? 60 : 50 }])]);
  let fail = false;
  const env = { db: {}, sales: [sale], profileRef: 'profile', saleRef: () => 'sale', productRef: id => 'product:' + id,
    customerRef: id => 'customer:' + id, serverTimestamp: () => 'SERVER', stamp: () => stamp,
    runTransaction: async (_db, callback) => {
      const staged = [];
      const value = await callback({ get: async key => { assert.equal(staged.length, 0, 'Todas as leituras precedem as escritas.');
        return { exists: () => records.has(key), data: () => structuredClone(records.get(key)) }; },
      update: (key, patch) => staged.push([key, structuredClone(patch)]) });
      if (fail) throw new Error('Falha no commit');
      staged.forEach(([key, patch]) => records.set(key, { ...records.get(key), ...patch }));
      return value;
    } };
  return { records, env, get: () => records.get('sale'), fail: value => { fail = value; } };
}
let test = harness();
let cmd = request({ saleId: 'sale-test', ...exchange, expectedFingerprint: cancellationFingerprint(test.get()) });
cmd.expectedPreview = adjustmentPreviewToken(buildSaleAdjustment(test.get(), cmd));
await saveSaleAdjustment(test.env, cmd);
assert.equal(test.get().totalPrice, 350); assert.equal(test.records.get('product:a').quantity, 6); assert.equal(test.records.get('product:new').quantity, 4);
let saved = structuredClone([...test.records]);
await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /atualizada|registrado/); assert.deepEqual([...test.records], saved);
test = harness(); cmd = request({ saleId: 'sale-test', ...exchange }); saved = structuredClone([...test.records]);
test.fail(true); await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /commit/); assert.deepEqual([...test.records], saved);
test = harness(); test.records.get('product:new').quantity = 0; saved = structuredClone([...test.records]);
await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /estoque insuficiente/); assert.deepEqual([...test.records], saved);
test = harness(); test.records.get('profile').approved = false; saved = structuredClone([...test.records]);
await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /revogado/); assert.deepEqual([...test.records], saved);
test = harness(); test.records.delete('product:a'); saved = structuredClone([...test.records]);
await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /não foi encontrado/); assert.deepEqual([...test.records], saved);
test = harness(); cmd = request({ saleId: 'sale-test', ...exchange, differencePayment: financed });
await saveSaleAdjustment(test.env, cmd); assert.equal(open(test.get()), 250); assert.equal(test.get().entryAmount, 100);
test = harness(); test.records.get('customer:c').creditLimit = 0; saved = structuredClone([...test.records]);
await assert.rejects(() => saveSaleAdjustment(test.env, cmd), /liberação manual/); assert.deepEqual([...test.records], saved);
await saveSaleAdjustment(test.env, { ...cmd, manualCreditReason: 'Exceção analisada pelo responsável' });
assert.equal(test.get().cancellations[0].creditAnalysis.approvedBySystem, false);

// O handler real impede um segundo estorno de dinheiro já devolvido no cancelamento.
const allGrouped = applySelectedInstallmentsPayment(noEntry.installments, [0,1,2], 30, '2026-10-01', '2026-10-01T12:00:00Z');
const refundedAfterDiscount = apply({ ...noEntry, installments: allGrouped.installments, totalPrice: 270, settlementDiscountTotal: 30 }).sale;
test = harness(refundedAfterDiscount); saved = structuredClone([...test.records]);
const runtime = readFileSync(new URL('../app-runtime-v75.js', import.meta.url), 'utf8');
const reversalSource = runtime.slice(runtime.indexOf('    const handleDeletePayment ='), runtime.indexOf('    const handlePayFromList ='));
const notices = [];
const dependencies = { ...test.env, user: { uid: 'test' }, APP_ID: 'test', doc: () => 'sale',
  deletePaymentModal: { saleId: 'sale-test', instIndex: 0, histIndex: 0, historyItem: allGrouped.historyItems[0].historyItem },
  reverseInstallmentPayment, buildSalePaymentEvents, sumMoney, fromCents, toCents, setDeletePaymentModal() {},
  console: { error() {} }, alert: text => notices.push(text) };
await Function(...Object.keys(dependencies), reversalSource + '\nreturn handleDeletePayment();')(...Object.values(dependencies));
assert.ok(notices.some(text => text.includes('duplicaria'))); assert.deepEqual([...test.records], saved);

const modal = readFileSync(new URL('../sale-adjustments/modal.js', import.meta.url), 'utf8');
assert.ok(modal.includes('submitting.current')); assert.ok(modal.includes('expectedFingerprint'));
assert.ok(modal.includes('Transferências, pagamentos e estornos no cartão devem ser feitos no banco ou na operadora.'));
console.log('Cancelamento parcial e trocas validados: entrada preservada, excedente devolvido, cinco formas de pagamento, centavos, histórico, comissões e transação atômica.');
