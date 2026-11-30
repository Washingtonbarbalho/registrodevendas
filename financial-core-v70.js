const finiteNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export class FinancialCalculationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FinancialCalculationError';
    this.code = code;
    this.details = details;
  }
}

export const toCents = value => {
  const amount = finiteNumber(value);
  const correction = Math.sign(amount || 1) * Number.EPSILON * Math.max(1, Math.abs(amount));
  return Math.round((amount + correction) * 100);
};

export const fromCents = cents => Math.round(finiteNumber(cents)) / 100;
export const money = value => fromCents(toCents(value));
export const sumMoney = (items = [], getter = value => value) => fromCents(
  (Array.isArray(items) ? items : []).reduce((total, item, index) => total + toCents(getter(item, index)), 0)
);

export const splitMoney = (total, count) => {
  const installments = Math.min(24, Math.max(1, parseInt(count, 10) || 1));
  const cents = Math.max(0, toCents(total));
  const base = Math.floor(cents / installments);
  const remainder = cents - base * installments;
  return Array.from({ length: installments }, (_, index) => fromCents(base + (index < remainder ? 1 : 0)));
};

export const allocateMoney = (total, weights = []) => {
  if (!Array.isArray(weights) || weights.length === 0) return [];
  const cents = toCents(total);
  const direction = cents < 0 ? -1 : 1;
  const absolute = Math.abs(cents);
  const normalized = weights.map(weight => Math.max(0, toCents(weight)));
  const totalWeight = normalized.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight <= 0) return splitMoney(fromCents(absolute), normalized.length).map(value => money(value * direction));

  const allocations = normalized.map((weight, index) => {
    const exact = absolute * weight / totalWeight;
    return { index, cents: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let remaining = absolute - allocations.reduce((sum, allocation) => sum + allocation.cents, 0);
  const ranked = [...allocations].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; remaining > 0; index += 1, remaining -= 1) ranked[index % ranked.length].cents += 1;
  return allocations.map(allocation => fromCents(allocation.cents * direction));
};

export const cleanFinancialDate = value => {
  if (!value) return '';
  if (typeof value?.toDate === 'function') return value.toDate().toISOString().slice(0, 10);
  if (typeof value?.seconds === 'number') return new Date(value.seconds * 1000).toISOString().slice(0, 10);
  return String(value).split('T')[0];
};

export const inFinancialPeriod = (value, startDate, endDate) => {
  const date = cleanFinancialDate(value);
  return !!date && (!startDate || date >= startDate) && (!endDate || date <= endDate);
};

export const isTermSale = sale => sale?.saleType === 'prazo' || !sale?.saleType;

export const getDirectSaleNet = sale => {
  const value = sale?.netReceived;
  if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) return money(value);
  return money(Math.max(0, finiteNumber(sale?.totalPrice) - finiteNumber(sale?.feeConfig?.value)));
};

// Valores atuais na venda; os deltas preservam a apuração e a carteira de datas anteriores.
export const applySaleAdjustmentValues = (sale, events, direction = -1) => {
  const result = { ...sale, items: (sale.items || []).map(item => ({ ...item })) };
  for (const event of events) {
    for (const [key, delta] of Object.entries(event.valueChanges || {})) {
      result[key] = fromCents(toCents(result[key]) + direction * delta);
    }
    for (const [key, changes] of Object.entries(event.nestedChanges || {})) {
      result[key] = { ...(result[key] || {}) };
      for (const [field, delta] of Object.entries(changes)) result[key][field] = fromCents(toCents(result[key][field]) + direction * delta);
      if (key === 'installmentInterest') result[key].applied = toCents(result[key].value) > 0;
    }
    for (const change of event.itemChanges || []) {
      const item = result.items[change.index];
      if (!item) continue;
      item.quantity = Number(item.quantity || 0) + direction * change.quantity;
      item.price = fromCents(toCents(item.price) + direction * change.price);
      item.cost = fromCents(toCents(item.cost) + direction * change.cost);
    }
    if (event.typeChange) {
      result.saleType = direction < 0 ? event.typeChange.before : event.typeChange.after;
      result.paymentMethod = direction < 0 ? event.typeChange.paymentMethodBefore : 'mixed';
    }
  }
  return result;
};

export const getSaleOriginalValues = sale => {
  if (!sale?.saleAdjustmentsVersion || sale.__valuesAtOrigin) return sale;
  const events = (sale.cancellations || []).filter(event => event.version === 116);
  return { ...applySaleAdjustmentValues(sale, [...events].reverse()), __valuesAtOrigin: true };
};

export const getHistoryCashAmount = history => {
  if (!history || history.type === 'abatement') return 0;
  return fromCents(toCents(history.amount) + (history.type === 'full_surplus' ? toCents(history.surplus) : 0));
};

export const getInstallmentFaceAmount = installment => {
  if (finiteNumber(installment?.originalAmount) > 0) return money(installment.originalAmount);
  const remaining = Math.max(0, toCents(installment?.amount));
  const history = Array.isArray(installment?.history) ? installment.history : [];
  const applied = history.reduce((total, item) => total + Math.max(0, toCents(item?.amount)), 0);
  return fromCents(remaining + applied);
};

export const normalizePurchaseInstallments = (movement, totalFallback = 0) => {
  const current = Array.isArray(movement?.financialInstallments) ? movement.financialInstallments : [];
  if (current.length > 0) {
    return current.map((item, index) => ({
      number: parseInt(item?.number, 10) || index + 1,
      dueDate: cleanFinancialDate(item?.dueDate || movement?.paymentDueDate),
      amount: money(item?.amount),
      paid: !!item?.paid,
      paidAt: item?.paidAt ? cleanFinancialDate(item.paidAt) : null,
      paidAtDateTime: item?.paidAtDateTime || ''
    }));
  }
  return [{
    number: 1,
    dueDate: cleanFinancialDate(movement?.paymentDueDate),
    amount: money(totalFallback),
    paid: !!movement?.financialPaid,
    paidAt: movement?.financialPaidAt ? cleanFinancialDate(movement.financialPaidAt) : null,
    paidAtDateTime: movement?.financialPaidAtDateTime || ''
  }];
};

