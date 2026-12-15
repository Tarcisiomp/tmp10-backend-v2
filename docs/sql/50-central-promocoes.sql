/* ============================================================================================================
   TMP10 - CENTRAL DE PROMOCOES - SQL 50 - tabelas da Central de Promocoes (Mercado Livre). UMA transacao: tudo ou nada.
   NAO EXECUTAR sem autorizacao do Tarcisio. Antes: rodar 50-pre-teste-somente-leitura.sql e mostrar o resultado.
   Para desfazer: 50-central-promocoes-reverter.sql

   O QUE FAZ (so CRIA tabelas novas; NAO altera nem apaga nenhuma tabela, linha, politica ou permissao existente):
     promocoes_anuncios        espelho dos anuncios de cada conta (preco, status, promocoes atuais, convites, margem atual)
     promocoes_sincronizacoes  andamento das atualizacoes pelo Mercado Livre
     promocoes_rascunhos       desconto geral, periodo e margem minima (por conta e usuario)
     promocoes_selecao         anuncios selecionados (sem limite), desconto individual e autorizacao de prejuizo
     promocoes_lotes           cada "ATIVAR PROMOCOES" (vinculado ao pedido da Central de Comandos)
     promocoes_lote_itens      resultado anuncio a anuncio (calculo, estado, tentativas, resposta da API)

   SEGURANCA (2a camada; o backend ja confere tudo):
     - RLS ligado e NENHUMA permissao para anon/authenticated: o navegador nao le nem grava nada; so o backend (service_role).
     - a conta precisa ser da MESMA empresa da linha (gatilho) -> uma conta nunca opera dados de outra empresa;
     - no maximo UM lote ativo por conta (indice unico parcial) -> evita promocao duplicada;
     - lote congelado: depois de 'preparando', nenhum item entra e preco/desconto/anuncio nao mudam;
     - item 'incluido' com prejuizo so com autorizacao registrada (quem e quando).
   PRE-CONDICOES: existem public.empresas, public.ml_accounts e public.comandos (SQL 41); nenhuma tabela promocoes_* existe.
   Formato: so comentarios de bloco (funciona colado sem quebras de linha).
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';

do $$
begin
  if to_regclass('public.empresas') is null or to_regclass('public.ml_accounts') is null then raise exception 'ABORTADO (nada mudou): faltam public.empresas ou public.ml_accounts.'; end if;
  if to_regclass('public.comandos') is null then raise exception 'ABORTADO (nada mudou): public.comandos nao existe - o SQL 41 (Central de Comandos) precisa ter sido executado antes.'; end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname like 'promocoes\_%') then
    raise exception 'ABORTADO (nada mudou): ja existem tabelas promocoes_* (o SQL 50 ja foi executado?).';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then raise exception 'ABORTADO (nada mudou): papel service_role nao existe.'; end if;
end $$;

create table public.promocoes_anuncios (
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  item_id text not null check (item_id ~ '^MLB[0-9]{5,15}$'),
  titulo text, sku text, categoria_id text, marca text,
  preco numeric(14,2), status_ml text, tipo_anuncio text, estoque integer, frete_gratis boolean not null default false,
  situacao_promo text check (situacao_promo in ('sem_promocao','desconto_proprio','campanha_marketplace','campanha_vendedor','financiada_marketplace','compartilhado','outra')),
  rotulo_promo text, ativas jsonb not null default '[]', candidatas jsonb not null default '[]', qtd_candidatas integer not null default 0,
  teve_encerrada boolean not null default false, elegivel boolean, motivo_inelegivel text, produto_sku text,
  comissao_pct numeric(7,3), taxa_fixa numeric(14,2), frete_loja numeric(14,2), margem_atual numeric(9,2), lucro_atual numeric(14,2),
  atualizado_em timestamptz not null default now(),
  primary key (conta_id, item_id)
);
create index promocoes_anuncios_busca on public.promocoes_anuncios (empresa_id, conta_id, titulo);
create index promocoes_anuncios_situacao on public.promocoes_anuncios (empresa_id, conta_id, situacao_promo, elegivel);

create table public.promocoes_sincronizacoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  estado text not null check (estado in ('em_andamento','concluida','falhou')),
  total integer not null default 0, processados integer not null default 0, erros integer not null default 0, mensagem text,
  iniciado_em timestamptz not null default now(), concluido_em timestamptz
);
create index promocoes_sinc_conta on public.promocoes_sincronizacoes (empresa_id, conta_id, iniciado_em desc);

create table public.promocoes_rascunhos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  usuario_id uuid not null,
  desconto_geral numeric(5,2) check (desconto_geral is null or (desconto_geral > 0 and desconto_geral < 100)),
  inicio date not null, fim date not null check (fim >= inicio and fim - inicio <= 14),
  margem_minima numeric(6,2) check (margem_minima is null or margem_minima between -100 and 100),
  atualizado_em timestamptz not null default now(),
  unique (empresa_id, conta_id, usuario_id)
);

create table public.promocoes_selecao (
  rascunho_id uuid not null references public.promocoes_rascunhos(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  item_id text not null check (item_id ~ '^MLB[0-9]{5,15}$'),
  desconto_individual numeric(5,2) check (desconto_individual is null or (desconto_individual > 0 and desconto_individual < 100)),
  prejuizo_autorizado boolean not null default false, autorizado_por uuid, autorizado_em timestamptz,
  primary key (rascunho_id, item_id),
  constraint promocoes_selecao_autorizacao check (not prejuizo_autorizado or (autorizado_por is not null and autorizado_em is not null))
);

create table public.promocoes_lotes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  usuario_id uuid not null, rascunho_id uuid references public.promocoes_rascunhos(id) on delete set null,
  estado text not null check (estado in ('preparando','pronto','sem_itens','aguardando_aprovacao','simulado','executando','concluido','parcial','recusado','cancelado','falhou')),
  modalidade text not null default 'PRICE_DISCOUNT' check (modalidade in ('PRICE_DISCOUNT')),
  desconto_geral numeric(5,2), inicio date not null, fim date not null check (fim >= inicio and fim - inicio <= 14), margem_minima numeric(6,2),
  totais jsonb not null default '{}', itens_hash text, comando_id uuid references public.comandos(id), erro text,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
create unique index promocoes_um_lote_ativo_por_conta on public.promocoes_lotes (conta_id) where estado in ('preparando','pronto','aguardando_aprovacao','executando');
create index promocoes_lotes_conta on public.promocoes_lotes (empresa_id, conta_id, criado_em desc);

create table public.promocoes_lote_itens (
  lote_id uuid not null references public.promocoes_lotes(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  conta_id uuid not null references public.ml_accounts(id) on delete cascade,
  item_id text not null check (item_id ~ '^MLB[0-9]{5,15}$'),
  sku text, titulo text, preco_original numeric(14,2), desconto_pct numeric(5,2), preco_promocional numeric(14,2), calculo jsonb,
  origem_desconto text check (origem_desconto in ('geral','individual')), prejuizo_autorizado boolean not null default false,
  estado text not null check (estado in ('incluido','fora_prejuizo','fora_dados','inelegivel','pendente','enviando','ativado','rejeitado','erro','simulado')),
  motivo text, tentativas integer not null default 0 check (tentativas between 0 and 10), resposta jsonb, erro text,
  atualizado_em timestamptz not null default now(),
  primary key (lote_id, item_id),
  constraint promocoes_item_prejuizo_autorizado check (estado <> 'incluido' or prejuizo_autorizado or coalesce((calculo->>'lucro')::numeric, 0) >= 0),
  constraint promocoes_item_incluido_completo check (estado <> 'incluido' or (preco_promocional > 0 and desconto_pct > 0 and preco_promocional < preco_original))
);
create index promocoes_lote_itens_estado on public.promocoes_lote_itens (lote_id, estado);

/* conta da MESMA empresa da linha (todas as tabelas com conta_id) */
create or replace function public.promocoes_conta_da_empresa() returns trigger language plpgsql
  set search_path = pg_catalog, public as $f$
