// Aplicação consolidada v116 — código-fonte principal do sistema.
import React, { useState, useEffect, useMemo } from 'https://esm.sh/react@18.2.0';
import { createRoot } from 'https://esm.sh/react-dom@18.2.0/client';
import { Users, User, LogOut, Lock, LayoutDashboard, Receipt, WalletCards, Package, Contact, Store, BadgePercent, Banknote, MoreHorizontal, Plus } from 'https://esm.sh/lucide-react@0.292.0';

// Firebase
import { app, db, auth, APP_ID } from './firebase-config.js?v=116';
import { collection, onSnapshot, query, doc, getDoc, getDocFromServer, updateDoc, deleteDoc, addDoc, serverTimestamp, setDoc, runTransaction, writeBatch } from './firestore-runtime-v94.js?v=116';
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

// Utils
import { getCurrentMonthStart, getCurrentMonthEnd, getBrazilDateString, addDays, formatCurrency, formatDate, filterCustomers } from './utils.js?v=116';
import { aggregateSaleItems, buildSaleInventoryPlan } from './inventory-reliability-v69.js?v=116';
import { applyInstallmentPayment, applySelectedInstallmentsPayment, buildSalePaymentEvents, buildFinancialLedger, calculatePurchaseReturnFinancialSplit, fromCents, getHistoryCashAmount, getInstallmentFaceAmount, getRealizedSalesProfit, getSalesAccrualSummary, isTermSale, money, normalizeSaleMoney, reverseInstallmentPayment, sumMoney, summarizeFinancialLedger, toCents } from './financial-core-v70.js?v=116';

// Modais
import { 
    UserProfileModal, CustomerFormModal, ProductDetailsModal, EditInstallmentModal, 
    SaleDetailsModal, InstallmentListModal, PaymentConfirmationModal,
    ConfirmModal, WhatsAppChooserModal, ProductModal
} from './modals-runtime-v75.js?v=116';
import { StockMovementModal } from './stock-movement-modal-v68.js?v=116';

// Telas Secundárias
import { AdminAccessButton, AdminUsersPanel, accessStatus } from './auth-admin.js?v=116';
import { AuthScreen } from './auth-screen-v71.js?v=116';
import { NewSaleScreen } from './nova-venda-runtime-v75.js?v=116';

// Abas do Dashboard
import { AbaVisaoGeral } from './aba-visao-geral-fixed.js?v=116';
import { AbaVendas } from './aba-vendas-v71.js?v=116';
import { AbaProdutos } from './aba-produtos-v67.js?v=116';
import { AbaClientes } from './aba-clientes-runtime-v75.js?v=116';
import { AbaTaxas } from './aba-taxas.js?v=116';
import { AbaFinanceiro } from './aba-financeiro-v68.js?v=116';
import { BatchStockModal } from './batch-stock-modal-v68.js?v=116';
import { AbaRelatorios } from './aba-relatorios-v73.js?v=116';
import { AbaComercial } from './aba-comercial-v74.js?v=116';
import { normalizePaymentSettings } from './payment-settings.js?v=116';
import { shareInstallmentBookletPdf, shareSalePdf } from './sale-pdf-v65.js?v=116';
import { readSharedAnalysisPeriod, resolveAnalysisPeriod, writeSharedAnalysisPeriod } from './analysis-period-v79.js?v=116';
import { cancelCommission, readBook, recordTransition } from './commissions/core.js?v=116';
import { archiveBeforeDelete, bookFrom, createSaleCommission, postCommission, stampFor } from './commissions/store.js?v=116';
import { CommissionTab } from './commissions/tab.js?v=116';
import { SaleAdjustmentModal } from './sale-adjustments/modal.js?v=116';
import { saveSaleAdjustment } from './sale-adjustments/store.js?v=116';
import { cancellationFingerprint } from './sale-adjustments/core.js?v=116';

// Exceção temporária desativada: somente vendas canceladas podem ser excluídas.
// O filtro de registros excluídos deve continuar ativo ao desativar esta opção.
const TEMPORARY_SALE_DELETION_ENABLED = false;
const EMPTY_PAYMENT_MODAL = Object.freeze({
    open: false,
    saleId: null,
    index: null,
    indices: [],
    item: null,
    items: [],
    isLast: false,
    source: null,
    txid: ''
});

const buildReceiptPixTxid = (sale, suffix = '') => {
    const contract = sale?.id ? `VP${String(sale.id).slice(-5).toUpperCase()}` : 'VP00000';
    return `${contract}${suffix}`.replace(/[^A-Z0-9]/gi, '').slice(0, 25);
};

