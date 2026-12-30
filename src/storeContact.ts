// WhatsApp oficial padrão da Capitão Embalagens (informado pelo Gleison
// em 2026-12-29). O admin pode trocar ou remover em Configurações da
// loja (store_settings.whatsapp_number); este valor só vale enquanto
// nada foi salvo lá.
export const STORE_WHATSAPP_NUMBER = '5511963793101';
export const STORE_WHATSAPP_MESSAGE =
  'Olá! Gostaria de tirar uma dúvida sobre embalagens e produtos na Capitão Embalagens.';

/** (11) 96379-3101 a partir dos dígitos com DDI. */
export function formatWhatsappDisplay(number: string): string {
  const digits = number.replace(/\D/g, '');
  const national = digits.startsWith('55') ? digits.slice(2) : digits;
  if (national.length < 10) return number;
  const ddd = national.slice(0, 2);
  const subscriber = national.slice(2);
  const cut = subscriber.length - 4;
  return `(${ddd}) ${subscriber.slice(0, cut)}-${subscriber.slice(cut)}`;
}

export function whatsappUrl(number: string): string {
  return `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(STORE_WHATSAPP_MESSAGE)}`;
}
