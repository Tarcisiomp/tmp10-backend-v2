-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- TMP10 — SQL 58: FRETE DE DEVOLUÇÃO COBRADO PELO MERCADO LIVRE
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- O que este SQL faz (e o que NÃO faz):
--   • ADICIONA 6 colunas na tabela ml_devolucoes (do SQL 57): o frete de devolução que o ML COBROU, o que ESTORNOU,
--     o valor final (cobrado − estornado), a data da cobrança e a lista das cobranças do pedido (para conferência).
--     Quem preenche é só o backend, lendo as cobranças oficiais de cada pedido no faturamento do ML.
--   • Não apaga nem altera nenhum dado que já existe (as colunas novas começam zeradas).
--   • A segurança da tabela continua a mesma do SQL 57 (cada empresa só lê o seu; a tela não grava).
-- Pode ser rodado mais de uma vez. Para desfazer: 58-frete-devolucao-reverter.sql.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.ml_devolucoes
  add column if not exists frete_devolucao numeric(14,2) not null default 0,
  add column if not exists frete_devolucao_cobrado numeric(14,2) not null default 0,
  add column if not exists frete_devolucao_estornado numeric(14,2) not null default 0,
  add column if not exists frete_devolucao_data date,
  add column if not exists cobrancas_ml jsonb not null default '[]'::jsonb,
  add column if not exists cobrancas_lidas_em timestamptz;

create index if not exists ml_devolucoes_empresa_frete on public.ml_devolucoes (empresa_id, frete_devolucao_data) where frete_devolucao <> 0;

select 'SQL 58 aplicado: colunas do frete de devolução prontas em ml_devolucoes' as resultado;
commit;
