-- Banco SIMULADO (PostgreSQL LOCAL) para testar os SQL 57 e 58 — NUNCA rodar no Supabase.
-- Imita: papéis do Supabase, auth.uid() pela sessão, tmp10_seg, tabelas do financeiro com as MESMAS regras (RLS) de produção
-- (consultadas em 16/12/2026).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $f$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
grant usage on schema auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role;

create table public.empresas (id uuid primary key, nome_empresa text, status text default 'ativo');
create table public.users (id uuid primary key default gen_random_uuid(), name text, role text, active boolean default true, empresa_id uuid references public.empresas(id), is_vendedor_externo boolean default false, auth_id uuid);
create schema tmp10_seg;
create or replace function tmp10_seg.minha_empresa_id() returns uuid language sql stable security definer set search_path = '' as $f$
  select u.empresa_id from public.users u where u.auth_id = auth.uid() and u.active limit 1 $f$;
create or replace function tmp10_seg.sou_vendedor_externo() returns boolean language sql stable security definer set search_path = '' as $f$
  select coalesce((select u.is_vendedor_externo from public.users u where u.auth_id = auth.uid() and u.active limit 1), false) $f$;
grant usage on schema tmp10_seg to anon, authenticated; grant execute on all functions in schema tmp10_seg to anon, authenticated;

-- contas e pedidos (só para o pré-teste conferir; o SQL 57 não mexe neles)
create table public.ml_accounts (id uuid primary key default gen_random_uuid(), empresa_id uuid, nickname text);
create table public.ml_orders (id bigserial primary key, empresa_id uuid, ml_order_id text, total_amount numeric, status text);

insert into public.empresas (id, nome_empresa) values ('0a000000-0000-4000-8000-00000000000a', 'Empresa A'), ('0b000000-0000-4000-8000-00000000000b', 'Empresa B');
insert into public.users (name, role, empresa_id, auth_id, is_vendedor_externo) values
  ('Admin A', 'admin', '0a000000-0000-4000-8000-00000000000a', 'aa000000-0000-4000-8000-0000000000a1', false),
  ('Admin B', 'admin', '0b000000-0000-4000-8000-00000000000b', 'bb000000-0000-4000-8000-0000000000b1', false),
  ('Vendedor externo A', 'funcionario', '0a000000-0000-4000-8000-00000000000a', 'aa000000-0000-4000-8000-0000000000a9', true);
insert into public.ml_orders (empresa_id, ml_order_id, total_amount, status) values ('0a000000-0000-4000-8000-00000000000a', '2000020094919968', 71.09, 'embalado');
