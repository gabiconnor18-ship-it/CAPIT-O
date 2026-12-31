import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import type { ManualOrderPayload, AdminChatConversation, ChatApiMessage, StaffRole } from '../supabase';
import { STAFF_ROLE_LABEL } from '../supabase';
import { TeamModule } from './TeamModule';
import { CouriersModule } from './CouriersModule';
import { clientAdminCouriersList } from '../supabase';
import type { Courier } from '../types';
import { COURIER_VEHICLE_LABEL } from '../types';
import { formatCpf, isValidCpf, maskCpfInput, cpfDigits } from '../cpf';
import {
  clientAdminChatList, clientAdminChatConversation,
  clientAdminChatReply, clientAdminChatMarkRead,
  clientAdminGetStoreSettings, clientAdminUpdateStoreSettings,
} from '../supabase';
import { Product, Order, CATEGORIES, DEFAULT_PRINTER_SETTINGS, DEFAULT_DELIVERY_OPTIONS, DEFAULT_RECEIVING_ACCOUNT, DEFAULT_HOLIDAY_NOTICE, DEFAULT_STORE_STATUS } from '../types';
import type { DeliveryOption } from '../types';
import type { PrinterSettings, ReceivingAccount, HolidayNotice, StoreStatus } from '../types';
import {
  Home, MonitorSmartphone, History, CircleDollarSign, FileBarChart, Wallet,
  Package, Boxes, CheckCircle2, Clock, FileText, Pencil, Plus, Trash2, X,
  Search, Download, ShieldCheck, LogOut, AlertTriangle, ArrowUpDown, Menu,
  DollarSign, ShoppingBag, Receipt, PackageCheck, RefreshCw, Eye, MapPin,
  ChevronRight, Store, Bike, Minus, User, Phone, MessageCircle, Send, ArrowLeft, Settings, Truck, Printer, Users, Globe, Zap, CalendarClock,
} from 'lucide-react';

/**
 * Sistema de gestão da Capitão Embalagens (aplicativo /admin).
 * Modelos de tela inspirados em sistemas de gestão de delivery:
 * menu lateral azul agrupado, tela inicial de atalhos, quadro PDV de
 * pedidos, histórico com abas e faturamento diário — identidade própria.
 * Todos os números vêm dos pedidos/produtos reais do AppContext.
 * Usado SOMENTE pelo app de administração — nunca pelo app do cliente.
 */

type ModuleId = 'home' | 'pdv' | 'history' | 'billing' | 'reports' | 'finance' | 'catalog' | 'stock' | 'chat' | 'settings' | 'team' | 'couriers';

/** Módulos por papel (o backend valida de novo em cada rota). */
const MODULE_ROLES: Record<ModuleId, StaffRole[]> = {
  home: ['admin', 'gerente', 'atendente'],
  pdv: ['admin', 'gerente', 'atendente'],
  history: ['admin', 'gerente', 'atendente'],
  chat: ['admin', 'gerente', 'atendente'],
  billing: ['admin', 'gerente'],
  reports: ['admin', 'gerente'],
  finance: ['admin', 'gerente'],
  catalog: ['admin', 'gerente'],
  stock: ['admin', 'gerente'],
  settings: ['admin'],
  team: ['admin'],
  couriers: ['admin', 'gerente', 'atendente'],
};
type PeriodId = 'today' | '7d' | '30d' | 'month' | 'all';

const PERIODS: { id: PeriodId; label: string }[] = [
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'month', label: 'Mês atual' },
  { id: 'all', label: 'Tudo' },
];

const STATUSES = ['Pendente', 'Preparando', 'Enviado', 'Entregue', 'Cancelado'] as const;

/** Rótulos do quadro PDV para os status reais da loja. */
const STATUS_LABEL: Record<Order['status'], string> = {
  Pendente: 'Pedido na Fila',
  Preparando: 'Preparando',
  Enviado: 'Saiu para entregar',
  Entregue: 'Concluído',
  Cancelado: 'Cancelado',
};

/** Cancelado não é venda: fora de faturamento, ranking e financeiro. */
const isSale = (o: Order) => o.status !== 'Cancelado';

const NEXT_STATUS: Partial<Record<Order['status'], { status: Order['status']; label: string }>> = {
  Pendente: { status: 'Preparando', label: '▶ Preparando' },
  Preparando: { status: 'Enviado', label: 'Saiu para entregar' },
  Enviado: { status: 'Entregue', label: ' Entregue' },
};

/**
 * Abas do PDV (estilo Mercado Livre): só duas.
 * Pendente + Preparando = "Preparando"; Enviado = "Saiu para entregar";
 * Entregue sai do PDV e fica só no Histórico.
 */
type PdvTab = 'preparando' | 'saiu-para-entregar';

const PDV_TABS: { id: PdvTab; label: string; emptyText: string }[] = [
  { id: 'preparando', label: 'Preparando', emptyText: 'Nenhum pedido em preparo' },
  { id: 'saiu-para-entregar', label: 'Saiu para entregar', emptyText: 'Nenhum pedido saiu para entregar' },
];

function pdvTabOf(status: Order['status']): PdvTab | null {
  if (status === 'Pendente' || status === 'Preparando') return 'preparando';
  if (status === 'Enviado') return 'saiu-para-entregar';
  return null; // Entregue: só no Histórico
}

const fmtBRL = (v: number) =>
  v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Aceita "YYYY-MM-DD HH:mm", ISO e "DD/MM/YYYY". Retorna null se não der. */
function parseOrderDate(raw: string): Date | null {
  if (!raw) return null;
  const br = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]));
  const d = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

function periodStart(period: PeriodId): Date | null {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (period) {
    case 'today': return startOfDay;
    case '7d': return new Date(startOfDay.getTime() - 6 * 86400000);
    case '30d': return new Date(startOfDay.getTime() - 29 * 86400000);
    case 'month': return new Date(now.getFullYear(), now.getMonth(), 1);
    case 'all': return null;
  }
}

function filterByPeriod(orders: Order[], period: PeriodId): Order[] {
  const start = periodStart(period);
  if (!start) return orders;
  return orders.filter(o => {
    const d = parseOrderDate(o.date);
    return d !== null && d >= start;
  });
}

const itemPrice = (item: Order['items'][number]) =>
  item.product.promoPrice || item.product.price;

interface SoldRow { id: string; name: string; category: string; qty: number; value: number; }

function aggregateSold(orders: Order[]): SoldRow[] {
  const map = new Map<string, SoldRow>();
  for (const order of orders) {
    for (const item of order.items || []) {
      const key = item.product.id || item.product.name;
      const row = map.get(key) || {
        id: key, name: item.product.name, category: item.product.category || '',
        qty: 0, value: 0,
      };
      row.qty += item.quantity;
      row.value += itemPrice(item) * item.quantity;
      map.set(key, row);
    }
  }
  return [...map.values()];
}

