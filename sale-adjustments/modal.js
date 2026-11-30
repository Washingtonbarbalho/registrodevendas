import React, { useEffect, useRef, useState } from 'https://esm.sh/react@18.2.0';
import { RefreshCw, Trash2, Search } from 'https://esm.sh/lucide-react@0.292.0';
import { CommissionDialog } from '../commissions/dialog.js?v=116';
import { MoneyInput } from '../components.js?v=116';
import { addDays, analyzeCustomerCredit, formatCurrency, formatDate, getBrazilDateString, parseMoney } from '../utils.js?v=116';
import { adjustmentPreviewToken, buildSaleAdjustment, cancellationFingerprint, getCancelableSaleLines } from './core.js?v=116';

const h = React.createElement;
const field = (name, control) => h('label', { className: 'com-field' }, h('span', null, name), control);
const option = (value, text) => h('option', { key: value, value }, text);
const select = (name, value, change, choices, extra = {}) => field(name, h('select', { value, onChange: e => change(e.target.value), ...extra }, choices.map(([key, text]) => option(key, text))));
const number = (name, value, change, max) => field(name, h('input', { type: 'number', inputMode: 'numeric', min: 1, max, step: 1, value,
  onChange: e => change(e.target.value), required: true }));
const summary = (name, amount, extra = '') => h('div', { className: 'adjust116-summary-row ' + extra }, h('span', null, name), h('strong', null, formatCurrency(amount)));
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function SaleAdjustmentModal({ sale, mode, products, customers, sales, paymentSettings, onClose, onSave }) {
  const [purpose, setPurpose] = useState('refund');
  const [selected, setSelected] = useState({});
  const [replacements, setReplacements] = useState([]);
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('original');
  const [creditCustomerId, setCreditCustomerId] = useState(sale.customerId || '');
  const [manualCreditReason, setManualCreditReason] = useState('');
  const [payment, setPayment] = useState({ method: 'money', installments: '1', frequency: 'monthly', firstDueDate: addDays(getBrazilDateString(), 30),
    feeType: 'sem_juros', cardMode: 'presencial', brand: 'visa_master', waiveInterest: false });
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const date = getBrazilDateString();
  const changePayment = (key, value) => { setPayment(previous => ({ ...previous, [key]: value })); setConfirmed(false); };
  let lines = [], plan = null, previewError = '';
  const replacementRows = replacements.map(row => ({ ...row, unitCost: products.find(product => product.id === row.productId)?.costPrice ?? row.unitCost }));
  const selections = Object.entries(selected).filter(([, quantity]) => Number(quantity) > 0).map(([index, quantity]) => ({ index: Number(index), quantity: Number(quantity) }));
  const draft = { saleId: sale.id, mode, purpose, selections, replacements: purpose === 'exchange' ? replacementRows : [], differencePayment: payment,
    refundMethod, creditCustomerId, manualCreditReason, expectedFingerprint: cancellationFingerprint(sale) };
  try {
    lines = getCancelableSaleLines(sale);
    plan = buildSaleAdjustment(sale, { ...draft, id: 'preview', date, at: new Date().toISOString(), reason: reason.trim() || 'Prévia' }, paymentSettings);
    for (const change of plan.stockChanges) {
      const product = products.find(item => item.id === change.productId);
      if (!product || Number(product.quantity) + change.quantity < 0) throw new Error((product?.name || 'Produto') + ': estoque insuficiente para esta troca.');
    }
  } catch (failure) { previewError = failure.message; plan = null; }
  let pricingPlan = plan;
  if (!pricingPlan && purpose === 'exchange') {
    try {
      pricingPlan = buildSaleAdjustment(sale, { ...draft, differencePayment: { method: 'money' },
        id: 'preview', date, at: new Date().toISOString(), reason: 'Prévia' }, paymentSettings);
    } catch { /* A seleção dos produtos ainda está incompleta. */ }
  }
  const previewToken = plan ? adjustmentPreviewToken(plan) : '';
  useEffect(() => setConfirmed(false), [previewToken, draft.expectedFingerprint]);
  const creditCustomer = customers.find(customer => customer.id === (sale.customerId || creditCustomerId));
  const credit = plan?.quote.method === 'prazo' ? analyzeCustomerCredit(creditCustomer, plan.quote.charged, sales) : null;
  const choose = (index, quantity) => { setSelected(previous => ({ ...previous, [index]: quantity })); setConfirmed(false); };
  const addProduct = product => {
    const price = product.isPromo && product.promoStart <= date && product.promoEnd >= date ? product.promoPrice : product.salePrice;
    setReplacements(previous => [...previous, { productId: product.id, productName: product.name, productCode: product.code || '', quantity: 1,
      unitPrice: Number(price) || 0, unitCost: Number(product.costPrice) || 0 }]);
    setQuery(''); setConfirmed(false);
  };
  const updateReplacement = (index, patch) => {
    setReplacements(previous => previous.map((row, position) => position === index ? { ...row, ...patch } : row)); setConfirmed(false);
  };
  const submit = async event => {
    event.preventDefault();
    if (submitting.current) return;
    if (!plan || !confirmed || !reason.trim()) { setError(!reason.trim() ? 'Informe o motivo.' : previewError || 'Confira e confirme os valores da prévia.'); return; }
    submitting.current = true; setBusy(true); setError('');
    try {
      await onSave({ ...draft, id: 'sale-adjust-' + (globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2)),
        date, at: new Date().toISOString(), reason: reason.trim(), expectedPreview: adjustmentPreviewToken(plan) });
      onClose();
    } catch (failure) { setError(failure.message || 'Não foi possível gravar. Nenhum ajuste foi concluído.'); setConfirmed(false); }
    finally { submitting.current = false; setBusy(false); }
  };
  const matching = products.filter(product => normalize(product.name + ' ' + product.code).includes(normalize(query))).slice(0, 8);
  const actions = [h('button', { key: 'back', type: 'button', className: 'com-button', disabled: busy, onClick: onClose }, 'Voltar'),
    h('button', { key: 'save', type: 'submit', className: 'com-button com-submit', disabled: busy || !plan || !confirmed || !reason.trim() },
      busy ? 'Salvando...' : purpose === 'exchange' ? 'Confirmar troca' : 'Confirmar cancelamento')];
  return h(CommissionDialog, { title: mode === 'total' ? 'Cancelar venda inteira ou trocar' : 'Cancelar produtos ou trocar',
    subtitle: sale.customerName || 'Venda avulsa', icon: RefreshCw, onClose, busy, onSubmit: submit, actions },
    h('fieldset', { disabled: busy, className: 'adjust116-form' },
      h('div', { className: 'adjust116-purpose', role: 'group', 'aria-label': 'Como tratar os produtos' },
        h('button', { type: 'button', className: 'com-button', 'aria-pressed': purpose === 'refund', onClick: () => { setPurpose('refund'); setConfirmed(false); } }, 'Cancelar e devolver'),
        h('button', { type: 'button', className: 'com-button', 'aria-pressed': purpose === 'exchange', onClick: () => { setPurpose('exchange'); setConfirmed(false); } }, 'Trocar por outros produtos')),
      h('section', { className: 'adjust116-section' }, h('h3', null, mode === 'total' ? 'Produtos que serão retirados' : 'Selecione o que será retirado'),
        lines.map(row => h('div', { key: row.index, className: 'adjust116-item' },
          h('label', { className: 'adjust116-selection' },
            mode !== 'total' && h('input', { type: 'checkbox', checked: Number(selected[row.index]) > 0, onChange: e => choose(row.index, e.target.checked ? row.quantity : 0) }),
            h('span', null, h('strong', null, row.name), h('small', null, row.quantity + ' un. disponíveis · ' + formatCurrency(row.price / 100)))),
          mode !== 'total' && Number(selected[row.index]) > 0 ? number('Quantidade de ' + row.name, selected[row.index], value => choose(row.index, value), row.quantity)
            : mode === 'total' && h('strong', null, row.quantity + ' un.')))),
      purpose === 'exchange' && h('section', { className: 'adjust116-section' },
        h('h3', null, 'Produtos que o cliente vai receber'),
        field('Buscar produto por nome ou código', h('span', { className: 'adjust116-search' }, h(Search, { size: 17 }), h('input', {
          type: 'search', value: query, placeholder: 'Digite para adicionar à troca',
          onKeyDown: e => { if (e.key === 'Enter') e.preventDefault(); },
          onChange: e => { setQuery(e.target.value); setConfirmed(false); } }))),
        query.trim() && h('div', { className: 'adjust116-results' }, matching.length ? matching.map(product => h('button', {
          key: product.id, type: 'button', onClick: () => addProduct(product)
        }, h('strong', null, product.name), h('small', null, 'Estoque: ' + product.quantity + ' · ' + formatCurrency(product.salePrice)))) : h('p', null, 'Nenhum produto encontrado.')),
        replacements.map((row, index) => h('div', { key: index, className: 'adjust116-replacement' },
          h('div', { className: 'adjust116-replacement-heading' }, h('strong', null, row.productName),
            h('button', { type: 'button', className: 'com-button', 'aria-label': 'Retirar ' + row.productName + ' da troca', onClick: () => { setReplacements(previous => previous.filter((_, position) => position !== index)); setConfirmed(false); } }, h(Trash2, { size: 16 }))),
          h('div', { className: 'com-grid' }, number('Quantidade a entregar de ' + row.productName, row.quantity, value => updateReplacement(index, { quantity: Number(value) })),
            field('Preço unitário de ' + row.productName, h(MoneyInput, { value: row.unitPrice, onChange: value => updateReplacement(index, { unitPrice: parseMoney(value) }), className: 'pl-9' }))))),
        h('p', { className: 'com-muted' }, 'O estoque será ajustado pelos produtos retirados e pelos produtos entregues na mesma gravação.')),
      purpose === 'exchange' && pricingPlan?.event.differenceAmount > 0 && h('section', { className: 'adjust116-section' }, h('h3', null, 'Recebimento da diferença'),
        select('Como receber a diferença', payment.method, value => changePayment('method', value), [['money','Dinheiro'],['pix','PIX'],['debit','Cartão de débito'],['credit','Cartão de crédito'],['prazo','Crediário / carnê']]),
        ['debit','credit'].includes(payment.method) && h('div', { className: 'com-grid' },
          select('Cobrança no cartão', payment.cardMode, value => changePayment('cardMode', value), [['presencial','Presencial'],['link','Link de pagamento']]),
          select('Bandeira', payment.brand, value => changePayment('brand', value), [['visa_master','Visa / Master'],['outras','Outras bandeiras']]),
          payment.method === 'credit' && select('Parcelas no cartão', payment.installments, value => changePayment('installments', value), Array.from({ length: 12 }, (_, index) => [String(index + 1), (index + 1) + 'x'])),
          select('Taxa da operadora', payment.feeType, value => changePayment('feeType', value), [['sem_juros','Loja absorve a taxa'],['com_juros','Repassar taxa ao cliente']])),
        payment.method === 'prazo' && h(React.Fragment, null,
          !sale.customerId && select('Cliente para o crediário', creditCustomerId, setCreditCustomerId, [['','Selecione um cliente'], ...customers.map(customer => [customer.id, customer.name])]),
          h('div', { className: 'com-grid' },
            select('Frequência das novas parcelas', payment.frequency, value => { changePayment('frequency', value); changePayment('firstDueDate', addDays(date, value === 'weekly' ? 7 : value === 'biweekly' ? 15 : 30)); }, [['monthly','Mensal'],['biweekly','Quinzenal'],['weekly','Semanal']]),
            select('Quantidade de novas parcelas', payment.installments, value => changePayment('installments', value), Array.from({ length: 12 }, (_, index) => [String(index + 1), (index + 1) + 'x'])),
            field('Primeiro vencimento da diferença', h('input', { type: 'date', value: payment.firstDueDate, min: date, onChange: e => changePayment('firstDueDate', e.target.value), required: true }))),
          h('label', { className: 'adjust116-check' }, h('input', { type: 'checkbox', checked: payment.waiveInterest, onChange: e => changePayment('waiveInterest', e.target.checked) }), 'Dispensar os juros da diferença'),
          credit && !credit.approved && h('p', { className: 'com-warning' }, credit.reason),
          field('Motivo de liberação manual do crédito, se necessário', h('textarea', { value: manualCreditReason, rows: 2,
            onChange: e => setManualCreditReason(e.target.value), placeholder: 'Preencha apenas para liberar uma exceção às regras da loja' })))),
      plan && h('section', { className: 'adjust116-summary', 'aria-live': 'polite' }, h('h3', null, 'Prévia do ajuste'),
        summary('Produtos retirados, após descontos', plan.productAmount),
        purpose === 'exchange' && summary('Novos produtos', plan.replacementAmount),
        purpose === 'exchange' && summary(plan.event.differenceAmount > 0 ? 'Diferença dos produtos a receber' : plan.event.differenceAmount < 0 ? 'Diferença a favor do cliente' : 'Troca sem diferença', Math.abs(plan.event.differenceAmount)),
        plan.quote.charged > 0 && summary(plan.quote.method === 'prazo' ? 'Nova dívida da diferença, com juros' : 'Receber agora, com a taxa escolhida', plan.quote.charged, 'is-emphasis'),
        plan.quote.fee > 0 && summary('Taxa da operadora', plan.quote.fee),
        summary('Redução nas parcelas em aberto', plan.event.installmentReductionAmount),
        summary('Devolver ao cliente', plan.event.customerRefundAmount, 'is-emphasis'),
        summary('Novo total da venda', plan.update.totalPrice), summary('Saldo que ficará em aberto', plan.pendingAfter),
        (sale.saleType === 'prazo' || !sale.saleType) && h('p', { className: 'com-muted' }, 'A entrada de ' + formatCurrency(sale.entryAmount || 0) + ' e o histórico dos pagamentos serão mantidos.'),
        plan.installmentChanges.length > 0 && h('div', { className: 'adjust116-installments' }, plan.installmentChanges.map(row => h('div', { key: row.index },
          h('span', null, 'Parcela ' + row.number + ' · ' + formatDate(row.dueDate)), h('strong', null, formatCurrency(row.before) + ' → ' + formatCurrency(row.after))))),
        plan.quote.installments.map((item, index) => h('div', { key: 'new-' + index, className: 'adjust116-summary-row' }, h('span', null, 'Nova parcela da diferença · ' + formatDate(item.dueDate)), h('strong', null, formatCurrency(item.amount))))),
      previewError && h('p', { className: 'com-warning', role: 'status' }, previewError),
      plan?.event.customerRefundAmount > 0 && select('Forma da devolução ao cliente', refundMethod, setRefundMethod, [['original','Estorno pela forma original'],['pix','PIX'],['money','Dinheiro'],['transfer','Transferência']]),
      field('Motivo da troca ou do cancelamento', h('textarea', { value: reason, rows: 2, required: true, onChange: e => setReason(e.target.value) })),
      h('label', { className: 'adjust116-check' }, h('input', { type: 'checkbox', checked: confirmed, onChange: e => setConfirmed(e.target.checked) }),
        plan?.event.customerRefundAmount > 0 || plan?.quote.charged > 0 && plan.quote.method !== 'prazo'
          ? 'Conferi os valores e confirmo que os recebimentos e as devoluções indicados já foram realizados.'
          : 'Conferi os produtos, o estoque e os valores deste ajuste.'),
      h('p', { className: 'com-muted' }, 'O registro atualiza a venda e o financeiro. Transferências, pagamentos e estornos no cartão devem ser feitos no banco ou na operadora.'),
      error && h('p', { className: 'com-warning', role: 'alert' }, error)));
}
