-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- TMP10 — SQL 53: SEGUNDO APLICATIVO SHOPEE (loja nova com autorização, tokens e credenciais independentes)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- O que faz:
--   1. Acrescenta 2 colunas OPCIONAIS em ml_accounts:
--        shopee_app        → qual aplicativo atende a loja: vazio = app PRINCIPAL (como hoje) | 'app2' = app novo
--        shopee_partner_id → o App ID (Partner ID) que autorizou a loja (registro/auditoria)
--   2. Trava: o navegador (ERP) NÃO consegue mudar essas colunas — só o servidor e o SQL Editor.
--   3. Marca como 'app2' SOMENTE a conta 59f823b3-6de8-4873-ac53-864f64454d3a (tarcisiompereira@hotmail.com),
--      e só se ela for Shopee e NÃO tiver token (ainda não conectada).
-- NÃO altera nenhuma outra linha: a loja Adao Materiais Shopee (351876554) e todas as contas do Mercado Livre
-- continuam com shopee_app vazio = exatamente o funcionamento de hoje. Não mexe em token, pedido, estoque ou financeiro.
-- Pode ser rodado mais de uma vez. Para desfazer: 53-shopee-segundo-app-reverter.sql
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
begin;

alter table public.ml_accounts add column if not exists shopee_app text;
alter table public.ml_accounts add column if not exists shopee_partner_id text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ml_accounts_shopee_app_valores') then
    alter table public.ml_accounts add constraint ml_accounts_shopee_app_valores
      check (shopee_app is null or (shopee_app = 'app2' and platform = 'shopee'));
  end if;
end $$;

-- trava: papéis do navegador (anon / authenticated) não criam nem mudam o app de uma loja
create or replace function public.tmp10_shopee_app_protegido() returns trigger language plpgsql as $f$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' and (new.shopee_app is not null or new.shopee_partner_id is not null) then
      raise exception 'SHOPEE_APP: o aplicativo da loja só pode ser definido pelo servidor' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.shopee_app is distinct from old.shopee_app or new.shopee_partner_id is distinct from old.shopee_partner_id) then
      raise exception 'SHOPEE_APP: o aplicativo da loja só pode ser alterado pelo servidor' using errcode = '42501';
    end if;
  end if;
  return new;
end $f$;
drop trigger if exists tmp10_shopee_app_protegido on public.ml_accounts;
create trigger tmp10_shopee_app_protegido before insert or update on public.ml_accounts
  for each row execute function public.tmp10_shopee_app_protegido();

-- marca a conta escolhida para o app2 (somente se ainda NÃO estiver conectada)
update public.ml_accounts
   set shopee_app = 'app2'
 where id = '59f823b3-6de8-4873-ac53-864f64454d3a'
   and platform = 'shopee'
   and coalesce(access_token, '') = ''
   and coalesce(refresh_token, '') = ''
   and shopee_app is null;

-- conferência (deve mostrar: a conta nova com app2 e TODAS as outras Shopee com app vazio)
select id, nickname, ml_user_id, coalesce(shopee_app, '(principal)') as app,
       (coalesce(access_token, '') <> '') as tem_token
  from public.ml_accounts where platform = 'shopee' order by nickname;
commit;
