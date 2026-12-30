-- ============================================================================
-- Capitão Embalagens — setup do Supabase (Postgres + Auth + RLS)
-- ============================================================================
-- Como usar: crie um projeto no Supabase, abra "SQL Editor", cole este arquivo
-- inteiro e execute. O script é idempotente: pode ser executado de novo sem
-- duplicar tabelas/políticas (create table if not exists + drop policy if
-- exists antes de cada create policy).
--
-- Autenticação: é 100% Supabase Auth (auth.users). NENHUMA tabela deste schema
-- guarda senha — a senha fica só no Supabase Auth, com hash gerenciado por ele.
--
-- ATENÇÃO — projeto que já rodou a versão antiga deste script:
-- a versão antiga criava customers/admins com id TEXT e coluna de senha.
-- Este script NÃO converte essas tabelas automaticamente (converter apagaria
-- dados). Se for esse o caso, use um projeto Supabase novo (recomendado) ou
-- faça backup e apague manualmente as tabelas antigas public.customers e
-- public.admins antes de executar. O bloco abaixo detecta o formato antigo e
-- interrompe a execução com uma mensagem clara, sem alterar nada.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Verificação de formato antigo (falha cedo, sem tocar em dados)
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'customers'
      and column_name = 'id' and data_type <> 'uuid'
  ) or exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'admins'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'admins'
      and column_name = 'user_id'
  ) then
    raise exception 'Formato antigo detectado (customers/admins com id text e/ou senha). Use um projeto Supabase novo ou, com backup feito, apague public.customers e public.admins e execute novamente.';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 1. Tabelas
-- ----------------------------------------------------------------------------

