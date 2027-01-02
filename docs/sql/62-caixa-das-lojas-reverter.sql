-- Desfaz o SQL 62. ATENÇÃO: apaga o histórico do caixa das lojas. As contas a pagar e os documentos ficam como estão.
begin;
drop function if exists public.caixa_lojas_resumo(uuid, timestamptz, timestamptz);
drop function if exists public.caixa_lojas_estornar(uuid, uuid, uuid, text);
drop function if exists public.caixa_lojas_saida(uuid, jsonb);
drop function if exists public.caixa_lojas_ligar(uuid, timestamptz, jsonb, uuid, text);
drop table if exists public.caixa_lojas_movimentos, public.caixa_lojas_contas, public.caixa_lojas;
commit;
