import { createClient } from "@supabase/supabase-js";
import type { Session, User as AuthUser } from "@supabase/supabase-js";
import type { Coupon, Product, Order, User, ShippingBannerSettings, PrinterSettings, DeliveryOption, Courier, CourierVehicleType, ReceivingAccount, ReceivingPixPublic, HolidayNotice, StoreStatus } from "./types";
import { DEFAULT_PRINTER_SETTINGS } from "./types";
import { DEFAULT_SHIPPING_BANNER, DEFAULT_DELIVERY_OPTIONS, DEFAULT_RECEIVING_ACCOUNT, DEFAULT_HOLIDAY_NOTICE, DEFAULT_STORE_STATUS } from "./types";
import { STORE_WHATSAPP_NUMBER } from "./storeContact";

// ----------------------------------------------------
// CLIENTE SUPABASE (front-end)
// ----------------------------------------------------
// Configuração exclusivamente pelas variáveis públicas do Vite:
//   VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
// Sem elas NÃO existe login: o app roda em modo vitrine (catálogo local)
// e nenhuma autenticação é simulada.
const metaEnv = (import.meta as any).env || {};
const supabaseUrl = metaEnv.VITE_SUPABASE_URL || "";
const supabaseAnonKey = metaEnv.VITE_SUPABASE_ANON_KEY || "";

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

export const SUPABASE_NOT_CONFIGURED_MSG =
  "Login indisponível: o Supabase não está configurado neste ambiente (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY ausentes). Você está navegando em modo vitrine.";

function requireSupabase() {
  if (!supabase) throw new Error(SUPABASE_NOT_CONFIGURED_MSG);
  return supabase;
}

// ----------------------------------------------------
// AUTENTICAÇÃO REAL (Supabase Auth, e-mail/senha)
// ----------------------------------------------------
// Senhas nunca são comparadas nem hasheadas no front: quem valida é o
// Supabase Auth. A sessão (não flags de localStorage) é a fonte de verdade.

function translateAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "E-mail ou senha inválidos.";
  if (m.includes("email not confirmed")) return "Confirme seu e-mail antes de entrar. Verifique sua caixa de entrada.";
  if (m.includes("already registered") || m.includes("already been registered")) return "E-mail já cadastrado. Tente entrar.";
  if (m.includes("password should be at least")) return "A senha é muito curta. Use pelo menos 6 caracteres.";
  if (m.includes("invalid email")) return "E-mail inválido.";
  if (m.includes("rate limit") || m.includes("too many requests")) return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  return message;
}

export async function authSignIn(email: string, password: string): Promise<Session> {
  const client = requireSupabase();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(translateAuthError(error.message));
  if (!data.session) throw new Error("Não foi possível iniciar a sessão. Tente novamente.");
  return data.session;
}

export interface SignUpResult {
  session: Session | null;
  /** true quando o projeto exige confirmação por e-mail antes do 1º login. */
  needsEmailConfirmation: boolean;
}

export async function authSignUp(
  name: string,
  email: string,
  password: string,
  phone: string
): Promise<SignUpResult> {
  const client = requireSupabase();
  const { data, error } = await client.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: { data: { name: name.trim(), phone: phone.trim() } },
  });
  if (error) throw new Error(translateAuthError(error.message));

  // Com sessão imediata, garante a linha de perfil ligada ao auth.users.
  // Best-effort: se a tabela/colunas ainda não existirem, o perfil é
  // derivado dos metadados do Auth (ver fetchUserProfile).
  if (data.session && data.user) {
    await upsertOwnProfile(data.user.id, name.trim(), email.trim().toLowerCase(), phone.trim());
  }

  return { session: data.session, needsEmailConfirmation: !data.session };
}

export async function authSignOut(): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(translateAuthError(error.message));
}

export async function authGetSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

/** Assina mudanças de sessão. Retorna função para cancelar a assinatura. */
export function authOnSessionChange(callback: (session: Session | null) => void): () => void {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(session);
  });
  return () => data.subscription.unsubscribe();
}

/** Papéis da equipe na tabela `admins` (PERFIS.sql). */
export type StaffRole = "admin" | "gerente" | "atendente";

export const STAFF_ROLE_LABEL: Record<StaffRole, string> = {
  admin: "Administrador",
  gerente: "Gerente",
  atendente: "Atendente",
};

/**
 * Papel da pessoa logada na equipe, ou null se for cliente comum.
 * Sem a coluna role (PERFIS.sql ainda não executado), quem tem linha em
 * `admins` continua administrador total — igual ao backend.
 * Qualquer erro (tabela/RLS) resulta em null — nunca o contrário.
 */
export async function checkStaffRole(userId: string): Promise<StaffRole | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from("admins")
      .select("user_id, role, active")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      const legacy = await supabase
        .from("admins")
        .select("user_id")
        .eq("user_id", userId)
        .maybeSingle();
      if (legacy.error) {
        console.warn("checkStaffRole: não foi possível consultar a tabela admins:", legacy.error.message);
        return null;
      }
      return legacy.data ? "admin" : null;
    }
    if (!data || data.active === false) return null;
    return (["admin", "gerente", "atendente"].includes(data.role) ? data.role : "admin") as StaffRole;
  } catch (err) {
    console.warn("checkStaffRole: falha inesperada:", err);
    return null;
  }
}