const Dashboard = ({ user, userProfile, onLogout }) => {
    const [view, setView] = useState('dashboard');
    const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
    const [showAdminPanel, setShowAdminPanel] = useState(false);

    useEffect(() => {
        if (!mobileMoreOpen) return undefined;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const closeOnEscape = event => {
            if (event.key === 'Escape') setMobileMoreOpen(false);
        };
        const closeOnDesktop = () => {
            if (window.innerWidth >= 1024) setMobileMoreOpen(false);
        };
        window.addEventListener('keydown', closeOnEscape);
        window.addEventListener('resize', closeOnDesktop);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', closeOnEscape);
            window.removeEventListener('resize', closeOnDesktop);
        };
    }, [mobileMoreOpen]);
    const [customers, setCustomers] = useState([]);
    const [products, setProducts] = useState([]);
    const [sales, setSales] = useState([]);
    const commissionBook = useMemo(() => readBook(userProfile?.financialData?.commissionBook), [userProfile?.financialData?.commissionBook]);
    const commissionProfileRef = () => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'profile', 'info');
    const commissionStamp = (day = getBrazilDateString()) => stampFor(user, userProfile?.name, day);
    const saveCommissionCommand = command => postCommission({
        db, runTransaction, profileRef: commissionProfileRef(), user, name: userProfile?.name, today: getBrazilDateString(),
        saleRef: id => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', id)
    }, command);
    const [paymentSettings, setPaymentSettings] = useState(() => normalizePaymentSettings(userProfile?.paymentSettings));
    const [loadingData, setLoadingData] = useState(true);
    
    const [newSaleMode, setNewSaleMode] = useState(null);

    const [dashPeriod, setDashPeriod] = useState(() => readSharedAnalysisPeriod(user.uid).period);
    const [dashStartDate, setDashStartDate] = useState(() => readSharedAnalysisPeriod(user.uid).startDate);
    const [dashEndDate, setDashEndDate] = useState(() => readSharedAnalysisPeriod(user.uid).endDate);

    const ITEMS_PER_PAGE = 10;
    const [productsPage, setProductsPage] = useState(1);
    const [customersPage, setCustomersPage] = useState(1);

    const [productSearch, setProductSearch] = useState('');
    const [customerSearch, setCustomerSearch] = useState('');

    const [productDetailsData, setProductDetailsData] = useState({ open: false, data: null });
    const [productModalData, setProductModalData] = useState({ open: false, data: null });
    const [stockMovementData, setStockMovementData] = useState({ open: false, data: null });
    const [batchStockOpen, setBatchStockOpen] = useState(false);

    const [customerModalData, setCustomerModalData] = useState({ open: false, data: null });
    const [profileModalOpen, setProfileModalOpen] = useState(false);
    
    const [selectedSaleDetail, setSelectedSaleDetail] = useState(null);
    const activeSaleDetails = selectedSaleDetail
        ? sales.find(sale => sale.id === selectedSaleDetail.id)
            || (selectedSaleDetail.__pendingSync ? selectedSaleDetail : null)
        : null;

    const [deleteModal, setDeleteModal] = useState({ open: false, type: null, id: null });
    const [cancelModal, setCancelModal] = useState({ open: false, saleId: null, reason: '' });
    
    const [editInstallmentModal, setEditInstallmentModal] = useState({ open: false, saleId: null, installmentIndex: null, data: null });
    const [installmentListModal, setInstallmentListModal] = useState({ open: false, type: null, data: [] });
    const [paymentModal, setPaymentModal] = useState({ ...EMPTY_PAYMENT_MODAL });
    const [deletePaymentModal, setDeletePaymentModal] = useState({ open: false, saleId: null, instIndex: null, histIndex: null, historyItem: null });
    
    const [waChooserModal, setWaChooserModal] = useState({ open: false, phone: '', message: '', pdfData: null, title: '', description: '' });
    useEffect(() => {
        const customersRef = collection(db, 'artifacts', APP_ID, 'users', user.uid, 'customers');
        const productsRef = collection(db, 'artifacts', APP_ID, 'users', user.uid, 'products');
        const salesRef = collection(db, 'artifacts', APP_ID, 'users', user.uid, 'sales');
        const profileRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'profile', 'info');
        
        const unsubC = onSnapshot(query(customersRef), s => setCustomers(s.docs.map(d => ({id:d.id, ...d.data()}))));
        const unsubP = onSnapshot(query(productsRef), s => setProducts(s.docs.map(d => ({id:d.id, ...d.data()}))));
        const unsubS = onSnapshot(query(salesRef), s => { setSales(s.docs.map(d => ({id:d.id, ...d.data()})).filter(sale => sale.deleted !== true)); setLoadingData(false); });
        const unsubSettings = onSnapshot(
            profileRef,
            snapshot => setPaymentSettings(normalizePaymentSettings(snapshot.data()?.paymentSettings)),
            error => {
                console.error('Erro ao carregar taxas e juros:', error);
                setPaymentSettings(normalizePaymentSettings());
            }
        );
        return () => { unsubC(); unsubP(); unsubS(); unsubSettings(); };
    }, [user.uid]);

    useEffect(() => {
        if (dashPeriod === 'custom') return;
        const selected = resolveAnalysisPeriod(dashPeriod, getBrazilDateString());
        setDashStartDate(selected.startDate);
        setDashEndDate(selected.endDate);
    }, [dashPeriod]);
    useEffect(() => {
        writeSharedAnalysisPeriod(user.uid, { period: dashPeriod, startDate: dashStartDate, endDate: dashEndDate });
    }, [user.uid, dashPeriod, dashStartDate, dashEndDate]);
    useEffect(() => setProductsPage(1), [productSearch]);
    useEffect(() => setCustomersPage(1), [customerSearch]);


    const sortedProducts = useMemo(() => {
        const compareProducts = (a, b) => {
            const aHasStock = (Number(a.quantity) || 0) > 0;
            const bHasStock = (Number(b.quantity) || 0) > 0;
            if (aHasStock !== bHasStock) return aHasStock ? -1 : 1;
            return String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', { sensitivity: 'base' });
        };
        const list = [...products].sort(compareProducts);
        if (!productSearch) return list;
        const term = productSearch.toLowerCase();
        return list.filter(p => String(p.name || '').toLowerCase().includes(term) || String(p.code || '').includes(productSearch));
    }, [products, productSearch]);

    const sortedCustomers = useMemo(() => {
        return [...filterCustomers(customers, customerSearch)].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    }, [customers, customerSearch]);

    const dashboardTotals = useMemo(() => {
        const validSales = sales.filter(sale => sale.status !== 'canceled');
        const accrual = getSalesAccrualSummary(sales, dashStartDate, dashEndDate);
        const saleCash = summarizeFinancialLedger(buildFinancialLedger({ sales }), dashStartDate, dashEndDate);
        const overdueList = [];
        const upcomingList = [];
        const today = getBrazilDateString();
        const nextWeek = addDays(today, 7);

        validSales.forEach(sale => {
            (sale.installments || []).forEach((installment, index) => {
                if (installment.paid || toCents(installment.amount) <= 0) return;
                const itemData = {
                    ...installment,
                    sale,
                    saleId: sale.id,
                    customerName: sale.customerName,
                    customerPhone: sale.customerPhone,
                    installmentIndex: index,
                    isOverdue: installment.dueDate < today
                };
                if (installment.dueDate < today) overdueList.push(itemData);
                else if (installment.dueDate <= nextWeek) upcomingList.push(itemData);
            });
        });

        const termInstallments = validSales.filter(isTermSale)
            .flatMap(sale => (sale.installments || []).filter(installment => !installment.paid));

        return {
            totalReceivable: sumMoney(termInstallments, installment => installment.amount),
            totalReceived: saleCash.balance,
            totalOverdue: sumMoney(overdueList, installment => installment.amount),
            totalUpcoming: sumMoney(upcomingList, installment => installment.amount),
            estimatedProfit: accrual.profit,
            realProfit: getRealizedSalesProfit(sales, dashStartDate, dashEndDate),
            overdueList,
            upcomingList
        };
    }, [sales, dashStartDate, dashEndDate]);

    const handleSaveProduct = async (data) => {
        if (productModalData.data) {
            await updateDoc(doc(db, 'artifacts', APP_ID, 'users', user.uid, 'products', productModalData.data.id), data);
        } else {
            await addDoc(collection(db, 'artifacts', APP_ID, 'users', user.uid, 'products'), { ...data, createdAt: serverTimestamp() });
        }
        setProductModalData({ open: false, data: null });
        if (productDetailsData.open && productModalData.data) {
            const updatedProduct = { ...productModalData.data, ...data };
            setProductDetailsData({ open: true, data: updatedProduct });
        }
    };

    const handleStockMovement = async (productId, movementInfo) => {
        const productRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'products', productId);
        const p = products.find(prod => prod.id === productId);
        if (!p) return;

        const currentQty = parseInt(p.quantity) || 0;
        const currentCost = parseFloat(p.costPrice) || 0;
        const movQty = parseInt(movementInfo.quantity) || 0;
        const movCost = parseFloat(movementInfo.unitCost) || 0;
        const movType = movementInfo.type; 

        let newQty = currentQty;
        let newCost = currentCost;
        let isEntry = ['compra', 'ajuste_entrada', 'devolucao'].includes(movType);

        if (movQty <= 0) return alert('Informe uma quantidade inteira maior que zero.');
        if (!isEntry && movQty > currentQty) return alert('Estoque disponível é ' + currentQty + ' un.');

        if (isEntry) {
            newQty = currentQty + movQty;
            if (movType === 'compra' && movQty > 0) {
                const totalCurrentValue = currentQty * currentCost;
                const totalAddedValue = movQty * movCost;
                newCost = (totalCurrentValue + totalAddedValue) / newQty;
            }
        } else {
            newQty = currentQty - movQty;
        }

        const movementDate = new Date().toISOString();
        if (movType === 'devolucao_fornecedor') {
            const purchaseId = movementInfo.purchaseMovementId;
            const purchase = (p.movements || []).find(movement => movement.id === purchaseId && movement.type === 'compra');
            if (!purchase) return alert('Compra de origem não encontrada.');
            if (movQty > currentQty) return alert('Não há estoque suficiente para devolver esta quantidade.');

            const previousEvents = Array.isArray(purchase.financialCancellations) ? purchase.financialCancellations : [];
            const alreadyReturned = previousEvents.reduce((sum, event) => sum + (parseInt(event.quantity, 10) || 0), 0);
            const purchaseQty = parseInt(purchase.quantity, 10) || 0;
            const remainingReturn = Math.max(0, purchaseQty - alreadyReturned);
            if (movQty > remainingReturn) return alert('A quantidade informada é maior que o saldo disponível desta compra.');

            const purchaseUnitCost = Number(purchase.unitCost) || 0;
            const originalPurchaseAmount = Math.round(((purchaseQty * purchaseUnitCost) + Number.EPSILON) * 100) / 100;
            const eventAmount = Math.round(((movQty * purchaseUnitCost) + Number.EPSILON) * 100) / 100;
            const paymentPlan = Array.isArray(purchase.financialInstallments) ? purchase.financialInstallments : [];
            const batchPurchaseTotal = Math.max(originalPurchaseAmount, Number(purchase.batchTotal) || originalPurchaseAmount);
            const paymentEntryAmount = ['credit', 'term'].includes(purchase.paymentMethod)
                ? Math.max(0, Number(purchase.paymentEntryAmount) || 0)
                : 0;
            const paidPlanAmount = paymentPlan.length
                ? paymentEntryAmount + paymentPlan.filter(item => item && item.paid).reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
                : (purchase.financialPaid ? batchPurchaseTotal : paymentEntryAmount);
            const productShare = batchPurchaseTotal > 0 ? originalPurchaseAmount / batchPurchaseTotal : 1;
            const paidAmount = Math.round(((paidPlanAmount * productShare) + Number.EPSILON) * 100) / 100;
            const priorAccountReductions = previousEvents.reduce((sum, event) => {
                if (event && event.accountReductionAmount !== undefined) return sum + (Number(event.accountReductionAmount) || 0);
                return sum + (event && event.hadCashOut === false ? (Number(event.amount) || 0) : 0);
            }, 0);
            const { accountReductionAmount, cashRefundAmount } = calculatePurchaseReturnFinancialSplit({
                purchaseAmount: originalPurchaseAmount,
                paidAmount,
                priorAccountReductions,
                returnAmount: eventAmount
            });

            const event = {
                id: 'supplier-return-' + Date.now(),
                date: movementDate.split('T')[0],
                createdAt: movementDate,
                reason: movementInfo.notes || 'Devolução ao fornecedor',
                quantity: movQty,
                amount: eventAmount,
                accountReductionAmount,
                cashRefundAmount,
                hadCashOut: cashRefundAmount > 0
            };
            const totalReturned = alreadyReturned + movQty;
            const updatedPurchase = {
                ...purchase,
                financialCancellations: [...previousEvents, event],
                financialCanceled: totalReturned >= purchaseQty,
                financialPartiallyCanceled: totalReturned < purchaseQty,
                financialCanceledAt: totalReturned >= purchaseQty ? event.date : (purchase.financialCanceledAt || null),
                financialCanceledAtDateTime: totalReturned >= purchaseQty ? movementDate : (purchase.financialCanceledAtDateTime || null),
                financialCancelReason: totalReturned >= purchaseQty ? event.reason : (purchase.financialCancelReason || '')
            };
            const returnMovement = {
                id: 'return-' + Date.now(),
                type: 'devolucao_fornecedor',
                quantity: movQty,
                unitCost: purchaseUnitCost,
                date: movementDate,
                previousQty: currentQty,
                newQty: currentQty - movQty,
                notes: event.reason,
                linkedPurchaseMovementId: purchase.id
            };
            const updatedMovements = (p.movements || []).map(movement => movement.id === purchase.id ? updatedPurchase : movement).concat(returnMovement);
            await updateDoc(productRef, { quantity: currentQty - movQty, movements: updatedMovements });
            setStockMovementData({ open: false, data: null });
            setProductDetailsData({ open: true, data: { ...p, quantity: currentQty - movQty, movements: updatedMovements } });
            return;
        }

        const purchasePaymentMethod = movType === 'compra' ? (movementInfo.paymentMethod || 'pix') : null;
        const purchaseDeferred = movType === 'compra' && (purchasePaymentMethod === 'credit' || purchasePaymentMethod === 'term');
        const purchaseTotal = movType === 'compra' ? money(movQty * movCost) : 0;
        const paymentEntryAmount = purchaseDeferred ? money(Math.max(0, Number(movementInfo.paymentEntryAmount) || 0)) : 0;
        if (purchaseDeferred && toCents(paymentEntryAmount) >= toCents(purchaseTotal)) {
            return alert('A entrada deve ser menor que o total da compra. Para pagar o valor inteiro agora, escolha Dinheiro, PIX ou Cartão de débito.');
        }
        const paymentFinancedAmount = purchaseDeferred
            ? fromCents(Math.max(0, toCents(purchaseTotal) - toCents(paymentEntryAmount)))
            : 0;
        const rawInstallments = purchaseDeferred && Array.isArray(movementInfo.paymentInstallments) ? movementInfo.paymentInstallments : [];
        const paymentInstallments = rawInstallments.map((item, index) => ({
            number: parseInt(item && item.number, 10) || index + 1,
            dueDate: String((item && item.dueDate) || movementInfo.paymentDueDate || '').split('T')[0],
            amount: Math.round(((Number(item && item.amount) || 0) + Number.EPSILON) * 100) / 100,
            paid: false,
            paidAt: null,
            paidAtDateTime: null
        }));
        if (purchaseDeferred && toCents(sumMoney(paymentInstallments, item => item.amount)) !== toCents(paymentFinancedAmount)) {
            return alert('O valor das parcelas não corresponde ao saldo restante da compra. Revise a entrada e o parcelamento.');
        }
        const newMovement = {
            id: Date.now().toString(),
            type: movType,
            quantity: movQty,
            unitCost: isEntry && movType === 'compra' ? movCost : 0,
            date: movementDate,
            previousQty: currentQty,
            newQty,
            notes: movementInfo.notes || '',
            paymentMethod: purchasePaymentMethod,
            paymentEntryAmount,
            paymentFinancedAmount,
            paymentEntryPaidAt: purchaseDeferred && toCents(paymentEntryAmount) > 0 ? movementDate.split('T')[0] : null,
            paymentEntryPaidAtDateTime: purchaseDeferred && toCents(paymentEntryAmount) > 0 ? movementDate : null,
            paymentDueDate: purchaseDeferred ? (movementInfo.paymentDueDate || null) : null,
            paymentFirstDueDate: purchaseDeferred ? (movementInfo.paymentDueDate || null) : null,
            paymentInstallmentsCount: purchaseDeferred ? Math.max(1, parseInt(movementInfo.paymentInstallmentsCount, 10) || paymentInstallments.length || 1) : 1,
            financialInstallments: purchaseDeferred ? paymentInstallments : [],
            financialPaid: movType === 'compra' ? !purchaseDeferred : null,
            financialPaidAt: movType === 'compra' && !purchaseDeferred ? movementDate.split('T')[0] : null,
            financialPaidAtDateTime: movType === 'compra' && !purchaseDeferred ? movementDate : null
        };
        const updatedMovements = p.movements ? [...p.movements, newMovement] : [newMovement];
        await updateDoc(productRef, { quantity: newQty, costPrice: newCost, movements: updatedMovements });
        setStockMovementData({ open: false, data: null });
        setProductDetailsData({ open: true, data: { ...p, quantity: newQty, costPrice: newCost, movements: updatedMovements } });
    };

    const handleSaveCustomer = async (data) => {
        if (customerModalData.data) await updateDoc(doc(db, 'artifacts', APP_ID, 'users', user.uid, 'customers', customerModalData.data.id), data);
        else await addDoc(collection(db, 'artifacts', APP_ID, 'users', user.uid, 'customers'), { ...data, createdAt: serverTimestamp() });
        setCustomerModalData({ open: false, data: null });
    };
    
    const handleAddSale = async (data) => {
        const saleRef = doc(collection(db, 'artifacts', APP_ID, 'users', user.uid, 'sales'));
        const { commissionDraft, ...saleData } = data;
        const normalizedSale = normalizeSaleMoney(saleData);
        const requestedItems = aggregateSaleItems(normalizedSale.items);

        try {
            await runTransaction(db, async transaction => {
                const productRefs = requestedItems.map(item => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'products', item.productId));
                const productSnapshots = await Promise.all(productRefs.map(productRef => transaction.get(productRef)));
                const inventoryRecords = productSnapshots.map((snapshot, index) => snapshot.exists() ? {
                    productId: requestedItems[index].productId,
                    quantity: snapshot.data().quantity,
                    name: snapshot.data().name
                } : null).filter(Boolean);
                const inventoryPlan = buildSaleInventoryPlan(requestedItems, inventoryRecords);
                if (commissionDraft) {
                    const profile = await transaction.get(commissionProfileRef());
                    normalizedSale.commission = createSaleCommission({ ...normalizedSale, id: saleRef.id }, commissionDraft,
                        bookFrom(profile), commissionStamp(normalizedSale.saleDate));
                }

                transaction.set(saleRef, {
                    ...normalizedSale,
                    inventoryOperationId: saleRef.id,
                    inventoryCommittedAt: serverTimestamp()
                });
                inventoryPlan.forEach((plan, index) => {
                    transaction.update(productRefs[index], {
                        quantity: plan.newQuantity,
                        inventoryUpdatedAt: serverTimestamp()
                    });
                });
            });
            setSelectedSaleDetail({
                ...normalizedSale,
                id: saleRef.id,
                inventoryOperationId: saleRef.id,
                __pendingSync: true
            });
            setNewSaleMode(null);
            setView('sales');
            return saleRef.id;
        } catch (error) {
            console.error('Venda não concluída:', error);
            if (error?.name === 'InventoryReliabilityError' || commissionDraft) throw error;
            throw new Error('Não foi possível concluir a venda. Nenhuma venda ou baixa de estoque foi gravada. Tente novamente.');
        }
    };

    const handleCancelSaleLogic = async (saleId, reason, expectedFingerprint = '') => {
        const saleRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', saleId);
        await runTransaction(db, async transaction => {
            const saleSnapshot = await transaction.get(saleRef);
            if (!saleSnapshot.exists() || saleSnapshot.data().deleted === true) throw new Error('A venda não foi encontrada.');
            const sale = { ...saleSnapshot.data(), id: saleId };
            if (sale.status === 'canceled') throw new Error('Esta venda já foi cancelada.');
            if (expectedFingerprint && cancellationFingerprint(sale) !== expectedFingerprint) throw new Error('A venda foi atualizada. Confira a prévia antes de confirmar.');
            const roundMoney = value => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;
            const historyAmount = item => !item || item.type === 'abatement' ? 0 : roundMoney((Number(item.amount) || 0) + (item.type === 'full_surplus' ? (Number(item.surplus) || 0) : 0));
            const getUnitPrice = item => Number(item?.unitPrice) > 0 ? Number(item.unitPrice) : roundMoney((Number(item?.price) || 0) / Math.max(1, parseInt(item?.quantity, 10) || 1));
            const getUnitCost = item => Number(item?.unitCost) > 0 ? Number(item.unitCost) : roundMoney((Number(item?.cost) || 0) / Math.max(1, parseInt(item?.quantity, 10) || 1));
            const allocateMoney = (total, rows) => {
                const totalCents = Math.max(0, Math.round(roundMoney(total) * 100));
                const weights = rows.map(row => Math.max(0, row.unitPrice * row.quantity));
                const weightTotal = weights.reduce((sum, value) => sum + value, 0);
                if (!rows.length || totalCents <= 0 || weightTotal <= 0) return rows.map(() => 0);
                let used = 0;
                return rows.map((row, index) => {
                    const cents = index === rows.length - 1 ? totalCents - used : Math.floor(totalCents * (weights[index] / weightTotal));
                    used += cents;
                    return cents / 100;
                });
            };
            const receivedOnTermSale = (() => {
                let total = Number(sale.entryAmount) || 0;
                (sale.installments || []).forEach(inst => {
                    const history = Array.isArray(inst.history) ? inst.history : [];
                    if (history.length) history.forEach(item => { total += historyAmount(item); });
                    else if (inst.paid && inst.paidAt) total += Number(inst.originalAmount || inst.amount) || 0;
                });
                return roundMoney(total);
            })();

            const items = (Array.isArray(sale.items) ? sale.items : []).map(item => ({
                item,
                quantity: Math.max(0, parseInt(item.quantity, 10) || 0),
                unitPrice: getUnitPrice(item),
                unitCost: getUnitCost(item)
            })).filter(row => row.quantity > 0);
            const canceledCostAmount = roundMoney(items.reduce((sum, row) => sum + row.unitCost * row.quantity, 0));
            const currentContractValue = roundMoney(sale.totalPrice);
            const isDirectSale = sale.saleType === 'direct';
            const isCardSale = isDirectSale && (sale.paymentMethod === 'credit' || sale.paymentMethod === 'debit');
            const feeResponsibility = isCardSale ? (sale.feeConfig?.type === 'com_juros' ? 'customer' : 'store') : null;
            const priorCustomerRefunds = (sale.cancellations || []).reduce((sum, event) => sum + (Number(event.customerRefundAmount ?? event.refundAmount) || 0), 0);
            const priorStoreImpacts = (sale.cancellations || []).reduce((sum, event) => sum + (Number(event.storeImpactAmount ?? event.refundAmount) || 0), 0);

            let customerRefundAmount = 0;
            let storeImpactAmount = 0;
            let effectivePaidBeforeCancellation = 0;
            let storeNetBeforeCancellation = 0;

            if (isDirectSale) {
                const originalStoreNet = sale.netReceived !== undefined && sale.netReceived !== null && sale.netReceived !== '' ? roundMoney(sale.netReceived) : currentContractValue;
                storeNetBeforeCancellation = roundMoney(Math.max(0, originalStoreNet - priorStoreImpacts));
                effectivePaidBeforeCancellation = currentContractValue;
                customerRefundAmount = currentContractValue;
                storeImpactAmount = storeNetBeforeCancellation;
            } else {
                effectivePaidBeforeCancellation = roundMoney(Math.max(0, receivedOnTermSale - priorCustomerRefunds));
                customerRefundAmount = effectivePaidBeforeCancellation;
                storeImpactAmount = effectivePaidBeforeCancellation;
                storeNetBeforeCancellation = effectivePaidBeforeCancellation;
            }

            const profitImpactAmount = roundMoney((isDirectSale ? storeImpactAmount : currentContractValue) - canceledCostAmount);
            const customerAllocations = allocateMoney(customerRefundAmount, items);
            const storeAllocations = allocateMoney(storeImpactAmount, items);
            const contractAllocations = allocateMoney(currentContractValue, items);
            const now = new Date().toISOString();
            const event = {
                id: 'sale-cancel-' + Date.now(),
                type: 'total',
                date: getBrazilDateString(),
                createdAt: now,
                reason: String(reason || '').trim(),
                fraction: 1,
                canceledContractValue: currentContractValue,
                canceledCostAmount,
                profitImpactAmount,
                customerRefundAmount,
                storeImpactAmount,
                refundAmount: storeImpactAmount,
                remainingContractValue: 0,
                remainingToPay: 0,
                effectivePaidBeforeCancellation,
                storeNetBeforeCancellation,
                paymentMethod: sale.paymentMethod || null,
                isCardCancellation: isCardSale,
                feeResponsibility,
                feePercent: isCardSale ? Number(sale.feeConfig?.percent) || 0 : 0,
                items: items.map((row, index) => {
                    const costAmount = roundMoney(row.unitCost * row.quantity);
                    const profitBaseAmount = isDirectSale ? roundMoney(storeAllocations[index]) : roundMoney(contractAllocations[index]);
                    return {
                        productId: row.item.productId || null,
                        productName: row.item.productName || row.item.name || 'Produto',
                        quantity: row.quantity,
                        unitPrice: row.unitPrice,
                        unitCost: row.unitCost,
                        amount: roundMoney(row.unitPrice * row.quantity),
                        canceledCostAmount: costAmount,
                        profitImpactAmount: roundMoney(profitBaseAmount - costAmount),
                        customerPaidAmount: roundMoney(customerAllocations[index]),
                        storeNetAmount: roundMoney(storeAllocations[index])
                    };
                })
            };

            const returnedByProduct = new Map();
            items.forEach(row => {
                if (!row.item.productId) return;
                const productId = String(row.item.productId);
                returnedByProduct.set(productId, (returnedByProduct.get(productId) || 0) + row.quantity);
            });
            const returnedItems = [...returnedByProduct.entries()].map(([productId, quantity]) => ({ productId, quantity }));
            const productRefs = returnedItems.map(item => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'products', item.productId));

            const productSnapshots = await Promise.all(productRefs.map(ref => transaction.get(ref)));
            const commissionUpdate = sale.commission ? { commission: cancelCommission(sale,
                bookFrom(await transaction.get(commissionProfileRef())), commissionStamp(event.date), event.reason) } : {};
            productSnapshots.forEach((snapshot, index) => {
                if (!snapshot.exists()) throw new Error('Um produto da venda não foi encontrado. O cancelamento não foi realizado.');
                const currentQuantity = Number(snapshot.data().quantity);
                if (!Number.isInteger(currentQuantity) || currentQuantity < 0) throw new Error('O estoque de um produto está inválido. O cancelamento não foi realizado.');
            });

            transaction.update(saleRef, {
                ...commissionUpdate,
                status: 'canceled',
                cancelReason: String(reason || '').trim(),
                canceledAt: serverTimestamp(),
                cancellations: [...(sale.cancellations || []), event],
                lastCancellationAt: event.date,
                lastCancellationReason: event.reason
            });
            productSnapshots.forEach((snapshot, index) => {
                transaction.update(productRefs[index], {
                    quantity: Number(snapshot.data().quantity) + returnedItems[index].quantity,
                    inventoryUpdatedAt: serverTimestamp()
                });
            });
        });
    };

    const confirmCancelSale = async request => {
        const current = sales.find(sale => sale.id === request.saleId);
        if (request.mode === 'total' && request.purpose === 'refund' && !current?.saleAdjustmentsVersion) {
            await handleCancelSaleLogic(request.saleId, request.reason, request.expectedFingerprint);
            setSelectedSaleDetail(null);
            return;
        }
        const updated = await saveSaleAdjustment({
            db, runTransaction, serverTimestamp, sales,
            profileRef: commissionProfileRef(), stamp: (date, at) => stampFor(user, userProfile?.name || user.email, date, at),
            saleRef: id => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', id),
            productRef: id => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'products', id),
            customerRef: id => doc(db, 'artifacts', APP_ID, 'users', user.uid, 'customers', id)
        }, { ...request, actor: user.uid });
        setSelectedSaleDetail(updated.status === 'canceled' ? null : { ...updated, __pendingSync: true });
    };

    const requestDelete = (type, id) => {
        if (type === 'sale' && !TEMPORARY_SALE_DELETION_ENABLED && sales.find(sale => sale.id === id)?.status !== 'canceled') return alert('Cancele a venda antes de excluir o registro.');
        setDeleteModal({ open: true, type, id });
    };
    const confirmDelete = async () => {
        const { type, id } = deleteModal;
        if (!deleteModal.open || !id || !['sale', 'customer', 'product'].includes(type)) return;
        if (type === 'sale' && !TEMPORARY_SALE_DELETION_ENABLED && sales.find(sale => sale.id === id)?.status !== 'canceled') {
            return alert('Cancele a venda antes de excluir o registro.');
        }
        try {
            if (type === 'sale') {
                const saleRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', id);
                await runTransaction(db, async transaction => {
                    const snapshot = await transaction.get(saleRef);
                    if (!snapshot.exists() || snapshot.data().deleted === true) throw new Error('A venda não foi encontrada ou já foi excluída.');
                    if (!TEMPORARY_SALE_DELETION_ENABLED && snapshot.data().status !== 'canceled') throw new Error('Cancele a venda antes de excluir o registro.');
                    if (snapshot.data().commission) {
                        const profileRef = commissionProfileRef();
                        archiveBeforeDelete(transaction, profileRef, bookFrom(await transaction.get(profileRef)), { ...snapshot.data(), id });
                    }
                    // Substitui todo o conteúdo comercial por um marcador mínimo.
                    // Não exige liberar delete nas regras nem modifica o estoque.
                    transaction.set(saleRef, {
                        deleted: true,
                        deletedAt: serverTimestamp(),
                        deletedBy: user.uid
                    });
                });
                setSales(previous => previous.filter(sale => sale.id !== id));
                setSelectedSaleDetail(null);
            } else {
                const col = type === 'customer' ? 'customers' : 'products';
                await deleteDoc(doc(db, 'artifacts', APP_ID, 'users', user.uid, col, id));
            }
            setDeleteModal({ open: false, type: null, id: null });
            if (type === 'product' && productDetailsData.data?.id === id) {
                setProductDetailsData({ open: false, data: null });
            }
        } catch (error) {
            console.error('Exclusão não concluída:', error);
            alert(error?.message || 'Não foi possível excluir o registro. Tente novamente.');
        }
    };

    const handleUpdateProfile = async (updatedData) => {
        const privateProfile = {
            name: String(updatedData?.name || '').trim(),
            storeName: String(updatedData?.storeName || '').trim(),
            phone: String(updatedData?.phone || '').trim(),
            pixType: String(updatedData?.pixType || ''),
            pixKey: String(updatedData?.pixKey || '').trim(),
            pixBank: String(updatedData?.pixBank || '').trim(),
            pixName: String(updatedData?.pixName || '').trim(),
            updatedAt: serverTimestamp()
        };
        const directoryProfile = {
            name: privateProfile.name,
            storeName: privateProfile.storeName,
            phone: privateProfile.phone,
            updatedAt: serverTimestamp()
        };
        const batch = writeBatch(db);
        batch.update(doc(db, 'artifacts', APP_ID, 'users', user.uid, 'profile', 'info'), privateProfile);
        batch.update(doc(db, 'artifacts', APP_ID, 'public', 'data', 'all_users', user.uid), directoryProfile);
        await batch.commit();
        setProfileModalOpen(false);
    };

    const handleSavePaymentSettings = async settings => {
        const normalized = normalizePaymentSettings(settings);
        await setDoc(
            doc(db, 'artifacts', APP_ID, 'users', user.uid, 'profile', 'info'),
            {
                paymentSettings: normalized,
                paymentSettingsUpdatedAt: serverTimestamp()
            },
            { merge: true }
        );
        setPaymentSettings(normalized);
        return normalized;
    };

    const handleClickPay = (sale, index, source = 'sale') => {
        const item = sale?.installments?.[index];
        if (!item) return alert('Esta parcela não está mais disponível.');
        if (item.paid) return; 
        const isLast = index === sale.installments.length - 1;
        if (source === 'dashboard') setInstallmentListModal({ open: false, type: null, data: [] });
        setPaymentModal({
            open: true,
            saleId: sale.id,
            index,
            indices: [index],
            item,
            items: [item],
            isLast,
            source,
            txid: buildReceiptPixTxid(sale, `P${item.number || index + 1}`)
        });
    };

    const handleClickSelectedPayments = (sale, selectedIndices) => {
        const indices = [...new Set((Array.isArray(selectedIndices) ? selectedIndices : [])
            .map(value => parseInt(value, 10))
            .filter(index => Number.isInteger(index) && sale?.installments?.[index] && !sale.installments[index].paid))]
            .sort((left, right) => left - right);
        if (indices.length < 2) return alert('Selecione pelo menos duas parcelas em aberto.');
        const items = indices.map(index => sale.installments[index]);
        setPaymentModal({
            open: true,
            saleId: sale.id,
            index: null,
            indices,
            item: null,
            items,
            isLast: false,
            source: 'sale',
            txid: buildReceiptPixTxid(sale, `M${items.length}`)
        });
    };

    const handleConfirmPayment = async (amountPaid, datePaid, paymentMethod = 'money', options = {}) => {
        const { saleId, index, indices, source } = paymentModal;
        if (!saleId) return;
        const saleRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', saleId);
        const timestamp = new Date().toISOString();
        const isGroupPayment = Array.isArray(indices) && indices.length > 1;

        try {
            const completed = await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(saleRef);
                if (!snapshot.exists() || snapshot.data().deleted === true) throw new Error('A venda não foi encontrada.');
                const latestSale = snapshot.data();
                if (latestSale.status === 'canceled') throw new Error('Não é possível receber uma venda cancelada.');

                const payment = isGroupPayment
                    ? applySelectedInstallmentsPayment(
                        latestSale.installments,
                        indices,
                        options.discountAmount || 0,
                        datePaid,
                        timestamp,
                        { paymentMethod }
                    )
                    : applyInstallmentPayment(
                        latestSale.installments,
                        index,
                        amountPaid,
                        datePaid,
                        timestamp,
                        { paymentMethod }
                    );
                if (isGroupPayment && toCents(payment.paidAmount) !== toCents(amountPaid)) {
                    throw new Error('O saldo das parcelas mudou. Confira o valor atualizado antes de confirmar o recebimento.');
                }
                const discountCents = toCents(payment.discountAmount || 0);
                const nextTotalPrice = fromCents(Math.max(0, toCents(latestSale.totalPrice) - discountCents));
                const nextSettlementDiscount = fromCents(toCents(latestSale.settlementDiscountTotal) + discountCents);
                const saleUpdate = {
                    installments: payment.installments,
                    status: payment.allPaid ? 'completed' : 'active',
                    financialUpdatedAt: serverTimestamp()
                };
                if (discountCents > 0) {
                    saleUpdate.totalPrice = nextTotalPrice;
                    saleUpdate.originalTotalPrice = Number.isFinite(Number(latestSale.originalTotalPrice))
                        ? Number(latestSale.originalTotalPrice)
                        : Number(latestSale.totalPrice) || 0;
                    saleUpdate.settlementDiscountTotal = nextSettlementDiscount;
                }
                if (latestSale.commission) saleUpdate.commission = recordTransition(latestSale, { ...latestSale, ...saleUpdate }, commissionStamp(datePaid));
                transaction.update(saleRef, saleUpdate);
                return {
                    sale: {
                        ...latestSale,
                        id: saleId,
                        installments: payment.installments,
                        totalPrice: discountCents > 0 ? nextTotalPrice : latestSale.totalPrice,
                        originalTotalPrice: discountCents > 0
                            ? (Number.isFinite(Number(latestSale.originalTotalPrice)) ? Number(latestSale.originalTotalPrice) : Number(latestSale.totalPrice) || 0)
                            : latestSale.originalTotalPrice,
                        settlementDiscountTotal: discountCents > 0 ? nextSettlementDiscount : latestSale.settlementDiscountTotal,
                        status: payment.allPaid ? 'completed' : 'active'
                    },
                    payment
                };
            });

            setPaymentModal({ ...EMPTY_PAYMENT_MODAL });
            if (source === 'dashboard' && completed?.sale && completed?.payment) {
                const paidInstallment = completed.sale.installments?.[index];
                handleOpenWA('recibo', completed.sale, paidInstallment, completed.payment.historyItem);
            }
        } catch (error) {
            console.error('Pagamento não registrado:', error);
            alert(error?.message || 'Não foi possível registrar o pagamento. Nenhuma parcela foi alterada.');
        }
    };

    const handleDeletePayment = async () => {
        const { saleId, instIndex, histIndex, historyItem } = deletePaymentModal;
        if (!saleId) return;
        const saleRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', saleId);

        try {
            await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(saleRef);
                if (!snapshot.exists() || snapshot.data().deleted === true) throw new Error('A venda não foi encontrada.');
                const latestSale = snapshot.data();
                if (latestSale.status === 'canceled') throw new Error('Não é possível alterar pagamentos de uma venda cancelada.');

                const reversed = reverseInstallmentPayment(latestSale.installments, instIndex, histIndex, historyItem?.timestamp,
                    latestSale.saleAdjustmentsVersion ? { discountCap: latestSale.settlementDiscountTotal || 0 } : {});
                if (latestSale.saleAdjustmentsVersion) {
                    const availablePaid = toCents(sumMoney(buildSalePaymentEvents(latestSale), event => event.amount))
                        - toCents(sumMoney(latestSale.cancellations || [], event => event.customerRefundAmount ?? event.refundAmount ?? 0));
                    if (toCents(reversed.reversedAmount) > availablePaid) throw new Error('Este recebimento já foi usado em uma devolução ao cliente. O estorno duplicaria o valor devolvido.');
                }
                const restoredDiscountCents = toCents(reversed.reversedDiscount || 0);
                const saleUpdate = {
                    installments: reversed.installments,
                    status: reversed.allPaid ? 'completed' : 'active',
                    financialUpdatedAt: serverTimestamp()
                };
                if (restoredDiscountCents > 0) {
                    saleUpdate.totalPrice = fromCents(toCents(latestSale.totalPrice) + restoredDiscountCents);
                    saleUpdate.settlementDiscountTotal = fromCents(Math.max(0, toCents(latestSale.settlementDiscountTotal) - restoredDiscountCents));
                }
                if (latestSale.commission) saleUpdate.commission = recordTransition(latestSale, { ...latestSale, ...saleUpdate }, commissionStamp());
                transaction.update(saleRef, saleUpdate);
            });

            setDeletePaymentModal({ open: false, saleId: null, instIndex: null, histIndex: null, historyItem: null });
        } catch (error) {
            console.error('Pagamento não estornado:', error);
            alert(error?.message || 'Não foi possível estornar o pagamento. Nenhuma parcela foi alterada.');
        }
    };

    const confirmDeletePayment = (saleId, instIndex, histIndex, historyItem) => {
        if (historyItem.type === 'abatement') return alert("Para cancelar este abatimento, exclua o pagamento com excedente na parcela anterior.");
        setDeletePaymentModal({ open: true, saleId, instIndex, histIndex, historyItem });
    };

    const handlePayFromList = async (item) => {
        const sale = sales.find(s => s.id === item.saleId);
        if (sale) handleClickPay(sale, item.installmentIndex, 'dashboard');
    };

    const saveEditedInstallment = async (newData) => {
        const { saleId, installmentIndex } = editInstallmentModal;
        if (!saleId) return;
        const saleRef = doc(db, 'artifacts', APP_ID, 'users', user.uid, 'sales', saleId);

        try {
            await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(saleRef);
                if (!snapshot.exists() || snapshot.data().deleted === true) throw new Error('A venda não foi encontrada.');
                const latestSale = snapshot.data();
                if (latestSale.status === 'canceled') throw new Error('Não é possível editar uma venda cancelada.');

                const installments = (latestSale.installments || []).map(installment => ({ ...installment }));
                const current = installments[installmentIndex];
                if (!current) throw new Error('A parcela informada não foi encontrada.');
                const oldCents = Math.max(0, toCents(current.amount));
                const nextCents = Math.max(0, toCents(newData?.amount));
                const difference = nextCents - oldCents;
                const edited = {
                    ...current,
                    ...newData,
                    amount: fromCents(nextCents),
                    originalAmount: fromCents(Math.max(0, toCents(getInstallmentFaceAmount(current)) + difference)),
                    history: Array.isArray(current.history) ? current.history : []
                };

                if (nextCents <= 0 && !current.paid) {
                    edited.paid = true;
                    edited.paidAt = getBrazilDateString();
                } else if (nextCents > 0) {
                    edited.paid = false;
                    edited.paidAt = null;
                }

                installments[installmentIndex] = edited;
                const allPaid = installments.every(installment => installment.paid || toCents(installment.amount) <= 0);
                const editedUpdate = {
                    installments,
                    totalPrice: fromCents(Math.max(0, toCents(latestSale.totalPrice) + difference)),
                    status: allPaid ? 'completed' : 'active',
                    financialUpdatedAt: serverTimestamp()
                };
                if (latestSale.commission) editedUpdate.commission = recordTransition(latestSale, { ...latestSale, ...editedUpdate }, commissionStamp());
                transaction.update(saleRef, editedUpdate);
            });
        } catch (error) {
            console.error('Parcela não atualizada:', error);
            alert(error?.message || 'Não foi possível atualizar a parcela.');
        }
    };

    const handleGenerateSalePdf = async (pdfData) => {
        if (!pdfData?.sale) return;
        try {
            const result = await shareSalePdf({
                sale: pdfData.sale,
                userProfile,
                type: pdfData.type || (pdfData.sale.saleType === 'direct' ? 'comprovante' : 'registro'),
                installment: pdfData.installment || null,
                historyItem: pdfData.historyItem || null
            });
            if (result?.downloaded) alert('O compartilhamento direto não estava disponível. O PDF foi baixado para o aparelho.');
        } catch (error) {
            console.error('Erro ao gerar PDF da venda:', error);
            alert('Não foi possível gerar o PDF desta venda.');
        }
    };

    const handleGenerateInstallmentBooklet = async sale => {
        if (!sale) return;
        try {
            const result = await shareInstallmentBookletPdf({ sale, userProfile });
            if (result?.downloaded) alert('O carnê foi gerado e baixado em PDF.');
        } catch (error) {
            console.error('Erro ao gerar carnê de parcelas:', error);
            alert(error?.message || 'Não foi possível gerar o carnê desta venda.');
        }
    };

    const handleOpenWA = (type, sale, installment, historyItem) => {
        if (!sale) return;
        const currentCustomer = customers.find(c => c.id === sale.customerId);
        const phoneToUse = currentCustomer?.phone || sale.customerPhone;
        if (!phoneToUse && type !== 'recibo') return alert("Este cliente não possui um telefone de WhatsApp cadastrado!");

        const store = userProfile?.storeName || "Nossa Loja";
        const contractId = sale.id ? `VP-${sale.id.slice(-5).toUpperCase()}` : '00000'; 
        let msg = "";

        if (type === 'registro' || type === 'quitacao') {
            const isQuitacao = type === 'quitacao';
            msg = isQuitacao ? `🌟 *CONTRATO QUITADO*\n` : `📄 *CONTRATO REGISTRADO*\n`;
            msg += `━━━━━━━━━━━━━━━━━━━\n\n`;
            msg += `📋 *Contrato:* ${contractId}\n`;
            msg += `📅 *Data:* ${formatDate(sale.saleDate)}\n\n`;
            msg += `👤 *Cliente:* ${sale.customerName}\n`;
            if (phoneToUse) msg += `📱 *Telefone:* ${phoneToUse}\n`;
            msg += `\n`;
            msg += `🛍️ *ITENS DA COMPRA:*\n`;
            sale.items?.forEach(item => { msg += `▪️ ${item.quantity}x ${item.productName} - ${formatCurrency(item.price)}\n`; });
            msg += `\n`;
            msg += `💵 *Valor da Compra:* ${formatCurrency(sale.totalPrice)}\n`;
            if (sale.entryAmount) msg += `💰 *Valor de Entrada:* ${formatCurrency(sale.entryAmount)}\n`;
            
            if (!isQuitacao && sale.installments?.length > 0) {
                msg += `📆 *1º Vencimento:* ${formatDate(sale.installments[0].dueDate)}\n`;
            }
            if (isQuitacao) msg += `\n🎉 Parabéns! Informamos que o seu contrato no valor total de *${formatCurrency(sale.totalPrice)}* foi totalmente quitado.\n`;

            msg += `\n📊 *STATUS DAS PARCELAS:*\n`;
            sale.installments?.forEach(inst => {
                const statusIcon = inst.paid ? '✅' : '⏳';
                const statusText = inst.paid ? 'Pago' : 'Em Aberto';
                const dateToShow = inst.paid && inst.paidAt ? formatDate(inst.paidAt) : formatDate(inst.dueDate);
                const valorInst = formatCurrency(inst.originalAmount || inst.amount); 
                msg += `${inst.number}️⃣ ${statusIcon} ${dateToShow} - ${valorInst} (${statusText})\n`;
            });
            msg += `\n━━━━━━━━━━━━━━━━━━━\n`;
            msg += isQuitacao ? `Muito obrigado pela confiança!\n*${store}*` : `Qualquer dúvida, estamos à disposição!\n*${store}*`;
        } 
        else if (type === 'comprovante') {
            msg = `🧾 *COMPROVANTE DE VENDA*\n`;
            msg += `━━━━━━━━━━━━━━━━━━━\n\n`;
            msg += `📅 *Data:* ${formatDate(sale.saleDate)}\n`;
            msg += `👤 *Cliente:* ${sale.customerName}\n\n`;
            msg += `🛍️ *ITENS DA VENDA:*\n`;
            sale.items?.forEach(item => { msg += `▪️ ${item.quantity}x ${item.productName} - ${formatCurrency(item.price)}\n`; });
            msg += `\n💵 *Total Pago:* ${formatCurrency(sale.totalPrice)}\n`;
            
            let paymentForm = 'Não informada';
            if (sale.paymentMethod === 'pix') paymentForm = 'PIX';
            else if (sale.paymentMethod === 'money') paymentForm = 'Dinheiro';
            else if (sale.paymentMethod === 'debit') paymentForm = 'Débito';
            else if (sale.paymentMethod === 'credit') paymentForm = `Crédito (${sale.cardInstallments}x)`;
            
            msg += `💳 *Forma de Pagto:* ${paymentForm}\n`;
            msg += `\n━━━━━━━━━━━━━━━━━━━\n`;
            msg += `Muito obrigado pela preferência!\n*${store}*`;
        }
        else if (type === 'cobranca' && installment) {
            const today = new Date();
            today.setHours(0,0,0,0);
            const [y,m,d] = installment.dueDate.split('T')[0].split('-');
            const target = new Date(y, m-1, d);
            const diffTime = target - today;
            const daysDiff = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            
            let statusHeader = "📋 *LEMBRETE DE PAGAMENTO*";
            let daysText = `(em ${daysDiff} dia${daysDiff>1?'s':''})`;
            let instStatus = "⏳ Em Aberto";

            if (daysDiff === 0) { statusHeader = "🔔 *VENCIMENTO HOJE*"; daysText = "(HOJE)"; } 
            else if (daysDiff < 0) { statusHeader = "⚠️ *AVISO DE ATRASO*"; daysText = `(Vencido há ${Math.abs(daysDiff)} dias)`; instStatus = "⚠️ Atrasada"; }

            msg = `Olá *${sale.customerName}*!\n`;
            msg += `━━━━━━━━━━━━━━━━━━━\n\n`;
            msg += `${statusHeader}\n\n`;
            msg += `💵 *Valor:* ${formatCurrency(installment.amount)}\n`;
            msg += `📊 *Parcela:* ${installment.number}/${sale.installmentsCount || sale.installments?.length}\n`;
            msg += `📆 *Vencimento:* ${formatDate(installment.dueDate)} ${daysText}\n\n`;
            msg += `📊 *STATUS DA PARCELA:*\n`;
            msg += `${installment.number}️⃣ ${instStatus}\n`;
            msg += `\nQualquer dúvida, estou à disposição!\n`;
            msg += `━━━━━━━━━━━━━━━━━━━`;
        }
        else if (type === 'recibo' && installment) {
            const paidValue = historyItem ? getHistoryCashAmount(historyItem) : installment.originalAmount || installment.amount;
            const receiptDiscount = Number(historyItem?.discount) || 0;
            const paidDate = historyItem ? historyItem.date : installment.paidAt;
            const totalInst = sale.installmentsCount || sale.installments?.length || 1;
            
            msg = `✅ *PAGAMENTO REGISTRADO*\n`;
            msg += `━━━━━━━━━━━━━━━━━━━\n\n`;
            msg += `📋 *Contrato:* ${contractId}\n`;
            msg += `👤 *Cliente:* ${sale.customerName}\n`;
            if (phoneToUse) msg += `📱 *Telefone:* ${phoneToUse}\n`;
            msg += `\n`;
            msg += `💵 *Valor Recebido:* ${formatCurrency(paidValue)}\n`;
            if (receiptDiscount > 0) {
                msg += `🏷️ *Desconto:* ${formatCurrency(receiptDiscount)}\n`;
                msg += `✅ *Valor Quitado:* ${formatCurrency(paidValue + receiptDiscount)}\n`;
            }
            if (historyItem?.paymentMethod) msg += `💳 *Forma:* ${historyItem.paymentMethod === 'pix' ? 'PIX' : 'Dinheiro'}\n`;
            msg += `📊 *Parcela:* ${installment.number}/${totalInst}\n`;
            msg += `📆 *Data:* ${formatDate(paidDate)}\n\n`;
            
            const nextOpen = sale.installments?.find(i => !i.paid);
            if (nextOpen) {
                msg += `📊 *PRÓXIMA PARCELA:*\n`;
                msg += `${nextOpen.number}️⃣ ⏳ ${formatDate(nextOpen.dueDate)} - Em Aberto\n`;
            } else {
                msg += `🎉 *STATUS: COMPRA QUITADA!*\n`;
            }
            msg += `\n━━━━━━━━━━━━━━━━━━━\n`;
            msg += `Muito obrigado!`;
        }
        setWaChooserModal({
            open: true,
            phone: phoneToUse || '',
            message: msg,
            pdfData: { type, sale, installment: installment || null, historyItem: historyItem || null },
            title: type === 'recibo' ? 'Comprovante de pagamento' : 'Enviar mensagem',
            description: type === 'recibo'
                ? (phoneToUse ? 'Copie o comprovante ou compartilhe diretamente no WhatsApp.' : 'Copie a mensagem do comprovante. Cadastre o WhatsApp do cliente para compartilhar diretamente.')
                : 'Escolha a ação desejada para a mensagem.'
        });
    };

    if (showAdminPanel && userProfile?.role === 'admin') return React.createElement(AdminUsersPanel, { onClose: () => setShowAdminPanel(false) });

    if (newSaleMode) {
        return React.createElement(NewSaleScreen, { 
            mode: newSaleMode, 
            sellers: commissionBook.sellers,
            onClose: () => setNewSaleMode(null), 
            customers: customers, 
            products: products, 
            sales: sales, 
            onSaveSale: handleAddSale, 
            userProfile: userProfile,
            user: user,
            paymentSettings: paymentSettings
        });
    }

    const getPaginatedData = (data, page) => { const start = (page - 1) * ITEMS_PER_PAGE; return data.slice(start, start + ITEMS_PER_PAGE); };

    const paginatedProducts = getPaginatedData(sortedProducts, productsPage);
    const paginatedCustomers = getPaginatedData(sortedCustomers, customersPage);

    const navItems = [
        { id: 'dashboard', label: 'Visão geral', shortLabel: 'Início', icon: LayoutDashboard },
        { id: 'sales', label: 'Vendas', shortLabel: 'Vendas', icon: Receipt },
        { id: 'products', label: 'Produtos', shortLabel: 'Produtos', icon: Package },
        { id: 'customers', label: 'Clientes', shortLabel: 'Clientes', icon: Contact },
        { id: 'finance', label: 'Financeiro', shortLabel: 'Financeiro', icon: Banknote },
        { id: 'commissions', label: 'Vendedores e comissões', shortLabel: 'Comissões', icon: Users },
        { id: 'commercial', label: 'Comercial', shortLabel: 'Comercial', icon: Store },
        { id: 'reports', label: 'Relatórios', shortLabel: 'Relat.', icon: LayoutDashboard },
        { id: 'rates', label: 'Taxas e juros', shortLabel: 'Taxas', icon: BadgePercent }
    ];
    const currentNav = navItems.find(item => item.id === view) || navItems[0];
    const mobilePrimaryNav = ['dashboard', 'sales', 'products', 'customers', 'finance']
        .map(id => navItems.find(item => item.id === id))
        .filter(Boolean);
    const mobileOverflowNav = navItems.filter(item => !mobilePrimaryNav.some(primary => primary.id === item.id));

    return React.createElement('div', { className: "app-shell" },
        React.createElement('aside', { className: "app-sidebar" },
            React.createElement('div', { className: "app-brand" },
                React.createElement('div', { className: "app-brand-mark" }, React.createElement(Store, { size: 22 })),
                React.createElement('div', { className: "min-w-0" },
                    React.createElement('p', { className: "app-brand-title truncate" }, userProfile?.storeName || "Registro de Vendas"),
                    React.createElement('p', { className: "app-brand-subtitle" }, "Gestão comercial")
                )
            ),
            React.createElement('nav', { className: "app-nav", 'aria-label': "Navegação principal" },
                navItems.map(item => React.createElement('button', {
                    key: item.id,
                    onClick: () => setView(item.id),
                    className: `app-nav-button ${view === item.id ? 'is-active' : ''}`
                }, React.createElement(item.icon, { size: 19 }), React.createElement('span', null, item.label)))
            ),
            React.createElement('div', { className: "app-sidebar-footer" },
                React.createElement('div', { className: "app-user-card" },
                    React.createElement('div', { className: "app-avatar" }, React.createElement(User, { size: 18 })),
                    React.createElement('div', { className: "min-w-0 flex-1" },
                        React.createElement('p', { className: "text-xs font-extrabold text-white truncate" }, userProfile?.name || "Usuário"),
                        React.createElement('p', { className: "text-[10px] text-slate-400 truncate" }, user.email)
                    ),
                    React.createElement('button', { onClick: onLogout, className: "p-2 rounded-xl text-slate-400 hover:text-red-400 hover:bg-white/5", title: "Sair" }, React.createElement(LogOut, { size: 17 }))
                )
            )
        ),

        React.createElement('div', { className: "app-main" },
            React.createElement('header', { className: "app-topbar" },
                React.createElement('div', { className: "app-topbar-leading" },
                    React.createElement('div', { className: "min-w-0" },
                        React.createElement('p', { className: "app-topbar-title truncate" }, currentNav.label),
                        React.createElement('p', { className: "app-topbar-subtitle truncate" }, `Olá, ${userProfile?.name?.split(' ')[0] || 'bem-vindo'} • ${userProfile?.storeName || 'Sua loja'}`)
                    )
                ),
                React.createElement('div', { className: "flex items-center gap-2" },
                    userProfile?.role === 'admin' && React.createElement(AdminAccessButton, { onClick: () => setShowAdminPanel(true) }),
                    React.createElement('button', {
                        onClick: () => setProfileModalOpen(true),
                        className: "app-icon-button",
                        title: "Meu perfil"
                    }, React.createElement(User, { size: 18 })),
                    React.createElement('button', {
                        onClick: onLogout,
                        className: "app-icon-button lg:hidden",
                        title: "Sair"
                    }, React.createElement(LogOut, { size: 18 }))
                )
            ),

            React.createElement('main', { className: "app-content" },
                loadingData
                    ? React.createElement('div', { className: "surface min-h-64 flex flex-col items-center justify-center gap-3 text-slate-500" },
                        React.createElement('div', { className: "app-loading-dot w-10 h-10 rounded-2xl bg-amber-100 grid place-items-center text-amber-600" }, React.createElement(Store, { size: 20 })),
                        React.createElement('span', { className: "text-sm font-bold" }, "Carregando seus dados...")
                    )
                    : view === 'dashboard' ? React.createElement(AbaVisaoGeral, {
                        dashPeriod, dashStartDate, dashEndDate, setDashPeriod, setDashStartDate, setDashEndDate,
                        dashboardTotals, setInstallmentListModal
                    })
                    : view === 'sales' ? React.createElement(AbaVendas, {
                        sales,
                        setNewSaleMode,
                        setSelectedSaleDetail,
                        analysisPeriod: dashPeriod,
                        analysisStartDate: dashStartDate,
                        analysisEndDate: dashEndDate,
                        onAnalysisPeriodChange: setDashPeriod,
                        onAnalysisStartDateChange: setDashStartDate,
                        onAnalysisEndDateChange: setDashEndDate
                    })
                    : view === 'products' ? React.createElement(AbaProdutos, {
                        productSearch, setProductSearch, paginatedProducts, sortedProducts, productsPage, setProductsPage, setProductDetailsData, setProductModalData, onBatchMovement: () => setBatchStockOpen(true), ITEMS_PER_PAGE
                    })
                    : view === 'customers' ? React.createElement(AbaClientes, {
                        customers, customerActionOpen: customerModalData.open || (deleteModal.open && deleteModal.type === 'customer'),
                        customerSearch, setCustomerSearch, setCustomerModalData, paginatedCustomers, sales, requestDelete, sortedCustomers, customersPage, setCustomersPage, ITEMS_PER_PAGE
                    })
                    : view === 'commissions' ? React.createElement(CommissionTab, {
                        book: commissionBook, sales, onPost: saveCommissionCommand, onOpenSale: setSelectedSaleDetail, storeName: userProfile?.storeName
                    })
                    : view === 'commercial' ? React.createElement(AbaComercial, {
                        userId: user.uid,
                        sales,
                        products,
                        customers,
                        userProfile,
                        analysisEndDate: dashEndDate,
                        onAnalysisPeriodChange: setDashPeriod,
                        onAnalysisStartDateChange: setDashStartDate,
                        onAnalysisEndDateChange: setDashEndDate
                    })
                    : view === 'reports' ? React.createElement(AbaRelatorios, {
                        userId: user.uid,
                        sales,
                        products,
                        customers,
                        userProfile,
                        analysisPeriod: dashPeriod,
                        analysisStartDate: dashStartDate,
                        analysisEndDate: dashEndDate,
                        onAnalysisPeriodChange: setDashPeriod,
                        onAnalysisStartDateChange: setDashStartDate,
                        onAnalysisEndDateChange: setDashEndDate
                    })
                    : view === 'finance' ? React.createElement(AbaFinanceiro, {
                        userId: user.uid,
                        sales,
                        products,
                        analysisPeriod: dashPeriod,
                        analysisStartDate: dashStartDate,
                        analysisEndDate: dashEndDate,
                        onAnalysisPeriodChange: setDashPeriod,
                        onAnalysisStartDateChange: setDashStartDate,
                        onAnalysisEndDateChange: setDashEndDate,
                        onOpenSale: sale => setSelectedSaleDetail(sale),
                        onOpenProduct: product => setProductDetailsData({ open: true, data: product }),
                        onReceiveInstallment: (sale, index) => handleClickPay(sale, index)
                    })
                    : React.createElement(AbaTaxas, {
                        settings: paymentSettings,
                        onSave: handleSavePaymentSettings
                    })
            )
        ),

        mobileMoreOpen && React.createElement('div', {
            className: "mobile83-more-backdrop",
            onClick: () => setMobileMoreOpen(false),
            role: "presentation"
        }, React.createElement('section', {
            id: "mobile-more-navigation",
            className: "mobile83-more-sheet",
            role: "dialog",
            'aria-modal': "true",
            'aria-labelledby': "mobile83-more-title",
            onClick: event => event.stopPropagation()
        },
            React.createElement('header', { className: "mobile83-more-header" },
                React.createElement('div', null,
                    React.createElement('h2', { id: "mobile83-more-title" }, "Mais opções"),
                    React.createElement('p', null, "Acesse as demais áreas do sistema")),
                React.createElement('button', {
                    type: "button",
                    onClick: () => setMobileMoreOpen(false),
                    className: "mobile83-more-close",
                    'aria-label': "Fechar mais opções"
                }, "×")),
            React.createElement('nav', { className: "mobile83-more-nav", 'aria-label': "Outras áreas do sistema" },
                mobileOverflowNav.map(item => React.createElement('button', {
                    key: item.id,
                    type: "button",
                    onClick: () => { setView(item.id); setMobileMoreOpen(false); },
                    className: `mobile83-more-nav-button ${view === item.id ? 'is-active' : ''}`
                },
                    React.createElement('span', { className: "mobile83-more-nav-icon" }, React.createElement(item.icon, { size: 20 })),
                    React.createElement('span', { className: "mobile83-more-nav-label" }, item.label),
                    view === item.id && React.createElement('span', { className: "mobile83-more-current-dot", 'aria-label': "Aba atual" })
                )))
        )),

        React.createElement('nav', { className: "mobile-quick-nav", 'aria-label': "Acessos rápidos" },
            mobilePrimaryNav.slice(0, 3).map(item => React.createElement('button', {
                key: item.id,
                type: "button",
                onClick: () => { setView(item.id); setMobileMoreOpen(false); },
                className: `mobile-quick-nav-button ${view === item.id ? 'is-active' : ''}`
            }, React.createElement(item.icon, { size: 19 }), React.createElement('span', null, item.shortLabel))),
            React.createElement('button', {
                type: "button",
                onClick: () => { setNewSaleMode('unified'); setMobileMoreOpen(false); },
                className: "mobile-quick-sale-button",
                'aria-label': "Registrar nova venda"
            }, React.createElement('span', { className: "mobile-quick-sale-icon" }, React.createElement(Plus, { size: 23 })), React.createElement('span', null, "Nova")),
            mobilePrimaryNav.slice(3).map(item => React.createElement('button', {
                key: item.id,
                type: "button",
                onClick: () => { setView(item.id); setMobileMoreOpen(false); },
                className: `mobile-quick-nav-button ${view === item.id ? 'is-active' : ''}`
            }, React.createElement(item.icon, { size: 19 }), React.createElement('span', null, item.shortLabel))),
            React.createElement('button', {
                type: "button",
                onClick: () => setMobileMoreOpen(open => !open),
                className: `mobile-quick-nav-button mobile83-more-trigger ${mobileMoreOpen || mobileOverflowNav.some(item => item.id === view) ? 'is-active' : ''}`,
                'aria-label': "Mais opções de navegação",
                'aria-expanded': mobileMoreOpen,
                'aria-controls': "mobile-more-navigation"
            }, React.createElement(MoreHorizontal, { size: 19 }), React.createElement('span', null, "Mais"))
        ),

        React.createElement(UserProfileModal, { isOpen: profileModalOpen, onClose: () => setProfileModalOpen(false), userProfile: userProfile, onSave: handleUpdateProfile }),
        React.createElement(CustomerFormModal, { isOpen: customerModalData.open, onClose: () => setCustomerModalData({open:false, data:null}), initialData: customerModalData.data, onSave: handleSaveCustomer }),
        React.createElement(EditInstallmentModal, { isOpen: editInstallmentModal.open, onClose: () => setEditInstallmentModal({ open: false, saleId: null, data: null }), installment: editInstallmentModal.data, onSave: saveEditedInstallment }),

        React.createElement(ProductDetailsModal, {
            isOpen: productDetailsData.open,
            onClose: () => setProductDetailsData({open:false, data:null}),
            product: productDetailsData.data,
            salesHistory: sales,
            onEdit: product => setProductModalData({open: true, data: product}),
            onMovementRequest: product => setStockMovementData({open: true, data: product}),
            onDeleteRequest: requestDelete
        }),
        React.createElement(ProductModal, {
            isOpen: productModalData.open,
            onClose: () => setProductModalData({open: false, data: null}),
            onSave: handleSaveProduct,
            initialData: productModalData.data,
            lastCode: products.length > 0 ? String(products.reduce((max, product) => Math.max(max, parseInt(product.code || '0', 10) || 0), 0)).padStart(6, '0') : null
        }),
        React.createElement(StockMovementModal, {
            isOpen: stockMovementData.open,
            onClose: () => setStockMovementData({open: false, data: null}),
            product: stockMovementData.data,
            onSave: handleStockMovement
        }),
        React.createElement(BatchStockModal, {
            isOpen: batchStockOpen,
            onClose: () => setBatchStockOpen(false),
            products: products,
            userId: user.uid,
            onSuccess: () => setBatchStockOpen(false)
        }),

        React.createElement(SaleDetailsModal, {
            isOpen: !!activeSaleDetails, onClose: () => setSelectedSaleDetail(null), sale: activeSaleDetails,
            onPay: handleClickPay, onReceiveSelected: handleClickSelectedPayments, onEdit: setEditInstallmentModal, onDeletePayment: confirmDeletePayment,
            onCancelSale: (saleId, mode = 'total') => setCancelModal({ open: true, saleId, mode }), onDeleteSale: requestDelete, allowDeleteSale: TEMPORARY_SALE_DELETION_ENABLED || activeSaleDetails?.status === 'canceled',
            onOpenWA: handleOpenWA,
            onGenerateBooklet: () => handleGenerateInstallmentBooklet(activeSaleDetails),
            onGeneratePdf: () => handleGenerateSalePdf({ sale: activeSaleDetails, type: activeSaleDetails?.saleType === 'direct' ? 'comprovante' : (activeSaleDetails?.status === 'completed' ? 'quitacao' : 'registro') })
        }),

        React.createElement(InstallmentListModal, { isOpen: installmentListModal.open, onClose: () => setInstallmentListModal({ open: false, type: null, data: [] }), title: installmentListModal.type === 'overdue' ? 'Parcelas em atraso' : installmentListModal.type === 'today' ? 'Parcelas vencendo hoje' : 'Parcelas a vencer nos próximos 7 dias', items: installmentListModal.data, onPay: handlePayFromList, onOpenWA: handleOpenWA }),
        React.createElement(PaymentConfirmationModal, { isOpen: paymentModal.open, onClose: () => setPaymentModal({ ...EMPTY_PAYMENT_MODAL }), onConfirm: handleConfirmPayment, installment: paymentModal.item, installments: paymentModal.items, selectedIndices: paymentModal.indices, isLast: paymentModal.isLast, userProfile, txid: paymentModal.txid }),
        React.createElement(ConfirmModal, { isOpen: deletePaymentModal.open, title: "Estornar pagamento?", message: deletePaymentModal.historyItem?.type === 'group_payment' ? "Todas as parcelas deste recebimento serão reabertas e o desconto concedido será removido." : "O valor será devolvido para a parcela e ela ficará em aberto novamente.", onClose: () => setDeletePaymentModal({ open: false, saleId: null, instIndex: null, histIndex: null, historyItem: null }), onConfirm: handleDeletePayment }),
        cancelModal.open && sales.find(sale => sale.id === cancelModal.saleId) && React.createElement(SaleAdjustmentModal, {
            key: cancelModal.saleId + ':' + cancelModal.mode, sale: sales.find(sale => sale.id === cancelModal.saleId), mode: cancelModal.mode,
            products, customers, sales, paymentSettings, onSave: confirmCancelSale,
            onClose: () => setCancelModal({ open: false, saleId: null, reason: '' })
        }),
        React.createElement(ConfirmModal, { isOpen: deleteModal.open, title: deleteModal.type === 'sale' ? "Excluir venda?" : "Tem certeza?", message: deleteModal.type === 'sale' ? "A venda, as parcelas e os pagamentos registrados nela serão excluídos. O estoque atual será mantido. Esta ação não pode ser desfeita." : "O registro será apagado permanentemente.", onClose: () => { setDeleteModal({ open: false, id: null, type: null }); setSelectedSaleDetail(null); }, onConfirm: confirmDelete }),
        React.createElement(WhatsAppChooserModal, { isOpen: waChooserModal.open, phone: waChooserModal.phone, message: waChooserModal.message, title: waChooserModal.title, description: waChooserModal.description, onPdf: waChooserModal.pdfData ? () => handleGenerateSalePdf(waChooserModal.pdfData) : null, onClose: () => setWaChooserModal({ open: false, phone: '', message: '', pdfData: null, title: '', description: '' }) })
    );
};