export const calculatePurchaseReturnFinancialSplit = ({
  purchaseAmount = 0,
  paidAmount = 0,
  priorAccountReductions = 0,
  returnAmount = 0
} = {}) => {
  const openLiabilityCents = Math.max(0,
    toCents(purchaseAmount) - toCents(priorAccountReductions) - toCents(paidAmount));
  const returnCents = Math.max(0, toCents(returnAmount));
  const accountReductionCents = Math.min(returnCents, openLiabilityCents);
  return {
    openLiability: fromCents(openLiabilityCents),
    accountReductionAmount: fromCents(accountReductionCents),
    cashRefundAmount: fromCents(returnCents - accountReductionCents)
  };
};

const quantity = value => Math.max(0, parseInt(value, 10) || 0);

export const getPurchaseCancellationEvents = movement => {
  const current = Array.isArray(movement?.financialCancellations) ? movement.financialCancellations : [];
  const unitCost = finiteNumber(movement?.unitCost);
  const events = current.length > 0 ? current : movement?.financialCanceled ? [{
    id: 'legacy-full',
    quantity: quantity(movement.quantity),
    amount: money(quantity(movement.quantity) * unitCost),
    date: cleanFinancialDate(movement.financialCanceledAt),
    createdAt: movement.financialCanceledAtDateTime || '',
    reason: movement.financialCancelReason || 'Compra cancelada',
    hadCashOut: movement.paymentMethod === 'credit' || movement.paymentMethod === 'term' ? !!movement.financialPaid : true
  }] : [];

  return events.map((event, index) => {
    const amount = money(event?.amount ?? quantity(event?.quantity) * unitCost);
    const accountReductionAmount = money(event?.accountReductionAmount ?? (event?.hadCashOut === false ? amount : 0));
    const cashRefundAmount = money(event?.cashRefundAmount ?? (event?.hadCashOut ? amount : 0));
    return {
      ...event,
      id: event?.id || `purchase-return-${index}`,
      quantity: quantity(event?.quantity),
      amount,
      accountReductionAmount,
      cashRefundAmount,
      date: cleanFinancialDate(event?.date || event?.createdAt),
      createdAt: event?.createdAt || ''
    };
  });
};

const makePurchaseItem = (product, movement) => {
  const originalQuantity = quantity(movement?.quantity);
  const unitCost = Math.max(0, finiteNumber(movement?.unitCost));
  const originalAmount = money(originalQuantity * unitCost);
  const events = getPurchaseCancellationEvents(movement);
  return {
    product,
    movement,
    originalQuantity,
    unitCost,
    originalAmount,
    events,
    canceledQuantity: Math.min(originalQuantity, events.reduce((sum, event) => sum + event.quantity, 0)),
    accountReductionAmount: sumMoney(events, event => event.accountReductionAmount),
    cashRefundAmount: sumMoney(events, event => event.cashRefundAmount)
  };
};

const reconcilePurchasePlan = (rawPlan, targetOpenCents) => {
  const plan = rawPlan.map(item => ({ ...item, amount: money(item.amount) }));
  const unpaid = plan.map((item, index) => item.paid ? -1 : index).filter(index => index >= 0);
  if (unpaid.length === 0) return plan;

  let difference = unpaid.reduce((total, index) => total + Math.max(0, toCents(plan[index].amount)), 0) - Math.max(0, targetOpenCents);
  for (let cursor = unpaid.length - 1; cursor >= 0 && difference > 0; cursor -= 1) {
    const index = unpaid[cursor];
    const current = Math.max(0, toCents(plan[index].amount));
    const reduction = Math.min(current, difference);
    plan[index].amount = fromCents(current - reduction);
    difference -= reduction;
  }
  if (difference < 0) {
    const index = unpaid[unpaid.length - 1];
    plan[index].amount = fromCents(toCents(plan[index].amount) - difference);
  }
  return plan;
};

const makePurchaseGroup = group => {
  group.items.sort((a, b) => finiteNumber(a.movement.batchIndex) - finiteNumber(b.movement.batchIndex)
    || String(a.product.name || '').localeCompare(String(b.product.name || ''), 'pt-BR'));
  const first = group.items[0];
  const paymentMethod = first?.movement?.paymentMethod || 'pix';
  const deferred = paymentMethod === 'credit' || paymentMethod === 'term';
  const originalAmount = sumMoney(group.items, item => item.originalAmount);
  const originalCents = Math.max(0, toCents(originalAmount));
  const paymentEntryCents = deferred
    ? Math.min(originalCents, Math.max(0, toCents(first?.movement?.paymentEntryAmount)))
    : 0;
  const paymentEntryAmount = fromCents(paymentEntryCents);
  const financedAmount = fromCents(originalCents - paymentEntryCents);
  const accountReductionAmount = sumMoney(group.items, item => item.accountReductionAmount);
  const adjustedLiability = fromCents(Math.max(0, originalCents - toCents(accountReductionAmount)));
  const rawPlan = deferred ? normalizePurchaseInstallments(first?.movement, financedAmount) : [];
  const installmentPaidAmount = sumMoney(rawPlan.filter(item => item.paid), item => item.amount);
  const paidAmount = fromCents(paymentEntryCents + toCents(installmentPaidAmount));
  const openCents = Math.max(0, toCents(adjustedLiability) - toCents(paidAmount));
  const plan = reconcilePurchasePlan(rawPlan, openCents);
  const fullyCanceled = group.items.length > 0 && group.items.every(item => item.canceledQuantity >= item.originalQuantity);
  return {
    ...group,
    first,
    paymentMethod,
    deferred,
    originalAmount,
    paymentEntryAmount,
    paymentEntryPaidAt: paymentEntryCents > 0
      ? cleanFinancialDate(first?.movement?.paymentEntryPaidAt || first?.movement?.date)
      : '',
    paymentEntryPaidAtDateTime: paymentEntryCents > 0
      ? first?.movement?.paymentEntryPaidAtDateTime || first?.movement?.date || ''
      : '',
    financedAmount,
    accountReductionAmount,
    adjustedLiability,
    installmentPaidAmount,
    paidAmount,
    openTotal: fromCents(openCents),
    plan,
    fullyCanceled,
    partiallyCanceled: !fullyCanceled && group.items.some(item => item.canceledQuantity > 0),
    purchaseDate: cleanFinancialDate(first?.movement?.date),
    purchaseDateTime: first?.movement?.date || '',
    itemCount: group.items.length
  };
};

