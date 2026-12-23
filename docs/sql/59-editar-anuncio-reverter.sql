/* TMP10 - EDITAR ANUNCIO - SQL 59 REVERTER. Apaga SO a tabela anuncios_alteracoes (e o historico dela).
   As alteracoes ja feitas no Mercado Livre NAO sao desfeitas por este SQL. */
begin;
set local lock_timeout = '10s';
drop table if exists public.anuncios_alteracoes;
commit;
select 'SQL 59 revertido' as resultado;