/** Admin de verdade (papel admin). Equipe inteira = checkStaffRole. */
export async function checkIsAdmin(userId: string): Promise<boolean> {
  return (await checkStaffRole(userId)) === "admin";
}

// ----------------------------------------------------
// PERFIL DO CLIENTE (profiles/customers ligada a auth.users)
// ----------------------------------------------------
export function mapCustomerFromDb(c: any): User {
  return {
    id: c.id,
    name: c.name || "",
    email: c.email || "",
    phone: c.phone || "",
    addresses: Array.isArray(c.addresses) ? c.addresses : [],
    cashback: Number(c.cashback || 0),
    loyaltyPoints: Number(c.loyalty_points ?? c.loyaltyPoints ?? 0),
    photo: c.photo || "",
  };
}

async function upsertOwnProfile(id: string, name: string, email: string, phone: string): Promise<void> {
  if (!supabase) return;
  for (const table of ["profiles", "customers"]) {
    const { error } = await supabase.from(table).upsert({ id, name, email, phone });
    if (!error) return;
    console.warn(`upsertOwnProfile: tabela ${table} indisponível:`, error.message);
  }
}

/**
 * Busca o perfil do usuário logado em `profiles` (ou `customers`, conforme
 * o schema vigente), sempre pelo id do auth.users. Se não houver linha,
 * monta o perfil a partir dos metadados do Auth — sem inventar saldo,
 * endereços ou qualquer dado de outro usuário.
 */
export async function fetchUserProfile(authUser: AuthUser): Promise<User> {
  const fallback: User = {
    id: authUser.id,
    name: (authUser.user_metadata?.name as string) || "",
    email: authUser.email || "",
    phone: (authUser.user_metadata?.phone as string) || "",
    addresses: [],
    cashback: 0,
    loyaltyPoints: 0,
    photo: `https://ui-avatars.com/api/?name=${encodeURIComponent(
      (authUser.user_metadata?.name as string) || authUser.email || "Cliente"
    )}&background=1565C0&color=fff`,
  };
  if (!supabase) return fallback;

  for (const table of ["profiles", "customers"]) {
    try {
      const { data, error } = await supabase
        .from(table)
        .select("*")
        .eq("id", authUser.id)
        .maybeSingle();
      if (!error && data) {
        const profile = mapCustomerFromDb(data);
        return {
          ...profile,
          name: profile.name || fallback.name,
          email: profile.email || fallback.email,
          phone: profile.phone || fallback.phone,
          photo: profile.photo || fallback.photo,
        };
      }
      if (error) console.warn(`fetchUserProfile: tabela ${table} indisponível:`, error.message);
    } catch (err) {
      console.warn(`fetchUserProfile: falha ao ler ${table}:`, err);
    }
  }
  return fallback;
}

// ----------------------------------------------------
// FRONTEND MAPPINGS
// ----------------------------------------------------
export function mapProductFromDb(p: any): Product {
  return {
    id: p.id,
    name: p.name,
    description: p.description || "",
    brand: p.brand || "",
    price: Number(p.price),
    promoPrice: p.promo_price !== null && p.promo_price !== undefined ? Number(p.promo_price) : (p.promoPrice !== null && p.promoPrice !== undefined ? Number(p.promoPrice) : undefined),
    rating: Number(p.rating || 5.0),
    stock: Number(p.stock || 0),
    category: p.category,
    code: p.code,
    image: p.image || "https://images.unsplash.com/photo-1513542789411-b6a5d4f31634?w=500",
    reviews: p.reviews || [],
    relatedProducts: p.related_products ?? p.relatedProducts ?? []
  };
}

export function mapProductToDb(p: any): any {
  return {
    id: p.id,
    name: p.name,
    description: p.description || "",
    brand: p.brand || "",
    price: Number(p.price),
    promo_price: p.promoPrice !== undefined ? Number(p.promoPrice) : null,
    rating: p.rating !== undefined ? Number(p.rating) : 5.0,
    stock: p.stock !== undefined ? Number(p.stock) : 0,
    category: p.category,
    code: p.code,
    image: p.image || "",
    reviews: p.reviews || [],
    related_products: p.relatedProducts || []
  };
}

