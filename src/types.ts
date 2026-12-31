export interface Review {
  id: string;
  userName: string;
  rating: number;
  comment: string;
  date: string;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  brand: string;
  price: number;
  promoPrice?: number;
  rating: number;
  stock: number;
  category: string;
  code: string;
  image: string;
  reviews: Review[];
  relatedProducts: string[]; // List of product IDs
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export type OrderStatus = 'Pendente' | 'Preparando' | 'Enviado' | 'Entregue' | 'Cancelado';

/** Motoboy (entregador) cadastrado pela loja. CPF/PIX só gerente/admin. */
export type CourierVehicleType = 'moto' | 'bike' | 'carro';

export interface Courier {
  id: string;
  name: string;
  phone: string;
  /** Só dígitos; ausente para atendente (dado pessoal). */
  cpf?: string | null;
  plate: string;
  vehicleType: CourierVehicleType;
  /** Chave PIX p/ pagamento; ausente para atendente (dado pessoal). */
  pixKey?: string | null;
  active: boolean;
  note: string;
  createdAt?: string;
  updatedAt?: string;
}

export const COURIER_VEHICLE_LABEL: Record<CourierVehicleType, string> = {
  moto: 'Moto',
  bike: 'Bike',
  carro: 'Carro',
};

/** Snapshot do motoboy gravado no pedido (sem CPF nem chave PIX). */
export interface OrderCourier {
  id: string;
  name: string;
  phone: string;
  plate: string;
  vehicleType: CourierVehicleType;
  assignedByName?: string;
  assignedAt?: string;
}

export interface Order {
  id: string;
  date: string;
  items: CartItem[];
  total: number;
  status: OrderStatus;
  paymentMethod: string;
  deliveryOption: string;
  address: {
    street: string;
    number: string;
    city: string;
    state: string;
    zipCode: string;
    nickname?: string;
    complement?: string;
    /** Pedido manual do PDV: dados do cliente guardados no address jsonb. */
    neighborhood?: string;
    customerName?: string;
    customerPhone?: string;
    note?: string;
    channel?: string;
    pixManual?: boolean;
    manual?: boolean;
    /** Origem do pedido: site (checkout do cliente) ou loja (PDV/equipe). */
    origin?: 'site' | 'loja';
    /** CPF na nota: cliente pediu e o número (só dígitos). */
    cpfOnInvoice?: boolean;
    cpf?: string;
    /** Quem da equipe cadastrou o pedido manual. */
    createdByName?: string;
    createdByRole?: string;
    /** Opção de entrega escolhida (id estável; rótulo em deliveryOption). */
    deliveryOptionId?: string;
    /** Cancelamento (gerente/admin): motivo e quem cancelou. */
    cancelReason?: string;
    cancelledByName?: string;
    cancelledByRole?: string;
    cancelledAt?: string;
    /** Marketplace aceito com a loja fechada: entregar na reabertura. */
    marketplaceHold?: boolean;
    /** Motoboy atribuído à entrega (snapshot sem CPF/PIX). */
    courier?: OrderCourier;
    /** Quem entregou (gravado ao concluir a entrega). */
    deliveredByCourier?: OrderCourier;
    deliveredAt?: string;
  };
  /** Cliente do site (null em pedido manual); ajuda a inferir a origem. */
  customerId?: string | null;
  trackingCode: string;
  statusHistory: { status: string; date: string; description: string }[];
  pixReceipt?: string;
  /** Lista leve: só indica que há comprovante; a imagem vem no detalhe. */
  hasPixReceipt?: boolean;
  pixConfirmed?: boolean;
  /** Detalhamento calculado no servidor (RPC transacional). */
  couponCode?: string | null;
  subtotal?: number;
  shippingCost?: number;
  couponDiscount?: number;
  cashbackUsed?: number;
  cashbackEarned?: number;
  loyaltyPointsEarned?: number;
  /** Pagamento Mercado Pago PIX (preenchido pelo backend/webhook). */
  paymentProvider?: string | null;
  paymentId?: string | null;
  paymentStatus?: string;
  pixQrCode?: string | null;
  pixQrCodeBase64?: string | null;
  pixTicketUrl?: string | null;
  pixExpiresAt?: string | null;
  paidAt?: string | null;
  /** Saldos após o pedido (resposta da criação, vindos do servidor). */
  cashbackBalance?: number;
  loyaltyPointsBalance?: number;
}

export interface Coupon {
  code: string;
  discountType: 'percent' | 'fixed';
  value: number;
  minPurchase: number;
  isActive: boolean;
  startsAt?: string | null;
  expiresAt?: string | null;
  maxRedemptions?: number | null;
  redemptionCount?: number;
}

/** Endereço de entrega cadastrado pelo cliente (customers.addresses jsonb). */
export interface DeliveryAddress {
  id: string;
  nickname?: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood?: string;
  city: string;
  state: string;
  zipCode: string;
  isDefault: boolean;
}

export interface User {
  id?: string;
  name: string;
  email: string;
  phone: string;
  cashback: number;
  loyaltyPoints: number;
  addresses: DeliveryAddress[];
  photo: string;
}

/**
 * Faixa de frete do cabeçalho, configurável pela administração
 * (Configurações da loja). Desligada por padrão: o cliente só vê a faixa
 * se o admin ligar. Os valores vêm do servidor (frete real do checkout);
 * o admin edita só os textos. `text` null = não exibir.
 */
export interface ShippingBannerSettings {
  enabled: boolean;
  pickupText: string;
  localDeliveryText: string;
  carrierText: string;
  shipping: { pickup: number; localDelivery: number; carrier: number };
  text: string | null;
}

/** Aviso de funcionamento (feriado) no topo da loja, configurável no
 * admin. Some sozinho depois de expiresAt; não bloqueia pedidos. */
export interface HolidayNotice {
  enabled: boolean;
  text: string;
  /** ISO; null = sem expiração. */
  expiresAt: string | null;
}

export const DEFAULT_HOLIDAY_NOTICE: HolidayNotice = {
  enabled: true,
  text: "Funcionamento de Ano Novo: 31/12 e 01/01 estaremos fechados. Voltamos no próximo dia útil. Feliz Ano Novo!",
  expiresAt: "2027-01-02T03:00:00.000Z",
};

export const DEFAULT_SHIPPING_BANNER: ShippingBannerSettings = {
  enabled: false,
  pickupText: "Retirada sem custo de frete",
  localDeliveryText: "Entrega local",
  carrierText: "Transportadora",
  shipping: { pickup: 0, localDelivery: 10, carrier: 19.9 },
  text: null,
};

/**
 * Opções de entrega/transportadora da loja. O id é estável, o rótulo é o
 * que fica gravado no pedido (delivery_option) e aparece na comanda.
 * Taxa e liga/desliga são configuráveis pelo admin (Configurações da
 * loja); o servidor valida e cobra a taxa configurada — o cliente nunca
 * altera o valor. Retirada e Balcão não exigem endereço.
 */
export type DeliveryOptionId =
  | 'retirada' | 'balcao' | 'entrega_local' | 'mercado_livre'
  | 'shopee' | 'ifood' | 'expresso' | 'transportadora';

/** Marketplace aceito mesmo com a loja fechada (entrega na reabertura). */
export const MARKETPLACE_DELIVERY_IDS: DeliveryOptionId[] = ['mercado_livre', 'ifood'];
export const isMarketplaceDelivery = (id: string) =>
  (MARKETPLACE_DELIVERY_IDS as string[]).includes(id);

/** Loja aberta/fechada (interruptor do admin; padrão aberta). */
export interface StoreStatus {
  open: boolean;
  closedMessage: string;
}
export const DEFAULT_STORE_STATUS: StoreStatus = {
  open: true,
  closedMessage: 'Estamos fechados no momento. Pedidos pelo Mercado Livre e iFood são aceitos e entregues quando a loja reabrir.',
};

export interface DeliveryOption {
  id: DeliveryOptionId;
  label: string;
  desc: string;
  fee: number;
  enabled: boolean;
  requiresAddress: boolean;
  marketplace?: boolean;
}

export const DEFAULT_DELIVERY_OPTIONS: DeliveryOption[] = [
  { id: 'retirada', label: 'Retirada na Loja', desc: 'Você retira na loja, sem custo de frete', fee: 0, enabled: true, requiresAddress: false },
  { id: 'balcao', label: 'Balcão', desc: 'Atendimento e retirada direto no balcão da loja', fee: 0, enabled: true, requiresAddress: false },
  { id: 'entrega_local', label: 'Entrega Local', desc: 'Entrega feita pela própria loja na região', fee: 10, enabled: true, requiresAddress: true },
  { id: 'mercado_livre', label: 'Mercado Livre', desc: 'Envio pelo Mercado Livre (Mercado Envios)', fee: 19.9, enabled: true, requiresAddress: true, marketplace: true },
  { id: 'shopee', label: 'Shopee', desc: 'Envio pela Shopee (Shopee Xpress)', fee: 19.9, enabled: true, requiresAddress: true },
  { id: 'ifood', label: 'iFood', desc: 'Pedido pelo iFood, entregue pela loja', fee: 19.9, enabled: true, requiresAddress: true, marketplace: true },
  { id: 'expresso', label: 'Expresso', desc: 'Envio expresso, prazo confirmado pela loja', fee: 29.9, enabled: true, requiresAddress: true },
  { id: 'transportadora', label: 'Transportadora', desc: 'Envio por transportadora, prazo confirmado pela loja', fee: 19.9, enabled: true, requiresAddress: true },
];

/** Rótulos antigos aceitos (pedidos já gravados continuam legíveis). */
export const LEGACY_DELIVERY_LABELS: Record<string, DeliveryOptionId> = {
  'Retirada': 'retirada',
  'Entrega': 'entrega_local',
};

export function deliveryOptionByLabel(label: string): DeliveryOption | undefined {
  const id = LEGACY_DELIVERY_LABELS[label];
  return DEFAULT_DELIVERY_OPTIONS.find(o => o.label === label || o.id === id);
}

export type PrinterPaperSize = '58mm' | '80mm' | 'A4';

/** Impressora de cupons, configurável no admin (Configurações da loja). */
export type PrinterPrintMode = 'comanda' | 'cupom' | 'ambos';

export interface PrinterSettings {
  paperSize: PrinterPaperSize;
  copies: number;
  autoPrintManualOrder: boolean;
  /** Automação: comanda sai sozinha (pedido manual e pedido novo da loja). */
  autoPrintComandas: boolean;
  /** O que sai na automação e no botão Imprimir. */
  printMode: PrinterPrintMode;
  showStoreName: boolean;
  footerText: string;
}

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  paperSize: '80mm',
  copies: 1,
  autoPrintManualOrder: false,
  autoPrintComandas: false,
  printMode: 'ambos',
  showStoreName: true,
  footerText: 'Obrigado pela preferência!',
};