-- Produtos do catálogo (só produtos reais, cadastrados no admin).
-- id TEXT para manter compatibilidade com os ids que o código gera.
create table if not exists public.products (
  id               text primary key,
  name             text not null,
  description      text not null default '',
  brand            text not null default '',
  price            numeric(12,2) not null check (price >= 0),
  promo_price      numeric(12,2) check (promo_price is null or promo_price >= 0),
  rating           numeric(3,2) not null default 5.0 check (rating >= 0 and rating <= 5),
  stock            integer not null default 0 check (stock >= 0),
  category         text not null,
  code             text not null unique,
  image            text not null default '',
  reviews          jsonb not null default '[]'::jsonb,
  related_products jsonb not null default '[]'::jsonb,
  -- Só produtos ativos aparecem para o público (ver política de SELECT).
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Perfil do cliente, ligado 1:1 ao usuário do Supabase Auth.
-- id = auth.users.id (ou seja, auth.uid() quando o cliente está logado).
-- Sem coluna de senha: login é Supabase Auth.
create table if not exists public.customers (
  id             uuid primary key references auth.users (id) on delete cascade,
  name           text not null default '',
  email          text not null unique,
  phone          text not null default '',
  addresses      jsonb not null default '[]'::jsonb,
  cashback       numeric(12,2) not null default 0 check (cashback >= 0),
  loyalty_points integer not null default 0 check (loyalty_points >= 0),
  photo          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Administradores: apenas a lista de user_id (auth.users) com acesso total.
-- Sem nome/e-mail/senha duplicados aqui — isso vive no Supabase Auth.
-- O primeiro admin é inserido manualmente pelo SQL Editor (ver README.md).
create table if not exists public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Pedidos. id TEXT para manter o formato que o código gera (ex.: "PED-123456").
-- customer_id aponta para o perfil (customers.id = auth.users.id).
create table if not exists public.orders (
  id              text primary key,
  customer_id     uuid references public.customers (id) on delete set null,
  date            text not null,
  items           jsonb not null default '[]'::jsonb,
  total           numeric(12,2) not null check (total >= 0),
  status          text not null default 'Pendente'
                  check (status in ('Pendente', 'Preparando', 'Enviado', 'Entregue')),
  payment_method  text,
  delivery_option text,
  address         jsonb not null default '{}'::jsonb,
  tracking_code   text,
  status_history  jsonb not null default '[]'::jsonb,
  -- Comprovante PIX enviado pelo cliente (texto/URL/base64, conforme o front)
  -- e confirmação feita SOMENTE pelo admin (ver trigger de proteção abaixo).
  pix_receipt     text,
  pix_confirmed   boolean not null default false,
  -- Detalhamento financeiro calculado NO SERVIDOR (RPC create_order_transaction):
  coupon_code     text,
  subtotal        numeric(12,2) not null default 0 check (subtotal >= 0),
  shipping_cost   numeric(12,2) not null default 0 check (shipping_cost >= 0),
  coupon_discount numeric(12,2) not null default 0 check (coupon_discount >= 0),
  cashback_used   numeric(12,2) not null default 0 check (cashback_used >= 0),
  cashback_earned numeric(12,2) not null default 0 check (cashback_earned >= 0),
  loyalty_points_earned integer not null default 0 check (loyalty_points_earned >= 0),
  -- Pagamento (Mercado Pago PIX): preenchido pelo backend/webhook.
  payment_provider text,
  payment_id      text,
  payment_status  text not null default 'pending'
                  check (payment_status in ('pending','approved','rejected','cancelled','refunded','charged_back','on_delivery','paid')),
  pix_qr_code     text,
  pix_qr_code_base64 text,
  pix_ticket_url  text,
  pix_expires_at  timestamptz,
  paid_at         timestamptz,
  -- Preenchido quando estoque/cashback/cupom foram estornados (idempotência).
  reversed_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Cupons de desconto. Público NÃO lista cupons (RLS só admin); a validação
-- acontece no servidor (API/RPC), que lê com service_role.
create table if not exists public.coupons (
  code             text primary key check (code = upper(code) and code ~ '^[A-Z0-9_-]{3,40}$'),
  discount_type    text not null check (discount_type in ('percent','fixed')),
  value            numeric(12,2) not null check (value > 0),
  min_purchase     numeric(12,2) not null default 0 check (min_purchase >= 0),
  is_active        boolean not null default true,
  starts_at        timestamptz,
  expires_at       timestamptz,
  max_redemptions  integer check (max_redemptions is null or max_redemptions > 0),
  redemption_count integer not null default 0 check (redemption_count >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (discount_type <> 'percent' or value <= 100),
  check (expires_at is null or starts_at is null or expires_at > starts_at)
);

-- Colunas novas em tabelas que já existiam de uma execução anterior
-- (products/orders antigos são compatíveis; só faltavam estas colunas).
alter table public.products add column if not exists is_active boolean not null default true;
alter table public.products add column if not exists updated_at timestamptz not null default now();
alter table public.orders add column if not exists customer_id uuid;
alter table public.orders add column if not exists pix_receipt text;
alter table public.orders add column if not exists pix_confirmed boolean not null default false;
alter table public.orders add column if not exists updated_at timestamptz not null default now();
alter table public.orders add column if not exists coupon_code text;
alter table public.orders add column if not exists subtotal numeric(12,2) not null default 0;
alter table public.orders add column if not exists shipping_cost numeric(12,2) not null default 0;
alter table public.orders add column if not exists coupon_discount numeric(12,2) not null default 0;
alter table public.orders add column if not exists cashback_used numeric(12,2) not null default 0;
alter table public.orders add column if not exists cashback_earned numeric(12,2) not null default 0;
alter table public.orders add column if not exists loyalty_points_earned integer not null default 0;
alter table public.orders add column if not exists payment_provider text;
alter table public.orders add column if not exists payment_id text;
alter table public.orders add column if not exists payment_status text not null default 'pending';
alter table public.orders add column if not exists pix_qr_code text;
alter table public.orders add column if not exists pix_qr_code_base64 text;
alter table public.orders add column if not exists pix_ticket_url text;
alter table public.orders add column if not exists pix_expires_at timestamptz;
alter table public.orders add column if not exists paid_at timestamptz;
alter table public.orders add column if not exists reversed_at timestamptz;
-- CHECK de payment_status em tabela pré-existente (só adiciona se faltar).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_payment_status_check') then
    alter table public.orders add constraint orders_payment_status_check
      check (payment_status in ('pending','approved','rejected','cancelled','refunded','charged_back','on_delivery','paid'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_coupon_code_fkey') then
    alter table public.orders add constraint orders_coupon_code_fkey
      foreign key (coupon_code) references public.coupons (code) on delete set null;
  end if;
end $$;

-- FK de orders.customer_id (só adiciona se ainda não existir).
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'orders_customer_id_fkey'
  ) then
    alter table public.orders
      add constraint orders_customer_id_fkey
      foreign key (customer_id) references public.customers (id) on delete set null;
  end if;
end $$;

-- Índices de consulta mais comuns.
create index if not exists idx_products_category on public.products (category);
create index if not exists idx_products_active   on public.products (is_active);
create index if not exists idx_orders_customer   on public.orders (customer_id);
create index if not exists idx_orders_status     on public.orders (status);
create index if not exists idx_customers_email   on public.customers (email);
create index if not exists idx_orders_payment_id on public.orders (payment_id);
create index if not exists idx_coupons_active    on public.coupons (is_active);

-- ----------------------------------------------------------------------------
-- 2. Funções auxiliares e triggers
-- ----------------------------------------------------------------------------

-- is_admin(): true se o usuário logado (auth.uid()) estiver em public.admins.
-- security definer para poder ler admins sem recursão de RLS nas políticas.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins where user_id = auth.uid()
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- updated_at automático.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

drop trigger if exists trg_customers_updated_at on public.customers;
create trigger trg_customers_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

drop trigger if exists trg_coupons_updated_at on public.coupons;
create trigger trg_coupons_updated_at
  before update on public.coupons
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- Cria o perfil em public.customers automaticamente no cadastro (signup).
-- name/phone/photo podem vir de raw_user_meta_data no signUp do Supabase Auth.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.customers (id, name, email, phone, photo)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', ''),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    coalesce(new.raw_user_meta_data ->> 'photo', '')
  )
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Proteção de colunas sensíveis do pedido:
-- RLS controla QUAIS linhas o cliente altera, mas não quais colunas. Sem este
-- trigger, o cliente poderia confirmar o próprio PIX ou mudar o total/status.
-- Cliente comum só pode alterar pix_receipt e status_history do próprio
-- pedido. Admin e service_role (auth.uid() nulo no servidor) passam direto —
-- por isso o servidor NUNCA pode expor a service_role key ao navegador.
create or replace function public.guard_order_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if new.id              is distinct from old.id
     or new.customer_id  is distinct from old.customer_id
     or new.date         is distinct from old.date
     or new.items        is distinct from old.items
     or new.total        is distinct from old.total
     or new.status       is distinct from old.status
     or new.payment_method  is distinct from old.payment_method
     or new.delivery_option is distinct from old.delivery_option
     or new.address      is distinct from old.address
     or new.tracking_code is distinct from old.tracking_code
     or new.pix_confirmed is distinct from old.pix_confirmed
     or new.coupon_code is distinct from old.coupon_code
     or new.subtotal is distinct from old.subtotal
     or new.shipping_cost is distinct from old.shipping_cost
     or new.coupon_discount is distinct from old.coupon_discount
     or new.cashback_used is distinct from old.cashback_used
     or new.cashback_earned is distinct from old.cashback_earned
     or new.loyalty_points_earned is distinct from old.loyalty_points_earned
     or new.payment_provider is distinct from old.payment_provider
     or new.payment_id is distinct from old.payment_id
     or new.payment_status is distinct from old.payment_status
     or new.pix_qr_code is distinct from old.pix_qr_code
     or new.pix_qr_code_base64 is distinct from old.pix_qr_code_base64
     or new.pix_ticket_url is distinct from old.pix_ticket_url
     or new.pix_expires_at is distinct from old.pix_expires_at
     or new.paid_at is distinct from old.paid_at
     or new.reversed_at is distinct from old.reversed_at then
    raise exception 'Cliente só pode enviar o comprovante PIX do próprio pedido.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_orders_guard_update on public.orders;
create trigger trg_orders_guard_update
  before update on public.orders
  for each row execute function public.guard_order_update();

-- Proteção de colunas sensíveis do perfil:
-- cliente comum não pode alterar o próprio e-mail (isso é do Supabase Auth)
-- nem inflar cashback/pontos. Bônus de boas-vindas, se existir, deve ser
-- aplicado pelo servidor (service_role) ou pelo admin — nunca pelo front.
create or replace function public.guard_customer_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if new.id             is distinct from old.id
     or new.email       is distinct from old.email
     or new.cashback    is distinct from old.cashback
     or new.loyalty_points is distinct from old.loyalty_points then
    raise exception 'Cliente não pode alterar e-mail, cashback ou pontos do próprio perfil.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_customers_guard_update on public.customers;
create trigger trg_customers_guard_update
  before update on public.customers
  for each row execute function public.guard_customer_update();

-- ----------------------------------------------------------------------------
-- 3. Row Level Security (RLS) — sem nenhuma política aberta
-- ----------------------------------------------------------------------------
alter table public.products  enable row level security;
alter table public.customers enable row level security;
alter table public.admins    enable row level security;
alter table public.orders    enable row level security;
alter table public.coupons   enable row level security;

-- Remove políticas da versão antiga (abertas, USING (true)) e as deste script
-- (para reexecutar sem erro de "policy already exists").
drop policy if exists "Allow public read on products" on public.products;
drop policy if exists "Allow full access on products to service role / admin" on public.products;
drop policy if exists "Allow public read/write on orders" on public.orders;
drop policy if exists "Allow public read/write on customers" on public.customers;
drop policy if exists "Allow public read/write on admins" on public.admins;
drop policy if exists "products_select_public" on public.products;
drop policy if exists "products_admin_all" on public.products;
drop policy if exists "customers_select_own" on public.customers;
drop policy if exists "customers_insert_own" on public.customers;
drop policy if exists "customers_update_own" on public.customers;
drop policy if exists "customers_admin_all" on public.customers;
drop policy if exists "orders_select_own" on public.orders;
drop policy if exists "orders_insert_own" on public.orders;
drop policy if exists "orders_update_own" on public.orders;
drop policy if exists "orders_admin_all" on public.orders;
drop policy if exists "admins_select_self_or_admin" on public.admins;
drop policy if exists "admins_admin_all" on public.admins;
drop policy if exists "coupons_admin_all" on public.coupons;

-- --- products ---------------------------------------------------------------
-- Público (visitante sem login ou cliente logado) só LÊ produtos ativos.
create policy "products_select_public" on public.products
  for select to anon, authenticated
  using (is_active = true);

-- Admin tem acesso total aos produtos (inclui inativos, criar/editar/excluir).
create policy "products_admin_all" on public.products
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- --- customers --------------------------------------------------------------
-- Cliente logado só lê o próprio perfil (id = auth.uid()).
create policy "customers_select_own" on public.customers
  for select to authenticated
  using (id = auth.uid());

-- Cliente só cria o próprio perfil e já nasce com cashback/pontos zerados
-- (normalmente quem cria é o trigger handle_new_user no signup).
create policy "customers_insert_own" on public.customers
  for insert to authenticated
  with check (id = auth.uid() and cashback = 0 and loyalty_points = 0);

-- Cliente só atualiza o próprio perfil (colunas sensíveis: ver trigger).
-- Sem política de DELETE para cliente: exclusão só pelo admin/servidor.
create policy "customers_update_own" on public.customers
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Admin tem acesso total aos perfis de clientes.
create policy "customers_admin_all" on public.customers
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- --- orders -----------------------------------------------------------------
-- Cliente logado só lê os próprios pedidos.
create policy "orders_select_own" on public.orders
  for select to authenticated
  using (customer_id = auth.uid());

-- SEM política de INSERT para cliente: pedido só nasce pela RPC
-- create_order_transaction chamada pelo backend (service_role), que baixa
-- estoque/cashback/cupom na mesma transação. Inserção direta pelo front
-- furaria essas regras (total/estoque forjados).

-- Cliente só atualiza o próprio pedido (na prática, enviar pix_receipt;
-- as demais colunas são travadas pelo trigger guard_order_update).
-- Sem política de DELETE para cliente.
create policy "orders_update_own" on public.orders
  for update to authenticated
  using (customer_id = auth.uid())
  with check (customer_id = auth.uid());

-- Admin tem acesso total aos pedidos (status, confirmação de PIX etc.).
create policy "orders_admin_all" on public.orders
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- --- admins -----------------------------------------------------------------
-- Usuário logado pode consultar apenas a própria linha (para o front saber
-- "sou admin?"); admin enxerga a lista inteira.
create policy "admins_select_self_or_admin" on public.admins
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Só quem já é admin pode promover/rebaixar administradores.
-- O PRIMEIRO admin entra pelo SQL Editor (ver README.md), que ignora RLS.
create policy "admins_admin_all" on public.admins
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- --- coupons ----------------------------------------------------------------
-- Sem política para anon/cliente: público não lista nem lê cupons. Só admin
-- gerencia; validação de código é feita pelo servidor (service_role/RPC).
create policy "coupons_admin_all" on public.coupons
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ----------------------------------------------------------------------------
-- 4. Privilégios (grants) — RLS só filtra linhas; o acesso à tabela é daqui
-- ----------------------------------------------------------------------------
-- Visitante (anon) só pode ler produtos; nada de orders/customers/admins.
revoke all on public.orders, public.customers, public.admins, public.coupons from anon;
grant select on public.products to anon;

-- Cliente logado: as políticas acima limitam às próprias linhas.
grant select, insert, update, delete on public.products  to authenticated;
grant select, insert, update, delete on public.customers to authenticated;
grant select, update, delete on public.orders             to authenticated;
grant select, insert, update, delete on public.admins    to authenticated;
-- authenticated só alcança cupons se for admin (política coupons_admin_all).
grant select, insert, update, delete on public.coupons   to authenticated;

-- Servidor (service_role) ignora RLS: é a chave secreta do backend.
-- NUNCA colocar a service_role key no front-end / em variável VITE_*.
grant all on public.products, public.customers, public.orders, public.admins, public.coupons to service_role;


-- ----------------------------------------------------------------------------
-- 5. RPCs transacionais (somente service_role / backend)
-- ----------------------------------------------------------------------------
-- Estas funções são SECURITY DEFINER e fazem, numa única transação:
-- validar produtos/estoque/cupom, baixar estoque, debitar/creditar cashback,
-- contar uso do cupom e inserir o pedido. Se qualquer passo falhar, nada é
-- gravado. EXECUTE é revogado de public/anon/authenticated: só o backend
-- (service_role, após validar o JWT e passar o uid verificado) pode chamar.
-- O cliente nunca chama a RPC direto, então não consegue forjar customer_id.

create or replace function public.create_order_transaction(
  p_customer_id uuid,
  p_order_id text,
  p_items jsonb,
  p_payment_method text,
  p_delivery_option text,
  p_address jsonb,
  p_coupon_code text default null,
  p_use_cashback boolean default true,
  p_tracking_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer public.customers%rowtype;
  v_coupon public.coupons%rowtype;
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id text;
  v_quantity integer;
  v_unit_price numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_shipping numeric(12,2);
  v_discount numeric(12,2) := 0;
  v_cashback_used numeric(12,2) := 0;
  v_cashback_earned numeric(12,2) := 0;
  v_points_earned integer := 0;
  v_total numeric(12,2);
  v_items_snapshot jsonb := '[]'::jsonb;
  v_coupon_code text := nullif(upper(trim(coalesce(p_coupon_code, ''))), '');
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
  v_history jsonb;
  v_order public.orders%rowtype;
  v_new_cashback numeric(12,2);
  v_new_points integer;
begin
  if p_customer_id is null then
    raise exception 'CUSTOMER: Cliente não identificado.' using errcode = 'P0001';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then
    raise exception 'ITEMS: Itens do pedido inválidos.' using errcode = 'P0001';
  end if;
  if p_payment_method not in ('PIX', 'OnDelivery') then
    raise exception 'PAYMENT: Forma de pagamento inválida.' using errcode = 'P0001';
  end if;
  v_shipping := case p_delivery_option
    when 'Retirada na Loja' then 0
    when 'Retirada' then 0
    when 'Entrega Local' then 10.00
    when 'Transportadora' then 19.90
    else null
  end;
  if v_shipping is null then
    raise exception 'DELIVERY: Opção de entrega inválida.' using errcode = 'P0001';
  end if;

  -- Trava o cliente (serializa cashback) e o cupom (serializa limite de uso).
  select * into v_customer from public.customers
   where id = p_customer_id for update;
  if not found then
    raise exception 'CUSTOMER: Perfil do cliente não encontrado.' using errcode = 'P0001';
  end if;

  if v_coupon_code is not null then
    select * into v_coupon from public.coupons
     where code = v_coupon_code for update;
    if not found or not v_coupon.is_active
       or (v_coupon.starts_at is not null and v_coupon.starts_at > now())
       or (v_coupon.expires_at is not null and v_coupon.expires_at <= now())
       or (v_coupon.max_redemptions is not null
           and v_coupon.redemption_count >= v_coupon.max_redemptions) then
      raise exception 'COUPON: Cupom inválido ou expirado.' using errcode = 'P0001';
    end if;
  end if;

  -- Trava os produtos em ordem de id (evita deadlock) e valida estoque.
  -- Itens repetidos do mesmo produto devem vir somados pelo backend; aqui
  -- cada linha é conferida contra o estoque já decrementado nesta transação.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;
    if v_product_id is null or v_quantity is null
       or v_quantity < 1 or v_quantity > 1000 then
      raise exception 'ITEMS: Item ou quantidade inválidos no pedido.' using errcode = 'P0001';
    end if;
  end loop;

  for v_item in
    select value from jsonb_array_elements(p_items)
     order by value ->> 'product_id'
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;

    select * into v_product from public.products
     where id = v_product_id for update;
    if not found or not v_product.is_active then
      raise exception 'PRODUCT: Produto não encontrado: %.', v_product_id
        using errcode = 'P0001';
    end if;
    if v_quantity > v_product.stock then
      raise exception 'STOCK: Estoque insuficiente para "%" (disponível: %).',
        v_product.name, v_product.stock using errcode = 'P0001';
    end if;

    v_unit_price := case
      when v_product.promo_price is not null
       and v_product.promo_price > 0
       and v_product.promo_price < v_product.price
      then v_product.promo_price else v_product.price end;
    v_subtotal := v_subtotal + round(v_unit_price * v_quantity, 2);

    update public.products
       set stock = stock - v_quantity
     where id = v_product_id;

    v_items_snapshot := v_items_snapshot || jsonb_build_array(jsonb_build_object(
      'product', jsonb_build_object(
        'id', v_product.id,
        'name', v_product.name,
        'description', v_product.description,
        'brand', v_product.brand,
        'price', v_product.price,
        'promoPrice', v_product.promo_price,
        'rating', v_product.rating,
        'stock', v_product.stock - v_quantity,
        'category', v_product.category,
        'code', v_product.code,
        'image', v_product.image,
        'reviews', v_product.reviews,
        'relatedProducts', v_product.related_products
      ),
      'quantity', v_quantity
    ));
  end loop;
  v_subtotal := round(v_subtotal, 2);

  if v_coupon_code is not null then
    if v_subtotal < v_coupon.min_purchase then
      raise exception 'COUPON: Compra mínima para este cupom é R$ %.',
        to_char(v_coupon.min_purchase, 'FM999999990.00') using errcode = 'P0001';
    end if;
    v_discount := case v_coupon.discount_type
      when 'percent' then round(v_subtotal * v_coupon.value / 100, 2)
      else v_coupon.value end;
    v_discount := least(v_discount, v_subtotal);
    update public.coupons
       set redemption_count = redemption_count + 1
     where code = v_coupon_code;
  end if;

  if coalesce(p_use_cashback, true) then
    v_cashback_used := least(
      v_customer.cashback,
      greatest(0, v_subtotal + v_shipping - v_discount)
    );
  end if;
  v_total := round(greatest(0,
    v_subtotal + v_shipping - v_discount - v_cashback_used), 2);
  v_cashback_earned := round(v_subtotal * 0.05, 2);
  v_points_earned := floor(v_subtotal / 5)::integer;

  v_new_cashback := round(
    v_customer.cashback - v_cashback_used + v_cashback_earned, 2);
  v_new_points := v_customer.loyalty_points + v_points_earned;
  update public.customers
     set cashback = v_new_cashback,
         loyalty_points = v_new_points
   where id = p_customer_id;

  v_history := jsonb_build_array(jsonb_build_object(
    'status', 'Pendente',
    'date', v_date,
    'description', case
      when v_coupon_code is not null
        then 'Pedido recebido (cupom ' || v_coupon_code ||
             ' aplicado). Aguardando processamento de pagamento.'
      else 'Pedido recebido e aguardando processamento de pagamento.'
    end
  ));

  insert into public.orders (
    id, customer_id, date, items, total, status, payment_method,
    delivery_option, address, tracking_code, status_history,
    pix_confirmed, coupon_code, subtotal, shipping_cost, coupon_discount,
    cashback_used, cashback_earned, loyalty_points_earned, payment_status
  ) values (
    p_order_id, p_customer_id, v_date, v_items_snapshot, v_total, 'Pendente',
    p_payment_method, p_delivery_option, coalesce(p_address, '{}'::jsonb),
    p_tracking_code, v_history, false, v_coupon_code, v_subtotal, v_shipping,
    v_discount, v_cashback_used, v_cashback_earned, v_points_earned,
    case when v_total = 0 then 'paid'
         when p_payment_method = 'OnDelivery' then 'on_delivery'
         else 'pending' end
  )
  returning * into v_order;

  if v_total = 0 then
    update public.orders
       set pix_confirmed = (p_payment_method = 'PIX'), paid_at = now()
     where id = p_order_id
     returning * into v_order;
  end if;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'cashback_balance', v_new_cashback,
    'loyalty_points_balance', v_new_points
  );
end;
$$;

revoke all on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text
) from public, anon, authenticated;
grant execute on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text
) to service_role;

-- Confirma pagamento PIX (webhook Mercado Pago aprovado ou admin manual).
-- Idempotente: confirmar de novo não duplica histórico nem muda paid_at.
create or replace function public.confirm_pix_payment(
  p_order_id text,
  p_payment_id text default null,
  p_provider text default 'mercado_pago'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER: Pedido não encontrado.' using errcode = 'P0001';
  end if;
  if v_order.pix_confirmed and v_order.payment_status in ('approved', 'paid') then
    return to_jsonb(v_order);
  end if;
  if v_order.reversed_at is not null then
    raise exception 'ORDER: Pedido estornado/cancelado não pode ser confirmado.'
      using errcode = 'P0001';
  end if;

  update public.orders
     set pix_confirmed = true,
         payment_status = 'approved',
         payment_provider = coalesce(p_provider, payment_provider),
         payment_id = coalesce(p_payment_id, payment_id),
         paid_at = coalesce(paid_at, now()),
         status = case when status = 'Pendente' then 'Preparando' else status end,
         status_history = coalesce(status_history, '[]'::jsonb) ||
           jsonb_build_array(jsonb_build_object(
             'status', case when status = 'Pendente' then 'Preparando' else status end,
             'date', v_date,
             'description', 'Pagamento PIX confirmado. Iniciando separação dos itens.'
           ))
   where id = p_order_id
   returning * into v_order;
  return to_jsonb(v_order);
end;
$$;

revoke all on function public.confirm_pix_payment(text, text, text)
  from public, anon, authenticated;
grant execute on function public.confirm_pix_payment(text, text, text)
  to service_role;

-- Estorna pedido não despachado (PIX rejeitado/cancelado/expirado, falha ao
-- criar cobrança): devolve estoque, cashback usado, retira cashback/pontos
-- ganhos (sem deixar saldo negativo) e libera o uso do cupom. Idempotente
-- via reversed_at. Pedido Enviado/Entregue não é estornado automaticamente.
create or replace function public.reverse_order_transaction(
  p_order_id text,
  p_payment_status text default 'cancelled',
  p_reason text default 'Pagamento não concluído.'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_item jsonb;
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
begin
  if p_payment_status not in ('rejected','cancelled','refunded','charged_back') then
    raise exception 'PAYMENT: Status de estorno inválido.' using errcode = 'P0001';
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER: Pedido não encontrado.' using errcode = 'P0001';
  end if;
  if v_order.reversed_at is not null then
    return to_jsonb(v_order);
  end if;
  if v_order.status in ('Enviado', 'Entregue') then
    -- Só registra o status do pagamento; estoque/cashback exigem tratativa manual.
    update public.orders
       set payment_status = p_payment_status
     where id = p_order_id
     returning * into v_order;
    return to_jsonb(v_order);
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb))
  loop
    update public.products
       set stock = stock + coalesce((v_item ->> 'quantity')::integer, 0)
     where id = v_item -> 'product' ->> 'id';
  end loop;

  if v_order.customer_id is not null then
    update public.customers
       set cashback = greatest(0, round(
             cashback + v_order.cashback_used - v_order.cashback_earned, 2)),
           loyalty_points = greatest(0,
             loyalty_points - v_order.loyalty_points_earned)
     where id = v_order.customer_id;
  end if;

  if v_order.coupon_code is not null then
    update public.coupons
       set redemption_count = greatest(0, redemption_count - 1)
     where code = v_order.coupon_code;
  end if;

  update public.orders
     set payment_status = p_payment_status,
         pix_confirmed = false,
         reversed_at = now(),
         status_history = coalesce(status_history, '[]'::jsonb) ||
           jsonb_build_array(jsonb_build_object(
             'status', status,
             'date', v_date,
             'description', coalesce(p_reason, 'Pagamento não concluído.') ||
               ' Estoque e cashback estornados.'
           ))
   where id = p_order_id
   returning * into v_order;
  return to_jsonb(v_order);
end;
$$;

revoke all on function public.reverse_order_transaction(text, text, text)
  from public, anon, authenticated;
grant execute on function public.reverse_order_transaction(text, text, text)
  to service_role;

-- ----------------------------------------------------------------------------
-- 6. Seed de cupons divulgados na loja + OPCIONAL (comentado) — promover o
--    primeiro admin por aqui. Produtos NÃO têm seed: cadastre os reais no admin.
-- ----------------------------------------------------------------------------
insert into public.coupons (code, discount_type, value, min_purchase, is_active) values
  ('CAPIBAX', 'percent', 10, 50, true),
  ('CAPIREI', 'fixed', 15, 100, true),
  ('VOLTASAULAS', 'percent', 15, 150, true),
  ('CAPI5', 'percent', 5, 20, true)
on conflict (code) do nothing;
--
-- Promover o primeiro admin (troque pelo UUID real do usuário criado em
-- Authentication > Users no painel do Supabase):
-- insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000000')
-- on conflict (user_id) do nothing;

-- ----------------------------------------------------------------------------
-- 7. Atendimento/chat (mesmo conteúdo de CHAT_ADMIN.sql, para instalações
--    novas). RLS fechada, sem policies: cliente não acessa direto pelo
--    Supabase; tudo passa pelo backend com service_role.
-- ----------------------------------------------------------------------------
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

revoke all on table public.chat_messages from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_messages to service_role;

-- ----------------------------------------------------------------------------
-- 8. Configurações da loja (mesmo conteúdo de STORE_SETTINGS.sql, para
--    instalações novas). Chave-valor jsonb com RLS fechada, sem policies:
--    cliente não acessa direto pelo Supabase; leitura pública só do que é
--    exibido via GET /api/store-settings e escrita só admin via
--    /api/admin/store-settings. Sem seed: a faixa de frete do cabeçalho
--    (chave 'shipping_banner') nasce escondida até o admin ligar no painel.
-- ----------------------------------------------------------------------------
create table if not exists public.store_settings (
  key        text primary key check (char_length(key) between 1 and 80),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.store_settings enable row level security;

revoke all on table public.store_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.store_settings to service_role;

-- ----------------------------------------------------------------------------
-- 9. Equipe e perfis (mesmo conteúdo de PERFIS.sql, para instalações novas).
--    Papéis em public.admins: admin | gerente | atendente (+ name/active).
--    is_admin() vale só para administrador ativo; atendente/gerente acessam
--    somente pela API do backend, que valida o papel em cada rota.
-- ----------------------------------------------------------------------------
alter table public.admins
  add column if not exists role text not null default 'admin',
  add column if not exists name text,
  add column if not exists active boolean not null default true;

update public.admins set role = 'admin' where role is null or role not in ('admin', 'gerente', 'atendente');
update public.admins set active = true where active is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'admins_role_check' and conrelid = 'public.admins'::regclass
  ) then
    alter table public.admins
      add constraint admins_role_check check (role in ('admin', 'gerente', 'atendente'));
  end if;
end $$;

-- Administrador de verdade: papel admin e acesso ativo.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins
    where user_id = auth.uid() and role = 'admin' and active
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- Qualquer pessoa da equipe com acesso ativo (atendente, gerente ou admin).
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins
    where user_id = auth.uid() and active
  );
$$;

revoke all on function public.is_staff() from public;
grant execute on function public.is_staff() to anon, authenticated;

-- Papel da pessoa logada ('admin' | 'gerente' | 'atendente' | null).
create or replace function public.staff_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.admins
  where user_id = auth.uid() and active;
$$;

revoke all on function public.staff_role() from public;
grant execute on function public.staff_role() to anon, authenticated;

-- Conferência: deve listar a equipe atual (hoje, só o administrador).
select user_id, role, name, active from public.admins order by created_at;

-- ----------------------------------------------------------------------------
-- 10. Correções de gravidade média (mesmo conteúdo de CORRECOES_MEDIAS.sql):
--     lista leve de pedidos, cashback só após pagamento/entrega, escrita
--     direta limitada, comprovante sem desconfirmar e idempotência.
-- ----------------------------------------------------------------------------
-- ----------------------------------------------------------------------------
-- Colunas e índices novos
-- ----------------------------------------------------------------------------
alter table public.orders add column if not exists idempotency_key text;
alter table public.orders add column if not exists rewards_credited_at timestamptz;
alter table public.chat_messages add column if not exists client_message_id text;

create unique index if not exists idx_orders_idempotency_key
  on public.orders (idempotency_key)
  where idempotency_key is not null;

create index if not exists idx_orders_created_at_desc
  on public.orders (created_at desc);

create unique index if not exists idx_chat_client_message
  on public.chat_messages (conversation_id, client_message_id)
  where client_message_id is not null;

-- Pedidos antigos já tiveram cashback/pontos creditados na criação (regra
-- antiga): marca como creditados para a confirmação/entrega NÃO creditar
-- de novo. Pedidos novos nascem com rewards_credited_at nulo e só recebem
-- o crédito quando o pagamento é confirmado ou o pedido é entregue.
update public.orders
   set rewards_credited_at = coalesce(paid_at, created_at, now())
 where rewards_credited_at is null
   and (cashback_earned > 0 or loyalty_points_earned > 0);

-- ----------------------------------------------------------------------------
-- 1. View leve para listagem (sem pix_receipt nem QR base64).
--    Só o backend (service_role) lê; o CPF continua no address e é retirado
--    da resposta da lista pelo backend (só vai no detalhe/impressão).
-- ----------------------------------------------------------------------------
create or replace view public.orders_list as
select
  o.id, o.customer_id, o.date, o.items, o.total, o.status,
  o.payment_method, o.delivery_option, o.address, o.tracking_code,
  o.status_history, o.pix_confirmed, o.coupon_code, o.subtotal,
  o.shipping_cost, o.coupon_discount, o.cashback_used, o.cashback_earned,
  o.loyalty_points_earned, o.payment_provider, o.payment_id,
  o.payment_status, o.pix_qr_code, o.pix_ticket_url, o.pix_expires_at,
  o.paid_at, o.reversed_at, o.created_at, o.updated_at,
  o.idempotency_key, o.rewards_credited_at,
  (o.pix_receipt is not null and o.pix_receipt <> '') as has_pix_receipt
from public.orders o;

revoke all on public.orders_list from public, anon, authenticated;
grant select on public.orders_list to service_role;

-- ----------------------------------------------------------------------------
-- 2. Crédito de cashback/pontos (uma única vez, só pedido não estornado)
-- ----------------------------------------------------------------------------
create or replace function public.credit_order_rewards(p_order_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found
     or v_order.customer_id is null
     or v_order.reversed_at is not null
     or v_order.rewards_credited_at is not null then
    return;
  end if;

  update public.customers
     set cashback = round(cashback + v_order.cashback_earned, 2),
         loyalty_points = loyalty_points + v_order.loyalty_points_earned
   where id = v_order.customer_id;

  update public.orders
     set rewards_credited_at = now()
   where id = p_order_id;
end;
$$;

revoke all on function public.credit_order_rewards(text)
  from public, anon, authenticated;
grant execute on function public.credit_order_rewards(text) to service_role;

-- ----------------------------------------------------------------------------
-- 2+6. Criação do pedido do site: cashback/pontos NÃO são mais creditados
--      na criação (só debitado o cashback usado); crédito acontece na
--      confirmação do PIX ou na entrega. Total zero = já pago, credita já.
--      p_idempotency_key: retry/duas abas com a mesma chave devolvem o
--      pedido já criado, sem baixar estoque nem cobrar de novo.
-- ----------------------------------------------------------------------------
drop function if exists public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text
);

create or replace function public.create_order_transaction(
  p_customer_id uuid,
  p_order_id text,
  p_items jsonb,
  p_payment_method text,
  p_delivery_option text,
  p_address jsonb,
  p_coupon_code text default null,
  p_use_cashback boolean default true,
  p_tracking_code text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer public.customers%rowtype;
  v_coupon public.coupons%rowtype;
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id text;
  v_quantity integer;
  v_unit_price numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_shipping numeric(12,2);
  v_discount numeric(12,2) := 0;
  v_cashback_used numeric(12,2) := 0;
  v_cashback_earned numeric(12,2) := 0;
  v_points_earned integer := 0;
  v_total numeric(12,2);
  v_items_snapshot jsonb := '[]'::jsonb;
  v_coupon_code text := nullif(upper(trim(coalesce(p_coupon_code, ''))), '');
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
  v_history jsonb;
  v_order public.orders%rowtype;
  v_existing public.orders%rowtype;
  v_new_cashback numeric(12,2);
  v_new_points integer;
begin
  if p_customer_id is null then
    raise exception 'CUSTOMER: Cliente não identificado.' using errcode = 'P0001';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then
    raise exception 'ITEMS: Itens do pedido inválidos.' using errcode = 'P0001';
  end if;
  if p_payment_method not in ('PIX', 'OnDelivery') then
    raise exception 'PAYMENT: Forma de pagamento inválida.' using errcode = 'P0001';
  end if;
  v_shipping := case p_delivery_option
    when 'Retirada na Loja' then 0
    when 'Retirada' then 0
    when 'Entrega Local' then 10.00
    when 'Transportadora' then 19.90
    else null
  end;
  if v_shipping is null then
    raise exception 'DELIVERY: Opção de entrega inválida.' using errcode = 'P0001';
  end if;

  -- Trava o cliente (serializa cashback) e o cupom (serializa limite de uso).
  select * into v_customer from public.customers
   where id = p_customer_id for update;
  if not found then
    raise exception 'CUSTOMER: Perfil do cliente não encontrado.' using errcode = 'P0001';
  end if;

  -- Idempotência: mesma chave do mesmo cliente = mesmo pedido (retry de
  -- rede, clique duplo em outra aba). Devolve o existente sem mexer em nada.
  if p_idempotency_key is not null and p_idempotency_key <> '' then
    select * into v_existing from public.orders
     where idempotency_key = p_idempotency_key
       and customer_id = p_customer_id;
    if found then
      return jsonb_build_object(
        'order', to_jsonb(v_existing),
        'cashback_balance', v_customer.cashback,
        'loyalty_points_balance', v_customer.loyalty_points,
        'duplicate', true
      );
    end if;
  end if;

  if v_coupon_code is not null then
    select * into v_coupon from public.coupons
     where code = v_coupon_code for update;
    if not found or not v_coupon.is_active
       or (v_coupon.starts_at is not null and v_coupon.starts_at > now())
       or (v_coupon.expires_at is not null and v_coupon.expires_at <= now())
       or (v_coupon.max_redemptions is not null
           and v_coupon.redemption_count >= v_coupon.max_redemptions) then
      raise exception 'COUPON: Cupom inválido ou expirado.' using errcode = 'P0001';
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;
    if v_product_id is null or v_quantity is null
       or v_quantity < 1 or v_quantity > 1000 then
      raise exception 'ITEMS: Item ou quantidade inválidos no pedido.' using errcode = 'P0001';
    end if;
  end loop;

  for v_item in
    select value from jsonb_array_elements(p_items)
     order by value ->> 'product_id'
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;

    select * into v_product from public.products
     where id = v_product_id for update;
    if not found or not v_product.is_active then
      raise exception 'PRODUCT: Produto não encontrado: %.', v_product_id
        using errcode = 'P0001';
    end if;
    if v_quantity > v_product.stock then
      raise exception 'STOCK: Estoque insuficiente para "%" (disponível: %).',
        v_product.name, v_product.stock using errcode = 'P0001';
    end if;

    v_unit_price := case
      when v_product.promo_price is not null
       and v_product.promo_price > 0
       and v_product.promo_price < v_product.price
      then v_product.promo_price else v_product.price end;
    v_subtotal := v_subtotal + round(v_unit_price * v_quantity, 2);

    update public.products
       set stock = stock - v_quantity
     where id = v_product_id;

    v_items_snapshot := v_items_snapshot || jsonb_build_array(jsonb_build_object(
      'product', jsonb_build_object(
        'id', v_product.id,
        'name', v_product.name,
        'description', v_product.description,
        'brand', v_product.brand,
        'price', v_product.price,
        'promoPrice', v_product.promo_price,
        'rating', v_product.rating,
        'stock', v_product.stock - v_quantity,
        'category', v_product.category,
        'code', v_product.code,
        'image', v_product.image,
        'reviews', v_product.reviews,
        'relatedProducts', v_product.related_products
      ),
      'quantity', v_quantity
    ));
  end loop;
  v_subtotal := round(v_subtotal, 2);

  if v_coupon_code is not null then
    if v_subtotal < v_coupon.min_purchase then
      raise exception 'COUPON: Compra mínima para este cupom é R$ %.',
        to_char(v_coupon.min_purchase, 'FM999999990.00') using errcode = 'P0001';
    end if;
    v_discount := case v_coupon.discount_type
      when 'percent' then round(v_subtotal * v_coupon.value / 100, 2)
      else v_coupon.value end;
    v_discount := least(v_discount, v_subtotal);
    update public.coupons
       set redemption_count = redemption_count + 1
     where code = v_coupon_code;
  end if;

  if coalesce(p_use_cashback, true) then
    v_cashback_used := least(
      v_customer.cashback,
      greatest(0, v_subtotal + v_shipping - v_discount)
    );
  end if;
  v_total := round(greatest(0,
    v_subtotal + v_shipping - v_discount - v_cashback_used), 2);
  -- Ganho calculado e guardado no pedido, mas só CREDITADO no pagamento
  -- confirmado/entrega (credit_order_rewards). Exceção: total zero já está
  -- pago, então credita agora.
  v_cashback_earned := round(v_subtotal * 0.05, 2);
  v_points_earned := floor(v_subtotal / 5)::integer;

  v_new_cashback := round(
    v_customer.cashback - v_cashback_used
    + case when v_total = 0 then v_cashback_earned else 0 end, 2);
  v_new_points := v_customer.loyalty_points
    + case when v_total = 0 then v_points_earned else 0 end;
  update public.customers
     set cashback = v_new_cashback,
         loyalty_points = v_new_points
   where id = p_customer_id;

  v_history := jsonb_build_array(jsonb_build_object(
    'status', 'Pendente',
    'date', v_date,
    'description', case
      when v_coupon_code is not null
        then 'Pedido recebido (cupom ' || v_coupon_code ||
             ' aplicado). Aguardando processamento de pagamento.'
      else 'Pedido recebido e aguardando processamento de pagamento.'
    end
  ));

  insert into public.orders (
    id, customer_id, date, items, total, status, payment_method,
    delivery_option, address, tracking_code, status_history,
    pix_confirmed, coupon_code, subtotal, shipping_cost, coupon_discount,
    cashback_used, cashback_earned, loyalty_points_earned, payment_status,
    idempotency_key, rewards_credited_at
  ) values (
    p_order_id, p_customer_id, v_date, v_items_snapshot, v_total, 'Pendente',
    p_payment_method, p_delivery_option, coalesce(p_address, '{}'::jsonb),
    p_tracking_code, v_history, false, v_coupon_code, v_subtotal, v_shipping,
    v_discount, v_cashback_used, v_cashback_earned, v_points_earned,
    case when v_total = 0 then 'paid'
         when p_payment_method = 'OnDelivery' then 'on_delivery'
         else 'pending' end,
    nullif(p_idempotency_key, ''),
    case when v_total = 0 then now() else null end
  )
  returning * into v_order;

  if v_total = 0 then
    update public.orders
       set pix_confirmed = (p_payment_method = 'PIX'), paid_at = now()
     where id = p_order_id
     returning * into v_order;
  end if;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'cashback_balance', v_new_cashback,
    'loyalty_points_balance', v_new_points,
    'duplicate', false
  );
end;
$$;

revoke all on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text, text
) from public, anon, authenticated;
grant execute on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text, text
) to service_role;

