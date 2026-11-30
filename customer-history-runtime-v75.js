// Gerado por scripts/consolidate-legacy-runtime-v75.mjs — histórico de clientes consolidado.
import React from 'https://esm.sh/react@18.2.0';
import {
    ShoppingBag, Receipt, CreditCard, Banknote, QrCode
} from 'https://esm.sh/lucide-react@0.292.0';
import { formatCurrency, formatDate } from './utils.js?v=116';

const getSaleTypeLabel = sale => sale.saleType === 'direct' ? 'Venda no caixa' : 'Venda a prazo';

const formatSaleMoment = sale => {
    const date = formatDate(sale?.saleDate);
    if (sale?.saleDateTime) {
        const parsed = new Date(sale.saleDateTime);
        if (!Number.isNaN(parsed.getTime())) return date + ' · ' + parsed.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
    return date + ' · --:--';
};

const getPaymentLabel = sale => {
    if (sale.saleType !== 'direct') {
        const count = sale.installmentsCount || sale.installments?.length || 1;
        return `${count}x no crediário`;
    }

    const labels = {
        pix: 'PIX',
        money: 'Dinheiro',
        debit: 'Cartão de débito',
        credit: `Cartão de crédito${sale.cardInstallments > 1 ? ` · ${sale.cardInstallments}x` : ''}`
    };

    return labels[sale.paymentMethod] || 'Pagamento direto';
};

const getSaleStatus = sale => {
    if (sale.status === 'canceled') return { label: 'Cancelada', className: 'status-canceled' };
    if (sale.status === 'completed') return { label: 'Concluída', className: 'status-paid' };
    return { label: 'Em andamento', className: 'status-warning' };
};

export const getCustomerSales = (customer, sales) => {
    if (!customer || !Array.isArray(sales)) return [];
    const normalizedName = String(customer.name || '').trim().toUpperCase();

    return sales
        .filter(sale => {
            if (sale.customerId) return sale.customerId === customer.id;
            return normalizedName !== '' && String(sale.customerName || '').trim().toUpperCase() === normalizedName;
        })
        .sort((a, b) => String(b.saleDateTime || b.saleDate || '').localeCompare(String(a.saleDateTime || a.saleDate || '')));
};

export const CustomerPurchaseHistory = ({ customerSales }) => (
    customerSales.length === 0
        ? React.createElement('div', { className: 'empty-state py-12' },
            React.createElement('div', { className: 'empty-state-icon' }, React.createElement(ShoppingBag, { size: 22 })),
            React.createElement('p', { className: 'empty-state-title' }, 'Nenhuma compra encontrada'),
            React.createElement('p', { className: 'empty-state-copy' }, 'As vendas no caixa e a prazo deste cliente aparecerão aqui.')
        )
        : React.createElement('div', { className: 'customer-purchase-history' },
            React.createElement('div', { className: 'customer-purchase-history-header', 'aria-hidden': 'true' },
                React.createElement('span', null, 'Compra'),
                React.createElement('span', null, 'Pagamento'),
                React.createElement('span', null, 'Status'),
                React.createElement('span', null, 'Valor')
            ),
            customerSales.map(sale => {
                const saleStatus = getSaleStatus(sale);
                const itemCount = (sale.items || []).filter(item => Number(item.quantity) > 0).reduce((sum, item) => sum + Number(item.quantity), 0);
                const TypeIcon = sale.saleType === 'direct'
                    ? (sale.paymentMethod === 'pix' ? QrCode : sale.paymentMethod === 'money' ? Banknote : CreditCard)
                    : Receipt;

                return React.createElement('div', { key: sale.id, className: 'customer-purchase-row' },
                    React.createElement('div', { className: 'customer-purchase-main' },
                        React.createElement('div', { className: 'customer-purchase-icon' }, React.createElement(TypeIcon, { size: 18 })),
                        React.createElement('div', { className: 'min-w-0' },
                            React.createElement('strong', { className: 'text-sm text-slate-800 block' }, getSaleTypeLabel(sale)),
                            React.createElement('span', { className: 'text-xs text-slate-500 block mt-0.5' }, `${formatSaleMoment(sale)} · ${itemCount} ${itemCount === 1 ? 'item' : 'itens'}`)
                        )
                    ),
                    React.createElement('div', { className: 'customer-purchase-payment' },
                        React.createElement('span', { className: 'list-label-mobile' }, 'Pagamento'),
                        React.createElement('strong', null, getPaymentLabel(sale))
                    ),
                    React.createElement('div', { className: 'customer-purchase-status' },
                        React.createElement('span', { className: `status-badge ${saleStatus.className}` }, saleStatus.label)
                    ),
                    React.createElement('div', { className: 'customer-purchase-value' },
                        React.createElement('span', { className: 'list-label-mobile' }, 'Valor'),
                        React.createElement('strong', null, formatCurrency(sale.totalPrice || 0))
                    )
                );
            })
        )
);