export interface Notification {
  id: string;
  title: string;
  description: string;
  timestamp: string;
  read: boolean;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'support';
  text: string;
  timestamp: string;
  /** Quem falou: cliente, loja (admin respondendo) ou resposta automática. */
  source?: 'cliente' | 'admin' | 'sistema';
  /** Rótulo exibido: "Você", "Loja" ou "Capitão Capião". */
  authorLabel?: string;
}

export interface SchoolListItem {
  id: string;
  name: string;
  category: string;
  quantity: number;
  addedToCart: boolean;
}

export interface GiftListItem {
  id: string;
  name: string;
  description: string;
  reservedBy: string | null;
}

export const CATEGORIES = [
  "Alimentício",
  "Descartáveis",
  "Embalagens",
  "Limpeza",
  "Papelaria",
  "Festa",
  "Diversos",
  "Material Escolar",
  "Cadernos",
  "Mochilas",
  "Canetas",
  "Lápis",
  "Borrachas",
  "Apontadores",
  "Réguas",
  "Pastas",
  "Cartolinas",
  "Papel Sulfite",
  "Papel Fotográfico",
  "Tintas",
  "Pincéis",
  "Artesanato",
  "Informática",
  "Escritório",
  "Impressão",
  "Encadernação",
  "Plastificação",
  "Presentes",
  "Decoração"
];

