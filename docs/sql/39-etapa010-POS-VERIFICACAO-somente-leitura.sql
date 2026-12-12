-- ============================================================================================================
-- TMP10 — ETAPA 0.10 — PÓS-VERIFICAÇÃO (depois do SQL 38 e depois de CADA conta migrada). SOMENTE LEITURA.
-- ============================================================================================================
-- Nenhum token é mostrado: o SQL compara DENTRO do banco e devolve só sim/não.
-- RESULTADO ESPERADO:
--   consulta 1 → todas as linhas com ok = true;
--   consulta 2 → cada conta com a situação esperada naquele momento (ex.: depois do piloto, só TARCISIOMORAISPEREIRA
--                 "migrada"; as contas da TMP10 sem registro, sem linha no cofre e com credencial real na tabela);
--   consulta 3 → últimos eventos da auditoria (sem token).
-- A conferência criptográfica (decifrar e comparar access/refresh) é feita pelo backend:
--   GET /api/seguranca/tokens/migracao/conta/:id/pos-verificacao?empresa_id=...
-- ============================================================================================================

-- 1) Checklist
with acl as (
  select c.relname, a.grantee, a.privilege_type
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid in (select x from (values (to_regclass('public.ml_token_migracoes')), (to_regclass('public.ml_token_migracao_eventos'))) v(x) where x is not null)
), papel as (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role'))
select 'M01 tabelas de controle e auditoria existem (SQL 38)' as item,
  to_regclass('public.ml_token_migracoes') is not null and to_regclass('public.ml_token_migracao_eventos') is not null as ok
union all select 'M02 RLS ligado e nenhuma política nas duas tabelas',
  coalesce((select bool_and(relrowsecurity) from pg_class where oid in (to_regclass('public.ml_token_migracoes'), to_regclass('public.ml_token_migracao_eventos'))), false)
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('ml_token_migracoes', 'ml_token_migracao_eventos'))
union all select 'M03 navegador (anon / authenticated / PUBLIC) sem nenhum acesso às duas tabelas',
  not exists (select 1 from acl where grantee = 0 or grantee in (select oid from papel where rolname in ('anon', 'authenticated')))
