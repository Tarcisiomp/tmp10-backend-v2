-- TMP10 — SQL 58 REVERTER: remove as 6 colunas do frete de devolução (os demais dados de ml_devolucoes ficam).
-- Atenção: os valores de frete lidos do ML se perdem, mas o backend lê de novo na próxima atualização se o 58 for refeito.
begin;
alter table public.ml_devolucoes
  drop column if exists frete_devolucao,
  drop column if exists frete_devolucao_cobrado,
  drop column if exists frete_devolucao_estornado,
  drop column if exists frete_devolucao_data,
  drop column if exists cobrancas_ml,
  drop column if exists cobrancas_lidas_em;
drop index if exists public.ml_devolucoes_empresa_frete;
select 'SQL 58 revertido: colunas do frete de devolução removidas; o resto de ml_devolucoes ficou igual' as resultado;
commit;
