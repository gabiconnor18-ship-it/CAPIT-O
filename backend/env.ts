/**
 * Configuração de ambiente do backend (somente servidor).
 *
 * Este módulo precisa ser importado ANTES de `src/dbService.ts`: o dbService
 * lê `SUPABASE_URL`/`SUPABASE_KEY` na avaliação do módulo. Aqui fazemos a
 * ponte da chave de serviço para o nome legado `SUPABASE_KEY` (quando ele não
 * está definido), para que a camada de dados existente também rode com a
 * service role no servidor — sem nunca expor essa chave ao frontend
 * (nada aqui usa prefixo VITE_).
 */
import "dotenv/config";

export const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
export const SUPABASE_SERVICE_ROLE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY || ""
).trim();

function isUsableSupabaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    // Supabase local (supabase start) roda em http://localhost.
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

/**
 * Auth da API só é considerada configurada com URL válida + service role.
 * Sem isso, as rotas protegidas respondem 503 (fail closed) — nunca abertas.
 */
export const isSupabaseAuthConfigured =
  isUsableSupabaseUrl(SUPABASE_URL) && SUPABASE_SERVICE_ROLE_KEY.length > 0;

if (SUPABASE_URL && !isUsableSupabaseUrl(SUPABASE_URL)) {
  console.error(
    "SUPABASE_URL inválida (esperado https://<projeto>.supabase.co). Rotas protegidas ficarão indisponíveis (503)."
  );
}
if (isSupabaseAuthConfigured && !process.env.SUPABASE_KEY) {
  // Ponte para o dbService legado (src/dbService.ts), que lê SUPABASE_KEY.
  // Valor fica só no processo do servidor; nunca é enviado ao cliente.
  process.env.SUPABASE_KEY = SUPABASE_SERVICE_ROLE_KEY;
}

// ---------------------------------------------------------------------------
// Mercado Pago (PIX dinâmico) — somente servidor, nunca VITE_*.
// Sem token + segredo do webhook, o PIX fica DESATIVADO (checkout avisa e
// oferece pagar na entrega); nenhum QR/payload fictício é gerado.
// ---------------------------------------------------------------------------
export const MERCADO_PAGO_ACCESS_TOKEN = (
  process.env.MERCADO_PAGO_ACCESS_TOKEN || ""
).trim();
export const MERCADO_PAGO_WEBHOOK_SECRET = (
  process.env.MERCADO_PAGO_WEBHOOK_SECRET || ""
).trim();
/** URL pública da loja (ex.: https://capitaoembalagens.vercel.app), sem barra final. */
export const APP_BASE_URL = (
  process.env.APP_BASE_URL || process.env.APP_URL || ""
)
  .trim()
  .replace(/\/+$/, "");
export const MERCADO_PAGO_NOTIFICATION_URL = (
  process.env.MERCADO_PAGO_NOTIFICATION_URL ||
  (APP_BASE_URL ? `${APP_BASE_URL}/api/webhooks/mercado-pago` : "")
).trim();

export const isMercadoPagoPixConfigured =
  MERCADO_PAGO_ACCESS_TOKEN.length > 0 &&
  MERCADO_PAGO_WEBHOOK_SECRET.length > 0;
