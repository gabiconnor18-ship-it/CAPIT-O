-- ============================================================================
-- Capitão Embalagens — Atendimento/chat no admin
-- Execute este arquivo uma vez no SQL Editor do Supabase (projeto da loja).
-- Idempotente: pode rodar de novo sem duplicar tabela/índices.
--
-- Segurança: RLS ligada e NENHUMA policy para anon/authenticated.
-- Ou seja, cliente NÃO lê nem escreve direto pelo Supabase (nem com a
-- chave anon). Todo acesso passa pelo backend com service_role:
--   cliente -> POST /api/chat e GET /api/chat/messages (só a conversa dele,
--              identificada pelo conversation_id guardado no aparelho)
--   admin   -> /api/admin/chat/* (JWT + linha na tabela admins)
-- ============================================================================

create extension if not exists pgcrypto;

create table if not exists public.chat_messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  sender          text not null check (sender in ('cliente', 'admin', 'sistema')),
  customer_name   text,
  customer_email  text,
  message         text not null check (char_length(message) between 1 and 2000),
  lida_admin      boolean not null default false,
  lida_cliente    boolean not null default false,
  created_at      timestamptz not null default now()
);

create index if not exists chat_messages_conversation_created_idx
  on public.chat_messages (conversation_id, created_at);

create index if not exists chat_messages_unread_admin_idx
  on public.chat_messages (created_at desc)
  where sender = 'cliente' and lida_admin = false;

alter table public.chat_messages enable row level security;

-- Sem policies de propósito (RLS fechada). Revoga também os grants padrão
-- para anon/authenticated; só o service_role do backend acessa.
revoke all on table public.chat_messages from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_messages to service_role;
