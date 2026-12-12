-- TMP10 — ETAPA 1 — PÓS-VERIFICAÇÃO. SOMENTE LEITURA. Todos os itens "ok = true".
with t(nome) as (values ('comandos'),('comandos_itens'),('comandos_eventos'),('comandos_config'),('comandos_empresa'),('permissoes_usuario'),('aprovacao_pins'),('comandos_aprovacoes'),('comandos_recibos'))
select 'tabela ' || nome || ': existe, RLS ligado, sem política, sem acesso do navegador' as item,
       to_regclass('public.' || nome) is not null
       and (select relrowsecurity from pg_class where oid = to_regclass('public.' || nome))
       and not exists (select 1 from pg_policies where schemaname='public' and tablename=nome)
       and not exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name=nome and grantee in ('anon','authenticated')) as ok
from t
union all select 'auditoria imutável (triggers)', (select count(*) = 2 from pg_trigger where tgrelid = to_regclass('public.comandos_eventos') and tgname like 'tmp10_cmd_eventos_sem_%')
union all select 'idempotência única por empresa', exists (select 1 from pg_constraint where conname = 'comandos_idempotencia_unica')
union all select 'aprovação obrigatória no banco', exists (select 1 from pg_constraint where conname = 'comandos_aprovacao_obrigatoria')
union all select 'financeiro nunca executa', exists (select 1 from pg_constraint where conname = 'comandos_financeiro_nao_executa')
union all select 'aprovação exige prova gravada', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_aprovacao_valida')
union all select 'itens com identidade imutável', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_item_imutavel')
union all select 'auditoria encadeada por hash', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_eventos_encadear')
union all select 'provas de aprovação: sem apagar/truncate', (select count(*) = 2 from pg_trigger where tgname in ('tmp10_cmd_aprovacoes_sem_apagar','tmp10_cmd_aprovacoes_sem_truncate'))
union all select 'recibos: sem alterar/apagar/truncate', (select count(*) = 2 from pg_trigger where tgname in ('tmp10_cmd_recibos_sem_alterar','tmp10_cmd_recibos_sem_truncate'))
union all select 'backend sem UPDATE/DELETE em eventos, provas e recibos', not exists (select 1 from information_schema.role_table_grants where table_schema='public'
  and table_name in ('comandos_eventos','comandos_aprovacoes','comandos_recibos') and grantee='service_role' and privilege_type in ('UPDATE','DELETE','TRUNCATE'))
union all select 'fluxo: comando nasce só recebido/recusado (gatilho)', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_novo')
union all select 'fluxo: transições, permissão, pausa e modo (gatilho)', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_fluxo')
union all select 'fluxo: itens só antes da aprovação (gatilho)', exists (select 1 from pg_trigger where tgname = 'tmp10_cmd_item_novo')
union all select 'funções internas sem EXECUTE para o navegador', not exists (select 1 from information_schema.routine_privileges where routine_schema='public'
  and routine_name like 'tmp10_cmd_%' and grantee in ('anon','authenticated','PUBLIC'))
union all select 'aprovação: AUTOAPROVAÇÃO recusada pelo banco (gatilho da prova)', pg_get_functiondef('public.tmp10_cmd_aprovacao_valida()'::regprocedure) like '%autoaprovação proibida%'
union all select 'PIN: contagem e bloqueio atômicos no banco (3 funções; só o backend executa)',
  has_function_privilege('service_role', 'public.tmp10_cmd_pin_ler(uuid, uuid)', 'EXECUTE') and has_function_privilege('service_role', 'public.tmp10_cmd_pin_falha(uuid, uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.tmp10_cmd_pin_sucesso(uuid, uuid)', 'EXECUTE') and not has_function_privilege('authenticated', 'public.tmp10_cmd_pin_falha(uuid, uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.tmp10_cmd_pin_sucesso(uuid, uuid)', 'EXECUTE')
union all select 'funções SECURITY DEFINER da Etapa 1 com search_path = pg_catalog, public', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname like 'tmp10_cmd_%' and p.prosecdef and not coalesce('search_path=pg_catalog, public' = any(p.proconfig), false));
