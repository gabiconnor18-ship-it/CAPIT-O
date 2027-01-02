/**
 * App Express da API (sem `listen`).
 *
 * Usado por:
 *  - `api/index.ts`  -> função serverless na Vercel (exporta este app);
 *  - `server.ts`     -> dev local (`npm run dev`, com Vite middleware) e
 *                       Docker/produção tradicional (`node dist/server.cjs`).
 *
 * Segurança:
 *  - Rotas protegidas exigem JWT do Supabase Auth em
 *    `Authorization: Bearer <access_token>`, validado no servidor via
 *    `supabase.auth.getUser(token)` com a service role (só servidor).
 *  - Admin = linha em `admins(user_id uuid primary key)` para o uid.
 *  - Sem SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY, rotas protegidas -> 503
 *    (fail closed). Produtos vêm só da tabela `products`: sem banco ou
 *    com a tabela vazia, a lista pública é vazia (sem seed fictício).
 *  - Total do pedido é recalculado no servidor a partir dos preços da
 *    fonte de produtos; o total enviado pelo cliente é ignorado.
 */
// env.ts precisa vir antes do dbService (ponte SUPABASE_SERVICE_ROLE_KEY ->
// SUPABASE_KEY lida na avaliação do módulo do dbService).
import {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  isSupabaseAuthConfigured,
  isMercadoPagoPixConfigured,
} from "./env.js";
import {
  createPixCharge,
  fetchPayment,
  verifyWebhookSignature,
} from "./mercadoPago.js";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import crypto from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { GoogleGenAI } from "@google/genai";
import * as db from "../src/dbService.js";
import type { Coupon, Order, Product } from "../src/types.js";

export type StaffRole = "admin" | "gerente" | "atendente";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: { id: string; email: string | null };
      isAdmin?: boolean;
      staffRole?: StaffRole | null;
      staffName?: string | null;
      adminLookupFailed?: boolean;
    }
  }
}

const app = express();
app.disable("x-powered-by");
if (process.env.VERCEL) {
  // Atrás do proxy da Vercel: req.ip correto p/ rate limit.
  app.set("trust proxy", 1);
}

// ---------------------------------------------------------------------------
// Headers básicos de segurança + limite de corpo (comprovante PIX em base64)
// ---------------------------------------------------------------------------
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  if (req.path.startsWith("/api/")) {
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("Cache-Control", "no-store");
  }
  next();
});
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));

// ---------------------------------------------------------------------------
// Cliente Supabase com service role (somente servidor; nunca expor a chave)
// ---------------------------------------------------------------------------
let supabaseAdmin: SupabaseClient | null = null;
if (isSupabaseAuthConfigured) {
  supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
} else {
  console.warn(
    "SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY ausentes: rotas protegidas responderão 503."
  );
}

// ---------------------------------------------------------------------------
// Rate limit simples em memória (por instância; na Vercel é best-effort)
// ---------------------------------------------------------------------------
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMinute: number, bucket: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = `${bucket}:${req.ip || "unknown"}`;
    const entry = rateBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
      if (rateBuckets.size > 10_000) {
        for (const [k, v] of rateBuckets) {
          if (v.resetAt <= now) rateBuckets.delete(k);
        }
      }
      return next();
    }
    entry.count += 1;
    if (entry.count > maxPerMinute) {
      return res
        .status(429)
        .json({ error: "Muitas requisições. Tente novamente em instantes." });
    }
    return next();
  };
}

// ---------------------------------------------------------------------------
// Auth: JWT do Supabase + admin via tabela `admins(user_id)`
// ---------------------------------------------------------------------------
const adminCache = new Map<string, { role: StaffRole | null; name: string | null; expiresAt: number }>();

function isMissingRoleColumn(error: any): boolean {
  const msg = String(error?.message || "").toLowerCase();
  return error?.code === "42703" || error?.code === "PGRST204" ||
    (msg.includes("column") && (msg.includes("role") || msg.includes("active") || msg.includes("name")));
}

async function lookupStaff(userId: string): Promise<{ role: StaffRole | null; name: string | null }> {
  const cached = adminCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return { role: cached.role, name: cached.name };
  let role: StaffRole | null = null;
  let name: string | null = null;
  const { data, error } = await supabaseAdmin!
    .from("admins")
    .select("user_id, role, name, active")
    .eq("user_id", userId)
    .maybeSingle();
  if (error && isMissingRoleColumn(error)) {
    // PERFIS.sql ainda não executado: quem está em admins continua
    // administrador total (comportamento anterior), sem travar a loja.
    const legacy = await supabaseAdmin!
      .from("admins").select("user_id").eq("user_id", userId).maybeSingle();
    if (legacy.error) throw legacy.error;
    role = legacy.data ? "admin" : null;
  } else if (error) {
    throw error;
  } else if (data && data.active !== false) {
    role = (["admin", "gerente", "atendente"].includes(data.role) ? data.role : "admin") as StaffRole;
    name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : null;
  }
  // Cache curto (15s): trocar papel/revogar passa a valer quase na hora.
  adminCache.set(userId, { role, name, expiresAt: Date.now() + 15_000 });
  return { role, name };
}

/** Exige usuário autenticado (JWT válido do Supabase Auth). */
async function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!supabaseAdmin) {
    return res.status(503).json({
      error: "Autenticação não configurada no servidor.",
    });
  }
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) {
    return res
      .status(401)
      .json({ error: "Token de autenticação ausente ou inválido." });
  }
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) {
      return res
        .status(401)
        .json({ error: "Sessão inválida ou expirada. Faça login novamente." });
    }
    req.authUser = { id: data.user.id, email: data.user.email ?? null };
    return next();
  } catch (err) {
    console.error("Erro ao validar token do Supabase:", err);
    return res
      .status(503)
      .json({ error: "Serviço de autenticação indisponível no momento." });
  }
}

/**
 * Resolve `req.isAdmin` sem derrubar a rota se a consulta falhar
 * (nesse caso isAdmin=false — fail closed — e requireAdmin responde 503).
 */
async function loadAdminFlag(req: Request, _res: Response, next: NextFunction) {
  req.isAdmin = false;
  req.staffRole = null;
  req.staffName = null;
  if (req.authUser && supabaseAdmin) {
    try {
      const staff = await lookupStaff(req.authUser.id);
      req.staffRole = staff.role;
      req.staffName = staff.name;
      req.isAdmin = staff.role === "admin";
    } catch (err) {
      console.error("Erro ao consultar tabela admins:", err);
      req.adminLookupFailed = true;
    }
  }
  return next();
}

/** Exige admin (usar depois de requireAuth + loadAdminFlag). */
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.adminLookupFailed) {
    return res
      .status(503)
      .json({ error: "Verificação de administrador indisponível no momento." });
  }
  if (!req.isAdmin) {
    return res
      .status(403)
      .json({ error: "Acesso restrito a administradores." });
  }
  return next();
}

const adminOnly = [requireAuth, loadAdminFlag, requireAdmin];
const authenticated = [requireAuth, loadAdminFlag];

/** Exige um dos papéis da equipe (backend valida; front só esconde menu). */
function requireRole(...roles: StaffRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.adminLookupFailed) {
      return res.status(503).json({ error: "Verificação de acesso indisponível no momento." });
    }
    if (!req.staffRole || !roles.includes(req.staffRole)) {
      return res.status(403).json({ error: "Seu perfil não tem acesso a esta área. Fale com o administrador." });
    }
    return next();
  };
}
const staffOnly = [requireAuth, loadAdminFlag, requireRole("admin", "gerente", "atendente")];
const managerOnly = [requireAuth, loadAdminFlag, requireRole("admin", "gerente")];

// ---------------------------------------------------------------------------
// Helpers de validação
// ---------------------------------------------------------------------------
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

const DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

/**
 * Data URL de imagem segura: só PNG/JPG/WebP (nada de SVG, que pode carregar
 * script), com assinatura (magic bytes) conferindo com o tipo declarado.
 */
function isSafeDataImage(value: string, maxLength: number): boolean {
  if (value.length > maxLength) return false;
  const match = DATA_IMAGE_RE.exec(value);
  if (!match) return false;
  try {
    const head = Buffer.from(match[2].slice(0, 24), "base64");
    if (match[1] === "png") {
      return head.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );
    }
    if (match[1] === "jpeg") {
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    }
    // webp: "RIFF"...."WEBP"
    return (
      head.subarray(0, 4).toString("ascii") === "RIFF" &&
      head.subarray(8, 12).toString("ascii") === "WEBP"
    );
  } catch {
    return false;
  }
}

function isValidImageRef(value: string): boolean {
  if (value.startsWith("data:")) return isSafeDataImage(value, 1_500_000);
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** CPF válido (dígitos verificadores). Retorna só os dígitos ou null. */
function validCpfDigits(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const d = value.replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
  const check = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(d[i]) * (length + 1 - i);
    const rest = (sum * 10) % 11;
    return (rest === 10 ? 0 : rest) === Number(d[length]);
  };
  return check(9) && check(10) ? d : null;
}

/**
 * CPF na nota vindo do pedido (site ou PDV). Aceita cpfOnInvoice/cpf.
 * Se pediu CPF na nota, o número precisa ser válido; sem pedir, nada é
 * guardado. CPF é dado pessoal: nunca logar o valor.
 */
function parseCpfOnInvoice(
  body: Record<string, unknown>
): { ok: true; cpfOnInvoice: boolean; cpf?: string } | { ok: false } {
  const rawCpf = body.cpf ?? body.cpfNaNota ?? body.cpf_on_invoice_number;
  const wants =
    body.cpfOnInvoice === true ||
    body.cpf_on_invoice === true ||
    body.precisaCpfNaNota === true ||
    (typeof rawCpf === "string" && rawCpf.replace(/\D/g, "").length > 0);
  if (!wants) return { ok: true, cpfOnInvoice: false };
  const cpf = validCpfDigits(rawCpf);
  if (!cpf) return { ok: false };
  return { ok: true, cpfOnInvoice: true, cpf };
}

// Opções de entrega/transportadora (fonte de verdade do servidor).
// O admin configura taxa e liga/desliga em Configurações da loja
// (store_settings.delivery_options); rótulo e exigência de endereço são
// fixos aqui para o cliente nunca inventar opção nem taxa. O rótulo é o
// que fica gravado no pedido (delivery_option) e sai na comanda.
type DeliveryOptionId =
  | "retirada" | "balcao" | "entrega_local" | "mercado_livre"
  | "shopee" | "expresso" | "transportadora";

/** Marketplace aceito mesmo com a loja fechada (entrega só na reabertura). */
const MARKETPLACE_DELIVERY_IDS: DeliveryOptionId[] = ["mercado_livre"];
const isMarketplaceDelivery = (id: DeliveryOptionId) =>
  MARKETPLACE_DELIVERY_IDS.includes(id);

interface DeliveryOptionDef {
  id: DeliveryOptionId;
  label: string;
  desc: string;
  defaultFee: number;
  requiresAddress: boolean;
}

const DELIVERY_OPTION_DEFS: DeliveryOptionDef[] = [
  { id: "retirada", label: "Retirada na Loja", desc: "Você retira na loja, sem custo de frete", defaultFee: 0, requiresAddress: false },
  { id: "balcao", label: "Balcão", desc: "Atendimento e retirada direto no balcão da loja", defaultFee: 0, requiresAddress: false },
  { id: "entrega_local", label: "Entrega Local", desc: "Entrega feita pela própria loja na região", defaultFee: 10, requiresAddress: true },
  { id: "mercado_livre", label: "Mercado Livre", desc: "Envio pelo Mercado Livre (Mercado Envios)", defaultFee: 19.9, requiresAddress: true },
  { id: "shopee", label: "Shopee", desc: "Envio pela Shopee (Shopee Xpress)", defaultFee: 19.9, requiresAddress: true },
  { id: "expresso", label: "Expresso", desc: "Envio expresso, prazo confirmado pela loja", defaultFee: 29.9, requiresAddress: true },
  { id: "transportadora", label: "Transportadora", desc: "Envio por transportadora, prazo confirmado pela loja", defaultFee: 19.9, requiresAddress: true },
];

// Rótulos antigos (pedidos já gravados / clientes antigos do front).
const LEGACY_DELIVERY_IDS: Record<string, DeliveryOptionId> = {
  Retirada: "retirada",
  Entrega: "entrega_local",
};

interface DeliveryOptionSetting { id: DeliveryOptionId; fee: number; enabled: boolean; }

const DEFAULT_DELIVERY_SETTINGS: DeliveryOptionSetting[] =
  DELIVERY_OPTION_DEFS.map(d => ({ id: d.id, fee: d.defaultFee, enabled: true }));

interface ResolvedDeliveryOption extends DeliveryOptionDef {
  fee: number;
  enabled: boolean;
}

function resolveDeliveryOptions(settings: DeliveryOptionSetting[]): ResolvedDeliveryOption[] {
  const byId = new Map(settings.map(s => [s.id, s]));
  return DELIVERY_OPTION_DEFS.map(def => {
    const s = byId.get(def.id);
    return { ...def, fee: s ? s.fee : def.defaultFee, enabled: s ? s.enabled : true };
  });
}

/** Aceita id ("mercado_livre") ou rótulo ("Mercado Livre"/legado). */
function findDeliveryOption(
  options: ResolvedDeliveryOption[],
  raw: unknown
): ResolvedDeliveryOption | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  return (
    options.find(o => o.id === value || o.label === value) ||
    options.find(o => o.id === LEGACY_DELIVERY_IDS[value]) ||
    null
  );
}

/** Valida a configuração vinda do admin ou do banco (conjunto completo). */
function parseDeliverySettings(
  raw: unknown
): { settings: DeliveryOptionSetting[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "Configuração de entrega inválida." };
  const seen = new Set<string>();
  const settings: DeliveryOptionSetting[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return { error: "Configuração de entrega inválida." };
    const def = DELIVERY_OPTION_DEFS.find(d => d.id === entry.id);
    // Configuração salva antiga pode trazer opção já removida da loja
    // (ex.: canal que o dono deixou de usar): ignora em vez de invalidar
    // tudo e ela nunca volta a ser oferecida.
    if (!def && entry.id === "ifood") continue;
    if (!def || seen.has(def.id)) {
      return { error: "Opção de entrega desconhecida ou repetida." };
    }
    seen.add(def.id);
    const fee = Number(entry.fee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 1000) {
      return { error: `Taxa inválida em ${def.label}: informe de R$ 0,00 a R$ 1.000,00.` };
    }
    if (typeof entry.enabled !== "boolean") {
      return { error: `Informe se ${def.label} fica ligada ou desligada.` };
    }
    settings.push({ id: def.id, fee: round2(fee), enabled: entry.enabled });
  }
  // Configuração antiga pode não ter opção nova: completa
  // com o padrão em vez de invalidar tudo que o admin já configurou.
  for (const def of DELIVERY_OPTION_DEFS) {
    if (!seen.has(def.id)) {
      settings.push({ id: def.id, fee: def.defaultFee, enabled: true });
    }
  }
  if (!settings.some(s => s.enabled)) {
    return { error: "Deixe pelo menos uma opção de entrega ligada." };
  }
  // Ordem fixa das definições, independente da ordem enviada.
  settings.sort(
    (a, b) =>
      DELIVERY_OPTION_DEFS.findIndex(d => d.id === a.id) -
      DELIVERY_OPTION_DEFS.findIndex(d => d.id === b.id)
  );
  return { settings };
}

const DELIVERY_OPTIONS_KEY = "delivery_options";

async function readDeliverySettings(): Promise<{
  options: ResolvedDeliveryOption[];
  available: boolean;
}> {
  if (!supabaseAdmin) {
    return { options: resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS), available: false };
  }
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings")
      .select("value")
      .eq("key", DELIVERY_OPTIONS_KEY)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return { options: resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS), available: true };
    }
    const parsed = parseDeliverySettings(
      isRecord(data.value) ? data.value.options : data.value
    );
    if ("error" in parsed) {
      console.error("store_settings.delivery_options inválido:", parsed.error);
      return { options: resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS), available: true };
    }
    return { options: resolveDeliveryOptions(parsed.settings), available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) {
      console.error("Erro ao ler store_settings.delivery_options:", err);
    }
    return { options: resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS), available: false };
  }
}

function deliveryOptionsPayload(options: ResolvedDeliveryOption[], onlyEnabled: boolean) {
  return options
    .filter(o => !onlyEnabled || o.enabled)
    .map(o => ({
      id: o.id,
      label: o.label,
      desc: o.desc,
      fee: o.fee,
      enabled: o.enabled,
      requiresAddress: o.requiresAddress,
      marketplace: isMarketplaceDelivery(o.id),
    }));
}

const nowStamp = () =>
  new Date().toISOString().replace("T", " ").substring(0, 16);

// Gemini (chat de suporte) — inicialização preguiçosa, só se houver chave.
let aiClient: GoogleGenAI | null = null;
if (process.env.GEMINI_API_KEY) {
  try {
    aiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  } catch (error) {
    console.error("Falha ao inicializar o cliente Gemini:", error);
  }
}

// ---------------------------------------------------------------------------
// HEALTH (público; mínimo — sem flags de configuração. O front descobre o
// PIX por /api/payments/config, não por aqui.)
// ---------------------------------------------------------------------------
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// ---------------------------------------------------------------------------
// PRODUTOS — GET público; escrita só admin
// ---------------------------------------------------------------------------
app.get("/api/products", rateLimit(120, "products"), async (_req, res) => {
  try {
    // Só o banco: tabela vazia/sem Supabase = lista vazia honesta.
    const products = await db.getProducts();
    res.json(products);
  } catch (error) {
    console.error("Erro ao listar produtos:", error);
    res.status(500).json({ error: "Erro ao listar produtos." });
  }
});

const PRODUCT_STRING_FIELDS = [
  "name",
  "description",
  "brand",
  "category",
  "code",
] as const;

/** Whitelist + validação dos campos de produto vindos do cliente. */
function parseProductFields(
  body: unknown,
  partial: boolean
): { fields: Partial<Product> } | { error: string } {
  if (!isRecord(body)) return { error: "Corpo da requisição inválido." };
  const fields: Partial<Product> = {};

  for (const field of PRODUCT_STRING_FIELDS) {
    if (body[field] !== undefined) {
      const max = field === "description" ? 2000 : 200;
      // Código/SKU é opcional no cadastro: em branco, o servidor gera um.
      if (field === "code" && typeof body[field] === "string" && !body[field].trim()) {
        continue;
      }
      const value =
        field === "description" || field === "brand"
          ? typeof body[field] === "string" && body[field].length <= max
            ? (body[field] as string)
            : null
          : cleanString(body[field], max);
      if (value === null) return { error: `Campo inválido: ${field}.` };
      fields[field] = value;
    } else if (!partial && (field === "name" || field === "category")) {
      return { error: `Campos obrigatórios ausentes: name, price ou category.` };
    }
  }

  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) {
      return { error: "Preço inválido." };
    }
    fields.price = round2(price);
  } else if (!partial) {
    return { error: "Campos obrigatórios ausentes: name, price ou category." };
  }

  if (body.promoPrice !== undefined) {
    if (body.promoPrice === null) {
      // null explícito p/ o mapper gravar promo_price = NULL (limpar promoção).
      (fields as Record<string, unknown>).promoPrice = null;
    } else {
      const promo = Number(body.promoPrice);
      if (!Number.isFinite(promo) || promo <= 0 || promo > 1_000_000) {
        return { error: "Preço promocional inválido." };
      }
      fields.promoPrice = round2(promo);
    }
  }
  if (
    fields.promoPrice !== undefined &&
    fields.price !== undefined &&
    fields.promoPrice >= fields.price
  ) {
    return { error: "Preço promocional deve ser menor que o preço." };
  }

  if (body.stock !== undefined) {
    const stock = Number(body.stock);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
      return { error: "Estoque inválido." };
    }
    fields.stock = stock;
  }

  if (body.image !== undefined) {
    // Imagem é opcional: string vazia = sem foto (não recusa o cadastro).
    if (typeof body.image !== "string" || (body.image.trim() && !isValidImageRef(body.image.trim()))) {
      return { error: "Imagem inválida." };
    }
    fields.image = body.image.trim();
  }

  if (body.relatedProducts !== undefined) {
    if (
      !Array.isArray(body.relatedProducts) ||
      body.relatedProducts.length > 50 ||
      !body.relatedProducts.every((id) => typeof id === "string" && id.length <= 100)
    ) {
      return { error: "relatedProducts inválido." };
    }
    fields.relatedProducts = body.relatedProducts as string[];
  }

  if (partial && Object.keys(fields).length === 0) {
    return { error: "Nenhum campo válido para atualizar." };
  }
  return { fields };
}