-- ----------------------------------------------------------------------------
-- 2. Confirmação do PIX também credita cashback/pontos (uma vez só).
-- ----------------------------------------------------------------------------
create or replace function public.confirm_pix_payment(
  p_order_id text,
  p_payment_id text default null,
  p_provider text default 'mercado_pago'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER: Pedido não encontrado.' using errcode = 'P0001';
  end if;
  if v_order.pix_confirmed and v_order.payment_status in ('approved', 'paid') then
    perform public.credit_order_rewards(p_order_id);
    select * into v_order from public.orders where id = p_order_id;
    return to_jsonb(v_order);
  end if;
  if v_order.reversed_at is not null then
    raise exception 'ORDER: Pedido estornado/cancelado não pode ser confirmado.'
      using errcode = 'P0001';
  end if;

  update public.orders
     set pix_confirmed = true,
         payment_status = 'approved',
         payment_provider = coalesce(p_provider, payment_provider),
         payment_id = coalesce(p_payment_id, payment_id),
         paid_at = coalesce(paid_at, now()),
         status = case when status = 'Pendente' then 'Preparando' else status end,
         status_history = coalesce(status_history, '[]'::jsonb) ||
           jsonb_build_array(jsonb_build_object(
             'status', case when status = 'Pendente' then 'Preparando' else status end,
             'date', v_date,
             'description', 'Pagamento PIX confirmado. Iniciando separação dos itens.'
           ))
   where id = p_order_id
   returning * into v_order;

  perform public.credit_order_rewards(p_order_id);
  select * into v_order from public.orders where id = p_order_id;
  return to_jsonb(v_order);
end;
$$;

revoke all on function public.confirm_pix_payment(text, text, text)
  from public, anon, authenticated;
grant execute on function public.confirm_pix_payment(text, text, text)
  to service_role;

-- ----------------------------------------------------------------------------
-- 2. Estorno: devolve o cashback usado; só retira o ganho se ele já tinha
--    sido creditado (rewards_credited_at). Sem saldo negativo.
-- ----------------------------------------------------------------------------
create or replace function public.reverse_order_transaction(
  p_order_id text,
  p_payment_status text default 'cancelled',
  p_reason text default 'Pagamento não concluído.'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_item jsonb;
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
begin
  if p_payment_status not in ('rejected','cancelled','refunded','charged_back') then
    raise exception 'PAYMENT: Status de estorno inválido.' using errcode = 'P0001';
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER: Pedido não encontrado.' using errcode = 'P0001';
  end if;
  if v_order.reversed_at is not null then
    return to_jsonb(v_order);
  end if;
  if v_order.status in ('Enviado', 'Entregue') then
    update public.orders
       set payment_status = p_payment_status
     where id = p_order_id
     returning * into v_order;
    return to_jsonb(v_order);
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb))
  loop
    update public.products
       set stock = stock + coalesce((v_item ->> 'quantity')::integer, 0)
     where id = v_item -> 'product' ->> 'id';
  end loop;

  if v_order.customer_id is not null then
    update public.customers
       set cashback = greatest(0, round(
             cashback + v_order.cashback_used
             - case when v_order.rewards_credited_at is not null
                    then v_order.cashback_earned else 0 end, 2)),
           loyalty_points = greatest(0,
             loyalty_points
             - case when v_order.rewards_credited_at is not null
                    then v_order.loyalty_points_earned else 0 end)
     where id = v_order.customer_id;
  end if;

  if v_order.coupon_code is not null then
    update public.coupons
       set redemption_count = greatest(0, redemption_count - 1)
     where code = v_order.coupon_code;
  end if;

  update public.orders
     set payment_status = p_payment_status,
         pix_confirmed = false,
         reversed_at = now(),
         status_history = coalesce(status_history, '[]'::jsonb) ||
           jsonb_build_array(jsonb_build_object(
             'status', status,
             'date', v_date,
             'description', coalesce(p_reason, 'Pagamento não concluído.') ||
               ' Estoque e cashback estornados.'
           ))
   where id = p_order_id
   returning * into v_order;
  return to_jsonb(v_order);
