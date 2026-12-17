/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 54 REVERTER. UMA transacao: tudo ou nada.
   Apaga SO o que o SQL 54 criou (2 tabelas da Oferta Relampago). Nao toca em nenhuma outra tabela.
   ATENCAO: apaga junto a configuracao e o historico das adesoes. As ofertas ja ativadas no Mercado Livre NAO sao
   desfeitas (o ML nao permite apagar uma Oferta Relampago ativada).
   Recusa se houver adesao em 'enviando' (envio em andamento): desligue o automatico e espere a rodada terminar.
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';
do $$
begin
  if to_regclass('public.promocoes_relampago_adesoes') is not null and exists (select 1 from public.promocoes_relampago_adesoes where estado = 'enviando') then
    raise exception 'ABORTADO (nada mudou): ha adesao em envio. Desligue o automatico e espere a rodada terminar.';
  end if;
end $$;
drop table if exists public.promocoes_relampago_adesoes;
drop table if exists public.promocoes_relampago_config;
commit;
select 'SQL 54 revertido: tabelas da Oferta Relampago removidas' as resultado;