export const getPurchaseGroups = (products = []) => {
  const groups = new Map();
  for (const product of Array.isArray(products) ? products : []) {
    for (const movement of Array.isArray(product?.movements) ? product.movements : []) {
      if (movement?.type !== 'compra') continue;
      const key = movement.batchId ? `batch:${movement.batchId}` : `single:${product.id}:${movement.id}`;
      if (!groups.has(key)) groups.set(key, { key, batchId: movement.batchId || null, items: [] });
      groups.get(key).items.push(makePurchaseItem(product, movement));
    }
  }
  return [...groups.values()].map(makePurchaseGroup);
};

export const buildSalePaymentEvents = sale => {
  const rows = [];
  if (toCents(sale?.entryAmount) > 0) {
    rows.push({
      id: `sale-entry-${sale.id}`,
      date: cleanFinancialDate(sale.saleDate),
      dateTime: sale.saleDateTime || '',
      amount: money(sale.entryAmount),
      netAmount: money(sale.entryNetAmount ?? sale.entryAmount),
      kind: 'entry',
      installmentIndex: -1,
      sale
    });
  }
  (Array.isArray(sale?.installments) ? sale.installments : []).forEach((installment, installmentIndex) => {
    const history = Array.isArray(installment?.history) ? installment.history : [];
    if (history.length > 0) {
      history.forEach((item, historyIndex) => {
        const amount = getHistoryCashAmount(item);
        const date = cleanFinancialDate(item?.date || item?.timestamp || installment.paidAt);
        if (toCents(amount) <= 0 || !date) return;
        rows.push({
          id: `sale-payment-${sale.id}-${installmentIndex}-${historyIndex}`,
          date,
          dateTime: item?.timestamp || '',
          amount,
          kind: 'installment',
          installmentIndex,
          historyIndex,
          installment,
          history: item,
          sale
        });
      });
    } else if (installment?.paid && installment?.paidAt) {
      const amount = getInstallmentFaceAmount(installment);
      if (toCents(amount) > 0) {
        rows.push({
          id: `sale-paid-${sale.id}-${installmentIndex}`,
          date: cleanFinancialDate(installment.paidAt),
          dateTime: installment.paidAtDateTime || '',
          amount,
          kind: 'installment',
          installmentIndex,
          installment,
          sale
        });
      }
    }
  });
  (sale?.additionalReceipts || []).forEach(receipt => rows.push({
    id: receipt.id, date: cleanFinancialDate(receipt.date), dateTime: receipt.timestamp || '',
    amount: money(receipt.amount), netAmount: money(receipt.netAmount ?? receipt.amount), kind: 'exchange-difference', receipt, sale
  }));
  return rows.sort((a, b) => String(a.date).localeCompare(String(b.date))
    || String(a.dateTime).localeCompare(String(b.dateTime)) || String(a.id).localeCompare(String(b.id)));
};

export const getSaleCancellationEvents = sale => {
  const current = Array.isArray(sale?.cancellations) ? sale.cancellations : [];
  const originalNet = sale?.saleType === 'direct' ? getDirectSaleNet(sale) : money(sale?.totalPrice);
  const legacyCash = sale?.saleType === 'direct' ? originalNet : sumMoney(buildSalePaymentEvents(sale), item => item.amount);
  const events = current.length > 0 ? current : sale?.status === 'canceled' ? [{
    id: `legacy-sale-cancel-${sale.id || 'sale'}`,
    type: 'total',
    date: cleanFinancialDate(sale.lastCancellationAt || sale.canceledAt || sale.saleDate),
    createdAt: '',
    reason: sale.cancelReason || 'Venda cancelada',
    canceledContractValue: money(sale.totalPrice),
    canceledCostAmount: money(sale.totalCost),
    storeImpactAmount: legacyCash,
    customerRefundAmount: legacyCash,
    refundAmount: legacyCash
  }] : [];

  return events.map((event, index) => {
    const eventItems = Array.isArray(event?.items) ? event.items : [];
    const fallbackContract = eventItems.length > 0 ? sumMoney(eventItems, item => item.amount) : money(sale?.totalPrice);
    const canceledContractValue = money(event?.canceledContractValue ?? fallbackContract);
    const originalContract = Math.max(0, toCents(sale?.totalPrice));
    const fraction = originalContract > 0 ? Math.min(1, Math.max(0, toCents(canceledContractValue) / originalContract)) : 1;
    const fallbackCost = eventItems.length > 0 ? sumMoney(eventItems, item => item.canceledCostAmount ?? finiteNumber(item.unitCost) * quantity(item.quantity)) : money(finiteNumber(sale?.totalCost) * fraction);
    const canceledCostAmount = money(event?.canceledCostAmount ?? fallbackCost);
    const fallbackStoreImpact = sale?.saleType === 'direct' ? money(originalNet * fraction) : money(legacyCash * fraction);
    const storeImpactAmount = money(event?.storeImpactAmount ?? event?.refundAmount ?? event?.customerRefundAmount ?? fallbackStoreImpact);
    const customerRefundAmount = money(event?.customerRefundAmount ?? event?.refundAmount ?? storeImpactAmount);
    const canceledNet = sale?.saleType === 'direct' ? storeImpactAmount : canceledContractValue;
    const profitImpactAmount = money(event?.profitImpactAmount ?? fromCents(toCents(canceledNet) - toCents(canceledCostAmount)));
    return {
      ...event,
      id: event?.id || `sale-cancel-${index}`,
      type: event?.type || 'total',
      date: cleanFinancialDate(event?.date || event?.createdAt || sale?.lastCancellationAt || sale?.canceledAt),
      createdAt: event?.createdAt || '',
      canceledContractValue,
      canceledCostAmount,
      storeImpactAmount,
      customerRefundAmount,
      refundAmount: storeImpactAmount,
      profitImpactAmount,
      fraction
    };
  });
};

