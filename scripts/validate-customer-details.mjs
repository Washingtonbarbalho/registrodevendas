import assert from 'node:assert/strict';
import { renderComponent, nodes, find, caption, button } from './render-component.mjs';
import * as utils from '../utils.js';

const customer = {
  id: 'exemplo', name: 'Cliente Teste', phone: '(00) 90000-0000', document: '000.000.000-00',
  birthDate: '1990-01-02', profession: 'Profissão de teste', income: 0,
  cep: '00000-000', street: 'Rua Um', number: 0, complement: 'Sala A', neighborhood: 'Centro',
  cityState: 'Sobral - CE', reference: 'Praça de teste', createdAt: { seconds: 1699999999 },
  creditLimit: 500, creditIgnoreOverdue: true, creditUpdatedAt: '2025-04-01T14:00:00Z'
};
const sales = [
  { id: 'nova', customerId: customer.id, saleType: 'direct', saleDate: '2025-06-15', saleDateTime: '2025-06-15T14:30:00', totalPrice: 65, paymentMethod: 'pix', status: 'completed' },
  { id: 'antiga', customerName: ' cliente teste ', saleDate: '2025-06-14', saleType: 'prazo', status: 'canceled', totalPrice: 20 },
  { id: 'outra', customerId: 'outro', customerName: customer.name, saleDate: '2025-06-16' }
];
const iconNames = 'X Search Phone FileText MapPin ShieldCheck ChevronRight Plus Users Lock Edit2 Trash2 SlidersHorizontal ShoppingBag Receipt CreditCard Banknote QrCode';
const bindings = {
  ...Object.fromEntries(iconNames.split(' ').map(icon => [icon, icon])), ...utils,
  createPortal: tree => tree, document: { body: {} }, Pagination: 'Pagination', MoneyInput: 'MoneyInput',
  originalModule: {}
};
const customerSales = renderComponent('customer-history-runtime-v75.js', 'getCustomerSales', bindings);
const details = renderComponent('modals-runtime-v75.js', 'CustomerDetailsModal', {
  ...bindings,
  getCustomerSales: customerSales, CustomerPurchaseHistory: 'CustomerPurchaseHistory'
});
const list = renderComponent('aba-clientes-runtime-v75.js', 'AbaClientes', { ...bindings, CustomerDetailsModal: 'CustomerDetailsModal' });
const history = renderComponent('customer-history-runtime-v75.js', 'CustomerPurchaseHistory', bindings);
let edited, deleted;
let props = {
  customers: [customer], sortedCustomers: [customer], paginatedCustomers: [customer], customerSearch: '', customersPage: 1,
  sales, ITEMS_PER_PAGE: 10, setCustomerModalData: data => { edited = data; }, requestDelete: (...args) => { deleted = args; }
};
const modalProps = () => find(list(props), node => node.type === 'CustomerDetailsModal').props;
const row = find(list(props), node => node.props['aria-haspopup'] === 'dialog');
assert.equal(row.type, 'button');
assert.equal(row.props['aria-label'], 'Abrir cadastro de Cliente Teste');
assert.equal(nodes(row).filter(node => node.type === 'button').length, 1);
assert.doesNotMatch(caption(list(props)), /Configurar crédito|Editar cliente|Excluir cliente/);
assert.equal(modalProps().isOpen, false);
row.props.onClick({ currentTarget: { focus() {} } });
assert.equal(modalProps().isOpen, true);

props = { ...props, sortedCustomers: [], paginatedCustomers: [] };
assert.equal(modalProps().customer.id, customer.id);
const overview = details(modalProps());
assert.equal(overview.type, 'dialog');
for (const field of ['name','phone','document','profession','cep','street','complement','neighborhood','cityState','reference']) {
  assert.ok(caption(overview).includes(customer[field]), field);
}
assert.match(caption(overview), /Rua Um, 0, Sala A/);
assert.ok(caption(overview).includes(utils.formatCurrency(0)));
assert.ok(caption(overview).includes(utils.formatDate(customer.birthDate)));
assert.match(caption(overview), /Data do cadastro/);
assert.match(caption(overview), /Crédito atualizado em/);
assert.match(caption(overview), /Compras realizadas1/);
assert.ok(caption(overview).includes(utils.formatCurrency(65)));
assert.ok(caption(overview).includes(utils.formatCurrency(500)));
button(overview, 'Histórico de compras (2)').props.onClick();
const purchaseList = find(details(modalProps()), node => node.type === 'CustomerPurchaseHistory');
assert.deepEqual(purchaseList.props.customerSales.map(sale => sale.id), ['nova','antiga']);
const purchases = caption(history(purchaseList.props));
assert.match(purchases, /14:30/);
assert.match(purchases, /Cancelada/);
assert.match(purchases, /PIX/);
button(details(modalProps()), 'Cadastro e crédito').props.onClick();
button(details(modalProps()), 'Editar cliente').props.onClick();
assert.deepEqual(edited, { open: true, data: customer });
props = { ...props, customerActionOpen: true };
assert.equal(modalProps().isOpen, false);
const updated = { ...customer, name: 'Nome atualizado' };
props = { ...props, customerActionOpen: false, customers: [updated] };
assert.equal(modalProps().customer.name, updated.name);
button(details(modalProps()), 'Configurar crédito').props.onClick();
assert.equal(modalProps().isOpen, false);
button(list(props), 'Cancelar').props.onClick();
assert.equal(modalProps().isOpen, true);
button(details(modalProps()), 'Excluir cliente permanentemente').props.onClick();
assert.deepEqual(deleted, ['customer', customer.id]);
props = { ...props, customers: [] };
assert.equal(modalProps().isOpen, false);
console.log('Linha do cliente, cadastro completo, histórico, edição, crédito e exclusão validados.');
