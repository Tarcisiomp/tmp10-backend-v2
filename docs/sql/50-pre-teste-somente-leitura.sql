/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 50 - PRE-TESTE (SOMENTE LEITURA). UM unico SELECT: nao grava nada.
   Rodar no SQL Editor do Supabase ANTES do 50 e mandar o resultado. Todas as linhas precisam sair ok = true.
   ============================================================================================================ */
with r as (select
  to_regclass('public.empresas') is not null as tem_empresas,
  to_regclass('public.ml_accounts') is not null as tem_contas,
  to_regclass('public.comandos') is not null as tem_comandos,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname like 'promocoes\_%') as promocoes_existentes,
  exists (select 1 from pg_roles where rolname = 'service_role') as tem_service_role,
  exists (select 1 from pg_proc where proname = 'gen_random_uuid') as tem_uuid,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'ml_accounts' and column_name = 'id') as tipo_id_conta,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'ml_accounts' and column_name = 'empresa_id') as tipo_empresa_conta,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'empresas' and column_name = 'id') as tipo_id_empresa,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'comandos' and column_name = 'id') as tipo_id_comando,
  (select count(*) from public.ml_accounts where coalesce(platform, 'mercadolivre') <> 'shopee') as contas_ml,
  (select count(*) from public.ml_accounts where platform = 'shopee') as contas_shopee,
  (select count(*) from public.config_financeiro where imposto_global is not null) as empresas_com_imposto
)
select 'P1 tabelas de base existem' as item, (tem_empresas and tem_contas) as ok, 'empresas e ml_accounts' as detalhe from r
union all select 'P2 Central de Comandos (SQL 41) aplicada', tem_comandos, case when tem_comandos then 'public.comandos existe' else 'FALTA o SQL 41' end from r
union all select 'P3 nenhuma tabela promocoes_* ainda', promocoes_existentes = 0, promocoes_existentes::text || ' encontrada(s)' from r
union all select 'P4 papel service_role', tem_service_role, '' from r
union all select 'P5 gen_random_uuid disponivel', tem_uuid, '' from r
union all select 'P6 tipos das chaves sao uuid', (tipo_id_conta = 'uuid' and tipo_empresa_conta = 'uuid' and tipo_id_empresa = 'uuid' and coalesce(tipo_id_comando, 'uuid') = 'uuid'),
  'conta ' || coalesce(tipo_id_conta, '?') || ', conta.empresa ' || coalesce(tipo_empresa_conta, '?') || ', empresa ' || coalesce(tipo_id_empresa, '?') || ', comando ' || coalesce(tipo_id_comando, '?') from r
union all select 'I1 (informativo) contas Mercado Livre / Shopee', true, contas_ml::text || ' / ' || contas_shopee::text from r
union all select 'I2 (informativo) empresas com imposto configurado', true, empresas_com_imposto::text || ' (sem imposto, o lucro aparece como indisponivel)' from r;