function App() {
    const [user, setUser] = useState(null);
    const [userProfile, setUserProfile] = useState(null);
    const [loadingAuth, setLoadingAuth] = useState(true);
    const [accessDenied, setAccessDenied] = useState(null);

    const [incompleteUser, setIncompleteUser] = useState(null);

    useEffect(() => {
        let unsubscribeProfile = () => {};
        const unsubscribeAuth = onAuthStateChanged(auth, currentUser => {
            unsubscribeProfile();
            unsubscribeProfile = () => {};
            setUser(null);
            setUserProfile(null);
            setIncompleteUser(null);
            if (!currentUser) {
                setLoadingAuth(false);
                return;
            }

            setLoadingAuth(true);
            let watching = true;
            let wasApproved = false;
            let revision = 0;
            let refreshing = false;
            const page = typeof window === 'undefined' ? null : window;
            const pageDocument = page?.document;
            const isCurrent = () => watching && auth.currentUser?.uid === currentUser.uid;
            const profileRef = doc(db, 'artifacts', APP_ID, 'users', currentUser.uid, 'profile', 'info');

            const denyAccess = reason => {
                if (!isCurrent()) return;
                watching = false;
                setUser(null);
                setUserProfile(null);
                setIncompleteUser(null);
                setAccessDenied(reason);
                setLoadingAuth(false);
                return signOut(auth).catch(error => console.error('Não foi possível encerrar a autenticação:', error));
            };
            const suspendAccess = () => {
                if (!isCurrent()) return;
                revision++;
                if (wasApproved || page?.navigator.onLine === false) {
                    setUser(null);
                    setUserProfile(null);
                    setLoadingAuth('offline');
                }
            };
            const applyProfile = snapshot => {
                if (!isCurrent() || snapshot.metadata.hasPendingWrites) return;
                if (snapshot.metadata.fromCache) return suspendAccess();
                revision++;
                if (!snapshot.exists()) {
                    if (wasApproved) return denyAccess('deleted');
                    setAccessDenied(null);
                    setIncompleteUser(currentUser);
                    setLoadingAuth(false);
                    return;
                }
                const data = snapshot.data();
                const status = accessStatus(data);
                if (status !== 'active') return denyAccess(status);
                wasApproved = true;
                setAccessDenied(null);
                setIncompleteUser(null);
                setUserProfile(data);
                setUser(currentUser);
                setLoadingAuth(false);
            };
            const refreshProfile = async () => {
                if (!isCurrent() || !wasApproved || refreshing || pageDocument?.visibilityState === 'hidden') return;
                const startedAt = revision;
                refreshing = true;
                try {
                    const snapshot = await getDocFromServer(profileRef);
                    if (startedAt === revision) applyProfile(snapshot);
                } catch (error) {
                    if (!isCurrent() || startedAt !== revision) return;
                    if (error.code === 'permission-denied' || error.code === 'unauthenticated') denyAccess('error');
                    else suspendAccess();
                } finally {
                    refreshing = false;
                }
            };
            const onPageShow = event => {
                if (event.persisted) suspendAccess();
                void refreshProfile();
            };

            const stopListening = onSnapshot(profileRef, { includeMetadataChanges: true }, applyProfile, error => {
                if (!isCurrent()) return;
                console.error('Não foi possível validar o acesso:', error);
                return denyAccess('error');
            });
            page?.addEventListener('offline', suspendAccess);
            page?.addEventListener('online', refreshProfile);
            page?.addEventListener('pageshow', onPageShow);
            pageDocument?.addEventListener('visibilitychange', refreshProfile);
            unsubscribeProfile = () => {
                watching = false;
                stopListening();
                page?.removeEventListener('offline', suspendAccess);
                page?.removeEventListener('online', refreshProfile);
                page?.removeEventListener('pageshow', onPageShow);
                pageDocument?.removeEventListener('visibilitychange', refreshProfile);
            };
        });

        return () => {
            unsubscribeProfile();
            unsubscribeAuth();
        };
    }, []);

    if (loadingAuth) return React.createElement('div', { className: "min-h-screen flex flex-col gap-3 items-center justify-center bg-slate-950 text-white" }, React.createElement('div', { className: "app-loading-dot w-12 h-12 rounded-2xl bg-amber-400 text-slate-900 grid place-items-center" }, React.createElement(Store, { size: 23 })), React.createElement('span', { className: "text-sm font-bold text-slate-300" }, loadingAuth === 'offline' ? "Aguardando conexão para verificar o acesso..." : "Verificando acesso..."));
    
    if (accessDenied) return React.createElement('div', { className: "min-h-screen flex flex-col items-center justify-center bg-red-50 p-6 text-center" },
        React.createElement(Lock, { size: 48, className: "text-red-500 mb-4" }),
        React.createElement('h1', { className: "text-2xl font-bold text-red-800 mb-2" }, accessDenied === 'pending' ? "Cadastro em análise" : accessDenied === 'error' ? "Não foi possível verificar o acesso" : "Acesso revogado"),
        React.createElement('p', { className: "text-red-600 mb-6" }, accessDenied === 'pending'
            ? "Seu cadastro ainda está pendente de aprovação pelo administrador."
            : accessDenied === 'blocked'
                ? "Este usuário foi bloqueado pelo administrador."
                : accessDenied === 'deleted'
                    ? "Este usuário foi removido e não possui mais acesso ao sistema."
                    : "Não foi possível validar sua autorização. Tente entrar novamente."),
        React.createElement('button', { onClick: () => setAccessDenied(null), className: "px-6 py-3 bg-red-600 text-white font-bold rounded-xl" }, "Voltar ao login")
    );

    if (!user) return React.createElement(AuthScreen, { incompleteUser });
    return React.createElement(Dashboard, { user: user, userProfile: userProfile, onLogout: async () => { await signOut(auth); window.location.reload(); } });
}

const root = createRoot(document.getElementById('root'));
root.render(React.createElement(App));