// Cupons vivem na tabela `coupons` do Supabase (seed no SUPABASE_SETUP.sql);
// o front não embute códigos nem lista cupons para o público.

// Visitante deslogado: nenhum dado de cliente real. O perfil de verdade
// vem da sessão do Supabase Auth (ver src/supabase.ts / AppContext).
export const INITIAL_USER: User = {
  name: "Visitante",
  email: "",
  phone: "",
  cashback: 0,
  loyaltyPoints: 0,
  photo: "",
  addresses: []
};

export const INITIAL_NOTIFICATIONS: Notification[] = [];

export const INITIAL_SCHOOL_LIST: SchoolListItem[] = [];

export const INITIAL_GIFT_LIST: GiftListItem[] = [];

/** Conta de recebimento PIX manual (admin cadastra; cliente paga direto). */
export interface ReceivingAccount {
  enabled: boolean;
  pixKeyType: 'cpf' | 'cnpj' | 'email' | 'telefone' | 'aleatoria';
  pixKey: string;
  receiverName: string;
  bankName: string;
  agency: string;
  account: string;
  accountType: 'corrente' | 'poupanca' | '';
}
export const DEFAULT_RECEIVING_ACCOUNT: ReceivingAccount = {
  enabled: false, pixKeyType: 'aleatoria', pixKey: '', receiverName: '',
  bankName: '', agency: '', account: '', accountType: '',
};
/** Parte pública da chave (checkout): sem agência/conta. */
export interface ReceivingPixPublic {
  pixKeyType: ReceivingAccount['pixKeyType'];
  pixKey: string;
  receiverName: string;
  bankName: string;
}
