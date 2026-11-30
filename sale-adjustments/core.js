import { getCardRate, getCarnetRate } from '../payment-settings.js?v=116';
import { addMonthsClamped } from '../purchase-payment-v68.js?v=116';
import { buildSalePaymentEvents, fromCents, getDirectSaleNet, getInstallmentFaceAmount, isTermSale, toCents } from '../financial-core-v70.js?v=116';

const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const cents = (value, label = 'valor') => {
  const number = Number(value ?? 0);
  const result = toCents(number);
  requireThat(Number.isFinite(number) && number >= 0 && Number.isSafeInteger(result), `Confira o ${label} da venda.`);
  return result;
};
const total = values => values.reduce((sum, value) => {
  requireThat(Number.isSafeInteger(sum + value), 'O valor ultrapassa o limite de cálculo.');
  return sum + value;
}, 0);
const proportional = (amount, part, whole) => {
  requireThat(Number.isSafeInteger(part) && part >= 0 && Number.isSafeInteger(whole) && whole > 0 && part <= whole,
    'Não foi possível ratear os valores desta venda.');
  return Number((BigInt(amount) * BigInt(part) + BigInt(Math.floor(whole / 2))) / BigInt(whole));
};

// O rateio usa inteiros até na divisão: cada centavo fica em uma única parcela.
export const allocateCancellationCents = (amount, weights) => {
  requireThat(Number.isSafeInteger(amount) && amount >= 0 && weights.length > 0
    && weights.every(value => Number.isSafeInteger(value) && value >= 0), 'Valores inválidos para o rateio.');
  const denominator = total(weights);
  const effective = denominator ? weights : weights.map(() => 1);
  const divisor = BigInt(denominator || weights.length);
  const rows = effective.map((weight, index) => {
    const numerator = BigInt(amount) * BigInt(weight);
    return { index, value: Number(numerator / divisor), remainder: numerator % divisor };
  });
  const ranked = [...rows].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  const remaining = amount - total(rows.map(row => row.value));
  for (let index = 0; index < remaining; index += 1) ranked[index].value += 1;
  return rows.map(row => row.value);
};

export const cancellationFingerprint = sale => JSON.stringify([
  sale?.id, sale?.status, sale?.deleted, sale?.items, sale?.totalPrice, sale?.totalCost,
  sale?.productsTotal, sale?.totalDiscount, sale?.settlementDiscountTotal, sale?.entryAmount,
  sale?.netReceived, sale?.cardAmount, sale?.feeConfig, sale?.installmentInterest,
  sale?.installments, sale?.commission, sale?.cancellations, sale?.additionalReceipts, sale?.exchangeStoreFees
]);

export const getCancelableSaleLines = sale => (Array.isArray(sale?.items) ? sale.items : []).map((item, index) => {
  const quantity = Number(item?.quantity);
  requireThat(Number.isSafeInteger(quantity) && quantity >= 0, 'Confira a quantidade dos produtos desta venda.');
  return {
    index, item, quantity, name: item.productName || item.name || 'Produto',
    price: cents(item.price ?? Number(item.unitPrice || 0) * quantity, 'preço dos produtos'),
    cost: cents(item.cost ?? Number(item.unitCost || 0) * quantity, 'custo dos produtos')
  };
}).filter(row => row.quantity > 0);


