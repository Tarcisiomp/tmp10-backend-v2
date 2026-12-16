-- Banco SIMULADO (PostgreSQL LOCAL) para testar o SQL 52 — NUNCA rodar no Supabase.
-- Imita: papéis do Supabase, auth.uid() pela sessão, tmp10_seg, tabelas do financeiro com as MESMAS regras (RLS) de produção
-- (consultadas em 16/12/2026) e o armazenamento (storage.buckets / storage.objects / storage.foldername).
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

-- financeiro exatamente como em produção (colunas, checks e regras)
create table public.fin_contas (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, nome text not null, tipo text not null, saldo_atual numeric not null default 0, ativo boolean default true, created_at timestamptz default now(), updated_at timestamptz default now(), dia_fechamento int, dia_vencimento_fatura int);
create table public.fin_recorrencias (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, fornecedor text not null, descricao text, valor numeric not null, dia_vencimento int not null, categoria text, conta_id uuid, antecedencia_dias int not null default 5, proxima_geracao date not null, ativo boolean default true, created_at timestamptz default now());
create table public.fin_contas_pagar (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, fornecedor text not null, documento text, descricao text, valor numeric not null, vencimento date not null, categoria text,
  conta_id uuid references public.fin_contas(id), status text not null default 'pendente' check (status = any (array['pendente','pago','vencido'])), data_pagamento date, observacao text, anexo_url text, recorrente boolean default false,
  created_at timestamptz default now(), updated_at timestamptz default now(), recorrencia_id uuid references public.fin_recorrencias(id), cartao_conta_id uuid references public.fin_contas(id), periodo_referencia text);
create index idx_fin_contas_pagar_empresa on public.fin_contas_pagar (empresa_id, status);
create table public.fin_lancamentos (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, conta_id uuid not null, tipo text not null, valor numeric not null, descricao text, categoria text, data date not null, origem text, origem_id uuid, created_at timestamptz default now());
do $$ declare t text; begin
  foreach t in array array['fin_contas','fin_recorrencias','fin_contas_pagar','fin_lancamentos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy tmp10_%1$s_ler on public.%1$I for select to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()))$p$, t);
    execute format($p$create policy tmp10_%1$s_criar on public.%1$I for insert to authenticated with check (empresa_id = (select tmp10_seg.minha_empresa_id()))$p$, t);
    execute format($p$create policy tmp10_%1$s_alterar on public.%1$I for update to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()))$p$, t);
    execute format($p$create policy tmp10_%1$s_excluir on public.%1$I for delete to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()))$p$, t);
    execute format($p$create policy tmp10_p13_%1$s_ler on public.%1$I as restrictive for select to authenticated using (not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
    execute format($p$create policy tmp10_p13_%1$s_criar on public.%1$I as restrictive for insert to authenticated with check (not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
    execute format($p$create policy tmp10_p13_%1$s_alterar on public.%1$I as restrictive for update to authenticated using (not (select tmp10_seg.sou_vendedor_externo())) with check (not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
    execute format($p$create policy tmp10_p13_%1$s_excluir on public.%1$I as restrictive for delete to authenticated using (not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
  end loop; end $$;

-- armazenamento (imitação mínima do Supabase Storage)
create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, owner uuid default auth.uid(), created_at timestamptz default now());
create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $f$;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role; grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
grant execute on function storage.foldername(text) to anon, authenticated;
insert into storage.buckets (id, name, public) values ('revendas-fotos', 'revendas-fotos', true);

-- duas empresas, usuários e uma conta antiga (do jeito de hoje) em cada
insert into public.empresas (id, nome_empresa) values ('0a000000-0000-4000-8000-00000000000a', 'Empresa A'), ('0b000000-0000-4000-8000-00000000000b', 'Empresa B');
insert into public.users (name, role, empresa_id, auth_id, is_vendedor_externo) values
  ('Admin A', 'admin', '0a000000-0000-4000-8000-00000000000a', 'aa000000-0000-4000-8000-0000000000a1', false),
  ('Admin B', 'admin', '0b000000-0000-4000-8000-00000000000b', 'bb000000-0000-4000-8000-0000000000b1', false),
  ('Vendedor externo A', 'funcionario', '0a000000-0000-4000-8000-00000000000a', 'aa000000-0000-4000-8000-0000000000a9', true);
insert into public.fin_contas (id, empresa_id, nome, tipo, saldo_atual) values ('c0000000-0000-4000-8000-00000000000a', '0a000000-0000-4000-8000-00000000000a', 'Banco A', 'banco', 5000);
insert into public.fin_contas_pagar (id, empresa_id, fornecedor, valor, vencimento, status, anexo_url) values
  ('d0000000-0000-4000-8000-000000000001', '0a000000-0000-4000-8000-00000000000a', 'Conta antiga A', 120, current_date - 3, 'vencido', 'https://exemplo/antigo.jpg'),
  ('d0000000-0000-4000-8000-000000000002', '0b000000-0000-4000-8000-00000000000b', 'Conta antiga B', 80, current_date + 10, 'pendente', null);