app.post("/api/products", rateLimit(30, "admin-products"), ...managerOnly, async (req, res) => {
  const parsed = parseProductFields(req.body, false);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  const newProduct: Product = {
    id: `prod-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    name: parsed.fields.name!,
    description: parsed.fields.description || "",
    brand: parsed.fields.brand || "",
    price: parsed.fields.price!,
    promoPrice: parsed.fields.promoPrice ?? undefined,
    rating: 5.0,
    stock: parsed.fields.stock ?? 0,
    category: parsed.fields.category!,
    // Sem código informado, gera um SKU único para não travar o cadastro.
    code: parsed.fields.code || `SKU-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    image:
      parsed.fields.image ||
      "https://images.unsplash.com/photo-1513542789411-b6a5d4f31634?w=500",
    reviews: [],
    relatedProducts: parsed.fields.relatedProducts || [],
  };
  try {
    // adminOnly garante supabaseAdmin configurado: grava direto (sem o
    // fallback silencioso p/ arquivo local do dbService).
    const { data, error } = await supabaseAdmin!
      .from("products")
      .insert([db.mapProductToDb(newProduct)])
      .select()
      .single();
    if (error) throw error;
    return res.status(201).json(db.mapProductFromDb(data));
  } catch (error: any) {
    if (error?.code === "23505") {
      return res
        .status(409)
        .json({ error: "Já existe um produto com este código." });
    }
    console.error("Erro ao criar produto:", error);
    return res.status(500).json({ error: "Erro ao criar produto." });
  }
});

app.put("/api/products/:id", rateLimit(60, "admin-products"), ...managerOnly, async (req, res) => {
  const parsed = parseProductFields(req.body, true);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const { data, error } = await supabaseAdmin!
      .from("products")
      .update(db.mapProductToDbPartial(parsed.fields))
      .eq("id", req.params.id)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Produto não encontrado." });
    return res.json(db.mapProductFromDb(data));
  } catch (error) {
    console.error("Erro ao atualizar produto:", error);
    return res.status(500).json({ error: "Erro ao atualizar produto." });
  }
});

app.delete("/api/products/:id", rateLimit(30, "admin-products"), ...managerOnly, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin!
      .from("products")
      .delete()
      .eq("id", req.params.id)
      .select();
    if (error) throw error;
    if (!data || data.length === 0) {
      return res.status(404).json({ error: "Produto não encontrado." });
    }
    return res.json({ success: true, message: "Produto removido com sucesso." });
  } catch (error) {
    console.error("Erro ao remover produto:", error);
    return res.status(500).json({ error: "Erro ao remover produto." });
  }
});


// Avaliação de produto: cliente logado, gravada no banco de verdade
// (nada de "publicada" só na tela). Nome vem do perfil/token, não do corpo.
app.post(
  "/api/products/:id/reviews",
  rateLimit(10, "product-review"),
  ...authenticated,
  async (req, res) => {
    const rating = Number(req.body?.rating);
    const comment = cleanString(req.body?.comment, 500);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || !comment) {
      return res.status(400).json({
        error: "Avaliação inválida: escolha de 1 a 5 estrelas e escreva um comentário curto.",
      });
    }
    try {
      const { data: product, error: readError } = await supabaseAdmin!
        .from("products")
        .select("id, reviews, is_active")
        .eq("id", req.params.id)
        .maybeSingle();
      if (readError) throw readError;
      if (!product || product.is_active === false) {
        return res.status(404).json({ error: "Produto não encontrado." });
      }
      let userName = "Cliente";
      const { data: profile } = await supabaseAdmin!
        .from("customers")
        .select("name")
        .eq("id", req.authUser!.id)
        .maybeSingle();
      userName = cleanString(profile?.name, 80) || userName;
      const reviews = Array.isArray(product.reviews) ? product.reviews : [];
      const review = {
        id: `rev-${crypto.randomUUID()}`,
        userName,
        rating,
        comment,
        date: new Date().toISOString().split("T")[0],
      };
      const updatedReviews = [review, ...reviews].slice(0, 200);
      const avgRating = Number(
        (
          updatedReviews.reduce(
            (sum: number, r: any) => sum + (Number(r?.rating) || 0),
            0
          ) / updatedReviews.length
        ).toFixed(1)
      );
      const { data, error } = await supabaseAdmin!
        .from("products")
        .update({ reviews: updatedReviews, rating: avgRating })
        .eq("id", req.params.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "Produto não encontrado." });
      return res.status(201).json(db.mapProductFromDb(data));
    } catch (error) {
      console.error("Erro ao publicar avaliação:", error);
      return res.status(500).json({ error: "Erro ao publicar avaliação." });
    }
  }
);

// ---------------------------------------------------------------------------
// PAGAMENTOS — config pública (só diz se o PIX está ativo; nenhuma chave)
// ---------------------------------------------------------------------------
app.get("/api/payments/config", (_req, res) => {
  res.json({
    pixEnabled: isMercadoPagoPixConfigured,
    provider: isMercadoPagoPixConfigured ? "mercado_pago" : null,
    onDeliveryEnabled: true,
  });
});

// ---------------------------------------------------------------------------
// CONFIGURAÇÕES DA LOJA — tabela `store_settings` (chave-valor jsonb) com
// RLS fechada: só este backend (service_role) lê/escreve. Leitura pública
// expõe somente o que é exibido ao cliente; escrita é adminOnly.
//
// Hoje a única configuração é a faixa de frete do cabeçalho
// ("Retirada sem custo de frete • Entrega local R$ 10,00 • ..."), que o
// dono mandou REMOVER por padrão: sem tabela, sem linha ou com enabled
// false, a faixa fica escondida. O admin liga/desliga e edita os textos
// no painel; os VALORES vêm sempre de SHIPPING_BY_DELIVERY (o frete real
// do checkout), então a faixa nunca anuncia valor diferente do cobrado.
// ---------------------------------------------------------------------------
const SHIPPING_BANNER_KEY = "shipping_banner";
const SHIPPING_BANNER_TEXT_MAX = 80;

interface ShippingBannerSettings {
  enabled: boolean;
  pickupText: string;
  localDeliveryText: string;
  carrierText: string;
}

const DEFAULT_SHIPPING_BANNER: ShippingBannerSettings = {
  enabled: false,
  pickupText: "Retirada sem custo de frete",
  localDeliveryText: "Entrega local",
  carrierText: "Transportadora",
};

const fmtBRLServer = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function shippingBannerPayload(
  settings: ShippingBannerSettings,
  deliveryOptions: ResolvedDeliveryOption[] = resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS)
) {
  const feeOf = (id: DeliveryOptionId) =>
    deliveryOptions.find(o => o.id === id)?.fee ?? 0;
  const shipping = {
    pickup: feeOf("retirada"),
    localDelivery: feeOf("entrega_local"),
    carrier: feeOf("transportadora"),
  };
  return {
    ...settings,
    shipping,
    // Texto pronto da faixa; null = não exibir nada ao cliente.
    text: settings.enabled
      ? `${settings.pickupText} • ${settings.localDeliveryText} ${fmtBRLServer(shipping.localDelivery)} • ${settings.carrierText} ${fmtBRLServer(shipping.carrier)}`
      : null,
  };
}

/** Valida/normaliza a configuração vinda do admin ou do banco. */
function parseShippingBanner(
  raw: unknown
): { settings: ShippingBannerSettings } | { error: string } {
  if (!isRecord(raw)) return { error: "Configuração da faixa inválida." };
  if (typeof raw.enabled !== "boolean") {
    return { error: "Informe se a faixa de frete fica ligada ou desligada." };
  }
  const texts: Record<string, string> = {};
  for (const field of ["pickupText", "localDeliveryText", "carrierText"] as const) {
    const value = cleanString(raw[field], SHIPPING_BANNER_TEXT_MAX);
    // Sem HTML/controle: é texto puro exibido no cabeçalho.
    if (!value || /[<>\u0000-\u001f\u007f]/.test(value)) {
      return {
        error: `Texto inválido em ${field} (1 a ${SHIPPING_BANNER_TEXT_MAX} caracteres, sem HTML).`,
      };
    }
    texts[field] = value;
  }
  return {
    settings: {
      enabled: raw.enabled,
      pickupText: texts.pickupText,
      localDeliveryText: texts.localDeliveryText,
      carrierText: texts.carrierText,
    },
  };
}

/** Tabela ainda não criada (STORE_SETTINGS.sql não executado)? */
function isMissingStoreSettingsTable(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return Boolean(
    e &&
      (e.code === "42P01" ||
        e.code === "PGRST205" ||
        /store_settings/.test(String(e.message || "")) &&
          /(does not exist|not find|schema cache)/i.test(String(e.message || "")))
  );
}

/**
 * Lê a faixa do banco. Sem Supabase, sem tabela ou sem linha =
 * padrão desligado (faixa escondida), com available indicando se a
 * tabela respondeu (o admin usa isso para avisar que falta o SQL).
 */
async function readShippingBanner(): Promise<{
  settings: ShippingBannerSettings;
  available: boolean;
}> {
  if (!supabaseAdmin) return { settings: DEFAULT_SHIPPING_BANNER, available: false };
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings")
      .select("value")
      .eq("key", SHIPPING_BANNER_KEY)
      .maybeSingle();
    if (error) throw error;
    if (!data) return { settings: DEFAULT_SHIPPING_BANNER, available: true };
    const parsed = parseShippingBanner(data.value);
    // Valor gravado inválido não quebra a loja: volta ao padrão desligado.
    if ("error" in parsed) {
      console.error("store_settings.shipping_banner inválido:", parsed.error);
      return { settings: DEFAULT_SHIPPING_BANNER, available: true };
    }
    return { settings: parsed.settings, available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) {
      console.error("Erro ao ler store_settings:", err);
    }
    return { settings: DEFAULT_SHIPPING_BANNER, available: false };
  }
}

// ---------------------------------------------------------------------------
// WhatsApp oficial da loja (store_settings.whatsapp_number).
// Padrão no código: 5511963793101 (informado pelo Gleison em 2026-12-29).
// Sem tabela ou sem linha, a loja usa o padrão. O admin pode TROCAR o
// número ou REMOVER (valor null gravado): removido = botão/link some.
// ---------------------------------------------------------------------------
const WHATSAPP_NUMBER_KEY = "whatsapp_number";
const DEFAULT_WHATSAPP_NUMBER = "5511963793101";

/** Valida/normaliza número brasileiro. Vazio/null = remover. */
function parseWhatsappNumber(
  raw: unknown
): { number: string | null } | { error: string } {
  if (raw === null || raw === undefined) return { number: null };
  if (typeof raw !== "string") return { error: "Número de WhatsApp inválido." };
  const digits = raw.replace(/\D/g, "");
  if (!digits) return { number: null };
  const national =
    digits.startsWith("55") && (digits.length === 12 || digits.length === 13)
      ? digits.slice(2)
      : digits;
  if (national.length !== 10 && national.length !== 11) {
    return { error: "Informe o WhatsApp com DDD + 8 ou 9 dígitos (ex.: 11 96379-3101), ou deixe vazio para remover." };
  }
  const ddd = Number(national.slice(0, 2));
  const subscriber = national.slice(2);
  if (ddd < 11 || ddd > 99 || (subscriber.length === 9 && !subscriber.startsWith("9"))) {
    return { error: "Número de WhatsApp inválido: confira o DDD e o número." };
  }
  return { number: `55${national}` };
}

function formatWhatsappDisplay(number: string): string {
  const national = number.startsWith("55") ? number.slice(2) : number;
  const ddd = national.slice(0, 2);
  const subscriber = national.slice(2);
  const cut = subscriber.length - 4;
  return `(${ddd}) ${subscriber.slice(0, cut)}-${subscriber.slice(cut)}`;
}

async function readWhatsappNumber(): Promise<{
  number: string | null;
  available: boolean;
  isDefault: boolean;
}> {
  if (!supabaseAdmin) {
    return { number: DEFAULT_WHATSAPP_NUMBER, available: false, isDefault: true };
  }
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings")
      .select("value")
      .eq("key", WHATSAPP_NUMBER_KEY)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return { number: DEFAULT_WHATSAPP_NUMBER, available: true, isDefault: true };
    }
    const raw = isRecord(data.value) ? data.value.number : data.value;
    const parsed = parseWhatsappNumber(raw);
    if ("error" in parsed) {
      console.error("store_settings.whatsapp_number inválido:", parsed.error);
      return { number: DEFAULT_WHATSAPP_NUMBER, available: true, isDefault: true };
    }
    return { number: parsed.number, available: true, isDefault: false };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) {
      console.error("Erro ao ler store_settings.whatsapp_number:", err);
    }
    return { number: DEFAULT_WHATSAPP_NUMBER, available: false, isDefault: true };
  }
}

function whatsappPayload(w: { number: string | null; isDefault: boolean }) {
  return {
    whatsappNumber: w.number,
    whatsappDisplay: w.number ? formatWhatsappDisplay(w.number) : null,
    whatsappIsDefault: w.isDefault,
  };
}


// ---------------------------------------------------------------------------
// Impressora de cupons (store_settings.printer_settings) — só admin.
// A impressora em si é escolhida na janela de impressão do navegador;
// aqui ficam papel, cópias, automático, nome da loja e rodapé do cupom.
// ---------------------------------------------------------------------------
const PRINTER_SETTINGS_KEY = "printer_settings";
const PRINTER_FOOTER_MAX = 120;

interface PrinterSettings {
  paperSize: "58mm" | "80mm" | "A4";
  copies: number;
  autoPrintManualOrder: boolean;
  autoPrintComandas: boolean;
  printMode: "comanda" | "cupom" | "ambos";
  showStoreName: boolean;
  footerText: string;
}

const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  paperSize: "80mm",
  copies: 1,
  autoPrintManualOrder: false,
  autoPrintComandas: false,
  printMode: "ambos",
  showStoreName: true,
  footerText: "Obrigado pela preferência!",
};

function parsePrinterSettings(
  raw: unknown
): { settings: PrinterSettings } | { error: string } {
  if (!isRecord(raw)) return { error: "Configuração da impressora inválida." };
  if (raw.paperSize !== "58mm" && raw.paperSize !== "80mm" && raw.paperSize !== "A4") {
    return { error: "Tamanho do papel inválido: escolha 58mm, 80mm ou A4." };
  }
  const copies = Number(raw.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 3) {
    return { error: "Número de cópias inválido: escolha de 1 a 3." };
  }
  if (typeof raw.autoPrintManualOrder !== "boolean" || typeof raw.showStoreName !== "boolean") {
    return { error: "Informe sim ou não para impressão automática e nome da loja no cupom." };
  }
  const autoPrintComandas = raw.autoPrintComandas === undefined
    ? raw.autoPrintManualOrder
    : raw.autoPrintComandas;
  if (typeof autoPrintComandas !== "boolean") {
    return { error: "Informe sim ou não para imprimir comandas automaticamente." };
  }
  const printMode = raw.printMode === undefined ? "ambos" : raw.printMode;
  if (printMode !== "comanda" && printMode !== "cupom" && printMode !== "ambos") {
    return { error: "Escolha imprimir comanda, cupom ou os dois." };
  }
  const footerText = typeof raw.footerText === "string" ? cleanString(raw.footerText, PRINTER_FOOTER_MAX) : "";
  if (/[<>\u0000-\u001f\u007f]/.test(footerText)) {
    return { error: `Rodapé do cupom inválido (até ${PRINTER_FOOTER_MAX} caracteres, sem HTML).` };
  }
  return {
    settings: {
      paperSize: raw.paperSize,
      copies,
      autoPrintManualOrder: raw.autoPrintManualOrder,
      autoPrintComandas,
      printMode,
      showStoreName: raw.showStoreName,
      footerText,
    },
  };
}

async function readPrinterSettings(): Promise<{ settings: PrinterSettings; available: boolean }> {
  if (!supabaseAdmin) return { settings: DEFAULT_PRINTER_SETTINGS, available: false };
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings")
      .select("value")
      .eq("key", PRINTER_SETTINGS_KEY)
      .maybeSingle();
    if (error) throw error;
    if (!data) return { settings: DEFAULT_PRINTER_SETTINGS, available: true };
    const parsed = parsePrinterSettings(data.value);
    if ("error" in parsed) {
      console.error("store_settings.printer_settings inválido:", parsed.error);
      return { settings: DEFAULT_PRINTER_SETTINGS, available: true };
    }
    return { settings: parsed.settings, available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) {
      console.error("Erro ao ler store_settings.printer_settings:", err);
    }
    return { settings: DEFAULT_PRINTER_SETTINGS, available: false };
  }
}


// ---------------------------------------------------------------------------
// Conta de recebimento (store_settings.receiving_account) — PIX manual.
// O cliente paga direto na chave PIX do dono e envia o comprovante; a
// equipe confere e confirma no PDV (fluxo manual já existente). É
// DIFERENTE do PIX automático do Mercado Pago (QR + webhook), que
// continua dependendo das variáveis do servidor. Público só enxerga a
// chave/recebedor/banco quando ligado; agência/conta NUNCA vão ao
// público, só ao administrador. Nunca pedir/guardar senha de banco.
// ---------------------------------------------------------------------------
const RECEIVING_ACCOUNT_KEY = "receiving_account";

interface ReceivingAccount {
  enabled: boolean;
  pixKeyType: "cpf" | "cnpj" | "email" | "telefone" | "aleatoria";
  pixKey: string;
  receiverName: string;
  bankName: string;
  agency: string;
  account: string;
  accountType: "corrente" | "poupanca" | "";
}

const DEFAULT_RECEIVING_ACCOUNT: ReceivingAccount = {
  enabled: false, pixKeyType: "aleatoria", pixKey: "", receiverName: "",
  bankName: "", agency: "", account: "", accountType: "",
};

function validCnpjDigits(value: string): string | null {
  const d = value.replace(/\D/g, "");
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return null;
  const check = (length: number) => {
    let sum = 0; let weight = length - 7;
    for (let i = 0; i < length; i++) { sum += Number(d[i]) * weight--; if (weight < 2) weight = 9; }
    const rest = sum % 11;
    return (rest < 2 ? 0 : 11 - rest) === Number(d[length]);
  };
  return check(12) && check(13) ? d : null;
}

function parseReceivingAccount(raw: unknown): { account: ReceivingAccount } | { error: string } {
  if (!isRecord(raw)) return { error: "Conta de recebimento inválida." };
  const types = ["cpf", "cnpj", "email", "telefone", "aleatoria"];
  const pixKeyType = typeof raw.pixKeyType === "string" ? raw.pixKeyType : "";
  if (!types.includes(pixKeyType)) return { error: "Tipo de chave PIX inválido." };
  const enabled = raw.enabled === true;
  let pixKey = typeof raw.pixKey === "string" ? raw.pixKey.trim().slice(0, 140) : "";
  if (enabled || pixKey) {
    if (pixKeyType === "cpf") {
      const d = validCpfDigits(pixKey);
      if (!d) return { error: "Chave PIX CPF inválida: confira os 11 dígitos." };
      pixKey = d;
    } else if (pixKeyType === "cnpj") {
      const d = validCnpjDigits(pixKey);
      if (!d) return { error: "Chave PIX CNPJ inválida: confira os 14 dígitos." };
      pixKey = d;
    } else if (pixKeyType === "email") {
      pixKey = pixKey.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(pixKey)) return { error: "Chave PIX e-mail inválida." };
    } else if (pixKeyType === "telefone") {
      const parsed = parseWhatsappNumber(pixKey);
      if ("error" in parsed || !parsed.number) return { error: "Chave PIX telefone inválida: informe DDD + número." };
      pixKey = `+${parsed.number}`;
    } else if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(pixKey)) {
      return { error: "Chave PIX aleatória inválida: cole a chave completa do banco (formato com hífens)." };
    }
  }
  const receiverName = cleanString(raw.receiverName, 120) || "";
  const bankName = cleanString(raw.bankName, 80) || "";
  const agency = (typeof raw.agency === "string" ? raw.agency.replace(/[^\d-]/g, "").slice(0, 12) : "");
  const account = (typeof raw.account === "string" ? raw.account.replace(/[^\d-]/g, "").slice(0, 20) : "");
  const accountType = raw.accountType === "corrente" || raw.accountType === "poupanca" ? raw.accountType : "";
  if (enabled && !receiverName) return { error: "Informe o nome do recebedor da chave PIX." };
  if (/[<>]/.test(receiverName + bankName)) return { error: "Nome do recebedor/banco inválido." };
  return { account: { enabled, pixKeyType: pixKeyType as ReceivingAccount["pixKeyType"], pixKey, receiverName, bankName, agency, account, accountType } };
}

async function readReceivingAccount(): Promise<{ account: ReceivingAccount; available: boolean }> {
  if (!supabaseAdmin) return { account: DEFAULT_RECEIVING_ACCOUNT, available: false };
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings").select("value").eq("key", RECEIVING_ACCOUNT_KEY).maybeSingle();
    if (error) throw error;
    if (!data) return { account: DEFAULT_RECEIVING_ACCOUNT, available: true };
    const parsed = parseReceivingAccount(data.value);
    if ("error" in parsed) {
      console.error("store_settings.receiving_account inválido:", parsed.error);
      return { account: DEFAULT_RECEIVING_ACCOUNT, available: true };
    }
    return { account: parsed.account, available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) console.error("Erro ao ler receiving_account:", err);
    return { account: DEFAULT_RECEIVING_ACCOUNT, available: false };
  }
}