export function mapOrderFromDb(o: any): Order {
  return {
    id: o.id,
    date: o.date,
    items: o.items || [],
    total: Number(o.total),
    status: o.status,
    paymentMethod: o.payment_method ?? o.paymentMethod ?? "",
    deliveryOption: o.delivery_option ?? o.deliveryOption ?? "",
    address: o.address || {},
    customerId: o.customer_id ?? o.customerId ?? null,
    trackingCode: o.tracking_code ?? o.trackingCode ?? "",
    statusHistory: o.status_history ?? o.statusHistory ?? [],
    pixReceipt: o.pix_receipt ?? o.pixReceipt ?? undefined,
    hasPixReceipt: o.has_pix_receipt === true || o.hasPixReceipt === true || Boolean(o.pix_receipt),
    pixConfirmed: o.pix_confirmed ?? o.pixConfirmed ?? false,
    couponCode: o.coupon_code ?? o.couponCode ?? null,
    subtotal: Number(o.subtotal || 0),
    shippingCost: Number(o.shipping_cost ?? o.shippingCost ?? 0),
    couponDiscount: Number(o.coupon_discount ?? o.couponDiscount ?? 0),
    cashbackUsed: Number(o.cashback_used ?? o.cashbackUsed ?? 0),
    cashbackEarned: Number(o.cashback_earned ?? o.cashbackEarned ?? 0),
    loyaltyPointsEarned: Number(o.loyalty_points_earned ?? o.loyaltyPointsEarned ?? 0),
    paymentProvider: o.payment_provider ?? o.paymentProvider ?? null,
    paymentId: o.payment_id ?? o.paymentId ?? null,
    paymentStatus: o.payment_status ?? o.paymentStatus ?? "pending",
    pixQrCode: o.pix_qr_code ?? o.pixQrCode ?? null,
    pixQrCodeBase64: o.pix_qr_code_base64 ?? o.pixQrCodeBase64 ?? null,
    pixTicketUrl: o.pix_ticket_url ?? o.pixTicketUrl ?? null,
    pixExpiresAt: o.pix_expires_at ?? o.pixExpiresAt ?? null,
    paidAt: o.paid_at ?? o.paidAt ?? null,
    cashbackBalance: o.cashbackBalance !== undefined ? Number(o.cashbackBalance) : undefined,
    loyaltyPointsBalance: o.loyaltyPointsBalance !== undefined ? Number(o.loyaltyPointsBalance) : undefined
  };
}

export function mapOrderToDb(o: any): any {
  return {
    id: o.id,
    date: o.date,
    items: o.items || [],
    total: Number(o.total),
    status: o.status,
    payment_method: o.paymentMethod || null,
    delivery_option: o.deliveryOption || null,
    address: o.address || {},
    tracking_code: o.trackingCode || null,
    status_history: o.statusHistory || []
  };
}

// ----------------------------------------------------
// SAFE FETCH UTILITY (com Authorization da sessão)
// ----------------------------------------------------
/**
 * Busca JSON da API /api/* enviando `Authorization: Bearer <access_token>`
 * sempre que houver sessão do Supabase Auth. Sem sessão, vai sem header
 * (rotas públicas) — nunca com token inventado.
 */
async function safeFetchJson(url: string, options?: RequestInit): Promise<any> {
  const headers = new Headers(options?.headers);
  const session = await authGetSession();
  if (session?.access_token) {
    headers.set("Authorization", `Bearer ${session.access_token}`);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();

  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    if (!res.ok) {
      throw new Error(`Erro do servidor (${res.status})`);
    } else {
      throw new Error("Resposta inválida do servidor (HTML recebido em vez de JSON)");
    }
  }

  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Erro do servidor (${res.status})`);
  }

  return data;
}

// ----------------------------------------------------
// HYBRID DATA METHODS (API -> Supabase direto)
// ----------------------------------------------------
// Escrita que falha nos dois caminhos LANÇA erro: quem chama decide a
// mensagem honesta ("registrado só localmente" etc.). Nada aqui finge
// sucesso no servidor devolvendo o objeto local.

export async function clientGetProducts(): Promise<Product[]> {
  try {
    const data = await safeFetchJson("/api/products");
    if (Array.isArray(data)) {
      // Lista vazia é resposta válida: catálogo ainda sem produtos reais.
      return data;
    }
  } catch (error) {
    console.warn("clientGetProducts: Falha ao obter produtos via API, tentando Supabase...", error);
  }

  if (supabase) {
    try {
      const { data, error } = await supabase.from("products").select("*");
      if (error) throw error;
      if (data) {
        return data.map(mapProductFromDb);
      }
    } catch (sbError) {
      console.error("clientGetProducts: Falha ao obter do Supabase:", sbError);
    }
  }

  throw new Error("Não foi possível carregar produtos do servidor.");
}

/** Lista leve: sem comprovante/QR base64/CPF (isso vem no detalhe). */
function stripOrderListFields(order: Order): Order {
  const address = { ...(order.address || {}) } as Record<string, unknown>;
  delete address.cpf;
  return {
    ...order,
    address: address as Order["address"],
    pixReceipt: undefined,
    pixQrCodeBase64: null,
    hasPixReceipt: order.hasPixReceipt === true || Boolean(order.pixReceipt),
  };
}

export async function clientGetOrders(limit = 200, offset = 0): Promise<Order[]> {
  try {
    const data = await safeFetchJson(`/api/orders?limit=${limit}&offset=${offset}`);
    if (Array.isArray(data)) return data.map((o: any) => stripOrderListFields(mapOrderFromDb(o)));
  } catch (error) {
    console.warn("clientGetOrders: Falha via API, tentando Supabase...", error);
  }

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw error;
      if (data) {
        return data.map((row: any) => stripOrderListFields(mapOrderFromDb(row)));
      }
    } catch (sbError) {
      console.error("clientGetOrders: Falha ao obter do Supabase:", sbError);
    }
  }

  throw new Error("Não foi possível carregar pedidos do servidor.");
}

/** Detalhe completo de um pedido (comprovante e CPF inclusos). */
export async function clientGetOrder(id: string): Promise<Order> {
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}`);
  if (!data?.id) throw new Error("Pedido não encontrado no servidor.");
  return mapOrderFromDb(data);
}