const rateUnits = rate => {
  const units = Math.round(Number(rate) * 10000);
  requireThat(Number.isFinite(Number(rate)) && units >= 0 && units <= 1000000, 'A taxa deve ser menor que 100%.');
  return units;
};
const dueDate = (first, frequency, index) => {
  if (frequency === 'monthly') return addMonthsClamped(first, index);
  const date = new Date(first + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + index * (frequency === 'weekly' ? 7 : 15));
  return date.toISOString().slice(0, 10);
};
export function quoteExchangeDifference(amount, form = {}, settings = {}, date = '') {
  const principal = cents(amount);
  if (!principal) return { principal: 0, charged: 0, net: 0, fee: 0, interest: 0, installments: [], method: '' };
  const method = form.method;
  requireThat(['money', 'pix', 'debit', 'credit', 'prazo'].includes(method), 'Escolha como receber a diferença da troca.');
  const count = Number(form.installments || 1);
  requireThat(Number.isInteger(count) && count >= 1 && count <= 12, 'Escolha de 1 a 12 parcelas para a diferença.');
  let charged = principal, net = principal, fee = 0, interest = 0, percent = 0;
  if (['credit', 'debit'].includes(method)) {
    percent = getCardRate(settings, { method, mode: form.cardMode, brand: form.brand, installments: method === 'credit' ? count : 1 });
    const units = rateUnits(percent);
    requireThat(units < 1000000, 'A taxa do cartão deve ser menor que 100%.');
    if (form.feeType === 'com_juros') charged = Number((BigInt(principal) * 1000000n + BigInt(Math.floor((1000000 - units) / 2))) / BigInt(1000000 - units));
    fee = Number((BigInt(charged) * BigInt(units) + 500000n) / 1000000n);
    net = charged - fee;
  }
  let installments = [];
  if (method === 'prazo') {
    const frequency = form.frequency || 'monthly';
    requireThat(['monthly', 'weekly', 'biweekly'].includes(frequency), 'Escolha a frequência das novas parcelas.');
    requireThat(/^\d{4}-\d{2}-\d{2}$/.test(form.firstDueDate || '') && form.firstDueDate >= date
      && Number.isFinite(Date.parse(form.firstDueDate + 'T12:00:00Z'))
      && new Date(form.firstDueDate + 'T12:00:00Z').toISOString().slice(0, 10) === form.firstDueDate, 'Informe um primeiro vencimento válido, a partir de hoje.');
    percent = form.waiveInterest === true ? 0 : getCarnetRate(settings, frequency, count);
    const units = rateUnits(percent);
    interest = Number((BigInt(principal) * BigInt(units) + 500000n) / 1000000n);
    charged += interest;
    installments = allocateCancellationCents(charged, Array(count).fill(1)).map((value, index) => ({
      number: index + 1, amount: fromCents(value), originalAmount: fromCents(value), dueDate: dueDate(form.firstDueDate, frequency, index),
      paid: value === 0, paidAt: null, history: []
    }));
  }
  return { principal: fromCents(principal), charged: fromCents(charged), net: fromCents(net), fee: fromCents(fee),
    interest: fromCents(interest), percent, installments, method, frequency: form.frequency || 'monthly', cardInstallments: method === 'credit' ? count : 1,
    feeType: form.feeType || 'sem_juros', cardMode: form.cardMode || 'presencial', brand: form.brand || 'visa_master' };
}