const paymentLabel = method => ({ money: 'Dinheiro', pix: 'PIX', debit: 'Débito', credit: 'Crédito', term: 'A prazo' }[method] || 'Pagamento');

export const buildFinancialLedger = ({ sales = [], products = [], financialData = {}, purchaseGroups = null } = {}) => {
  const rows = [];
  for (const sale of Array.isArray(sales) ? sales : []) {
    const cancellations = getSaleCancellationEvents(sale);
    const origin = getSaleOriginalValues(sale);
    if (origin?.saleType === 'direct') {
      const amount = getDirectSaleNet(origin);
      const date = cleanFinancialDate(sale?.saleDate);
      if (toCents(amount) > 0 && date) rows.push({
        id: `direct-${sale.id}`, type: 'income', date, dateTime: sale.saleDateTime || '', amount,
        description: `Venda · ${sale.customerName || 'Venda avulsa'}`,
        detail: origin.paymentMethod === 'credit' ? `Cartão de crédito · ${origin.cardInstallments || 1}x` : paymentLabel(origin.paymentMethod),
        source: 'sale', sale
      });
    }
    if (isTermSale(sale) || sale.additionalReceipts?.length) {
      buildSalePaymentEvents(sale).filter(event => origin.saleType !== 'direct' || event.kind !== 'entry').forEach(event => rows.push({
        ...event,
        amount: money(event.netAmount ?? event.amount),
        type: 'income',
        description: event.kind === 'exchange-difference' ? `Diferença de troca · ${sale.customerName || 'Cliente'}` : event.kind === 'entry' ? `Entrada · ${sale.customerName || 'Cliente'}` : `Recebimento · ${sale.customerName || 'Cliente'}`,
        detail: event.kind === 'exchange-difference' ? paymentLabel(event.receipt?.method) : event.kind === 'entry' ? 'Venda a prazo' : `Parcela ${event.installment?.number || event.installmentIndex + 1}`,
        source: 'sale'
      }));
    }
    cancellations.forEach((event, index) => {
      if (toCents(event.storeImpactAmount) <= 0 || !event.date) return;
      rows.push({
        id: `sale-refund-${sale.id}-${event.id || index}`, type: 'expense', date: event.date,
        dateTime: event.createdAt || '', amount: event.storeImpactAmount,
        description: `Estorno de venda · ${sale.customerName || 'Venda avulsa'}`,
        detail: `${event.type === 'exchange' ? 'Diferença devolvida na troca' : event.type === 'partial' ? 'Cancelamento parcial' : 'Cancelamento total'}${event.reason ? ` · ${event.reason}` : ''}`,
        source: 'sale-refund', sale, cancellation: event
      });
    });
  }

  const groups = Array.isArray(purchaseGroups) ? purchaseGroups : getPurchaseGroups(products);
  groups.forEach(group => {
    if (group.deferred) {
      if (toCents(group.paymentEntryAmount) > 0 && group.paymentEntryPaidAt) {
        rows.push({
          id: `stock-${group.key}-entry`, type: 'expense',
          date: group.paymentEntryPaidAt, dateTime: group.paymentEntryPaidAtDateTime || '', amount: group.paymentEntryAmount,
          description: group.batchId ? `Entrada da compra de mercadoria em lote · ${group.itemCount} produtos` : `Entrada da compra de mercadoria · ${group.first.product.name}`,
          detail: `${paymentLabel(group.paymentMethod)} · entrada paga à vista`,
          source: 'stock', product: group.first.product, batchId: group.batchId,
          purchaseGroup: group, purchasePaymentKind: 'entry'
        });
      }
      group.plan.forEach(item => {
        if (!item.paid || toCents(item.amount) <= 0 || !item.paidAt) return;
        rows.push({
          id: `stock-${group.key}-installment-${item.number}`, type: 'expense',
          date: cleanFinancialDate(item.paidAt), dateTime: item.paidAtDateTime || '', amount: money(item.amount),
          description: group.batchId ? `Compra de mercadoria em lote · ${group.itemCount} produtos` : `Compra de mercadoria · ${group.first.product.name}`,
          detail: `${paymentLabel(group.paymentMethod)} · parcela ${item.number}/${group.plan.length}`,
          source: 'stock', product: group.first.product, batchId: group.batchId, purchaseGroup: group, installment: item
        });
      });
    } else if (toCents(group.originalAmount) > 0 && group.purchaseDate) {
      rows.push({
        id: `stock-${group.key}`, type: 'expense', date: group.purchaseDate, dateTime: group.purchaseDateTime,
        amount: group.originalAmount,
        description: group.batchId ? `Compra de mercadoria em lote · ${group.itemCount} produtos` : `Compra de mercadoria · ${group.first.product.name}`,
        detail: paymentLabel(group.paymentMethod), source: 'stock', product: group.first.product,
        batchId: group.batchId, purchaseGroup: group
      });
    }
    group.items.forEach(item => item.events.forEach((event, index) => {
      if (toCents(event.cashRefundAmount) <= 0 || !event.date) return;
      rows.push({
        id: `stock-refund-${item.product.id}-${item.movement.id}-${event.id || index}`,
        type: 'income', date: event.date, dateTime: event.createdAt || '', amount: event.cashRefundAmount,
        description: `Estorno de compra · ${item.product.name}`,
        detail: event.reason || 'Devolução ao fornecedor', source: 'stock-refund',
        product: item.product, batchId: group.batchId, purchaseGroup: group, cancellation: event
      });
    }));
  });

  (Array.isArray(financialData?.entries) ? financialData.entries : []).forEach(item => {
    const date = cleanFinancialDate(item?.date);
    const amount = money(item?.value);
    if (!date || toCents(amount) <= 0) return;
    rows.push({
      id: item.id, type: item.type === 'expense' ? 'expense' : 'income', date,
      dateTime: item.dateTime || item.createdAt || '', amount,
      description: item.description || 'Lançamento manual', detail: item.category || 'Lançamento manual',
      source: 'manual', manual: item
    });
  });
  (Array.isArray(financialData?.accounts) ? financialData.accounts : []).forEach(item => {
    const date = cleanFinancialDate(item?.paidAt);
    const amount = money(item?.value);
    if (!item?.paid || !date || toCents(amount) <= 0) return;
    rows.push({
      id: `manual-account-${item.id}`, type: item.direction === 'receivable' ? 'income' : 'expense',
      date, dateTime: item.paidAtDateTime || '', amount,
      description: item.description || 'Conta manual',
      detail: item.direction === 'receivable' ? 'Conta recebida' : 'Conta paga', source: 'manual-account', manual: item
    });
  });
  return rows;
};