export interface PlaceOrderPayload {
  items: { productId: string; quantity: number }[];
  paymentMethod: string;
  deliveryOption: string;
  address: Order["address"];
  couponCode: string | null;
  useCashback?: boolean;
  /** CPF na nota (opcional; servidor valida). */
  cpfOnInvoice?: boolean;
  cpf?: string;
  /** Observação opcional do cliente (vai para a comanda). */
  note?: string;
  /** Mesma chave em retry = mesmo pedido, sem duplicar. */
  idempotencyKey?: string;
}

/**
 * Cria o pedido SOMENTE pela API (RPC transacional no servidor: estoque,
 * cupom e cashback atômicos; total recalculado lá). Sem fallback direto no
 * Supabase, que furaria a transação. Lança erro se não confirmar.
 */
export async function clientAddOrder(payload: PlaceOrderPayload): Promise<Order> {
  const send = () => safeFetchJson("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  try {
    return mapOrderFromDb(await send());
  } catch (error) {
    // Falha de rede pode ter gravado o pedido: repete UMA vez com a
    // mesma chave de idempotência — o servidor devolve o mesmo pedido.
    if (error instanceof TypeError && payload.idempotencyKey) {
      return mapOrderFromDb(await send());
    }
    throw error;
  }
}

export interface ManualOrderPayload {
  channel: "balcao" | "delivery";
  /** Opção de entrega escolhida no PDV (id); taxa vem do servidor. */
  deliveryOption?: string;
  /** Balcão/retirada: cadastra já pago e entregue. */
  completeNow?: boolean;
  customerName: string;
  customerPhone: string;
  address: {
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    state: string;
    zipCode: string;
  };
  paymentMethod: string;
  paid: boolean;
  note: string;
  /** CPF na nota (opcional; servidor valida). */
  cpfOnInvoice?: boolean;
  cpf?: string;
  /** Mesma chave em retry = mesmo pedido, sem duplicar. */
  idempotencyKey?: string;
  items: { productId: string; quantity: number }[];
}

/**
 * Cadastra pedido manual do PDV (só admin) via POST /api/admin/orders.
 * O servidor recalcula o total e baixa o estoque; sem fallback local.
 * A resposta já vem no formato do GET /api/orders (camelCase).
 */