/** Público: só o necessário para pagar (nunca agência/conta). */
function receivingPixPublic(a: ReceivingAccount) {
  if (!a.enabled || !a.pixKey) return null;
  return { pixKeyType: a.pixKeyType, pixKey: a.pixKey, receiverName: a.receiverName, bankName: a.bankName };
}

// ---------------------------------------------------------------------------
// Aviso de funcionamento/feriado (store_settings.holiday_notice).
// Padrão no código (escolha do Gleison em 2026-12-30): loja fechada
// 31/12 e 01/01, aviso some sozinho após 01/01/2027 (meia-noite de
// 02/01 em America/Sao_Paulo). Admin pode editar texto, validade ou
// desligar; linha salva no banco substitui o padrão. Só aviso: NÃO
// bloqueia pedidos.
// ---------------------------------------------------------------------------
const HOLIDAY_NOTICE_KEY = "holiday_notice";
const HOLIDAY_NOTICE_TEXT_MAX = 220;

interface HolidayNotice {
  enabled: boolean;
  text: string;
  expiresAt: string | null;
}

const DEFAULT_HOLIDAY_NOTICE: HolidayNotice = {
  enabled: true,
  text: "Funcionamento de Ano Novo: 31/12 e 01/01 estaremos fechados. Voltamos no próximo dia útil. Feliz Ano Novo!",
  expiresAt: "2027-01-02T03:00:00.000Z",
};

function parseHolidayNotice(raw: unknown): { notice: HolidayNotice } | { error: string } {
  if (!isRecord(raw)) return { error: "Aviso de funcionamento inválido." };
  if (typeof raw.enabled !== "boolean") {
    return { error: "Informe se o aviso de funcionamento fica ligado ou desligado." };
  }
  const text = cleanString(raw.text, HOLIDAY_NOTICE_TEXT_MAX);
  if (raw.enabled && (!text || /[<>\u0000-\u001f\u007f]/.test(text))) {
    return { error: `Texto do aviso inválido (1 a ${HOLIDAY_NOTICE_TEXT_MAX} caracteres, sem HTML).` };
  }
  let expiresAt: string | null = null;
  if (raw.expiresAt !== null && raw.expiresAt !== undefined && raw.expiresAt !== "") {
    if (typeof raw.expiresAt !== "string") return { error: "Validade do aviso inválida." };
    const parsed = new Date(raw.expiresAt);
    if (Number.isNaN(parsed.getTime())) return { error: "Validade do aviso inválida." };
    expiresAt = parsed.toISOString();
  }
  return { notice: { enabled: raw.enabled, text: text || DEFAULT_HOLIDAY_NOTICE.text, expiresAt } };
}

async function readHolidayNotice(): Promise<{ notice: HolidayNotice; available: boolean }> {
  if (!supabaseAdmin) return { notice: DEFAULT_HOLIDAY_NOTICE, available: false };
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings").select("value").eq("key", HOLIDAY_NOTICE_KEY).maybeSingle();
    if (error) throw error;
    if (!data) return { notice: DEFAULT_HOLIDAY_NOTICE, available: true };
    const parsed = parseHolidayNotice(data.value);
    if ("error" in parsed) {
      console.error("store_settings.holiday_notice inválido:", parsed.error);
      return { notice: DEFAULT_HOLIDAY_NOTICE, available: true };
    }
    return { notice: parsed.notice, available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) console.error("Erro ao ler holiday_notice:", err);
    return { notice: DEFAULT_HOLIDAY_NOTICE, available: false };
  }
}

/** Público: só quando ligado e dentro da validade; senão null. */
function holidayNoticePublic(n: HolidayNotice) {
  if (!n.enabled || !n.text) return null;
  if (n.expiresAt && Date.now() >= new Date(n.expiresAt).getTime()) return null;
  return { text: n.text, expiresAt: n.expiresAt };
}

// ---------------------------------------------------------------------------
// Loja aberta/fechada (store_settings.store_status) — interruptor do admin.
// Padrão: ABERTA. Fechada: checkout direto do site é recusado no servidor;
// Mercado Livre continua aceito, com separação/entrega só quando
// a loja reabrir (flag marketplaceHold no pedido). Pedido manual da equipe
// no PDV continua funcionando (equipe decide). Sem SQL novo.
// ---------------------------------------------------------------------------
const STORE_STATUS_KEY = "store_status";
const STORE_CLOSED_MESSAGE_MAX = 220;
const DEFAULT_CLOSED_MESSAGE =
  "Estamos fechados no momento. Pedidos pelo Mercado Livre são aceitos e entregues quando a loja reabrir.";

interface StoreStatus { open: boolean; closedMessage: string; }
const DEFAULT_STORE_STATUS: StoreStatus = { open: true, closedMessage: DEFAULT_CLOSED_MESSAGE };

function parseStoreStatus(raw: unknown): { status: StoreStatus } | { error: string } {
  if (!isRecord(raw)) return { error: "Status da loja inválido." };
  if (typeof raw.open !== "boolean") {
    return { error: "Informe se a loja fica aberta ou fechada." };
  }
  const savedMessage =
    cleanString(raw.closedMessage, STORE_CLOSED_MESSAGE_MAX) || DEFAULT_CLOSED_MESSAGE;
  // Mensagem salva antiga citando canal removido volta ao padrão atual,
  // para o cliente nunca ver opção que a loja não usa mais.
  const closedMessage = /ifood/i.test(savedMessage)
    ? DEFAULT_CLOSED_MESSAGE
    : savedMessage;
  if (/[<>\u0000-]/.test(closedMessage)) {
    return { error: `Mensagem de loja fechada inválida (até ${STORE_CLOSED_MESSAGE_MAX} caracteres, sem HTML).` };
  }
  return { status: { open: raw.open, closedMessage } };
}

async function readStoreStatus(): Promise<{ status: StoreStatus; available: boolean }> {
  if (!supabaseAdmin) return { status: DEFAULT_STORE_STATUS, available: false };
  try {
    const { data, error } = await supabaseAdmin
      .from("store_settings").select("value").eq("key", STORE_STATUS_KEY).maybeSingle();
    if (error) throw error;
    if (!data) return { status: DEFAULT_STORE_STATUS, available: true };
    const parsed = parseStoreStatus(data.value);
    if ("error" in parsed) {
      console.error("store_settings.store_status inválido:", parsed.error);
      return { status: DEFAULT_STORE_STATUS, available: true };
    }
    return { status: parsed.status, available: true };
  } catch (err) {
    if (!isMissingStoreSettingsTable(err)) console.error("Erro ao ler store_status:", err);
    return { status: DEFAULT_STORE_STATUS, available: false };
  }
}

// Público: só o que é exibido (faixa desligada = text null; WhatsApp
// removido = whatsappNumber null e o botão/link some da loja).
app.get("/api/store-settings", rateLimit(60, "store-settings"), async (_req, res) => {
  const [{ settings, available }, whatsapp, delivery, receiving, holiday, storeStatus] = await Promise.all([
    readShippingBanner(),
    readWhatsappNumber(),
    readDeliverySettings(),
    readReceivingAccount(),
    readHolidayNotice(),
    readStoreStatus(),
  ]);
  return res.json({
    storeStatus: storeStatus.status,
    holidayNotice: holidayNoticePublic(holiday.notice),
    receivingPix: receivingPixPublic(receiving.account),
    shippingBanner: shippingBannerPayload(settings, delivery.options),
    // Cliente só enxerga opção ligada, com a taxa que será cobrada.
    deliveryOptions: deliveryOptionsPayload(delivery.options, true),
    ...whatsappPayload(whatsapp),
    available: available && whatsapp.available && delivery.available,
  });
});

// Admin: configuração completa para o painel de Configurações da loja.
app.get("/api/admin/store-settings", ...staffOnly, rateLimit(60, "admin-store-settings"), async (req, res) => {
  const [{ settings, available }, whatsapp, printer, delivery, receiving, holiday, storeStatus] = await Promise.all([
    readShippingBanner(),
    readWhatsappNumber(),
    readPrinterSettings(),
    readDeliverySettings(),
    readReceivingAccount(),
    readHolidayNotice(),
    readStoreStatus(),
  ]);
  return res.json({
    storeStatus: storeStatus.status,
    holidayNotice: holiday.notice,
    // Dados bancários completos só para o administrador.
    receivingAccount: req.staffRole === "admin" ? receiving.account : null,
    receivingPix: receivingPixPublic(receiving.account),
    shippingBanner: shippingBannerPayload(settings, delivery.options),
    deliveryOptions: deliveryOptionsPayload(delivery.options, false),
    ...whatsappPayload(whatsapp),
    printerSettings: printer.settings,
    available: available && whatsapp.available && printer.available && delivery.available,
  });
});