export const summarizeFinancialLedger = (ledger, startDate, endDate) => {
  const rows = (Array.isArray(ledger) ? ledger : []).filter(item => inFinancialPeriod(item?.date, startDate, endDate));
  const income = sumMoney(rows.filter(item => item.type === 'income'), item => item.amount);
  const expense = sumMoney(rows.filter(item => item.type === 'expense'), item => item.amount);
  return { rows, income, expense, balance: fromCents(toCents(income) - toCents(expense)) };
};

export const getSalesAccrualSummary = (sales = [], startDate, endDate) => {
  const origins = [];
  const cancellations = [];
  for (const sale of Array.isArray(sales) ? sales : []) {
    if (inFinancialPeriod(sale?.saleDate, startDate, endDate)) origins.push(getSaleOriginalValues(sale));
    getSaleCancellationEvents(sale).forEach(event => {
      if (inFinancialPeriod(event.date, startDate, endDate)) cancellations.push({ sale, event });
    });
  }
  const originalGross = sumMoney(origins, sale => sale.totalPrice);
  const canceledGross = sumMoney(cancellations, item => item.event.canceledContractValue);
  const originalNet = sumMoney(origins, sale => sale.saleType === 'direct' ? getDirectSaleNet(sale) : sale.totalPrice);
  const canceledNet = sumMoney(cancellations, item => item.event.revenueImpactAmount ?? (item.sale.saleType === 'direct' ? item.event.storeImpactAmount : item.event.canceledContractValue));
  const originalCost = sumMoney(origins, sale => sale.totalCost);
  const canceledCost = sumMoney(cancellations, item => item.event.canceledCostAmount);
  const gross = fromCents(toCents(originalGross) - toCents(canceledGross));
  const net = fromCents(toCents(originalNet) - toCents(canceledNet));
  const cost = fromCents(toCents(originalCost) - toCents(canceledCost));
  return {
    origins,
    cancellations,
    originalGross,
    canceledGross,
    gross,
    originalNet,
    canceledNet,
    net,
    originalCost,
    canceledCost,
    cost,
    profit: fromCents(toCents(net) - toCents(cost)),
    originalProfit: fromCents(toCents(originalNet) - toCents(originalCost)),
    canceledProfit: fromCents(toCents(canceledNet) - toCents(canceledCost)),
    storeFees: sumMoney(origins, sale => sale?.feeConfig?.type === 'sem_juros' ? sale.feeConfig.storeAbsorbedFeeValue ?? sale.feeConfig.value : 0),
    customerFees: sumMoney(origins, sale => sale?.feeConfig?.type === 'com_juros' ? sale.feeConfig.customerPassedFeeValue ?? sale.feeConfig.value : 0),
    discounts: sumMoney(origins, sale => sale.totalDiscount),
    carnetInterest: sumMoney(origins, sale => isTermSale(sale) ? sale?.installmentInterest?.value ?? sale?.interestConfig?.value ?? sale?.carnetInterestValue ?? Math.max(0, finiteNumber(sale.totalPrice) - finiteNumber(sale.productsTotal)) : 0)
  };
};

export const getRealizedSalesProfit = (sales = [], startDate, endDate) => {
  let result = 0;
  for (const sale of sales) {
    const origin = getSaleOriginalValues(sale);
    const payments = buildSalePaymentEvents(sale).filter(event => origin.saleType !== 'direct' || event.kind !== 'entry');
    if (origin.saleType === 'direct') payments.unshift({ date: cleanFinancialDate(origin.saleDate), dateTime: origin.saleDateTime || '', amount: getDirectSaleNet(origin) });
    let revenue = toCents(origin.saleType === 'direct' ? getDirectSaleNet(origin) : origin.totalPrice);
    let cost = toCents(origin.totalCost), received = 0, recognized = 0;
    const events = [...payments.map(event => ({ ...event, eventType: 'payment' })),
      ...getSaleCancellationEvents(sale).map(event => ({ ...event, dateTime: event.createdAt || '', eventType: 'adjustment' }))]
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.dateTime).localeCompare(String(b.dateTime))
        || (a.eventType === b.eventType ? 0 : a.eventType === 'payment' ? -1 : 1));
    for (const event of events) {
      if (event.eventType === 'payment') received += toCents(event.netAmount ?? event.amount);
      else {
        revenue -= toCents(event.revenueImpactAmount ?? (origin.saleType === 'direct' ? event.storeImpactAmount : event.canceledContractValue));
        cost -= toCents(event.canceledCostAmount);
        received -= toCents(event.storeImpactAmount);
      }
      const next = Math.max(0, Math.min(revenue - cost, received - cost));
      if (inFinancialPeriod(event.date, startDate, endDate)) result += next - recognized;
      recognized = next;
    }
  }
  return fromCents(result);
};

