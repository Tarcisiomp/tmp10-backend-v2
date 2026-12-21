-- TMP10 — SQL 56 REVERTER: desliga os Gastos do dia SEM APAGAR NADA.
-- A tabela é renomeada para despesas_avulsas_desligada: a tela para de mostrar e o backend para de somar
-- (ele trata a tabela como "não instalada" e segue só com as despesas fixas). Os gastos lançados ficam guardados.
-- Para religar: rode o 56 de novo DEPOIS de renomear de volta (alter table ... rename to despesas_avulsas).
begin;
do $$ begin
  if to_regclass('public.despesas_avulsas') is not null and to_regclass('public.despesas_avulsas_desligada') is null then
    alter table public.despesas_avulsas rename to despesas_avulsas_desligada;
    revoke all on table public.despesas_avulsas_desligada from anon, authenticated;
  end if;
end $$;
select 'SQL 56 revertido: Gastos do dia desligados; dados preservados em despesas_avulsas_desligada' as resultado;
commit;
