-- TMP10 — ETAPA 0 — Cria o COFRE de tokens: public.ml_account_tokens (acesso EXCLUSIVO do backend).
--
-- O QUE FAZ (só ACRESCENTA; não muda nenhuma conexão):
--   • tabela ml_account_tokens: 1 linha por conta (ml_account_id único), tokens CRIPTOGRAFADOS pelo backend com
--     AES-256-GCM (a chave fica só na variável TOKENS_CHAVE do Railway — nunca no banco), com trava de renovação por conta;
--   • ml_accounts ganha tokens_versao (versão da credencial, mantida pelo banco) e um gatilho que impede o navegador de
--     gravar credencial real (o ERP atual não grava token — nada muda para ele);
--   • RLS ligado SEM política + nenhum acesso para anon/authenticated → o navegador (ERP, Claude, funcionários) não lê
--     nem grava. Só o backend (service_role) usa.
-- DEPOIS DESTE SQL NADA MUDA NO FUNCIONAMENTO: o backend só começa a usar o cofre quando TOKENS_MODO=duplo.
-- COMO APLICAR: SQL Editor → cole → Run. Pode rodar mais de uma vez.
-- PARA DESFAZER: 33-ml-account-tokens-criar-reverter.sql (só depois de voltar ao modo legado — ver LEIA-ME).

begin;
set local lock_timeout = '10s';

create table if not exists public.ml_account_tokens (
  id uuid primary key default gen_random_uuid(),
  ml_account_id uuid not null unique references public.ml_accounts(id) on delete cascade,
  access_token_cifrado text,            -- v1.<iv>.<tag>.<cifrado> (base64url) — AES-256-GCM, AAD = id da conta
  refresh_token_cifrado text,
  expires_at timestamptz,
  chave_versao text not null default 'v1', -- impressão digital da chave usada (não revela a chave) — rotação de chave
  renovacao_ate timestamptz,                -- trava de renovação entre instâncias do backend (expira sozinha em 30 s)
  renovacao_dono text,
  estado text not null default 'ok' check (estado in ('ok','pendente','reconectar')), -- reconectar = só o botão Conectar libera
  estado_motivo text,
  estado_em timestamptz,
  recusas_renovacao integer not null default 0,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.ml_account_tokens add column if not exists renovacao_ate timestamptz;
alter table public.ml_account_tokens add column if not exists renovacao_dono text;
alter table public.ml_account_tokens add column if not exists estado text not null default 'ok';
alter table public.ml_account_tokens add column if not exists estado_motivo text;
alter table public.ml_account_tokens add column if not exists estado_em timestamptz;
alter table public.ml_account_tokens add column if not exists recusas_renovacao integer not null default 0;
-- ml_accounts.tokens_versao: número que o BANCO incrementa sempre que access_token/refresh_token mudam. O backend usa
-- para proteger a linha (trocar credencial real pelo marcador) com comparação ATÔMICA, sem pôr token em filtro.
-- O mesmo gatilho impede o NAVEGADOR (authenticated/anon) de gravar credencial real nessas colunas (só nulo ou marcador).
-- O ERP atual não grava token (confirmado em 11/12/2026: insere só empresa/plataforma/apelido/ativo/ml_user_id).
alter table public.ml_accounts add column if not exists tokens_versao bigint not null default 0;

create or replace function public.tmp10_ml_tokens_guarda() returns trigger language plpgsql as $f$
begin
  if current_user in ('authenticated', 'anon') then
    if (new.access_token is not null and new.access_token <> '[protegido-no-cofre]' and (tg_op = 'INSERT' or new.access_token is distinct from old.access_token))
       or (new.refresh_token is not null and new.refresh_token <> '[protegido-no-cofre]' and (tg_op = 'INSERT' or new.refresh_token is distinct from old.refresh_token)) then
      raise exception 'o navegador não pode gravar credenciais de marketplace';
    end if;
  end if;
  if tg_op = 'INSERT' then
    new.tokens_versao := 0;
  else
    new.tokens_versao := old.tokens_versao   -- ninguém escolhe a versão; só o banco incrementa
      + case when new.access_token is distinct from old.access_token or new.refresh_token is distinct from old.refresh_token then 1 else 0 end;
  end if;
  return new;
end $f$;
drop trigger if exists tmp10_ml_tokens_guarda on public.ml_accounts;
create trigger tmp10_ml_tokens_guarda before insert or update on public.ml_accounts for each row execute function public.tmp10_ml_tokens_guarda();
revoke execute on function public.tmp10_ml_tokens_guarda() from public, anon, authenticated;

comment on table public.ml_account_tokens is 'TMP10 Etapa 0: tokens ML/Shopee criptografados (AES-256-GCM). Acesso SOMENTE do backend (service_role).';

alter table public.ml_account_tokens enable row level security;
revoke all on table public.ml_account_tokens from public, anon, authenticated;
-- menor privilégio: o backend lê, cria e atualiza; NUNCA apaga (apagar a conta em ml_accounts remove a linha por cascata).
revoke delete, truncate on table public.ml_account_tokens from service_role;
grant select, insert, update on table public.ml_account_tokens to service_role;
commit;

select relname, relrowsecurity as rls_ligado,
       (select count(*) from pg_policies where schemaname='public' and tablename='ml_account_tokens') as politicas_deve_ser_0,
       (select count(*) from information_schema.role_table_grants g where g.table_schema='public' and g.table_name='ml_account_tokens' and g.grantee in ('anon','authenticated')) as acessos_navegador_deve_ser_0
from pg_class where oid = 'public.ml_account_tokens'::regclass;
