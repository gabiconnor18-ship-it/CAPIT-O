/**
 * Integração Mercado Pago — PIX dinâmico (somente servidor).
 *
 * - Cria cobrança PIX via POST /v1/payments (payment_method_id: "pix"),
 *   com external_reference = id do pedido e X-Idempotency-Key = id do
 *   pedido (repetir a chamada não duplica a cobrança).
 * - Webhook: valida a assinatura x-signature (HMAC-SHA256 do manifesto
 *   "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" com o segredo
 *   configurado no painel do Mercado Pago) e só então consulta o pagamento
 *   na API — o corpo da notificação nunca é confiado como prova de pagamento.
 * - Sem MERCADO_PAGO_ACCESS_TOKEN/MERCADO_PAGO_WEBHOOK_SECRET, nada aqui é
 *   chamado: o checkout desativa o PIX (ver isMercadoPagoPixConfigured).
 */
import crypto from "crypto";
import {
  MERCADO_PAGO_ACCESS_TOKEN,
  MERCADO_PAGO_NOTIFICATION_URL,
  MERCADO_PAGO_WEBHOOK_SECRET,
} from "./env.js";

const MP_API = "https://api.mercadopago.com";

export interface PixCharge {
  paymentId: string;
  status: string;
  qrCode: string | null;
  qrCodeBase64: string | null;
  ticketUrl: string | null;
  expiresAt: string | null;
}

async function mpFetch(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`${MP_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${MERCADO_PAGO_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) {
    const detail =
      data?.message || data?.error || `Mercado Pago respondeu ${res.status}`;
    throw new Error(`Mercado Pago: ${detail}`);
  }
  return data;
}

export async function createPixCharge(params: {
  orderId: string;
  amount: number;
  payerEmail: string;
  payerName?: string | null;
}): Promise<PixCharge> {
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const body: Record<string, unknown> = {
    transaction_amount: Math.round(params.amount * 100) / 100,
    description: `Capitão Embalagens - pedido ${params.orderId}`,
    payment_method_id: "pix",
    external_reference: params.orderId,
    date_of_expiration: expiresAt,
    payer: {
      email: params.payerEmail,
      ...(params.payerName
        ? { first_name: params.payerName.split(" ")[0] }
        : {}),
    },
  };
  if (MERCADO_PAGO_NOTIFICATION_URL) {
    body.notification_url = MERCADO_PAGO_NOTIFICATION_URL;
  }
  const data = await mpFetch("/v1/payments", {
    method: "POST",
    headers: { "X-Idempotency-Key": params.orderId },
    body: JSON.stringify(body),
  });
  const tx = data?.point_of_interaction?.transaction_data || {};
  return {
    paymentId: String(data.id),
    status: String(data.status || "pending"),
    qrCode: tx.qr_code || null,
    qrCodeBase64: tx.qr_code_base64 || null,
    ticketUrl: tx.ticket_url || null,
    expiresAt: data.date_of_expiration || expiresAt,
  };
}

export interface MpPayment {
  id: string;
  status: string;
  externalReference: string | null;
  transactionAmount: number | null;
}

export async function fetchPayment(paymentId: string): Promise<MpPayment> {
  const data = await mpFetch(`/v1/payments/${encodeURIComponent(paymentId)}`);
  return {
    id: String(data.id),
    status: String(data.status || ""),
    externalReference: data.external_reference || null,
    transactionAmount:
      typeof data.transaction_amount === "number"
        ? data.transaction_amount
        : null,
  };
}

/**
 * Valida x-signature do webhook. Formato: "ts=<ts>,v1=<hmac hex>".
 * Manifesto assinado: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
 * (data.id em minúsculas quando alfanumérico, conforme docs do MP).
 */
export function verifyWebhookSignature(params: {
  signatureHeader: string | undefined;
  requestId: string | undefined;
  dataId: string | null;
}): boolean {
  if (!MERCADO_PAGO_WEBHOOK_SECRET || !params.signatureHeader || !params.dataId) {
    return false;
  }
  let ts = "";
  let v1 = "";
  for (const part of params.signatureHeader.split(",")) {
    const [key, value] = part.split("=").map((p) => p?.trim());
    if (key === "ts") ts = value || "";
    if (key === "v1") v1 = value || "";
  }
  if (!ts || !v1) return false;
  const manifest =
    `id:${params.dataId.toLowerCase()};` +
    `request-id:${params.requestId || ""};ts:${ts};`;
  const expected = crypto
    .createHmac("sha256", MERCADO_PAGO_WEBHOOK_SECRET)
    .update(manifest)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
