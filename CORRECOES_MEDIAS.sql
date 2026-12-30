-- ============================================================================
-- Capitão Embalagens — Correções de gravidade média (revisão 2026-12-29)
-- Executar UMA vez no SQL Editor do Supabase (idempotente: pode rodar de novo).
-- Mesmo conteúdo da seção 10 do SUPABASE_SETUP.sql.
--
-- 1. Lista de pedidos leve: view orders_list sem comprovante/QR base64.
-- 2. Cashback/pontos só após pagamento confirmado ou entrega.
-- 4. Escrita direta do cliente limitada (comprovante/perfil validados).
-- 5. Comprovante não desconfirma pedido já pago (também via escrita direta).
-- 6. Idempotência: pedido do site, pedido manual e mensagem do chat.
-- ============================================================================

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
