-- ============================================================================
-- Capitão Embalagens — Configurações da loja (store_settings)
-- Execute este arquivo uma vez no SQL Editor do Supabase (projeto da loja).
-- Idempotente: pode rodar de novo sem duplicar tabela nem apagar valores.
--
-- Hoje guarda a faixa de frete do cabeçalho (chave 'shipping_banner'):
--   { "enabled": false, "pickupText": "...", "localDeliveryText": "...",
--     "carrierText": "..." }
-- Sem linha = faixa ESCONDIDA (padrão pedido pelo dono). O admin liga,
-- desliga e edita os textos em /admin > Configurações da loja; os valores
-- exibidos vêm do servidor (frete real do checkout), não desta tabela.
--
-- Segurança: RLS ligada e NENHUMA policy para anon/authenticated.
-- Cliente NÃO lê nem escreve direto pelo Supabase (nem com a chave anon).
-- Todo acesso passa pelo backend com service_role:
--   cliente -> GET /api/store-settings (só o que é exibido)
--   admin   -> GET/PUT /api/admin/store-settings (JWT + tabela admins)
-- ============================================================================

create table if not exists public.store_settings (
  key        text primary key check (char_length(key) between 1 and 80),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.store_settings enable row level security;

-- Sem policies de propósito (RLS fechada). Revoga também os grants padrão
-- para anon/authenticated; só o service_role do backend acessa.
revoke all on table public.store_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.store_settings to service_role;

-- Nenhum seed: sem linha 'shipping_banner', a faixa de frete fica escondida
-- até a administração ligar no painel.