app.put("/api/admin/store-settings", ...adminOnly, rateLimit(30, "admin-store-settings"), async (req, res) => {
  const body = isRecord(req.body) ? req.body : {};
  const hasBanner = body.shippingBanner !== undefined || body.enabled !== undefined;
  const hasWhatsapp = body.whatsappNumber !== undefined;
  const hasPrinter = body.printerSettings !== undefined;
  const hasDelivery = body.deliveryOptions !== undefined;
  const hasReceiving = body.receivingAccount !== undefined;
  const hasHoliday = body.holidayNotice !== undefined;
  const hasStoreStatus = body.storeStatus !== undefined;
  if (!hasBanner && !hasWhatsapp && !hasPrinter && !hasDelivery && !hasReceiving && !hasHoliday && !hasStoreStatus) {
    return res.status(400).json({ error: "Nada para salvar nas configurações da loja." });
  }
  const parsedBanner = hasBanner
    ? parseShippingBanner(body.shippingBanner ?? body)
    : null;
  if (parsedBanner && "error" in parsedBanner) {
    return res.status(400).json({ error: parsedBanner.error });
  }
  const parsedWhatsapp = hasWhatsapp
    ? parseWhatsappNumber(body.whatsappNumber)
    : null;
  if (parsedWhatsapp && "error" in parsedWhatsapp) {
    return res.status(400).json({ error: parsedWhatsapp.error });
  }
  const parsedPrinter = hasPrinter ? parsePrinterSettings(body.printerSettings) : null;
  if (parsedPrinter && "error" in parsedPrinter) {
    return res.status(400).json({ error: parsedPrinter.error });
  }
  const parsedReceiving = hasReceiving ? parseReceivingAccount(body.receivingAccount) : null;
  if (parsedReceiving && "error" in parsedReceiving) {
    return res.status(400).json({ error: parsedReceiving.error });
  }
  const parsedHoliday = hasHoliday ? parseHolidayNotice(body.holidayNotice) : null;
  if (parsedHoliday && "error" in parsedHoliday) {
    return res.status(400).json({ error: parsedHoliday.error });
  }
  const parsedStoreStatus = hasStoreStatus ? parseStoreStatus(body.storeStatus) : null;
  if (parsedStoreStatus && "error" in parsedStoreStatus) {
    return res.status(400).json({ error: parsedStoreStatus.error });
  }
  const parsedDelivery = hasDelivery ? parseDeliverySettings(body.deliveryOptions) : null;
  if (parsedDelivery && "error" in parsedDelivery) {
    return res.status(400).json({ error: parsedDelivery.error });
  }
  try {
    const now = new Date().toISOString();
    const rows: Array<Record<string, unknown>> = [];
    if (parsedBanner && "settings" in parsedBanner) {
      rows.push({
        key: SHIPPING_BANNER_KEY,
        value: parsedBanner.settings,
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedWhatsapp && "number" in parsedWhatsapp) {
      rows.push({
        key: WHATSAPP_NUMBER_KEY,
        value: { number: parsedWhatsapp.number },
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedPrinter && "settings" in parsedPrinter) {
      rows.push({
        key: PRINTER_SETTINGS_KEY,
        value: parsedPrinter.settings,
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedReceiving && "account" in parsedReceiving) {
      rows.push({
        key: RECEIVING_ACCOUNT_KEY,
        value: parsedReceiving.account,
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedHoliday && "notice" in parsedHoliday) {
      rows.push({
        key: HOLIDAY_NOTICE_KEY,
        value: parsedHoliday.notice,
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedStoreStatus && "status" in parsedStoreStatus) {
      rows.push({
        key: STORE_STATUS_KEY,
        value: parsedStoreStatus.status,
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    if (parsedDelivery && "settings" in parsedDelivery) {
      rows.push({
        key: DELIVERY_OPTIONS_KEY,
        value: { options: parsedDelivery.settings },
        updated_at: now,
        updated_by: req.authUser!.id,
      });
    }
    const { error } = await supabaseAdmin!
      .from("store_settings")
      .upsert(rows, { onConflict: "key" });
    if (error) throw error;
    const [{ settings }, whatsapp, printer, delivery, receiving, holiday, storeStatus] = await Promise.all([
      readShippingBanner(),
      readWhatsappNumber(),
      readPrinterSettings(),
      readDeliverySettings(),
      readReceivingAccount(),
      readHolidayNotice(),
      readStoreStatus(),
    ]);
    return res.json({
      storeStatus: storeStatus.status,
      holidayNotice: holiday.notice,
      receivingAccount: receiving.account,
      receivingPix: receivingPixPublic(receiving.account),
      shippingBanner: shippingBannerPayload(settings, delivery.options),
      deliveryOptions: deliveryOptionsPayload(delivery.options, false),
      ...whatsappPayload(whatsapp),
      printerSettings: printer.settings,
      available: true,
    });
  } catch (error) {
    if (isMissingStoreSettingsTable(error)) {
      return res.status(503).json({
        error:
          "Configurações ainda não ativadas no banco: execute STORE_SETTINGS.sql no SQL Editor do Supabase.",
      });
    }
    console.error("Erro ao salvar store_settings:", error);
    return res.status(500).json({ error: "Erro ao salvar as configurações da loja." });
  }
});

// ---------------------------------------------------------------------------
// CUPONS — tabela `coupons` no Supabase. Público não lista (RLS só admin);
// validação é no servidor e a aplicação definitiva é na RPC do pedido.
// ---------------------------------------------------------------------------
function mapCouponRow(row: any): Coupon {
  return {
    code: row.code,
    discountType: row.discount_type,
    value: Number(row.value),
    minPurchase: Number(row.min_purchase || 0),
    isActive: Boolean(row.is_active),
    startsAt: row.starts_at || null,
    expiresAt: row.expires_at || null,
    maxRedemptions: row.max_redemptions ?? null,
    redemptionCount: Number(row.redemption_count || 0),
  };
}

function parseCouponFields(
  body: unknown,
  partial: boolean
): { fields: Record<string, unknown> } | { error: string } {
  if (!isRecord(body)) return { error: "Corpo da requisição inválido." };
  const fields: Record<string, unknown> = {};
  if (body.code !== undefined || !partial) {
    const code =
      typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) {
      return { error: "Código de cupom inválido (3-40 letras/números/-/_)." };
    }
    fields.code = code;
  }
  const discountType = body.discountType ?? body.discount_type;
  if (discountType !== undefined || !partial) {
    if (discountType !== "percent" && discountType !== "fixed") {
      return { error: "Tipo de desconto inválido (percent ou fixed)." };
    }
    fields.discount_type = discountType;
  }
  if (body.value !== undefined || !partial) {
    const value = Number(body.value);
    if (!Number.isFinite(value) || value <= 0 || value > 100_000) {
      return { error: "Valor do cupom inválido." };
    }
    if (fields.discount_type === "percent" && value > 100) {
      return { error: "Cupom percentual não pode passar de 100%." };
    }
    fields.value = round2(value);
  }
  const minPurchase = body.minPurchase ?? body.min_purchase;
  if (minPurchase !== undefined) {
    const min = Number(minPurchase);
    if (!Number.isFinite(min) || min < 0) {
      return { error: "Compra mínima inválida." };
    }
    fields.min_purchase = round2(min);
  }
  const isActive = body.isActive ?? body.is_active;
  if (isActive !== undefined) {
    if (typeof isActive !== "boolean") return { error: "isActive inválido." };
    fields.is_active = isActive;
  }
  for (const [camel, snake] of [
    ["startsAt", "starts_at"],
    ["expiresAt", "expires_at"],
  ] as const) {
    const raw = body[camel] ?? body[snake];
    if (raw !== undefined) {
      if (raw === null || raw === "") fields[snake] = null;
      else if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) {
        fields[snake] = new Date(raw).toISOString();
      } else return { error: `Data inválida: ${camel}.` };
    }
  }
  const maxRedemptions = body.maxRedemptions ?? body.max_redemptions;
  if (maxRedemptions !== undefined) {
    if (maxRedemptions === null || maxRedemptions === "") {
      fields.max_redemptions = null;
    } else {
      const max = Number(maxRedemptions);
      if (!Number.isInteger(max) || max <= 0) {
        return { error: "Limite de usos inválido." };
      }
      fields.max_redemptions = max;
    }
  }
  if (partial && Object.keys(fields).length === 0) {
    return { error: "Nenhum campo válido para atualizar." };
  }
  return { fields };
}

app.get("/api/coupons", ...managerOnly, async (_req, res) => {
  try {
    const { data, error } = await supabaseAdmin!
      .from("coupons")
      .select("*")
      .order("code");
    if (error) throw error;
    return res.json((data || []).map(mapCouponRow));
  } catch (error) {
    console.error("Erro ao listar cupons:", error);
    return res.status(500).json({ error: "Erro ao listar cupons." });
  }
});

app.post("/api/coupons", ...managerOnly, async (req, res) => {
  const parsed = parseCouponFields(req.body, false);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const { data, error } = await supabaseAdmin!
      .from("coupons")
      .insert([parsed.fields])
      .select()
      .single();
    if (error) throw error;
    return res.status(201).json(mapCouponRow(data));
  } catch (error: any) {
    if (error?.code === "23505") {
      return res.status(409).json({ error: "Já existe um cupom com este código." });
    }
    console.error("Erro ao criar cupom:", error);
    return res.status(500).json({ error: "Erro ao criar cupom." });
  }
});

async function updateCouponHandler(req: Request, res: Response) {
  const code = String(req.params.code || "").trim().toUpperCase();
  const parsed = parseCouponFields({ ...(isRecord(req.body) ? req.body : {}), code }, true);
  if ("error" in parsed) return res.status(400).json({ error: parsed.error });
  const { code: _ignored, ...fields } = parsed.fields;
  if (Object.keys(fields).length === 0) {
    return res.status(400).json({ error: "Nenhum campo válido para atualizar." });
  }
  try {
    const { data, error } = await supabaseAdmin!
      .from("coupons")
      .update(fields)
      .eq("code", code)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Cupom não encontrado." });
    return res.json(mapCouponRow(data));
  } catch (error) {
    console.error("Erro ao atualizar cupom:", error);
    return res.status(500).json({ error: "Erro ao atualizar cupom." });
  }
}
app.put("/api/coupons/:code", ...managerOnly, updateCouponHandler);
app.patch("/api/coupons/:code", ...managerOnly, updateCouponHandler);

app.delete("/api/coupons/:code", ...managerOnly, async (req, res) => {
  const code = String(req.params.code || "").trim().toUpperCase();
  try {
    const { data, error } = await supabaseAdmin!
      .from("coupons")
      .delete()
      .eq("code", code)
      .select();
    if (error) throw error;
    if (!data || data.length === 0) {
      return res.status(404).json({ error: "Cupom não encontrado." });
    }
    return res.json({ success: true, message: "Cupom removido com sucesso." });
  } catch (error) {
    console.error("Erro ao remover cupom:", error);
    return res.status(500).json({ error: "Erro ao remover cupom." });
  }
});

// Validação de cupom p/ prévia no carrinho (autenticado + rate limit p/ não
// virar oráculo de enumeração). O desconto definitivo é recalculado na RPC
// de criação do pedido — esta prévia não reserva uso nem garante o valor.
app.post(
  "/api/coupons/validate",
  rateLimit(30, "coupon-validate"),
  ...authenticated,
  async (req, res) => {
    const body = isRecord(req.body) ? req.body : {};
    const code =
      typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) {
      return res.status(400).json({ error: "Cupom inválido ou expirado." });
    }
    try {
      // Subtotal a partir dos preços do banco (nunca do valor do cliente).
      const itemsRaw = body.items;
      if (!Array.isArray(itemsRaw) || itemsRaw.length === 0 || itemsRaw.length > 100) {
        return res.status(400).json({ error: "Itens inválidos para validar o cupom." });
      }
      const quantityByProduct = new Map<string, number>();
      for (const item of itemsRaw) {
        if (!isRecord(item)) {
          return res.status(400).json({ error: "Item inválido." });
        }
        const productId =
          typeof item.productId === "string"
            ? item.productId
            : isRecord(item.product) && typeof item.product.id === "string"
              ? item.product.id
              : typeof item.id === "string"
                ? item.id
                : null;
        const quantity = Number(item.quantity);
        if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
          return res.status(400).json({ error: "Item ou quantidade inválidos." });
        }
        quantityByProduct.set(productId, (quantityByProduct.get(productId) || 0) + quantity);
      }
      const { data: products, error: productsError } = await supabaseAdmin!
        .from("products")
        .select("id, price, promo_price, is_active")
        .in("id", [...quantityByProduct.keys()]);
      if (productsError) throw productsError;
      let subtotal = 0;
      for (const [productId, quantity] of quantityByProduct) {
        const product = (products || []).find((p: any) => p.id === productId);
        if (!product || product.is_active === false) {
          return res.status(400).json({ error: `Produto não encontrado: ${productId}.` });
        }
        const price = Number(product.price);
        const promo = product.promo_price === null ? null : Number(product.promo_price);
        const unit = promo !== null && promo > 0 && promo < price ? promo : price;
        subtotal += round2(unit * quantity);
      }
      subtotal = round2(subtotal);

      const { data: coupon, error } = await supabaseAdmin!
        .from("coupons")
        .select("*")
        .eq("code", code)
        .maybeSingle();
      if (error) throw error;
      const now = Date.now();
      if (
        !coupon ||
        !coupon.is_active ||
        (coupon.starts_at && Date.parse(coupon.starts_at) > now) ||
        (coupon.expires_at && Date.parse(coupon.expires_at) <= now) ||
        (coupon.max_redemptions !== null &&
          Number(coupon.redemption_count) >= Number(coupon.max_redemptions))
      ) {
        return res.status(400).json({ error: "Cupom inválido ou expirado." });
      }
      if (subtotal < Number(coupon.min_purchase || 0)) {
        return res.status(400).json({
          error: `Compra mínima para este cupom é R$ ${Number(coupon.min_purchase).toFixed(2)}.`,
        });
      }
      const discount = round2(
        Math.min(
          coupon.discount_type === "percent"
            ? subtotal * (Number(coupon.value) / 100)
            : Number(coupon.value),
          subtotal
        )
      );
      return res.json({
        coupon: mapCouponRow(coupon),
        subtotal,
        discount,
      });
    } catch (error) {
      console.error("Erro ao validar cupom:", error);
      return res.status(500).json({ error: "Erro ao validar cupom." });
    }
  }
);

// ---------------------------------------------------------------------------
// PEDIDOS — autenticado; admin vê todos, cliente só os próprios
// (orders.customer_id = uid do Supabase Auth)
// ---------------------------------------------------------------------------
type OrderWithCustomer = Order & {
  customer_id: string | null;
  customerId: string | null;
};

function mapOrderRow(row: any): OrderWithCustomer {
  const order = db.mapOrderFromDb(row);
  const customerId = row?.customer_id ?? null;
  return {
    ...order,
    customer_id: customerId,
    customerId,
    hasPixReceipt:
      row?.has_pix_receipt === true || Boolean(row?.pix_receipt),
  } as OrderWithCustomer;
}

/**
 * Versão leve para listagem/polling: sem comprovante PIX, sem QR base64 e
 * sem o CPF (só a flag de que pediu CPF na nota). Comprovante e CPF vão
 * apenas no detalhe do pedido (GET /api/orders/:id) e na impressão.
 */
function mapOrderListRow(row: any): OrderWithCustomer {
  const mapped = mapOrderRow(row);
  const address = { ...(mapped.address || {}) } as Record<string, unknown>;
  delete address.cpf;
  return {
    ...mapped,
    address: address as Order["address"],
    pixReceipt: undefined,
    pixQrCodeBase64: null,
  };
}

/** Chave de idempotência do cliente (header ou corpo), validada. */
function parseIdempotencyKey(req: Request): string | null {
  const header = req.headers["idempotency-key"];
  const raw =
    (typeof header === "string" && header) ||
    (isRecord(req.body) && typeof req.body.idempotencyKey === "string"
      ? req.body.idempotencyKey
      : null);
  if (!raw) return null;
  const key = raw.trim();
  return /^[A-Za-z0-9_-]{8,100}$/.test(key) ? key : null;
}

function isMissingDbObject(error: any): boolean {
  const msg = String(error?.message || "").toLowerCase();
  return (
    error?.code === "42703" || // coluna inexistente
    error?.code === "42P01" || // tabela/view inexistente
    error?.code === "42883" || // função inexistente
    error?.code === "PGRST202" || // RPC não encontrada no schema cache
    error?.code === "PGRST204" ||
    error?.code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find")
  );
}

async function fetchOrderById(id: string): Promise<any | null> {
  const { data, error } = await supabaseAdmin!
    .from("orders")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

app.get("/api/orders", rateLimit(120, "orders-list"), ...authenticated, async (req, res) => {
  try {
    // Paginado e leve: padrão 200 mais recentes (polling do admin a cada
    // 20s), teto de 500 por página. Sem comprovante/QR base64/CPF na lista.
    const limitRaw = Number(req.query.limit);
    const offsetRaw = Number(req.query.offset);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0
      ? Math.min(limitRaw, 500)
      : 200;
    const offset = Number.isInteger(offsetRaw) && offsetRaw > 0
      ? Math.min(offsetRaw, 100_000)
      : 0;

    const buildQuery = (source: string) => {
      let query = supabaseAdmin!.from(source).select("*");
      if (!req.staffRole) {
        // Cliente só enxerga os próprios pedidos (fail closed p/ legados
        // sem customer_id: não aparecem para clientes, só para a equipe).
        query = query.eq("customer_id", req.authUser!.id);
      }
      return query
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
    };

    // View orders_list (CORRECOES_MEDIAS.sql) já nasce sem os campos
    // pesados; sem ela, lê a tabela e retira os campos na resposta.
    let { data, error } = await buildQuery("orders_list");
    if (error && isMissingDbObject(error)) {
      ({ data, error } = await buildQuery("orders"));
    }
    if (error) throw error;
    return res.json((data || []).map(mapOrderListRow));
  } catch (error) {
    console.error("Erro ao listar pedidos:", error);
    return res.status(500).json({ error: "Erro ao listar pedidos." });
  }
});

// Detalhe completo de UM pedido (comprovante e CPF inclusos): equipe ou
// o próprio cliente dono do pedido.
app.get("/api/orders/:id", rateLimit(120, "order-detail"), ...authenticated, async (req, res) => {
  try {
    const existing = await fetchOrderById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }
    if (!req.staffRole && existing.customer_id !== req.authUser!.id) {
      return res.status(403).json({ error: "Você só pode ver os seus pedidos." });
    }
    return res.json(mapOrderRow(existing));
  } catch (error) {
    console.error("Erro ao buscar pedido:", error);
    return res.status(500).json({ error: "Erro ao buscar pedido." });
  }
});

app.post("/api/orders", rateLimit(30, "create-order"), ...authenticated, async (req, res) => {
  try {
    const body = isRecord(req.body) ? req.body : {};
    const itemsRaw = body.items;
    const paymentMethod = cleanString(
      body.paymentMethod ?? body.payment_method,
      60
    );
    const deliveryOption = cleanString(
      body.deliveryOption ?? body.delivery_option,
      60
    );
    const addressRaw = body.address;
    const couponRaw =
      body.appliedCoupon ?? body.applied_coupon ?? body.couponCode ?? null;
    const couponCode =
      typeof couponRaw === "string"
        ? couponRaw.trim().toUpperCase() || null
        : isRecord(couponRaw) && typeof couponRaw.code === "string"
          ? couponRaw.code.trim().toUpperCase() || null
          : null;
    const useCashback = body.useCashback !== false;

    if (!Array.isArray(itemsRaw) || itemsRaw.length === 0 || itemsRaw.length > 100) {
      return res.status(400).json({ error: "Itens do pedido inválidos." });
    }
    if (paymentMethod !== "PIX" && paymentMethod !== "OnDelivery") {
      return res.status(400).json({
        error: "Forma de pagamento inválida. Use PIX ou pagar na entrega.",
      });
    }
    // Opção e taxa vêm da configuração do servidor: o cliente só escolhe
    // entre as opções ligadas; qualquer taxa enviada por ele é ignorada.
    const { options: deliveryOptions } = await readDeliverySettings();
    const delivery = findDeliveryOption(deliveryOptions, deliveryOption);
    if (!delivery) {
      return res.status(400).json({ error: "Opção de entrega inválida." });
    }
    if (!delivery.enabled) {
      return res.status(400).json({
        error: `A opção ${delivery.label} está indisponível no momento. Escolha outra forma de entrega.`,
      });
    }
    // Loja fechada: pedido direto do site é recusado aqui no servidor;
    // Mercado Livre é aceito e entregue na reabertura.
    const { status: storeStatus } = await readStoreStatus();
    const marketplaceHold = !storeStatus.open && isMarketplaceDelivery(delivery.id);
    if (!storeStatus.open && !marketplaceHold) {
      return res.status(409).json({
        error: `Loja fechada no momento. ${storeStatus.closedMessage}`,
        code: "STORE_CLOSED",
      });
    }
    // PIX sem Mercado Pago configurado: recusar ANTES de criar o pedido
    // (nada de QR fictício). O cliente pode escolher pagar na entrega.
    if (paymentMethod === "PIX" && !req.authUser!.email) {
      return res.status(400).json({
        error: "Sua conta precisa de um e-mail para gerar o PIX.",
      });
    }
    // PIX manual: sem Mercado Pago, vale a chave de recebimento do dono
    // (cliente paga direto e envia comprovante; equipe confirma no PDV).
    const receiving = paymentMethod === "PIX" && !isMercadoPagoPixConfigured
      ? await readReceivingAccount()
      : null;
    const pixManual = Boolean(receiving && receiving.account.enabled && receiving.account.pixKey);
    if (paymentMethod === "PIX" && !isMercadoPagoPixConfigured && !pixManual) {
      return res.status(503).json({
        error:
          "Pagamento PIX indisponível no momento. Escolha pagar na entrega/retirada.",
        code: "PIX_UNAVAILABLE",
      });
    }
    const isPickup = !delivery.requiresAddress;
    if (!isPickup && !isRecord(addressRaw)) {
      return res.status(400).json({ error: "Endereço de entrega inválido." });
    }
    const cpfParsed = parseCpfOnInvoice(body);
    if (!cpfParsed.ok) {
      return res.status(400).json({
        error: "CPF inválido. Confira o número ou escolha não colocar CPF na nota.",
      });
    }
    // Nome/telefone do cliente para a comanda (perfil; best-effort).
    let customerName = "";
    let customerPhone = "";
    try {
      const { data: profile } = await supabaseAdmin!
        .from("customers").select("name, phone")
        .eq("id", req.authUser!.id).maybeSingle();
      customerName = cleanString(profile?.name, 120) || "";
      customerPhone = cleanString(profile?.phone, 30) || "";
    } catch { /* comanda sai sem nome/telefone */ }
    const addrIn = isRecord(addressRaw) ? addressRaw : {};
    const orderNote = cleanString(body.note ?? body.observacao, 500) || "";
    const address = {
      origin: "site" as const,
      ...(marketplaceHold ? { marketplaceHold: true } : {}),
      ...(pixManual ? { pixManual: true } : {}),
      deliveryOptionId: delivery.id,
      cpfOnInvoice: cpfParsed.cpfOnInvoice,
      ...(cpfParsed.cpf ? { cpf: cpfParsed.cpf } : {}),
      ...(customerName ? { customerName } : {}),
      ...(customerPhone ? { customerPhone } : {}),
      ...(orderNote ? { note: orderNote } : {}),
      street: cleanString(addrIn.street, 200),
      number:
        typeof addrIn.number === "string" || typeof addrIn.number === "number"
          ? String(addrIn.number).trim().slice(0, 30)
          : "",
      complement: cleanString(addrIn.complement, 100) || undefined,
      neighborhood: cleanString(addrIn.neighborhood, 100) || undefined,
      nickname: cleanString(addrIn.nickname, 40) || undefined,
      city: cleanString(addrIn.city, 100),
      state: cleanString(addrIn.state, 30),
      zipCode: cleanString(addrIn.zipCode ?? addrIn.zip_code, 20),
    };
    if (isPickup) {
      // Retirada/Balcão NÃO exigem endereço: ignora qualquer endereço
      // salvo incompleto que tenha vindo junto e normaliza o registro.
      address.street = delivery.label;
      address.number = "";
      address.complement = undefined;
      address.neighborhood = undefined;
      address.nickname = undefined;
      address.city = "";
      address.state = "";
      address.zipCode = "";
    } else if (
      !address.street || !address.number || !address.city ||
      !address.state || !address.zipCode
    ) {
      return res.status(400).json({
        error: "Endereço de entrega incompleto. Cadastre um endereço completo para entrega.",
      });
    }

    const quantityByProduct = new Map<string, number>();
    for (const item of itemsRaw) {
      if (!isRecord(item)) {
        return res.status(400).json({ error: "Item do pedido inválido." });
      }
      const productId =
        (isRecord(item.product) && typeof item.product.id === "string"
          ? item.product.id
          : null) ??
        (typeof item.productId === "string" ? item.productId : null) ??
        (typeof item.id === "string" ? item.id : null);
      const quantity = Number(item.quantity);
      if (
        !productId ||
        productId.length > 100 ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 1000
      ) {
        return res
          .status(400)
          .json({ error: "Item ou quantidade inválidos no pedido." });
      }
      quantityByProduct.set(
        productId,
        (quantityByProduct.get(productId) || 0) + quantity
      );
    }
    const rpcItems = [...quantityByProduct].map(([product_id, quantity]) => ({
      product_id,
      quantity,
    }));

    // Idempotência: mesma chave (retry de rede/duas abas) = mesmo pedido.
    // A chave é escopada pelo cliente para ninguém colidir com outro.
    const rawIdempotencyKey = parseIdempotencyKey(req);
    const idempotencyKey = rawIdempotencyKey
      ? `site:${req.authUser!.id}:${rawIdempotencyKey}`
      : null;
    const fetchByIdempotencyKey = async (): Promise<any | null> => {
      if (!idempotencyKey) return null;
      const { data, error } = await supabaseAdmin!
        .from("orders")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .eq("customer_id", req.authUser!.id)
        .maybeSingle();
      if (error) {
        if (isMissingDbObject(error)) return null; // SQL ainda não executado
        throw error;
      }
      return data;
    };

    // Criação transacional no Postgres: valida preço/estoque/cupom, baixa
    // estoque, debita o cashback usado e insere o pedido — tudo ou nada.
    // O cashback/pontos GANHOS só são creditados na confirmação do
    // pagamento ou na entrega. Total/preços do cliente são ignorados.
    let rpcResult: any = null;
    let lastError: any = null;
    for (let attempt = 0; attempt < 3 && !rpcResult; attempt++) {
      const orderId = `PED-${crypto.randomInt(100000, 1000000)}`;
      const rpcArgs: Record<string, unknown> = {
        p_customer_id: req.authUser!.id,
        p_order_id: orderId,
        p_items: rpcItems,
        p_payment_method: paymentMethod,
        p_delivery_option: delivery.label,
        p_address: address,
        p_coupon_code: couponCode,
        p_use_cashback: useCashback,
        p_tracking_code: `CAP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
        p_idempotency_key: idempotencyKey,
        // Taxa configurada pelo admin, validada aqui no servidor. A RPC
        // só é executável pela service_role, então o cliente não a altera.
        p_shipping_cost: delivery.fee,
      };
      let { data, error } = await supabaseAdmin!.rpc(
        "create_order_transaction",
        rpcArgs
      );
      if (error && isMissingDbObject(error)) {
        // ENTREGA_CANCELAMENTO.sql ainda não executado: RPC anterior não
        // conhece p_shipping_cost. Só degrada se a opção/taxa forem as
        // antigas (retirada 0, entrega local 10, transportadora 19,90);
        // opção nova ou taxa alterada exige o SQL — erro honesto, sem
        // cobrar valor diferente do exibido.
        const legacyFee =
          delivery.id === "retirada" ? 0
          : delivery.id === "entrega_local" ? 10
          : delivery.id === "transportadora" ? 19.9
          : null;
        if (legacyFee === null || legacyFee !== delivery.fee) {
          return res.status(503).json({
            error:
              "Esta opção de entrega ainda não foi ativada no banco. Escolha Retirada, Entrega Local ou Transportadora, ou fale com a loja.",
            code: "DELIVERY_SQL_PENDING",
          });
        }
        const { p_shipping_cost: _fee, ...withoutFee } = rpcArgs;
        ({ data, error } = await supabaseAdmin!.rpc(
          "create_order_transaction",
          withoutFee
        ));
        if (error && isMissingDbObject(error)) {
          // CORRECOES_MEDIAS.sql também não executado: RPC ainda mais
          // antiga (sem a chave de idempotência).
          const { p_idempotency_key: _ignored, ...legacyArgs } = withoutFee;
          ({ data, error } = await supabaseAdmin!.rpc(
            "create_order_transaction",
            legacyArgs
          ));
        }
      }
      if (!error) {
        rpcResult = data;
      } else if (
        error.code === "23505" &&
        String(error.message || "").includes("idempotency")
      ) {
        // Corrida entre duas requisições com a mesma chave: a outra
        // venceu; devolve o pedido dela em vez de duplicar.
        const existing = await fetchByIdempotencyKey();
        if (existing) {
          const { data: profile } = await supabaseAdmin!
            .from("customers")
            .select("cashback, loyalty_points")
            .eq("id", req.authUser!.id)
            .maybeSingle();
          rpcResult = {
            order: existing,
            cashback_balance: Number(profile?.cashback ?? 0),
            loyalty_points_balance: Number(profile?.loyalty_points ?? 0),
            duplicate: true,
          };
        } else {
          lastError = error;
          break;
        }
      } else {
        lastError = error;
        if (error.code !== "23505") break; // colisão de id: tenta outro
      }
    }
    if (!rpcResult) {
      const message = String(lastError?.message || "");
      const known = message.match(
        /^(STOCK|COUPON|PRODUCT|ITEMS|PAYMENT|DELIVERY|CUSTOMER):\s*(.*)$/
      );
      if (known) {
        return res
          .status(known[1] === "STOCK" ? 409 : 400)
          .json({ error: known[2] });
      }
      throw lastError || new Error("Falha ao registrar pedido.");
    }

    let orderRow = rpcResult.order;
    const balances = {
      cashbackBalance: Number(rpcResult.cashback_balance ?? 0),
      loyaltyPointsBalance: Number(rpcResult.loyalty_points_balance ?? 0),
    };
    const isDuplicate = rpcResult.duplicate === true;
    if (isDuplicate && orderRow.reversed_at) {
      // A tentativa original foi estornada (ex.: PIX não gerado): esta
      // chave não vale mais; o cliente tenta de novo como nova compra.
      return res.status(409).json({
        error:
          "Esta tentativa de pedido foi cancelada. Confira o carrinho e finalize novamente.",
        code: "ORDER_REVERSED",
      });
    }

    // PIX com total > 0: cria a cobrança dinâmica no Mercado Pago. Se a
    // cobrança falhar, estorna o pedido (estoque/cashback/cupom) e avisa.
    // Pedido duplicado que já tem cobrança não gera outra.
    if (pixManual && Number(orderRow.total) > 0 && !orderRow.pix_confirmed && orderRow.payment_provider !== "pix_manual") {
      const { data: updated } = await supabaseAdmin!
        .from("orders")
        .update({ payment_provider: "pix_manual", payment_status: "pending" })
        .eq("id", orderRow.id).select().single();
      if (updated) orderRow = updated;
    }
    if (
      paymentMethod === "PIX" &&
      !pixManual &&
      Number(orderRow.total) > 0 &&
      !orderRow.payment_id &&
      !orderRow.pix_confirmed
    ) {
      try {
        const charge = await createPixCharge({
          orderId: orderRow.id,
          amount: Number(orderRow.total),
          payerEmail: req.authUser!.email || "",
        });
        const { data: updated, error: updateError } = await supabaseAdmin!
          .from("orders")
          .update({
            payment_provider: "mercado_pago",
            payment_id: charge.paymentId,
            payment_status: charge.status === "approved" ? "approved" : "pending",
            pix_qr_code: charge.qrCode,
            pix_qr_code_base64: charge.qrCodeBase64,
            pix_ticket_url: charge.ticketUrl,
            pix_expires_at: charge.expiresAt,
          })
          .eq("id", orderRow.id)
          .select()
          .single();
        if (updateError) {
          // Cobrança existe no MP; webhook reconcilia por external_reference.
          console.error("Erro ao salvar dados PIX do pedido:", updateError);
          orderRow = {
            ...orderRow,
            payment_provider: "mercado_pago",
            payment_id: charge.paymentId,
            pix_qr_code: charge.qrCode,
            pix_qr_code_base64: charge.qrCodeBase64,
            pix_ticket_url: charge.ticketUrl,
            pix_expires_at: charge.expiresAt,
          };
        } else {
          orderRow = updated;
        }
        if (charge.status === "approved") {
          const { data: confirmed } = await supabaseAdmin!.rpc(
            "confirm_pix_payment",
            {
              p_order_id: orderRow.id,
              p_payment_id: charge.paymentId,
              p_provider: "mercado_pago",
            }
          );
          if (confirmed) orderRow = confirmed;
        }
      } catch (chargeError) {
        console.error("Erro ao criar cobrança PIX:", chargeError);
        await supabaseAdmin!.rpc("reverse_order_transaction", {
          p_order_id: orderRow.id,
          p_payment_status: "cancelled",
          p_reason: "Não foi possível gerar a cobrança PIX.",
        });
        return res.status(502).json({
          error:
            "Não foi possível gerar o PIX agora. Nenhuma cobrança foi feita; tente novamente ou pague na entrega.",
          code: "PIX_CHARGE_FAILED",
        });
      }
    }

    return res
      .status(isDuplicate ? 200 : 201)
      .json({ ...mapOrderRow(orderRow), ...balances, duplicate: isDuplicate });
  } catch (error) {
    console.error("Erro ao registrar pedido:", error);
    return res.status(500).json({ error: "Erro ao registrar pedido." });
  }
});


// ---------------------------------------------------------------------------
// PEDIDO MANUAL DO PDV — só admin cadastra/adiciona quando precisar
// (balcão/retirada ou delivery, sem conta de cliente: customer_id null).
// Total recalculado pelos preços do banco; estoque baixado com update
// condicional (stock = valor lido) p/ nunca ficar negativo em concorrência,
// com reversão de tudo que já baixou se qualquer passo falhar — sem pedido
// parcial. Não usa a RPC do checkout porque ela exige customer/cashback.
// ---------------------------------------------------------------------------
const MANUAL_PAYMENT_METHODS = [
  "Dinheiro",
  "PIX",
  "Cartão",
  "Pagar na entrega",
] as const;

function saoPauloStamp(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((x) => x.type === t)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

// Espera curta e aleatória entre tentativas de baixa/reversão de estoque:
// sem ela, vários cadastros simultâneos do mesmo produto colidem em todas
// as tentativas ao mesmo tempo e falham mesmo com estoque sobrando.
const stockRetryWait = (attempt: number): Promise<void> =>
  new Promise((resolve) =>
    setTimeout(
      resolve,
      Math.min(300, 20 * 2 ** attempt) * (0.5 + Math.random())
    )
  );
const STOCK_MAX_ATTEMPTS = 12;

app.post(
  "/api/admin/orders",
  rateLimit(60, "admin-create-order"),
  ...staffOnly,
  async (req, res) => {
    // Estoques já baixados nesta requisição, p/ reverter em qualquer erro.
    const decremented: { productId: string; quantity: number }[] = [];
    const rollbackStock = async () => {
      for (const { productId, quantity } of decremented.splice(0).reverse()) {
        for (let attempt = 0; attempt < STOCK_MAX_ATTEMPTS; attempt++) {
          const { data: current } = await supabaseAdmin!
            .from("products").select("stock").eq("id", productId).maybeSingle();
          if (!current) break;
          const { data: updated } = await supabaseAdmin!
            .from("products")
            .update({ stock: Number(current.stock) + quantity })
            .eq("id", productId)
            .eq("stock", current.stock)
            .select("id");
          if (updated && updated.length > 0) break;
          if (attempt < STOCK_MAX_ATTEMPTS - 1) await stockRetryWait(attempt);
        }
      }
    };

    try {
      const body = isRecord(req.body) ? req.body : {};
      const channelRaw = String(body.channel ?? body.tipo ?? "").toLowerCase();
      // Opção de entrega escolhida no PDV (id ou rótulo). Sem ela, o
      // canal antigo decide: balcão = Balcão, delivery = Entrega Local.
      const { options: deliveryOptions } = await readDeliverySettings();
      const requestedDelivery =
        body.deliveryOption ?? body.delivery_option ?? body.deliveryOptionId;
      const delivery = requestedDelivery !== undefined
        ? findDeliveryOption(deliveryOptions, requestedDelivery)
        : findDeliveryOption(
            deliveryOptions,
            channelRaw === "delivery" || channelRaw === "entrega" ? "entrega_local" : "balcao"
          );
      if (!delivery) {
        return res.status(400).json({
          error: "Opção de entrega inválida. Escolha Balcão, Retirada, Entrega Local, Mercado Livre, Shopee, Expresso ou Transportadora.",
        });
      }
      if (!delivery.enabled) {
        return res.status(400).json({
          error: `A opção ${delivery.label} está desligada nas Configurações da loja.`,
        });
      }
      const isDelivery = delivery.requiresAddress;
      const isPickup = !isDelivery;
      // Balcão/retirada finalizado na hora: pago + entregue ao cadastrar.
      const completeNow = body.completeNow === true || body.finalizarAgora === true;
      if (completeNow && isDelivery) {
        return res.status(400).json({
          error: "Finalizar na hora só vale para Balcão ou Retirada na Loja.",
        });
      }

      const customerName =
        cleanString(body.customerName ?? body.nome, 120) || "";
      const customerPhone =
        cleanString(body.customerPhone ?? body.telefone, 30) || "";
      const note = cleanString(body.note ?? body.observacao, 500) || "";
      const paymentMethod = cleanString(
        body.paymentMethod ?? body.pagamento, 60
      );
      if (
        !paymentMethod ||
        !(MANUAL_PAYMENT_METHODS as readonly string[]).includes(paymentMethod)
      ) {
        return res.status(400).json({
          error: `Forma de pagamento inválida. Use: ${MANUAL_PAYMENT_METHODS.join(", ")}.`,
        });
      }
      const paid =
        completeNow ||
        body.paid === true || body.pago === true || body.pagoSimNao === true;
      const cpfParsed = parseCpfOnInvoice(body);
      if (!cpfParsed.ok) {
        return res.status(400).json({
          error: "CPF inválido. Confira o número ou escolha não colocar CPF na nota.",
        });
      }

      const addressRaw = isRecord(body.address) ? body.address : {};
      // Equipe cadastra mesmo com a loja fechada; marketplace entra com
      // a flag de entregar só quando a loja reabrir.
      const { status: manualStoreStatus } = await readStoreStatus();
      const manualMarketplaceHold =
        !manualStoreStatus.open && isMarketplaceDelivery(delivery.id);
      const address = {
        street: cleanString(addressRaw.street ?? body.street, 200) || "",
        number:
          typeof (addressRaw.number ?? body.number) === "string" ||
          typeof (addressRaw.number ?? body.number) === "number"
            ? String(addressRaw.number ?? body.number).slice(0, 30)
            : "",
        neighborhood:
          cleanString(addressRaw.neighborhood ?? body.neighborhood, 100) || "",
        city: cleanString(addressRaw.city ?? body.city, 100) || "",
        state: cleanString(addressRaw.state ?? body.state, 30) || "",
        zipCode:
          cleanString(addressRaw.zipCode ?? addressRaw.zip_code ?? body.zipCode, 20) || "",
        customerName,
        customerPhone,
        note,
        channel: isDelivery ? "delivery" : "balcao",
        deliveryOptionId: delivery.id,
        manual: true,
        ...(manualMarketplaceHold ? { marketplaceHold: true } : {}),
        origin: "loja" as const,
        cpfOnInvoice: cpfParsed.cpfOnInvoice,
        ...(cpfParsed.cpf ? { cpf: cpfParsed.cpf } : {}),
        createdByName: req.staffName || "Equipe da loja",
        createdByRole: req.staffRole || undefined,
      };
      if (isDelivery && (!address.street || !address.city)) {
        return res.status(400).json({
          error: `Pedido ${delivery.label} precisa de rua e cidade do cliente.`,
        });
      }
      if (isPickup) {
        // Balcão/retirada não guardam endereço de entrega.
        address.street = delivery.label;
        address.number = "";
        address.neighborhood = "";
        address.city = "";
        address.state = "";
        address.zipCode = "";
      }

      const itemsRaw = body.items;
      if (!Array.isArray(itemsRaw) || itemsRaw.length === 0 || itemsRaw.length > 100) {
        return res.status(400).json({
          error: "Adicione pelo menos um produto ao pedido.",
        });
      }
      const quantityByProduct = new Map<string, number>();
      for (const item of itemsRaw) {
        if (!isRecord(item)) {
          return res.status(400).json({ error: "Item do pedido inválido." });
        }
        const productId =
          (typeof item.productId === "string" ? item.productId : null) ??
          (isRecord(item.product) && typeof item.product.id === "string"
            ? item.product.id
            : null) ??
          (typeof item.id === "string" ? item.id : null);
        const quantity = Number(item.quantity);
        if (
          !productId || productId.length > 100 ||
          !Number.isInteger(quantity) || quantity < 1 || quantity > 1000
        ) {
          return res.status(400).json({
            error: "Item ou quantidade inválidos no pedido.",
          });
        }
        quantityByProduct.set(
          productId,
          (quantityByProduct.get(productId) || 0) + quantity
        );
      }

      // Idempotência do PDV: mesma chave = mesmo pedido, sem baixar o
      // estoque de novo (retry de rede, clique duplo, duas abas).
      const rawManualKey = parseIdempotencyKey(req);
      const manualIdempotencyKey = rawManualKey
        ? `manual:${req.authUser!.id}:${rawManualKey}`
        : null;
      const fetchManualByKey = async (): Promise<any | null> => {
        if (!manualIdempotencyKey) return null;
        const { data, error } = await supabaseAdmin!
          .from("orders")
          .select("*")
          .eq("idempotency_key", manualIdempotencyKey)
          .maybeSingle();
        if (error) {
          if (isMissingDbObject(error)) return null;
          throw error;
        }
        return data;
      };
      const existingManual = await fetchManualByKey();
      if (existingManual) {
        return res
          .status(200)
          .json({ ...mapOrderRow(existingManual), duplicate: true });
      }

      // Produtos do banco (preço/estoque reais), em ordem de id.
      const productIds = [...quantityByProduct.keys()].sort();
      const { data: productRows, error: productsError } = await supabaseAdmin!
        .from("products").select("*").in("id", productIds);
      if (productsError) throw productsError;
      const byId = new Map((productRows || []).map((r: any) => [r.id, r]));

      let subtotal = 0;
      const itemsSnapshot: any[] = [];
      for (const productId of productIds) {
        const quantity = quantityByProduct.get(productId)!;
        const row = byId.get(productId);
        if (!row || row.is_active === false) {
          return res.status(400).json({
            error: `Produto não encontrado ou inativo: ${productId}.`,
          });
        }
        if (quantity > Number(row.stock)) {
          return res.status(409).json({
            error: `Estoque insuficiente para "${row.name}" (disponível: ${row.stock}).`,
          });
        }
        const price = Number(row.price);
        const promo = row.promo_price === null ? null : Number(row.promo_price);
        const unit = promo !== null && promo > 0 && promo < price ? promo : price;
        subtotal += round2(unit * quantity);
        itemsSnapshot.push({
          product: {
            ...db.mapProductFromDb(row),
            stock: Number(row.stock) - quantity,
          },
          quantity,
        });
      }
      subtotal = round2(subtotal);

      // Baixa condicional: só grava se o estoque ainda for o valor lido.
      // Se outra venda mexeu no meio, espera um instante aleatório, relê
      // e tenta de novo (até STOCK_MAX_ATTEMPTS) antes de recusar — assim
      // cadastros simultâneos do mesmo produto se espalham no tempo em vez
      // de colidirem em todas as tentativas. Nunca baixa além do estoque:
      // cada tentativa confere a quantidade contra o estoque relido.
      for (const productId of productIds) {
        const quantity = quantityByProduct.get(productId)!;
        let done = false;
        for (let attempt = 0; attempt < STOCK_MAX_ATTEMPTS && !done; attempt++) {
          const { data: current, error: readError } = await supabaseAdmin!
            .from("products").select("stock, name, is_active")
            .eq("id", productId).maybeSingle();
          if (readError) throw readError;
          if (!current || current.is_active === false) {
            await rollbackStock();
            return res.status(400).json({
              error: `Produto não encontrado ou inativo: ${productId}.`,
            });
          }
          if (quantity > Number(current.stock)) {
            await rollbackStock();
            return res.status(409).json({
              error: `Estoque insuficiente para "${current.name}" (disponível: ${current.stock}).`,
            });
          }
          const { data: updated, error: updateError } = await supabaseAdmin!
            .from("products")
            .update({ stock: Number(current.stock) - quantity })
            .eq("id", productId)
            .eq("stock", current.stock)
            .select("id");
          if (updateError) throw updateError;
          done = Boolean(updated && updated.length > 0);
          if (!done && attempt < STOCK_MAX_ATTEMPTS - 1) {
            await stockRetryWait(attempt);
          }
        }
        if (!done) {
          await rollbackStock();
          return res.status(409).json({
            error: "Estoque mudou durante o cadastro. Confira e tente de novo.",
          });
        }
        decremented.push({ productId, quantity });
      }

      const stamp = saoPauloStamp();
      const paymentStatus = paid
        ? "paid"
        : paymentMethod === "Pagar na entrega"
          ? "on_delivery"
          : "pending";
      let orderRow: any = null;
      let lastError: any = null;
      let includeIdempotencyKey = Boolean(manualIdempotencyKey);
      for (let attempt = 0; attempt < 3 && !orderRow; attempt++) {
        const insertRow: Record<string, unknown> = {
          id: `PED-${crypto.randomInt(100000, 1000000)}`,
          customer_id: null,
          date: stamp,
          items: itemsSnapshot,
          total: round2(subtotal + delivery.fee),
          status: completeNow ? "Entregue" : "Preparando",
          payment_method: paymentMethod,
          delivery_option: delivery.label,
          address,
          tracking_code: `CAP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
          status_history: [{
            status: completeNow ? "Entregue" : "Preparando",
            date: stamp,
            description: completeNow
              ? `Pedido de ${delivery.label.toLowerCase()} cadastrado, pago e entregue no balcão.`
              : `Pedido cadastrado manualmente no PDV (${delivery.label}).`,
          }],
          pix_confirmed: paid && paymentMethod === "PIX",
          subtotal,
          shipping_cost: delivery.fee,
          coupon_discount: 0,
          cashback_used: 0,
          cashback_earned: 0,
          loyalty_points_earned: 0,
          payment_status: paymentStatus,
          paid_at: paid ? new Date().toISOString() : null,
        };
        if (includeIdempotencyKey) {
          insertRow.idempotency_key = manualIdempotencyKey;
        }
        const { data, error } = await supabaseAdmin!
          .from("orders")
          .insert([insertRow])
          .select()
          .single();
        if (!error) {
          orderRow = data;
        } else if (includeIdempotencyKey && isMissingDbObject(error)) {
          // SQL ainda não executado: cadastra sem a chave, como antes.
          includeIdempotencyKey = false;
          attempt -= 1;
        } else if (
          error.code === "23505" &&
          String(error.message || "").includes("idempotency")
        ) {
          // Outra requisição com a mesma chave venceu: desfaz a baixa
          // de estoque desta e devolve o pedido já cadastrado.
          await rollbackStock();
          const existing = await fetchManualByKey();
          if (existing) {
            return res
              .status(200)
              .json({ ...mapOrderRow(existing), duplicate: true });
          }
          lastError = error;
          break;
        } else {
          lastError = error;
          if (error.code !== "23505") break; // colisão de id: tenta outro
        }
      }
      if (!orderRow) {
        await rollbackStock();
        throw lastError || new Error("Falha ao cadastrar pedido manual.");
      }
      return res.status(201).json(mapOrderRow(orderRow));
    } catch (error) {
      await rollbackStock().catch((e) =>
        console.error("Erro ao reverter estoque do pedido manual:", e)
      );
      console.error("Erro ao cadastrar pedido manual:", error);
      return res.status(500).json({ error: "Erro ao cadastrar pedido." });
    }
  }
);

// Mesmos valores do CHECK de orders.status (ENTREGA_CANCELAMENTO.sql
// acrescenta 'Cancelado'). Cancelar NÃO passa por esta rota: tem rota
// própria, só gerente/admin, com motivo e estorno.
const ORDER_STATUSES = [
  "Pendente",
  "Preparando",
  "Enviado",
  "Entregue",
] as const;

const STATUS_ORDER: Record<string, number> = {
  Pendente: 0,
  Preparando: 1,
  Enviado: 2,
  Entregue: 3,
};

async function updateOrderStatusHandler(req: Request, res: Response) {
  const status = cleanString(req.body?.status, 30);
  const description =
    typeof req.body?.description === "string"
      ? req.body.description.slice(0, 500)
      : undefined;
  if (!status || !(ORDER_STATUSES as readonly string[]).includes(status)) {
    return res.status(400).json({
      error: "Status inválido. Para cancelar, use o botão Cancelar (gerente ou administrador).",
    });
  }
  try {
    const existing = await fetchOrderById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }
    if (existing.status === "Cancelado" || existing.reversed_at) {
      return res.status(409).json({
        error: "Pedido cancelado não muda de status.",
      });
    }
    // Fluxo só anda para frente (pode pular etapa, ex.: balcão conclui
    // direto). Voltar status é correção do administrador/coordenador.
    const from = STATUS_ORDER[existing.status] ?? 0;
    const to = STATUS_ORDER[status];
    if (to < from && req.staffRole !== "admin") {
      return res.status(403).json({
        error: "Voltar o status de um pedido é só para o administrador/coordenador da loja.",
      });
    }
    const updatedHistory = [
      ...(Array.isArray(existing.status_history) ? existing.status_history : []),
      {
        status,
        date: nowStamp(),
        description: description || `Status do pedido alterado para ${status}.`,
      },
    ];
    const orderUpdate: Record<string, unknown> = {
      status,
      status_history: updatedHistory,
    };
    if (status === "Entregue") {
      // Registra quem entregou: snapshot do motoboy atribuído (se houver).
      const addr = isRecord(existing.address) ? existing.address : {};
      if (isRecord(addr.courier) && !addr.deliveredByCourier) {
        orderUpdate.address = {
          ...addr,
          deliveredByCourier: addr.courier,
          deliveredAt: new Date().toISOString(),
        };
      }
    }
    const { data, error } = await supabaseAdmin!
      .from("orders")
      .update(orderUpdate)
      .eq("id", req.params.id)
      .select()
      .single();
    if (error) throw error;
    if (status === "Entregue") {
      // Pagar na entrega: cashback/pontos só entram agora, na entrega
      // (PIX confirmado já creditou na confirmação; a RPC é idempotente).
      const { error: creditError } = await supabaseAdmin!.rpc(
        "credit_order_rewards",
        { p_order_id: req.params.id }
      );
      if (creditError && !isMissingDbObject(creditError)) {
        console.error("Erro ao creditar cashback na entrega:", creditError);
      }
    }
    return res.json(mapOrderRow(data));
  } catch (error) {
    console.error("Erro ao atualizar status do pedido:", error);
    return res
      .status(500)
      .json({ error: "Erro ao atualizar status do pedido." });
  }
}

// PUT (rota atual do front) e PATCH (semântica pedida) — equipe.
app.put("/api/orders/:id/status", rateLimit(60, "order-status"), ...staffOnly, updateOrderStatusHandler);
app.patch("/api/orders/:id/status", rateLimit(60, "order-status"), ...staffOnly, updateOrderStatusHandler);

// ---------------------------------------------------------------------------
// CANCELAMENTO — só gerente e administrador/coordenador (atendente não).
// Motivo obrigatório; estorno de estoque/cashback/cupom pela RPC
// cancel_order_transaction (idempotente). Pedido já Entregue só o
// administrador cancela. Cancelado não conta como venda no faturamento.
// ---------------------------------------------------------------------------
app.post(
  "/api/orders/:id/cancel",
  rateLimit(30, "cancel-order"),
  ...managerOnly,
  async (req, res) => {
    const reason = cleanString(req.body?.reason ?? req.body?.motivo, 500);
    if (!reason || reason.length < 3) {
      return res.status(400).json({
        error: "Informe o motivo do cancelamento (mínimo 3 caracteres).",
      });
    }
    try {
      const existing = await fetchOrderById(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Pedido não encontrado." });
      }
      if (existing.status === "Cancelado" || existing.reversed_at) {
        return res.status(409).json({ error: "Este pedido já está cancelado." });
      }
      if (existing.status === "Entregue" && req.staffRole !== "admin") {
        return res.status(403).json({
          error: "Pedido já entregue só pode ser cancelado pelo administrador/coordenador da loja.",
        });
      }
      const actorName = req.staffName || "Equipe da loja";
      const actorRole = req.staffRole || "gerente";
      const { data, error } = await supabaseAdmin!.rpc(
        "cancel_order_transaction",
        {
          p_order_id: req.params.id,
          p_reason: reason,
          p_actor_name: actorName,
          p_actor_role: actorRole,
        }
      );
      if (!error && data) {
        return res.json(mapOrderRow(data));
      }
      if (error && !isMissingDbObject(error)) {
        if (String(error.message || "").startsWith("ORDER:")) {
          return res.status(409).json({
            error: String(error.message).replace(/^ORDER:\s*/, ""),
          });
        }
        throw error;
      }
      // ENTREGA_CANCELAMENTO.sql ainda não executado: tenta o caminho
      // antigo (status Cancelado + reversão existente). Se o CHECK do
      // banco ainda não aceita 'Cancelado', nada muda e avisa o SQL.
      const stamp = saoPauloStamp();
      const address = {
        ...(isRecord(existing.address) ? existing.address : {}),
        cancelReason: reason,
        cancelledByName: actorName,
        cancelledByRole: actorRole,
        cancelledAt: new Date().toISOString(),
      };
      const history = [
        ...(Array.isArray(existing.status_history) ? existing.status_history : []),
        {
          status: "Cancelado",
          date: stamp,
          description: `Pedido cancelado por ${actorName} (${actorRole}). Motivo: ${reason}`,
        },
      ];
      const { data: updated, error: updateError } = await supabaseAdmin!
        .from("orders")
        .update({ status: "Cancelado", address, status_history: history })
        .eq("id", req.params.id)
        .select()
        .single();
      if (updateError) {
        return res.status(503).json({
          error:
            "Cancelamento ainda não ativado no banco: execute ENTREGA_CANCELAMENTO.sql no SQL Editor do Supabase.",
          code: "CANCEL_SQL_PENDING",
        });
      }
      const { data: reversed, error: reverseError } = await supabaseAdmin!.rpc(
        "reverse_order_transaction",
        {
          p_order_id: req.params.id,
          p_payment_status: "cancelled",
          p_reason: `Pedido cancelado por ${actorName}. Motivo: ${reason}`,
        }
      );
      if (reverseError) {
        console.error("Erro ao estornar pedido cancelado:", reverseError);
        return res.json(mapOrderRow(updated));
      }
      return res.json(mapOrderRow(reversed || updated));
    } catch (error) {
      console.error("Erro ao cancelar pedido:", error);
      return res.status(500).json({ error: "Erro ao cancelar o pedido." });
    }
  }
);

// Comprovante PIX: dono do pedido ou admin, com limite de frequência
// (imagem grande não pode virar enxurrada) e sem desconfirmar pago.
app.put(
  "/api/orders/:id/pix-receipt",
  rateLimit(5, "pix-receipt"),
  ...authenticated,
  async (req, res) => {
  const pixReceipt = req.body?.pixReceipt;
  if (
    typeof pixReceipt !== "string" ||
    !isSafeDataImage(pixReceipt, 1_500_000)
  ) {
    return res.status(400).json({
      error: "Comprovante inválido (envie imagem PNG, JPG ou WebP).",
    });
  }
  try {
    const existing = await fetchOrderById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }
    if (!req.isAdmin && existing.customer_id !== req.authUser!.id) {
      return res
        .status(403)
        .json({ error: "Você só pode enviar comprovante dos seus pedidos." });
    }
    if (existing.status === "Cancelado" || existing.reversed_at) {
      return res.status(409).json({
        error: "Pedido cancelado não recebe comprovante.",
      });
    }
    if (
      existing.pix_confirmed ||
      existing.payment_status === "approved" ||
      existing.payment_status === "paid"
    ) {
      // Reenvio não "desconfirma" pagamento já confirmado/pago.
      return res.status(409).json({
        error: "Pagamento já confirmado. Não é preciso enviar comprovante.",
      });
    }
    const updatedHistory = [
      ...(Array.isArray(existing.status_history) ? existing.status_history : []),
      {
        status: existing.status,
        date: nowStamp(),
        description:
          "Comprovante de pagamento PIX recebido. Aguardando conferência administrativa.",
      },
    ];
    const { data, error } = await supabaseAdmin!
      .from("orders")
      .update({
        pix_receipt: pixReceipt,
        pix_confirmed: false,
        status_history: updatedHistory,
      })
      .eq("id", req.params.id)
      .select()
      .single();
    if (error) throw error;
    return res.json(mapOrderRow(data));
  } catch (error) {
    console.error("Erro ao enviar comprovante PIX:", error);
    return res.status(500).json({ error: "Erro ao enviar comprovante PIX." });
  }
});

async function confirmPixHandler(req: Request, res: Response) {
  try {
    const { data, error } = await supabaseAdmin!.rpc("confirm_pix_payment", {
      p_order_id: req.params.id,
      p_payment_id: null,
      p_provider: "manual_admin",
    });
    if (error) {
      if (String(error.message || "").startsWith("ORDER:")) {
        return res.status(404).json({ error: "Pedido não encontrado." });
      }
      throw error;
    }
    return res.json(mapOrderRow(data));
  } catch (error) {
    console.error("Erro ao confirmar pagamento PIX:", error);
    return res.status(500).json({ error: "Erro ao confirmar pagamento PIX." });
  }
}

// Confirmar PIX: só admin (PUT atual do front + PATCH).
app.put("/api/orders/:id/confirm-pix", rateLimit(30, "confirm-pix"), ...staffOnly, confirmPixHandler);
app.patch("/api/orders/:id/confirm-pix", rateLimit(30, "confirm-pix"), ...staffOnly, confirmPixHandler);


// ---------------------------------------------------------------------------
// WEBHOOK MERCADO PAGO — confirma/estorna PIX de forma idempotente.
// Sem segredo configurado ou assinatura inválida: recusa (fail closed).
// O status é sempre reconsultado na API do MP; o corpo não prova pagamento.
// ---------------------------------------------------------------------------
app.post("/api/webhooks/mercado-pago", async (req, res) => {
  if (!isMercadoPagoPixConfigured) {
    return res.status(503).json({ error: "Webhook de pagamento não configurado." });
  }
  const body = isRecord(req.body) ? req.body : {};
  const dataId =
    (typeof req.query["data.id"] === "string" && req.query["data.id"]) ||
    (isRecord(body.data) && body.data.id !== undefined
      ? String(body.data.id)
      : null) ||
    (typeof req.query.id === "string" ? req.query.id : null);
  const valid = verifyWebhookSignature({
    signatureHeader: req.headers["x-signature"] as string | undefined,
    requestId: req.headers["x-request-id"] as string | undefined,
    dataId,
  });
  if (!valid || !dataId) {
    return res.status(401).json({ error: "Assinatura do webhook inválida." });
  }
  try {
    const payment = await fetchPayment(dataId);
    const orderId = payment.externalReference;
    if (!orderId) {
      return res.json({ received: true, ignored: "sem external_reference" });
    }
    if (payment.status === "approved") {
      // Confere o valor pago contra o total do pedido antes de confirmar.
      const existing = await fetchOrderById(orderId);
      if (
        existing &&
        payment.transactionAmount !== null &&
        Math.abs(payment.transactionAmount - Number(existing.total)) > 0.01
      ) {
        console.error(
          `Webhook MP: valor divergente no pedido ${orderId} ` +
            `(pago ${payment.transactionAmount}, pedido ${existing.total}).`
        );
        return res.json({ received: true, ignored: "valor divergente" });
      }
      const { error } = await supabaseAdmin!.rpc("confirm_pix_payment", {
        p_order_id: orderId,
        p_payment_id: payment.id,
        p_provider: "mercado_pago",
      });
      if (error && !String(error.message || "").startsWith("ORDER:")) throw error;
    } else if (
      ["rejected", "cancelled", "refunded", "charged_back"].includes(
        payment.status
      )
    ) {
      const { error } = await supabaseAdmin!.rpc(
        "reverse_order_transaction",
        {
          p_order_id: orderId,
          p_payment_status: payment.status,
          p_reason: `Pagamento PIX ${payment.status} no Mercado Pago.`,
        }
      );
      if (error && !String(error.message || "").startsWith("ORDER:")) throw error;
    }
    // pending/in_process etc.: nada a fazer ainda.
    return res.json({ received: true });
  } catch (error) {
    console.error("Erro no webhook Mercado Pago:", error);
    // 500 faz o MP reenviar a notificação depois.
    return res.status(500).json({ error: "Erro ao processar webhook." });
  }
});


// ---------------------------------------------------------------------------
// CHAT/ATENDIMENTO — conversa cliente <-> loja (admin responde no painel)
// Tabela public.chat_messages com RLS fechada: só este backend (service_role)
// acessa. O conversation_id (uuid gerado no aparelho do cliente) é o segredo
// da conversa: quem tem o id vê só aquela conversa; não há listagem pública.
// Se a tabela ainda não existir (CHAT_ADMIN.sql não executado), tudo degrada:
// a resposta automática continua e o histórico volta vazio/indisponível.
// ---------------------------------------------------------------------------
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID_RE.test(v);

type ChatSender = "cliente" | "admin" | "sistema";
interface ChatRow {
  id: string;
  conversation_id: string;
  sender: ChatSender;
  customer_name: string | null;
  customer_email: string | null;
  message: string;
  lida_admin: boolean;
  lida_cliente: boolean;
  created_at: string;
  client_message_id?: string | null;
}

function publicChatMessage(row: ChatRow) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    sender: row.sender,
    // Rótulo exibido no chat do cliente: resposta humana é da "Loja".
    authorLabel:
      row.sender === "admin" ? "Loja" : row.sender === "sistema" ? "Capitão Capião" : "Você",
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    text: row.message,
    lidaAdmin: row.lida_admin,
    lidaCliente: row.lida_cliente,
    createdAt: row.created_at,
  };
}

/** Insere mensagens do chat; retorna as linhas ou null se indisponível. */
async function insertChatMessages(
  rows: {
    conversation_id: string;
    sender: ChatSender;
    customer_name?: string | null;
    customer_email?: string | null;
    message: string;
    lida_admin: boolean;
    lida_cliente: boolean;
    client_message_id?: string | null;
  }[]
): Promise<ChatRow[] | null> {
  if (!supabaseAdmin) return null;
  try {
    let { data, error } = await supabaseAdmin
      .from("chat_messages")
      .insert(rows)
      .select("*");
    if (error && isMissingDbObject(error) && rows.some(r => r.client_message_id)) {
      // CORRECOES_MEDIAS.sql ainda não executado: grava sem a chave.
      const legacyRows = rows.map(({ client_message_id: _ignored, ...rest }) => rest);
      ({ data, error } = await supabaseAdmin
        .from("chat_messages")
        .insert(legacyRows)
        .select("*"));
    }
    if (error) throw error;
    return (data || []) as ChatRow[];
  } catch (err: any) {
    // Corrida com a mesma chave: devolve a mensagem que já entrou.
    const clientRow = rows.find(r => r.client_message_id);
    if (err?.code === "23505" && clientRow) {
      const { data } = await supabaseAdmin
        .from("chat_messages")
        .select("*")
        .eq("conversation_id", clientRow.conversation_id)
        .eq("client_message_id", clientRow.client_message_id)
        .maybeSingle();
      if (data) return [data as ChatRow];
    }
    // Tabela ainda não criada ou banco fora: chat automático não pode quebrar.
    console.error("Chat: não foi possível gravar a conversa:", err);
    return null;
  }
}

// Regra do dono: resposta automática (IA/fallback) SÓ na primeira mensagem
// do cliente. Depois, quem responde é a loja (admin). Se a loja demorar
// mais de 10 min para responder, entra UMA mensagem programada de espera
// por período de espera — sem cron: a checagem é preguiçosa, feita nos
// endpoints que já são chamados (polling do cliente, POST e lista admin).
const CHAT_WAIT_MS = 10 * 60 * 1000;
export const CHAT_WAIT_MESSAGE =
  "Obrigado pela paciência! Ainda estamos verificando sua mensagem e já te respondemos por aqui.";

/** Linhas recentes da conversa (asc) ou null se tabela/banco indisponível. */
async function fetchChatRows(
  conversationId: string,
  limit = 200
): Promise<ChatRow[] | null> {
  if (!supabaseAdmin) return null;
  try {
    const { data, error } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return ((data || []) as ChatRow[]).reverse();
  } catch (err) {
    console.error("Chat: conversa indisponível:", err);
    return null;
  }
}

/**
 * Decide se cabe a mensagem de espera. Período de espera = trecho após a
 * última resposta da loja (admin). Dentro dele: se já houve mensagem de
 * espera, não repete; mensagens do cliente após a última resposta
 * automática (sistema) estão sem resposta — se a mais antiga delas tem
 * mais de 10 min, retorna essa mensagem (âncora do período).
 */
export function chatWaitAnchor(rows: ChatRow[], now = Date.now()): ChatRow | null {
  let segmentStart = 0;
  rows.forEach((row, i) => {
    if (row.sender === "admin") segmentStart = i + 1;
  });
  const segment = rows.slice(segmentStart);
  if (segment.some(r => r.sender === "sistema" && r.message === CHAT_WAIT_MESSAGE)) {
    return null;
  }
  let afterAuto = 0;
  segment.forEach((row, i) => {
    if (row.sender === "sistema") afterAuto = i + 1;
  });
  const unanswered = segment.slice(afterAuto).filter(r => r.sender === "cliente");
  if (!unanswered.length) return null;
  const anchor = unanswered[0];
  const anchorAt = new Date(anchor.created_at).getTime();
  if (!Number.isFinite(anchorAt) || now - anchorAt <= CHAT_WAIT_MS) return null;
  return anchor;
}

/**
 * Insere a mensagem de espera se devida. Idempotente mesmo com chamadas
 * simultâneas: o id é determinístico (hash conversa + mensagem-âncora) e o
 * upsert ignora duplicado — no máximo uma por período de espera. Só volta
 * a caber depois que a loja responder e o cliente mandar outra mensagem
 * que também fique >10 min sem resposta (nova âncora, novo período).
 */
async function maybeInsertChatWaitMessage(
  conversationId: string,
  rows: ChatRow[]
): Promise<ChatRow | null> {
  if (!supabaseAdmin) return null;
  const anchor = chatWaitAnchor(rows);
  if (!anchor) return null;
  const hash = crypto
    .createHash("sha256")
    .update(`chat-wait:${conversationId}:${anchor.id}`)
    .digest("hex");
  const deterministicId =
    `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-` +
    `a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  try {
    const { data, error } = await supabaseAdmin
      .from("chat_messages")
      .upsert(
        {
          id: deterministicId,
          conversation_id: conversationId,
          sender: "sistema",
          message: CHAT_WAIT_MESSAGE,
          lida_admin: true,
          lida_cliente: false,
        },
        { onConflict: "id", ignoreDuplicates: true }
      )
      .select("*");
    if (error) throw error;
    return ((data || []) as ChatRow[])[0] ?? null;
  } catch (err) {
    console.error("Chat: mensagem de espera não inserida:", err);
    return null;
  }
}

/**
 * Identidade opcional do cliente logado (Bearer válido). Token inválido ou
 * ausente = visitante; nunca derruba o chat. E-mail vem do token (não do
 * corpo) e o nome, do perfil — sem confiar em nome/e-mail enviados soltos.
 */
async function optionalChatIdentity(
  req: Request
): Promise<{ name: string | null; email: string | null }> {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (!supabaseAdmin || scheme !== "Bearer" || !token) {
    return { name: null, email: null };
  }
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) return { name: null, email: null };
    let name: string | null = null;
    const { data: profile } = await supabaseAdmin
      .from("customers")
      .select("name")
      .eq("id", data.user.id)
      .maybeSingle();
    if (profile?.name) name = cleanString(profile.name, 120);
    if (!name) {
      const metaName = (data.user.user_metadata as any)?.name;
      name = cleanString(metaName, 120);
    }
    return { name, email: data.user.email ?? null };
  } catch {
    return { name: null, email: null };
  }
}

// ---------------------------------------------------------------------------
// CHAT DE SUPORTE (público, com rate limit e tamanho máximo)
// ---------------------------------------------------------------------------
// Chat é público e chama IA paga: limite apertado por IP (10/min) e
// mensagem curta (1.000 caracteres). Sem histórico no endpoint — cada
// chamada leva só a mensagem atual, então não há histórico para limitar.
app.post("/api/chat", rateLimit(10, "chat"), async (req, res) => {
  const message = cleanString(req.body?.message, 1000);
  if (!message) {
    return res.status(400).json({ error: "Mensagem é obrigatória." });
  }
  // Conversa do aparelho: uuid válido ou gera um novo e devolve pro cliente
  // guardar. Id malformado é erro do cliente, não vira conversa nova calada.
  let conversationId: string;
  if (req.body?.conversationId === undefined || req.body?.conversationId === null || req.body?.conversationId === "") {
    conversationId = crypto.randomUUID();
  } else if (isUuid(req.body.conversationId)) {
    conversationId = req.body.conversationId;
  } else {
    return res.status(400).json({ error: "Conversa inválida." });
  }
  const identity = await optionalChatIdentity(req);
  // Idempotência da mensagem: retry após timeout reusa a mesma chave e
  // recebe a mensagem já gravada, sem duplicar na conversa.
  const clientMessageId = parseIdempotencyKey(req);

  // Histórico decide a regra: automática só na 1ª mensagem do cliente.
  // Sem tabela/banco, degrada para o comportamento antigo (automática) —
  // o front também segura a repetição pelo histórico local da sessão.
  const existingRows = await fetchChatRows(conversationId);
  if (existingRows && clientMessageId) {
    const dupIndex = existingRows.findIndex(
      r => r.sender === "cliente" && r.client_message_id === clientMessageId
    );
    if (dupIndex >= 0) {
      const dupRows = existingRows.slice(dupIndex, dupIndex + 2);
      const autoRow = dupRows.find(r => r.sender === "sistema");
      return res.json({
        text: autoRow ? autoRow.message : null,
        autoReply: Boolean(autoRow),
        waitingForStore: !autoRow,
        conversationId,
        saved: true,
        duplicate: true,
        messages: dupRows.map(publicChatMessage),
      });
    }
  }
  if (existingRows) {
    // Checagem preguiçosa da espera antes de gravar a nova mensagem.
    await maybeInsertChatWaitMessage(conversationId, existingRows);
  }
  const isFirstCustomerMessage = existingRows
    ? !existingRows.some(r => r.sender === "cliente")
    : true;

  if (!isFirstCustomerMessage) {
    // Da 2ª em diante: nada de automática imediata. Grava e aguarda a loja;
    // se passar de 10 min sem resposta, a mensagem de espera entra na
    // próxima checagem (polling do cliente ou lista do admin).
    const saved = await insertChatMessages([
      { conversation_id: conversationId, sender: "cliente", customer_name: identity.name, customer_email: identity.email, message, lida_admin: false, lida_cliente: true, client_message_id: clientMessageId },
    ]);
    return res.json({
      text: null,
      autoReply: false,
      waitingForStore: true,
      conversationId,
      saved: Boolean(saved),
      messages: saved ? saved.map(publicChatMessage) : [],
    });
  }

  let reply: string | null = null;

  if (aiClient) {
    try {
      const whatsapp = await readWhatsappNumber();
      const { status: chatStoreStatus } = await readStoreStatus();
      const storeStatusLine = chatStoreStatus.open
        ? `- A loja está ABERTA no momento para pedidos pelo site.`
        : `- A loja está FECHADA no momento. Mensagem oficial: "${chatStoreStatus.closedMessage}" Pedidos pelo Mercado Livre são aceitos e entregues quando a loja reabrir; pedido direto pelo site fica bloqueado até reabrir. Não invente horário de reabertura.`;
      const whatsappLine = whatsapp.number
        ? `- WhatsApp oficial da loja: ${formatWhatsappDisplay(whatsapp.number)} (https://wa.me/${whatsapp.number}). Pode passar esse número quando pedirem contato; nunca invente outro telefone, endereço ou horário.`
        : `- A loja não publica WhatsApp no momento: não invente telefone, endereço ou horário.`;
      const systemInstruction = `Você é o Capitão Capião, a capivara mascote e assistente virtual da Capitão Embalagens, loja de artigos de papelaria e embalagens.
${whatsappLine}
${storeStatusLine}

Seu tom é extremamente acolhedor, profissional, alegre e ligeiramente carismático (você pode fazer trocadilhos saudáveis com capivaras ou papelaria de vez em quando, mas sempre focando em resolver o problema do cliente de maneira clara, objetiva e em português do Brasil).

Políticas e Informações Úteis da Loja:
- Frete e Entrega: retirada sem custo de frete; entrega local por R$ 10,00; transportadora por R$ 19,90. Não prometa cidade, endereço, prazo, transportadora específica nem cobertura — o prazo é confirmado pela loja após o pedido.
- Cupons: podem existir cupons ativos; o cliente digita o código no carrinho e o sistema valida. Não prometa códigos nem percentuais específicos.
- Formas de Pagamento: PIX pelo Mercado Pago quando disponível no checkout (QR Code gerado após finalizar o pedido) ou pagamento na entrega/retirada. Não prometa desconto no PIX, cartão online nem boleto.
- Cashback e Fidelidade: Todas as compras rendem 5% de cashback direto no perfil do cliente, aplicado de forma automática em fechar qualquer carrinho posterior. Não prometa validade, brindes ou troca por produtos.
- Produtos: o catálogo real é o da loja (cadastrado pela administração). Nunca invente nomes, preços ou estoque de produtos; se não souber, oriente o cliente a conferir o catálogo na loja.

Responda à mensagem do usuário respeitando este contexto de forma concisa (máximo de 3 parágrafos).`;

      // Timeout: IA lenta não pode deixar o cliente sem resposta — cai no fallback.
      const response = await Promise.race([
        aiClient.models.generateContent({
          model: "gemini-3.5-flash",
          contents: message,
          config: { systemInstruction },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("timeout do chat")), 12000)
        ),
      ]);
      reply =
        response.text ||
        "Entendi perfeitamente! Como assistente virtual da Capitão Embalagens, estou aqui para ajudar.";
    } catch (geminiError) {
      console.error(
        "Erro interno ao chamar a API Gemini, acionando fallback inteligente:",
        geminiError
      );
    }
  }

  if (reply) {
    const saved = await insertChatMessages([
      { conversation_id: conversationId, sender: "cliente", customer_name: identity.name, customer_email: identity.email, message, lida_admin: false, lida_cliente: true, client_message_id: clientMessageId },
      { conversation_id: conversationId, sender: "sistema", message: reply.slice(0, 2000), lida_admin: true, lida_cliente: true },
    ]);
    return res.json({
      text: reply,
      autoReply: true,
      waitingForStore: false,
      conversationId,
      saved: Boolean(saved),
      messages: saved ? saved.map(publicChatMessage) : [],
    });
  }

  // Fallback inteligente baseado em regras (sem IA configurada ou IA fora):
  // resposta útil e honesta, sem inventar prazo, endereço ou produto.
  // WhatsApp oficial informado pelo Gleison em 2026-12-29.
  const txt = message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const { status: fallbackStoreStatus } = await readStoreStatus();
  reply =
    "Posso ajudar com produtos do catálogo, entrega, pagamento, cupom e cashback. Confira produtos, preços e estoque na busca da loja — se um item não aparecer, ele ainda não está cadastrado para venda.";
  if (!fallbackStoreStatus.open && /(horario|abert|fechad|funciona|atendendo|pedido|comprar|entrega)/.test(txt)) {
    reply = `A loja está fechada no momento. ${fallbackStoreStatus.closedMessage}`;
  } else
  if (/(^|\b)(oi|ola|bom dia|boa tarde|boa noite)\b/.test(txt)) {
    reply =
      "Olá! Seja bem-vindo à Capitão Embalagens. Pergunte sobre produtos, entrega, pagamento, cupom ou cashback que eu te ajudo.";
  } else if (/(frete|entrega|envio|enviar|retirada|prazo|transportadora)/.test(txt)) {
    reply =
      "No checkout: retirada sem custo de frete, entrega local por R$ 10,00 ou transportadora por R$ 19,90. O prazo é confirmado pela loja após o pedido; acompanhe o status em Minha Conta.";
  } else if (/(pagamento|pix|cartao|boleto|pagar|parcela)/.test(txt)) {
    reply =
      "No checkout você pode pagar via PIX pelo Mercado Pago (quando disponível, o QR Code aparece após finalizar o pedido) ou pagar na entrega/retirada.";
  } else if (/(cupom|desconto|promocao|oferta)/.test(txt)) {
    reply =
      "Se você tiver um código de cupom, digite no campo de cupom do carrinho: o sistema valida na hora e mostra o desconto antes de finalizar. Promoções de produto aparecem no sino da loja.";
  } else if (/(cashback|fidelidade|pontos|vantagens)/.test(txt)) {
    reply =
      "Cada compra devolve 5% do valor em cashback na sua conta, aplicado automaticamente no fechamento do próximo carrinho. O saldo aparece no seu perfil.";
  } else if (/(pedido|status|rastreio|comprei|minha compra)/.test(txt)) {
    reply =
      "Você acompanha o status do seu pedido em Minha Conta, no histórico de pedidos. Se precisar de ajuda com um pedido específico, tenha o número dele em mãos ao falar com a loja.";
  } else if (/(troca|devolu|reembolso|arrepend)/.test(txt)) {
    reply =
      "Para troca ou devolução, fale com a loja com o número do pedido em mãos — a equipe confirma as condições do seu caso. Não finalize uma nova compra antes dessa confirmação.";
  } else if (/(horario|endereco|onde fica|loja fisica|telefone|whatsapp|contato|atendente|humano)/.test(txt)) {
    const whatsapp = await readWhatsappNumber();
    reply = whatsapp.number
      ? `Você pode falar com a loja pelo WhatsApp ${formatWhatsappDisplay(whatsapp.number)}: https://wa.me/${whatsapp.number}. Este atendimento online também ajuda com catálogo, entrega, pagamento, cupom e cashback. Horário e endereço de retirada são os informados pela loja no checkout e na sua conta.`
      : "Este atendimento online ajuda com catálogo, entrega, pagamento, cupom e cashback. Horário e endereço de retirada são os informados pela loja no checkout e na sua conta.";
  } else if (/(obrigad|valeu|agradec)/.test(txt)) {
    reply = "Por nada! Se precisar de mais alguma coisa sobre produtos, entrega ou pagamento, é só perguntar.";
  }

  const saved = await insertChatMessages([
    { conversation_id: conversationId, sender: "cliente", customer_name: identity.name, customer_email: identity.email, message, lida_admin: false, lida_cliente: true, client_message_id: clientMessageId },
    { conversation_id: conversationId, sender: "sistema", message: (reply || "").slice(0, 2000), lida_admin: true, lida_cliente: true },
  ]);
  return res.json({
    text: reply,
    autoReply: true,
    waitingForStore: false,
    conversationId,
    saved: Boolean(saved),
    messages: saved ? saved.map(publicChatMessage) : [],
  });
});

// Histórico da conversa do próprio cliente (só aquela; id é o segredo).
// Polling leve do front com o chat aberto: limite generoso, mas com teto.
app.get("/api/chat/messages", rateLimit(60, "chat-history"), async (req, res) => {
  const conversationId = req.query.conversation_id;
  if (!isUuid(conversationId)) {
    return res.status(400).json({ error: "Conversa inválida." });
  }
  if (!supabaseAdmin) return res.json({ messages: [], available: false });
  const rows = await fetchChatRows(conversationId);
  if (!rows) return res.json({ messages: [], available: false });
  // Polling do cliente (15s com chat aberto) é o relógio da mensagem de
  // espera: passou de 10 min sem resposta da loja, ela entra agora.
  const waitMessage = await maybeInsertChatWaitMessage(conversationId, rows);
  if (waitMessage) rows.push(waitMessage);
  // Cliente viu as respostas da loja/espera: marca lidas (best-effort).
  if (rows.some(r => r.sender !== "cliente" && !r.lida_cliente)) {
    await supabaseAdmin
      .from("chat_messages")
      .update({ lida_cliente: true })
      .eq("conversation_id", conversationId)
      .neq("sender", "cliente")
      .eq("lida_cliente", false);
    rows.forEach(r => { if (r.sender !== "cliente") r.lida_cliente = true; });
  }
  return res.json({ messages: rows.map(publicChatMessage), available: true });
});

// ---------------------------------------------------------------------------
// ATENDIMENTO NO ADMIN (só admin): lista, conversa, responder, marcar lida
// ---------------------------------------------------------------------------
app.get("/api/admin/chat", ...staffOnly, rateLimit(60, "admin-chat"), async (_req, res) => {
  if (!supabaseAdmin) return res.json({ conversations: [], available: false, unreadTotal: 0 });
  try {
    const { data, error } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (error) throw error;
    const allRows = (data || []) as ChatRow[];
    // Checagem preguiçosa da espera em todas as conversas recentes: quem
    // está há >10 min sem resposta da loja ganha a mensagem programada
    // (idempotente — uma por período de espera).
    const rowsByConversation = new Map<string, ChatRow[]>();
    for (const row of [...allRows].reverse()) {
      const list = rowsByConversation.get(row.conversation_id) || [];
      list.push(row);
      rowsByConversation.set(row.conversation_id, list);
    }
    const waitMessages = (
      await Promise.all(
        [...rowsByConversation.entries()].map(([id, rows]) =>
          maybeInsertChatWaitMessage(id, rows)
        )
      )
    ).filter((r): r is ChatRow => Boolean(r));
    // Mais recentes primeiro, como a consulta original.
    const rowsDesc = [...waitMessages, ...allRows].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    const byConversation = new Map<string, {
      conversationId: string;
      customerName: string | null;
      customerEmail: string | null;
      lastMessage: string;
      lastSender: ChatSender;
      lastAt: string;
      unread: number;
      total: number;
    }>();
    for (const row of rowsDesc) {
      let conv = byConversation.get(row.conversation_id);
      if (!conv) {
        conv = {
          conversationId: row.conversation_id,
          customerName: null,
          customerEmail: null,
          lastMessage: row.message,
          lastSender: row.sender,
          lastAt: row.created_at,
          unread: 0,
          total: 0,
        };
        byConversation.set(row.conversation_id, conv);
      }
      conv.total += 1;
      if (row.sender === "cliente" && !row.lida_admin) conv.unread += 1;
      if (!conv.customerName && row.customer_name) conv.customerName = row.customer_name;
      if (!conv.customerEmail && row.customer_email) conv.customerEmail = row.customer_email;
    }
    const conversations = [...byConversation.values()].slice(0, 100);
    return res.json({
      conversations,
      available: true,
      unreadTotal: conversations.reduce((sum, c) => sum + c.unread, 0),
    });
  } catch (err) {
    console.error("Admin chat: lista indisponível:", err);
    return res.json({ conversations: [], available: false, unreadTotal: 0 });
  }
});

app.get("/api/admin/chat/:conversation_id", ...staffOnly, rateLimit(60, "admin-chat"), async (req, res) => {
  const conversationId = req.params.conversation_id;
  if (!isUuid(conversationId)) {
    return res.status(400).json({ error: "Conversa inválida." });
  }
  if (!supabaseAdmin) return res.json({ messages: [], available: false });
  try {
    const { data, error } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(200);
    if (error) throw error;
    const rows = (data || []) as ChatRow[];
    // Abrir a conversa também dispara a checagem da mensagem de espera.
    const waitMessage = await maybeInsertChatWaitMessage(conversationId, rows);
    if (waitMessage) rows.push(waitMessage);
    // Admin abriu a conversa: mensagens do cliente viram lidas.
    if (rows.some(r => r.sender === "cliente" && !r.lida_admin)) {
      await supabaseAdmin
        .from("chat_messages")
        .update({ lida_admin: true })
        .eq("conversation_id", conversationId)
        .eq("sender", "cliente")
        .eq("lida_admin", false);
      rows.forEach(r => { if (r.sender === "cliente") r.lida_admin = true; });
    }
    return res.json({ messages: rows.map(publicChatMessage), available: true });
  } catch (err) {
    console.error("Admin chat: conversa indisponível:", err);
    return res.json({ messages: [], available: false });
  }
});

app.post("/api/admin/chat/:conversation_id/reply", ...staffOnly, rateLimit(60, "admin-chat"), async (req, res) => {
  const conversationId = req.params.conversation_id;
  if (!isUuid(conversationId)) {
    return res.status(400).json({ error: "Conversa inválida." });
  }
  const message = cleanString(req.body?.message, 1000);
  if (!message) {
    return res.status(400).json({ error: "Mensagem é obrigatória." });
  }
  const saved = await insertChatMessages([
    { conversation_id: conversationId, sender: "admin", message, lida_admin: true, lida_cliente: false },
  ]);
  if (!saved || saved.length === 0) {
    return res.status(503).json({
      error: "Atendimento indisponível no momento. Verifique se a tabela do chat foi criada no banco.",
    });
  }
  // Responder também marca as mensagens do cliente como lidas.
  if (supabaseAdmin) {
    await supabaseAdmin
      .from("chat_messages")
      .update({ lida_admin: true })
      .eq("conversation_id", conversationId)
      .eq("sender", "cliente")
      .eq("lida_admin", false);
  }
  return res.status(201).json({ message: publicChatMessage(saved[0]) });
});

app.post("/api/admin/chat/:conversation_id/read", ...staffOnly, rateLimit(60, "admin-chat"), async (req, res) => {
  const conversationId = req.params.conversation_id;
  if (!isUuid(conversationId)) {
    return res.status(400).json({ error: "Conversa inválida." });
  }
  if (!supabaseAdmin) return res.json({ ok: false, available: false });
  try {
    const { error } = await supabaseAdmin
      .from("chat_messages")
      .update({ lida_admin: true })
      .eq("conversation_id", conversationId)
      .eq("sender", "cliente")
      .eq("lida_admin", false);
    if (error) throw error;
    return res.json({ ok: true, available: true });
  } catch (err) {
    console.error("Admin chat: marcar lida indisponível:", err);
    return res.json({ ok: false, available: false });
  }
});


// ---------------------------------------------------------------------------
// MOTOBOYS (entregadores)
// Gerente e administrador gerenciam o cadastro; atendente só visualiza
// (sem CPF nem chave PIX) para atribuir ao pedido de delivery.
// Tabela public.couriers com RLS fechada (MOTOBOYS.sql): só o backend
// acessa. Sem o SQL executado, available=false e nada é criado/alterado.
// CPF e chave PIX são dados pessoais: nunca logar, nunca na comanda nem
// no snapshot gravado no pedido (só nome/telefone/placa/tipo).
// ---------------------------------------------------------------------------
type CourierVehicleType = "moto" | "bike" | "carro";
const COURIER_VEHICLE_TYPES: CourierVehicleType[] = ["moto", "bike", "carro"];

const COURIERS_UNAVAILABLE = {
  error: "Motoboys ainda não ativados no banco. Execute o arquivo MOTOBOYS.sql no SQL Editor do Supabase e tente de novo.",
  code: "COURIERS_SQL_PENDING",
};

function mapCourierRow(row: any, includePrivate: boolean) {
  return {
    id: String(row.id),
    name: row.name || "",
    phone: row.phone || "",
    ...(includePrivate ? { cpf: row.cpf || null } : {}),
    plate: row.plate || "",
    vehicleType: (COURIER_VEHICLE_TYPES.includes(row.vehicle_type)
      ? row.vehicle_type
      : "moto") as CourierVehicleType,
    ...(includePrivate ? { pixKey: row.pix_key || null } : {}),
    active: row.active !== false,
    note: row.note || "",
    createdAt: row.created_at || undefined,
    updatedAt: row.updated_at || undefined,
  };
}

async function fetchCouriers(): Promise<{ available: boolean; rows: any[] }> {
  const { data, error } = await supabaseAdmin!
    .from("couriers")
    .select("*")
    .order("active", { ascending: false })
    .order("name", { ascending: true })
    .limit(500);
  if (error && isMissingDbObject(error)) return { available: false, rows: [] };
  if (error) throw error;
  return { available: true, rows: data || [] };
}

type CourierInput =
  | { ok: true; fields: Record<string, unknown> }
  | { ok: false; error: string };

/** Valida o cadastro do motoboy (criar ou editar; partial = só enviados). */
function parseCourierInput(body: Record<string, unknown>, partial: boolean): CourierInput {
  const fields: Record<string, unknown> = {};
  const has = (key: string) => body[key] !== undefined;

  if (!partial || has("name")) {
    const name = cleanString(body.name, 120);
    if (!name) return { ok: false, error: "Informe o nome do motoboy." };
    fields.name = name;
  }
  if (!partial || has("phone")) {
    const raw = typeof body.phone === "string" ? body.phone.trim() : "";
    const digits = raw.replace(/\D/g, "");
    if (raw && (digits.length < 10 || digits.length > 13)) {
      return { ok: false, error: "Telefone/WhatsApp inválido: informe com DDD." };
    }
    fields.phone = raw.slice(0, 30);
  }
  if (has("cpf")) {
    const raw = typeof body.cpf === "string" ? body.cpf.trim() : "";
    if (!raw) {
      fields.cpf = null;
    } else {
      const cpf = validCpfDigits(raw);
      if (!cpf) return { ok: false, error: "CPF do motoboy inválido. Confira o número ou deixe em branco." };
      fields.cpf = cpf;
    }
  } else if (!partial) {
    fields.cpf = null;
  }
  if (!partial || has("plate")) {
    const plate = (typeof body.plate === "string" ? body.plate : "")
      .toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);
    if (plate && plate.length < 6) {
      return { ok: false, error: "Placa inválida: informe a placa completa ou deixe em branco." };
    }
    fields.plate = plate;
  }
  if (!partial || has("vehicleType")) {
    const vehicleType = body.vehicleType ?? body.vehicle_type ?? "moto";
    if (!COURIER_VEHICLE_TYPES.includes(vehicleType as CourierVehicleType)) {
      return { ok: false, error: "Tipo de veículo inválido: moto, bike ou carro." };
    }
    fields.vehicle_type = vehicleType;
  }
  if (has("pixKey") || has("pix_key")) {
    const raw = body.pixKey ?? body.pix_key;
    const pixKey = typeof raw === "string" ? raw.trim().slice(0, 140) : "";
    fields.pix_key = pixKey || null;
  } else if (!partial) {
    fields.pix_key = null;
  }
  if (!partial || has("active")) {
    if (body.active !== undefined && typeof body.active !== "boolean") {
      return { ok: false, error: "Informe se o motoboy está ativo ou inativo." };
    }
    fields.active = body.active !== false;
  }
  if (!partial || has("note")) {
    fields.note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  }
  return { ok: true, fields };
}