export async function clientCreateManualOrder(
  payload: ManualOrderPayload
): Promise<Order> {
  const send = () => safeFetchJson("/api/admin/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let data: any;
  try {
    data = await send();
  } catch (error) {
    if (error instanceof TypeError && payload.idempotencyKey) {
      data = await send();
    } else {
      throw error;
    }
  }
  if (!data?.id) throw new Error("Resposta inválida ao cadastrar o pedido.");
  return mapOrderFromDb(data);
}

/** PIX está ativo? (Mercado Pago configurado no servidor; sem chaves aqui.) */
export async function clientGetPaymentConfig(): Promise<{
  pixEnabled: boolean;
  onDeliveryEnabled: boolean;
}> {
  const data = await safeFetchJson("/api/payments/config");
  return {
    pixEnabled: Boolean(data?.pixEnabled),
    onDeliveryEnabled: data?.onDeliveryEnabled !== false,
  };
}

// ----------------------------------------------------
// CONFIGURAÇÕES DA LOJA (faixa de frete do cabeçalho)
// Tabela store_settings com RLS fechada: tudo passa pela API do backend.
// Sem configuração = faixa desligada/escondida (padrão do dono).
// ----------------------------------------------------
function normalizeShippingBanner(raw: any): ShippingBannerSettings {
  const text = (v: unknown, fallback: string) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : fallback;
  const num = (v: unknown, fallback: number) =>
    Number.isFinite(Number(v)) ? Number(v) : fallback;
  const enabled = raw?.enabled === true;
  return {
    enabled,
    pickupText: text(raw?.pickupText, DEFAULT_SHIPPING_BANNER.pickupText),
    localDeliveryText: text(raw?.localDeliveryText, DEFAULT_SHIPPING_BANNER.localDeliveryText),
    carrierText: text(raw?.carrierText, DEFAULT_SHIPPING_BANNER.carrierText),
    shipping: {
      pickup: num(raw?.shipping?.pickup, DEFAULT_SHIPPING_BANNER.shipping.pickup),
      localDelivery: num(raw?.shipping?.localDelivery, DEFAULT_SHIPPING_BANNER.shipping.localDelivery),
      carrier: num(raw?.shipping?.carrier, DEFAULT_SHIPPING_BANNER.shipping.carrier),
    },
    // Só exibe com a faixa ligada E texto vindo do servidor.
    text: enabled && typeof raw?.text === "string" && raw.text.trim() ? raw.text : null,
  };
}

export interface StoreSettingsData {
  storeStatus: StoreStatus;
  /** Aviso de funcionamento: público só recebe quando ativo; admin recebe completo. */
  holidayNotice: HolidayNotice | null;
  shippingBanner: ShippingBannerSettings;
  /** Opções de entrega com taxa (público: só ligadas; admin: todas). */
  deliveryOptions: DeliveryOption[];
  /** Dígitos com DDI; null = WhatsApp removido (botão some da loja). */
  whatsappNumber: string | null;
  whatsappDisplay: string | null;
  /** true enquanto vale o número padrão do código (nada salvo no admin). */
  whatsappIsDefault: boolean;
  /** Impressora de cupons (só vem na leitura do admin). */
  printerSettings: PrinterSettings;
  /** Conta de recebimento completa (só administrador; senão null). */
  receivingAccount: ReceivingAccount | null;
  /** Chave PIX manual pública do checkout (sem agência/conta). */
  receivingPix: ReceivingPixPublic | null;
  available: boolean;
}

function normalizePrinterSettings(raw: any): PrinterSettings {
  const paperSize = raw?.paperSize === '58mm' || raw?.paperSize === 'A4' ? raw.paperSize : '80mm';
  const copies = Number(raw?.copies);
  return {
    paperSize,
    copies: Number.isInteger(copies) && copies >= 1 && copies <= 3 ? copies : 1,
    autoPrintManualOrder: raw?.autoPrintManualOrder === true,
    autoPrintComandas: raw?.autoPrintComandas === undefined
      ? raw?.autoPrintManualOrder === true
      : raw?.autoPrintComandas === true,
    printMode: raw?.printMode === 'comanda' || raw?.printMode === 'cupom' ? raw.printMode : 'ambos',
    showStoreName: raw?.showStoreName !== false,
    footerText: typeof raw?.footerText === 'string'
      ? raw.footerText.slice(0, 120)
      : DEFAULT_PRINTER_SETTINGS.footerText,
  };
}

function normalizeDeliveryOptions(raw: any): DeliveryOption[] {
  if (!Array.isArray(raw)) return DEFAULT_DELIVERY_OPTIONS;
  const byId = new Map(raw.filter((o: any) => o && typeof o.id === "string").map((o: any) => [o.id, o]));
  // Servidor antigo sem o campo já cai no padrão acima; com campo, vale
  // exatamente o que ele mandou (público manda só as ligadas).
  return DEFAULT_DELIVERY_OPTIONS
    .filter(def => byId.has(def.id))
    .map(def => {
      const o = byId.get(def.id);
      const fee = Number(o.fee);
      return {
        ...def,
        label: typeof o.label === "string" && o.label ? o.label : def.label,
        desc: typeof o.desc === "string" && o.desc ? o.desc : def.desc,
        fee: Number.isFinite(fee) && fee >= 0 ? fee : def.fee,
        enabled: o.enabled !== false,
        requiresAddress: typeof o.requiresAddress === "boolean" ? o.requiresAddress : def.requiresAddress,
        marketplace: typeof o.marketplace === "boolean" ? o.marketplace : def.marketplace,
      };
    });
}

function normalizeHolidayNotice(raw: any, isAdminPayload: boolean): HolidayNotice | null {
  // Servidor antigo sem o campo: vale o padrão (aviso de Ano Novo até expirar).
  if (raw === undefined) {
    const d = DEFAULT_HOLIDAY_NOTICE;
    if (!isAdminPayload && d.expiresAt && Date.now() >= new Date(d.expiresAt).getTime()) return null;
    return d;
  }
  if (!raw || typeof raw !== "object" || typeof raw.text !== "string" || !raw.text.trim()) return null;
  const expiresAt = typeof raw.expiresAt === "string" ? raw.expiresAt : null;
  const enabled = raw.enabled !== false;
  if (!isAdminPayload) {
    if (!enabled) return null;
    if (expiresAt && Date.now() >= new Date(expiresAt).getTime()) return null;
  }
  return { enabled, text: raw.text.trim().slice(0, 220), expiresAt };
}

function normalizeStoreStatus(raw: any): StoreStatus {
  if (!raw || typeof raw !== "object" || typeof raw.open !== "boolean") {
    return DEFAULT_STORE_STATUS;
  }
  const savedMessage = typeof raw.closedMessage === "string" && raw.closedMessage.trim()
    ? raw.closedMessage.trim().slice(0, 220)
    : DEFAULT_STORE_STATUS.closedMessage;
  return {
    open: raw.open,
    // Mensagem antiga citando canal removido volta ao padrão atual.
    closedMessage: /ifood/i.test(savedMessage)
      ? DEFAULT_STORE_STATUS.closedMessage
      : savedMessage,
  };
}

function normalizeStoreSettings(data: any, isAdminPayload = false): StoreSettingsData {
  // Servidor antigo sem o campo: mantém o número padrão da loja.
  const hasField = data && "whatsappNumber" in data;
  const number = hasField
    ? (typeof data.whatsappNumber === "string" && data.whatsappNumber
        ? data.whatsappNumber.replace(/\D/g, "")
        : null)
    : STORE_WHATSAPP_NUMBER;
  return {
    storeStatus: normalizeStoreStatus(data?.storeStatus),
    holidayNotice: normalizeHolidayNotice(data?.holidayNotice, isAdminPayload),
    shippingBanner: normalizeShippingBanner(data?.shippingBanner),
    deliveryOptions: normalizeDeliveryOptions(data?.deliveryOptions),
    whatsappNumber: number,
    whatsappDisplay:
      typeof data?.whatsappDisplay === "string" ? data.whatsappDisplay : null,
    whatsappIsDefault: data?.whatsappIsDefault !== false,
    printerSettings: normalizePrinterSettings(data?.printerSettings),
    receivingAccount: data?.receivingAccount && typeof data.receivingAccount === "object"
      ? { ...DEFAULT_RECEIVING_ACCOUNT, ...data.receivingAccount }
      : null,
    receivingPix: data?.receivingPix && typeof data.receivingPix.pixKey === "string" && data.receivingPix.pixKey
      ? data.receivingPix
      : null,
    available: data?.available !== false,
  };
}

/** Público: configuração exibida ao cliente (faixa desligada = text null). */
export async function clientGetStoreSettings(): Promise<StoreSettingsData> {
  return normalizeStoreSettings(await safeFetchJson("/api/store-settings"));
}

/** Admin: configuração completa para o painel de Configurações da loja. */
export async function clientAdminGetStoreSettings(): Promise<StoreSettingsData> {
  return normalizeStoreSettings(await safeFetchJson("/api/admin/store-settings"), true);
}

/**
 * Admin: salva faixa de frete e/ou WhatsApp (só o que for enviado).
 * whatsappNumber vazio/null remove o WhatsApp da loja.
 */
export async function clientAdminUpdateStoreSettings(settings: {
  shippingBanner?: {
    enabled: boolean;
    pickupText: string;
    localDeliveryText: string;
    carrierText: string;
  };
  whatsappNumber?: string | null;
  printerSettings?: PrinterSettings;
  deliveryOptions?: { id: string; fee: number; enabled: boolean }[];
  receivingAccount?: ReceivingAccount;
  holidayNotice?: HolidayNotice;
  storeStatus?: StoreStatus;
}): Promise<StoreSettingsData> {
  const data = await safeFetchJson("/api/admin/store-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
  return normalizeStoreSettings(data, true);
}

// ----------------------------------------------------
// CUPONS (admin gerencia; cliente só valida um código)
// ----------------------------------------------------
export async function clientValidateCoupon(
  code: string,
  items: { productId: string; quantity: number }[]
): Promise<{ coupon: Coupon; subtotal: number; discount: number }> {
  return await safeFetchJson("/api/coupons/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, items }),
  });
}

export async function clientGetCoupons(): Promise<Coupon[]> {
  const data = await safeFetchJson("/api/coupons");
  return Array.isArray(data) ? data : [];
}

export async function clientCreateCoupon(coupon: Coupon): Promise<Coupon> {
  return await safeFetchJson("/api/coupons", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(coupon),
  });
}

