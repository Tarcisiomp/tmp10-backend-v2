-- TMP10 — SQL 56 PRÉ-TESTE (SOMENTE LEITURA: não grava nada). Rode ANTES do 56. Todos os itens devem dar ok = true.
select item, ok, detalhe from (
  select 1 o, 'P1 tabela empresas existe' item, to_regclass('public.empresas') is not null ok, '' detalhe
  union all select 2, 'P2 tmp10_seg.minha_empresa_id() existe', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tmp10_seg' and p.proname = 'minha_empresa_id'), ''
  union all select 3, 'P3 tmp10_seg.sou_vendedor_externo() existe', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tmp10_seg' and p.proname = 'sou_vendedor_externo'), ''
  union all select 4, 'P4 gen_random_uuid() disponível', exists (select 1 from pg_proc where proname = 'gen_random_uuid'), ''
  union all select 5, 'P5 despesas_avulsas ainda não existe (ou já é a do SQL 56)', to_regclass('public.despesas_avulsas') is null
     or exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'despesas_avulsas' and column_name = 'descricao'), coalesce(to_regclass('public.despesas_avulsas')::text, 'não existe')
  union all select 6, 'P6 despesas fixas hoje (não são alteradas)', true, (select count(*)::text from public.despesas_fixas)
) x order by o;