const projectInstallmentAsOf = (installment, endDate) => {
  const history = Array.isArray(installment?.history) ? installment.history : [];
  const futureReductions = (installment.cancellationAdjustments || []).filter(event => cleanFinancialDate(event.date) > endDate);
  const face = fromCents(toCents(getInstallmentFaceAmount(installment)) + toCents(sumMoney(futureReductions, event => event.amount)));
  if (history.length === 0) {
    const wasPaid = !!installment?.paid && !!installment?.paidAt && cleanFinancialDate(installment.paidAt) <= endDate;
    return { ...installment, originalAmount: face, amount: wasPaid ? 0 : face, paid: wasPaid || toCents(face) === 0, paidAt: wasPaid ? cleanFinancialDate(installment.paidAt) : null };
  }
  const visibleHistory = history.filter(item => {
    const date = cleanFinancialDate(item?.date || item?.timestamp);
    return !!date && date <= endDate;
  });
  const applied = visibleHistory.reduce((total, item) => total + Math.max(0, toCents(item?.amount)), 0);
  const remaining = Math.max(0, toCents(face) - applied);
  const paid = remaining === 0;
  return {
    ...installment,
    originalAmount: face,
    amount: fromCents(remaining),
    paid,
    paidAt: installment.settledByCancellation && paid && (installment.cancellationAdjustments || []).some(event => event.date <= endDate)
      ? null : paid && installment?.paidAt && cleanFinancialDate(installment.paidAt) <= endDate ? cleanFinancialDate(installment.paidAt) : paid ? cleanFinancialDate(visibleHistory[visibleHistory.length - 1]?.date) : null,
    history: visibleHistory
  };
};

export const projectSalesAsOf = (sales = [], endDate) => (Array.isArray(sales) ? sales : []).map(sale => {
  const allEvents = getSaleCancellationEvents(sale);
  const cancellations = allEvents.filter(event => !event.date || event.date <= endDate);
  const modern = allEvents.filter(event => event.version === 116);
  const base = sale.__valuesAtOrigin
    ? applySaleAdjustmentValues(sale, modern.filter(event => !event.date || event.date <= endDate), 1)
    : applySaleAdjustmentValues(sale, modern.filter(event => event.date > endDate).reverse());
  const installments = (Array.isArray(sale?.installments) ? sale.installments : [])
    .filter(item => !item.createdDate || item.createdDate <= endDate).map(item => projectInstallmentAsOf(item, endDate));
  const canceledAtDate = sale?.status === 'canceled' && cancellations.some(event => event.type === 'total');
  const inferred = base.saleType === 'direct' || (installments.length > 0 && installments.every(item => item.paid)) ? 'completed' : 'active';
  return { ...base, __valuesAtOrigin: false, installments, installmentsCount: sale.saleAdjustmentsVersion ? installments.length : installments.length || sale.installmentsCount,
    additionalReceipts: (sale.additionalReceipts || []).filter(item => cleanFinancialDate(item.date) <= endDate), cancellations,
    status: canceledAtDate ? 'canceled' : sale.status === 'canceled' || (sale.status === 'completed' && installments.some(item => !item.paid)) ? inferred : sale.status };
});

const cloneInstallments = installments => (Array.isArray(installments) ? installments : []).map(item => ({
  ...item,
  amount: money(item.amount),
  originalAmount: getInstallmentFaceAmount(item),
  history: Array.isArray(item.history) ? item.history.map(history => ({ ...history })) : []
}));

const normalizeReceiptMethod = value => value === 'pix' ? 'pix' : value === 'money' ? 'money' : '';