end;
$$;

revoke all on function public.reverse_order_transaction(text, text, text)
  from public, anon, authenticated;
grant execute on function public.reverse_order_transaction(text, text, text)
  to service_role;

-- ----------------------------------------------------------------------------
-- 4+5. Escrita direta do cliente no próprio pedido: SÓ o comprovante PIX,
--      validado (imagem PNG/JPG/WebP, até ~1,5 MB), sem apagar o anterior
--      e nunca em pedido já confirmado/pago. Histórico não é mais editável
--      pelo cliente. Admin e service_role (backend) passam direto.
-- ----------------------------------------------------------------------------
create or replace function public.guard_order_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if new.id              is distinct from old.id
     or new.customer_id  is distinct from old.customer_id
     or new.date         is distinct from old.date
     or new.items        is distinct from old.items
     or new.total        is distinct from old.total
     or new.status       is distinct from old.status
     or new.payment_method  is distinct from old.payment_method
     or new.delivery_option is distinct from old.delivery_option
     or new.address      is distinct from old.address
     or new.tracking_code is distinct from old.tracking_code
     or new.status_history is distinct from old.status_history
     or new.pix_confirmed is distinct from old.pix_confirmed
     or new.coupon_code is distinct from old.coupon_code
     or new.subtotal is distinct from old.subtotal
     or new.shipping_cost is distinct from old.shipping_cost
     or new.coupon_discount is distinct from old.coupon_discount
     or new.cashback_used is distinct from old.cashback_used
     or new.cashback_earned is distinct from old.cashback_earned
     or new.loyalty_points_earned is distinct from old.loyalty_points_earned
     or new.payment_provider is distinct from old.payment_provider
     or new.payment_id is distinct from old.payment_id
     or new.payment_status is distinct from old.payment_status
     or new.pix_qr_code is distinct from old.pix_qr_code
     or new.pix_qr_code_base64 is distinct from old.pix_qr_code_base64
     or new.pix_ticket_url is distinct from old.pix_ticket_url
     or new.pix_expires_at is distinct from old.pix_expires_at
     or new.paid_at is distinct from old.paid_at
     or new.reversed_at is distinct from old.reversed_at
     or new.idempotency_key is distinct from old.idempotency_key
     or new.rewards_credited_at is distinct from old.rewards_credited_at
     or new.created_at is distinct from old.created_at then
    raise exception 'Cliente só pode enviar o comprovante PIX do próprio pedido.'
      using errcode = '42501';
  end if;

  if new.pix_receipt is distinct from old.pix_receipt then
    if old.pix_confirmed or old.payment_status in ('approved', 'paid') then
      raise exception 'Pagamento já confirmado: comprovante não pode ser trocado.'
        using errcode = '42501';
    end if;
    if new.pix_receipt is null
       or char_length(new.pix_receipt) > 1500000
       or new.pix_receipt !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$' then
      raise exception 'Comprovante inválido (envie imagem PNG, JPG ou WebP).'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_orders_guard_update on public.orders;