export async function clientUpdateCoupon(
  code: string,
  fields: Partial<Coupon>
): Promise<Coupon> {
  return await safeFetchJson(`/api/coupons/${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
}

export async function clientDeleteCoupon(code: string): Promise<boolean> {
  await safeFetchJson(`/api/coupons/${encodeURIComponent(code)}`, {
    method: "DELETE",
  });
  return true;
}

export async function clientUpdateOrderStatus(id: string, status: string, history: any[]): Promise<any> {
  // Só pela API: o backend valida o papel da equipe. Sem fallback direto
  // no Supabase fingindo sucesso — se recusar, o erro sobe para a tela.
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}/status`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, description: history[history.length - 1]?.description || "" })
  });
  return mapOrderFromDb(data);
}

/**
 * Cancela um pedido (só gerente/administrador; backend valida o papel e
 * estorna estoque/cashback/cupom). Motivo obrigatório. Erro sobe.
 */
export async function clientCancelOrder(id: string, reason: string): Promise<any> {
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  return mapOrderFromDb(data);
}

/** Atribuir/remover motoboy do pedido de delivery (equipe). */
export async function clientAssignOrderCourier(id: string, courierId: string | null): Promise<any> {
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}/courier`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ courierId }),
  });
  return mapOrderFromDb(data);
}

export async function clientUploadPixReceipt(id: string, pixReceipt: string, _history: any[]): Promise<any> {
  // Só pela API (rate limit + não desconfirma pedido pago). Erro sobe.
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}/pix-receipt`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pixReceipt })
  });
  return mapOrderFromDb(data);
}

