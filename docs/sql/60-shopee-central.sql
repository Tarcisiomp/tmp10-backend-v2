/* ============================================================================================================
   TMP10 - CENTRAL SHOPEE - SQL 60. UMA transacao: tudo ou nada.
   SO CRIA 1 tabela nova, shopee_alteracoes: o historico do que foi enviado a Shopee pela Central Shopee.
   NAO altera nem apaga nenhuma tabela, linha, politica ou permissao que ja existe.
   SEGURANCA: RLS ligado e nenhum acesso do navegador (so o backend le e grava).
   Para desfazer: drop table public.shopee_alteracoes;
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';
do $$
begin
  if to_regclass('public.shopee_alteracoes') is not null then raise exception 'ABORTADO (nada mudou): a tabela ja existe (este SQL ja foi executado).'; end if;
end $$;
create table public.shopee_alteracoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  tipo text not null check (tipo in ('promocao','tirar_da_promocao','encerrar_promocao','preco','editar','criar','vincular')),
  item_id text,
  resumo text,
  antes jsonb not null default '{}'::jsonb,
  depois jsonb not null default '{}'::jsonb,
  estado text not null check (estado in ('enviando','aplicado','parcial','recusado')),
  resultado jsonb,
  usuario_id uuid,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
create index shopee_alteracoes_conta on public.shopee_alteracoes (empresa_id, conta_id, criado_em desc);
alter table public.shopee_alteracoes enable row level security;
revoke all on public.shopee_alteracoes from public, anon, authenticated;
grant select, insert, update on public.shopee_alteracoes to service_role;
commit;
notify pgrst, 'reload schema';
select 'SQL 60 aplicado: historico da Central Shopee criado, navegador sem acesso' as resultado;