begin
  if not exists (select 1 from public.ml_accounts a where a.id = new.conta_id and a.empresa_id = new.empresa_id) then
    raise exception 'promocoes: a conta % nao pertence a empresa %', new.conta_id, new.empresa_id;
  end if;
  return new;
end $f$;
create trigger promocoes_anuncios_conta before insert or update on public.promocoes_anuncios for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_sinc_conta before insert or update on public.promocoes_sincronizacoes for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_rascunhos_conta before insert or update on public.promocoes_rascunhos for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_selecao_conta before insert or update on public.promocoes_selecao for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_lotes_conta before insert or update on public.promocoes_lotes for each row execute function public.promocoes_conta_da_empresa();
create trigger promocoes_lote_itens_conta before insert or update on public.promocoes_lote_itens for each row execute function public.promocoes_conta_da_empresa();

/* item do lote: mesma empresa e conta do lote; lote congelado depois de 'preparando' */
create or replace function public.promocoes_item_do_lote() returns trigger language plpgsql
  set search_path = pg_catalog, public as $f$
declare l record;
begin
  select empresa_id, conta_id, estado into l from public.promocoes_lotes where id = new.lote_id;
  if l is null or l.empresa_id <> new.empresa_id or l.conta_id <> new.conta_id then raise exception 'promocoes: item nao confere com o lote (empresa/conta)'; end if;
  if tg_op = 'INSERT' and l.estado <> 'preparando' then raise exception 'promocoes: lote congelado (situacao %): nenhum item pode entrar', l.estado; end if;
  if tg_op = 'UPDATE' and l.estado <> 'preparando' and (new.item_id <> old.item_id or new.preco_promocional is distinct from old.preco_promocional
     or new.desconto_pct is distinct from old.desconto_pct or new.prejuizo_autorizado <> old.prejuizo_autorizado or new.lote_id <> old.lote_id) then
    raise exception 'promocoes: lote congelado: anuncio, preco, desconto e autorizacao nao mudam depois da preparacao';
  end if;
  return new;
