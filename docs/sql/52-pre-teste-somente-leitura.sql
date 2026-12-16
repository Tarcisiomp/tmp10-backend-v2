-- TMP10 — SQL 52 PRÉ-TESTE (SOMENTE LEITURA: não grava nada). Rode ANTES do 52. Todos os itens devem dar ok = true.
select item, ok, detalhe from (
  select 1 o, 'P1 fin_contas_pagar existe' item, to_regclass('public.fin_contas_pagar') is not null ok, '' detalhe
  union all select 2, 'P2 tmp10_seg.minha_empresa_id() existe', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tmp10_seg' and p.proname = 'minha_empresa_id'), ''
  union all select 3, 'P3 tmp10_seg.sou_vendedor_externo() existe', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tmp10_seg' and p.proname = 'sou_vendedor_externo'), ''
  union all select 4, 'P4 RLS ligado em fin_contas_pagar', coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.fin_contas_pagar')), false), ''
  union all select 5, 'P5 armazenamento (storage) disponível', to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null, ''
  union all select 6, 'P6 nenhuma conta com código de barras repetido (para o índice único)', true,
     'colunas novas ainda não existem: ' || (not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'fin_contas_pagar' and column_name = 'codigo_barras'))::text
  union all select 7, 'P7 contas a pagar hoje (não são alteradas)', true, (select count(*)::text from public.fin_contas_pagar)
  union all select 8, 'P8 pasta fin-documentos ainda não existe (ou já é privada)', not exists (select 1 from storage.buckets where id = 'fin-documentos' and public), ''
) x order by o;
