/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 50 REVERTER. UMA transacao: tudo ou nada.
   Apaga SO o que o SQL 50 criou (6 tabelas promocoes_* e 2 funcoes). Nao toca em nenhuma outra tabela.
   ATENCAO: apaga junto o espelho dos anuncios, rascunhos, selecoes e o historico de lotes da Central de Promocoes.
   Os pedidos da Central de Comandos (public.comandos) e a auditoria deles NAO sao apagados.
   Recusa se houver lote em 'executando' (envio real em andamento).
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';
do $$
begin
  if to_regclass('public.promocoes_lotes') is not null and exists (select 1 from public.promocoes_lotes where estado = 'executando') then
    raise exception 'ABORTADO (nada mudou): ha lote em execucao. Espere terminar.';
  end if;
end $$;
drop table if exists public.promocoes_lote_itens;
drop table if exists public.promocoes_lotes;
drop table if exists public.promocoes_selecao;
drop table if exists public.promocoes_rascunhos;
drop table if exists public.promocoes_sincronizacoes;
drop table if exists public.promocoes_anuncios;
drop function if exists public.promocoes_item_do_lote();
drop function if exists public.promocoes_conta_da_empresa();
commit;
select 'SQL 50 revertido: tabelas e funcoes promocoes_* removidas' as resultado;