end $f$;
create trigger promocoes_lote_itens_lote before insert or update on public.promocoes_lote_itens for each row execute function public.promocoes_item_do_lote();

/* permissoes: navegador sem nada; backend (service_role) com o necessario */
alter table public.promocoes_anuncios enable row level security;
alter table public.promocoes_sincronizacoes enable row level security;
alter table public.promocoes_rascunhos enable row level security;
alter table public.promocoes_selecao enable row level security;
alter table public.promocoes_lotes enable row level security;
alter table public.promocoes_lote_itens enable row level security;
revoke all on public.promocoes_anuncios, public.promocoes_sincronizacoes, public.promocoes_rascunhos, public.promocoes_selecao,
  public.promocoes_lotes, public.promocoes_lote_itens from public, anon, authenticated;
grant select, insert, update, delete on public.promocoes_anuncios, public.promocoes_sincronizacoes, public.promocoes_rascunhos, public.promocoes_selecao,
  public.promocoes_lotes, public.promocoes_lote_itens to service_role;
revoke all on function public.promocoes_conta_da_empresa(), public.promocoes_item_do_lote() from public, anon, authenticated;

/* CONFERENCIA final: 6 tabelas, RLS ligado, navegador sem acesso */
do $$
declare t text;
begin
  foreach t in array array['promocoes_anuncios','promocoes_sincronizacoes','promocoes_rascunhos','promocoes_selecao','promocoes_lotes','promocoes_lote_itens'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception 'ABORTADO: RLS desligado em %', t; end if;
    if has_table_privilege('anon', 'public.' || t, 'SELECT') or has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       or has_table_privilege('anon', 'public.' || t, 'INSERT') or has_table_privilege('authenticated', 'public.' || t, 'INSERT') then
      raise exception 'ABORTADO: navegador com acesso a %', t; end if;
  end loop;
end $$;

commit;
select 'SQL 50 aplicado: 6 tabelas promocoes_* criadas, RLS ligado, navegador sem acesso, regras de isolamento/lote/prejuizo ativas' as resultado;
