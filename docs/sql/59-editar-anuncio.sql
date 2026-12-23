/* ============================================================================================================
   TMP10 - EDITAR ANUNCIO - SQL 59. UMA transacao: tudo ou nada.
   Antes: rodar 59-pre-teste-somente-leitura.sql e conferir. Para desfazer: 59-editar-anuncio-reverter.sql

   O QUE FAZ: so CRIA 1 tabela nova, anuncios_alteracoes: o ANTES e o DEPOIS de cada alteracao feita num anuncio.
   NAO altera nem apaga nenhuma tabela, linha, politica ou permissao que ja existe.
   SEGURANCA: RLS ligado e nenhum acesso do navegador (so o backend le e grava); a conta precisa ser da mesma empresa;
   no maximo UMA alteracao em andamento por anuncio.
   Formato: so comentarios de bloco (funciona colado sem quebras de linha).
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';

do $$
begin
  if to_regprocedure('public.promocoes_conta_da_empresa()') is null then raise exception 'ABORTADO (nada mudou): o SQL 50 precisa ter sido executado antes.'; end if;
  if to_regclass('public.anuncios_alteracoes') is not null then raise exception 'ABORTADO (nada mudou): a tabela ja existe (o SQL 59 ja foi executado?).'; end if;
end $$;

create table public.anuncios_alteracoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  item_id text not null check (item_id ~ '^MLB[0-9]{5,15}$'),
  titulo text,
  campos text[] not null check (array_length(campos, 1) >= 1),
  antes jsonb not null,
  depois jsonb not null,
  estado text not null check (estado in ('enviando','aplicado','parcial','recusado','erro')),
  resultado jsonb,
  usuario_id uuid,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
create unique index anuncios_alteracoes_uma_por_vez on public.anuncios_alteracoes (item_id) where estado = 'enviando';
create index anuncios_alteracoes_item on public.anuncios_alteracoes (empresa_id, conta_id, item_id, criado_em desc);
create trigger anuncios_alteracoes_conta before insert or update on public.anuncios_alteracoes for each row execute function public.promocoes_conta_da_empresa();

alter table public.anuncios_alteracoes enable row level security;
revoke all on public.anuncios_alteracoes from public, anon, authenticated;
grant select, insert, update on public.anuncios_alteracoes to service_role;

/* CONFERENCIA final */
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.anuncios_alteracoes'::regclass) then raise exception 'ABORTADO: RLS desligado'; end if;
  if has_table_privilege('anon', 'public.anuncios_alteracoes', 'SELECT') or has_table_privilege('authenticated', 'public.anuncios_alteracoes', 'SELECT') then raise exception 'ABORTADO: navegador com acesso a tabela'; end if;
end $$;

commit;
notify pgrst, 'reload schema';
select 'SQL 59 aplicado: historico de alteracoes de anuncios criado, RLS ligado, navegador sem acesso' as resultado;