union all select 'M04 backend sem DELETE/TRUNCATE no controle e sem UPDATE/DELETE/TRUNCATE na auditoria',
  not exists (select 1 from acl where grantee = (select oid from papel where rolname = 'service_role')
              and ((relname = 'ml_token_migracoes' and privilege_type in ('DELETE', 'TRUNCATE'))
                or (relname = 'ml_token_migracao_eventos' and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE'))))
union all select 'M05 backend pode ler/criar/atualizar o controle e ler/incluir na auditoria',
  (select count(*) from acl where grantee = (select oid from papel where rolname = 'service_role') and relname = 'ml_token_migracoes' and privilege_type in ('SELECT', 'INSERT', 'UPDATE')) = 3
  and (select count(*) from acl where grantee = (select oid from papel where rolname = 'service_role') and relname = 'ml_token_migracao_eventos' and privilege_type in ('SELECT', 'INSERT')) = 2
union all select 'M06 gatilhos de isolamento por empresa e de auditoria somente-inclusão ligados',
  exists (select 1 from pg_trigger where tgname = 'tmp10_migracao_confere_empresa' and tgenabled <> 'D')
  and exists (select 1 from pg_trigger where tgname = 'tmp10_migracao_eventos_somente_inclusao' and tgenabled <> 'D')
union all select 'M07 todo registro de controle tem a MESMA empresa da conta (sem mistura de empresas)',
  to_regclass('public.ml_token_migracoes') is not null
  and not exists (select 1 from public.ml_token_migracoes m join public.ml_accounts a on a.id = m.ml_account_id where m.empresa_id is distinct from a.empresa_id)
union all select 'M08 toda conta "migrada" tem access E refresh cifrados no cofre, em estado ok',
  to_regclass('public.ml_token_migracoes') is not null
  and not exists (select 1 from public.ml_token_migracoes m left join public.ml_account_tokens t on t.ml_account_id = m.ml_account_id
                  where m.situacao = 'migrada' and (t.ml_account_id is null or t.access_token_cifrado is null or t.refresh_token_cifrado is null or t.estado <> 'ok'))
union all select 'M09 toda conta "migrada" continua com credencial real na tabela (modo duplo: volta é segura)',
  to_regclass('public.ml_token_migracoes') is not null
  and not exists (select 1 from public.ml_token_migracoes m join public.ml_accounts a on a.id = m.ml_account_id
                  where m.situacao = 'migrada' and (a.access_token is null or a.access_token = '[protegido-no-cofre]' or a.refresh_token is null or a.refresh_token = '[protegido-no-cofre]'))
union all select 'M10 nenhuma migração presa "em andamento" (trava vencida)',
  to_regclass('public.ml_token_migracoes') is not null
  and not exists (select 1 from public.ml_token_migracoes where situacao = 'em_andamento' and (trava_ate is null or trava_ate < now()))
union all select 'M11 a auditoria não contém nenhum token (comparado dentro do banco)',
  to_regclass('public.ml_token_migracao_eventos') is not null
  and not exists (select 1 from public.ml_token_migracao_eventos e join public.ml_accounts a on true
                  where (a.access_token is not null and length(a.access_token) >= 6 and a.access_token <> '[protegido-no-cofre]' and position(a.access_token in e.detalhes::text) > 0)
                     or (a.refresh_token is not null and length(a.refresh_token) >= 6 and a.refresh_token <> '[protegido-no-cofre]' and position(a.refresh_token in e.detalhes::text) > 0))
union all select 'M12 o controle da migração não contém nenhum token (comparado dentro do banco)',
  to_regclass('public.ml_token_migracoes') is not null
  and not exists (select 1 from public.ml_token_migracoes m join public.ml_accounts a on true
                  where (a.access_token is not null and length(a.access_token) >= 6 and a.access_token <> '[protegido-no-cofre]' and position(a.access_token in coalesce(m.ultimo_erro, '') || coalesce(m.etapa, '')) > 0)
                     or (a.refresh_token is not null and length(a.refresh_token) >= 6 and a.refresh_token <> '[protegido-no-cofre]' and position(a.refresh_token in coalesce(m.ultimo_erro, '') || coalesce(m.etapa, '')) > 0))
union all select 'M13 nenhuma linha do cofre em estado pendente/reconectar',
  not exists (select 1 from public.ml_account_tokens where estado <> 'ok')
union all select 'M14 nenhuma conta com marcador [protegido-no-cofre] (modo cofre ainda não foi ligado)',
  not exists (select 1 from public.ml_accounts where access_token = '[protegido-no-cofre]' or refresh_token = '[protegido-no-cofre]');

-- 2) Situação por conta (sem token)
select e.nome_empresa as empresa, a.platform as plataforma, a.nickname as conta, a.id as conta_id,
       m.situacao, m.etapa, m.tentativas, m.migrada_em, m.revertida_em,
       (a.access_token is not null and a.access_token <> '[protegido-no-cofre]') as access_real_na_tabela,
       (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]') as refresh_real_na_tabela,
       (t.access_token_cifrado is not null) as access_no_cofre,
       (t.refresh_token_cifrado is not null) as refresh_no_cofre,
       t.estado as estado_no_cofre,
       (select count(*) from public.ml_token_migracao_eventos ev where ev.ml_account_id = a.id) as eventos_auditoria
from public.ml_accounts a
left join public.empresas e on e.id = a.empresa_id
left join public.ml_account_tokens t on t.ml_account_id = a.id
left join public.ml_token_migracoes m on m.ml_account_id = a.id
order by (m.situacao = 'migrada') desc nulls last, e.nome_empresa, a.platform, a.nickname;

-- 3) Últimos 30 eventos da auditoria (sem token)
select ev.criado_em, a.nickname as conta, ev.evento, ev.resultado, ev.detalhes, ev.instancia
from public.ml_token_migracao_eventos ev left join public.ml_accounts a on a.id = ev.ml_account_id
order by ev.criado_em desc limit 30;
