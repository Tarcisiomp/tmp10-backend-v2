-- TMP10 — SQL 57 REVERTER: desliga as devoluções do ML SEM APAGAR NADA.
-- A tabela é renomeada para ml_devolucoes_desligada: o backend passa a tratá-la como "não instalada" e para de gravar.
-- Para religar: renomeie de volta (alter table public.ml_devolucoes_desligada rename to ml_devolucoes) e rode o 57.
begin;
do $$ begin
  if to_regclass('public.ml_devolucoes') is not null and to_regclass('public.ml_devolucoes_desligada') is null then
    alter table public.ml_devolucoes rename to ml_devolucoes_desligada;
    revoke all on table public.ml_devolucoes_desligada from anon, authenticated;
  end if;
end $$;
select 'SQL 57 revertido: devoluções desligadas; dados preservados em ml_devolucoes_desligada' as resultado;
commit;
