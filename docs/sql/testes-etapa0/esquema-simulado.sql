-- Esquema SIMULADO para testar os SQL 30–35 num PostgreSQL LOCAL (NUNCA rodar no Supabase real).
-- Esquema SIMULADO para testar os SQL num PostgreSQL local (NUNCA rodar no Supabase real).
-- Imita o Supabase do TMP10 em 11/12/2026 (roles, tmp10_seg, empresas, users, ml_accounts), sem dados reais.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists extensions;
create schema tmp10_seg;
create table public.empresas (id uuid primary key default gen_random_uuid(), nome_empresa text);
create or replace function tmp10_seg.minha_empresa_id() returns uuid language sql stable as $f$ select (current_setting('app.empresa', true))::uuid $f$;
grant usage on schema tmp10_seg to authenticated, anon; grant execute on function tmp10_seg.minha_empresa_id() to authenticated, anon;
create table public.ml_accounts (id uuid primary key default gen_random_uuid(), nickname text, platform text default 'mercadolivre', ml_user_id text unique, active boolean, empresa_id uuid references empresas(id), access_token text, refresh_token text, expires_at timestamptz, created_at timestamptz default now(), account_id text);
create table public.users (id uuid primary key default gen_random_uuid(), auth_id uuid, active boolean, empresa_id uuid references empresas(id), role text);
grant select, insert, update, delete on public.ml_accounts to authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
alter table public.ml_accounts enable row level security;
create policy ml_sel on public.ml_accounts for select to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()));
insert into empresas (id, nome_empresa) values ('11111111-1111-1111-1111-111111111111','TMP10 - Operação Interna'),('22222222-2222-2222-2222-222222222222','Tarcisio');
insert into users (id, active, empresa_id, role) values
 ('a0000000-0000-0000-0000-00000000000a', true,  '11111111-1111-1111-1111-111111111111','admin'),
 ('a0000000-0000-0000-0000-0000000000f1', true,  '11111111-1111-1111-1111-111111111111','funcionario'),
 ('a0000000-0000-0000-0000-0000000000d0', false, '11111111-1111-1111-1111-111111111111','admin'),
 ('b0000000-0000-0000-0000-00000000000b', true,  '22222222-2222-2222-2222-222222222222','admin');
insert into ml_accounts (id, nickname, platform, ml_user_id, active, empresa_id, access_token, refresh_token, expires_at) values
 ('aaaaaaaa-0000-0000-0000-000000000001','ADAO MATERIAIS','mercadolivre','1',true,'11111111-1111-1111-1111-111111111111','[protegido-no-cofre]','[protegido-no-cofre]',now()),
 ('aaaaaaaa-0000-0000-0000-000000000002','CONTA DA EMPRESA B','mercadolivre','2',true,'22222222-2222-2222-2222-222222222222','[protegido-no-cofre]','[protegido-no-cofre]',now());
-- políticas de gravação iguais às do Supabase real (por empresa)
create policy ml_upd on public.ml_accounts for update to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));
create policy ml_ins on public.ml_accounts for insert to authenticated with check (empresa_id = (select tmp10_seg.minha_empresa_id()));

create table if not exists clientes_saas (id uuid primary key default gen_random_uuid(), empresa text, nome text, email text, whatsapp text, usuario text, senha text, status text, modulos jsonb, vencimento date, ultimo_pagamento timestamptz, created_at timestamptz default now());
create table if not exists metas_financeiras (id uuid primary key default gen_random_uuid(), mes int, ano int, meta_faturamento numeric, created_at timestamptz default now());
grant all on clientes_saas, metas_financeiras to anon, authenticated, service_role;
