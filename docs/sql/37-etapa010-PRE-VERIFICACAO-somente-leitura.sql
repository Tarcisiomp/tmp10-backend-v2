-- ============================================================================================================
-- TMP10 — ETAPA 0.10 — PRÉ-VERIFICAÇÃO DA MIGRAÇÃO DOS TOKENS. SOMENTE LEITURA. Nenhum token é mostrado.
-- ============================================================================================================
-- Quando rodar: ANTES do SQL 38 e de novo ANTES de cada conta ser migrada.
-- O que faz: confere os pré-requisitos (cofre igual ao SQL 33, Etapa 0 fechada) e lista as contas por empresa e
--            plataforma com a situação de cada credencial — só sim/não, nunca o token.
-- Não grava nada: só SELECT. Pode rodar quantas vezes quiser.
-- RESULTADO ESPERADO (situação confirmada em 12/12/2026):
--   consulta 1 → todas as linhas "bloqueia = sim" com ok = true (as linhas "bloqueia = não" são informativas);
--   consulta 2 → 5 contas com credencial completa (4 TMP10 + 1 Tarcisio), 3 Shopee sem credencial, 0 no cofre;
--   consulta 3 → 1 linha: TARCISIOMORAISPEREIRA, outras_contas_com_credencial_na_empresa = 0.
-- ============================================================================================================

-- 1) Checklist de pré-requisitos
with cofre as (select to_regclass('public.ml_account_tokens') as t),
acl as (
  select a.grantee, a.privilege_type
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid = (select t from cofre)
)
select 'P01 cofre ml_account_tokens existe (SQL 33)' as item, (select t from cofre) is not null as ok, 'sim' as bloqueia
union all select 'P02 cofre com RLS ligado e nenhuma política',
  coalesce((select relrowsecurity from pg_class where oid = (select t from cofre)), false)
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_account_tokens'), 'sim'
union all select 'P03 navegador (anon / authenticated / PUBLIC) sem nenhum acesso ao cofre',
  (select t from cofre) is not null and not exists (select 1 from acl where grantee = 0 or grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated'))), 'sim'
union all select 'P04 backend (service_role) lê, cria e atualiza o cofre, sem DELETE/TRUNCATE',
  (select count(distinct privilege_type) from acl where grantee = (select oid from pg_roles where rolname = 'service_role') and privilege_type in ('SELECT', 'INSERT', 'UPDATE')) = 3
  and not exists (select 1 from acl where grantee = (select oid from pg_roles where rolname = 'service_role') and privilege_type in ('DELETE', 'TRUNCATE')), 'sim'
union all select 'P05 ml_account_id único no cofre (uma linha por conta)',
  exists (select 1 from pg_constraint where conrelid = (select t from cofre) and contype in ('u', 'p')
          and conkey = array[(select attnum from pg_attribute where attrelid = (select t from cofre) and attname = 'ml_account_id')]::int2[]), 'sim'
union all select 'P06 gatilho de guarda tmp10_ml_tokens_guarda ligado em ml_accounts',
  exists (select 1 from pg_trigger where tgname = 'tmp10_ml_tokens_guarda' and tgrelid = 'public.ml_accounts'::regclass and tgenabled <> 'D'), 'sim'
union all select 'P07 ml_accounts.tokens_versao existe (comparação atômica)',
  exists (select 1 from pg_attribute where attrelid = 'public.ml_accounts'::regclass and attname = 'tokens_versao' and not attisdropped), 'sim'
union all select 'P08 nenhuma conta com marcador [protegido-no-cofre] (modo cofre nunca foi ligado)',
  not exists (select 1 from public.ml_accounts where access_token = '[protegido-no-cofre]' or refresh_token = '[protegido-no-cofre]'), 'sim'
union all select 'P09 nenhuma linha do cofre em estado pendente/reconectar',
  (select t from cofre) is not null and not exists (select 1 from public.ml_account_tokens where estado <> 'ok'), 'sim'
union all select 'P10 nenhum usuário/loja duplicado na mesma plataforma (sem mistura de empresas)',
  not exists (select 1 from public.ml_accounts where ml_user_id is not null group by ml_user_id, coalesce(platform, 'mercadolivre') having count(*) > 1), 'sim'
union all select 'P11 conta piloto TARCISIOMORAISPEREIRA existe uma única vez',
  (select count(*) from public.ml_accounts where nickname = 'TARCISIOMORAISPEREIRA') = 1, 'sim'
union all select 'I01 (informativo) linhas já existentes no cofre = 0 no início',
  (select t from cofre) is not null and not exists (select 1 from public.ml_account_tokens), 'não'
union all select 'I02 (informativo) tabelas de controle da 0.10 já criadas (SQL 38)',
  to_regclass('public.ml_token_migracoes') is not null and to_regclass('public.ml_token_migracao_eventos') is not null, 'não'
union all select 'I03 (informativo) SQL 34 aplicado — metas sem acesso anon e sem política aberta',
  not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'metas_financeiras' and grantee = 'anon')
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras' and qual = 'true'), 'não';

-- 2) Contas por empresa e plataforma (sem token: só sim/não)
select e.nome_empresa as empresa, a.platform as plataforma, a.nickname as conta, a.id as conta_id, a.empresa_id, a.active as ativa,
       (a.access_token is not null and a.access_token <> '[protegido-no-cofre]') as access_real,
       (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]') as refresh_real,
       (a.access_token is not null and a.access_token <> '[protegido-no-cofre]') and (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]') as credencial_completa,
       (t.ml_account_id is not null) as tem_linha_no_cofre,
       t.estado as estado_no_cofre,
       a.expires_at as validade,
       case
         when (a.access_token is null or a.access_token = '[protegido-no-cofre]') and (a.refresh_token is null or a.refresh_token = '[protegido-no-cofre]') then 'NÃO MIGRAR — sem credencial'
         when (a.access_token is null or a.access_token = '[protegido-no-cofre]') or (a.refresh_token is null or a.refresh_token = '[protegido-no-cofre]') then 'NÃO MIGRAR — credencial incompleta (reconectar pelo ERP)'
         when a.nickname = 'TARCISIOMORAISPEREIRA' then '1º — conta piloto (empresa Tarcisio)'
         else 'depois do piloto — uma por vez, com autorização'
       end as acao
from public.ml_accounts a
left join public.empresas e on e.id = a.empresa_id
left join public.ml_account_tokens t on t.ml_account_id = a.id
order by (a.nickname = 'TARCISIOMORAISPEREIRA') desc, e.nome_empresa, a.platform, a.nickname;

-- 3) Conta piloto: o id que vai em TOKENS_CONTAS_COFRE e a prova de isolamento da empresa
select a.id as conta_id_para_TOKENS_CONTAS_COFRE, a.nickname as apelido, a.empresa_id, e.nome_empresa as empresa, a.platform as plataforma,
       (select count(*) from public.ml_accounts o where o.empresa_id = a.empresa_id and o.id <> a.id
          and ((o.access_token is not null and o.access_token <> '[protegido-no-cofre]') or (o.refresh_token is not null and o.refresh_token <> '[protegido-no-cofre]'))) as outras_contas_com_credencial_na_empresa
from public.ml_accounts a left join public.empresas e on e.id = a.empresa_id
where a.nickname = 'TARCISIOMORAISPEREIRA';