export async function clientConfirmPixPayment(id: string, _history: any[]): Promise<any> {
  // Só pela API/RPC (confirma e credita cashback uma vez). Erro sobe.
  const data = await safeFetchJson(`/api/orders/${encodeURIComponent(id)}/confirm-pix`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" }
  });
  return mapOrderFromDb(data);
}

/**
 * Atualiza o perfil do usuário logado (id = auth.users.id).
 * O e-mail de login é do Supabase Auth e não muda por aqui.
 */
export async function clientUpdateCustomerProfile(id: string, name: string, email: string, phone: string, addresses: any[], cashback?: number, loyaltyPoints?: number): Promise<User> {
  const fields: any = { name, email, phone, addresses };
  if (cashback !== undefined) fields.cashback = cashback;
  if (loyaltyPoints !== undefined) fields.loyaltyPoints = loyaltyPoints;

  try {
    const data = await safeFetchJson(`/api/auth/profile/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields)
    });
    if (data && data.id) return mapCustomerFromDb(data);
  } catch (error) {
    console.warn("clientUpdateCustomerProfile: Falha via API, tentando Supabase...", error);
  }

  if (supabase) {
    const dbFields: any = { name, phone, addresses };
    if (cashback !== undefined) dbFields.cashback = cashback;
    if (loyaltyPoints !== undefined) dbFields.loyalty_points = loyaltyPoints;

    for (const table of ["profiles", "customers"]) {
      const { data, error } = await supabase.from(table).update(dbFields).eq("id", id).select();
      if (!error && data && data[0]) return mapCustomerFromDb(data[0]);
      if (error) console.warn(`clientUpdateCustomerProfile: tabela ${table} indisponível:`, error.message);
    }
  }

  throw new Error("Não foi possível sincronizar o perfil com o servidor.");
}

export async function clientAddProduct(newProd: Omit<Product, 'id' | 'reviews' | 'relatedProducts' | 'rating'>): Promise<Product> {
  try {
    return await safeFetchJson("/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newProd)
    });
  } catch (error) {
    console.warn("clientAddProduct: Falha via API, tentando Supabase...", error);
  }

  if (supabase) {
    const p: Product = {
      ...newProd,
      id: `prod-${Date.now()}`,
      rating: 5.0,
      reviews: [],
      relatedProducts: []
    };
    const { data, error } = await supabase.from("products").insert([mapProductToDb(p)]).select();
    if (error) throw new Error(`Produto não salvo no servidor: ${error.message}`);
    if (data && data[0]) return mapProductFromDb(data[0]);
  }

  throw new Error("Produto não salvo no servidor.");
}

export async function clientUpdateProduct(updated: Product): Promise<Product> {
  try {
    return await safeFetchJson(`/api/products/${updated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updated)
    });
  } catch (error) {
    console.warn("clientUpdateProduct: Falha via API, tentando Supabase...", error);
  }

  if (supabase) {
    const { data, error } = await supabase.from("products").update(mapProductToDb(updated)).eq("id", updated.id).select();
    if (error) throw new Error(`Produto não salvo no servidor: ${error.message}`);
    if (data && data[0]) return mapProductFromDb(data[0]);
  }

  throw new Error("Produto não salvo no servidor.");
}

export async function clientDeleteProduct(productId: string): Promise<boolean> {
  try {
    await safeFetchJson(`/api/products/${productId}`, { method: "DELETE" });
    return true;
  } catch (error) {
    console.warn("clientDeleteProduct: Falha via API, tentando Supabase...", error);
  }

  if (supabase) {
    // Delete sem linhas afetadas NÃO é sucesso (ex.: gerente sem RLS de
    // escrita): confere o que foi apagado antes de dizer que removeu.
    const { data, error } = await supabase
      .from("products")
      .delete()
      .eq("id", productId)
      .select("id");
    if (error) throw new Error(`Produto não removido no servidor: ${error.message}`);
    if (!data || data.length === 0) {
      throw new Error("Produto não removido: seu perfil não tem permissão ou ele já foi excluído.");
    }
    return true;
  }

  throw new Error("Produto não removido no servidor.");
}

// ----------------------------------------------------
// ATENDIMENTO/CHAT (cliente <-> loja; admin responde no painel)
// A tabela chat_messages tem RLS fechada: tudo passa pela API do backend.
// ----------------------------------------------------
export interface ChatApiMessage {
  id: string;
  conversationId: string;
  sender: "cliente" | "admin" | "sistema";
  authorLabel: string;
  customerName: string | null;
  customerEmail: string | null;
  text: string;
  lidaAdmin: boolean;
  lidaCliente: boolean;
  createdAt: string;
}