const couriersPayload = (req: Request, available: boolean, rows: any[]) => ({
  available,
  // CPF/PIX só para gerente e administrador; atendente vê o básico
  // (nome, telefone, placa, tipo) para atribuir a entrega.
  couriers: rows.map(row => mapCourierRow(row, req.staffRole !== "atendente")),
});

app.get("/api/admin/couriers", ...staffOnly, rateLimit(60, "admin-couriers"), async (req, res) => {
  try {
    const { available, rows } = await fetchCouriers();
    return res.json(couriersPayload(req, available, rows));
  } catch (error) {
    console.error("Erro ao listar motoboys:", error);
    return res.status(500).json({ error: "Erro ao listar os motoboys." });
  }
});

app.post("/api/admin/couriers", ...managerOnly, rateLimit(30, "admin-couriers"), async (req, res) => {
  try {
    const { available } = await fetchCouriers();
    if (!available) return res.status(503).json(COURIERS_UNAVAILABLE);
    const parsed = parseCourierInput(isRecord(req.body) ? req.body : {}, false);
    if (!parsed.ok) return res.status(400).json({ error: "error" in parsed ? parsed.error : "Dados do motoboy inválidos." });
    const id = `motoboy-${crypto.randomUUID()}`;
    const { error } = await supabaseAdmin!
      .from("couriers")
      .insert({ id, ...parsed.fields });
    if (error) throw error;
    const fresh = await fetchCouriers();
    return res.status(201).json(couriersPayload(req, fresh.available, fresh.rows));
  } catch (error) {
    console.error("Erro ao cadastrar motoboy:", error);
    return res.status(500).json({ error: "Erro ao cadastrar o motoboy." });
  }
});