create trigger trg_orders_guard_update
  before update on public.orders
  for each row execute function public.guard_order_update();

-- ----------------------------------------------------------------------------
-- 4. Perfil do cliente: tamanhos e formatos validados também na escrita
--    direta (nome/telefone/foto/endereços), além das colunas sensíveis.
-- ----------------------------------------------------------------------------
create or replace function public.validate_customer_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if char_length(coalesce(new.name, '')) > 120
     or char_length(coalesce(new.phone, '')) > 30
     or char_length(coalesce(new.email, '')) > 254
     or char_length(coalesce(new.photo, '')) > 1500000
     or (coalesce(new.photo, '') <> ''
         and new.photo !~ '^https://'
         and new.photo !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$')
     or jsonb_typeof(coalesce(new.addresses, '[]'::jsonb)) <> 'array'
     or (case when jsonb_typeof(coalesce(new.addresses, '[]'::jsonb)) = 'array'
              then jsonb_array_length(new.addresses) else 999 end) > 10
     or octet_length(coalesce(new.addresses, '[]'::jsonb)::text) > 32768 then
    raise exception 'Dados do perfil inválidos ou grandes demais.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_customers_validate_profile on public.customers;
create trigger trg_customers_validate_profile
  before insert or update on public.customers
  for each row execute function public.validate_customer_profile();

create or replace function public.guard_customer_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if new.id             is distinct from old.id
     or new.email       is distinct from old.email
     or new.cashback    is distinct from old.cashback
     or new.loyalty_points is distinct from old.loyalty_points
     or new.created_at is distinct from old.created_at then
    raise exception 'Cliente não pode alterar e-mail, cashback ou pontos do próprio perfil.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_customers_guard_update on public.customers;
create trigger trg_customers_guard_update
  before update on public.customers
  for each row execute function public.guard_customer_update();

-- Cadastro: metadados do Auth entram truncados/validados no perfil.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_photo text := coalesce(new.raw_user_meta_data ->> 'photo', '');
begin
  if char_length(v_photo) > 1500000
     or (v_photo <> '' and v_photo !~ '^https://'
         and v_photo !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$') then
    v_photo := '';
  end if;
  insert into public.customers (id, name, email, phone, photo)
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data ->> 'name', ''), 120),
    left(coalesce(new.email, ''), 254),
    left(coalesce(new.raw_user_meta_data ->> 'phone', ''), 30),
    v_photo
  )
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Conferência rápida (não altera nada):
select
  (select count(*) from public.orders where idempotency_key is not null) as pedidos_com_chave,
  (select count(*) from public.orders where rewards_credited_at is not null) as recompensas_creditadas,
  (select count(*) from public.orders_list) as pedidos_na_lista_leve;

