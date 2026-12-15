-- Banco SIMULADO para testar os SQL 46, 46b, 47 e 47-reverter num PostgreSQL LOCAL (NUNCA rodar no Supabase real).
-- Imita o Supabase: papéis anon/authenticated/service_role, auth.uid() lido da sessão (request.jwt.claims), privilégios
-- PADRÃO do Supabase (tudo liberado para anon/authenticated em tabela e função nova), tmp10_seg com as duas funções.
-- Monta de propósito o PIOR estado PLAUSÍVEL do banco real, para provar que a auditoria acha e o 47 fecha:
--   • users: anon lê as linhas do login antigo (inclusive password) e authenticated pode alterar o próprio cadastro;
--   • empresas: authenticated altera QUALQUER coluna da própria empresa (status, plano, trial…);
--   • funções p13_* executáveis por todos; metas no estado exato do SQL 34. Dados e senhas FALSOS.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $f$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$f$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create table public.empresas (
  id uuid primary key default gen_random_uuid(), nome_empresa text, status text default 'ativo', plano text, trial_inicio date, trial_fim date,
  dia_vencimento_fatura int, ultimo_fechamento date, modulos jsonb, documento text,
  caixa_saldo_inicial numeric, revenda_chave_pix_recebimento text, revenda_custo_maquininha_parcelas jsonb, revenda_desconto_avista numeric,
  revenda_logo_url text, revenda_max_parcelas_cartao int, revenda_percentual_nf numeric, revenda_prazos_dias jsonb,
  revenda_taxas_cartao_parcela jsonb, revenda_tipo_chave_pix_recebimento text, revenda_valor_minimo_parcela numeric,
  revenda_valor_minimo_parcela_cartao numeric, revenda_valor_minimo_pedido numeric);
create table public.users (
  id uuid primary key default gen_random_uuid(), name text, username text unique, email text, password text not null, role text,
  active boolean default true, created_at timestamptz default now(), phone text, cargo text, empresa_id uuid references public.empresas(id),
  is_vendedor_externo boolean default false, auth_id uuid);

create schema tmp10_seg;
create or replace function tmp10_seg.minha_empresa_id() returns uuid language sql stable security definer set search_path = '' as $f$
  select u.empresa_id from public.users u where u.auth_id = auth.uid() and u.active limit 1
$f$;
create or replace function tmp10_seg.sou_vendedor_externo() returns boolean language sql stable security definer set search_path = '' as $f$
  select coalesce((select u.is_vendedor_externo from public.users u where u.auth_id = auth.uid() and u.active limit 1), false)
$f$;
grant usage on schema tmp10_seg to anon, authenticated;
grant execute on function tmp10_seg.minha_empresa_id(), tmp10_seg.sou_vendedor_externo() to anon, authenticated;

-- users (pior caso plausível)
alter table public.users enable row level security;
create policy users_da_empresa on public.users for select to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()));
create policy users_altera_empresa on public.users for update to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()));
create policy users_login_antigo on public.users for select to anon using (auth_id is null and active);

-- empresas
alter table public.empresas enable row level security;
create policy empresas_da_empresa on public.empresas for select to authenticated using (id = (select tmp10_seg.minha_empresa_id()));
create policy empresas_altera on public.empresas for update to authenticated using (id = (select tmp10_seg.minha_empresa_id())) with check (id = (select tmp10_seg.minha_empresa_id()));
create policy empresas_status_login_antigo on public.empresas for select to anon using (true);

-- metas_financeiras exatamente como depois do SQL 34
create table public.metas_financeiras (id uuid primary key default gen_random_uuid(), mes int, ano int, meta_faturamento numeric, created_at timestamptz default now(),
  empresa_id uuid references public.empresas(id));
alter table public.metas_financeiras enable row level security;
create policy metas_financeiras_da_empresa on public.metas_financeiras for all to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));
revoke all on table public.metas_financeiras from anon, authenticated;
grant select, insert, update, delete on table public.metas_financeiras to authenticated;