app.patch("/api/admin/couriers/:id", ...managerOnly, rateLimit(30, "admin-couriers"), async (req, res) => {
  try {
    const { available } = await fetchCouriers();
    if (!available) return res.status(503).json(COURIERS_UNAVAILABLE);
    const parsed = parseCourierInput(isRecord(req.body) ? req.body : {}, true);
    if (!parsed.ok) return res.status(400).json({ error: "error" in parsed ? parsed.error : "Dados do motoboy inválidos." });
    if (Object.keys(parsed.fields).length === 0) {
      return res.status(400).json({ error: "Nada para alterar no cadastro do motoboy." });
    }
    const { data, error } = await supabaseAdmin!
      .from("couriers")
      .update({ ...parsed.fields, updated_at: new Date().toISOString() })
      .eq("id", req.params.id)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Motoboy não encontrado." });
    const fresh = await fetchCouriers();
    return res.json(couriersPayload(req, fresh.available, fresh.rows));
  } catch (error) {
    console.error("Erro ao editar motoboy:", error);
    return res.status(500).json({ error: "Erro ao editar o motoboy." });
  }
});

app.delete("/api/admin/couriers/:id", ...managerOnly, rateLimit(30, "admin-couriers"), async (req, res) => {
  try {
    const { available } = await fetchCouriers();
    if (!available) return res.status(503).json(COURIERS_UNAVAILABLE);
    const { data, error } = await supabaseAdmin!
      .from("couriers")
      .delete()
      .eq("id", req.params.id)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Motoboy não encontrado." });
    // Pedidos antigos guardam o snapshot (nome/telefone/placa): excluir o
    // cadastro não apaga quem entregou.
    const fresh = await fetchCouriers();
    return res.json(couriersPayload(req, fresh.available, fresh.rows));
  } catch (error) {
    console.error("Erro ao excluir motoboy:", error);
    return res.status(500).json({ error: "Erro ao excluir o motoboy." });
  }
});