-- ============================================================================
-- 11. ENTREGA/TRANSPORTADORAS, BALCÃO E CANCELAMENTO (2026-12-30)
--     Mesmo conteúdo de ENTREGA_CANCELAMENTO.sql: status 'Cancelado',
--     create_order_transaction com Balcão/Mercado Livre/Shopee/Expresso e
--     taxa configurada (p_shipping_cost), cancel_order_transaction com
--     estorno de estoque/cashback/cupom.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Status Cancelado
-- ----------------------------------------------------------------------------
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders
  add constraint orders_status_check
  check (status in ('Pendente', 'Preparando', 'Enviado', 'Entregue', 'Cancelado'));

-- ----------------------------------------------------------------------------
-- 2. Criação do pedido do site com as novas opções de entrega e a taxa
--    configurada pelo admin (cashback/pontos seguem só após pagamento;
--    idempotência mantida).
-- ----------------------------------------------------------------------------
drop function if exists public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text
);
drop function if exists public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text, text
);

create or replace function public.create_order_transaction(
  p_customer_id uuid,
  p_order_id text,
  p_items jsonb,
  p_payment_method text,
  p_delivery_option text,
  p_address jsonb,
  p_coupon_code text default null,
  p_use_cashback boolean default true,
  p_tracking_code text default null,
  p_idempotency_key text default null,
  p_shipping_cost numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer public.customers%rowtype;
  v_coupon public.coupons%rowtype;
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id text;
  v_quantity integer;
  v_unit_price numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_shipping numeric(12,2);
  v_discount numeric(12,2) := 0;
  v_cashback_used numeric(12,2) := 0;
  v_cashback_earned numeric(12,2) := 0;
  v_points_earned integer := 0;
  v_total numeric(12,2);
  v_items_snapshot jsonb := '[]'::jsonb;
  v_coupon_code text := nullif(upper(trim(coalesce(p_coupon_code, ''))), '');
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
  v_history jsonb;
  v_order public.orders%rowtype;
  v_existing public.orders%rowtype;
  v_new_cashback numeric(12,2);
  v_new_points integer;
begin
  if p_customer_id is null then
    raise exception 'CUSTOMER: Cliente não identificado.' using errcode = 'P0001';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then
    raise exception 'ITEMS: Itens do pedido inválidos.' using errcode = 'P0001';
  end if;
  if p_payment_method not in ('PIX', 'OnDelivery') then
    raise exception 'PAYMENT: Forma de pagamento inválida.' using errcode = 'P0001';
  end if;
  -- Opções aceitas (rótulo gravado no pedido). A taxa vem do servidor
  -- (p_shipping_cost, configurada pelo admin); esta função só é
  -- executável pela service_role, então o cliente não altera a taxa.
  -- Sem p_shipping_cost, valem as taxas padrão de cada opção.
  if p_delivery_option not in (
    'Retirada na Loja', 'Retirada', 'Balcão', 'Entrega Local',
    'Mercado Livre', 'Shopee', 'Expresso', 'Transportadora'
  ) then
    raise exception 'DELIVERY: Opção de entrega inválida.' using errcode = 'P0001';
  end if;
  if p_shipping_cost is not null
     and (p_shipping_cost < 0 or p_shipping_cost > 1000) then
    raise exception 'DELIVERY: Taxa de entrega inválida.' using errcode = 'P0001';
  end if;
  v_shipping := coalesce(p_shipping_cost, case p_delivery_option
    when 'Retirada na Loja' then 0
    when 'Retirada' then 0
    when 'Balcão' then 0
    when 'Entrega Local' then 10.00
    when 'Mercado Livre' then 19.90
    when 'Shopee' then 19.90
    when 'Expresso' then 29.90
    when 'Transportadora' then 19.90
  end);

  -- Trava o cliente (serializa cashback) e o cupom (serializa limite de uso).
  select * into v_customer from public.customers
   where id = p_customer_id for update;
  if not found then
    raise exception 'CUSTOMER: Perfil do cliente não encontrado.' using errcode = 'P0001';
  end if;

  -- Idempotência: mesma chave do mesmo cliente = mesmo pedido (retry de
  -- rede, clique duplo em outra aba). Devolve o existente sem mexer em nada.
  if p_idempotency_key is not null and p_idempotency_key <> '' then
    select * into v_existing from public.orders
     where idempotency_key = p_idempotency_key
       and customer_id = p_customer_id;
    if found then
      return jsonb_build_object(
        'order', to_jsonb(v_existing),
        'cashback_balance', v_customer.cashback,
        'loyalty_points_balance', v_customer.loyalty_points,
        'duplicate', true
      );
    end if;
  end if;

  if v_coupon_code is not null then
    select * into v_coupon from public.coupons
     where code = v_coupon_code for update;
    if not found or not v_coupon.is_active
       or (v_coupon.starts_at is not null and v_coupon.starts_at > now())
       or (v_coupon.expires_at is not null and v_coupon.expires_at <= now())
       or (v_coupon.max_redemptions is not null
           and v_coupon.redemption_count >= v_coupon.max_redemptions) then
      raise exception 'COUPON: Cupom inválido ou expirado.' using errcode = 'P0001';
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;
    if v_product_id is null or v_quantity is null
       or v_quantity < 1 or v_quantity > 1000 then
      raise exception 'ITEMS: Item ou quantidade inválidos no pedido.' using errcode = 'P0001';
    end if;
  end loop;

  for v_item in
    select value from jsonb_array_elements(p_items)
     order by value ->> 'product_id'
  loop
    v_product_id := v_item ->> 'product_id';
    v_quantity := (v_item ->> 'quantity')::integer;

    select * into v_product from public.products
     where id = v_product_id for update;
    if not found or not v_product.is_active then
      raise exception 'PRODUCT: Produto não encontrado: %.', v_product_id
        using errcode = 'P0001';
    end if;
    if v_quantity > v_product.stock then
      raise exception 'STOCK: Estoque insuficiente para "%" (disponível: %).',
        v_product.name, v_product.stock using errcode = 'P0001';
    end if;

    v_unit_price := case
      when v_product.promo_price is not null
       and v_product.promo_price > 0
       and v_product.promo_price < v_product.price
      then v_product.promo_price else v_product.price end;
    v_subtotal := v_subtotal + round(v_unit_price * v_quantity, 2);

    update public.products
       set stock = stock - v_quantity
     where id = v_product_id;

    v_items_snapshot := v_items_snapshot || jsonb_build_array(jsonb_build_object(
      'product', jsonb_build_object(
        'id', v_product.id,
        'name', v_product.name,
        'description', v_product.description,
        'brand', v_product.brand,
        'price', v_product.price,
        'promoPrice', v_product.promo_price,
        'rating', v_product.rating,
        'stock', v_product.stock - v_quantity,
        'category', v_product.category,
        'code', v_product.code,
        'image', v_product.image,
        'reviews', v_product.reviews,
        'relatedProducts', v_product.related_products
      ),
      'quantity', v_quantity
    ));
  end loop;
  v_subtotal := round(v_subtotal, 2);

  if v_coupon_code is not null then
    if v_subtotal < v_coupon.min_purchase then
      raise exception 'COUPON: Compra mínima para este cupom é R$ %.',
        to_char(v_coupon.min_purchase, 'FM999999990.00') using errcode = 'P0001';
    end if;
    v_discount := case v_coupon.discount_type
      when 'percent' then round(v_subtotal * v_coupon.value / 100, 2)
      else v_coupon.value end;
    v_discount := least(v_discount, v_subtotal);
    update public.coupons
       set redemption_count = redemption_count + 1
     where code = v_coupon_code;
  end if;

  if coalesce(p_use_cashback, true) then
    v_cashback_used := least(
      v_customer.cashback,
      greatest(0, v_subtotal + v_shipping - v_discount)
    );
  end if;
  v_total := round(greatest(0,
    v_subtotal + v_shipping - v_discount - v_cashback_used), 2);
  -- Ganho calculado e guardado no pedido, mas só CREDITADO no pagamento
  -- confirmado/entrega (credit_order_rewards). Exceção: total zero já está
  -- pago, então credita agora.
  v_cashback_earned := round(v_subtotal * 0.05, 2);
  v_points_earned := floor(v_subtotal / 5)::integer;

  v_new_cashback := round(
    v_customer.cashback - v_cashback_used
    + case when v_total = 0 then v_cashback_earned else 0 end, 2);
  v_new_points := v_customer.loyalty_points
    + case when v_total = 0 then v_points_earned else 0 end;
  update public.customers
     set cashback = v_new_cashback,
         loyalty_points = v_new_points
   where id = p_customer_id;

  v_history := jsonb_build_array(jsonb_build_object(
    'status', 'Pendente',
    'date', v_date,
    'description', case
      when v_coupon_code is not null
        then 'Pedido recebido (cupom ' || v_coupon_code ||
             ' aplicado). Aguardando processamento de pagamento.'
      else 'Pedido recebido e aguardando processamento de pagamento.'
    end
  ));

  insert into public.orders (
    id, customer_id, date, items, total, status, payment_method,
    delivery_option, address, tracking_code, status_history,
    pix_confirmed, coupon_code, subtotal, shipping_cost, coupon_discount,
    cashback_used, cashback_earned, loyalty_points_earned, payment_status,
    idempotency_key, rewards_credited_at
  ) values (
    p_order_id, p_customer_id, v_date, v_items_snapshot, v_total, 'Pendente',
    p_payment_method, p_delivery_option, coalesce(p_address, '{}'::jsonb),
    p_tracking_code, v_history, false, v_coupon_code, v_subtotal, v_shipping,
    v_discount, v_cashback_used, v_cashback_earned, v_points_earned,
    case when v_total = 0 then 'paid'
         when p_payment_method = 'OnDelivery' then 'on_delivery'
         else 'pending' end,
    nullif(p_idempotency_key, ''),
    case when v_total = 0 then now() else null end
  )
  returning * into v_order;

  if v_total = 0 then
    update public.orders
       set pix_confirmed = (p_payment_method = 'PIX'), paid_at = now()
     where id = p_order_id
     returning * into v_order;
  end if;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'cashback_balance', v_new_cashback,
    'loyalty_points_balance', v_new_points,
    'duplicate', false
  );
