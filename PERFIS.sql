-- ============================================================================
-- Capitão Embalagens — Equipe e perfis (atendente / gerente / administrador)
-- Execute no SQL Editor do Supabase (projeto da loja). Idempotente: pode
-- rodar de novo sem apagar nada.
--
-- O que faz:
--   1. Evolui public.admins com role (admin|gerente|atendente), name e
--      active. Quem já está na tabela continua administrador (default).
--   2. is_admin() passa a valer só para administrador ativo — atendente e
--      gerente NÃO ganham acesso direto às tabelas pela RLS; o acesso deles
--      é só pela API do backend, que valida o papel em cada rota.
--   3. is_staff()/staff_role() para consultas futuras.
--
-- Sem este SQL, o sistema continua como antes: quem está em admins é
-- administrador total e a tela "Equipe e perfis" avisa para executar aqui.
-- ============================================================================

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