/**
 * Atribuir/remover o motoboy de um pedido de delivery (equipe).
 * Retirada e Balcão não têm motoboy. O snapshot no pedido leva só
 * nome/telefone/placa/tipo — CPF e PIX nunca saem do cadastro.
 */
app.patch(
  "/api/orders/:id/courier",
  rateLimit(60, "order-courier"),
  ...staffOnly,
  async (req, res) => {
    const courierIdRaw = isRecord(req.body) ? req.body.courierId ?? req.body.courier_id : undefined;
    const courierId =
      courierIdRaw === null || courierIdRaw === "" ? null : cleanString(courierIdRaw, 100);
    if (courierIdRaw !== null && courierIdRaw !== "" && !courierId) {
      return res.status(400).json({ error: "Motoboy inválido." });
    }
    try {
      const existing = await fetchOrderById(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Pedido não encontrado." });
      }
      if (existing.status === "Cancelado" || existing.reversed_at) {
        return res.status(409).json({ error: "Pedido cancelado não recebe motoboy." });
      }
      const delivery = findDeliveryOption(
        resolveDeliveryOptions(DEFAULT_DELIVERY_SETTINGS),
        existing.delivery_option
      );
      if (!delivery?.requiresAddress) {
        return res.status(400).json({
          error: "Pedido de retirada/balcão não tem motoboy. Atribua só em pedido de delivery.",
        });
      }
      const address = { ...(isRecord(existing.address) ? existing.address : {}) };
      let description: string;
      if (courierId === null) {
        delete address.courier;
        description = "Motoboy removido do pedido pela equipe.";
      } else {
        const { available, rows } = await fetchCouriers();
        if (!available) return res.status(503).json(COURIERS_UNAVAILABLE);
        const courier = rows.find(row => String(row.id) === courierId);
        if (!courier) {
          return res.status(404).json({ error: "Motoboy não encontrado. Confira o cadastro." });
        }
        if (courier.active === false) {
          return res.status(409).json({
            error: `${courier.name} está inativo. Reative no cadastro de motoboys ou escolha outro.`,
          });
        }
        address.courier = {
          id: String(courier.id),
          name: courier.name || "",
          phone: courier.phone || "",
          plate: courier.plate || "",
          vehicleType: COURIER_VEHICLE_TYPES.includes(courier.vehicle_type)
            ? courier.vehicle_type
            : "moto",
          assignedByName: req.staffName || "Equipe da loja",
          assignedAt: new Date().toISOString(),
        };
        description = `Entrega atribuída ao motoboy ${courier.name}.`;
      }
      const history = [
        ...(Array.isArray(existing.status_history) ? existing.status_history : []),
        { status: existing.status, date: nowStamp(), description },
      ];
      const { data, error } = await supabaseAdmin!
        .from("orders")
        .update({ address, status_history: history })
        .eq("id", req.params.id)
        .select()
        .single();
      if (error) throw error;
      return res.json(mapOrderRow(data));
    } catch (error) {
      console.error("Erro ao atribuir motoboy ao pedido:", error);
      return res.status(500).json({ error: "Erro ao atribuir o motoboy ao pedido." });
    }
  }
);