end;
$$;

revoke all on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text, text, numeric
) from public, anon, authenticated;
grant execute on function public.create_order_transaction(
  uuid, text, jsonb, text, text, jsonb, text, boolean, text, text, numeric
) to service_role;

-- ----------------------------------------------------------------------------
-- 3. Cancelamento com estorno completo e idempotente.
--    - Já cancelado/estornado: devolve o pedido sem mexer de novo.
--    - Estoque volta, cashback usado volta, ganho só sai se já creditado,
--      cupom libera o uso. Sem saldo negativo.
--    - Motivo e quem cancelou ficam no address jsonb e no histórico.
-- ----------------------------------------------------------------------------
create or replace function public.cancel_order_transaction(
  p_order_id text,
  p_reason text,
  p_actor_name text default 'Equipe da loja',
  p_actor_role text default 'gerente'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_item jsonb;
  v_date text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI');
  v_reason text := left(trim(coalesce(p_reason, '')), 500);
begin
  if char_length(v_reason) < 3 then
    raise exception 'ORDER: Informe o motivo do cancelamento.' using errcode = 'P0001';
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER: Pedido não encontrado.' using errcode = 'P0001';
  end if;
  if v_order.status = 'Cancelado' or v_order.reversed_at is not null then
    return to_jsonb(v_order);
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(v_order.items, '[]'::jsonb))
  loop
    update public.products
       set stock = stock + coalesce((v_item ->> 'quantity')::integer, 0)
     where id = v_item -> 'product' ->> 'id';
  end loop;

  if v_order.customer_id is not null then
    update public.customers
       set cashback = greatest(0, round(
             cashback + v_order.cashback_used
             - case when v_order.rewards_credited_at is not null
                    then v_order.cashback_earned else 0 end, 2)),
           loyalty_points = greatest(0,
             loyalty_points
             - case when v_order.rewards_credited_at is not null
                    then v_order.loyalty_points_earned else 0 end)
     where id = v_order.customer_id;
  end if;

  if v_order.coupon_code is not null then
    update public.coupons
       set redemption_count = greatest(0, redemption_count - 1)
     where code = v_order.coupon_code;
  end if;

  update public.orders
     set status = 'Cancelado',
         payment_status = 'cancelled',
         pix_confirmed = false,
         reversed_at = now(),
         address = coalesce(address, '{}'::jsonb) || jsonb_build_object(
           'cancelReason', v_reason,
           'cancelledByName', left(coalesce(p_actor_name, 'Equipe da loja'), 120),
           'cancelledByRole', left(coalesce(p_actor_role, 'gerente'), 30),
           'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
         ),
         status_history = coalesce(status_history, '[]'::jsonb) ||
           jsonb_build_array(jsonb_build_object(
             'status', 'Cancelado',
             'date', v_date,
             'description', 'Pedido cancelado por ' ||
               coalesce(p_actor_name, 'Equipe da loja') || ' (' ||
               coalesce(p_actor_role, 'gerente') || '). Motivo: ' || v_reason ||
               ' Estoque, cashback e cupom estornados.'
           ))
   where id = p_order_id
   returning * into v_order;
  return to_jsonb(v_order);
end;
$$;

revoke all on function public.cancel_order_transaction(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.cancel_order_transaction(text, text, text, text)
  to service_role;

-- Conferência rápida (não altera nada):
select
  (select count(*) from public.orders where status = 'Cancelado') as pedidos_cancelados,
  (select count(*) from public.orders) as pedidos_total;

-- ============================================================================
-- 12. CADASTRO DE MOTOBOYS (2026-12-30)
--     Mesmo conteúdo de MOTOBOYS.sql: tabela couriers com RLS fechada
--     (só o backend acessa; CPF/PIX só gerente/administrador na API).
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
