/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 54 - OFERTA RELAMPAGO AUTOMATICA. UMA transacao: tudo ou nada.
   NAO EXECUTAR sem autorizacao do Tarcisio. Antes: rodar 54-pre-teste-somente-leitura.sql e mostrar o resultado.
   Para desfazer: 54-oferta-relampago-reverter.sql

   O QUE FAZ (so CRIA 2 tabelas novas; NAO altera nem apaga nenhuma tabela, linha, politica ou permissao existente):
     promocoes_relampago_config   por conta: chave ligado/pausado, margem minima, estoque maximo, limites, ultima avaliacao
     promocoes_relampago_adesoes  cada tentativa de entrar numa Oferta Relampago (calculo, estado, resposta do ML)

   SEGURANCA (2a camada; o backend ja confere tudo):
     - RLS ligado e NENHUMA permissao para anon/authenticated: so o backend (service_role) le e grava;
     - a conta precisa ser da MESMA empresa da linha (mesmo gatilho do SQL 50);
     - NENHUMA adesao com lucro previsto negativo (o banco recusa: prejuizo nunca entra);
     - no maximo UMA adesao 'enviando'/'ativado' por anuncio e oferta (indice unico parcial) -> nunca envia duas vezes;
     - margem minima entre 0% e 90%; estoque reservado entre 1 e 10.000; tudo comeca DESLIGADO.
   PRE-CONDICOES: SQL 50 aplicado (tabelas promocoes_* e a funcao promocoes_conta_da_empresa); tabelas do 54 nao existem.
   Formato: so comentarios de bloco (funciona colado sem quebras de linha).
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';

do $$
begin
  if to_regclass('public.promocoes_anuncios') is null or to_regprocedure('public.promocoes_conta_da_empresa()') is null then
    raise exception 'ABORTADO (nada mudou): o SQL 50 (Central de Promocoes) precisa ter sido executado antes.';
  end if;
  if to_regclass('public.promocoes_relampago_config') is not null or to_regclass('public.promocoes_relampago_adesoes') is not null then
    raise exception 'ABORTADO (nada mudou): as tabelas da Oferta Relampago ja existem (o SQL 54 ja foi executado?).';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then raise exception 'ABORTADO (nada mudou): papel service_role nao existe.'; end if;
end $$;

create table public.promocoes_relampago_config (
  conta_id uuid primary key references public.ml_accounts(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  ligado boolean not null default false,
  pausado boolean not null default false,
  margem_minima numeric(5,2) not null default 10 check (margem_minima >= 0 and margem_minima <= 90),
  margem_alvo numeric(5,2) not null default 15 check (margem_alvo >= 0 and margem_alvo <= 90),
  estoque_max integer not null default 100 check (estoque_max between 1 and 10000),
  limite_rodada integer not null default 20 check (limite_rodada between 1 and 200),
  limite_dia integer not null default 100 check (limite_dia between 1 and 5000),
  ultima_rodada jsonb, ultima_avaliacao jsonb,
  atualizado_por uuid, atualizado_em timestamptz not null default now()
);
create index promocoes_relampago_config_ligadas on public.promocoes_relampago_config (ligado, pausado);

create table public.promocoes_relampago_adesoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  item_id text not null check (item_id ~ '^MLB[0-9]{5,15}$'),
  oferta_id text, inicio text, fim text,
  preco_original numeric(14,2), preco_oferta numeric(14,2) not null check (preco_oferta > 0),
  estoque_reservado integer not null check (estoque_reservado between 1 and 10000),
  lucro_previsto numeric(14,2) not null check (lucro_previsto >= 0),
  margem_prevista numeric(9,2) not null check (margem_prevista >= 0),
  calculo jsonb,
  origem text not null check (origem in ('automatico','manual')),
  usuario_id uuid,
  estado text not null check (estado in ('simulado','enviando','ativado','recusado','erro')),
  erro text, resposta jsonb,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
create unique index promocoes_relampago_uma_por_oferta on public.promocoes_relampago_adesoes (conta_id, item_id, coalesce(oferta_id, ''))
  where estado in ('enviando','ativado');
create index promocoes_relampago_adesoes_conta on public.promocoes_relampago_adesoes (empresa_id, conta_id, criado_em desc);

create trigger promocoes_relampago_config_conta before insert or update on public.promocoes_relampago_config for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_relampago_adesoes_conta before insert or update on public.promocoes_relampago_adesoes for each row execute function public.promocoes_conta_da_empresa();

alter table public.promocoes_relampago_config enable row level security;
alter table public.promocoes_relampago_adesoes enable row level security;
revoke all on public.promocoes_relampago_config, public.promocoes_relampago_adesoes from public, anon, authenticated;
grant select, insert, update on public.promocoes_relampago_config, public.promocoes_relampago_adesoes to service_role;

/* CONFERENCIA final */
do $$
declare t text;
begin
  foreach t in array array['promocoes_relampago_config','promocoes_relampago_adesoes'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception 'ABORTADO: RLS desligado em %', t; end if;
    if has_table_privilege('anon', 'public.' || t, 'SELECT') or has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       or has_table_privilege('anon', 'public.' || t, 'INSERT') or has_table_privilege('authenticated', 'public.' || t, 'INSERT') then
      raise exception 'ABORTADO: navegador com acesso a %', t; end if;
  end loop;
end $$;

commit;
select 'SQL 54 aplicado: Oferta Relampago (2 tabelas), RLS ligado, navegador sem acesso, prejuizo recusado pelo banco, tudo comeca desligado' as resultado;
