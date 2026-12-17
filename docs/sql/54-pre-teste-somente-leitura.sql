/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 54 - PRE-TESTE (SOMENTE LEITURA). UM unico SELECT: nao grava nada.
   Rodar no SQL Editor do Supabase ANTES do 54 e mandar o resultado. As linhas P precisam sair ok = true.
   ============================================================================================================ */
with r as (select
  to_regclass('public.promocoes_anuncios') is not null as tem_sql50,
  to_regprocedure('public.promocoes_conta_da_empresa()') is not null as tem_gatilho_conta,
  (to_regclass('public.promocoes_relampago_config') is null and to_regclass('public.promocoes_relampago_adesoes') is null) as relampago_livre,
  exists (select 1 from pg_roles where rolname = 'service_role') as tem_service_role,
  exists (select 1 from pg_proc where proname = 'gen_random_uuid') as tem_uuid,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'ml_orders' and column_name = 'shipping_cost_ml') as tipo_custo_envio,
  (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'ml_orders' and column_name = 'items') as tipo_items,
  (select count(*) from public.ml_accounts where coalesce(platform, 'mercadolivre') <> 'shopee') as contas_ml,
  (select count(*) from public.ml_orders where platform = 'mercadolivre' and created_at_ml >= now() - interval '60 days' and shipping_cost_ml > 0) as pedidos_com_custo_envio,
  (select count(*) from public.config_financeiro where imposto_global is not null) as empresas_com_imposto
)
select 'P1 SQL 50 aplicado (Central de Promocoes)' as item, (tem_sql50 and tem_gatilho_conta) as ok, 'promocoes_anuncios e promocoes_conta_da_empresa()' as detalhe from r
union all select 'P2 tabelas da Oferta Relampago ainda nao existem', relampago_livre, '' from r
union all select 'P3 papel service_role', tem_service_role, '' from r
union all select 'P4 gen_random_uuid disponivel', tem_uuid, '' from r
union all select 'P5 ml_orders tem shipping_cost_ml e items', (tipo_custo_envio is not null and tipo_items is not null), 'shipping_cost_ml ' || coalesce(tipo_custo_envio, 'FALTA') || ', items ' || coalesce(tipo_items, 'FALTA') from r
union all select 'I1 (informativo) contas Mercado Livre', true, contas_ml::text from r
union all select 'I2 (informativo) pedidos ML dos ultimos 60 dias com custo de envio', true, pedidos_com_custo_envio::text || ' (base do custo de envio real por anuncio)' from r
union all select 'I3 (informativo) empresas com imposto configurado', true, empresas_com_imposto::text || ' (sem imposto o anuncio fica bloqueado)' from r;
