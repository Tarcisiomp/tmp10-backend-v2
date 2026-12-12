-- ============================================================================================================
-- TMP10 — ETAPA 0.10 — Cria o CONTROLE e a AUDITORIA da migração dos tokens (conta por conta).
-- ============================================================================================================
-- NÃO migra tokens. NÃO altera ml_accounts nem ml_account_tokens. NÃO muda nenhuma conexão.
-- Cria:
--   • public.ml_token_migracoes        → uma linha por conta: situação (preparada → em_andamento → conferida → migrada;
--                                         ou falhou / revertida), etapa, tentativas, trava. NENHUM token.
--                                         O backend só LÊ do cofre uma conta com situacao = 'migrada' (modo duplo).
--   • public.ml_token_migracao_eventos → auditoria SOMENTE DE INCLUSÃO (nada é alterado nem apagado). NENHUM token.
--   • gatilho que impede registrar a conta com empresa diferente da dona da conta (isolamento entre empresas).
-- Acesso: só o backend (service_role). Navegador (anon/authenticated/PUBLIC) sem nenhum acesso; RLS ligado, sem
--         políticas. Backend sem DELETE/TRUNCATE nas duas e sem UPDATE na auditoria.
-- PRÉ-REQUISITO: 37 com todos os itens "bloqueia = sim" em ok = true.
-- Idempotente: pode rodar de novo sem erro e sem perder dados.
-- PARA DESFAZER: 38-etapa010-controle-migracao-reverter.sql
-- ============================================================================================================
begin;
set local lock_timeout = '10s';

create table if not exists public.ml_token_migracoes (
  ml_account_id uuid primary key references public.ml_accounts(id) on delete cascade,
  empresa_id uuid not null,
  plataforma text not null,
  apelido text,
  situacao text not null default 'preparada'
    check (situacao in ('preparada', 'em_andamento', 'conferida', 'migrada', 'falhou', 'revertida')),
  etapa text,
  ultimo_erro text,
  tentativas integer not null default 0,
  tokens_versao_conferida bigint,
  chave_impressao text,
  trava_ate timestamptz,
  trava_dono text,
  conferida_em timestamptz,
  migrada_em timestamptz,
  revertida_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists public.ml_token_migracao_eventos (
  id uuid primary key default gen_random_uuid(),
  ml_account_id uuid not null,          -- sem chave estrangeira de propósito: a auditoria sobrevive à conta
  empresa_id uuid,
  evento text not null,
  resultado text not null check (resultado in ('ok', 'falha', 'recusado', 'info')),
  detalhes jsonb not null default '{}'::jsonb,
  executado_por text,
  instancia text,
  criado_em timestamptz not null default now()
);
create index if not exists ml_token_migracao_eventos_conta_idx on public.ml_token_migracao_eventos (ml_account_id, criado_em desc);

-- Isolamento: a linha de controle só pode ter a empresa DONA da conta
create or replace function public.tmp10_migracao_confere_empresa()
returns trigger
language plpgsql as $f$
begin
  if new.empresa_id is distinct from (select a.empresa_id from public.ml_accounts a where a.id = new.ml_account_id) then
    raise exception 'empresa_id (%) não é a dona da conta %', new.empresa_id, new.ml_account_id;
  end if;
  return new;
end;
$f$;
drop trigger if exists tmp10_migracao_confere_empresa on public.ml_token_migracoes;
create trigger tmp10_migracao_confere_empresa
before insert or update on public.ml_token_migracoes
for each row execute function public.tmp10_migracao_confere_empresa();

-- Auditoria somente de inclusão (vale até para quem tiver privilégio de UPDATE/DELETE por engano)
create or replace function public.tmp10_migracao_eventos_somente_inclusao()
returns trigger
language plpgsql as $f$
begin
  raise exception 'a auditoria da migração é somente de inclusão (% recusado)', tg_op;
end;
$f$;
drop trigger if exists tmp10_migracao_eventos_somente_inclusao on public.ml_token_migracao_eventos;
create trigger tmp10_migracao_eventos_somente_inclusao
before update or delete on public.ml_token_migracao_eventos
for each row execute function public.tmp10_migracao_eventos_somente_inclusao();

revoke execute on function public.tmp10_migracao_confere_empresa() from public, anon, authenticated;
revoke execute on function public.tmp10_migracao_eventos_somente_inclusao() from public, anon, authenticated;

comment on table public.ml_token_migracoes is 'TMP10 Etapa 0.10: situação da migração de cada conta para o cofre. Sem tokens. Só o backend (service_role).';
comment on table public.ml_token_migracao_eventos is 'TMP10 Etapa 0.10: auditoria da migração (somente inclusão). Sem tokens. Só o backend (service_role).';

alter table public.ml_token_migracoes enable row level security;
alter table public.ml_token_migracao_eventos enable row level security;
revoke all on table public.ml_token_migracoes from public, anon, authenticated;
revoke all on table public.ml_token_migracao_eventos from public, anon, authenticated;
revoke delete, truncate on table public.ml_token_migracoes from service_role;
revoke update, delete, truncate on table public.ml_token_migracao_eventos from service_role;
grant select, insert, update on table public.ml_token_migracoes to service_role;
grant select, insert on table public.ml_token_migracao_eventos to service_role;

commit;

-- Conferência rápida (a completa é o 39)
select c.relname as tabela, c.relrowsecurity as rls_ligado,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as politicas,
       (select count(*) from information_schema.role_table_grants g where g.table_schema = 'public' and g.table_name = c.relname and g.grantee in ('anon', 'authenticated', 'PUBLIC')) as acessos_navegador
from pg_class c where c.oid in ('public.ml_token_migracoes'::regclass, 'public.ml_token_migracao_eventos'::regclass)
order by 1;
