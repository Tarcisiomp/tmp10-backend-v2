/* ============================================================================================================
   TMP10 - CENTRAL SHOPEE - SQL 61. UMA transacao: tudo ou nada.
   SO CRIA 1 tabela nova, shopee_promo_auto: liga/desliga e regra da promocao automatica de cada loja da Shopee.
   NAO altera nem apaga nenhuma tabela, linha, politica ou permissao que ja existe. Nasce tudo DESLIGADO.
   SEGURANCA: RLS ligado e nenhum acesso do navegador (so o backend le e grava).
   Para desfazer: drop table public.shopee_promo_auto;
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';
do $$
begin
  if to_regclass('public.shopee_promo_auto') is not null then raise exception 'ABORTADO (nada mudou): a tabela ja existe (este SQL ja foi executado).'; end if;
end $$;
create table public.shopee_promo_auto (
  conta_id uuid primary key references public.ml_accounts(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  ligado boolean not null default false,
  margem numeric not null default 30 check (margem between 5 and 60),
  margem_minima numeric not null default 20 check (margem_minima >= 5 and margem_minima <= margem),
  maximo integer not null default 20 check (maximo between 5 and 50),
  dias integer not null default 30 check (dias between 2 and 179),
  ultima_rodada timestamptz,
  resumo jsonb,
  usuario_id uuid,
  atualizado_em timestamptz not null default now()
);
alter table public.shopee_promo_auto enable row level security;
revoke all on public.shopee_promo_auto from public, anon, authenticated;
grant select, insert, update on public.shopee_promo_auto to service_role;
commit;
notify pgrst, 'reload schema';
select 'SQL 61 aplicado: promocao automatica da Shopee criada (desligada), navegador sem acesso' as resultado;
