/* Reverter o SQL 55: só funciona se nenhuma adesão estiver sem estoque. */
begin;
alter table public.promocoes_relampago_adesoes alter column estoque_reservado set not null;
commit;
