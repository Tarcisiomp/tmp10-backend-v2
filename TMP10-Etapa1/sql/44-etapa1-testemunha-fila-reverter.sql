-- TMP10 — REVERTE o 44 (fila da testemunha). Apaga o histórico de ENVIOS e CONFIRMAÇÕES (os recibos continuam no 41).
-- Antes: TESTEMUNHA_HABILITADA=0 no backend. Devolve ao backend o acesso à emissão do 41 (como estava antes do 44).
begin;
drop function if exists public.tmp10_cmd_testemunha_emitir(uuid, text[]), public.tmp10_cmd_testemunha_pegar(text, integer, integer),
  public.tmp10_cmd_testemunha_resultado(bigint, text, text, boolean, text, text), public.tmp10_cmd_testemunha_confirmar(uuid, integer, text, uuid),
  public.tmp10_cmd_testemunha_situacao(uuid), public.tmp10_cmd_limpar_erro(text);
drop table if exists public.comandos_recibos_envios, public.comandos_recibos_confirmacoes;
drop function if exists public.tmp10_cmd_envio_regras();
do $$ begin
  if to_regprocedure('public.tmp10_cmd_emitir_recibo(uuid)') is not null then
    grant execute on function public.tmp10_cmd_emitir_recibo(uuid) to service_role;
  end if;
end $$;
commit;
