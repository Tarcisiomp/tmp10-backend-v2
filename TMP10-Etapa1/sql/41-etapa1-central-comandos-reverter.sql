-- TMP10 — REVERTE o 41 (Central de Comandos). ATENÇÃO: apaga o HISTÓRICO e a AUDITORIA de comandos.
-- Antes: pare o backend da Central (COMANDOS_HABILITADO=0) e, se houver histórico, exporte comandos e comandos_eventos.
begin;
do $$ begin
  if to_regclass('public.comandos_recibos_envios') is not null then
    raise exception 'rode antes o 44-etapa1-testemunha-fila-reverter.sql (a fila da testemunha depende destas tabelas)';
  end if;
end $$;
drop function if exists public.tmp10_cmd_emitir_recibo(uuid);   -- antes das tabelas (depende de comandos_recibos)
drop table if exists public.comandos_eventos, public.comandos_itens, public.comandos_aprovacoes, public.comandos_recibos, public.comandos,
  public.comandos_config, public.comandos_empresa, public.permissoes_usuario, public.aprovacao_pins;
drop function if exists public.tmp10_cmd_mesma_empresa(), public.tmp10_cmd_imutaveis(), public.tmp10_cmd_eventos_imutaveis(),
  public.tmp10_cmd_aprovacao_valida(), public.tmp10_cmd_item_imutavel(), public.tmp10_cmd_eventos_encadear(), public.tmp10_cmd_ts(timestamptz),
  public.tmp10_cmd_novo(), public.tmp10_cmd_fluxo(), public.tmp10_cmd_item_novo(), public.tmp10_cmd_hash_json(jsonb),
  public.tmp10_cmd_pausada(uuid), public.tmp10_cmd_permitido(uuid, uuid, text),
  public.tmp10_cmd_pin_ler(uuid, uuid), public.tmp10_cmd_pin_falha(uuid, uuid), public.tmp10_cmd_pin_sucesso(uuid, uuid);
commit;