// ---------------------------------------------------------------------------
// EQUIPE E PERFIS (só administrador)
// Papéis em public.admins.role: admin | gerente | atendente (+ name/active).
// Sem o PERFIS.sql executado, available=false e nada é criado/alterado —
// quem já está em admins segue administrador total (ver lookupStaff).
// Criação de login via Supabase Auth Admin API (service_role, só servidor);
// a senha inicial nunca é registrada em log nem devolvida na resposta.
// ---------------------------------------------------------------------------
interface TeamProfile {
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  active: boolean;
  isSelf: boolean;
}

async function fetchTeamRows(): Promise<{ available: boolean; rows: any[] }> {
  const { data, error } = await supabaseAdmin!
    .from("admins")
    .select("user_id, role, name, active, created_at")
    .order("created_at", { ascending: true });
  if (error && isMissingRoleColumn(error)) {
    const legacy = await supabaseAdmin!
      .from("admins").select("user_id, created_at").order("created_at", { ascending: true });
    if (legacy.error) throw legacy.error;
    return {
      available: false,
      rows: (legacy.data || []).map((r: any) => ({ ...r, role: "admin", name: null, active: true })),
    };
  }
  if (error) throw error;
  return { available: true, rows: data || [] };
}

async function toTeamProfiles(rows: any[], selfId: string): Promise<TeamProfile[]> {
  const profiles: TeamProfile[] = [];
  for (const row of rows) {
    let email = "";
    let metaName = "";
    try {
      const { data } = await supabaseAdmin!.auth.admin.getUserById(row.user_id);
      email = data?.user?.email || "";
      metaName = (data?.user?.user_metadata?.name as string) || "";
    } catch { /* e-mail fica vazio; perfil continua listado pelo id */ }
    profiles.push({
      userId: row.user_id,
      name: (typeof row.name === "string" && row.name.trim()) || metaName || email || "Sem nome",
      email,
      role: (["admin", "gerente", "atendente"].includes(row.role) ? row.role : "admin") as StaffRole,
      active: row.active !== false,
      isSelf: row.user_id === selfId,
    });
  }
  return profiles;
}

const TEAM_UNAVAILABLE = {
  error: "Perfis ainda não ativados no banco. Execute o arquivo PERFIS.sql no SQL Editor do Supabase e tente de novo.",
};

app.get("/api/admin/team", ...adminOnly, rateLimit(60, "admin-team"), async (req, res) => {
  try {
    const { available, rows } = await fetchTeamRows();
    return res.json({ available, profiles: await toTeamProfiles(rows, req.authUser!.id) });
  } catch (error) {
    console.error("Erro ao listar equipe:", error);
    return res.status(500).json({ error: "Erro ao listar a equipe." });
  }
});

app.post("/api/admin/team", ...adminOnly, rateLimit(10, "admin-team-create"), async (req, res) => {
  try {
    const { available, rows } = await fetchTeamRows();
    if (!available) return res.status(503).json(TEAM_UNAVAILABLE);
    const body = isRecord(req.body) ? req.body : {};
    const name = cleanString(body.name, 120);
    const emailRaw = cleanString(body.email, 254);
    const email = emailRaw ? emailRaw.toLowerCase() : null;
    const password = typeof body.password === "string" ? body.password : "";
    const role = body.role;
    if (!name) return res.status(400).json({ error: "Informe o nome da pessoa." });
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Informe um e-mail válido." });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "A senha inicial precisa de pelo menos 6 caracteres." });
    }
    if (!["admin", "gerente", "atendente"].includes(role as string)) {
      return res.status(400).json({ error: "Escolha o papel: atendente, gerente ou administrador." });
    }

    // Cria o login já confirmado. Se o e-mail já tiver conta (ex.: cliente
    // da loja), aproveita a conta existente e só concede o papel — a senha
    // informada não altera a senha atual dessa conta.
    let userId: string | null = null;
    let createdAccount = false;
    const { data: created, error: createError } = await supabaseAdmin!.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    });
    if (created?.user) {
      userId = created.user.id;
      createdAccount = true;
    } else {
      const msg = String(createError?.message || "").toLowerCase();
      if (!msg.includes("already") && !msg.includes("exists") && !msg.includes("registered")) {
        console.error("Erro ao criar usuário da equipe:", createError);
        return res.status(400).json({ error: "Não foi possível criar o login. Confira o e-mail e tente de novo." });
      }
      const { data: list } = await supabaseAdmin!.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const existing = (list?.users || []).find(u => (u.email || "").toLowerCase() === email);
      if (!existing) {
        return res.status(400).json({ error: "Este e-mail já tem conta, mas não foi localizado. Confira e tente de novo." });
      }
      userId = existing.id;
    }

    if (rows.some((r: any) => r.user_id === userId)) {
      return res.status(409).json({ error: "Esta pessoa já faz parte da equipe. Troque o papel na lista abaixo." });
    }

    const { error: insertError } = await supabaseAdmin!
      .from("admins")
      .insert({ user_id: userId, role, name, active: true });
    if (insertError) {
      console.error("Erro ao conceder papel da equipe:", insertError);
      if (createdAccount) {
        // Sem papel, o login novo não serve: desfaz para não deixar órfão.
        await supabaseAdmin!.auth.admin.deleteUser(userId).catch(() => {});
      }
      return res.status(500).json({ error: "Não foi possível salvar o perfil. Tente de novo." });
    }
    adminCache.delete(userId);
    const { rows: fresh } = await fetchTeamRows();
    return res.status(201).json({
      available: true,
      createdAccount,
      profiles: await toTeamProfiles(fresh, req.authUser!.id),
    });
  } catch (error) {
    console.error("Erro ao criar perfil da equipe:", error);
    return res.status(500).json({ error: "Erro ao criar o perfil." });
  }
});

async function guardLastAdmin(
  rows: any[], targetId: string, nextRole: StaffRole | null, nextActive: boolean
): Promise<string | null> {
  const target = rows.find((r: any) => r.user_id === targetId);
  if (!target) return "Perfil não encontrado na equipe.";
  const wasActiveAdmin = target.role === "admin" && target.active !== false;
  const staysActiveAdmin = nextRole === "admin" && nextActive;
  if (wasActiveAdmin && !staysActiveAdmin) {
    const activeAdmins = rows.filter((r: any) => r.role === "admin" && r.active !== false).length;
    if (activeAdmins <= 1) {
      return "Não dá para remover/rebaixar o último administrador. Promova outra pessoa antes.";
    }
  }
  return null;
}

app.patch("/api/admin/team/:userId", ...adminOnly, rateLimit(30, "admin-team"), async (req, res) => {
  try {
    const { available, rows } = await fetchTeamRows();
    if (!available) return res.status(503).json(TEAM_UNAVAILABLE);
    const targetId = req.params.userId;
    const target = rows.find((r: any) => r.user_id === targetId);
    if (!target) return res.status(404).json({ error: "Perfil não encontrado na equipe." });
    const body = isRecord(req.body) ? req.body : {};
    const fields: Record<string, unknown> = {};
    let nextRole: StaffRole = target.role;
    let nextActive: boolean = target.active !== false;
    if (body.role !== undefined) {
      if (!["admin", "gerente", "atendente"].includes(body.role as string)) {
        return res.status(400).json({ error: "Papel inválido: atendente, gerente ou administrador." });
      }
      nextRole = body.role as StaffRole;
      fields.role = nextRole;
    }
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") {
        return res.status(400).json({ error: "Informe se o acesso fica ativo ou desativado." });
      }
      nextActive = body.active;
      fields.active = nextActive;
    }
    if (body.name !== undefined) {
      const name = cleanString(body.name, 120);
      if (!name) return res.status(400).json({ error: "Nome inválido." });
      fields.name = name;
    }
    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: "Nada para alterar neste perfil." });
    }
    if (targetId === req.authUser!.id && (nextRole !== "admin" || !nextActive)) {
      return res.status(400).json({ error: "Você não pode rebaixar nem desativar o seu próprio acesso." });
    }
    const guard = await guardLastAdmin(rows, targetId, nextRole, nextActive);
    if (guard) return res.status(400).json({ error: guard });

    const { error } = await supabaseAdmin!.from("admins").update(fields).eq("user_id", targetId);
    if (error) throw error;
    adminCache.delete(targetId);
    const { rows: fresh } = await fetchTeamRows();
    return res.json({ available: true, profiles: await toTeamProfiles(fresh, req.authUser!.id) });
  } catch (error) {
    console.error("Erro ao alterar perfil da equipe:", error);
    return res.status(500).json({ error: "Erro ao alterar o perfil." });
  }
});

app.delete("/api/admin/team/:userId", ...adminOnly, rateLimit(30, "admin-team"), async (req, res) => {
  try {
    const { available, rows } = await fetchTeamRows();
    if (!available) return res.status(503).json(TEAM_UNAVAILABLE);
    const targetId = req.params.userId;
    if (!rows.some((r: any) => r.user_id === targetId)) {
      return res.status(404).json({ error: "Perfil não encontrado na equipe." });
    }
    if (targetId === req.authUser!.id) {
      return res.status(400).json({ error: "Você não pode remover o seu próprio acesso." });
    }
    const guard = await guardLastAdmin(rows, targetId, null, false);
    if (guard) return res.status(400).json({ error: guard });

    // Remove só o acesso à equipe; a conta de login continua existindo
    // (a pessoa volta a ser cliente comum, sem entrar no /admin).
    const { error } = await supabaseAdmin!.from("admins").delete().eq("user_id", targetId);
    if (error) throw error;
    adminCache.delete(targetId);
    const { rows: fresh } = await fetchTeamRows();
    return res.json({ available: true, profiles: await toTeamProfiles(fresh, req.authUser!.id) });
  } catch (error) {
    console.error("Erro ao remover perfil da equipe:", error);
    return res.status(500).json({ error: "Erro ao remover o perfil." });
  }
});

// ---------------------------------------------------------------------------
// AUTH / PERFIL
// Login e cadastro são do Supabase Auth (front usa supabase.auth e manda o
// access_token como Bearer). Aqui só expomos identidade e perfil protegido.
// ---------------------------------------------------------------------------
app.get("/api/auth/me", ...authenticated, (req, res) => {
  res.json({
    id: req.authUser!.id,
    email: req.authUser!.email,
    isAdmin: Boolean(req.isAdmin),
    staffRole: req.staffRole ?? null,
    staffName: req.staffName ?? null,
  });
});

function publicCustomerProfile(row: any) {
  const customer = db.mapCustomerFromDb(row);
  // Nunca devolver senha/hash, mesmo que a coluna legada ainda exista.
  const { password: _password, ...profile } = customer;
  return {
    ...profile,
    cashback: Number(profile.cashback || 0),
    loyaltyPoints: Number(profile.loyaltyPoints || 0),
    addresses: profile.addresses || [],
    photo:
      profile.photo ||
      "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150",
  };
}

function assertSelfOrAdmin(req: Request, res: Response): boolean {
  if (req.isAdmin || req.params.id === req.authUser!.id) return true;
  res
    .status(403)
    .json({ error: "Você só pode acessar o seu próprio perfil." });
  return false;
}

// Perfil do cliente (customers.id = uid do Supabase Auth): próprio ou admin.
app.get("/api/auth/profile/:id", ...authenticated, async (req, res) => {
  if (!assertSelfOrAdmin(req, res)) return;
  try {
    const { data, error } = await supabaseAdmin!
      .from("customers")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Cliente não encontrado." });
    return res.json(publicCustomerProfile(data));
  } catch (error) {
    console.error("Erro ao buscar perfil do cliente:", error);
    return res.status(500).json({ error: "Erro ao buscar perfil do cliente." });
  }
});

app.put("/api/auth/profile/:id", ...authenticated, async (req, res) => {
  if (!assertSelfOrAdmin(req, res)) return;
  const body = isRecord(req.body) ? req.body : {};
  const fields: Record<string, unknown> = {};

  if (body.name !== undefined) {
    const name = cleanString(body.name, 120);
    if (!name) return res.status(400).json({ error: "Nome inválido." });
    fields.name = name;
  }
  if (body.phone !== undefined) {
    if (typeof body.phone !== "string" || body.phone.length > 30) {
      return res.status(400).json({ error: "Telefone inválido." });
    }
    fields.phone = body.phone;
  }
  if (body.addresses !== undefined) {
    if (!Array.isArray(body.addresses) || body.addresses.length > 10) {
      return res.status(400).json({ error: "Endereços inválidos (máximo de 10)." });
    }
    // Saneia cada endereço: só campos conhecidos, textos limitados,
    // exatamente um principal quando há endereços.
    const sanitized: Record<string, unknown>[] = [];
    for (const raw of body.addresses) {
      if (!isRecord(raw)) {
        return res.status(400).json({ error: "Endereço inválido." });
      }
      const street = cleanString(raw.street, 200);
      const city = cleanString(raw.city, 100);
      const state = cleanString(raw.state, 2);
      const zipDigits = typeof raw.zipCode === "string"
        ? raw.zipCode.replace(/\D/g, "")
        : "";
      const number =
        typeof raw.number === "string" || typeof raw.number === "number"
          ? String(raw.number).trim().slice(0, 30)
          : "";
      if (!street || !number || !city || !state || zipDigits.length !== 8) {
        return res.status(400).json({
          error: "Endereço incompleto: rua, número, cidade, UF e CEP válido são obrigatórios.",
        });
      }
      sanitized.push({
        id: cleanString(raw.id, 80) || `addr-${Date.now()}-${sanitized.length}`,
        nickname: cleanString(raw.nickname, 40) || undefined,
        street,
        number,
        complement: cleanString(raw.complement, 100) || undefined,
        neighborhood: cleanString(raw.neighborhood, 100) || undefined,
        city,
        state: state.toUpperCase(),
        zipCode: `${zipDigits.slice(0, 5)}-${zipDigits.slice(5)}`,
        isDefault: raw.isDefault === true,
      });
    }
    if (sanitized.length > 0) {
      const defaultIdx = sanitized.findIndex(a => a.isDefault === true);
      const keep = defaultIdx >= 0 ? defaultIdx : 0;
      sanitized.forEach((a, i) => { a.isDefault = i === keep; });
    }
    fields.addresses = sanitized;
  }
  if (body.photo !== undefined) {
    if (typeof body.photo !== "string" || !isValidImageRef(body.photo)) {
      return res.status(400).json({ error: "Foto inválida." });
    }
    fields.photo = body.photo;
  }
  // Campos sensíveis: só admin altera (evita cliente inflar o próprio
  // cashback/pontos ou trocar o e-mail divergindo do Supabase Auth).
  if (req.isAdmin) {
    if (body.email !== undefined) {
      const email = cleanString(body.email, 254);
      if (!email || !email.includes("@")) {
        return res.status(400).json({ error: "E-mail inválido." });
      }
      fields.email = email.toLowerCase();
    }
    if (body.cashback !== undefined) {
      const cashback = Number(body.cashback);
      if (!Number.isFinite(cashback) || cashback < 0) {
        return res.status(400).json({ error: "Cashback inválido." });
      }
      fields.cashback = round2(cashback);
    }
    const loyalty = body.loyaltyPoints ?? body.loyalty_points;
    if (loyalty !== undefined) {
      const points = Number(loyalty);
      if (!Number.isInteger(points) || points < 0) {
        return res.status(400).json({ error: "Pontos de fidelidade inválidos." });
      }
      fields.loyalty_points = points;
    }
  }

  if (Object.keys(fields).length === 0) {
    return res
      .status(400)
      .json({ error: "Nenhum campo válido para atualizar." });
  }

  try {
    const { data, error } = await supabaseAdmin!
      .from("customers")
      .update(fields)
      .eq("id", req.params.id)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Cliente não encontrado." });
    return res.json(publicCustomerProfile(data));
  } catch (error) {
    console.error("Erro ao atualizar perfil do cliente:", error);
    return res
      .status(500)
      .json({ error: "Erro ao atualizar perfil do cliente." });
  }
});

// ---------------------------------------------------------------------------
// Login/cadastro legados (senha própria na tabela customers, hash SHA-256).
// Com Supabase Auth configurado — ou em produção/Vercel — estão DESATIVADOS
// (410): o login passa a ser o do Supabase Auth. Só funcionam em dev local
// sem Supabase, para não quebrar a demo offline.
// ---------------------------------------------------------------------------
const legacyAuthEnabled =
  !isSupabaseAuthConfigured &&
  process.env.NODE_ENV !== "production" &&
  !process.env.VERCEL;

function legacyAuthGate(_req: Request, res: Response, next: NextFunction) {
  if (!legacyAuthEnabled) {
    return res.status(410).json({
      error:
        "Login/cadastro por esta rota foram desativados. Use o login do Supabase Auth.",
    });
  }
  return next();
}

app.post(
  "/api/auth/login",
  rateLimit(10, "legacy-login"),
  legacyAuthGate,
  async (req, res) => {
    const email = cleanString(req.body?.email, 254);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !password) {
      return res.status(400).json({ error: "E-mail e senha são obrigatórios." });
    }
    try {
      const customer = await db.getCustomerByEmail(email);
      if (!customer || customer.password !== db.hashPassword(password)) {
        return res.status(401).json({ error: "E-mail ou senha incorretos." });
      }
      return res.json(publicCustomerProfile(customer));
    } catch (error) {
      console.error("Erro no login legado (dev):", error);
      return res.status(500).json({ error: "Erro ao efetuar login." });
    }
  }
);

app.post(
  "/api/auth/register",
  rateLimit(10, "legacy-register"),
  legacyAuthGate,
  async (req, res) => {
    const name = cleanString(req.body?.name, 120);
    const email = cleanString(req.body?.email, 254);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const phone =
      typeof req.body?.phone === "string" ? req.body.phone.slice(0, 30) : "";
    if (!name || !email || !email.includes("@") || password.length < 6) {
      return res.status(400).json({
        error: "Nome, e-mail válido e senha com ao menos 6 caracteres são obrigatórios.",
      });
    }
    try {
      const existing = await db.getCustomerByEmail(email);
      if (existing) {
        return res.status(400).json({ error: "E-mail já cadastrado." });
      }
      const created = await db.addCustomer({
        id: `cust-${Date.now()}`,
        name,
        email: email.toLowerCase(),
        password: db.hashPassword(password),
        phone,
        addresses: [],
        cashback: 0,
        loyalty_points: 0,
        photo: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150",
      });
      return res.status(201).json(publicCustomerProfile(created));
    } catch (error) {
      console.error("Erro no cadastro legado (dev):", error);
      return res.status(500).json({ error: "Erro ao registrar usuário." });
    }
  }
);

// ---------------------------------------------------------------------------
// 404 da API + tratamento de erros (JSON, sem vazar stack/detalhes)
// ---------------------------------------------------------------------------
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Rota não encontrada." });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.type === "entity.too.large") {
    return res
      .status(413)
      .json({ error: "Arquivo/corpo muito grande (limite de 2 MB)." });
  }
  if (err instanceof SyntaxError && "body" in err) {
    return res.status(400).json({ error: "JSON inválido no corpo da requisição." });
  }
  console.error("Erro não tratado na API:", err);
  return res.status(500).json({ error: "Erro interno do servidor." });
});

export default app;
