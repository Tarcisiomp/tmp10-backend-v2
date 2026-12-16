-- Banco SIMULADO (PostgreSQL LOCAL) para testar o SQL 53 — NUNCA rodar no Supabase.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
-- ml_accounts com as colunas de produção (consultadas em 16/12/2026) e acesso de navegador aberto (pior caso)
create table public.ml_accounts (id uuid primary key default gen_random_uuid(), account_id text, ml_user_id text unique, nickname text, access_token text, refresh_token text,
  expires_at timestamptz, active boolean, created_at timestamptz default now(), empresa_id uuid, platform text, tokens_versao bigint default 0);
grant all on public.ml_accounts to anon, authenticated, service_role;
insert into public.ml_accounts (id, ml_user_id, nickname, access_token, refresh_token, expires_at, active, empresa_id, platform) values
 ('a22d4c2f-cd63-4af1-a7ad-52b582c474cd', '351876554', 'Adao Materiais Shopee', 'AT-ADAO', 'RT-ADAO', now() + interval '3 hours', true, '373dfa32-8b95-41b3-8d40-79c8187a6522', 'shopee'),
 ('59f823b3-6de8-4873-ac53-864f64454d3a', 'shopee_1797014966089_8419', 'tarcisiompereira@hotmail.com', null, null, null, true, '373dfa32-8b95-41b3-8d40-79c8187a6522', 'shopee'),
 ('cb7474b3-c0bd-4e56-9c0b-6f065d26280f', 'shopee_1787339606952_4958', 'TMP SHOPEE', null, null, null, true, '373dfa32-8b95-41b3-8d40-79c8187a6522', 'shopee'),
 ('11111111-0000-4000-8000-000000000001', '123456', 'ML Adao', 'AT-ML', 'RT-ML', now() + interval '3 hours', true, '373dfa32-8b95-41b3-8d40-79c8187a6522', 'mercadolivre');