function downloadCsv(filename: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => {
    const s = String(v).replace(/"/g, '""');
    return /[;"\n]/.test(s) ? `"${s}"` : s;
  };
  const csv = '﻿' + rows.map(r => r.map(esc).join(';')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const inputClass = "w-full bg-white border border-gray-300 px-3 py-2 rounded-xl text-sm text-gray-900 placeholder:text-gray-500 outline-none focus:ring-2 focus:ring-orange-400/40 focus:border-orange-400";
const cardClass = "bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-xs";

function PeriodFilter({ period, setPeriod }: { period: PeriodId; setPeriod: (p: PeriodId) => void }) {
  return (
    <div className="flex flex-wrap gap-1 p-1 bg-gray-200/70 rounded-xl text-xs font-bold w-fit" role="tablist" aria-label="Período">
      {PERIODS.map(p => (
        <button
          key={p.id}
          type="button"
          onClick={() => setPeriod(p.id)}
          className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${period === p.id ? 'bg-orange-500 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function EmptySales({ text = 'Nenhuma venda ainda neste período.' }: { text?: string }) {
  return (
    <div className="text-center py-10">
      <Receipt className="w-10 h-10 mx-auto text-gray-300" aria-hidden="true" />
      <p className="text-sm text-gray-500 mt-2 font-medium">{text}</p>
      <p className="text-[11px] text-gray-400">Assim que entrarem pedidos na loja, os números aparecem aqui automaticamente.</p>
    </div>
  );
}

const orderNumber = (o: Order) => `#${String(o.id).replace(/^#/, '')}`;
const orderAddress = (o: Order) =>
  o.address?.street
    ? `${o.address.street}${o.address.number ? `, Nº ${o.address.number}` : ''}${o.address.neighborhood ? ` - ${o.address.neighborhood}` : ''}${o.address.city ? ` - ${o.address.city}${o.address.state ? `/${o.address.state}` : ''}` : ''}`
    : '';
/** Nome/telefone do cliente (pedido manual guarda no address jsonb). */
const customerName = (o: Order) => o.address?.customerName || '';
const customerPhone = (o: Order) => o.address?.customerPhone || '';
const isPickup = (o: Order) => /retirada|balc/i.test(o.deliveryOption || '');
const channelLabel = (o: Order) => o.deliveryOption || 'Loja online';
const deliveryIcon = (o: Order) => {
  const label = (o.deliveryOption || '').toLowerCase();
  const cls = "w-3 h-3 inline -mt-0.5";
  if (label.includes('mercado livre')) return <span className="inline-block w-2.5 h-2.5 rounded-full bg-yellow-300 align-middle" aria-hidden="true" />;
  if (label.includes('shopee')) return <span className="inline-block w-2.5 h-2.5 rounded-full bg-orange-400 align-middle" aria-hidden="true" />;
  if (label.includes('ifood')) return <span className="inline-block w-2.5 h-2.5 rounded-full bg-red-500 align-middle" aria-hidden="true" />;
  if (label.includes('expresso')) return <Zap className={cls} aria-hidden="true" />;
  if (label.includes('transportadora')) return <Truck className={cls} aria-hidden="true" />;
  if (label.includes('entrega local') || label === 'entrega') return <Bike className={cls} aria-hidden="true" />;
  if (label.includes('balc')) return <Store className={cls} aria-hidden="true" />;
  return <Package className={cls} aria-hidden="true" />;
};
const DeliveryBadge: React.FC<{ order: Order }> = ({ order }) => (
  <span className="bg-[#0B3D91] text-white text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
    {deliveryIcon(order)} {channelLabel(order)}
  </span>
);

/** Origem do pedido: site (checkout do cliente) x direto da loja (PDV).
 *  Pedidos novos gravam address.origin; antigos são inferidos dos dados
 *  que já existem (manual/canal = loja; cliente do site = site). */
const orderOrigin = (o: Order): 'site' | 'loja' | null => {
  if (o.address?.origin === 'site' || o.address?.origin === 'loja') return o.address.origin;
  if (o.address?.manual || o.address?.channel) return 'loja';
  if ((o.statusHistory || []).some(h => /manualmente no PDV/i.test(h.description || ''))) return 'loja';
  if (o.customerId) return 'site';
  if (o.address?.customerName) return 'loja';
  return null;
};
const originLabel = (o: Order) =>
  orderOrigin(o) === 'site' ? 'Pedido pelo site'
  : orderOrigin(o) === 'loja' ? 'Pedido direto da loja'
  : 'Origem não registrada';
const OriginBadge: React.FC<{ order: Order }> = ({ order }) => {
  const origin = orderOrigin(order);
  return (
    <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${origin === 'site' ? 'bg-sky-100 text-sky-800' : origin === 'loja' ? 'bg-orange-100 text-orange-800' : 'bg-gray-100 text-gray-500'}`}>
      {origin === 'site' ? <><Globe className="w-3 h-3 inline -mt-0.5" aria-hidden="true" /> Site</> : origin === 'loja' ? <><Store className="w-3 h-3 inline -mt-0.5" aria-hidden="true" /> Direto da loja</> : 'Origem ?'}
    </span>
  );
};
const MarketplaceHoldBadge: React.FC<{ order: Order }> = ({ order }) =>
  order.address?.marketplaceHold ? (
    <span className="bg-red-600 text-white text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
      Marketplace — entregar quando a loja abrir
    </span>
  ) : null;
const cpfLine = (o: Order) =>
  o.address?.cpfOnInvoice && o.address?.cpf
    ? `CPF NA NOTA: ${formatCpf(o.address.cpf)}`
    : 'Sem CPF na nota';

function matchesSearch(o: Order, q: string) {
  if (!q.trim()) return true;
  const hay = [o.id, o.paymentMethod, o.deliveryOption, originLabel(o), orderAddress(o),
    customerName(o), customerPhone(o), o.address?.note || '', o.address?.courier?.name || '', o.address?.courier?.plate || '',
    ...(o.items || []).map(i => i.product.name)].join(' ').toLowerCase();
  return hay.includes(q.trim().toLowerCase());
}

/* ---------------- Shell: menu lateral azul agrupado ---------------- */

interface MenuItem { id: ModuleId; label: string; icon: React.ReactNode; badge?: number; }
interface MenuGroup { title?: string; items: MenuItem[]; }

export const AdminPanel: React.FC<{ userEmail?: string; userName?: string; staffRole?: StaffRole; onLogout?: () => void }> = ({ userEmail, userName, staffRole: staffRoleProp = 'admin', onLogout }) => {
  const staffRole = staffRoleProp as StaffRole;
  const { products, addProduct, updateProduct, deleteProduct, orders, refreshOrders, loadOrderDetail, addManualOrder, confirmPixPayment, updateOrderStatus, cancelOrder, deliveryOptions, coupons, addCoupon, toggleCouponStatus, deleteCoupon } = useApp();
  const [module, setModule] = useState<ModuleId>('home');
  const [period, setPeriod] = useState<PeriodId>('today');
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuSearch, setMenuSearch] = useState('');
  const [chatUnread, setChatUnread] = useState(0);
  const [printerSettings, setPrinterSettings] = useState<PrinterSettings>(DEFAULT_PRINTER_SETTINGS);
  const [printQueue, setPrintQueue] = useState<{ order: Order | null; settings: PrinterSettings }[]>([]);
  const [printJob, setPrintJob] = useState<{ order: Order | null; settings: PrinterSettings } | null>(null);
  const [newOrderAlert, setNewOrderAlert] = useState('');
  const knownOrderIdsRef = useRef<Set<string> | null>(null);
  const printerSettingsRef = useRef(printerSettings);
  printerSettingsRef.current = printerSettings;

  // Configuração da impressora (papel, cópias, automático) do admin.
  useEffect(() => {
    let cancelled = false;
    clientAdminGetStoreSettings()
      .then(data => { if (!cancelled) setPrinterSettings(data.printerSettings); })
      .catch(() => { /* sem rede/tabela: vale o padrão 80mm, 1 cópia */ });
    return () => { cancelled = true; };
  }, []);

  const printedIds = (): string[] => {
    try { return JSON.parse(localStorage.getItem('capi_printed_order_ids') || '[]'); }
    catch { return []; }
  };
  const markPrinted = (id: string) => {
    try {
      const ids = [...printedIds().filter(x => x !== id), id].slice(-200);
      localStorage.setItem('capi_printed_order_ids', JSON.stringify(ids));
    } catch { /* sem localStorage: vale a memória da sessão */ }
  };

  const enqueuePrint = (order: Order | null, settings: PrinterSettings = printerSettingsRef.current) =>
    setPrintQueue(q => [...q, { order, settings }]);

  /**
   * Botão Imprimir (manual): imprime sempre, mesmo se já saiu automático.
   * A lista é leve (sem CPF/comprovante): busca o detalhe antes de
   * imprimir para a comanda sair completa; sem rede, imprime o que tem.
   */
  const printOrder = (order: Order | null, settings?: PrinterSettings) => {
    const chosen = settings ?? printerSettingsRef.current;
    if (!order) { enqueuePrint(null, chosen); return; }
    if (order.address?.cpf || !order.address?.cpfOnInvoice) {
      enqueuePrint(order, chosen);
      return;
    }
    loadOrderDetail(order.id)
      .then(detail => enqueuePrint(detail, chosen))
      .catch(() => enqueuePrint(order, chosen));
  };

  // Fila: um cupom/comanda por vez, na janela de impressão do navegador.
  useEffect(() => {
    if (printJob || printQueue.length === 0) return;
    setPrintJob(printQueue[0]);
    setPrintQueue(q => q.slice(1));
  }, [printJob, printQueue]);

  useEffect(() => {
    if (!printJob) return;
    let done = false;
    const finish = () => { if (!done) { done = true; setPrintJob(null); } };
    const timer = setTimeout(() => window.print(), 60);
    window.addEventListener('afterprint', finish);
    const fallback = setTimeout(finish, 120000);
    return () => {
      clearTimeout(timer); clearTimeout(fallback);
      window.removeEventListener('afterprint', finish);
    };
  }, [printJob]);

  const beepNewOrder = () => {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      [880, 1174].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = freq;
        gain.gain.value = 0.08;
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.18);
        osc.stop(ctx.currentTime + i * 0.18 + 0.16);
      });
    } catch { /* som é só um extra */ }
  };

  // Automação das comandas: com o admin aberto, procura pedido novo a
  // cada 20s. Na primeira leitura só memoriza os pedidos existentes
  // (nada de imprimir pedido antigo); depois, cada pedido novo que
  // chegar — da loja ou manual — entra na fila uma única vez.
  useEffect(() => {
    if (!printerSettings.autoPrintComandas) { knownOrderIdsRef.current = null; return; }
    let cancelled = false;
    const check = async () => {
      try {
        const fresh = await refreshOrders();
        if (cancelled || !Array.isArray(fresh)) return;
        const ids = fresh.map(o => String(o.id));
        if (knownOrderIdsRef.current === null) {
          knownOrderIdsRef.current = new Set(ids);
          return;
        }
        const already = new Set(printedIds());
        const novos = fresh.filter(o =>
         !knownOrderIdsRef.current!.has(String(o.id)) && !already.has(String(o.id)));
        knownOrderIdsRef.current = new Set(ids);
        if (novos.length > 0) {
          beepNewOrder();
          setNewOrderAlert(novos.length === 1
            ? `Pedido novo ${orderNumber(novos[0])} — comanda na fila de impressão.`
            : `${novos.length} pedidos novos — comandas na fila de impressão.`);
          novos.forEach(o => { markPrinted(String(o.id)); printOrder(o); });
        }
      } catch { /* rede: tenta de novo no próximo ciclo */ }
    };
    void check();
    const timer = setInterval(() => void check(), 20000);
    return () => { cancelled = true; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printerSettings.autoPrintComandas]);

  // Badge de atendimento: mensagens de cliente ainda não lidas.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      clientAdminChatList()
        .then(data => { if (!cancelled) setChatUnread(data.unreadTotal); })
        .catch(() => { /* sem tabela/rede: badge fica zerado */ });
    };
    load();
    const timer = setInterval(load, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  const periodOrders = useMemo(() => filterByPeriod(orders, period).filter(isSale), [orders, period]);
  const soldRows = useMemo(() => aggregateSold(periodOrders), [periodOrders]);

  const stats = useMemo(() => {
    const revenue = periodOrders.reduce((s, o) => s + o.total, 0);
    const items = periodOrders.reduce(
      (s, o) => s + (o.items || []).reduce((a, i) => a + i.quantity, 0), 0);
    return {
      revenue,
      orders: periodOrders.length,
      ticket: periodOrders.length ? revenue / periodOrders.length : 0,
      items,
    };
  }, [periodOrders]);

  const pendingCount = orders.filter(o => pdvTabOf(o.status) === 'preparando').length;
  const lowStockCount = products.filter(p => p.stock <= 5).length;

  const groups: MenuGroup[] = [
    { items: [
      { id: 'home', label: 'Início', icon: <Home className="w-4 h-4" /> },
      { id: 'pdv', label: 'PDV - Frente de Caixa', icon: <MonitorSmartphone className="w-4 h-4" />, badge: pendingCount },
      { id: 'history', label: 'Histórico de Pedidos', icon: <History className="w-4 h-4" /> },
      { id: 'billing', label: 'Faturamento Diário', icon: <CircleDollarSign className="w-4 h-4" /> },
    ]},
    { title: 'Gestão', items: [
      { id: 'chat', label: 'Atendimento', icon: <MessageCircle className="w-4 h-4" />, badge: chatUnread },
      { id: 'reports', label: 'Relatórios e Gestão', icon: <FileBarChart className="w-4 h-4" /> },
      { id: 'finance', label: 'Financeiro', icon: <Wallet className="w-4 h-4" /> },
      { id: 'settings', label: 'Configurações da loja', icon: <Settings className="w-4 h-4" /> },
      { id: 'team', label: 'Equipe e perfis', icon: <Users className="w-4 h-4" /> },
      { id: 'couriers', label: 'Motoboys', icon: <Bike className="w-4 h-4" /> },
    ]},
    { title: 'Catálogo e Cadastros', items: [
      { id: 'catalog', label: 'Catálogo de produtos', icon: <Package className="w-4 h-4" /> },
      { id: 'stock', label: 'Estoque', icon: <Boxes className="w-4 h-4" />, badge: lowStockCount },
    ]},
  ];

  const visibleGroups = groups
    .map(g => ({ ...g, items: g.items.filter(i =>
      MODULE_ROLES[i.id].includes(staffRole) &&
      i.label.toLowerCase().includes(menuSearch.toLowerCase())) }))
    .filter(g => g.items.length > 0);

  // Papel sem acesso ao módulo aberto (ex.: trocou de papel): volta ao Início.
  useEffect(() => {
    if (!MODULE_ROLES[module].includes(staffRole)) setModule('home');
  }, [module, staffRole]);

  const go = (id: ModuleId) => { setModule(id); setMenuOpen(false); };

  const sidebar = (
    <div className="flex flex-col h-full bg-[#0B3D91] text-white">
      <div className="flex items-center gap-2.5 px-4 py-4 border-b border-white/15">
        <span className="w-10 h-10 bg-orange-500 rounded-2xl flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5 text-white" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black tracking-tight leading-tight">Capitão Embalagens</p>
          <p className="text-[11px] text-blue-200 truncate">
            {userName ? `${userName} · ` : ''}{STAFF_ROLE_LABEL[staffRole]}{userEmail ? ` · ${userEmail}` : ''}
          </p>
        </div>
        <button type="button" onClick={() => setMenuOpen(false)} className="lg:hidden p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" aria-label="Fechar menu">
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="px-3 pt-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-blue-200" />
          <input
            value={menuSearch}
            onChange={e => setMenuSearch(e.target.value)}
            placeholder="Buscar no menu"
            className="w-full bg-white/10 border border-white/20 pl-9 pr-3 py-2 rounded-xl text-sm text-white placeholder:text-blue-200 outline-none focus:ring-2 focus:ring-orange-400/60"
          />
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto p-2 space-y-1" aria-label="Menu da administração">
        {visibleGroups.map((g, gi) => (
          <div key={gi}>
            {g.title && (
              <p className="px-3 pt-4 pb-1 text-[10px] font-black uppercase tracking-widest text-blue-300">{g.title}</p>
            )}
            {g.items.map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => go(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-bold text-left transition-colors cursor-pointer ${
                  module === item.id ? 'bg-orange-500 text-white shadow-md' : 'text-blue-100 hover:bg-white/10 hover:text-white'
                }`}
              >
                {item.icon}
                <span className="flex-1">{item.label}</span>
                {!!item.badge && item.badge > 0 && (
                  <span className="bg-red-500 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full">{item.badge}</span>
                )}
              </button>
            ))}
          </div>
        ))}
        {visibleGroups.length === 0 && (
          <p className="px-3 py-4 text-xs text-blue-200">Nenhum item do menu encontrado.</p>
        )}
      </nav>
      {onLogout && (
        <div className="p-3 border-t border-white/15">
          <button type="button" onClick={onLogout} className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-bold text-blue-100 hover:bg-white/10 hover:text-white cursor-pointer transition-colors">
            <LogOut className="w-4 h-4" /> Sair
          </button>
        </div>
      )}
    </div>
  );

  const titles: Record<ModuleId, string> = {
    home: 'Início', pdv: 'PDV - Frente de Caixa', history: 'Histórico de Pedidos',
    billing: 'Faturamento Diário', reports: 'Relatórios e Gestão', finance: 'Financeiro',
    catalog: 'Catálogo de produtos', stock: 'Estoque', chat: 'Atendimento',
    settings: 'Configurações da loja', team: 'Equipe e perfis', couriers: 'Motoboys',
  };

  return (
    <div className="min-h-screen bg-gray-100 text-left lg:flex">
      {/* Drawer (celular) */}
      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMenuOpen(false)} />
          <aside className="absolute left-0 top-0 bottom-0 w-72 max-w-[85vw] shadow-2xl">{sidebar}</aside>
        </div>
      )}
      {/* Fixo (desktop) */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">{sidebar}</aside>

      <div className="flex-1 min-w-0">
        <header className="lg:hidden sticky top-0 z-30 bg-[#0B3D91] text-white flex items-center gap-3 px-4 py-3 shadow-md">
          <button type="button" onClick={() => setMenuOpen(true)} className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" aria-label="Abrir menu">
            <Menu className="w-6 h-6" />
          </button>
          <div className="min-w-0">
            <p className="text-sm font-black leading-tight truncate">Capitão Embalagens</p>
            <p className="text-[11px] text-blue-200 leading-tight">{titles[module]}</p>
          </div>
          {pendingCount > 0 && (
            <span className="ml-auto bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full">{pendingCount} em preparo</span>
          )}
        </header>

        <main className="px-3 sm:px-6 py-5 max-w-6xl w-full mx-auto space-y-4">
          {newOrderAlert && (
            <div className="bg-orange-500 text-white font-extrabold text-sm rounded-2xl px-4 py-3 flex items-center gap-2 shadow-md" role="alert">
              <Printer className="w-5 h-5 shrink-0" />
              <span className="flex-1">{newOrderAlert}</span>
              <button type="button" onClick={() => setNewOrderAlert('')} className="cursor-pointer" aria-label="Fechar aviso">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          {module !== 'home' && module !== 'pdv' && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-black text-gray-900 tracking-tight">{titles[module]}</h2>
              {(module === 'billing' || module === 'reports' || module === 'finance') && (
                <PeriodFilter period={period} setPeriod={setPeriod} />
              )}
            </div>
          )}

          {module === 'home' && (
            <HomeModule go={go} pendingCount={pendingCount} lowStockCount={lowStockCount} staffRole={staffRole} />
          )}
          {module === 'pdv' && (
            <PdvModule
              orders={orders} products={products} refreshOrders={refreshOrders}
              onGoCatalog={() => go('catalog')}
              addManualOrder={addManualOrder}
              confirmPixPayment={confirmPixPayment} updateOrderStatus={updateOrderStatus}
              cancelOrder={cancelOrder} staffRole={staffRole} deliveryOptions={deliveryOptions}
              printerSettings={printerSettings}
              onPrintOrder={(order) => { markPrinted(String(order.id)); printOrder(order); }}
            />
          )}
          {module === 'history' && (
            <HistoryModule orders={orders} period={period} setPeriod={setPeriod} stats={stats} onPrintOrder={printOrder} cancelOrder={cancelOrder} staffRole={staffRole} />
          )}
          {module === 'billing' && (
            <DashboardModule orders={periodOrders} stats={stats} />
          )}
          {module === 'reports' && (
            <div className="space-y-4">
              <SoldModule rows={soldRows} hasOrders={periodOrders.length > 0} />
              <ReportsModule orders={periodOrders} soldRows={soldRows} period={period} />
            </div>
          )}
          {module === 'finance' && (
            <FinanceModule
              orders={periodOrders} coupons={coupons} addCoupon={addCoupon}
              toggleCouponStatus={toggleCouponStatus} deleteCoupon={deleteCoupon}
            />
          )}
          {module === 'catalog' && (
            <ProductsModule
              products={products} addProduct={addProduct}
              updateProduct={updateProduct} deleteProduct={deleteProduct}
            />
          )}
          {module === 'stock' && (
            <StockModule products={products} updateProduct={updateProduct} onGoCatalog={() => go('catalog')} />
          )}
          {module === 'chat' && (
            <ChatModule onUnreadChange={setChatUnread} />
          )}
          {module === 'settings' && staffRole === 'admin' && (
            <SettingsModule printerSettings={printerSettings} onPrinterSettingsChange={setPrinterSettings} onPrintTest={(settings) => printOrder(null, settings)} />
          )}
          {module === 'team' && staffRole === 'admin' && (
            <TeamModule />
          )}
          {module === 'couriers' && (
            <CouriersModule staffRole={staffRole} />
          )}
        </main>
      </div>
      {printJob && <PrintCouponArea order={printJob.order} settings={printJob.settings} />}
    </div>
  );
};

/* ---------------- Início: atalhos ---------------- */

function HomeModule({ go, pendingCount, lowStockCount, staffRole }: {
  go: (id: ModuleId) => void; pendingCount: number; lowStockCount: number; staffRole: StaffRole;
}) {
  const shortcuts: { id: ModuleId; title: string; desc: string; icon: React.ReactNode; border: string; badge?: string }[] = [
    {
      id: 'pdv', title: 'PDV - Frente de Caixa',
      desc: 'Quadro de pedidos: fila, preparo, entrega e conclusão.',
      icon: <MonitorSmartphone className="w-7 h-7 text-[#0B3D91]" />, border: 'border-l-[#0B3D91]',
      badge: pendingCount > 0 ? `${pendingCount} em preparo` : undefined,
    },
    {
      id: 'billing', title: 'Faturamento Diário',
      desc: 'Quanto vendeu hoje, ticket médio e itens vendidos.',
      icon: <CircleDollarSign className="w-7 h-7 text-emerald-600" />, border: 'border-l-emerald-500',
    },
    {
      id: 'catalog', title: 'Catálogo de produtos',
      desc: 'Cadastrar, editar e excluir produtos da loja.',
      icon: <Package className="w-7 h-7 text-orange-500" />, border: 'border-l-orange-500',
    },
    {
      id: 'stock', title: 'Estoque',
      desc: 'Quantidades, alertas de estoque baixo e ajuste rápido.',
      icon: <Boxes className="w-7 h-7 text-violet-600" />, border: 'border-l-violet-500',
      badge: lowStockCount > 0 ? `${lowStockCount} em alerta` : undefined,
    },
    {
      id: 'history', title: 'Histórico de Pedidos',
      desc: 'Todos os pedidos e o faturamento por período.',
      icon: <History className="w-7 h-7 text-sky-600" />, border: 'border-l-sky-500',
    },
    {
      id: 'settings', title: 'Configurações da loja',
      desc: 'Faixa de frete, WhatsApp da loja e impressora de cupons.',
      icon: <Settings className="w-7 h-7 text-slate-600" />, border: 'border-l-slate-500',
    },
    {
      id: 'team', title: 'Equipe e perfis',
      desc: 'Criar atendente, gerente e administrador; trocar papel e remover acesso.',
      icon: <Users className="w-7 h-7 text-indigo-600" />, border: 'border-l-indigo-500',
    },
    {
      id: 'couriers', title: 'Motoboys',
      desc: 'Cadastrar entregadores e atribuir nas entregas do PDV.',
      icon: <Bike className="w-7 h-7 text-teal-600" />, border: 'border-l-teal-500',
    },
    {
      id: 'reports', title: 'Relatórios e Gestão',
      desc: 'Produtos mais vendidos por quantidade e exportação CSV.',
      icon: <FileBarChart className="w-7 h-7 text-rose-600" />, border: 'border-l-rose-500',
    },
  ];
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-black text-gray-900 tracking-tight">Bem vindo!</h2>
        <p className="text-sm text-gray-500">Selecione um atalho para começar</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {shortcuts.filter(s => MODULE_ROLES[s.id].includes(staffRole)).map(s => (
          <button
            key={s.id}
            type="button"
            onClick={() => go(s.id)}
            className={`bg-white rounded-2xl border border-gray-200 border-l-8 ${s.border} shadow-xs p-5 text-left flex items-center gap-4 hover:shadow-md transition-shadow cursor-pointer`}
          >
            <span className="shrink-0">{s.icon}</span>
            <span className="flex-1 min-w-0">
              <span className="flex items-center gap-2 flex-wrap">
                <span className="font-extrabold text-gray-900">{s.title}</span>
                {s.badge && (
                  <span className="bg-red-100 text-red-700 text-[10px] font-black px-2 py-0.5 rounded-full">{s.badge}</span>
                )}
              </span>
              <span className="block text-xs text-gray-500 mt-0.5">{s.desc}</span>
            </span>
            <ChevronRight className="w-5 h-5 text-gray-300 shrink-0" />
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------- PDV: quadro de pedidos ---------------- */


/* ---------------- Impressora: cupom do pedido ----------------
   Área que só aparece na impressão (@media print em index.css isola
   #print-coupon-area). A impressora é escolhida na janela do navegador;
   aqui valem papel, cópias (cupom repetido), nome da loja e rodapé. */
function PrintCouponArea({ order, settings }: { order: Order | null; settings: PrinterSettings }) {
  const width = settings.paperSize === '58mm' ? '54mm' : settings.paperSize === '80mm' ? '76mm' : '180mm';
  const fontSize = settings.paperSize === 'A4' ? 14 : settings.paperSize === '58mm' ? 11 : 12;
  const copies = Math.min(3, Math.max(1, settings.copies || 1));
  const testOrder: Order = {
    id: 'TESTE', date: new Date().toLocaleString('pt-BR'),
    items: [{ product: { id: 'teste', name: 'Produto de teste', price: 10, category: '', image: '', description: '', brand: 'Marca', stock: 1, rating: 0, code: 'TESTE-001', reviews: [], relatedProducts: [] } as Product, quantity: 2 }],
    total: 20, status: 'Preparando', paymentMethod: 'Dinheiro', paymentStatus: 'paid',
    deliveryOption: 'Retirada na Loja',
    address: { street: '', number: '', city: '', state: '', zipCode: '', customerName: 'Cliente Teste', customerPhone: '(11) 99999-9999', origin: 'loja', channel: 'balcao', manual: true, createdByName: 'Equipe da loja', cpfOnInvoice: false, note: 'Observação de teste' },
    trackingCode: '', statusHistory: [],
  };
  const o = order ?? testOrder;
  const items = o.items || [];
  const itemsCount = items.reduce((a, i) => a + i.quantity, 0);
  const subtotal = o.subtotal ?? items.reduce((a, i) => a + itemPrice(i) * i.quantity, 0);
  const origin = orderOrigin(o);
  const paid = o.paymentStatus === 'paid' || o.pixConfirmed;
  const paymentLabel = `${o.paymentMethod === 'OnDelivery' ? 'Pagar na entrega/retirada' : o.paymentMethod === 'PIX' && (o.address?.pixManual || o.paymentProvider === 'pix_manual') ? 'PIX manual — chave cadastrada' : o.paymentMethod || 'Não informado'}${paid ? ' — PAGO ' : ' — A PAGAR'}`;
  const fullAddress = orderAddress(o)
    ? `${orderAddress(o)}${o.address?.complement ? ` - ${o.address.complement}` : ''}${o.address?.zipCode ? ` - CEP ${o.address.zipCode}` : ''}`
    : '';
  const line = '================================';
  const thin = '--------------------------------';
  const center = (text: string, size = fontSize, weight = 800) => (
    <div style={{ textAlign: 'center', fontWeight: weight, fontSize: size, overflowWrap: 'anywhere' }}>{text}</div>
  );
  const divider = (ch = line) => <div style={{ textAlign: 'center', overflow: 'hidden', whiteSpace: 'nowrap' }}>{ch}</div>;
  const row = (left: string, right: string, bold = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: bold ? 800 : 400 }}>
      <span>{left}</span><span style={{ whiteSpace: 'nowrap' }}>{right}</span>
    </div>
  );
  const originBanner = () => (
    <div style={{ textAlign: 'center', fontWeight: 900, fontSize: fontSize + 3, border: '2px solid #000', padding: '1.5mm 1mm', margin: '2mm 0' }}>
      {origin === 'site' ? ' PEDIDO PELO SITE' : origin === 'loja' ? ' PEDIDO DIRETO DA LOJA' : 'ORIGEM NÃO REGISTRADA'}
    </div>
  );
  const cpfBanner = () => (
    <div style={{ textAlign: 'center', fontWeight: 900, fontSize: fontSize + 2, border: o.address?.cpfOnInvoice && o.address?.cpf ? '2px solid #000' : '1px dashed #000', padding: '1.5mm 1mm', margin: '2mm 0' }}>
       {cpfLine(o)}
    </div>
  );
  const customerBlock = () => (
    <>
      {customerName(o) && <div>Cliente: <strong>{customerName(o)}</strong></div>}
      {customerPhone(o) && <div>Telefone/WhatsApp: {customerPhone(o)}</div>}
      {fullAddress && !isPickup(o) && <div>Endereço: <strong>{fullAddress}</strong></div>}
      <div>Entrega: <strong>{deliveryIcon(o)} {(o.deliveryOption || 'DELIVERY').toUpperCase()}</strong>{o.shippingCost ? ` — frete ${fmtBRL(o.shippingCost)}` : ''}</div>
      {o.address?.courier && !isPickup(o) && (
        <div style={{ fontWeight: 900, border: '2px solid #000', padding: '1.5mm', margin: '2mm 0' }}>
           MOTOBOY: {o.address.courier.name}
          {o.address.courier.phone ? ` — ${o.address.courier.phone}` : ''}
          {o.address.courier.plate ? ` — Placa ${o.address.courier.plate}` : ''}
          {` (${COURIER_VEHICLE_LABEL[o.address.courier.vehicleType] || 'Moto'})`}
        </div>
      )}
      {o.address?.marketplaceHold && (
        <div style={{ fontWeight: 900, fontSize: fontSize + 2, border: '3px solid #000', padding: '1.5mm', margin: '2mm 0', textAlign: 'center' }}>
          MARKETPLACE — ENTREGAR QUANDO A LOJA ABRIR
        </div>
      )}
      {o.status === 'Cancelado' && (
        <div style={{ fontWeight: 900, border: '2px solid #000', padding: '1.5mm', margin: '2mm 0', textAlign: 'center' }}>
           PEDIDO CANCELADO{o.address?.cancelReason ? ` — ${o.address.cancelReason}` : ''}
        </div>
      )}
    </>
  );
  const coupon = (copy: number) => (
    <div key={copy} className="print-coupon" style={{ width, fontSize, fontFamily: "'Courier New', monospace", color: '#000', lineHeight: 1.45, padding: '2mm' }}>
      {settings.showStoreName && (
        <>
          {center('CAPITÃO EMBALAGENS', fontSize + 4, 900)}
          {center('Artigos de Papelaria e Embalagens Premium', fontSize - 1, 400)}
        </>
      )}
      {divider()}
      {center(order ? `CUPOM — PEDIDO ${orderNumber(o)}` : 'CUPOM DE TESTE', fontSize + 2)}
      <div>Data/hora: {o.date}</div>
      <div>Status: {o.status === 'Enviado' ? 'Saiu para entregar' : o.status}</div>
      {originBanner()}
      {customerBlock()}
      {o.address?.createdByName && <div>Atendente: {o.address.createdByName}</div>}
      {divider(thin)}
      {center(`ITENS (${itemsCount})`, fontSize + 1)}
      {items.map((item, i) => (
        <div key={i} style={{ marginBottom: '1mm' }}>
          <div><strong>{i + 1}. {item.quantity}x {item.product.name}</strong></div>
          {(item.product.code || item.product.brand) && (
            <div style={{ paddingLeft: '4mm' }}>
              {item.product.code ? `Cód.: ${item.product.code}` : ''}{item.product.code && item.product.brand ? ' • ' : ''}{item.product.brand || ''}
            </div>
          )}
          {row(`   ${fmtBRL(itemPrice(item))} un.`, fmtBRL(itemPrice(item) * item.quantity))}
        </div>
      ))}
      {divider(thin)}
      {row('Subtotal', fmtBRL(subtotal))}
      {!!o.shippingCost && row('Frete', fmtBRL(o.shippingCost))}
      {!!o.couponDiscount && row(`Cupom ${o.couponCode || ''}`, `- ${fmtBRL(o.couponDiscount)}`)}
      {!!o.cashbackUsed && row('Cashback usado', `- ${fmtBRL(o.cashbackUsed)}`)}
      {row('TOTAL', fmtBRL(o.total), true)}
      <div>Pagamento: <strong>{paymentLabel}</strong></div>
      {cpfBanner()}
      {o.address?.note && <div style={{ fontWeight: 800 }}>OBS.: {o.address.note}</div>}
      {divider()}
      {settings.footerText && center(settings.footerText, fontSize, 400)}
      {copies > 1 && center(`Via ${copy + 1} de ${copies}`, fontSize - 1, 400)}
    </div>
  );
  const comanda = (copy: number) => (
    <div key={`comanda-${copy}`} className="print-coupon" style={{ width, fontSize: fontSize + 1, fontFamily: "'Courier New', monospace", color: '#000', lineHeight: 1.5, padding: '2mm' }}>
      {settings.showStoreName && center('CAPITÃO EMBALAGENS', fontSize + 2, 900)}
      {center(order ? orderNumber(o) : 'TESTE', fontSize + 12, 900)}
      {center(`COMANDA — ${(o.deliveryOption || 'DELIVERY').toUpperCase()}`, fontSize + 3, 900)}
      {originBanner()}
      <div>Data/hora: {o.date}</div>
      <div>Status: {o.status === 'Enviado' ? 'Saiu para entregar' : o.status}</div>
      {customerBlock()}
      {o.address?.createdByName && <div>Atendente: <strong>{o.address.createdByName}</strong></div>}
      {divider()}
      {center(`SEPARAR — ${itemsCount} ${itemsCount === 1 ? 'ITEM' : 'ITENS'}`, fontSize + 2, 900)}
      {divider(thin)}
      {items.map((item, i) => (
        <div key={i} style={{ marginBottom: '2mm' }}>
          <div style={{ fontWeight: 900, fontSize: fontSize + 4 }}>
            {i + 1}. {item.quantity}x {item.product.name}
          </div>
          {(item.product.code || item.product.brand) && (
            <div style={{ paddingLeft: '5mm' }}>
              {item.product.code ? `Cód.: ${item.product.code}` : ''}{item.product.code && item.product.brand ? ' • ' : ''}{item.product.brand || ''}
            </div>
          )}
          <div style={{ paddingLeft: '5mm' }}>{fmtBRL(itemPrice(item))} un. = {fmtBRL(itemPrice(item) * item.quantity)}</div>
        </div>
      ))}
      {divider()}
      {o.address?.note && (
        <div style={{ fontWeight: 900, fontSize: fontSize + 2, border: '2px solid #000', padding: '1.5mm', margin: '2mm 0' }}>
           OBS.: {o.address.note}
        </div>
      )}
      <div>Pagamento: <strong>{paymentLabel}</strong></div>
      {row('TOTAL DO PEDIDO', fmtBRL(o.total), true)}
      {cpfBanner()}
      {settings.footerText && center(settings.footerText, fontSize, 400)}
      {copies > 1 && center(`Via ${copy + 1} de ${copies}`, fontSize - 1, 400)}
    </div>
  );
  const mode = settings.printMode || 'ambos';
  return (
    <div id="print-coupon-area" aria-hidden="true">
      {Array.from({ length: copies }, (_, i) => (
        <React.Fragment key={i}>
          {mode !== 'cupom' && comanda(i)}
          {mode !== 'comanda' && coupon(i)}
        </React.Fragment>
      ))}
    </div>
  );
}

function PdvModule({ orders, products, refreshOrders, addManualOrder, confirmPixPayment, updateOrderStatus, cancelOrder, staffRole, deliveryOptions, onGoCatalog, printerSettings, onPrintOrder }: {
  orders: Order[];
  products: Product[];
  onGoCatalog: () => void;
  refreshOrders: () => Promise<Order[]>;
  addManualOrder: (payload: ManualOrderPayload) => Promise<Order>;
  confirmPixPayment: (id: string) => Promise<void>;
  updateOrderStatus: (id: string, status: Order['status']) => Promise<void>;
  cancelOrder: (id: string, reason: string) => Promise<void>;
  staffRole: StaffRole;
  deliveryOptions: DeliveryOption[];
  printerSettings: PrinterSettings;
  onPrintOrder: (order: Order) => void;
}) {
  const [pdvTab, setPdvTab] = useState<PdvTab>('preparando');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Formulário de novo pedido: null = fechado; senão o tipo escolhido.
  const [formChannel, setFormChannel] = useState<'balcao' | 'delivery' | null>(null);
  const [success, setSuccess] = useState('');
  const { storeStatus } = useApp();

  const refresh = async () => {
    setRefreshing(true);
    try { await refreshOrders(); } finally { setRefreshing(false); }
  };

  const visible = orders
    .filter(o => pdvTabOf(o.status) === pdvTab)
    .filter(o => matchesSearch(o, search))
    .slice().reverse();

  const chips = PDV_TABS.map(tab => ({
    ...tab,
    count: orders.filter(o => pdvTabOf(o.status) === tab.id).length,
  }));
  const activeCount = chips.reduce((a, c) => a + c.count, 0);
  const currentTab = chips.find(c => c.id === pdvTab) ?? chips[0];

  const onOrderCreated = (order: Order) => {
    setFormChannel(null);
    setSearch('');
    setPdvTab('preparando');
    setOpenId(order.status === 'Entregue' ? null : order.id);
    setSuccess(order.status === 'Entregue'
      ? `Pedido ${orderNumber(order)} de balcão finalizado: pago e entregue. `
      : `Pedido ${orderNumber(order)} cadastrado e já está em Preparando.`);
    if (printerSettings.autoPrintComandas || printerSettings.autoPrintManualOrder) onPrintOrder(order);
  };

  return (
    <div className="space-y-4 -mx-3 sm:-mx-6 -mt-5">
      {/* Topo escuro do PDV */}
      <div className="bg-gray-900 text-white px-3 sm:px-6 py-4 space-y-3">
        <div className="flex items-center justify-between gap-3 max-w-6xl mx-auto">
          <h2 className="text-lg font-black tracking-tight">PDV - Frente de Caixa</h2>
          <span className="text-[11px] text-gray-400 font-bold">{activeCount} pedido{activeCount !== 1 ? 's' : ''} em andamento</span>
        </div>
        {/* Cadastrar/adicionar pedido quando precisar: os botões abrem o
            formulário de novo pedido já no tipo escolhido. */}
        <div className="grid grid-cols-2 gap-3 max-w-6xl mx-auto">
          <button
            type="button"
            onClick={() => { setSuccess(''); setFormChannel('balcao'); }}
            className="py-4 rounded-2xl font-black text-sm sm:text-base flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98] bg-gray-800 text-white hover:bg-gray-700 border border-gray-700"
          >
            <Store className="w-5 h-5" /> PEDIDO BALCÃO
          </button>
          <button
            type="button"
            onClick={() => { setSuccess(''); setFormChannel('delivery'); }}
            className="py-4 rounded-2xl font-black text-sm sm:text-base flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98] bg-orange-500 hover:bg-orange-400 text-white"
          >
            <Bike className="w-5 h-5" /> PEDIDO DELIVERY
          </button>
        </div>
        <button
          type="button"
          onClick={() => { setSuccess(''); setFormChannel('balcao'); }}
          className="w-full max-w-6xl mx-auto py-3 rounded-2xl font-black text-sm flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.99] bg-emerald-600 hover:bg-emerald-500 text-white"
        >
          <Plus className="w-5 h-5" /> Novo Pedido
        </button>
        <p className="text-[11px] text-gray-400 max-w-6xl mx-auto">
          Toque em Balcão ou Delivery para cadastrar um pedido novo e adicionar os produtos.
        </p>
        {!storeStatus.open && (
          <div className="max-w-6xl mx-auto bg-red-600/20 border border-red-400/60 text-red-100 rounded-2xl px-4 py-3 flex gap-2" role="alert">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <p className="text-sm font-bold">
              Loja fechada para o cliente. Pedido manual da equipe continua funcionando;
              Mercado Livre/iFood entram para entregar quando a loja abrir.
            </p>
          </div>
        )}
        {products.length === 0 && (
          <div className="max-w-6xl mx-auto bg-amber-500/15 border border-amber-400/50 text-amber-100 rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-300" />
            <p className="text-sm font-bold flex-1 min-w-[220px]">
              Nenhum produto cadastrado ainda. Cadastre o primeiro produto no Catálogo para poder adicionar itens ao pedido.
            </p>
            <button
              type="button" onClick={onGoCatalog}
              className="bg-orange-500 hover:bg-orange-400 text-white font-black px-4 py-2.5 rounded-xl text-sm flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all shrink-0"
            >
              <Plus className="w-4 h-4" /> Cadastrar primeiro produto
            </button>
          </div>
        )}
      </div>

      <div className="px-3 sm:px-6 space-y-3 max-w-6xl mx-auto w-full">
        {success && (
          <div className="bg-emerald-50 border border-emerald-300 text-emerald-800 font-bold text-sm rounded-2xl px-4 py-3 flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 shrink-0" /> {success}
          </div>
        )}
        {/* Barra de ações */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Buscar pedido, cliente ou telefone"
              className={`${inputClass} pl-9 py-2.5`}
            />
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="bg-[#0B3D91] hover:bg-[#0B3D91]/90 disabled:opacity-50 text-white font-bold px-4 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Atualizar
          </button>
        </div>

        {/* Abas de status estilo Mercado Livre: só Preparando e Saiu para entregar */}
        <div className="flex bg-white rounded-t-xl border border-gray-200 border-b-0 px-2 overflow-x-auto" role="tablist" aria-label="Status dos pedidos">
          {chips.map(chip => {
            const selected = pdvTab === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setPdvTab(chip.id)}
                className={`whitespace-nowrap px-4 py-3 text-sm cursor-pointer border-b-2 -mb-px transition-colors ${
                  selected
                    ? 'border-[#3483fa] text-[#3483fa] font-semibold'
                    : 'border-transparent text-gray-600 font-medium hover:text-[#3483fa]'
                }`}
              >
                {chip.label} <span className="text-gray-400 font-normal">({chip.count})</span>
              </button>
            );
          })}
        </div>

        {visible.length === 0 ? (
          <div className={cardClass}>
            <EmptySales text={search && currentTab.count > 0 ? 'Nenhum pedido nesse filtro.' : currentTab.emptyText} />
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {visible.map(order => (
              <OrderCard
                key={order.id}
                order={order}
                open={openId === order.id}
                onToggle={() => setOpenId(openId === order.id ? null : order.id)}
                confirmPixPayment={confirmPixPayment}
                updateOrderStatus={updateOrderStatus}
                cancelOrder={cancelOrder}
                staffRole={staffRole}
                onPrintOrder={onPrintOrder}
              />
            ))}
          </div>
        )}
      </div>

      {formChannel && (
        <NewOrderForm
          initialChannel={formChannel}
          deliveryOptions={deliveryOptions}
          products={products}
          onGoCatalog={() => { setFormChannel(null); onGoCatalog(); }}
          addManualOrder={addManualOrder}
          onClose={() => setFormChannel(null)}
          onCreated={onOrderCreated}
        />
      )}
    </div>
  );
}

/* ---------------- Novo pedido manual (cadastrar/adicionar) ---------------- */

const MANUAL_PAYMENTS = ['Dinheiro', 'PIX', 'Cartão', 'Pagar na entrega'] as const;
const productUnitPrice = (p: Product) =>
  p.promoPrice && p.promoPrice > 0 && p.promoPrice < p.price ? p.promoPrice : p.price;

function NewOrderForm({ initialChannel, deliveryOptions, products, addManualOrder, onClose, onCreated, onGoCatalog }: {
  initialChannel: 'balcao' | 'delivery';
  deliveryOptions: DeliveryOption[];
  products: Product[];
  onGoCatalog: () => void;
  addManualOrder: (payload: ManualOrderPayload) => Promise<Order>;
  onClose: () => void;
  onCreated: (order: Order) => void;
}) {
  const [channel, setChannel] = useState<'balcao' | 'delivery'>(initialChannel);
  const [deliveryOptionId, setDeliveryOptionId] = useState<string>(
    initialChannel === 'delivery' ? 'entrega_local' : 'balcao'
  );
  const [completeNow, setCompleteNow] = useState(false);
  const chosenDelivery =
    deliveryOptions.find(o => o.id === deliveryOptionId) ||
    DEFAULT_DELIVERY_OPTIONS.find(o => o.id === deliveryOptionId) ||
    DEFAULT_DELIVERY_OPTIONS[1];
  const chooseChannel = (next: 'balcao' | 'delivery') => {
    setChannel(next);
    setDeliveryOptionId(next === 'delivery' ? 'entrega_local' : 'balcao');
    if (next === 'delivery') setCompleteNow(false);
  };
  const [customerNameInput, setCustomerNameInput] = useState('');
  const [customerPhoneInput, setCustomerPhoneInput] = useState('');
  const [street, setStreet] = useState('');
  const [number, setNumber] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [city, setCity] = useState('');
  const [stateUf, setStateUf] = useState('');
  const [zipCode, setZipCode] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<string>('Dinheiro');
  const [paid, setPaid] = useState(false);
  const [cpfOnInvoice, setCpfOnInvoice] = useState(false);
  const [cpfInput, setCpfInput] = useState('');
  const [note, setNote] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const selected = useMemo(
    () => products
      .filter(p => (quantities[p.id] || 0) > 0)
      .map(p => ({ product: p, quantity: quantities[p.id] })),
    [products, quantities]
  );
  const subtotalItems = selected.reduce(
    (sum, i) => sum + productUnitPrice(i.product) * i.quantity, 0
  );
  const total = subtotalItems + (chosenDelivery?.fee || 0);
  const itemsCount = selected.reduce((sum, i) => sum + i.quantity, 0);

  const catalog = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products
      .filter(p => !q || [p.name, p.brand, p.category, p.code]
        .join(' ').toLowerCase().includes(q))
      .slice(0, 60);
  }, [products, productSearch]);

  const setQty = (p: Product, qty: number) => {
    setError('');
    setQuantities(prev => {
      const next = { ...prev };
      const clamped = Math.max(0, Math.min(qty, p.stock));
      if (clamped === 0) delete next[p.id];
      else next[p.id] = clamped;
      return next;
    });
  };

  const submit = async () => {
    setError('');
    if (!customerNameInput.trim()) {
      setError('Informe o nome do cliente.');
      return;
    }
    if (chosenDelivery.requiresAddress && (!street.trim() || !city.trim())) {
      setError(`Pedido ${chosenDelivery.label} precisa de rua e cidade.`);
      return;
    }
    if (selected.length === 0) {
      setError('Adicione pelo menos um produto ao pedido.');
      return;
    }
    if (cpfOnInvoice && !isValidCpf(cpfInput)) {
      setError('CPF inválido. Confira o número ou escolha "Não" em CPF na nota.');
      return;
    }
    setSaving(true);
    try {
      const order = await addManualOrder({
        channel,
        deliveryOption: chosenDelivery.id,
        completeNow: completeNow && !chosenDelivery.requiresAddress,
        customerName: customerNameInput.trim(),
        customerPhone: customerPhoneInput.trim(),
        address: {
          street: street.trim(), number: number.trim(),
          neighborhood: neighborhood.trim(), city: city.trim(),
          state: stateUf.trim(), zipCode: zipCode.trim(),
        },
        paymentMethod,
        paid: paid || completeNow,
        cpfOnInvoice,
        cpf: cpfOnInvoice ? cpfDigits(cpfInput) : undefined,
        note: note.trim(),
        items: selected.map(i => ({ productId: i.product.id, quantity: i.quantity })),
      });
      onCreated(order);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível cadastrar o pedido. Tente de novo.');
    } finally {
      setSaving(false);
    }
  };

  const labelClass = 'block text-[11px] font-extrabold uppercase tracking-wider text-gray-500 mb-1';

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Novo pedido">
      <div className="bg-gray-100 w-full max-w-2xl max-h-[96vh] sm:max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl shadow-2xl">
        {/* Cabeçalho fixo */}
        <div className="sticky top-0 z-10 bg-gray-900 text-white px-4 sm:px-6 py-4 flex items-center justify-between gap-3 rounded-t-3xl">
          <div>
            <h3 className="text-base sm:text-lg font-black tracking-tight">Novo Pedido</h3>
            <p className="text-[11px] text-gray-400">Cadastre o cliente e adicione os produtos</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="p-2 rounded-xl hover:bg-white/10 cursor-pointer disabled:opacity-50" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-4 sm:px-6 py-4 space-y-4">
          {/* Tipo */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button" onClick={() => chooseChannel('balcao')}
              className={`py-3.5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98] ${
                channel === 'balcao' ? 'bg-gray-900 text-white ring-4 ring-orange-500/50' : 'bg-white text-gray-600 border border-gray-300'
              }`}
            >
              <Store className="w-5 h-5" /> BALCÃO
            </button>
            <button
              type="button" onClick={() => chooseChannel('delivery')}
              className={`py-3.5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98] ${
                channel === 'delivery' ? 'bg-orange-500 text-white ring-4 ring-orange-500/40' : 'bg-white text-gray-600 border border-gray-300'
              }`}
            >
              <Bike className="w-5 h-5" /> DELIVERY
            </button>
          </div>

          {/* Entrega / transportadora */}
          <section className={cardClass}>
            <h4 className="font-black text-gray-900 text-sm mb-1 flex items-center gap-2">
              <Truck className="w-4 h-4 text-orange-500" /> Entrega / transportadora
            </h4>
            <p className="text-[11px] text-gray-500 mb-3">
              Como o cliente recebe. A taxa é a configurada em Configurações da loja
              e entra no total; o servidor confere o valor.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {deliveryOptions.map(opt => (
                <button
                  key={opt.id} type="button"
                  onClick={() => {
                    setDeliveryOptionId(opt.id);
                    setChannel(opt.requiresAddress ? 'delivery' : 'balcao');
                    if (opt.requiresAddress) setCompleteNow(false);
                  }}
                  className={`py-2.5 px-2 rounded-xl text-xs font-extrabold cursor-pointer transition-all active:scale-[0.98] ${
                    deliveryOptionId === opt.id
                      ? 'bg-[#0B3D91] text-white shadow-md'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {opt.label}
                  <span className="block text-[10px] font-bold opacity-80">
                    {opt.fee === 0 ? 'GRÁTIS' : fmtBRL(opt.fee)}
                  </span>
                </button>
              ))}
            </div>
            {!chosenDelivery.requiresAddress && (
              <label className="mt-3 flex items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 cursor-pointer">
                <span>
                  <span className="block text-sm font-extrabold text-gray-900">Finalizar agora no balcão</span>
                  <span className="block text-xs text-gray-500 mt-0.5">
                    {completeNow
                      ? 'Ligado: cadastra já pago e entregue, sem entrar na fila.'
                      : 'Desligado: entra na fila Preparando, como os outros pedidos.'}
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={completeNow}
                  onChange={e => { setCompleteNow(e.target.checked); if (e.target.checked) setPaid(true); }}
                  className="h-6 w-6 shrink-0 accent-emerald-600 cursor-pointer"
                  aria-label="Finalizar agora no balcão"
                />
              </label>
            )}
          </section>

          {/* Cliente */}
          <section className={cardClass}>
            <h4 className="font-black text-gray-900 text-sm mb-3 flex items-center gap-2">
              <User className="w-4 h-4 text-[#0B3D91]" /> Cliente
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="manual-name">Nome do cliente *</label>
                <input id="manual-name" value={customerNameInput} onChange={e => setCustomerNameInput(e.target.value)}
                  placeholder="Ex.: Maria Silva" className={inputClass} autoComplete="name" />
              </div>
              <div>
                <label className={labelClass} htmlFor="manual-phone">Telefone / WhatsApp</label>
                <input id="manual-phone" value={customerPhoneInput} onChange={e => setCustomerPhoneInput(e.target.value)}
                  placeholder="(11) 99999-9999" className={inputClass} inputMode="tel" autoComplete="tel" />
              </div>
            </div>
            {chosenDelivery.requiresAddress && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3">
                <div className="col-span-2">
                  <label className={labelClass} htmlFor="manual-street">Rua *</label>
                  <input id="manual-street" value={street} onChange={e => setStreet(e.target.value)}
                    placeholder="Rua / Avenida" className={inputClass} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="manual-number">Número</label>
                  <input id="manual-number" value={number} onChange={e => setNumber(e.target.value)}
                    placeholder="123" className={inputClass} inputMode="numeric" />
                </div>
                <div>
                  <label className={labelClass} htmlFor="manual-neighborhood">Bairro</label>
                  <input id="manual-neighborhood" value={neighborhood} onChange={e => setNeighborhood(e.target.value)}
                    placeholder="Bairro" className={inputClass} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="manual-city">Cidade *</label>
                  <input id="manual-city" value={city} onChange={e => setCity(e.target.value)}
                    placeholder="Cidade" className={inputClass} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="manual-state">UF</label>
                  <input id="manual-state" value={stateUf} onChange={e => setStateUf(e.target.value.toUpperCase().slice(0, 2))}
                    placeholder="SP" className={inputClass} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="manual-zip">CEP</label>
                  <input id="manual-zip" value={zipCode} onChange={e => setZipCode(e.target.value)}
                    placeholder="00000-000" className={inputClass} inputMode="numeric" />
                </div>
              </div>
            )}
          </section>

          {/* ADICIONAR ITENS — parte principal */}
          <section className={cardClass}>
            <h4 className="font-black text-gray-900 text-sm mb-1 flex items-center gap-2">
              <ShoppingBag className="w-4 h-4 text-orange-500" /> Adicionar produtos
            </h4>
            <p className="text-[11px] text-gray-500 mb-3">Busque e toque no <strong>+</strong> para adicionar. Dá para adicionar vários produtos e ajustar a quantidade.</p>
            <div className="relative mb-3">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                value={productSearch} onChange={e => setProductSearch(e.target.value)}
                placeholder="Buscar produto pelo nome, marca ou código"
                className={`${inputClass} pl-9 py-2.5`} aria-label="Buscar produto"
              />
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-gray-100 -mx-1 px-1">
              {catalog.length === 0 && (
                products.length === 0 ? (
                  <div className="py-6 text-center space-y-3">
                    <p className="text-sm font-bold text-gray-700">Nenhum produto cadastrado ainda.</p>
                    <p className="text-xs text-gray-500">Cadastre um produto no Catálogo antes de adicionar itens ao pedido.</p>
                    <button
                      type="button" onClick={onGoCatalog}
                      className="bg-orange-500 hover:bg-orange-400 text-white font-black px-4 py-2.5 rounded-xl text-sm inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                    >
                      <Plus className="w-4 h-4" /> Cadastrar primeiro produto
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 py-6 text-center">Nenhum produto encontrado nessa busca.</p>
                )
              )}
              {catalog.map(p => {
                const qty = quantities[p.id] || 0;
                const out = p.stock <= 0;
                return (
                  <div key={p.id} className="flex items-center gap-3 py-2.5">
                    <img src={p.image} alt="" className="w-11 h-11 rounded-xl object-cover bg-gray-100 shrink-0" loading="lazy" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-gray-900 truncate">{p.name}</p>
                      <p className="text-[11px] text-gray-500">
                        <span className="font-black text-[#0B3D91]">{fmtBRL(productUnitPrice(p))}</span>
                        {p.promoPrice && p.promoPrice < p.price && (
                          <span className="line-through ml-1">{fmtBRL(p.price)}</span>
                        )}
                        {' • '}{out ? <span className="text-red-600 font-bold">sem estoque</span> : `estoque: ${p.stock}`}
                      </p>
                    </div>
                    {qty === 0 ? (
                      <button
                        type="button" disabled={out} onClick={() => setQty(p, 1)}
                        className="bg-orange-500 hover:bg-orange-400 disabled:bg-gray-200 disabled:text-gray-400 text-white font-black px-3.5 py-2.5 rounded-xl text-sm flex items-center gap-1 cursor-pointer active:scale-95 transition-all shrink-0"
                        aria-label={`Adicionar ${p.name}`}
                      >
                        <Plus className="w-4 h-4" /> Adicionar
                      </button>
                    ) : (
                      <div className="flex items-center gap-1 shrink-0">
                        <button type="button" onClick={() => setQty(p, qty - 1)} aria-label="Diminuir quantidade"
                          className="w-9 h-10 bg-gray-100 hover:bg-gray-200 rounded-xl flex items-center justify-center cursor-pointer active:scale-95">
                          <Minus className="w-4 h-4" />
                        </button>
                        <span className="w-8 text-center font-black text-gray-900">{qty}</span>
                        <button type="button" onClick={() => setQty(p, qty + 1)} disabled={qty >= p.stock} aria-label="Aumentar quantidade"
                          className="w-9 h-10 bg-orange-500 hover:bg-orange-400 disabled:bg-gray-200 disabled:text-gray-400 text-white rounded-xl flex items-center justify-center cursor-pointer active:scale-95">
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Itens adicionados */}
            {selected.length > 0 && (
              <div className="mt-3 bg-orange-50 border border-orange-200 rounded-2xl p-3 space-y-2">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-orange-700">
                  Itens do pedido ({itemsCount})
                </p>
                {selected.map(({ product: p, quantity }) => (
                  <div key={p.id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 min-w-0 truncate font-bold text-gray-800">{quantity}x {p.name}</span>
                    <span className="font-black text-[#0B3D91] shrink-0">{fmtBRL(productUnitPrice(p) * quantity)}</span>
                    <button type="button" onClick={() => setQty(p, 0)} aria-label={`Remover ${p.name}`}
                      className="p-1.5 text-red-500 hover:bg-red-100 rounded-lg cursor-pointer shrink-0">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <div className="flex justify-between text-gray-600">
                  <span>Subtotal</span><span>{fmtBRL(subtotalItems)}</span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>Frete ({chosenDelivery.label})</span>
                  <span>{chosenDelivery.fee === 0 ? 'GRÁTIS' : fmtBRL(chosenDelivery.fee)}</span>
                </div>
                <div className="flex justify-between border-t border-orange-200 pt-2 font-black text-gray-900">
                  <span>Total</span>
                  <span className="text-[#0B3D91]">{fmtBRL(total)}</span>
                </div>
              </div>
            )}
          </section>

          {/* Pagamento */}
          <section className={cardClass}>
            <h4 className="font-black text-gray-900 text-sm mb-3 flex items-center gap-2">
              <Wallet className="w-4 h-4 text-emerald-600" /> Pagamento
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MANUAL_PAYMENTS.map(method => (
                <button
                  key={method} type="button" onClick={() => setPaymentMethod(method)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-extrabold cursor-pointer transition-all active:scale-[0.98] ${
                    paymentMethod === method
                      ? 'bg-[#0B3D91] text-white shadow-md'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {method}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 mt-3">
              <button type="button" onClick={() => setPaid(true)}
                className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${paid ? 'bg-emerald-600 text-white shadow-md' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                 Já pagou
              </button>
              <button type="button" onClick={() => setPaid(false)}
                className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${!paid ? 'bg-amber-500 text-white shadow-md' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                Ainda não pagou
              </button>
            </div>
            <div className="mt-4">
              <p className={labelClass}>Precisa de CPF na nota?</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setCpfOnInvoice(true)}
                  className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${cpfOnInvoice ? 'bg-[#0B3D91] text-white shadow-md' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                   Sim, colocar CPF
                </button>
                <button type="button" onClick={() => setCpfOnInvoice(false)}
                  className={`py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${!cpfOnInvoice ? 'bg-[#0B3D91] text-white shadow-md' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                  Não precisa
                </button>
              </div>
              {cpfOnInvoice && (
                <div className="mt-3">
                  <label className={labelClass} htmlFor="manual-cpf">CPF para a nota</label>
                  <input id="manual-cpf" value={cpfInput}
                    onChange={e => setCpfInput(maskCpfInput(e.target.value))}
                    placeholder="000.000.000-00" className={inputClass} inputMode="numeric" autoComplete="off" />
                </div>
              )}
            </div>
            <div className="mt-3">
              <label className={labelClass} htmlFor="manual-note">Observação (opcional)</label>
              <input id="manual-note" value={note} onChange={e => setNote(e.target.value)}
                placeholder="Ex.: entregar depois das 18h, troco para R$ 100..."
                className={inputClass} />
            </div>
          </section>

          {error && (
            <div className="bg-red-50 border border-red-300 text-red-700 font-bold text-sm rounded-2xl px-4 py-3 flex items-center gap-2" role="alert">
              <AlertTriangle className="w-5 h-5 shrink-0" /> {error}
            </div>
          )}
        </div>

        {/* Rodapé fixo: total + salvar */}
        <div className="sticky bottom-0 bg-white border-t border-gray-200 px-4 sm:px-6 py-3 flex items-center gap-3 rounded-b-3xl">
          <div className="shrink-0">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-gray-400">Total • {itemsCount} ite{itemsCount !== 1 ? 'ns' : 'm'}</p>
            <p className="text-lg font-black text-[#0B3D91] leading-tight">{fmtBRL(total)}</p>
          </div>
          <button
            type="button" onClick={() => void submit()} disabled={saving}
            className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-black py-3.5 rounded-2xl text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-all"
          >
            <CheckCircle2 className="w-5 h-5" />
            {saving ? 'Cadastrando...' : completeNow ? 'Finalizar venda no balcão' : 'Cadastrar Pedido'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Cancelar pedido: só gerente/administrador, motivo obrigatório e
 *  confirmação. O servidor valida o papel e estorna estoque/cashback/cupom.
 *  Pedido já entregue só o administrador cancela (regra mostrada na tela). */
function CancelOrderBox({ order, staffRole, cancelOrder }: {
  order: Order;
  staffRole: StaffRole;
  cancelOrder: (id: string, reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  if (order.status === 'Cancelado') {
    return (
      <p className="bg-red-50 border border-red-200 text-red-700 font-bold rounded-xl px-3 py-2.5">
         Pedido cancelado{order.address?.cancelledByName ? ` por ${order.address.cancelledByName}` : ''}
        {order.address?.cancelReason ? <> — motivo: <strong>{order.address.cancelReason}</strong></> : null}
        . Estoque, cashback e cupom foram estornados.
      </p>
    );
  }
  if (staffRole === 'atendente') return null;
  const deliveredBlocked = order.status === 'Entregue' && staffRole !== 'admin';
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full bg-white hover:bg-red-50 text-red-700 border border-red-300 font-extrabold py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <X className="w-4 h-4" /> Cancelar pedido
      </button>
    );
  }
  return (
    <div className="bg-red-50 border border-red-200 rounded-2xl p-3 space-y-2">
      <p className="font-extrabold text-red-800">Cancelar o pedido {orderNumber(order)}?</p>
      <p className="text-red-700">
        O estoque volta, o cashback e o cupom são estornados e o pedido sai do
        faturamento. {deliveredBlocked
          ? 'Este pedido já foi entregue: só o administrador/coordenador pode cancelar.'
          : 'Se o cliente já pagou, combine a devolução do valor com ele.'}
      </p>
      <label className="block">
        <span className="text-[11px] font-extrabold uppercase tracking-wider text-red-700">Motivo do cancelamento *</span>
        <input
          value={reason}
          onChange={e => setReason(e.target.value.slice(0, 500))}
          placeholder="Ex.: cliente desistiu, produto avariado, pedido duplicado..."
          className={`${inputClass} mt-1`}
          maxLength={500}
        />
      </label>
      {error && <p className="font-bold text-red-700" role="alert">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={saving || deliveredBlocked}
          onClick={async () => {
            if (reason.trim().length < 3) {
              setError('Informe o motivo do cancelamento.');
              return;
            }
            if (!window.confirm(`Confirmar o cancelamento do pedido ${orderNumber(order)}? O estoque será estornado.`)) return;
            setSaving(true); setError('');
            try {
              await cancelOrder(order.id, reason.trim());
              setOpen(false);
            } catch (err: any) {
              setError(err?.message || 'Não foi possível cancelar no servidor. Tente de novo.');
            } finally {
              setSaving(false);
            }
          }}
          className="flex-1 bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-extrabold py-2.5 rounded-xl text-xs cursor-pointer"
        >
          {saving ? 'Cancelando…' : 'Confirmar cancelamento'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => { setOpen(false); setError(''); }}
          className="bg-white hover:bg-gray-100 text-gray-700 border border-gray-300 font-extrabold px-4 py-2.5 rounded-xl text-xs cursor-pointer"
        >
          Voltar
        </button>
      </div>
    </div>
  );
}

/**
 * Atribuir motoboy ao pedido de delivery (PDV e Histórico).
 * Retirada/Balcão não mostram o seletor. Lista só motoboys ativos;
 * o servidor valida de novo (ativo, delivery, papel da equipe).
 */
function CourierAssign({ order }: { order: Order }) {
  const { assignOrderCourier } = useApp();
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const assigned = order.address?.courier;
  const deliveredBy = order.address?.deliveredByCourier;

  useEffect(() => {
    let cancelled = false;
    clientAdminCouriersList()
      .then(data => {
        if (cancelled) return;
        setAvailable(data.available);
        setCouriers((data.couriers || []).filter(c => c.active));
      })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  if (isPickup(order)) return null;

  const choose = async (courierId: string) => {
    setBusy(true);
    setError('');
    try {
      await assignOrderCourier(order.id, courierId || null);
    } catch (err: any) {
      setError(err?.message || 'Motoboy não atribuído no servidor. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-teal-50 border border-teal-200 rounded-2xl p-3 space-y-2">
      <p className="font-bold text-gray-800 flex items-center gap-1.5">
        <Bike className="w-4 h-4 text-teal-700" /> Motoboy da entrega
      </p>
      {assigned ? (
        <p className="text-gray-700">
          <strong>{assigned.name}</strong>
          {assigned.phone ? ` • ${assigned.phone}` : ''}
          {assigned.plate ? ` • Placa ${assigned.plate}` : ''}
          {` (${COURIER_VEHICLE_LABEL[assigned.vehicleType] || 'Moto'})`}
        </p>
      ) : (
        <p className="text-gray-500">Nenhum motoboy atribuído ainda.</p>
      )}
      {deliveredBy && (
        <p className="text-emerald-700 font-bold">
           Entregue por {deliveredBy.name}{deliveredBy.plate ? ` (placa ${deliveredBy.plate})` : ''}
        </p>
      )}
      {order.status !== 'Cancelado' && order.status !== 'Entregue' && (
        available === false ? (
          <p className="text-amber-700 font-bold">
            Cadastro de motoboys ainda não ativado no banco (MOTOBOYS.sql).
          </p>
        ) : (
          <select
            value={assigned?.id || ''}
            disabled={busy || available === null}
            onChange={e => void choose(e.target.value)}
            className="w-full bg-white border border-gray-300 px-3 py-2 rounded-xl text-sm font-bold text-gray-900 outline-none disabled:opacity-50"
            aria-label={`Motoboy do pedido ${orderNumber(order)}`}
          >
            <option value="">{busy ? 'Aguarde…' : '— Sem motoboy / escolher —'}</option>
            {couriers.map(c => (
              <option key={c.id} value={c.id}>
                {c.name} ({COURIER_VEHICLE_LABEL[c.vehicleType]}{c.plate ? ` • ${c.plate}` : ''})
              </option>
            ))}
            {assigned && !couriers.some(c => c.id === assigned.id) && (
              <option value={assigned.id}>{assigned.name} (atual)</option>
            )}
          </select>
        )
      )}
      {available && couriers.length === 0 && order.status !== 'Cancelado' && order.status !== 'Entregue' && (
        <p className="text-gray-500">Nenhum motoboy ativo: cadastre na aba Motoboys.</p>
      )}
      {error && <p className="font-bold text-red-700" role="alert">{error}</p>}
    </div>
  );
}

const OrderCard: React.FC<{
  order: Order;
  open: boolean;
  onToggle: () => void;
  confirmPixPayment: (id: string) => Promise<void>;
  updateOrderStatus: (id: string, status: Order['status']) => Promise<void>;
  cancelOrder: (id: string, reason: string) => Promise<void>;
  staffRole: StaffRole;
  onPrintOrder: (order: Order) => void;
}> = ({ order, open, onToggle, confirmPixPayment, updateOrderStatus, cancelOrder, staffRole, onPrintOrder }) => {
  const next = NEXT_STATUS[order.status];
  const isPixPending = order.paymentMethod === 'PIX' && !order.pixConfirmed;
  const hasReceipt = Boolean(order.pixReceipt || order.hasPixReceipt);
  const { loadOrderDetail } = useApp();
  // Lista leve: ao abrir, busca comprovante/CPF no detalhe (uma vez).
  useEffect(() => {
    if (!open) return;
    const needsDetail =
      (hasReceipt && !order.pixReceipt) ||
      (order.address?.cpfOnInvoice && !order.address?.cpf);
    if (needsDetail) loadOrderDetail(order.id).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.id]);
  const itemsCount = (order.items || []).reduce((a, i) => a + i.quantity, 0);
  const statusBadge: Record<Order['status'], string> = {
    Pendente: 'bg-amber-100 text-amber-700',
    Preparando: 'bg-amber-100 text-amber-700',
    Enviado: 'bg-purple-100 text-purple-700',
    Entregue: 'bg-emerald-100 text-emerald-700',
    Cancelado: 'bg-red-100 text-red-700',
  };

  return (
    <div className={`bg-white rounded-2xl border shadow-xs p-4 space-y-2.5 ${isPixPending && hasReceipt ? 'border-amber-400 ring-2 ring-amber-400/20' : 'border-gray-200'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-black text-gray-900">{orderNumber(order)}</span>
            <OriginBadge order={order} />
            <DeliveryBadge order={order} />
            <MarketplaceHoldBadge order={order} />
            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${statusBadge[order.status]}`}>{STATUS_LABEL[order.status] === 'Pedido na Fila' ? 'Preparando' : STATUS_LABEL[order.status]}</span>
            {order.paymentMethod === 'PIX' && (
              <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${order.pixConfirmed ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                {order.pixConfirmed ? ' PIX' : ' PIX pendente'}
              </span>
            )}
          </div>
          {(customerName(order) || customerPhone(order)) && (
            <p className="text-xs font-bold text-gray-800 mt-1 flex items-center gap-1.5 flex-wrap">
              <User className="w-3.5 h-3.5 text-[#0B3D91] shrink-0" />
              {customerName(order)}
              {customerPhone(order) && (
                <span className="font-medium text-gray-500 flex items-center gap-1">
                  <Phone className="w-3 h-3" /> {customerPhone(order)}
                </span>
              )}
            </p>
          )}
          <p className="text-[11px] text-gray-500 mt-1">
            {order.date} • {itemsCount} ite{itemsCount !== 1 ? 'ns' : 'm'}
            {order.paymentMethod ? ` • ${order.paymentMethod}` : ''}
            {order.paymentStatus === 'paid' ? ' •  pago' : ''}
          </p>
          {orderAddress(order) && (
            <p className="text-[11px] text-gray-500 flex items-center gap-1 mt-0.5">
              <MapPin className="w-3 h-3 shrink-0" /> <span className="truncate">{orderAddress(order)}</span>
            </p>
          )}
          {order.address?.courier && (
            <p className="text-[11px] text-teal-700 font-bold flex items-center gap-1 mt-0.5">
              <Bike className="w-3 h-3 shrink-0" /> Motoboy: {order.address.courier.name}
              {order.address.courier.plate ? ` • ${order.address.courier.plate}` : ''}
            </p>
          )}
        </div>
        <p className="text-lg font-black text-[#0B3D91] shrink-0">{fmtBRL(order.total)}</p>
      </div>

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={onToggle}
          className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Eye className="w-4 h-4" /> {open ? 'Fechar' : 'Ver pedido'}
        </button>
        <button
          type="button"
          onClick={() => onPrintOrder(order)}
          className="bg-[#0B3D91] hover:bg-[#0B3D91]/90 text-white font-extrabold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
          aria-label={`Imprimir cupom do pedido ${orderNumber(order)}`}
        >
          <Printer className="w-4 h-4" /> Imprimir
        </button>
        {next && (
          <button
            type="button"
            onClick={() => { void updateOrderStatus(order.id, next.status).catch((err: any) => window.alert(err?.message || 'Status não atualizado no servidor. Tente de novo.')); }}
            className={`flex-1 font-extrabold py-2.5 rounded-xl text-xs cursor-pointer transition-all active:scale-[0.98] ${
              next.status === 'Entregue' ? 'bg-emerald-600 hover:bg-emerald-500 text-white' : 'bg-orange-500 hover:bg-orange-400 text-white'
            }`}
          >
            {next.label}
          </button>
        )}
        {!next && (
          <span className="flex-1 bg-emerald-50 text-emerald-700 font-extrabold py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" /> Concluído
          </span>
        )}
      </div>

      {open && (
        <div className="border-t border-gray-100 pt-3 space-y-3 text-xs">
          <div className="space-y-1">
            {(order.items || []).map((item, index) => (
              <div key={index} className="flex justify-between font-medium text-gray-700">
                <span>{item.quantity}x {item.product.name}</span>
                <span className="font-mono text-gray-400">{fmtBRL(itemPrice(item) * item.quantity)}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-gray-100 pt-1.5 font-bold text-gray-900">
              <span>Valor total:</span>
              <span className="text-[#0B3D91]">{fmtBRL(order.total)}</span>
            </div>
            <p className="text-gray-500">Origem: <strong>{originLabel(order)}</strong>{order.address?.createdByName ? <> • Cadastrado por <strong>{order.address.createdByName}</strong></> : null}</p>
            <p className={order.address?.cpfOnInvoice && order.address?.cpf ? 'text-gray-900 font-extrabold' : 'text-gray-500'}> {cpfLine(order)}</p>
            {order.address?.note && <p className="text-gray-500">Observação: <strong>{order.address.note}</strong></p>}
            {order.couponCode && <p className="text-gray-500">Cupom usado: <strong>{order.couponCode}</strong></p>}
            {order.trackingCode && <p className="text-gray-500">Rastreio: <span className="font-mono">{order.trackingCode}</span></p>}
          </div>

          {order.paymentMethod === 'PIX' && (
            isPixPending ? (
              <div className="bg-amber-500/5 border border-amber-300/40 rounded-2xl p-3 space-y-2">
                <p className="font-bold text-gray-800 flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-orange-500" />
                  {hasReceipt ? 'Comprovante anexado — confira e confirme' : 'Aguardando confirmação do PIX'}
                </p>
                {order.pixReceipt?.startsWith('data:image/') ? (
                  <img src={order.pixReceipt} alt="Comprovante enviado pelo cliente" className="w-full max-h-36 object-contain rounded-lg border border-gray-100" />
                ) : hasReceipt ? (
                  <p className="text-gray-500">Carregando o comprovante…</p>
                ) : null}
                <button
                  type="button"
                  onClick={() => { void confirmPixPayment(order.id).catch((err: any) => window.alert(err?.message || 'PIX não confirmado no servidor. Tente de novo.')); }}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold px-4 py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <CheckCircle2 className="w-4 h-4" /> Confirmar PIX manualmente
                </button>
              </div>
            ) : (
              <p className="text-emerald-600 font-extrabold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> Pagamento PIX confirmado
              </p>
            )
          )}

          <div>
            <p className="text-gray-400 font-medium mb-1.5">Alterar status:</p>
            <div className="flex flex-wrap gap-1.5">
              {STATUSES.filter(st => st !== 'Cancelado').map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => { void updateOrderStatus(order.id, st).catch((err: any) => window.alert(err?.message || 'Status não atualizado no servidor. Tente de novo.')); }}
                  className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${order.status === st ? 'bg-[#0B3D91] text-white' : 'bg-gray-100 hover:bg-gray-200 text-gray-600'}`}
                >
                  {STATUS_LABEL[st]}
                </button>
              ))}
            </div>
          </div>

          <CourierAssign order={order} />
          <CancelOrderBox order={order} staffRole={staffRole} cancelOrder={cancelOrder} />
        </div>
      )}
    </div>
  );
}

/* ---------------- Histórico de Pedidos (abas Pedidos | Faturamento) ---------------- */

function HistoryModule({ orders, period, setPeriod, stats, onPrintOrder, cancelOrder, staffRole }: {
  orders: Order[]; period: PeriodId; setPeriod: (p: PeriodId) => void;
  onPrintOrder: (order: Order) => void;
  cancelOrder: (id: string, reason: string) => Promise<void>;
  staffRole: StaffRole;
  stats: { revenue: number; orders: number; ticket: number; items: number };
}) {
  const [tab, setTab] = useState<'pedidos' | 'faturamento'>('pedidos');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'Todos' | Order['status']>('Todos');

  const visible = filterByPeriod(orders, period)
    .filter(o => statusFilter === 'Todos' || o.status === statusFilter)
    .filter(o => matchesSearch(o, search))
    .slice().reverse();

  return (
    <div className="space-y-4">
      <div className="flex border-b-2 border-gray-200" role="tablist" aria-label="Histórico">
        {([['pedidos', 'PEDIDOS'], ['faturamento', 'FATURAMENTO']] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex-1 sm:flex-none sm:px-10 py-3 text-sm font-black tracking-wider cursor-pointer border-b-4 -mb-0.5 transition-colors ${
              tab === id ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-400 hover:text-gray-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-52">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar por número do pedido"
            className={`${inputClass} pl-9`}
          />
        </div>
        <PeriodFilter period={period} setPeriod={setPeriod} />
      </div>

      {tab === 'pedidos' ? (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1" role="tablist" aria-label="Filtrar por status">
            {(['Todos', ...STATUSES] as const).map(s => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={`whitespace-nowrap px-3.5 py-2 rounded-full text-xs font-extrabold cursor-pointer ${
                  statusFilter === s ? 'bg-orange-500 text-white shadow-md' : 'bg-white text-gray-600 border border-gray-300 hover:border-orange-400'
                }`}
              >
                {s === 'Todos' ? 'Todos' : STATUS_LABEL[s]}
              </button>
            ))}
          </div>
          {visible.length === 0 ? (
            <div className={cardClass}>
              <EmptySales text={orders.length === 0 ? 'Nenhum pedido ainda.' : 'Nenhum pedido nesse filtro/período.'} />
            </div>
          ) : (
            <div className="space-y-2.5">
              {visible.map(o => (
                <div key={o.id} className="bg-white rounded-2xl border border-gray-200 shadow-xs p-4 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-gray-900">{orderNumber(o)}</span>
                      <OriginBadge order={o} />
                      <DeliveryBadge order={o} />
                      <MarketplaceHoldBadge order={o} />
                      <span className="bg-gray-100 text-gray-600 text-[9px] font-black px-1.5 py-0.5 rounded uppercase">{STATUS_LABEL[o.status]}</span>
                    </div>
                    {(customerName(o) || customerPhone(o)) && (
                      <p className="text-xs font-bold text-gray-800 mt-1 flex items-center gap-1.5 flex-wrap">
                        <User className="w-3.5 h-3.5 text-[#0B3D91] shrink-0" />
                        {customerName(o)}
                        {customerPhone(o) && (
                          <span className="font-medium text-gray-500 flex items-center gap-1">
                            <Phone className="w-3 h-3" /> {customerPhone(o)}
                          </span>
                        )}
                      </p>
                    )}
                    <p className="text-[11px] text-gray-500 mt-1">
                      {o.date}{o.paymentMethod ? ` • ${o.paymentMethod}` : ''}{o.paymentStatus === 'paid' ? ' •  pago' : ''} • {(o.items || []).reduce((a, i) => a + i.quantity, 0)} itens
                    </p>
                    {orderAddress(o) && (
                      <p className="text-[11px] text-gray-500 flex items-center gap-1 mt-0.5">
                        <MapPin className="w-3 h-3 shrink-0" /> <span className="truncate">{orderAddress(o)}</span>
                      </p>
                    )}
                    {o.status === 'Cancelado' && (
                      <p className="text-[11px] text-red-700 font-bold mt-1">
                         Cancelado{o.address?.cancelledByName ? ` por ${o.address.cancelledByName}` : ''}
                        {o.address?.cancelReason ? ` — ${o.address.cancelReason}` : ''} (não conta no faturamento)
                      </p>
                    )}
                    <div className="mt-2 max-w-md text-xs">
                      <CourierAssign order={o} />
                    </div>
                    {o.status !== 'Cancelado' && staffRole !== 'atendente' && (
                      <div className="mt-2 max-w-md text-xs">
                        <CancelOrderBox order={o} staffRole={staffRole} cancelOrder={cancelOrder} />
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 flex flex-col items-end gap-2">
                    <p className={`text-base font-black ${o.status === 'Cancelado' ? 'text-red-600 line-through' : 'text-[#0B3D91]'}`}>{fmtBRL(o.total)}</p>
                    <button
                      type="button"
                      onClick={() => onPrintOrder(o)}
                      className="bg-[#0B3D91] hover:bg-[#0B3D91]/90 text-white font-extrabold py-2 px-3 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
                      aria-label={`Imprimir cupom do pedido ${orderNumber(o)}`}
                    >
                      <Printer className="w-4 h-4" /> Imprimir
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <DashboardModule orders={filterByPeriod(orders, period).filter(isSale)} stats={stats} />
      )}
    </div>
  );
}

/* ---------------- Financeiro: pagamentos + cupons ---------------- */

function FinanceModule({ orders, coupons, addCoupon, toggleCouponStatus, deleteCoupon }: {
  orders: Order[];
  coupons: ReturnType<typeof useApp>['coupons'];
  addCoupon: ReturnType<typeof useApp>['addCoupon'];
  toggleCouponStatus: ReturnType<typeof useApp>['toggleCouponStatus'];
  deleteCoupon: ReturnType<typeof useApp>['deleteCoupon'];
}) {
  const byPayment = useMemo(() => {
    const map = new Map<string, { count: number; value: number }>();
    for (const o of orders) {
      const key = o.paymentMethod || 'Não informado';
      const row = map.get(key) || { count: 0, value: 0 };
      row.count += 1;
      row.value += o.total;
      map.set(key, row);
    }
    return [...map.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [orders]);
  const revenue = orders.reduce((s, o) => s + o.total, 0);
  const pixPending = orders.filter(o => o.paymentMethod === 'PIX' && !o.pixConfirmed);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Recebido no período</p>
          <p className="text-xl sm:text-2xl font-black text-emerald-600">{fmtBRL(revenue)}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Pedidos</p>
          <p className="text-xl sm:text-2xl font-black text-gray-900">{orders.length}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">PIX aguardando</p>
          <p className="text-xl sm:text-2xl font-black text-amber-500">{pixPending.length}</p>
          {pixPending.length > 0 && (
            <p className="text-[11px] text-gray-400">{fmtBRL(pixPending.reduce((s, o) => s + o.total, 0))} a confirmar</p>
          )}
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Cupons ativos</p>
          <p className="text-xl sm:text-2xl font-black text-gray-900">{coupons.filter(c => c.isActive).length}</p>
        </div>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 mb-3">Formas de pagamento no período</h3>
        {byPayment.length === 0 ? (
          <EmptySales />
        ) : (
          <div className="space-y-2">
            {byPayment.map(([method, row]) => (
              <div key={method} className="flex items-center justify-between gap-3 text-sm border-b border-gray-100 pb-2 last:border-0">
                <span className="font-bold text-gray-700">{method}</span>
                <span className="text-gray-500">{row.count} pedido{row.count !== 1 ? 's' : ''}</span>
                <span className="font-black text-gray-900">{fmtBRL(row.value)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <CouponsModule
        coupons={coupons} addCoupon={addCoupon}
        toggleCouponStatus={toggleCouponStatus} deleteCoupon={deleteCoupon}
      />
    </div>
  );
}

/* ---------------- Dashboard / Desempenho da loja ---------------- */

function DashboardModule({ orders, stats }: {
  orders: Order[];
  stats: { revenue: number; orders: number; ticket: number; items: number };
}) {
  const byDay = useMemo(() => {
    const days: { label: string; value: number; items: number }[] = [];
    const today = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      days.push({
        label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
        value: 0, items: 0,
      });
    }
    for (const o of orders) {
      const d = parseOrderDate(o.date);
      if (!d) continue;
      const idx = 13 - Math.floor(
        (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
         new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
      if (idx >= 0 && idx < 14) {
        days[idx].value += o.total;
        days[idx].items += (o.items || []).reduce((a, i) => a + i.quantity, 0);
      }
    }
    return days;
  }, [orders]);
  const maxDay = Math.max(...byDay.map(d => d.value), 0);

  const byPayment = useMemo(() => {
    const map = new Map<string, { count: number; value: number }>();
    for (const o of orders) {
      const key = o.paymentMethod || 'Não informado';
      const row = map.get(key) || { count: 0, value: 0 };
      row.count += 1;
      row.value += o.total;
      map.set(key, row);
    }
    return [...map.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [orders]);

  const byStatus = STATUSES.map(s => ({
    status: s,
    count: orders.filter(o => o.status === s).length,
  }));

  const cards = [
    { label: 'Faturamento', value: fmtBRL(stats.revenue), icon: <DollarSign className="w-5 h-5 text-emerald-600" />, bg: 'bg-emerald-50' },
    { label: 'Pedidos', value: String(stats.orders), icon: <ShoppingBag className="w-5 h-5 text-blue-600" />, bg: 'bg-blue-50' },
    { label: 'Ticket médio', value: fmtBRL(stats.ticket), icon: <Receipt className="w-5 h-5 text-violet-600" />, bg: 'bg-violet-50' },
    { label: 'Itens vendidos', value: String(stats.items), icon: <PackageCheck className="w-5 h-5 text-amber-600" />, bg: 'bg-amber-50' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        {cards.map(c => (
          <div key={c.label} className={cardClass}>
            <div className={`w-10 h-10 ${c.bg} rounded-xl flex items-center justify-center mb-2`}>{c.icon}</div>
            <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">{c.label}</p>
            <p className="text-xl sm:text-2xl font-black text-gray-900">{c.value}</p>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-gray-500">
        Números dos pedidos reais da loja no período selecionado, incluindo pedidos pendentes.
        Pedidos cancelados não contam como venda.
      </p>

      {orders.length === 0 ? (
        <div className={cardClass}><EmptySales /></div>
      ) : (
        <>
          <div className={cardClass}>
            <h3 className="text-sm font-extrabold text-gray-900 mb-1">Vendas por dia</h3>
            <p className="text-[11px] text-gray-400 mb-4">Últimos 14 dias, dentro do período selecionado.</p>
            <div className="flex items-end gap-1 sm:gap-2 h-40">
              {byDay.map((d, i) => (
                <div key={i} className="flex-1 flex flex-col items-center gap-1 min-w-0" title={`${d.label}: ${fmtBRL(d.value)} • ${d.items} itens`}>
                  <span className="text-[9px] font-bold text-gray-500 truncate w-full text-center">
                    {d.value > 0 ? fmtBRL(d.value).replace('R$', '').trim() : ''}
                  </span>
                  <div
                    className={`w-full rounded-t-md ${d.value > 0 ? 'bg-orange-500' : 'bg-gray-200'}`}
                    style={{ height: `${maxDay > 0 ? Math.max(4, (d.value / maxDay) * 110) : 4}px` }}
                  />
                  <span className="text-[9px] text-gray-400">{d.label}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className={cardClass}>
              <h3 className="text-sm font-extrabold text-gray-900 mb-3">Vendas por forma de pagamento</h3>
              <div className="space-y-2">
                {byPayment.map(([method, row]) => (
                  <div key={method} className="flex items-center justify-between text-sm border-b border-gray-100 pb-2 last:border-0">
                    <span className="font-bold text-gray-700">{method}</span>
                    <span className="text-gray-500">{row.count} pedido{row.count !== 1 ? 's' : ''}</span>
                    <span className="font-black text-gray-900">{fmtBRL(row.value)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className={cardClass}>
              <h3 className="text-sm font-extrabold text-gray-900 mb-3">Pedidos por status</h3>
              <div className="space-y-2">
                {byStatus.map(row => (
                  <div key={row.status} className="flex items-center justify-between text-sm border-b border-gray-100 pb-2 last:border-0">
                    <span className="font-bold text-gray-700">{row.status}</span>
                    <span className="font-black text-gray-900">{row.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- Produtos vendidos (ranking) ---------------- */

function SoldModule({ rows, hasOrders }: { rows: SoldRow[]; hasOrders: boolean }) {
  const [sortBy, setSortBy] = useState<'qty' | 'value'>('qty');
  const [search, setSearch] = useState('');
  const totalQty = rows.reduce((s, r) => s + r.qty, 0);
  const totalValue = rows.reduce((s, r) => s + r.value, 0);
  const visible = rows
    .filter(r => r.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (sortBy === 'qty' ? b.qty - a.qty : b.value - a.value));

  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-sm font-extrabold text-gray-900">Quantidade vendida por produto</h3>
          <p className="text-[11px] text-gray-400">
            Total no período: <strong>{totalQty} itens</strong> • {fmtBRL(totalValue)} em produtos
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="flex gap-1 p-1 bg-gray-200/70 rounded-xl text-xs font-bold">
            <button type="button" onClick={() => setSortBy('qty')} className={`px-3 py-1.5 rounded-lg cursor-pointer ${sortBy === 'qty' ? 'bg-gray-900 text-white' : 'text-gray-600'}`}>Por quantidade</button>
            <button type="button" onClick={() => setSortBy('value')} className={`px-3 py-1.5 rounded-lg cursor-pointer ${sortBy === 'value' ? 'bg-gray-900 text-white' : 'text-gray-600'}`}>Por valor</button>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar produto" className={`${inputClass} pl-9 sm:w-56`} />
          </div>
        </div>
      </div>

      {!hasOrders || rows.length === 0 ? (
        <EmptySales />
      ) : visible.length === 0 ? (
        <p className="text-sm text-gray-400 py-6 text-center">Nenhum produto encontrado na busca.</p>
      ) : (
        <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
          <table className="w-full text-sm min-w-[560px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b border-gray-200">
                <th className="py-2 pr-2">#</th>
                <th className="py-2 pr-2">Produto</th>
                <th className="py-2 pr-2 text-right">Qtd vendida</th>
                <th className="py-2 pr-2 text-right">Valor total</th>
                <th className="py-2 text-right">% do total</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r, i) => (
                <tr key={r.id} className="border-b border-gray-100 last:border-0">
                  <td className="py-2.5 pr-2 font-black text-orange-600">{i + 1}º</td>
                  <td className="py-2.5 pr-2">
                    <span className="font-bold text-gray-800 block">{r.name}</span>
                    {r.category && <span className="text-[11px] text-gray-400">{r.category}</span>}
                  </td>
                  <td className="py-2.5 pr-2 text-right font-black text-gray-900">{r.qty}</td>
                  <td className="py-2.5 pr-2 text-right font-bold text-gray-700">{fmtBRL(r.value)}</td>
                  <td className="py-2.5 text-right text-gray-500">
                    {totalValue > 0 ? `${((r.value / totalValue) * 100).toFixed(1).replace('.', ',')}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- Produtos (cadastro) ---------------- */

function ProductsModule({ products, addProduct, updateProduct, deleteProduct }: {
  products: Product[];
  addProduct: (data: any) => Promise<Product>;
  updateProduct: (p: Product) => Promise<Product>;
  deleteProduct: (id: string) => Promise<void>;
}) {
  const emptyForm = { name: '', description: '', brand: '', price: '', promoPrice: '', stock: '', category: CATEGORIES[0] || 'Outros', code: '', image: '' };
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<Product | null>(null);
  const [msg, setMsg] = useState('');
  const [search, setSearch] = useState('');

  const startEdit = (p: Product) => {
    setEditing(p);
    setForm({
      name: p.name, description: p.description, brand: p.brand,
      price: String(p.price), promoPrice: p.promoPrice ? String(p.promoPrice) : '',
      stock: String(p.stock), category: p.category, code: p.code, image: p.image,
    });
    setMsg('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cancelEdit = () => { setEditing(null); setForm(emptyForm); setMsg(''); };

  const [saving, setSaving] = useState(false);

  const focusForm = () => {
    document.getElementById('product-name-input')?.focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const data = {
      name: form.name.trim(),
      description: form.description.trim(),
      brand: form.brand.trim(),
      price: Number(form.price),
      promoPrice: form.promoPrice ? Number(form.promoPrice) : undefined,
      stock: Math.max(0, Math.floor(Number(form.stock || 0))),
      category: form.category,
      code: form.code.trim(),
      image: form.image.trim(),
    };
    if (!data.name || !(data.price > 0)) {
      setMsg('Informe nome e preço válido do produto.');
      return;
    }
    setSaving(true);
    setMsg('');
    try {
      if (editing) {
        await updateProduct({ ...editing, ...data });
        setMsg(`Produto "${data.name}" atualizado no banco.`);
      } else {
        await addProduct(data);
        setMsg(`Produto "${data.name}" cadastrado no banco e já pode ser vendido no PDV.`);
      }
      setEditing(null);
      setForm(emptyForm);
    } catch (err: any) {
      // Não finge cadastro: se não salvou no banco, o produto não existe.
      setMsg(err?.message || 'Não foi possível salvar o produto no banco. Confira e tente de novo.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p: Product) => {
    if (!window.confirm(`Excluir o produto "${p.name}" do catálogo?`)) return;
    try {
      await deleteProduct(p.id);
      if (editing?.id === p.id) cancelEdit();
      setMsg(`Produto "${p.name}" excluído do banco.`);
    } catch (err: any) {
      setMsg(err?.message || 'Não foi possível excluir o produto no banco.');
    }
  };

  const visible = products.filter(p =>
    p.name.toLowerCase().includes(search.toLowerCase()) ||
    p.category.toLowerCase().includes(search.toLowerCase()) ||
    p.code.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className={`${cardClass} space-y-3`}>
        <h3 className="text-sm font-extrabold text-gray-900 uppercase tracking-tight flex items-center gap-1.5">
          <Package className="w-4 h-4 text-orange-500" />
          {editing ? `Editar produto: ${editing.name}` : 'Cadastrar novo produto'}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input id="product-name-input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Nome do produto *" required className={inputClass} />
          <input value={form.brand} onChange={e => setForm(f => ({ ...f, brand: e.target.value }))} placeholder="Marca" className={inputClass} />
          <input value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} placeholder="Preço R$ *" type="number" min="0" step="0.01" required className={inputClass} />
          <input value={form.promoPrice} onChange={e => setForm(f => ({ ...f, promoPrice: e.target.value }))} placeholder="Preço promocional R$ (opcional)" type="number" min="0" step="0.01" className={inputClass} />
          <input value={form.stock} onChange={e => setForm(f => ({ ...f, stock: e.target.value }))} placeholder="Estoque (unidades)" type="number" min="0" step="1" className={inputClass} />
          <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} className={inputClass}>
            {CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
            {!CATEGORIES.includes(form.category) && <option value={form.category}>{form.category}</option>}
          </select>
          <input value={form.code} onChange={e => setForm(f => ({ ...f, code: e.target.value }))} placeholder="Código/SKU (opcional — geramos se ficar em branco)" className={inputClass} />
          <input value={form.image} onChange={e => setForm(f => ({ ...f, image: e.target.value }))} placeholder="URL da imagem (opcional)" type="url" className={inputClass} />
        </div>
        <textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="Descrição do produto" rows={3} className={inputClass} />
        {msg && <p className="text-[11px] font-bold text-gray-500">{msg}</p>}
        <div className="flex gap-2">
          <button type="submit" disabled={saving} className="bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer transition-all active:scale-95">
            {editing ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            {saving ? 'Salvando no banco...' : editing ? 'Salvar alterações' : 'Cadastrar produto'}
          </button>
          {editing && (
            <button type="button" onClick={cancelEdit} className="bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer">
              <X className="w-4 h-4" /> Cancelar edição
            </button>
          )}
        </div>
      </form>

      <div className={`${cardClass} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-extrabold text-gray-800 uppercase tracking-tight">Produtos cadastrados ({products.length})</h4>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar por nome, categoria ou código" className={`${inputClass} pl-9 sm:w-72`} />
          </div>
        </div>
        {visible.length === 0 ? (
          products.length === 0 ? (
            <div className="py-8 text-center space-y-3">
              <Package className="w-10 h-10 text-gray-300 mx-auto" />
              <p className="text-sm font-extrabold text-gray-800">Nenhum produto cadastrado ainda.</p>
              <p className="text-xs text-gray-500 max-w-sm mx-auto">Os produtos de exemplo foram apagados. Cadastre os produtos reais da loja aqui — eles salvam no banco e já aparecem na loja e no PDV.</p>
              <button
                type="button" onClick={focusForm}
                className="bg-orange-500 hover:bg-orange-400 text-white font-black px-4 py-2.5 rounded-xl text-sm inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
              >
                <Plus className="w-4 h-4" /> Cadastrar primeiro produto
              </button>
            </div>
          ) : (
            <p className="text-sm text-gray-400 py-4 text-center">Nenhum produto encontrado nessa busca.</p>
          )
        ) : (
          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full text-sm min-w-[620px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b border-gray-200">
                  <th className="py-2 pr-2">Produto</th>
                  <th className="py-2 pr-2">Categoria</th>
                  <th className="py-2 pr-2 text-right">Preço</th>
                  <th className="py-2 pr-2 text-right">Estoque</th>
                  <th className="py-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(p => (
                  <tr key={p.id} className="border-b border-gray-100 last:border-0">
                    <td className="py-2.5 pr-2">
                      <span className="flex items-center gap-2.5">
                        {p.image
                          ? <img src={p.image} alt={p.name} className="w-9 h-9 object-cover rounded-lg shrink-0" />
                           : <Package className="w-5 h-5 shrink-0 text-gray-400" aria-hidden="true" />}
                        <span>
                          <span className="font-bold text-gray-800 block">{p.name}</span>
                          <span className="text-[11px] text-gray-400">{p.code || 'sem código'}{p.brand ? ` • ${p.brand}` : ''}</span>
                        </span>
                      </span>
                    </td>
                    <td className="py-2.5 pr-2 text-gray-600">{p.category}</td>
                    <td className="py-2.5 pr-2 text-right font-bold text-[#1565C0]">{fmtBRL(p.promoPrice || p.price)}</td>
                    <td className={`py-2.5 pr-2 text-right font-bold ${p.stock === 0 ? 'text-red-600' : p.stock <= 5 ? 'text-amber-600' : 'text-gray-700'}`}>{p.stock}</td>
                    <td className="py-2.5 text-right">
                      <span className="flex gap-1.5 justify-end">
                        <button type="button" onClick={() => startEdit(p)} className="bg-gray-100 hover:bg-gray-200 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer flex items-center gap-1"><Pencil className="w-3 h-3" /> Editar</button>
                        <button type="button" onClick={() => handleDelete(p)} className="bg-red-50 hover:bg-red-100 text-red-600 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Excluir</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Estoque ---------------- */

function StockModule({ products, updateProduct, onGoCatalog }: {
  products: Product[];
  updateProduct: (p: Product) => Promise<Product>;
  onGoCatalog: () => void;
}) {
  const [search, setSearch] = useState('');
  const [sortAsc, setSortAsc] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  const out = products.filter(p => p.stock === 0);
  const low = products.filter(p => p.stock > 0 && p.stock <= 5);
  const totalUnits = products.reduce((s, p) => s + p.stock, 0);

  const visible = products
    .filter(p =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.category.toLowerCase().includes(search.toLowerCase()) ||
      p.code.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (sortAsc ? a.stock - b.stock : b.stock - a.stock));

  const saveStock = async (p: Product) => {
    const value = Math.max(0, Math.floor(Number(drafts[p.id])));
    if (Number.isNaN(value)) { setMsg('Informe uma quantidade válida.'); return; }
    try {
      await updateProduct({ ...p, stock: value });
      setDrafts(d => { const next = { ...d }; delete next[p.id]; return next; });
      setMsg(`Estoque de "${p.name}" atualizado para ${value} no banco.`);
    } catch (err: any) {
      setMsg(err?.message || 'Não foi possível salvar o estoque no banco.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Unidades em estoque</p>
          <p className="text-2xl font-black text-gray-900">{totalUnits}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Estoque baixo (≤5)</p>
          <p className="text-2xl font-black text-amber-500">{low.length}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Zerados</p>
          <p className="text-2xl font-black text-red-600">{out.length}</p>
        </div>
      </div>

      {(out.length > 0 || low.length > 0) && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex gap-2.5 text-sm text-amber-800">
          <AlertTriangle className="w-5 h-5 shrink-0 text-orange-500" />
          <p>
            {out.length > 0 && <><strong>{out.length} produto{out.length !== 1 ? 's' : ''} zerado{out.length !== 1 ? 's' : ''}</strong> ({out.map(p => p.name).join(', ')}). </>}
            {low.length > 0 && <><strong>{low.length} com estoque baixo</strong> ({low.map(p => `${p.name}: ${p.stock}`).join(', ')}).</>}
          </p>
        </div>
      )}

      <div className={`${cardClass} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-extrabold text-gray-800 uppercase tracking-tight">Estoque por produto ({products.length})</h4>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar produto" className={`${inputClass} pl-9 sm:w-64`} />
          </div>
        </div>
        {msg && <p className="text-[11px] font-bold text-gray-500">{msg}</p>}
        {visible.length === 0 ? (
          products.length === 0 ? (
            <div className="py-8 text-center space-y-3">
              <Boxes className="w-10 h-10 text-gray-300 mx-auto" />
              <p className="text-sm font-extrabold text-gray-800">Nenhum produto cadastrado ainda.</p>
              <p className="text-xs text-gray-500 max-w-sm mx-auto">O estoque aparece aqui depois que você cadastrar os produtos reais no Catálogo.</p>
              <button
                type="button" onClick={onGoCatalog}
                className="bg-orange-500 hover:bg-orange-400 text-white font-black px-4 py-2.5 rounded-xl text-sm inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
              >
                <Plus className="w-4 h-4" /> Cadastrar primeiro produto
              </button>
            </div>
          ) : (
            <p className="text-sm text-gray-400 py-4 text-center">Nenhum produto encontrado nessa busca.</p>
          )
        ) : (
          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full text-sm min-w-[620px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b border-gray-200">
                  <th className="py-2 pr-2">Produto</th>
                  <th className="py-2 pr-2">Categoria</th>
                  <th className="py-2 pr-2">
                    <button type="button" onClick={() => setSortAsc(v => !v)} className="flex items-center gap-1 uppercase tracking-wider font-extrabold cursor-pointer hover:text-gray-700">
                      Estoque <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2 pr-2">Situação</th>
                  <th className="py-2 text-right">Ajuste rápido</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(p => (
                  <tr key={p.id} className="border-b border-gray-100 last:border-0">
                    <td className="py-2.5 pr-2">
                      <span className="font-bold text-gray-800 block">{p.name}</span>
                      <span className="text-[11px] text-gray-400">{p.code || 'sem código'}</span>
                    </td>
                    <td className="py-2.5 pr-2 text-gray-600">{p.category}</td>
                    <td className={`py-2.5 pr-2 font-black ${p.stock === 0 ? 'text-red-600' : p.stock <= 5 ? 'text-amber-600' : 'text-gray-900'}`}>{p.stock}</td>
                    <td className="py-2.5 pr-2">
                      {p.stock === 0
                        ? <span className="bg-red-100 text-red-700 text-[10px] font-black px-2 py-0.5 rounded-full uppercase">Zerado</span>
                        : p.stock <= 5
                          ? <span className="bg-amber-100 text-amber-700 text-[10px] font-black px-2 py-0.5 rounded-full uppercase">Baixo</span>
                          : <span className="bg-emerald-100 text-emerald-700 text-[10px] font-black px-2 py-0.5 rounded-full uppercase">OK</span>}
                    </td>
                    <td className="py-2.5 text-right">
                      <span className="flex gap-1.5 justify-end items-center">
                        <input
                          type="number" min="0" step="1"
                          value={drafts[p.id] ?? String(p.stock)}
                          onChange={e => setDrafts(d => ({ ...d, [p.id]: e.target.value }))}
                          className="w-20 bg-white border border-gray-300 px-2 py-1.5 rounded-lg text-sm text-gray-900 text-right outline-none focus:ring-2 focus:ring-orange-400/40 focus:border-orange-400"
                          aria-label={`Novo estoque de ${p.name}`}
                        />
                        <button
                          type="button"
                          onClick={() => void saveStock(p)}
                          disabled={drafts[p.id] === undefined || drafts[p.id] === String(p.stock)}
                          className="bg-gray-900 hover:bg-gray-700 disabled:opacity-40 text-white px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer"
                        >
                          Salvar
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Cupons ---------------- */

function CouponsModule({ coupons, addCoupon, toggleCouponStatus, deleteCoupon }: {
  coupons: ReturnType<typeof useApp>['coupons'];
  addCoupon: ReturnType<typeof useApp>['addCoupon'];
  toggleCouponStatus: ReturnType<typeof useApp>['toggleCouponStatus'];
  deleteCoupon: ReturnType<typeof useApp>['deleteCoupon'];
}) {
  const [form, setForm] = useState({ code: '', discountType: 'percent' as 'percent' | 'fixed', value: '', minPurchase: '' });
  const [msg, setMsg] = useState('');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await addCoupon({
        code: form.code.trim().toUpperCase(),
        discountType: form.discountType,
        value: Number(form.value),
        minPurchase: Number(form.minPurchase || 0),
        isActive: true,
      });
      setForm({ code: '', discountType: 'percent', value: '', minPurchase: '' });
      setMsg('Cupom criado no servidor.');
    } catch (err: any) {
      setMsg(err?.message || 'Não foi possível criar o cupom.');
    }
  };

  return (
    <div className={`${cardClass} space-y-3`}>
      <h3 className="text-sm font-extrabold text-gray-900">Cupons de desconto</h3>
      <p className="text-[11px] text-gray-400">Gerenciados no servidor — valem na loja na hora.</p>
      <form onSubmit={handleCreate} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <input value={form.code} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} placeholder="CÓDIGO" required className={`${inputClass} uppercase`} />
        <select value={form.discountType} onChange={e => setForm(f => ({ ...f, discountType: e.target.value as 'percent' | 'fixed' }))} className={inputClass}>
          <option value="percent">% desconto</option>
          <option value="fixed">R$ desconto</option>
        </select>
        <input value={form.value} onChange={e => setForm(f => ({ ...f, value: e.target.value }))} placeholder="Valor" type="number" min="0" step="0.01" required className={inputClass} />
        <input value={form.minPurchase} onChange={e => setForm(f => ({ ...f, minPurchase: e.target.value }))} placeholder="Compra mínima R$" type="number" min="0" step="0.01" className={inputClass} />
        <button type="submit" className="bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-bold px-4 py-2 rounded-xl text-xs cursor-pointer">Criar cupom</button>
      </form>
      {msg && <p className="text-[11px] font-bold text-gray-500">{msg}</p>}
      {coupons.length === 0 ? (
        <p className="text-sm text-gray-400 py-4 text-center">Nenhum cupom carregado do servidor.</p>
      ) : (
        <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
          <table className="w-full text-sm min-w-[560px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b border-gray-200">
                <th className="py-2 pr-2">Código</th>
                <th className="py-2 pr-2">Desconto</th>
                <th className="py-2 pr-2">Usos</th>
                <th className="py-2 pr-2">Situação</th>
                <th className="py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              {coupons.map(coupon => (
                <tr key={coupon.code} className="border-b border-gray-100 last:border-0">
                  <td className="py-2.5 pr-2 font-bold text-gray-800">{coupon.code}</td>
                  <td className="py-2.5 pr-2 text-gray-600">
                    {coupon.discountType === 'percent' ? `${coupon.value}%` : fmtBRL(coupon.value)}
                    {coupon.minPurchase > 0 ? ` acima de ${fmtBRL(coupon.minPurchase)}` : ''}
                  </td>
                  <td className="py-2.5 pr-2 text-gray-600">
                    {coupon.redemptionCount ?? 0}{coupon.maxRedemptions ? `/${coupon.maxRedemptions}` : ''}
                  </td>
                  <td className={`py-2.5 pr-2 font-bold ${coupon.isActive ? 'text-emerald-600' : 'text-red-500'}`}>
                    {coupon.isActive ? 'Ativo' : 'Inativo'}
                  </td>
                  <td className="py-2.5 text-right">
                    <span className="flex gap-1.5 justify-end">
                      <button onClick={() => toggleCouponStatus(coupon.code).catch(err => setMsg(err?.message || 'Erro ao alterar cupom.'))} className="bg-gray-100 hover:bg-gray-200 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer">
                        {coupon.isActive ? 'Desativar' : 'Ativar'}
                      </button>
                      <button onClick={() => deleteCoupon(coupon.code).catch(err => setMsg(err?.message || 'Erro ao remover cupom.'))} className="bg-red-50 hover:bg-red-100 text-red-600 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer">
                        Excluir
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- Relatórios (CSV) ---------------- */

function ReportsModule({ orders, soldRows, period }: {
  orders: Order[];
  soldRows: SoldRow[];
  period: PeriodId;
}) {
  const periodLabel = PERIODS.find(p => p.id === period)?.label || period;
  const revenue = orders.reduce((s, o) => s + o.total, 0);
  const items = orders.reduce((s, o) => s + (o.items || []).reduce((a, i) => a + i.quantity, 0), 0);
  const stamp = new Date().toISOString().split('T')[0];

  const exportSold = () => {
    const totalValue = soldRows.reduce((s, r) => s + r.value, 0);
    downloadCsv(`vendas-por-produto-${stamp}.csv`, [
      ['Produto', 'Categoria', 'Quantidade vendida', 'Valor total (R$)', '% do total'],
      ...soldRows
        .slice()
        .sort((a, b) => b.qty - a.qty)
        .map(r => [
          r.name, r.category, r.qty,
          r.value.toFixed(2).replace('.', ','),
          totalValue > 0 ? ((r.value / totalValue) * 100).toFixed(1).replace('.', ',') : '0',
        ]),
    ]);
  };

  const exportOrders = () => {
    downloadCsv(`pedidos-${stamp}.csv`, [
      ['Pedido', 'Data', 'Status', 'Forma de pagamento', 'Itens', 'Quantidade de itens', 'Total (R$)'],
      ...orders.map(o => [
        o.id,
        o.date,
        o.status,
        o.paymentMethod || '',
        (o.items || []).map(i => `${i.quantity}x ${i.product.name}`).join(' | '),
        (o.items || []).reduce((a, i) => a + i.quantity, 0),
        o.total.toFixed(2).replace('.', ','),
      ]),
    ]);
  };

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 mb-1">Resumo do período: {periodLabel}</h3>
        {orders.length === 0 ? (
          <EmptySales />
        ) : (
          <div className="grid grid-cols-3 gap-3 mt-3">
            <div>
              <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Faturamento</p>
              <p className="text-xl font-black text-gray-900">{fmtBRL(revenue)}</p>
            </div>
            <div>
              <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Pedidos</p>
              <p className="text-xl font-black text-gray-900">{orders.length}</p>
            </div>
            <div>
              <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Itens vendidos</p>
              <p className="text-xl font-black text-gray-900">{items}</p>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className={cardClass}>
          <h4 className="text-sm font-extrabold text-gray-900">Vendas por produto</h4>
          <p className="text-[11px] text-gray-400 mt-1 mb-4">
            Planilha (CSV) com quantidade vendida e valor de cada produto no período. Abre no Excel/Google Planilhas.
          </p>
          <button
            type="button"
            onClick={exportSold}
            disabled={soldRows.length === 0}
            className="bg-orange-500 hover:bg-orange-400 disabled:opacity-40 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" /> Baixar CSV de produtos vendidos
          </button>
        </div>
        <div className={cardClass}>
          <h4 className="text-sm font-extrabold text-gray-900">Pedidos do período</h4>
          <p className="text-[11px] text-gray-400 mt-1 mb-4">
            Planilha (CSV) com cada pedido: data, status, pagamento, itens e total.
          </p>
          <button
            type="button"
            onClick={exportOrders}
            disabled={orders.length === 0}
            className="bg-gray-900 hover:bg-gray-700 disabled:opacity-40 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" /> Baixar CSV de pedidos
          </button>
        </div>
      </div>
    </div>
  );
}


/* ---------------- Configurações da loja: faixa de frete ---------------- */

function SettingsModule({ printerSettings, onPrinterSettingsChange, onPrintTest }: {
  printerSettings: PrinterSettings;
  onPrinterSettingsChange: (settings: PrinterSettings) => void;
  onPrintTest: (settings: PrinterSettings) => void;
}) {
  const { refreshStoreSettings } = useApp();
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [pickupText, setPickupText] = useState('Retirada sem custo de frete');
  const [localDeliveryText, setLocalDeliveryText] = useState('Entrega local');
  const [carrierText, setCarrierText] = useState('Transportadora');
  const [shipping, setShipping] = useState({ pickup: 0, localDelivery: 10, carrier: 19.9 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [whatsappInput, setWhatsappInput] = useState('');
  const [whatsappCurrent, setWhatsappCurrent] = useState<string | null>(null);
  const [whatsappDisplay, setWhatsappDisplay] = useState<string | null>(null);
  const [whatsappIsDefault, setWhatsappIsDefault] = useState(true);
  const [savingWhatsapp, setSavingWhatsapp] = useState(false);
  const [whatsappError, setWhatsappError] = useState('');
  const [whatsappSuccess, setWhatsappSuccess] = useState('');
  const [deliveryOpts, setDeliveryOpts] = useState<DeliveryOption[]>(DEFAULT_DELIVERY_OPTIONS);
  const [savingDelivery, setSavingDelivery] = useState(false);
  const [deliveryError, setDeliveryError] = useState('');
  const [deliverySuccess, setDeliverySuccess] = useState('');
  const [printer, setPrinter] = useState<PrinterSettings>(printerSettings);
  const [savingPrinter, setSavingPrinter] = useState(false);
  const [printerError, setPrinterError] = useState('');
  const [printerSuccess, setPrinterSuccess] = useState('');
  const [receiving, setReceiving] = useState<ReceivingAccount>(DEFAULT_RECEIVING_ACCOUNT);
  const [savingReceiving, setSavingReceiving] = useState(false);
  const [receivingError, setReceivingError] = useState('');
  const [receivingSuccess, setReceivingSuccess] = useState('');
  const [holiday, setHoliday] = useState<HolidayNotice>(DEFAULT_HOLIDAY_NOTICE);
  const [savingHoliday, setSavingHoliday] = useState(false);
  const [holidayError, setHolidayError] = useState('');
  const [holidaySuccess, setHolidaySuccess] = useState('');
  const [storeStatus, setStoreStatusState] = useState<StoreStatus>(DEFAULT_STORE_STATUS);
  const [savingStoreStatus, setSavingStoreStatus] = useState(false);
  const [storeStatusError, setStoreStatusError] = useState('');
  const [storeStatusSuccess, setStoreStatusSuccess] = useState('');

  useEffect(() => {
    let cancelled = false;
    clientAdminGetStoreSettings()
      .then(data => {
        if (cancelled) return;
        setAvailable(data.available);
        setEnabled(data.shippingBanner.enabled);
        setPickupText(data.shippingBanner.pickupText);
        setLocalDeliveryText(data.shippingBanner.localDeliveryText);
        setCarrierText(data.shippingBanner.carrierText);
        setShipping(data.shippingBanner.shipping);
        setWhatsappCurrent(data.whatsappNumber);
        setWhatsappDisplay(data.whatsappDisplay);
        setWhatsappIsDefault(data.whatsappIsDefault);
        setWhatsappInput(data.whatsappDisplay || '');
        setPrinter(data.printerSettings);
        onPrinterSettingsChange(data.printerSettings);
        if (data.deliveryOptions.length > 0) setDeliveryOpts(data.deliveryOptions);
        if (data.receivingAccount) setReceiving(data.receivingAccount);
        if (data.holidayNotice) setHoliday(data.holidayNotice);
        setStoreStatusState(data.storeStatus);
      })
      .catch(err => { if (!cancelled) setError(err?.message || 'Não foi possível carregar as configurações.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const preview = `${pickupText.trim() || 'Retirada sem custo de frete'} • ${localDeliveryText.trim() || 'Entrega local'} ${fmtBRL(shipping.localDelivery)} • ${carrierText.trim() || 'Transportadora'} ${fmtBRL(shipping.carrier)}`;

  const save = async () => {
    setError(''); setSuccess('');
    if (!pickupText.trim() || !localDeliveryText.trim() || !carrierText.trim()) {
      setError('Preencha os três textos da faixa (retirada, entrega local e transportadora).');
      return;
    }
    setSaving(true);
    try {
      const data = await clientAdminUpdateStoreSettings({
        shippingBanner: {
          enabled,
          pickupText: pickupText.trim(),
          localDeliveryText: localDeliveryText.trim(),
          carrierText: carrierText.trim(),
        },
      });
      setAvailable(data.available);
      setEnabled(data.shippingBanner.enabled);
      setShipping(data.shippingBanner.shipping);
      await refreshStoreSettings();
      setSuccess(enabled
        ? 'Faixa de frete ligada: ela já aparece no cabeçalho da loja.'
        : 'Faixa de frete desligada: ela não aparece para o cliente.');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  const saveWhatsapp = async (value: string | null) => {
    setWhatsappError(''); setWhatsappSuccess('');
    setSavingWhatsapp(true);
    try {
      const data = await clientAdminUpdateStoreSettings({ whatsappNumber: value });
      setAvailable(data.available);
      setWhatsappCurrent(data.whatsappNumber);
      setWhatsappDisplay(data.whatsappDisplay);
      setWhatsappIsDefault(data.whatsappIsDefault);
      setWhatsappInput(data.whatsappDisplay || '');
      await refreshStoreSettings();
      setWhatsappSuccess(data.whatsappNumber
        ? `WhatsApp da loja atualizado para ${data.whatsappDisplay}.`
        : 'WhatsApp removido: o botão e o link sumiram da loja.');
    } catch (err: any) {
      setWhatsappError(err?.message || 'Não foi possível salvar o WhatsApp. Tente novamente.');
    } finally {
      setSavingWhatsapp(false);
    }
  };

  const saveDelivery = async () => {
    setDeliveryError(''); setDeliverySuccess('');
    if (!deliveryOpts.some(o => o.enabled)) {
      setDeliveryError('Deixe pelo menos uma opção de entrega ligada.');
      return;
    }
    if (deliveryOpts.some(o => !Number.isFinite(o.fee) || o.fee < 0 || o.fee > 1000)) {
      setDeliveryError('Taxa inválida: informe de R$ 0,00 a R$ 1.000,00 em cada opção.');
      return;
    }
    setSavingDelivery(true);
    try {
      const data = await clientAdminUpdateStoreSettings({
        deliveryOptions: deliveryOpts.map(o => ({ id: o.id, fee: o.fee, enabled: o.enabled })),
      });
      setAvailable(data.available);
      if (data.deliveryOptions.length > 0) setDeliveryOpts(data.deliveryOptions);
      setShipping(data.shippingBanner.shipping);
      await refreshStoreSettings();
      setDeliverySuccess('Entrega configurada: as taxas e opções ligadas já valem no checkout e no PDV.');
    } catch (err: any) {
      setDeliveryError(err?.message || 'Não foi possível salvar a entrega. Tente novamente.');
    } finally {
      setSavingDelivery(false);
    }
  };

  const savePrinter = async () => {
    setPrinterError(''); setPrinterSuccess('');
    setSavingPrinter(true);
    try {
      const data = await clientAdminUpdateStoreSettings({
        printerSettings: { ...printer, footerText: printer.footerText.trim() },
      });
      setAvailable(data.available);
      setPrinter(data.printerSettings);
      onPrinterSettingsChange(data.printerSettings);
      setPrinterSuccess('Impressora configurada: papel, cópias e automático já valem para os próximos cupons.');
    } catch (err: any) {
      setPrinterError(err?.message || 'Não foi possível salvar a impressora. Tente novamente.');
    } finally {
      setSavingPrinter(false);
    }
  };

  const saveReceiving = async () => {
    setReceivingError(''); setReceivingSuccess('');
    setSavingReceiving(true);
    try {
      const data = await clientAdminUpdateStoreSettings({ receivingAccount: receiving });
      setAvailable(data.available);
      if (data.receivingAccount) setReceiving(data.receivingAccount);
      await refreshStoreSettings();
      setReceivingSuccess(receiving.enabled
        ? 'Conta de recebimento salva: o cliente já vê a chave PIX no checkout e paga direto na sua conta.'
        : 'Conta de recebimento salva e desligada: a chave PIX manual não aparece no checkout.');
    } catch (err: any) {
      setReceivingError(err?.message || 'Não foi possível salvar a conta de recebimento. Tente novamente.');
    } finally {
      setSavingReceiving(false);
    }
  };

  const saveStoreStatus = async (next: StoreStatus) => {
    setStoreStatusError(''); setStoreStatusSuccess('');
    setSavingStoreStatus(true);
    try {
      const data = await clientAdminUpdateStoreSettings({
        storeStatus: { open: next.open, closedMessage: next.closedMessage.trim() },
      });
      setAvailable(data.available);
      setStoreStatusState(data.storeStatus);
      await refreshStoreSettings();
      setStoreStatusSuccess(data.storeStatus.open
        ? 'Loja aberta: o cliente já consegue finalizar pedidos pelo site.'
        : 'Loja fechada: pedido direto pelo site bloqueado; Mercado Livre e iFood continuam aceitos para entregar na reabertura.');
    } catch (err: any) {
      setStoreStatusError(err?.message || 'Não foi possível salvar o status da loja.');
    } finally {
      setSavingStoreStatus(false);
    }
  };

  const saveHoliday = async () => {
    setHolidayError(''); setHolidaySuccess('');
    if (holiday.enabled && !holiday.text.trim()) {
      setHolidayError('Escreva o texto do aviso ou desligue o aviso.');
      return;
    }
    setSavingHoliday(true);
    try {
      const data = await clientAdminUpdateStoreSettings({
        holidayNotice: { ...holiday, text: holiday.text.trim() },
      });
      setAvailable(data.available);
      if (data.holidayNotice) setHoliday(data.holidayNotice);
      await refreshStoreSettings();
      setHolidaySuccess(holiday.enabled
        ? 'Aviso salvo: ele já aparece no topo da loja e some sozinho após a validade.'
        : 'Aviso desligado: nada aparece para o cliente.');
    } catch (err: any) {
      setHolidayError(err?.message || 'Não foi possível salvar o aviso. Tente novamente.');
    } finally {
      setSavingHoliday(false);
    }
  };

  if (loading) {
    return <div className={cardClass}><p className="text-sm text-gray-500">Carregando configurações…</p></div>;
  }

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <Store className={`w-4 h-4 ${storeStatus.open ? 'text-emerald-600' : 'text-red-600'}`} /> Loja aberta / fechada
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Interruptor geral da loja. <strong>Fechada</strong>: o cliente vê o aviso,
          monta o carrinho, mas <strong>não finaliza pedido direto pelo site</strong>
          (retirada, balcão, entrega local, Shopee, expresso e transportadora).
          <strong> Mercado Livre e iFood continuam aceitos</strong> e a separação/entrega
          acontece quando a loja reabrir. Pedido manual da equipe no PDV continua funcionando.
        </p>
        <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
          <span>
            <span className="block text-sm font-extrabold text-gray-900">
              {storeStatus.open ? 'Loja aberta' : 'Loja fechada'}
            </span>
            <span className="block text-xs text-gray-500 mt-0.5">
              {storeStatus.open
                ? 'Ligada: pedidos pelo site funcionando normalmente.'
                : 'Desligada: só Mercado Livre e iFood entram, para entregar na reabertura.'}
            </span>
          </span>
          <input type="checkbox" checked={storeStatus.open} disabled={savingStoreStatus || !available}
            onChange={e => {
              const next = { ...storeStatus, open: e.target.checked };
              setStoreStatusState(next);
              void saveStoreStatus(next);
            }}
            className="h-6 w-6 shrink-0 accent-emerald-600 cursor-pointer"
            aria-label="Loja aberta" />
        </label>
        <label className="block mt-4">
          <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Mensagem quando fechada</span>
          <input value={storeStatus.closedMessage} maxLength={220}
            onChange={e => setStoreStatusState(prev => ({ ...prev, closedMessage: e.target.value }))}
            className={`${inputClass} mt-1`} aria-label="Mensagem de loja fechada" />
        </label>
        {!storeStatus.open && (
          <div className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-red-600 px-3 py-2 text-center text-[11px] sm:text-xs font-extrabold text-white">
            <Store className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Loja fechada no momento. {storeStatus.closedMessage.trim()}</span>
          </div>
        )}
        {storeStatusError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{storeStatusError}</p>}
        {storeStatusSuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{storeStatusSuccess}</p>}
        <button type="button" onClick={() => void saveStoreStatus(storeStatus)} disabled={savingStoreStatus || !available}
          className="mt-5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors">
          {savingStoreStatus ? 'Salvando…' : 'Salvar status da loja'}
        </button>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-amber-500" /> Aviso de funcionamento (feriado)
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Faixa amarela no topo da loja avisando o cliente. É <strong>só aviso</strong>:
          não bloqueia pedidos. Some sozinho depois da validade; edite o texto,
          mude a data ou desligue quando quiser.
        </p>

        <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
          <span>
            <span className="block text-sm font-extrabold text-gray-900">Mostrar o aviso na loja</span>
            <span className="block text-xs text-gray-500 mt-0.5">
              {holiday.enabled ? 'Ligado: o cliente vê o aviso no topo da loja.' : 'Desligado: nada aparece para o cliente.'}
            </span>
          </span>
          <input type="checkbox" checked={holiday.enabled}
            onChange={e => setHoliday(prev => ({ ...prev, enabled: e.target.checked }))}
            className="h-6 w-6 shrink-0 accent-amber-500 cursor-pointer"
            aria-label="Mostrar o aviso de funcionamento na loja" />
        </label>

        <div className="grid gap-3 sm:grid-cols-[1fr_220px] mt-4">
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Texto do aviso</span>
            <input value={holiday.text} maxLength={220}
              onChange={e => setHoliday(prev => ({ ...prev, text: e.target.value }))}
              className={`${inputClass} mt-1`} aria-label="Texto do aviso de funcionamento" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Some depois de</span>
            <input type="date"
              value={holiday.expiresAt ? holiday.expiresAt.slice(0, 10) : ''}
              onChange={e => setHoliday(prev => ({
                ...prev,
                expiresAt: e.target.value ? `${e.target.value}T03:00:00.000Z` : null,
              }))}
              className={`${inputClass} mt-1`} aria-label="Data em que o aviso some" />
            <span className="text-[11px] text-gray-400">Vazio = não some sozinho. A data escolhida é o primeiro dia sem aviso.</span>
          </label>
        </div>

        {holiday.enabled && holiday.text.trim() && (
          <div className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-amber-400 px-3 py-2 text-center text-[11px] sm:text-xs font-extrabold text-slate-900">
            <CalendarClock className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{holiday.text.trim()}</span>
          </div>
        )}

        {holidayError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{holidayError}</p>}
        {holidaySuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{holidaySuccess}</p>}

        <button type="button" onClick={saveHoliday} disabled={savingHoliday || !available}
          className="mt-5 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-900 font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors">
          {savingHoliday ? 'Salvando…' : 'Salvar aviso'}
        </button>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <Truck className="w-4 h-4 text-orange-500" /> Faixa de frete no cabeçalho da loja
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Aquela linha no topo da loja com retirada, entrega local e transportadora.
          Ela fica <strong>escondida</strong> até você ligar aqui. Os valores exibidos são
          sempre os configurados em Entrega e transportadoras abaixo ({fmtBRL(shipping.localDelivery)} e {fmtBRL(shipping.carrier)}) —
          aqui você edita só os textos, para a faixa nunca anunciar valor diferente do cobrado.
        </p>

        {!available && (
          <div className="mt-4 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <p>
              Configurações ainda não ativadas no banco. Execute o arquivo
              <strong> STORE_SETTINGS.sql</strong> no SQL Editor do Supabase e volte aqui —
              até lá, a faixa continua escondida para o cliente.
            </p>
          </div>
        )}

        <label className="mt-5 flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
          <span>
            <span className="block text-sm font-extrabold text-gray-900">Mostrar a faixa de frete na loja</span>
            <span className="block text-xs text-gray-500 mt-0.5">
              {enabled ? 'Ligada: o cliente vê a faixa no cabeçalho.' : 'Desligada: o cliente não vê a faixa.'}
            </span>
          </span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={e => setEnabled(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-orange-500 cursor-pointer"
            aria-label="Mostrar a faixa de frete na loja"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-3 mt-4">
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Texto da retirada</span>
            <input value={pickupText} onChange={e => setPickupText(e.target.value)} maxLength={80} className={`${inputClass} mt-1`} />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Texto da entrega local</span>
            <input value={localDeliveryText} onChange={e => setLocalDeliveryText(e.target.value)} maxLength={80} className={`${inputClass} mt-1`} />
            <span className="text-[11px] text-gray-400">Valor do checkout: {fmtBRL(shipping.localDelivery)}</span>
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Texto da transportadora</span>
            <input value={carrierText} onChange={e => setCarrierText(e.target.value)} maxLength={80} className={`${inputClass} mt-1`} />
            <span className="text-[11px] text-gray-400">Valor do checkout: {fmtBRL(shipping.carrier)}</span>
          </label>
        </div>

        <div className="mt-4">
          <p className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider mb-1.5">Prévia no cabeçalho</p>
          {enabled ? (
            <div className="rounded-xl bg-[#1565C0] px-4 py-2.5 text-right text-[11px] font-medium text-blue-200">{preview}</div>
          ) : (
            <div className="rounded-xl border border-dashed border-gray-300 px-4 py-2.5 text-xs text-gray-400">
              Faixa escondida — nada aparece no cabeçalho da loja.
            </div>
          )}
        </div>

        {error && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{error}</p>}
        {success && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{success}</p>}

        <button
          type="button"
          onClick={save}
          disabled={saving || !available}
          className="mt-5 bg-orange-500 hover:bg-orange-400 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors"
        >
          {saving ? 'Salvando…' : 'Salvar configurações'}
        </button>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <Truck className="w-4 h-4 text-[#0B3D91]" /> Entrega e transportadoras
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Opções que o cliente escolhe no checkout e a equipe escolhe no PDV:
          <strong> Retirada na Loja, Balcão, Entrega Local, Mercado Livre, Shopee,
          iFood, Expresso e Transportadora</strong>. Ajuste a <strong>taxa</strong> de cada uma
          e <strong>ligue/desligue</strong> as que não usa. O servidor cobra exatamente
          a taxa daqui — o cliente não consegue alterar o valor. Retirada e Balcão
          não pedem endereço; as demais pedem endereço completo.
        </p>

        {!available && (
          <div className="mt-4 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <p>
              Configurações ainda não ativadas no banco. Execute o arquivo
              <strong> STORE_SETTINGS.sql</strong> no SQL Editor do Supabase para salvar —
              até lá, valem as taxas padrão mostradas abaixo.
            </p>
          </div>
        )}

        <div className="mt-4 space-y-2">
          {deliveryOpts.map(opt => (
            <div key={opt.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 p-3">
              <div className="flex-1 min-w-[180px]">
                <p className="text-sm font-extrabold text-gray-900">{opt.label}</p>
                <p className="text-[11px] text-gray-500">
                  {opt.desc}{opt.requiresAddress ? ' • pede endereço' : ' • sem endereço'}
                </p>
              </div>
              <label className="block w-32">
                <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Taxa (R$)</span>
                <input
                  type="number" min={0} max={1000} step="0.01" inputMode="decimal"
                  value={opt.fee}
                  onChange={e => setDeliveryOpts(prev => prev.map(o =>
                    o.id === opt.id ? { ...o, fee: Number(e.target.value) } : o))}
                  className={`${inputClass} mt-1`}
                  aria-label={`Taxa de ${opt.label}`}
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={opt.enabled}
                  onChange={e => setDeliveryOpts(prev => prev.map(o =>
                    o.id === opt.id ? { ...o, enabled: e.target.checked } : o))}
                  className="h-6 w-6 accent-orange-500 cursor-pointer"
                  aria-label={`Ligar ${opt.label}`}
                />
                <span className="text-xs font-extrabold text-gray-700">{opt.enabled ? 'Ligada' : 'Desligada'}</span>
              </label>
            </div>
          ))}
        </div>

        {deliveryError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{deliveryError}</p>}
        {deliverySuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{deliverySuccess}</p>}

        <button
          type="button"
          onClick={saveDelivery}
          disabled={savingDelivery || !available}
          className="mt-5 bg-[#0B3D91] hover:bg-[#0B3D91]/90 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors"
        >
          {savingDelivery ? 'Salvando…' : 'Salvar entrega e transportadoras'}
        </button>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <Wallet className="w-4 h-4 text-emerald-600" /> Conta de recebimento (PIX direto na sua conta)
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Cadastre sua <strong>chave PIX</strong>: no checkout o cliente copia a chave, paga
          direto na sua conta e envia o comprovante; a equipe confere e confirma no PDV.
          Isso é o <strong>PIX manual</strong> — diferente do <strong>PIX automático do Mercado Pago</strong>
          (QR Code com confirmação automática), que continua dependendo das chaves do Mercado Pago
          nas variáveis do servidor. Agência e conta ficam só aqui, para sua conferência:
          nunca aparecem para o cliente. Nunca cadastre senha de banco.
        </p>

        <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
          <span>
            <span className="block text-sm font-extrabold text-gray-900">Mostrar a chave PIX no checkout</span>
            <span className="block text-xs text-gray-500 mt-0.5">
              {receiving.enabled ? 'Ligado: o cliente pode pagar via PIX manual.' : 'Desligado: a chave não aparece para o cliente.'}
            </span>
          </span>
          <input type="checkbox" checked={receiving.enabled}
            onChange={e => setReceiving(prev => ({ ...prev, enabled: e.target.checked }))}
            className="h-6 w-6 shrink-0 accent-emerald-600 cursor-pointer"
            aria-label="Mostrar a chave PIX no checkout" />
        </label>

        <div className="grid gap-3 sm:grid-cols-2 mt-4">
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Tipo da chave PIX</span>
            <select value={receiving.pixKeyType}
              onChange={e => setReceiving(prev => ({ ...prev, pixKeyType: e.target.value as ReceivingAccount['pixKeyType'] }))}
              className={`${inputClass} mt-1`} aria-label="Tipo da chave PIX">
              <option value="cpf">CPF</option>
              <option value="cnpj">CNPJ</option>
              <option value="email">E-mail</option>
              <option value="telefone">Telefone</option>
              <option value="aleatoria">Aleatória</option>
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Chave PIX</span>
            <input value={receiving.pixKey} maxLength={140}
              onChange={e => setReceiving(prev => ({ ...prev, pixKey: e.target.value }))}
              placeholder="Cole a chave exatamente como está no banco"
              className={`${inputClass} mt-1`} aria-label="Chave PIX de recebimento" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Nome do recebedor</span>
            <input value={receiving.receiverName} maxLength={120}
              onChange={e => setReceiving(prev => ({ ...prev, receiverName: e.target.value }))}
              placeholder="Nome que aparece ao pagar"
              className={`${inputClass} mt-1`} aria-label="Nome do recebedor" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Banco / instituição</span>
            <input value={receiving.bankName} maxLength={80}
              onChange={e => setReceiving(prev => ({ ...prev, bankName: e.target.value }))}
              placeholder="Ex.: Nubank, Itaú, Caixa"
              className={`${inputClass} mt-1`} aria-label="Banco ou instituição" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Agência (só conferência interna)</span>
            <input value={receiving.agency} maxLength={12}
              onChange={e => setReceiving(prev => ({ ...prev, agency: e.target.value }))}
              className={`${inputClass} mt-1`} aria-label="Agência" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Conta (só conferência interna)</span>
            <input value={receiving.account} maxLength={20}
              onChange={e => setReceiving(prev => ({ ...prev, account: e.target.value }))}
              className={`${inputClass} mt-1`} aria-label="Conta" />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Tipo de conta</span>
            <select value={receiving.accountType}
              onChange={e => setReceiving(prev => ({ ...prev, accountType: e.target.value as ReceivingAccount['accountType'] }))}
              className={`${inputClass} mt-1`} aria-label="Tipo de conta">
              <option value="">Não informar</option>
              <option value="corrente">Corrente</option>
              <option value="poupanca">Poupança</option>
            </select>
          </label>
        </div>

        {receivingError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{receivingError}</p>}
        {receivingSuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{receivingSuccess}</p>}

        <button type="button" onClick={saveReceiving} disabled={savingReceiving || !available}
          className="mt-5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors">
          {savingReceiving ? 'Salvando…' : 'Salvar conta de recebimento'}
        </button>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <MonitorSmartphone className="w-4 h-4 text-[#0B3D91]" /> Aplicativos instaláveis (loja e admin separados)
        </h3>
        <div className="text-xs text-gray-500 mt-1 leading-relaxed space-y-2">
          <p>São <strong>dois aplicativos separados</strong>: um não substitui o outro.</p>
          <p><strong>Capitão Embalagens (loja do cliente):</strong> abra a página inicial da loja no Chrome, toque nos três pontinhos e escolha <strong>Instalar aplicativo</strong> (no computador: ícone de instalar na barra de endereço). Abre direto na loja.</p>
          <p><strong>Capitão Admin (administração):</strong> abra esta página <strong>/admin</strong> no Chrome, toque nos três pontinhos e escolha <strong>Instalar aplicativo</strong>. O ícone tem faixa âmbar escrita ADM e abre direto na administração.</p>
          <p>Instale os dois no mesmo aparelho sem problema: cada um fica com seu ícone, nome e tela próprios.</p>
        </div>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <MessageCircle className="w-4 h-4 text-emerald-500" /> WhatsApp da loja
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Número que o cliente vê no botão flutuante, no atendimento, no perfil e no rodapé da loja.
          {whatsappCurrent
            ? <> Hoje está <strong>{whatsappDisplay}</strong>{whatsappIsDefault ? ' (número padrão; ainda não foi salvo aqui)' : ''}.</>
            : <> Hoje está <strong>removido</strong>: nenhum botão ou link de WhatsApp aparece na loja.</>}
          {' '}Troque o número e salve, ou remova para esconder. Enquanto nada for salvo aqui,
          a loja usa o número padrão (11) 96379-3101.
        </p>

        {!available && (
          <div className="mt-4 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <p>
              Configurações ainda não ativadas no banco. Execute o arquivo
              <strong> STORE_SETTINGS.sql</strong> no SQL Editor do Supabase para poder
              trocar ou remover — até lá, vale o número padrão.
            </p>
          </div>
        )}

        <label className="block mt-4 max-w-sm">
          <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Número com DDD</span>
          <input
            value={whatsappInput}
            onChange={e => setWhatsappInput(e.target.value)}
            inputMode="tel"
            placeholder="(11) 96379-3101"
            maxLength={20}
            className={`${inputClass} mt-1`}
          />
          <span className="text-[11px] text-gray-400">DDD + 8 ou 9 dígitos. Deixar vazio e salvar também remove.</span>
        </label>

        {whatsappError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{whatsappError}</p>}
        {whatsappSuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{whatsappSuccess}</p>}

        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => saveWhatsapp(whatsappInput.trim() ? whatsappInput : null)}
            disabled={savingWhatsapp || !available}
            className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors"
          >
            {savingWhatsapp ? 'Salvando…' : 'Salvar WhatsApp'}
          </button>
          {whatsappCurrent && (
            <button
              type="button"
              onClick={() => saveWhatsapp(null)}
              disabled={savingWhatsapp || !available}
              className="bg-white hover:bg-red-50 disabled:opacity-40 text-red-700 border border-red-300 font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors"
            >
              Remover WhatsApp da loja
            </button>
          )}
        </div>
      </div>

      <div className={cardClass}>
        <h3 className="text-sm font-extrabold text-gray-900 flex items-center gap-2">
          <Printer className="w-4 h-4 text-[#0B3D91]" /> Impressora
        </h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          Aqui você configura o <strong>papel, as cópias e a impressão automática</strong> dos cupons.
          A impressora em si é escolhida na <strong>janela de impressão do navegador/computador</strong>,
          quando você clica em Imprimir — o navegador não deixa imprimir direto sem abrir essa janela.
          Dica: deixe sua impressora de cupom como <strong>padrão no computador</strong> para ela já vir selecionada.
        </p>
        <p className="text-xs text-gray-500 mt-2 leading-relaxed">
          A <strong>automação funciona com este admin aberto</strong> no computador da impressora:
          pedido novo da loja ou cadastrado no PDV entra na fila e abre a impressão, com som de aviso.
          O navegador pode pedir confirmação na janela de impressão. Para imprimir <strong>100% sozinho,
          sem janela</strong>, abra o Chrome com <strong>--kiosk-printing</strong> (modo quiosque) nesse computador.
        </p>

        {!available && (
          <div className="mt-4 flex gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <p>
              Configurações ainda não ativadas no banco. Execute o arquivo
              <strong> STORE_SETTINGS.sql</strong> no SQL Editor do Supabase para salvar —
              até lá, vale o padrão (80mm, 1 cópia, automático desligado) e o Imprimir teste funciona.
            </p>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 mt-4">
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Tamanho do papel</span>
            <select
              value={printer.paperSize}
              onChange={e => setPrinter({ ...printer, paperSize: e.target.value as PrinterSettings['paperSize'] })}
              className={`${inputClass} mt-1`}
            >
              <option value="58mm">Bobina 58mm (estreita)</option>
              <option value="80mm">Bobina 80mm (padrão)</option>
              <option value="A4">Folha A4</option>
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Número de cópias</span>
            <select
              value={printer.copies}
              onChange={e => setPrinter({ ...printer, copies: Number(e.target.value) })}
              className={`${inputClass} mt-1`}
            >
              <option value={1}>1 cópia</option>
              <option value={2}>2 cópias</option>
              <option value={3}>3 cópias</option>
            </select>
            <span className="text-[11px] text-gray-400">As cópias saem juntas, na mesma janela de impressão.</span>
          </label>
        </div>

        <label className="block mt-3 max-w-sm">
          <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">O que imprimir</span>
          <select
            value={printer.printMode}
            onChange={e => setPrinter({ ...printer, printMode: e.target.value as PrinterSettings['printMode'] })}
            className={`${inputClass} mt-1`}
          >
            <option value="ambos">Comanda + cupom do cliente</option>
            <option value="comanda">Só a comanda (cozinha/preparo)</option>
            <option value="cupom">Só o cupom do cliente</option>
          </select>
          <span className="text-[11px] text-gray-400">Comanda: número grande e itens em destaque. Cupom: valores e total.</span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2 mt-3">
          <label className="flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
            <span>
              <span className="block text-sm font-extrabold text-gray-900">Imprimir comandas automaticamente</span>
              <span className="block text-xs text-gray-500 mt-0.5">
                {printer.autoPrintComandas
                  ? 'Ligado: pedido manual e pedido novo da loja saem sozinhos, com som de aviso.'
                  : 'Desligado: imprime só pelo botão Imprimir.'}
              </span>
            </span>
            <input
              type="checkbox"
              checked={printer.autoPrintComandas}
              onChange={e => setPrinter({ ...printer, autoPrintComandas: e.target.checked, autoPrintManualOrder: e.target.checked })}
              className="h-6 w-6 shrink-0 accent-orange-500 cursor-pointer"
              aria-label="Imprimir comandas automaticamente"
            />
          </label>
          <label className="flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 cursor-pointer">
            <span>
              <span className="block text-sm font-extrabold text-gray-900">Nome da loja no cupom</span>
              <span className="block text-xs text-gray-500 mt-0.5">
                {printer.showStoreName ? 'Ligado: Capitão Embalagens no topo.' : 'Desligado: cupom sem cabeçalho.'}
              </span>
            </span>
            <input
              type="checkbox"
              checked={printer.showStoreName}
              onChange={e => setPrinter({ ...printer, showStoreName: e.target.checked })}
              className="h-6 w-6 shrink-0 accent-orange-500 cursor-pointer"
              aria-label="Mostrar nome da loja no cupom"
            />
          </label>
        </div>

        <label className="block mt-3">
          <span className="text-[11px] uppercase font-extrabold text-gray-400 tracking-wider">Rodapé do cupom</span>
          <input
            value={printer.footerText}
            onChange={e => setPrinter({ ...printer, footerText: e.target.value })}
            placeholder="Obrigado pela preferência!"
            maxLength={120}
            className={`${inputClass} mt-1`}
          />
          <span className="text-[11px] text-gray-400">Texto curto no fim do cupom. Deixar vazio tira o rodapé.</span>
        </label>

        {printerError && <p className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">{printerError}</p>}
        {printerSuccess && <p className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-bold text-emerald-700">{printerSuccess}</p>}

        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={savePrinter}
            disabled={savingPrinter || !available}
            className="bg-[#0B3D91] hover:bg-[#0B3D91]/90 disabled:opacity-40 text-white font-extrabold px-6 py-3 rounded-xl text-sm cursor-pointer transition-colors"
          >
            {savingPrinter ? 'Salvando…' : 'Salvar impressora'}
          </button>
          <button
            type="button"
            onClick={() => onPrintTest({ ...printer, footerText: printer.footerText.trim() })}
            className="bg-white hover:bg-gray-50 text-[#0B3D91] border border-[#0B3D91]/40 font-extrabold px-6 py-3 rounded-xl text-sm flex items-center gap-2 cursor-pointer transition-colors"
          >
            <Printer className="w-4 h-4" /> Imprimir teste
          </button>
        </div>
        <p className="text-[11px] text-gray-400 mt-3">
          Nos pedidos, o botão <strong>Imprimir</strong> fica no PDV e no Histórico.
          Salve antes para a configuração valer nos próximos cupons; o teste usa o que está na tela.
        </p>
      </div>
    </div>
  );
}

/* ---------------- Atendimento: chat cliente <-> loja ---------------- */

function fmtChatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) +
      ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function ChatModule({ onUnreadChange }: { onUnreadChange: (n: number) => void }) {
  const [conversations, setConversations] = useState<AdminChatConversation[]>([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatApiMessage[]>([]);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadList = async () => {
    try {
      const data = await clientAdminChatList();
      setConversations(data.conversations);
      setAvailable(data.available);
      onUnreadChange(data.unreadTotal);
      setError('');
    } catch {
      setError('Não foi possível carregar as conversas agora.');
    } finally {
      setLoading(false);
    }
  };

  const openConversation = async (conversationId: string) => {
    setSelectedId(conversationId);
    try {
      const data = await clientAdminChatConversation(conversationId);
      setMessages(data.messages);
      setAvailable(data.available);
      // Abrir marca como lida no servidor; reflete na lista/badge.
      setConversations(prev => prev.map(c =>
        c.conversationId === conversationId ? { ...c, unread: 0 } : c));
      void loadList();
    } catch {
      setError('Não foi possível abrir esta conversa agora.');
    }
  };

  useEffect(() => {
    void loadList();
    const timer = setInterval(() => { void loadList(); }, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, selectedId]);

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = reply.trim().slice(0, 1000);
    if (!text || !selectedId || sending) return;
    setSending(true);
    setError('');
    try {
      const saved = await clientAdminChatReply(selectedId, text);
      setMessages(prev => [...prev, saved]);
      setReply('');
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar a resposta.');
    } finally {
      setSending(false);
    }
  };

  const markRead = async (conversationId: string) => {
    try {
      await clientAdminChatMarkRead(conversationId);
      void loadList();
    } catch {
      setError('Não foi possível marcar como lida agora.');
    }
  };

  const selected = conversations.find(c => c.conversationId === selectedId) || null;

  if (!available) {
    return (
      <div className="bg-white rounded-2xl border border-amber-200 shadow-xs p-6 text-left">
        <h3 className="font-extrabold text-gray-900 flex items-center gap-2">
          <MessageCircle className="w-5 h-5 text-orange-500" /> Atendimento ainda não ativado no banco
        </h3>
        <p className="text-sm text-gray-500 mt-2 leading-relaxed">
          O chat da loja continua respondendo automaticamente, mas as conversas
          ainda não estão sendo gravadas. Execute o arquivo <strong>CHAT_ADMIN.sql</strong> no
          SQL Editor do Supabase para ativar a caixa de atendimento aqui.
        </p>
        <button type="button" onClick={() => void loadList()}
          className="mt-4 bg-[#0B3D91] hover:bg-blue-800 text-white font-extrabold px-4 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer">
          <RefreshCw className="w-4 h-4" /> Verificar de novo
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="bg-red-50 border border-red-200 text-red-700 text-xs font-bold rounded-xl px-3 py-2.5" role="alert">{error}</p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-[320px_1fr] gap-3 items-start">
        {/* Lista de conversas (no celular some quando uma conversa está aberta) */}
        <div className={`bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden ${selectedId ? 'hidden md:block' : ''}`}>
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <p className="text-sm font-extrabold text-gray-900">Conversas</p>
            <button type="button" onClick={() => void loadList()} aria-label="Atualizar conversas"
              className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 cursor-pointer">
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
          {loading && <p className="px-4 py-6 text-xs text-gray-400">Carregando conversas…</p>}
          {!loading && conversations.length === 0 && (
            <p className="px-4 py-6 text-xs text-gray-400 leading-relaxed">
              Nenhuma conversa ainda. Quando um cliente mandar mensagem no chat da loja, ela aparece aqui.
            </p>
          )}
          <ul className="divide-y divide-gray-50 max-h-[70vh] overflow-y-auto">
            {conversations.map(c => (
              <li key={c.conversationId}>
                <button type="button" onClick={() => void openConversation(c.conversationId)}
                  className={`w-full text-left px-4 py-3 hover:bg-blue-50/60 cursor-pointer ${selectedId === c.conversationId ? 'bg-blue-50' : ''}`}>
                  <span className="flex items-center gap-2">
                    <span className="flex-1 min-w-0 font-extrabold text-[13px] text-gray-900 truncate">
                      {c.customerName || c.customerEmail || 'Visitante'}
                    </span>
                    <span className="text-[10px] text-gray-400 shrink-0">{fmtChatTime(c.lastAt)}</span>
                    {c.unread > 0 && (
                      <span className="bg-red-500 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full shrink-0">{c.unread}</span>
                    )}
                  </span>
                  {c.customerName && c.customerEmail && (
                    <span className="block text-[11px] text-gray-400 truncate">{c.customerEmail}</span>
                  )}
                  <span className={`block text-xs truncate mt-0.5 ${c.unread > 0 ? 'font-bold text-gray-800' : 'text-gray-500'}`}>
                    {c.lastSender === 'admin' ? 'Loja: ' : c.lastSender === 'sistema' ? 'Automático: ' : ''}{c.lastMessage}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        {/* Conversa aberta */}
        <div className={`bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden flex-col ${selectedId ? 'flex' : 'hidden md:flex'}`}>
          {!selectedId ? (
            <p className="px-6 py-16 text-center text-sm text-gray-400">
              Selecione uma conversa para ver as mensagens e responder como a loja.
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100">
                <button type="button" onClick={() => setSelectedId(null)} aria-label="Voltar às conversas"
                  className="md:hidden p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 cursor-pointer">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="flex-1 min-w-0">
                  <p className="font-extrabold text-sm text-gray-900 truncate">
                    {selected?.customerName || selected?.customerEmail || 'Visitante'}
                  </p>
                  {selected?.customerEmail && (
                    <p className="text-[11px] text-gray-400 truncate">{selected.customerEmail}</p>
                  )}
                </div>
                <button type="button" onClick={() => void markRead(selectedId)}
                  className="text-[11px] font-extrabold text-[#0B3D91] hover:bg-blue-50 px-2.5 py-1.5 rounded-lg cursor-pointer shrink-0">
                  Marcar lida
                </button>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2.5 px-4 py-4 max-h-[55vh] min-h-[280px] bg-gray-50/60">
                {messages.length === 0 && (
                  <p className="text-xs text-gray-400 text-center py-8">Sem mensagens nesta conversa.</p>
                )}
                {messages.map(m => {
                  const fromCustomer = m.sender === 'cliente';
                  return (
                    <div key={m.id} className={`flex ${fromCustomer ? 'justify-start' : 'justify-end'}`}>
                      <div className={`max-w-[85%] space-y-0.5 ${fromCustomer ? 'text-left' : 'text-right'}`}>
                        <span className={`text-[9px] font-black uppercase tracking-wide block px-1 ${m.sender === 'admin' ? 'text-orange-600' : 'text-gray-400'}`}>
                          {m.sender === 'admin' ? 'Loja' : m.sender === 'sistema' ? 'Resposta automática' : (m.customerName || 'Cliente')}
                        </span>
                        <div className={`p-2.5 rounded-2xl text-[13px] leading-relaxed whitespace-pre-wrap ${
                          fromCustomer
                            ? 'bg-white border border-gray-200 text-gray-800 rounded-tl-none'
                            : m.sender === 'admin'
                              ? 'bg-orange-500 text-white rounded-tr-none'
                              : 'bg-blue-100 text-gray-700 rounded-tr-none'
                        }`}>
                          {m.text}
                        </div>
                        <span className="text-[9px] text-gray-400 block px-1">{fmtChatTime(m.createdAt)}</span>
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>

              <form onSubmit={sendReply} className="border-t border-gray-100 p-3 flex gap-2">
                <label className="sr-only" htmlFor="admin-chat-reply">Responder como a loja</label>
                <input
                  id="admin-chat-reply"
                  type="text"
                  maxLength={1000}
                  placeholder="Responder como a loja…"
                  value={reply}
                  onChange={e => setReply(e.target.value)}
                  className="flex-1 min-w-0 min-h-11 bg-white border border-gray-300 px-3.5 py-2.5 rounded-2xl text-sm text-gray-900 placeholder-gray-400 caret-orange-500 focus:ring-2 focus:ring-orange-400/50 outline-none"
                />
                <button type="submit" disabled={!reply.trim() || sending} aria-label="Enviar resposta"
                  className="min-h-11 min-w-11 flex items-center justify-center bg-orange-500 hover:bg-orange-400 disabled:bg-gray-200 disabled:text-gray-400 text-white p-2.5 rounded-2xl cursor-pointer shrink-0">
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