-- revenda + funções P13 de gatilho (executáveis por todos, como o Supabase cria)
create table public.revenda_pedidos (id uuid primary key default gen_random_uuid(), empresa_id uuid references public.empresas(id), total numeric, comissao numeric);
create table public.products (id uuid primary key default gen_random_uuid(), empresa_id uuid references public.empresas(id), name text, estoque_atual int, so_estoque boolean);
create or replace function public.p13_comissao_vendedor() returns trigger language plpgsql security definer set search_path = '' as $f$
begin new.comissao := round(coalesce(new.total, 0) * 0.1, 2); return new; end $f$;
create or replace function public.p13_produto_so_estoque() returns trigger language plpgsql as $f$
begin new.so_estoque := coalesce(new.estoque_atual, 0) > 0; return new; end $f$;
create trigger p13_comissao before insert or update on public.revenda_pedidos for each row execute function public.p13_comissao_vendedor();
create trigger p13_so_estoque before insert or update on public.products for each row execute function public.p13_produto_so_estoque();
alter table public.revenda_pedidos enable row level security;
alter table public.products enable row level security;
create policy rp_empresa on public.revenda_pedidos for all to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));
create policy pr_empresa on public.products for all to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));

-- RPC usada pelo ERP
create table public.fin_contas (id uuid primary key default gen_random_uuid(), empresa_id uuid references public.empresas(id), saldo numeric default 0);
alter table public.fin_contas enable row level security;
create policy fc_empresa on public.fin_contas for all to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));
create or replace function public.fin_ajustar_saldo(p_conta_id uuid, p_valor numeric) returns void language sql security definer set search_path = '' as $f$
  update public.fin_contas set saldo = saldo + p_valor where id = p_conta_id and empresa_id = (select tmp10_seg.minha_empresa_id())
$f$;

-- clientes_saas no estado do SQL 32; ml_accounts para o SQL 33 (aplicado em seguida pelo script)
create table public.clientes_saas (id uuid primary key default gen_random_uuid(), empresa text, senha text);
alter table public.clientes_saas enable row level security;
revoke all on table public.clientes_saas from anon, authenticated;
create table public.ml_accounts (id uuid primary key default gen_random_uuid(), nickname text, platform text default 'mercadolivre', ml_user_id text unique, active boolean,
  empresa_id uuid references public.empresas(id), access_token text, refresh_token text, expires_at timestamptz, created_at timestamptz default now(), account_id text);
alter table public.ml_accounts enable row level security;
revoke all on table public.ml_accounts from anon;
create policy ml_empresa on public.ml_accounts for all to authenticated using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo())) with check (empresa_id = (select tmp10_seg.minha_empresa_id()));

-- DADOS FALSOS: empresa A (TMP10) e B (Tarcisio)
insert into public.empresas (id, nome_empresa, status, plano, trial_fim) values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'TMP10', 'ativo', 'pro', null),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Tarcisio', 'bloqueado', 'basico', '2026-12-01');
insert into public.users (id, name, username, email, password, role, active, empresa_id, is_vendedor_externo, auth_id) values
 ('10000000-0000-0000-0000-000000000001', 'Admin A', 'admina', 'a@x', '!supabase-auth:xyz', 'admin', true, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, 'a1000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002', 'Func A', 'funca', null, 'senhaAntigaFunc', 'employee', true, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, 'a1000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000003', 'Vendedor Ext A', 'venda', null, 'senhaAntigaVend', 'vendedor', true, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true, 'a1000000-0000-0000-0000-000000000003'),
 ('10000000-0000-0000-0000-000000000004', 'Inativo A', 'inata', null, 'x', 'employee', false, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, 'a1000000-0000-0000-0000-000000000004'),
 ('10000000-0000-0000-0000-000000000005', 'Legado A', 'legadoa', null, 'SENHA-LEGADO-VISIVEL', 'employee', true, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, null),
 ('20000000-0000-0000-0000-000000000001', 'Admin B', 'adminb', 'b@x', '!supabase-auth:abc', 'admin', true, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', false, 'b1000000-0000-0000-0000-000000000001');
insert into public.metas_financeiras (id, mes, ano, meta_faturamento, empresa_id) values
 ('c0000000-0000-0000-0000-00000000000a', 12, 2026, 1000, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
 ('c0000000-0000-0000-0000-00000000000b', 12, 2026, 2000, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
insert into public.ml_accounts (id, nickname, ml_user_id, active, empresa_id, access_token, refresh_token) values
 ('d0000000-0000-0000-0000-000000000001', 'ADAO', '1', true, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'SIM-AT-1', 'SIM-RT-1');
insert into public.fin_contas (id, empresa_id, saldo) values ('e0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 0), ('e0000000-0000-0000-0000-00000000000b', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 0);
