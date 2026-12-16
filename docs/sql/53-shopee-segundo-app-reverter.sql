-- TMP10 — SQL 53 REVERTER: tira o segundo aplicativo Shopee SEM tocar na loja do app principal.
-- 1) a(s) loja(s) do app2 ficam INATIVAS (sem isso, sem a coluna elas seriam tratadas como do app principal);
-- 2) remove a trava e as duas colunas. Tokens, pedidos e estoque não são apagados.
begin;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ml_accounts' and column_name = 'shopee_app') then
    update public.ml_accounts set active = false where shopee_app = 'app2';
  end if;
end $$;
drop trigger if exists tmp10_shopee_app_protegido on public.ml_accounts;
drop function if exists public.tmp10_shopee_app_protegido();
alter table public.ml_accounts drop constraint if exists ml_accounts_shopee_app_valores;
alter table public.ml_accounts drop column if exists shopee_partner_id;
alter table public.ml_accounts drop column if exists shopee_app;
select 'SQL 53 revertido: loja(s) do app2 desativadas, colunas removidas; app principal intocado' as resultado;
commit;