export const applyInstallmentPayment = (installments, selectedIndex, amountPaid, datePaid, timestamp = new Date().toISOString(), metadata = {}) => {
  const index = parseInt(selectedIndex, 10);
  const rows = cloneInstallments(installments);
  const selected = rows[index];
  const paymentCents = toCents(amountPaid);
  const date = cleanFinancialDate(datePaid);
  if (!selected || selected.paid || toCents(selected.amount) <= 0) throw new FinancialCalculationError('invalid-installment', 'A parcela selecionada não está mais disponível para pagamento.');
  if (paymentCents <= 0 || !date) throw new FinancialCalculationError('invalid-payment', 'Informe um valor e uma data de pagamento válidos.');

  const available = rows.slice(index).reduce((total, item) => total + (!item.paid ? Math.max(0, toCents(item.amount)) : 0), 0);
  if (paymentCents > available) {
    throw new FinancialCalculationError('payment-exceeds-balance', `O pagamento informado é maior que o saldo restante do contrato (${fromCents(available).toFixed(2).replace('.', ',')}).`);
  }

  const selectedOpen = Math.max(0, toCents(selected.amount));
  const appliedToSelected = Math.min(paymentCents, selectedOpen);
  let surplus = paymentCents - appliedToSelected;
  const allocations = [];

  for (let cursor = index + 1; surplus > 0 && cursor < rows.length; cursor += 1) {
    const target = rows[cursor];
    if (target.paid) continue;
    const open = Math.max(0, toCents(target.amount));
    if (open <= 0) continue;
    const applied = Math.min(open, surplus);
    const remaining = open - applied;
    target.amount = fromCents(remaining);
    target.paid = remaining === 0;
    target.paidAt = target.paid ? date : null;
    target.paidAtDateTime = target.paid ? timestamp : null;
    target.history.push({
      date,
      amount: fromCents(applied),
      type: 'abatement',
      fromInstallment: index,
      sourceTimestamp: timestamp,
      timestamp
    });
    allocations.push({ installmentIndex: cursor, amount: fromCents(applied) });
    surplus -= applied;
  }

  const remainingSelected = selectedOpen - appliedToSelected;
  const historyItem = {
    date,
    amount: fromCents(appliedToSelected),
    type: paymentCents < selectedOpen ? 'partial' : paymentCents === selectedOpen ? 'full' : 'full_surplus',
    paymentMethod: normalizeReceiptMethod(metadata?.paymentMethod),
    timestamp
  };
  if (paymentCents > selectedOpen) {
    historyItem.surplus = fromCents(paymentCents - selectedOpen);
    historyItem.allocations = allocations;
  }
  selected.history.push(historyItem);
  selected.amount = fromCents(remainingSelected);
  selected.paid = remainingSelected === 0;
  selected.paidAt = selected.paid ? date : null;
  selected.paidAtDateTime = selected.paid ? timestamp : null;
  return {
    installments: rows,
    historyItem,
    allocations,
    paidAmount: fromCents(paymentCents),
    remainingBalance: sumMoney(rows.filter(item => !item.paid), item => item.amount),
    allPaid: rows.every(item => item.paid || toCents(item.amount) <= 0)
  };
};

export const applySelectedInstallmentsPayment = (
  installments,
  selectedIndices,
  discountAmount,
  datePaid,
  timestamp = new Date().toISOString(),
  metadata = {}
) => {
  const rows = cloneInstallments(installments);
  const indices = [...new Set((Array.isArray(selectedIndices) ? selectedIndices : [])
    .map(value => parseInt(value, 10))
    .filter(index => Number.isInteger(index) && index >= 0 && index < rows.length))]
    .sort((left, right) => left - right);
  const date = cleanFinancialDate(datePaid);

  if (indices.length < 2) {
    throw new FinancialCalculationError('invalid-selection', 'Selecione pelo menos duas parcelas em aberto.');
  }
  if (!date) throw new FinancialCalculationError('invalid-payment', 'Informe uma data de pagamento válida.');

  const selectedRows = indices.map(index => rows[index]);
  if (selectedRows.some(item => !item || item.paid || toCents(item.amount) <= 0)) {
    throw new FinancialCalculationError('invalid-installment', 'Uma das parcelas selecionadas não está mais disponível para pagamento.');
  }

  const openAmounts = selectedRows.map(item => fromCents(Math.max(0, toCents(item.amount))));
  const selectedTotalCents = openAmounts.reduce((total, amount) => total + toCents(amount), 0);
  const discountCents = Math.max(0, toCents(discountAmount));
  if (discountCents >= selectedTotalCents) {
    throw new FinancialCalculationError('invalid-discount', 'O desconto deve ser menor que o total das parcelas selecionadas.');
  }

  const discountAllocations = allocateMoney(fromCents(discountCents), openAmounts);
  const paymentMethod = normalizeReceiptMethod(metadata?.paymentMethod);
  const batchId = String(metadata?.batchId || `receipt-${timestamp}-${indices.join('-')}`);
  const historyItems = [];

  indices.forEach((installmentIndex, position) => {
    const item = rows[installmentIndex];
    const openCents = Math.max(0, toCents(item.amount));
    const allocatedDiscountCents = Math.max(0, toCents(discountAllocations[position]));
    const receivedCents = openCents - allocatedDiscountCents;
    const faceBeforeDiscountCents = Math.max(openCents, toCents(getInstallmentFaceAmount(item)));
    const historyItem = {
      date,
      amount: fromCents(receivedCents),
      discount: fromCents(allocatedDiscountCents),
      settledAmount: fromCents(openCents),
      type: 'group_payment',
      paymentMethod,
      batchId,
      selectedInstallments: [...indices],
      timestamp
    };

    item.history.push(historyItem);
    item.amount = 0;
    item.originalAmount = fromCents(Math.max(0, faceBeforeDiscountCents - allocatedDiscountCents));
    item.paid = true;
    item.paidAt = date;
    item.paidAtDateTime = timestamp;
    historyItems.push({ installmentIndex, historyItem });
  });

  return {
    installments: rows,
    historyItems,
    selectedIndices: indices,
    batchId,
    selectedTotal: fromCents(selectedTotalCents),
    paidAmount: fromCents(selectedTotalCents - discountCents),
    discountAmount: fromCents(discountCents),
    remainingBalance: sumMoney(rows.filter(item => !item.paid), item => item.amount),
    allPaid: rows.every(item => item.paid || toCents(item.amount) <= 0)
  };
};

