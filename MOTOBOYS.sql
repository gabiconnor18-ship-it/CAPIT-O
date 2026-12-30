-- ============================================================================
-- Capitão Embalagens — Cadastro de motoboys (entregadores)
-- Executar UMA vez no SQL Editor do Supabase (idempotente: pode rodar de novo).
-- Mesmo conteúdo da seção 12 do SUPABASE_SETUP.sql.
--
-- Tabela couriers: nome, telefone/WhatsApp, CPF (opcional), placa, tipo de
-- veículo (moto/bike/carro), chave PIX (opcional, p/ pagamento), ativo e
-- observação. CPF e chave PIX são dados pessoais: RLS ligada SEM policies,
-- só o backend (service_role) acessa e só gerente/administrador enxergam
-- esses campos na API. O motoboy atribuído a um pedido fica gravado no
-- address jsonb do pedido (nome/telefone/placa), sem CPF nem PIX.
-- ============================================================================

create table if not exists public.couriers (
  id text primary key,
  name text not null,
  phone text not null default '',
  cpf text,
  plate text not null default '',
  vehicle_type text not null default 'moto'
    check (vehicle_type in ('moto', 'bike', 'carro')),
  pix_key text,
  active boolean not null default true,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_couriers_active_name
  on public.couriers (active desc, name);

-- RLS fechada: nenhuma policy pública/autenticada. Só o backend
-- (service_role, que ignora RLS) lê e escreve, validando o papel.
alter table public.couriers enable row level security;
revoke all on public.couriers from public, anon, authenticated;
grant select, insert, update, delete on public.couriers to service_role;

-- Conferência rápida (não altera nada):
select
  (select count(*) from public.couriers) as motoboys_total,
  (select count(*) from public.couriers where active) as motoboys_ativos;