export function buildSaleAdjustment(sale, request, settings = {}) {
  const options = request;
  requireThat(sale && sale.status !== 'canceled' && sale.deleted !== true, 'Esta venda já foi cancelada ou não está disponível.');
  requireThat(!options.expectedFingerprint || cancellationFingerprint(sale) === options.expectedFingerprint,
    'A venda foi atualizada em outro lugar. Confira os valores novamente antes de confirmar.');
  requireThat(options.id && /^\d{4}-\d{2}-\d{2}$/.test(options.date || '') && options.at && options.reason?.trim(), 'Informe o motivo.');
  requireThat(!sale.saleDate || options.date >= String(sale.saleDate).slice(0, 10), 'O ajuste não pode ser anterior à venda.');
  const existing = Array.isArray(sale.cancellations) ? sale.cancellations : [];
  requireThat(!existing.some(event => event.id === options.id), 'Este ajuste já foi registrado.');
  const exchange = options.purpose === 'exchange';
  requireThat(exchange || options.purpose === 'refund', 'Escolha entre devolução e troca.');
  const lines = getCancelableSaleLines(sale);
  const selections = options.mode === 'total' ? lines.map(row => ({ index: row.index, quantity: row.quantity })) : options.selections;
  requireThat(Array.isArray(selections) && selections.length > 0, 'Selecione pelo menos um produto.');
  requireThat(new Set(selections.map(row => row.index)).size === selections.length, 'Um produto foi selecionado duas vezes.');
  const selected = selections.map(selection => {
    const line = lines.find(row => row.index === selection.index), quantity = Number(selection.quantity);
    requireThat(line && Number.isSafeInteger(quantity) && quantity > 0 && quantity <= line.quantity, 'A quantidade selecionada não está mais disponível nesta venda.');
    return { ...line, selectedQuantity: quantity, price: proportional(line.price, quantity, line.quantity), cost: proportional(line.cost, quantity, line.quantity) };
  });
  const all = total(selected.map(row => row.selectedQuantity)) === total(lines.map(row => row.quantity));
  const products = total(lines.map(row => row.price)), contract = cents(sale.totalPrice), term = isTermSale(sale);
  requireThat(products > 0 && contract > 0, 'Esta venda não possui valor disponível para ajustar.');
  if (sale.productsTotal != null) requireThat(cents(sale.productsTotal) === products, 'O total dos produtos diverge dos itens. Revise esta venda.');
  const settlement = cents(sale.settlementDiscountTotal);
  requireThat(settlement <= products, 'O desconto de quitação supera o valor dos produtos.');
  const discounts = allocateCancellationCents(settlement, lines.map(row => row.price));
  const selectedSettlement = total(selected.map(row => proportional(discounts[lines.findIndex(line => line.index === row.index)], row.selectedQuantity, row.quantity)));
  const selectedPrice = total(selected.map(row => row.price)), selectedCost = total(selected.map(row => row.cost));
  const returnedValue = selectedPrice - selectedSettlement, productNet = products - settlement;
  requireThat(productNet > 0 && returnedValue >= 0, 'Os produtos selecionados não possuem valor líquido disponível.');
  const replacements = exchange ? (options.replacements || []).map((item, index) => {
    const quantity = Number(item.quantity);
    requireThat(item.productId && Number.isSafeInteger(quantity) && quantity > 0, 'Confira os novos produtos e suas quantidades.');
    const price = cents(item.unitPrice, 'preço do novo produto'), cost = cents(item.unitCost, 'custo do novo produto');
    requireThat(Number.isSafeInteger(price * quantity) && Number.isSafeInteger(cost * quantity), 'Quantidade fora do limite de cálculo.');
    return { ...item, quantity, unitPrice: fromCents(price), unitCost: fromCents(cost), unitDiscount: 0,
      price: fromCents(price * quantity), cost: fromCents(cost * quantity), exchangeEventId: options.id, tempId: options.id + ':' + index };
  }) : [];
  if (exchange) requireThat(replacements.length > 0, 'Adicione os produtos que o cliente vai receber na troca.');
  const replacementPrice = total(replacements.map(item => cents(item.price))), replacementCost = total(replacements.map(item => cents(item.cost)));
  const difference = replacementPrice - returnedValue;
  const quote = difference > 0 ? quoteExchangeDifference(fromCents(difference), options.differencePayment, settings, options.date)
    : quoteExchangeDifference(0);
  const openRows = (sale.installments || []).map((item, index) => ({ item, index })).filter(row => !row.item.paid && cents(row.item.amount) > 0);
  const open = total(openRows.map(row => cents(row.item.amount))), entry = cents(sale.entryAmount);
  const paidEvents = buildSalePaymentEvents(sale);
  const priorCustomerRefunds = total(existing.map(event => cents(event.customerRefundAmount ?? event.refundAmount)));
  const priorStoreRefunds = total(existing.map(event => cents(event.storeImpactAmount ?? event.refundAmount)));
  const paid = term ? Math.max(0, total(paidEvents.map(event => cents(event.amount))) - priorCustomerRefunds) : contract;
  const paidNet = term ? Math.max(0, total(paidEvents.map(event => cents(event.netAmount ?? event.amount))) - priorStoreRefunds) : cents(getDirectSaleNet(sale));
  let reduction = 0, interestReduction = 0;
  if (!exchange || difference < 0) {
    const productReduction = exchange ? -difference : returnedValue;
    if (all && !exchange) reduction = contract;
    else if (term) {
      const charge = Math.max(0, contract - productNet);
      const financedBase = Math.max(0, productNet - Math.min(entry, productNet));
      interestReduction = charge && financedBase ? proportional(charge, Math.min(productReduction, financedBase), financedBase) : 0;
      reduction = Math.min(contract, productReduction + interestReduction);
    } else reduction = proportional(contract, productReduction, productNet);
  }
  const debtReduction = term ? Math.min(open, reduction) : 0;
  const refund = term ? Math.max(0, reduction - debtReduction) : reduction;
  requireThat(refund <= paid, 'O histórico pago e o saldo da venda não conferem. Revise os recebimentos antes de ajustar.');
  const storeRefund = refund ? (all && !exchange ? paidNet : term ? Math.min(refund, paidNet) : proportional(paidNet, reduction, contract)) : 0;
  const previousCost = cents(sale.totalCost ?? total(lines.map(row => row.cost)) / 100);
  requireThat(selectedCost <= previousCost, 'O custo dos produtos diverge do custo da venda.');
  const manual = cents(sale.totalDiscount ?? total(lines.map(row => cents(Number(row.item.unitDiscount || 0) * row.quantity))) / 100);
  const manualReduction = total(selected.map(row => cents(Number(row.item.unitDiscount || 0) * row.selectedQuantity)));
  requireThat(manualReduction <= manual, 'Confira os descontos dos produtos.');
  const nextContract = contract - reduction + cents(quote.charged);
  const update = { totalPrice: fromCents(nextContract), productsTotal: fromCents(products - selectedPrice + replacementPrice),
    totalCost: fromCents(previousCost - selectedCost + replacementCost), totalDiscount: fromCents(manual - manualReduction),
    settlementDiscountTotal: fromCents(settlement - selectedSettlement), saleAdjustmentsVersion: 116 };
  if (!term) {
    update.netReceived = fromCents(Math.max(0, paidNet - storeRefund) + (quote.method !== 'prazo' ? cents(quote.net) : 0));
    if (!sale.cashSaleOrigin) update.cashSaleOrigin = { amount: fromCents(contract), netAmount: fromCents(paidNet), paymentMethod: sale.paymentMethod || 'money', date: sale.saleDate, dateTime: sale.saleDateTime || '' };
  }
  const originalRevenue = term ? contract - cents(sale.exchangeStoreFees) : cents(getDirectSaleNet(sale));
  const installmentChanges = [];
  const reductions = openRows.length ? allocateCancellationCents(debtReduction, openRows.map(row => cents(row.item.amount))) : [];
  const installments = (sale.installments || []).map((item, index) => {
    const position = openRows.findIndex(row => row.index === index), value = position < 0 ? 0 : reductions[position];
    if (!value) return item;
    const amount = cents(item.amount) - value, face = cents(getInstallmentFaceAmount(item));
    requireThat(value <= face, 'O saldo da parcela diverge do histórico.');
    installmentChanges.push({ index, number: item.number || index + 1, dueDate: item.dueDate,
      before: fromCents(cents(item.amount)), reduction: fromCents(value), after: fromCents(amount) });
    return { ...item, amount: fromCents(amount), originalAmount: fromCents(face - value), paid: amount === 0,
      ...(amount === 0 ? { paidAt: null, paidAtDateTime: null, settledByCancellation: true } : {}),
      cancellationAdjustments: [...(item.cancellationAdjustments || []), { eventId: options.id, date: options.date, createdAt: options.at, amount: fromCents(value) }] };
  });
  const wasDirect = !term;
  const willFinance = quote.method === 'prazo' && quote.installments.length > 0;
  if (willFinance) {
    if (wasDirect) {
      const origin = sale.cashSaleOrigin || update.cashSaleOrigin;
      update.saleType = 'prazo'; update.paymentMethod = 'mixed';
      update.entryAmount = origin.amount; update.entryNetAmount = origin.netAmount;
      update.exchangeStoreFees = fromCents(Math.max(0, contract - paidNet));
    }
    const lastNumber = Math.max(0, ...installments.map((item, index) => Number(item.number) || index + 1));
    installments.push(...quote.installments.map((item, index) => ({ ...item, number: lastNumber + index + 1,
      createdByExchange: options.id, createdAt: options.at, createdDate: options.date })));
  }
  if (term || willFinance) {
    update.installments = installments;
    update.installmentsCount = installments.length;
    update.status = !exchange && all ? 'canceled' : installments.every(item => item.paid || cents(item.amount) === 0) ? 'completed' : 'active';
    let fees = cents(update.exchangeStoreFees ?? sale.exchangeStoreFees);
    if (quote.method && quote.method !== 'prazo') fees += Math.max(0, cents(quote.charged) - cents(quote.net));
    if (reduction && contract) fees -= proportional(fees, Math.min(reduction, contract), contract);
    update.exchangeStoreFees = fromCents(Math.max(0, fees));
  } else update.status = !exchange && all ? 'canceled' : 'completed';
  if (cents(quote.charged) > 0 && quote.method !== 'prazo') {
    update.additionalReceipts = [...(sale.additionalReceipts || []), { ...quote, id: options.id + ':difference', eventId: options.id,
      amount: quote.charged, netAmount: quote.net, date: options.date, timestamp: options.at, kind: 'exchange-difference' }];
  }
  const interestBefore = cents(sale.installmentInterest?.value);
  if (all && !exchange) interestReduction = interestBefore;
  if (sale.installmentInterest || cents(quote.interest) > 0) {
    const after = Math.max(0, interestBefore - interestReduction) + cents(quote.interest);
    update.installmentInterest = { ...(sale.installmentInterest || {}), value: fromCents(after), applied: after > 0,
      baseAmount: fromCents(Math.max(0, cents(sale.installmentInterest?.baseAmount) - (!exchange ? returnedValue : Math.max(0, -difference))) + (willFinance ? cents(quote.principal) : 0)) };
  }
  if (sale.feeConfig && reduction && !term) {
    update.feeConfig = { ...sale.feeConfig };
    for (const key of ['value', 'baseAmount', 'grossCardAmount', 'calculatedGrossAmount', 'customerPassedFeeValue', 'storeAbsorbedFeeValue', 'netCardAmount']) {
      if (sale.feeConfig[key] == null) continue;
      const value = cents(sale.feeConfig[key]);
      update.feeConfig[key] = fromCents(value - proportional(value, reduction, contract));
    }
    for (const key of ['entryAmount', 'cardAmount']) if (sale[key] != null) update[key] = fromCents(cents(sale[key]) - proportional(cents(sale[key]), reduction, contract));
  }
  const itemChanges = [];
  update.items = (sale.items || []).map((item, index) => {
    const selectedItem = selected.find(row => row.index === index);
    if (!selectedItem) return item;
    itemChanges.push({ index, quantity: -selectedItem.selectedQuantity, price: -selectedItem.price, cost: -selectedItem.cost });
    return { ...item, quantity: Number(item.quantity) - selectedItem.selectedQuantity,
      price: fromCents(cents(item.price ?? Number(item.unitPrice || 0) * Number(item.quantity)) - selectedItem.price),
      cost: fromCents(cents(item.cost ?? Number(item.unitCost || 0) * Number(item.quantity)) - selectedItem.cost) };
  });
  for (const item of replacements) {
    itemChanges.push({ index: update.items.length, added: true, quantity: item.quantity, price: cents(item.price), cost: cents(item.cost) });
    update.items.push(item);
  }
  const valueChanges = {};
  for (const key of ['totalPrice', 'productsTotal', 'totalCost', 'totalDiscount', 'settlementDiscountTotal', 'entryAmount', 'netReceived', 'entryNetAmount', 'cardAmount', 'exchangeStoreFees']) {
    if (!(key in update)) continue;
    const previous = key === 'netReceived' ? cents(getDirectSaleNet(sale)) : cents(sale[key]);
    valueChanges[key] = cents(update[key]) - previous;
  }
  const nestedChanges = {};
  for (const key of ['feeConfig', 'installmentInterest']) if (update[key]) {
    nestedChanges[key] = {};
    for (const field of ['value', 'baseAmount', 'grossCardAmount', 'calculatedGrossAmount', 'customerPassedFeeValue', 'storeAbsorbedFeeValue', 'netCardAmount']) {
      if (update[key][field] != null) nestedChanges[key][field] = cents(update[key][field]) - cents(sale[key]?.[field]);
    }
  }
  const nextRevenue = isTermSale({ ...sale, ...update }) ? nextContract - cents(update.exchangeStoreFees ?? sale.exchangeStoreFees) : cents(update.netReceived ?? getDirectSaleNet(sale));
  const revenueImpact = originalRevenue - nextRevenue;
  const returnedRevenue = exchange ? proportional(Math.max(0, originalRevenue), returnedValue, productNet) : revenueImpact;
  const replacementRevenue = exchange ? returnedRevenue - revenueImpact : 0;
  const returnedAllocations = allocateCancellationCents(Math.max(0, returnedRevenue), selected.map(row => row.price));
  const replacementAllocations = replacements.length ? allocateCancellationCents(Math.max(0, replacementRevenue), replacements.map(item => cents(item.price))) : [];
  const event = { id: options.id, version: 116, type: exchange ? 'exchange' : all ? 'total' : 'partial',
    date: options.date, createdAt: options.at, reason: options.reason.trim(), actor: options.actor || '',
    canceledContractValue: fromCents(contract - nextContract), canceledCostAmount: fromCents(selectedCost - replacementCost),
    revenueImpactAmount: fromCents(revenueImpact), profitImpactAmount: fromCents(revenueImpact - selectedCost + replacementCost),
    customerRefundAmount: fromCents(refund), storeImpactAmount: fromCents(storeRefund), refundAmount: fromCents(storeRefund),
    installmentReductionAmount: fromCents(debtReduction), interestReductionAmount: fromCents(interestReduction),
    returnedProductAmount: fromCents(returnedValue), replacementProductAmount: fromCents(replacementPrice),
    differenceAmount: fromCents(difference), differencePayment: quote, remainingContractValue: update.totalPrice,
    remainingToPay: fromCents(total(installments.filter(item => !item.paid).map(item => cents(item.amount)))),
    refundMethod: options.refundMethod || 'original', effectivePaidBeforeCancellation: fromCents(paid), storeNetBeforeCancellation: fromCents(paidNet),
    paymentMethod: sale.paymentMethod || null, isCardCancellation: !term && ['credit','debit'].includes(sale.paymentMethod),
    feeResponsibility: sale.feeConfig ? sale.feeConfig.type === 'com_juros' ? 'customer' : 'store' : null,
    valueChanges, nestedChanges, itemChanges,
    ...(update.saleType ? { typeChange: { before: sale.saleType, after: update.saleType, paymentMethodBefore: sale.paymentMethod || null } } : {}),
    items: selected.map((row, index) => ({ ...row.item, sourceItemIndex: row.index, quantity: row.selectedQuantity,
      price: fromCents(row.price), cost: fromCents(row.cost), amount: fromCents(row.price), canceledCostAmount: fromCents(row.cost), revenueAmount: fromCents(returnedAllocations[index]) })),
    replacements: replacements.map((item, index) => ({ ...item, revenueAmount: fromCents(replacementAllocations[index]) })) };
  update.cancellations = [...existing, event];
  update.lastCancellationAt = event.date; update.lastCancellationReason = event.reason;
  if (update.status === 'canceled') { update.cancelReason = event.reason; update.canceledAt = options.at; }
  const stock = new Map();
  for (const row of selected) if (row.item.productId) stock.set(String(row.item.productId), (stock.get(String(row.item.productId)) || 0) + row.selectedQuantity);
  for (const row of replacements) stock.set(String(row.productId), (stock.get(String(row.productId)) || 0) - row.quantity);
  return { update, event, installmentChanges, stockChanges: [...stock].map(([productId, quantity]) => ({ productId, quantity })),
    productAmount: fromCents(returnedValue), replacementAmount: fromCents(replacementPrice), quote,
    pendingBefore: fromCents(open), pendingAfter: event.remainingToPay };
}

export const buildPartialSaleCancellation = (sale, selections, options) => buildSaleAdjustment(sale,
  { ...options, purpose: 'refund', mode: 'partial', selections });

export const adjustmentPreviewToken = plan => JSON.stringify([
  plan.event.canceledContractValue, plan.event.customerRefundAmount, plan.event.storeImpactAmount,
  plan.event.replacementProductAmount, plan.update.totalCost, plan.quote, plan.installmentChanges
]);
