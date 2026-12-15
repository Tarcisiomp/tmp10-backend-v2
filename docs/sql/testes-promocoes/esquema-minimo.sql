-- Esquema mínimo SIMULADO do Supabase para testar o SQL 50 em PostgreSQL LOCAL (nunca no Supabase).
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
-- como no Supabase: privilégios padrão dão tudo a anon/authenticated nas tabelas novas (pior caso)
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
create table public.empresas (id uuid primary key default gen_random_uuid(), nome_empresa text, status text);
create table public.ml_accounts (id uuid primary key default gen_random_uuid(), empresa_id uuid references public.empresas(id), nickname text, platform text default 'mercadolivre', active boolean default true);
create table public.comandos (id uuid primary key default gen_random_uuid(), empresa_id uuid, estado text);
create table public.config_financeiro (empresa_id uuid, imposto_global numeric);
insert into public.empresas (id, nome_empresa, status) values ('0a000000-0000-4000-8000-00000000000a','Tarcisio','ativo'), ('0b000000-0000-4000-8000-00000000000b','Outra','ativo');
insert into public.ml_accounts (id, empresa_id, nickname) values ('ca000000-0000-4000-8000-00000000000a','0a000000-0000-4000-8000-00000000000a','TARCISIO'), ('cb000000-0000-4000-8000-00000000000b','0b000000-0000-4000-8000-00000000000b','OUTRA');
insert into public.config_financeiro values ('0a000000-0000-4000-8000-00000000000a', 6);