export const reverseInstallmentPayment = (installments, installmentIndex, historyIndex, expectedTimestamp = '', options = {}) => {
  const rows = cloneInstallments(installments);
  const index = parseInt(installmentIndex, 10);
  const selected = rows[index];
  if (!selected) throw new FinancialCalculationError('invalid-installment', 'A parcela do pagamento não foi encontrada.');
  const requestedIndex = parseInt(historyIndex, 10);
  const selectedIndex = expectedTimestamp
    ? selected.history.findIndex(item => item?.timestamp === expectedTimestamp && item?.type !== 'abatement')
    : requestedIndex;
  const history = selected.history[selectedIndex];
  if (!history || history.type === 'abatement') throw new FinancialCalculationError('invalid-reversal', 'O pagamento já foi alterado ou não pode ser estornado diretamente.');

  if (history.type === 'group_payment' && history.batchId) {
    const originalDiscounts = rows.map(item => item.history.filter(entry => entry?.type === 'group_payment' && entry?.batchId === history.batchId)
      .reduce((sum, entry) => sum + Math.max(0, toCents(entry.discount)), 0));
    const originalTotalDiscount = originalDiscounts.reduce((sum, value) => sum + value, 0);
    const retainedDiscount = options.discountCap == null ? originalTotalDiscount : Math.min(originalTotalDiscount, Math.max(0, toCents(options.discountCap)));
    const discountParts = allocateMoney(fromCents(retainedDiscount), originalDiscounts.map(fromCents)).map(toCents);
    let reversedAmountCents = 0;
    let reversedDiscountCents = 0;
    rows.forEach((item, itemIndex) => {
      const groupedHistory = item.history.filter(entry => entry?.type === 'group_payment' && entry?.batchId === history.batchId);
      if (groupedHistory.length === 0) return;
      const restoredCashCents = groupedHistory.reduce((sum, entry) => sum + Math.max(0, toCents(entry.amount)), 0);
      const restoredDiscountCents = discountParts[itemIndex];
      const restoredOpenCents = restoredCashCents + restoredDiscountCents;
      item.history = item.history.filter(entry => !(entry?.type === 'group_payment' && entry?.batchId === history.batchId));
      item.amount = fromCents(toCents(item.amount) + restoredOpenCents);
      item.originalAmount = fromCents(toCents(item.originalAmount) + restoredDiscountCents);
      item.paid = toCents(item.amount) <= 0;
      if (!item.paid) {
        item.paidAt = null;
        item.paidAtDateTime = null;
      }
      reversedAmountCents += restoredCashCents;
      reversedDiscountCents += restoredDiscountCents;
    });
    return {
      installments: rows,
      reversedAmount: fromCents(reversedAmountCents),
      reversedDiscount: fromCents(reversedDiscountCents),
      remainingBalance: sumMoney(rows.filter(item => !item.paid), item => item.amount),
      allPaid: rows.every(item => item.paid || toCents(item.amount) <= 0)
    };
  }

  selected.history.splice(selectedIndex, 1);
  selected.amount = fromCents(Math.max(0, toCents(selected.amount) + Math.max(0, toCents(history.amount))));
  selected.paid = toCents(selected.amount) <= 0;
  if (!selected.paid) {
    selected.paidAt = null;
    selected.paidAtDateTime = null;
  }

  if (history.type === 'full_surplus' && history.timestamp) {
    rows.forEach((item, itemIndex) => {
      if (itemIndex === index) return;
      const removed = item.history.filter(entry => entry?.type === 'abatement' && entry?.sourceTimestamp === history.timestamp);
      if (removed.length === 0) return;
      item.history = item.history.filter(entry => !(entry?.type === 'abatement' && entry?.sourceTimestamp === history.timestamp));
      item.amount = fromCents(toCents(item.amount) + removed.reduce((sum, entry) => sum + Math.max(0, toCents(entry.amount)), 0));
      item.paid = toCents(item.amount) <= 0;
      if (!item.paid) {
        item.paidAt = null;
        item.paidAtDateTime = null;
      }
    });
  }
  return {
    installments: rows,
    reversedAmount: getHistoryCashAmount(history),
    reversedDiscount: 0,
    remainingBalance: sumMoney(rows.filter(item => !item.paid), item => item.amount),
    allPaid: rows.every(item => item.paid || toCents(item.amount) <= 0)
  };
};

export const normalizeSaleMoney = sale => {
  const items = (Array.isArray(sale?.items) ? sale.items : []).map(item => {
    const count = Math.max(0, quantity(item.quantity));
    const unitPrice = money(item.unitPrice);
    const unitCost = money(item.unitCost);
    return {
      ...item,
      unitPrice,
      unitCost,
      unitDiscount: money(item.unitDiscount),
      price: money(item.price ?? unitPrice * count),
      cost: money(item.cost ?? unitCost * count)
    };
  });
  const installments = (Array.isArray(sale?.installments) ? sale.installments : []).map(item => ({
    ...item,
    amount: money(item.amount),
    originalAmount: money(item.originalAmount ?? item.amount)
  }));
  const entryAmount = money(sale?.entryAmount);
  const normalized = {
    ...sale,
    items,
    installments,
    totalCost: sumMoney(items, item => item.cost),
    totalDiscount: sumMoney(items, item => money(item.unitDiscount * quantity(item.quantity))),
    totalPrice: money(sale?.totalPrice)
  };
  if ('productsTotal' in (sale || {})) normalized.productsTotal = sumMoney(items, item => item.price);
  if ('entryAmount' in (sale || {})) normalized.entryAmount = entryAmount;
  if (isTermSale(sale) && installments.length > 0) normalized.totalPrice = fromCents(toCents(entryAmount) + toCents(sumMoney(installments, item => item.amount)));
  if ('netReceived' in (sale || {})) normalized.netReceived = money(sale.netReceived);
  if ('cardAmount' in (sale || {})) normalized.cardAmount = money(sale.cardAmount);
  if (sale?.feeConfig) {
    normalized.feeConfig = { ...sale.feeConfig };
    ['value', 'baseAmount', 'grossCardAmount', 'calculatedGrossAmount', 'customerPassedFeeValue', 'storeAbsorbedFeeValue', 'netCardAmount'].forEach(key => {
      if (key in normalized.feeConfig) normalized.feeConfig[key] = money(normalized.feeConfig[key]);
    });
  }
  if (sale?.installmentInterest) {
    normalized.installmentInterest = {
      ...sale.installmentInterest,
      value: money(sale.installmentInterest.value),
      baseAmount: money(sale.installmentInterest.baseAmount)
    };
  }
  return normalized;
};
