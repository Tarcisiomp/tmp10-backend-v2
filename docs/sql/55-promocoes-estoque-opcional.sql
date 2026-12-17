/* SQL 55 — PROMOÇÕES AUTOMÁTICAS: estoque reservado opcional nas adesões (17/12/2026)
   Motivo: as campanhas do ML (DEAL, SMART, campanha da loja…) não reservam estoque; só a Oferta Relâmpago reserva.
   O banco recusava a adesão dessas campanhas (estoque_reservado NOT NULL). A regra 1..10.000 continua quando há estoque.
   Não apaga nada. Reverter: docs/sql/55-promocoes-estoque-opcional-reverter.sql */
begin;
set local lock_timeout = '10s';
do $$ begin
  if to_regclass('public.promocoes_relampago_adesoes') is null then raise exception 'ABORTADO (nada mudou): SQL 54 não aplicado.'; end if;
end $$;
alter table public.promocoes_relampago_adesoes alter column estoque_reservado drop not null;
commit;
select 'SQL 55 aplicado: estoque_reservado agora é opcional (campanhas sem estoque reservado)' as resultado;
