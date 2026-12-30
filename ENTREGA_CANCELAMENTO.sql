-- ============================================================================
-- Capitão Embalagens — Entrega/transportadoras, balcão e cancelamento
-- (pedido do Gleison em 2026-12-30). Executar UMA vez no SQL Editor do
-- Supabase (idempotente: pode rodar de novo). Mesmo conteúdo da seção 11
-- do SUPABASE_SETUP.sql.
--
-- 1. Status 'Cancelado' no CHECK de orders.status.
-- 2. create_order_transaction aceita Balcão, Mercado Livre, Shopee e
--    Expresso e recebe a taxa configurada pelo admin (p_shipping_cost,
--    validada no backend; função só executável pela service_role).
-- 3. cancel_order_transaction: cancela com motivo/quem cancelou e
--    estorna estoque, cashback usado/ganho creditado e cupom, uma vez só.
--    Quem pode cancelar (gerente/admin; entregue só admin) é validado
--    no backend antes de chamar esta função.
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