export interface AdminChatConversation {
  conversationId: string;
  customerName: string | null;
  customerEmail: string | null;
  lastMessage: string;
  lastSender: "cliente" | "admin" | "sistema";
  lastAt: string;
  unread: number;
  total: number;
}

/** Histórico da conversa do próprio cliente (id guardado no aparelho). */
export async function clientGetChatHistory(
  conversationId: string
): Promise<{ messages: ChatApiMessage[]; available: boolean }> {
  const data = await safeFetchJson(
    `/api/chat/messages?conversation_id=${encodeURIComponent(conversationId)}`
  );
  return {
    messages: Array.isArray(data?.messages) ? data.messages : [],
    available: data?.available !== false,
  };
}

/** Admin: lista de conversas com não lidas (badge do menu). */
export async function clientAdminChatList(): Promise<{
  conversations: AdminChatConversation[];
  available: boolean;
  unreadTotal: number;
}> {
  const data = await safeFetchJson("/api/admin/chat");
  return {
    conversations: Array.isArray(data?.conversations) ? data.conversations : [],
    available: data?.available !== false,
    unreadTotal: Number(data?.unreadTotal || 0),
  };
}

/** Admin: abre uma conversa (marca mensagens do cliente como lidas). */
export async function clientAdminChatConversation(
  conversationId: string
): Promise<{ messages: ChatApiMessage[]; available: boolean }> {
  const data = await safeFetchJson(
    `/api/admin/chat/${encodeURIComponent(conversationId)}`
  );
  return {
    messages: Array.isArray(data?.messages) ? data.messages : [],
    available: data?.available !== false,
  };
}

/** Admin: responde na conversa; cliente vê como "Loja" no chat dele. */
export async function clientAdminChatReply(
  conversationId: string,
  message: string
): Promise<ChatApiMessage> {
  const data = await safeFetchJson(
    `/api/admin/chat/${encodeURIComponent(conversationId)}/reply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    }
  );
  if (!data?.message?.id) throw new Error("Resposta inválida ao enviar a mensagem.");
  return data.message as ChatApiMessage;
}

/** Admin: marca a conversa como lida sem responder. */
export async function clientAdminChatMarkRead(
  conversationId: string
): Promise<void> {
  await safeFetchJson(
    `/api/admin/chat/${encodeURIComponent(conversationId)}/read`,
    { method: "POST" }
  );
}

// ----------------------------------------------------
// EQUIPE E PERFIS (só administrador; backend valida o papel)
// ----------------------------------------------------
export interface TeamProfile {
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  active: boolean;
  isSelf: boolean;
}

export interface TeamListResult {
  /** false = PERFIS.sql ainda não executado no Supabase. */
  available: boolean;
  profiles: TeamProfile[];
  createdAccount?: boolean;
}

export async function clientAdminTeamList(): Promise<TeamListResult> {
  return safeFetchJson("/api/admin/team");
}

export async function clientAdminTeamCreate(payload: {
  name: string; email: string; password: string; role: StaffRole;
}): Promise<TeamListResult> {
  return safeFetchJson("/api/admin/team", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function clientAdminTeamUpdate(
  userId: string,
  payload: { role?: StaffRole; active?: boolean; name?: string }
): Promise<TeamListResult> {
  return safeFetchJson(`/api/admin/team/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function clientAdminTeamRemove(userId: string): Promise<TeamListResult> {
  return safeFetchJson(`/api/admin/team/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

/** Avaliação gravada no servidor; erro sobe (nada de "publicada" local). */
export async function clientAddReview(
  productId: string,
  rating: number,
  comment: string
): Promise<Product> {
  const data = await safeFetchJson(
    `/api/products/${encodeURIComponent(productId)}/reviews`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating, comment }),
    }
  );
  if (!data?.id) throw new Error("Avaliação não publicada no servidor.");
  return mapProductFromDb(data);
}

// ----------------------------------------------------
// MOTOBOYS (gerente/admin gerenciam; atendente só visualiza
// sem CPF/PIX para atribuir — backend valida o papel)
// ----------------------------------------------------
export interface CourierListResult {
  /** false = MOTOBOYS.sql ainda não executado no Supabase. */
  available: boolean;
  couriers: Courier[];
}

export interface CourierPayload {
  name: string;
  phone: string;
  cpf?: string;
  plate: string;
  vehicleType: CourierVehicleType;
  pixKey?: string;
  active: boolean;
  note: string;
}

export async function clientAdminCouriersList(): Promise<CourierListResult> {
  return safeFetchJson("/api/admin/couriers");
}

export async function clientAdminCourierCreate(payload: CourierPayload): Promise<CourierListResult> {
  return safeFetchJson("/api/admin/couriers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function clientAdminCourierUpdate(
  id: string,
  payload: Partial<CourierPayload>
): Promise<CourierListResult> {
  return safeFetchJson(`/api/admin/couriers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function clientAdminCourierRemove(id: string): Promise<CourierListResult> {
  return safeFetchJson(`/api/admin/couriers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
