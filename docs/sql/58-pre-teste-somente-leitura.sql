-- TMP10 — SQL 58 PRÉ-TESTE (SOMENTE LEITURA: não grava nada). Rode ANTES do 58. Todos os itens devem dar ok = true.
select item, ok, detalhe from (
  select 1 o, 'P1 tabela ml_devolucoes existe (SQL 57)' item, to_regclass('public.ml_devolucoes') is not null ok, '' detalhe
  union all select 2, 'P2 colunas do frete de devolução ainda não existem (ou já são as do 58)',
    (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'ml_devolucoes'
       and column_name in ('frete_devolucao', 'frete_devolucao_cobrado', 'frete_devolucao_estornado', 'frete_devolucao_data', 'cobrancas_ml', 'cobrancas_lidas_em')) in (0, 6),
    (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'ml_devolucoes' and column_name like 'frete_devolucao%')
  union all select 3, 'P3 registros hoje em ml_devolucoes (não são alterados)', true, (select count(*)::text from public.ml_devolucoes)
) x order by o;
