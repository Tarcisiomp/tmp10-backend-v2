-- TMP10 — ETAPA 1 — Central de Comandos IA: tabelas, regras do banco e isolamento.
--
-- O QUE FAZ (só ACRESCENTA; não altera nenhuma tabela existente):
--   comandos            — cada pedido (de pessoa ou IA), com chave de idempotência ÚNICA por empresa e máquina de estados
--   comandos_itens      — os alvos de cada comando (anúncio, SKU, pergunta…), antes / previsto / confirmado pela API
--   comandos_eventos    — auditoria IMUTÁVEL (UPDATE/DELETE/TRUNCATE recusados até para o dono)
--   comandos_config     — modo por empresa e ação: desligado | simulacao | piloto | ativo (+ alvos do piloto e limites)
--   comandos_empresa    — pausa geral da Central por empresa
--   permissoes_usuario  — matriz por usuário e ação (NEGA POR PADRÃO: só vale o que estiver aqui com permitido = true)
--   aprovacao_pins      — PIN de aprovação (só o HASH scrypt; o PIN nunca é gravado), tentativas e bloqueio
--                         (contagem e bloqueio ATÔMICOS no banco: tmp10_cmd_pin_ler / _falha / _sucesso)
--   comandos_aprovacoes — prova da aprovação: gravada pelo backend SÓ depois de conferir PIN/senha do usuário logado
--                         (inalterável: UPDATE/DELETE/TRUNCATE recusados; o backend só tem SELECT/INSERT)
--   comandos_recibos    — RECIBOS da testemunha externa: fotografia assinada (hash) do fim da cadeia de auditoria, emitida
--                         pelo backend e ENVIADA para fora do banco (e-mail/push). Encadeados entre si e inalteráveis.
--
-- REGRAS GARANTIDAS PELO BANCO (além do backend):
--   • RLS ligado SEM política + nenhum acesso para anon/authenticated → o navegador (ERP, Claude, funcionários) não lê
--     nem grava nada disto direto. Tudo passa pelo backend, que pega a empresa da sessão.
--   • comando que exige aprovação NÃO chega a aprovado/executando/concluído/parcial/falhou sem um registro em
--     comandos_aprovacoes do MESMO aprovador, para a MESMA prévia (previa_hash), de usuário ATIVO da MESMA empresa.
--     (O banco não confere o PIN — quem confere é o backend; o banco garante que sem a prova gravada nada avança.)
--   • identidade do comando (empresa, usuário, ação, versão, parâmetros, origem, risco, exigência de aprovação, chave)
--     e do item (comando, empresa, conta, alvo, referência) não muda depois de criada
--   • auditoria ENCADEADA por hash (sha256) por empresa: qualquer alteração ou remoção, mesmo feita por quem desligar
--     os triggers, é DETECTADA pelo 43-verificar-auditoria (ver limite no desenho, item 9)
--   • item e evento sempre da MESMA empresa do comando; conta de marketplace do item sempre da MESMA empresa
--   • referência idempotente por item (cmd:<id>:<n>) única
--   • FLUXO (máquina de estados no banco):
--       - comando NASCE só como 'recebido' ou 'recusado', sem aprovação/prévia/início/fim, com data do banco, e o
--         usuário tem de ser ATIVO da MESMA empresa (ninguém pede em nome de outra empresa);
--       - parametros_hash e previa_hash são CALCULADOS PELO BANCO (sha256 do JSON) — o backend não escolhe o hash;
--       - só transições permitidas (recebido→validado→previa_pronta→aguardando_aprovacao→aprovado→executando→fim);
--         estados finais nunca mudam; prévia e itens previstos congelam ao pedir aprovação;
--       - validar e executar exigem PERMISSÃO do usuário para a ação (nega por padrão) e usuário ainda ativo;
--       - consulta (risco leitura) conclui direto da prévia (a prévia é a resposta), se a ação não estiver desligada;
--       - executar exige: sem pausa geral, ação em modo 'piloto' ou 'ativo' (desligado/simulação NUNCA executam;
--         no piloto todo alvo tem de estar em alvos_piloto), prévia não vencida e, se exigir aprovação, a prova;
--       - aprovar exige: aprovador ativo da empresa COM a permissão '<domínio>.aprovar', prévia não vencida, sem pausa,
--         e (método pin) PIN cadastrado e não bloqueado;
--       - PAUSA GERAL: nada avança (só cancelar/expirar/recusar e registrar o fim do que já estava executando);
--         comando novo durante a pausa só pode nascer 'recusado'; item não começa a executar.
--
-- PRÉ-REQUISITO: 40-etapa1-PRE-VERIFICACAO com tudo true.  PARA DESFAZER: 41-etapa1-central-comandos-reverter.sql
-- COMO APLICAR: SQL Editor → cole o arquivo inteiro → Run. Pode rodar mais de uma vez.

begin;
set local lock_timeout = '10s';

do $$ begin
  if (select data_type from information_schema.columns where table_schema='public' and table_name='users' and column_name='id') <> 'uuid'
  then raise exception 'users.id não é uuid — revise o desenho antes de aplicar'; end if;
end $$;

create table if not exists public.comandos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  usuario_id uuid not null,                          -- quem pediu (a IA age SEMPRE em nome deste usuário)
  origem text not null check (origem in ('navegador','api','sistema')), -- definida PELO BACKEND pelo canal autenticado (nunca pelo corpo)
  origem_detalhe text,                               -- ex.: id da chave de integração (origem api) — só auditoria
  texto_original text check (length(texto_original) <= 2000),
  acao text not null check (acao ~ '^[a-z_]+\.[a-z_]+$'),
  acao_versao integer not null default 1,
  parametros jsonb not null default '{}'::jsonb,
  parametros_hash text not null,
  chave_idempotencia text not null check (length(chave_idempotencia) between 8 and 120),
  estado text not null default 'recebido' check (estado in ('recebido','validado','previa_pronta','aguardando_aprovacao','aprovado',
                                                            'executando','concluido','parcial','falhou','cancelado','expirado','recusado','simulado')),
  risco text not null check (risco in ('leitura','interno','estoque','marketplace','financeiro')),
  exige_aprovacao boolean not null default false,
  previa jsonb,
  previa_hash text,
  previa_expira_em timestamptz,
  aprovado_por uuid,
  aprovado_em timestamptz,
  metodo_aprovacao text check (metodo_aprovacao in ('pin','senha')),
  iniciado_em timestamptz,
  concluido_em timestamptz,
  resumo_resultado jsonb,
  erro text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint comandos_idempotencia_unica unique (empresa_id, chave_idempotencia),
  -- sem aprovação humana (aprovador + PIN/senha) um comando sensível não passa de "aguardando_aprovacao"
  constraint comandos_aprovacao_obrigatoria check (
    not exige_aprovacao
    or estado in ('recebido','validado','previa_pronta','aguardando_aprovacao','cancelado','expirado','recusado')
    or (aprovado_por is not null and aprovado_em is not null and metodo_aprovacao is not null and previa_hash is not null)),
  -- financeiro (pagamento) nunca é executável pela Central
  constraint comandos_financeiro_nao_executa check (risco <> 'financeiro' or estado not in ('aprovado','executando','concluido','parcial','simulado'))
);
create index if not exists comandos_empresa_estado_idx on public.comandos (empresa_id, estado, criado_em desc);
create index if not exists comandos_usuario_idx on public.comandos (empresa_id, usuario_id, criado_em desc);

create table if not exists public.comandos_itens (
  id bigint generated always as identity primary key,
  comando_id uuid not null references public.comandos(id) on delete restrict,
  empresa_id uuid not null references public.empresas(id),
  conta_id uuid references public.ml_accounts(id),
  alvo_tipo text not null,
  alvo_id text not null,
  referencia text not null unique,                   -- cmd:<comando>:<n> — chave idempotente da execução
  antes jsonb,
  depois_previsto jsonb,
  depois_confirmado jsonb,
  estado text not null default 'previsto' check (estado in ('previsto','bloqueado','executando','concluido','falhou','ignorado')),
  motivo_bloqueio text,
  resposta_api jsonb,                                -- SANITIZADA pelo backend (sem token, cabeçalho ou segredo)
  tentativas integer not null default 0,
  erro text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists comandos_itens_comando_idx on public.comandos_itens (comando_id);

create table if not exists public.comandos_eventos (
  id bigint generated always as identity primary key,
  comando_id uuid not null references public.comandos(id) on delete restrict,
  empresa_id uuid not null references public.empresas(id),
  usuario_id uuid,
  tipo text not null check (tipo in ('criado','duplicado','validado','recusado','previa','aprovacao_pedida','aprovado','aprovacao_negada',
                                      'executando','item_concluido','item_falhou','concluido','parcial','falhou','cancelado','expirado','pausa','simulado')),
  dados jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now(),
  hash_anterior text,                                -- hash do evento anterior DA MESMA EMPRESA ('inicio' no primeiro)
  hash text                                          -- sha256 deste evento + hash_anterior (preenchido pelo trigger)
);
create index if not exists comandos_eventos_comando_idx on public.comandos_eventos (comando_id, id);

create table if not exists public.comandos_config (
  empresa_id uuid not null references public.empresas(id),
  acao text not null,
  modo text not null default 'desligado' check (modo in ('desligado','simulacao','piloto','ativo')),
  alvos_piloto jsonb not null default '[]'::jsonb,
  limites jsonb not null default '{}'::jsonb,
  atualizado_por uuid,
  atualizado_em timestamptz not null default now(),
  primary key (empresa_id, acao)
);

create table if not exists public.comandos_empresa (
  empresa_id uuid primary key references public.empresas(id),
  pausa_geral boolean not null default false,
  pausa_motivo text,
  pausa_por uuid,
  pausa_em timestamptz
);

create table if not exists public.permissoes_usuario (
  empresa_id uuid not null references public.empresas(id),
  usuario_id uuid not null,
  permissao text not null check (permissao ~ '^[a-z_]+\.[a-z_]+$'),
  permitido boolean not null default false,
  concedido_por uuid,
  concedido_em timestamptz not null default now(),
  primary key (empresa_id, usuario_id, permissao)
);

create table if not exists public.comandos_aprovacoes (
  comando_id uuid primary key references public.comandos(id) on delete restrict,
  empresa_id uuid not null references public.empresas(id),
  aprovador_id uuid not null,
  metodo text not null check (metodo in ('pin','senha')),
  previa_hash text not null,
  verificado_em timestamptz not null default now()
);

create table if not exists public.comandos_recibos (
  id bigint generated always as identity primary key,
  empresa_id uuid not null references public.empresas(id),
  numero integer not null,                           -- 1, 2, 3… por empresa (lacuna = recibo perdido)
  ultimo_evento_id bigint,                           -- fim da cadeia no momento do recibo (nulo se vazia)
  ultimo_hash text not null,                         -- hash desse evento ('vazia' se não havia eventos)
  eventos bigint not null,                           -- quantos eventos a cadeia tinha até ali
  hash_recibo_anterior text not null,                -- 'inicio' no primeiro
  hash_recibo text not null,
  criado_em timestamptz not null default now(),
  unique (empresa_id, numero)
);

create table if not exists public.aprovacao_pins (
  usuario_id uuid primary key,
  empresa_id uuid not null references public.empresas(id),
  pin_hash text not null check (pin_hash like 'scrypt$%'),  -- scrypt$<sal>$<hash> gerado pelo backend; o PIN nunca é gravado
  tentativas_falhas integer not null default 0,
  bloqueado_ate timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- data em texto FIXO (UTC, microssegundos) para os hashes: não depende do fuso horário da sessão que verifica
create or replace function public.tmp10_cmd_ts(t timestamptz) returns text language sql immutable
set search_path = pg_catalog as $f$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') $f$;

-- registros que nunca mudam (auditoria, provas de aprovação, recibos)
create or replace function public.tmp10_cmd_eventos_imutaveis() returns trigger language plpgsql as $f$
begin raise exception '% é imutável (auditoria)', tg_table_name; end $f$;

-- ── Regras de integridade entre tabelas ───────────────────────────────────────────────────────────────────────
create or replace function public.tmp10_cmd_mesma_empresa() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if (select empresa_id from public.comandos where id = new.comando_id) is distinct from new.empresa_id then
    raise exception 'empresa do % diferente da empresa do comando', tg_table_name;
  end if;
  -- (IF separado: o PL/pgSQL não deixa ler new.conta_id numa tabela que não tem essa coluna)
  if tg_table_name = 'comandos_eventos' then
    if new.usuario_id is not null and not exists (select 1 from public.users u where u.id = new.usuario_id and u.empresa_id = new.empresa_id) then
      raise exception 'usuário do evento não é desta empresa';
    end if;
  end if;
  if tg_table_name = 'comandos_itens' then
    if new.conta_id is not null
       and (select empresa_id from public.ml_accounts where id = new.conta_id) is distinct from new.empresa_id then
      raise exception 'conta de marketplace de outra empresa';
    end if;
  end if;
  return new;
end $f$;
drop trigger if exists tmp10_cmd_itens_empresa on public.comandos_itens;
create trigger tmp10_cmd_itens_empresa before insert or update on public.comandos_itens for each row execute function public.tmp10_cmd_mesma_empresa();
drop trigger if exists tmp10_cmd_eventos_empresa on public.comandos_eventos;
create trigger tmp10_cmd_eventos_empresa before insert on public.comandos_eventos for each row execute function public.tmp10_cmd_mesma_empresa();

-- empresa, usuário, ação, parâmetros e chave de um comando nunca mudam depois de criados
create or replace function public.tmp10_cmd_imutaveis() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if new.empresa_id <> old.empresa_id or new.usuario_id <> old.usuario_id or new.acao <> old.acao or new.acao_versao <> old.acao_versao
     or new.parametros is distinct from old.parametros or new.parametros_hash <> old.parametros_hash
     or new.origem <> old.origem or new.origem_detalhe is distinct from old.origem_detalhe
     or new.texto_original is distinct from old.texto_original or new.risco <> old.risco or new.exige_aprovacao <> old.exige_aprovacao
     or new.chave_idempotencia <> old.chave_idempotencia or new.criado_em <> old.criado_em then
    raise exception 'campos de identidade do comando não podem ser alterados';
  end if;
  -- a prévia aprovada não pode ser trocada depois da aprovação
  if old.aprovado_por is not null and (new.previa_hash is distinct from old.previa_hash or new.previa is distinct from old.previa
     or new.aprovado_por is distinct from old.aprovado_por) then
    raise exception 'prévia e aprovador não mudam depois da aprovação';
  end if;
  -- sem prova de aprovação gravada pelo backend, comando sensível não avança
  if new.exige_aprovacao and new.estado in ('aprovado','executando','concluido','parcial','falhou','simulado') then
    if not exists (select 1 from public.comandos_aprovacoes a where a.comando_id = new.id and a.aprovador_id = new.aprovado_por
                   and a.previa_hash = new.previa_hash and a.metodo = new.metodo_aprovacao and a.empresa_id = new.empresa_id) then
      raise exception 'aprovação sem prova (PIN/senha conferidos pelo backend) para esta prévia';
    end if;
  end if;
  new.atualizado_em := now();
  return new;
end $f$;

-- prova de aprovação: aprovador ATIVO da MESMA empresa; prévia igual à do comando; nunca alterada depois
create or replace function public.tmp10_cmd_aprovacao_valida() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if tg_op = 'UPDATE' then raise exception 'prova de aprovação não pode ser alterada'; end if;
  -- AUTOAPROVAÇÃO proibida: quem pediu não aprova o próprio pedido (nem administrador, nem com permissão de aprovar)
  if exists (select 1 from public.comandos c where c.id = new.comando_id and c.usuario_id = new.aprovador_id) then
    raise exception 'autoaprovação proibida: quem pediu não pode aprovar o próprio pedido';
  end if;
  if not exists (select 1 from public.users u where u.id = new.aprovador_id and u.empresa_id = new.empresa_id and u.active is true) then
    raise exception 'aprovador não é usuário ativo desta empresa';
  end if;
  if not exists (select 1 from public.comandos c where c.id = new.comando_id and c.empresa_id = new.empresa_id
                 and c.previa_hash = new.previa_hash and c.estado = 'aguardando_aprovacao' and c.previa_expira_em > now()) then
    raise exception 'prova de aprovação não corresponde à prévia em aprovação (ou a prévia venceu)';
  end if;
  if not public.tmp10_cmd_permitido(new.empresa_id, new.aprovador_id,
       split_part((select c.acao from public.comandos c where c.id = new.comando_id), '.', 1) || '.aprovar') then
    raise exception 'aprovador sem permissão de aprovar este tipo de ação';
  end if;
  if public.tmp10_cmd_pausada(new.empresa_id) then raise exception 'Central em PAUSA GERAL: aprovação recusada'; end if;
  if new.metodo = 'pin' and not exists (select 1 from public.aprovacao_pins p where p.usuario_id = new.aprovador_id
       and p.empresa_id = new.empresa_id and (p.bloqueado_ate is null or p.bloqueado_ate <= now())) then
    raise exception 'aprovador sem PIN cadastrado nesta empresa ou PIN bloqueado';
  end if;
  new.verificado_em := now();
  return new;
end $f$;
drop trigger if exists tmp10_cmd_aprovacao_valida on public.comandos_aprovacoes;
create trigger tmp10_cmd_aprovacao_valida before insert or update on public.comandos_aprovacoes for each row execute function public.tmp10_cmd_aprovacao_valida();

-- provas de aprovação e recibos: nunca alterados nem apagados (mesma função da auditoria)
drop trigger if exists tmp10_cmd_aprovacoes_sem_apagar on public.comandos_aprovacoes;
create trigger tmp10_cmd_aprovacoes_sem_apagar before delete on public.comandos_aprovacoes for each row execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_aprovacoes_sem_truncate on public.comandos_aprovacoes;
create trigger tmp10_cmd_aprovacoes_sem_truncate before truncate on public.comandos_aprovacoes for each statement execute function public.tmp10_cmd_eventos_imutaveis();

-- item: identidade imutável; previsão congelada depois da prévia; resultado só com o comando executando
create or replace function public.tmp10_cmd_item_imutavel() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
declare est text; emp uuid;
begin
  if new.comando_id <> old.comando_id or new.empresa_id <> old.empresa_id or new.conta_id is distinct from old.conta_id
     or new.alvo_tipo <> old.alvo_tipo or new.alvo_id <> old.alvo_id or new.referencia <> old.referencia or new.criado_em <> old.criado_em then
    raise exception 'identidade do item não pode ser alterada';
  end if;
  select c.estado, c.empresa_id into est, emp from public.comandos c where c.id = new.comando_id;
  if est not in ('recebido','validado','previa_pronta')
     and (new.antes is distinct from old.antes or new.depois_previsto is distinct from old.depois_previsto) then
    raise exception 'previsão do item congelada depois da prévia';
  end if;
  if old.estado in ('concluido','falhou','ignorado') and (new.estado <> old.estado or new.depois_confirmado is distinct from old.depois_confirmado
     or new.resposta_api is distinct from old.resposta_api) then
    raise exception 'item em estado final não muda mais';
  end if;
  if new.estado in ('executando','concluido','falhou') and new.estado <> old.estado and est <> 'executando' then
    raise exception 'item só executa/conclui com o comando em executando';
  end if;
  if new.estado = 'executando' and old.estado <> 'executando' and public.tmp10_cmd_pausada(emp) then
    raise exception 'Central em PAUSA GERAL: item não começa a executar';
  end if;
  if (new.depois_confirmado is distinct from old.depois_confirmado or new.resposta_api is distinct from old.resposta_api) and est <> 'executando' then
    raise exception 'resultado do item só é gravado durante a execução';
  end if;
  new.atualizado_em := now();
  return new;
end $f$;
drop trigger if exists tmp10_cmd_item_imutavel on public.comandos_itens;
create trigger tmp10_cmd_item_imutavel before update on public.comandos_itens for each row execute function public.tmp10_cmd_item_imutavel();

-- ── FLUXO: regras de estado, permissão, pausa e modo (2ª camada; o backend também confere) ─────────────────────
create or replace function public.tmp10_cmd_hash_json(j jsonb) returns text language sql immutable
set search_path = pg_catalog as $f$ select case when j is null then null else encode(sha256(convert_to(j::text, 'UTF8')), 'hex') end $f$;

create or replace function public.tmp10_cmd_pausada(p_empresa uuid) returns boolean language sql stable
set search_path = public, pg_catalog as $f$ select coalesce((select pausa_geral from public.comandos_empresa where empresa_id = p_empresa), false) $f$;

-- usuário ATIVO da empresa e com a permissão marcada como permitida (nega por padrão)
create or replace function public.tmp10_cmd_permitido(p_empresa uuid, p_usuario uuid, p_permissao text) returns boolean language sql stable
set search_path = public, pg_catalog as $f$
  select exists (select 1 from public.users u where u.id = p_usuario and u.empresa_id = p_empresa and u.active is true)
     and exists (select 1 from public.permissoes_usuario p where p.empresa_id = p_empresa and p.usuario_id = p_usuario
                 and p.permissao = p_permissao and p.permitido is true) $f$;

create or replace function public.tmp10_cmd_novo() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if new.estado not in ('recebido','recusado') then raise exception 'comando só pode nascer como recebido ou recusado'; end if;
  if new.aprovado_por is not null or new.aprovado_em is not null or new.metodo_aprovacao is not null
     or new.iniciado_em is not null or new.concluido_em is not null or new.previa is not null or new.previa_expira_em is not null then
    raise exception 'comando novo não pode trazer aprovação, prévia, início ou fim';
  end if;
  if not exists (select 1 from public.users u where u.id = new.usuario_id and u.empresa_id = new.empresa_id and u.active is true) then
    raise exception 'usuário do comando não é usuário ativo desta empresa';
  end if;
  if new.estado = 'recebido' and public.tmp10_cmd_pausada(new.empresa_id) then
    raise exception 'Central em PAUSA GERAL: comando novo só pode ser registrado como recusado';
  end if;
  new.parametros_hash := public.tmp10_cmd_hash_json(new.parametros);
  new.previa_hash := null;
  new.criado_em := now(); new.atualizado_em := now();
  return new;
end $f$;
drop trigger if exists tmp10_cmd_novo on public.comandos;
create trigger tmp10_cmd_novo before insert on public.comandos for each row execute function public.tmp10_cmd_novo();

create or replace function public.tmp10_cmd_fluxo() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
declare permitidas text[]; cfg public.comandos_config; pausa boolean;
begin
  if old.estado in ('concluido','parcial','falhou','cancelado','expirado','recusado','simulado') then
    raise exception 'comando em estado final (%) não muda mais', old.estado;
  end if;
  -- prévia: só pode ser montada/trocada ANTES de pedir aprovação; o hash é sempre o do banco
  if old.estado not in ('recebido','validado','previa_pronta')
     and (new.previa is distinct from old.previa or new.previa_expira_em is distinct from old.previa_expira_em) then
    raise exception 'prévia congelada depois de pedir aprovação (cancele e crie outro comando)';
  end if;
  new.previa_hash := public.tmp10_cmd_hash_json(new.previa);
  if new.iniciado_em is distinct from old.iniciado_em or new.concluido_em is distinct from old.concluido_em
     or new.aprovado_em is distinct from old.aprovado_em then
    if new.estado = old.estado then raise exception 'datas de aprovação/início/fim são do banco'; end if;
  end if;
  if new.estado = old.estado then
    if old.estado <> 'executando' and (new.aprovado_por is distinct from old.aprovado_por or new.metodo_aprovacao is distinct from old.metodo_aprovacao) then
      raise exception 'aprovação só muda junto com a transição para aprovado';
    end if;
    return new;
  end if;
  permitidas := case old.estado
    when 'recebido'             then array['validado','recusado','cancelado']
    when 'validado'             then array['previa_pronta','recusado','cancelado']
    when 'previa_pronta'        then array['aguardando_aprovacao','executando','concluido','simulado','cancelado','expirado','recusado']
    when 'aguardando_aprovacao' then array['aprovado','cancelado','expirado','recusado']
    when 'aprovado'             then array['executando','simulado','cancelado','expirado']
    when 'executando'           then array['concluido','parcial','falhou']
    else array[]::text[] end;
  if not (new.estado = any(permitidas)) then raise exception 'transição não permitida: % → %', old.estado, new.estado; end if;
  pausa := public.tmp10_cmd_pausada(new.empresa_id);
  if pausa and new.estado in ('validado','previa_pronta','aguardando_aprovacao','aprovado','executando','simulado') then
    raise exception 'Central em PAUSA GERAL: o comando não avança';
  end if;
  if new.estado = 'validado' and not public.tmp10_cmd_permitido(new.empresa_id, new.usuario_id, new.acao) then
    raise exception 'usuário sem permissão para %', new.acao;
  end if;
  if new.estado = 'previa_pronta' and (new.previa is null or new.previa_expira_em is null or new.previa_expira_em <= now()) then
    raise exception 'prévia ausente ou já vencida';
  end if;
  if new.estado = 'aguardando_aprovacao' and not new.exige_aprovacao then raise exception 'este comando não exige aprovação'; end if;
  -- consulta (risco leitura): a prévia É a resposta → previa_pronta → concluido, sem executar nada.
  -- Mesmo assim: sem pausa, usuário ainda permitido e ação não desligada (simulação/piloto/ativo).
  if old.estado = 'previa_pronta' and new.estado = 'concluido' then
    if new.risco <> 'leitura' or new.exige_aprovacao then raise exception 'só consulta (risco leitura, sem aprovação) conclui direto da prévia'; end if;
    if pausa then raise exception 'Central em PAUSA GERAL: o comando não avança'; end if;
    if not public.tmp10_cmd_permitido(new.empresa_id, new.usuario_id, new.acao) then raise exception 'usuário sem permissão para % (ou inativo)', new.acao; end if;
    if not exists (select 1 from public.comandos_config c where c.empresa_id = new.empresa_id and c.acao = new.acao and c.modo in ('simulacao','piloto','ativo')) then
      raise exception 'ação % desligada', new.acao;
    end if;
  end if;
  -- SIMULAÇÃO de alteração (Etapa 1.0): o fim é 'simulado' — NADA foi enviado ao marketplace.
  -- Só com a ação em modo 'simulacao', usuário ainda permitido, sem pausa, nunca financeiro; se exigir aprovação, só depois de aprovado.
  if new.estado = 'simulado' then
    if new.risco = 'financeiro' then raise exception 'financeiro nunca é executado nem simulado pela Central'; end if;
    if new.exige_aprovacao and old.estado <> 'aprovado' then raise exception 'comando exige aprovação antes de simular'; end if;
    if not public.tmp10_cmd_permitido(new.empresa_id, new.usuario_id, new.acao) then raise exception 'usuário sem permissão para % (ou inativo)', new.acao; end if;
    if not exists (select 1 from public.comandos_config c where c.empresa_id = new.empresa_id and c.acao = new.acao and c.modo = 'simulacao') then
      raise exception 'ação % não está em modo simulação', new.acao;
    end if;
  end if;
  if new.estado in ('aguardando_aprovacao','aprovado','executando','simulado') and new.previa_expira_em <= now() then
    raise exception 'prévia vencida: gere outra prévia (novo comando)';
  end if;
  if new.estado = 'aprovado' and new.aprovado_por = new.usuario_id then
    raise exception 'autoaprovação proibida: quem pediu não pode aprovar o próprio pedido';
  end if;
  -- datas e aprovação: SEMPRE do banco, e só na transição certa
  new.aprovado_em := case when new.estado = 'aprovado' then now() else old.aprovado_em end;
  if new.estado <> 'aprovado' then new.aprovado_por := old.aprovado_por; new.metodo_aprovacao := old.metodo_aprovacao; end if;
  new.iniciado_em := old.iniciado_em; new.concluido_em := old.concluido_em;
  if new.estado = 'executando' then
    if new.exige_aprovacao and old.estado <> 'aprovado' then raise exception 'comando exige aprovação antes de executar'; end if;
    if not public.tmp10_cmd_permitido(new.empresa_id, new.usuario_id, new.acao) then
      raise exception 'usuário sem permissão para % (ou inativo)', new.acao;
    end if;
    select * into cfg from public.comandos_config c where c.empresa_id = new.empresa_id and c.acao = new.acao;
    if cfg.modo is null or cfg.modo not in ('piloto','ativo') then
      raise exception 'ação % não habilitada para executar (modo %)', new.acao, coalesce(cfg.modo, 'desligado');
    end if;
    if cfg.modo = 'piloto' and exists (select 1 from public.comandos_itens i where i.comando_id = new.id and i.estado = 'previsto'
                                       and not (cfg.alvos_piloto ? i.alvo_id)) then
      raise exception 'modo piloto: há alvo fora da lista do piloto';
    end if;
    new.iniciado_em := now();
  end if;
  if new.estado in ('concluido','parcial','falhou','cancelado','expirado','recusado','simulado') then new.concluido_em := now(); end if;
  return new;
end $f$;
drop trigger if exists tmp10_cmd_fluxo on public.comandos;
create trigger tmp10_cmd_fluxo before update on public.comandos for each row execute function public.tmp10_cmd_fluxo();

-- item novo: só enquanto o comando ainda monta a prévia; nasce previsto/bloqueado, sem resultado
create or replace function public.tmp10_cmd_item_novo() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if not exists (select 1 from public.comandos c where c.id = new.comando_id and c.estado in ('recebido','validado','previa_pronta')) then
    raise exception 'itens só podem ser incluídos antes de pedir aprovação/executar';
  end if;
  if new.estado not in ('previsto','bloqueado') or new.depois_confirmado is not null or new.resposta_api is not null or new.tentativas <> 0 then
    raise exception 'item novo nasce previsto/bloqueado e sem resultado';
  end if;
  new.criado_em := now(); new.atualizado_em := now();
  return new;
end $f$;
drop trigger if exists tmp10_cmd_item_novo on public.comandos_itens;
create trigger tmp10_cmd_item_novo before insert on public.comandos_itens for each row execute function public.tmp10_cmd_item_novo();

-- ── PIN de aprovação: contagem de erros e bloqueio ATÔMICOS no banco (relógio do banco; vale com várias instâncias) ──
-- O hash é conferido no backend (scrypt), mas QUEM DECIDE se está bloqueado, conta o erro e libera é o banco:
--   tmp10_cmd_pin_ler     → hash + bloqueado? (now() do banco)
--   tmp10_cmd_pin_falha   → trava a linha (FOR UPDATE), soma 1 erro; no 5º bloqueia por 15 min. Erros simultâneos são
--                           contados um a um (nenhum se perde). Bloqueado: não muda nada e devolve o bloqueio.
--   tmp10_cmd_pin_sucesso → zera os erros SÓ se não estiver bloqueado neste instante (PIN certo durante o bloqueio = recusa)
-- SECURITY INVOKER (padrão): rodam com as permissões do backend sobre aprovacao_pins, nada além.
create or replace function public.tmp10_cmd_pin_ler(p_usuario uuid, p_empresa uuid)
returns table (pin_hash text, bloqueado boolean, bloqueado_ate timestamptz, tentativas_falhas integer)
language sql stable set search_path = pg_catalog, public as $f$
  select p.pin_hash, coalesce(p.bloqueado_ate > now(), false), case when p.bloqueado_ate > now() then p.bloqueado_ate end, p.tentativas_falhas
    from public.aprovacao_pins p where p.usuario_id = p_usuario and p.empresa_id = p_empresa
$f$;

create or replace function public.tmp10_cmd_pin_falha(p_usuario uuid, p_empresa uuid)
returns table (tentativas integer, bloqueado boolean, bloqueado_ate timestamptz)
language plpgsql set search_path = pg_catalog, public as $f$
declare r public.aprovacao_pins; n integer;
begin
  select * into r from public.aprovacao_pins p where p.usuario_id = p_usuario and p.empresa_id = p_empresa for update;
  if not found then raise exception 'PIN não cadastrado para este usuário nesta empresa'; end if;
  if r.bloqueado_ate is not null and r.bloqueado_ate > now() then
    return query select r.tentativas_falhas, true, r.bloqueado_ate; return;
  end if;
  n := case when r.bloqueado_ate is not null then 1 else r.tentativas_falhas + 1 end; -- bloqueio vencido: recomeça
  if n >= 5 then
    update public.aprovacao_pins p set tentativas_falhas = 5, bloqueado_ate = now() + interval '15 minutes', atualizado_em = now()
     where p.usuario_id = p_usuario and p.empresa_id = p_empresa;
    return query select 5, true, now() + interval '15 minutes'; return;
  end if;
  update public.aprovacao_pins p set tentativas_falhas = n, bloqueado_ate = null, atualizado_em = now()
   where p.usuario_id = p_usuario and p.empresa_id = p_empresa;
  return query select n, false, null::timestamptz;
end $f$;

create or replace function public.tmp10_cmd_pin_sucesso(p_usuario uuid, p_empresa uuid)
returns boolean language plpgsql set search_path = pg_catalog, public as $f$
declare n integer;
begin
  update public.aprovacao_pins p set tentativas_falhas = 0, bloqueado_ate = null, atualizado_em = now()
   where p.usuario_id = p_usuario and p.empresa_id = p_empresa and (p.bloqueado_ate is null or p.bloqueado_ate <= now());
  get diagnostics n = row_count;
  return n = 1;
end $f$;

-- auditoria encadeada por hash (por empresa), com sha256() nativo do PostgreSQL (11+): sem extensão nem permissão extra.
-- SECURITY DEFINER só para sortear o id na sequência sob a trava, sem dar ao backend acesso direto à sequência
create or replace function public.tmp10_cmd_eventos_encadear() returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $f$
declare anterior text;
begin
  perform pg_advisory_xact_lock(hashtext('tmp10_cmd_eventos:' || new.empresa_id::text));
  -- o id é sorteado DE NOVO aqui, já com a trava da empresa: assim a ordem dos ids é SEMPRE a ordem da cadeia, mesmo com
  -- eventos gravados ao mesmo tempo (antes, o id vinha antes da trava e a verificação acusava "fora de ordem" sem adulteração)
  new.id := nextval(pg_get_serial_sequence('public.comandos_eventos', 'id'));
  select e.hash into anterior from public.comandos_eventos e where e.empresa_id = new.empresa_id order by e.id desc limit 1;
  new.hash_anterior := coalesce(anterior, 'inicio');
  new.hash := encode(sha256(convert_to(concat_ws('|', new.hash_anterior, new.id::text, new.comando_id::text, new.empresa_id::text,
                     coalesce(new.usuario_id::text, ''), new.tipo, new.dados::text, public.tmp10_cmd_ts(new.criado_em)), 'UTF8')), 'hex');
  return new;
end $f$;
drop trigger if exists tmp10_cmd_eventos_encadear on public.comandos_eventos;
create trigger tmp10_cmd_eventos_encadear before insert on public.comandos_eventos for each row execute function public.tmp10_cmd_eventos_encadear();

-- RECIBO da testemunha externa: fotografa o fim da cadeia da empresa e encadeia com o recibo anterior.
-- Chamado SÓ pelo backend (rotina diária), que em seguida ENVIA o recibo para fora do banco (e-mail/push).
create or replace function public.tmp10_cmd_emitir_recibo(p_empresa uuid) returns public.comandos_recibos language plpgsql
set search_path = public, pg_catalog as $f$
declare ult public.comandos_eventos; ant public.comandos_recibos; r public.comandos_recibos; qtd bigint; agora_ timestamptz := now();
begin
  perform pg_advisory_xact_lock(hashtext('tmp10_cmd_eventos:' || p_empresa::text)); -- mesma trava dos eventos: fotografia consistente
  select * into ult from public.comandos_eventos where empresa_id = p_empresa order by id desc limit 1;
  select count(*) into qtd from public.comandos_eventos where empresa_id = p_empresa;
  select * into ant from public.comandos_recibos where empresa_id = p_empresa order by numero desc limit 1;
  insert into public.comandos_recibos (empresa_id, numero, ultimo_evento_id, ultimo_hash, eventos, hash_recibo_anterior, hash_recibo, criado_em)
  values (p_empresa, coalesce(ant.numero, 0) + 1, ult.id, coalesce(ult.hash, 'vazia'), qtd, coalesce(ant.hash_recibo, 'inicio'),
          encode(sha256(convert_to(concat_ws('|', coalesce(ant.hash_recibo, 'inicio'), p_empresa::text, (coalesce(ant.numero, 0) + 1)::text,
                 coalesce(ult.id::text, ''), coalesce(ult.hash, 'vazia'), qtd::text, public.tmp10_cmd_ts(agora_)), 'UTF8')), 'hex'), agora_)
  returning * into r;
  return r;
end $f$;
drop trigger if exists tmp10_cmd_recibos_sem_alterar on public.comandos_recibos;
create trigger tmp10_cmd_recibos_sem_alterar before update or delete on public.comandos_recibos for each row execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_recibos_sem_truncate on public.comandos_recibos;
create trigger tmp10_cmd_recibos_sem_truncate before truncate on public.comandos_recibos for each statement execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_imutaveis on public.comandos;
create trigger tmp10_cmd_imutaveis before update on public.comandos for each row execute function public.tmp10_cmd_imutaveis();

-- auditoria imutável (função criada no início das regras)
drop trigger if exists tmp10_cmd_eventos_sem_alterar on public.comandos_eventos;
create trigger tmp10_cmd_eventos_sem_alterar before update or delete on public.comandos_eventos for each row execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_eventos_sem_truncate on public.comandos_eventos;
create trigger tmp10_cmd_eventos_sem_truncate before truncate on public.comandos_eventos for each statement execute function public.tmp10_cmd_eventos_imutaveis();

-- ── Isolamento: só o backend (service_role) ─────────────────────────────────────────────────────────────────────
do $$ declare t text; begin
  foreach t in array array['comandos','comandos_itens','comandos_eventos','comandos_config','comandos_empresa','permissoes_usuario','aprovacao_pins','comandos_aprovacoes','comandos_recibos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
  -- backend: só o necessário. Auditoria, provas e recibos: SÓ leitura e inclusão (nem UPDATE nem DELETE).
  foreach t in array array['comandos_eventos','comandos_aprovacoes','comandos_recibos'] loop
    execute format('grant select, insert on table public.%I to service_role', t);
  end loop;
  grant select, insert, update on table public.comandos, public.comandos_itens to service_role;          -- estado/resultado (identidade imutável por gatilho)
  grant select, insert, update, delete on table public.comandos_config, public.comandos_empresa, public.permissoes_usuario, public.aprovacao_pins to service_role;
end $$;
revoke execute on function public.tmp10_cmd_mesma_empresa(), public.tmp10_cmd_imutaveis(), public.tmp10_cmd_eventos_imutaveis(),
  public.tmp10_cmd_aprovacao_valida(), public.tmp10_cmd_item_imutavel(), public.tmp10_cmd_eventos_encadear(),
  public.tmp10_cmd_emitir_recibo(uuid), public.tmp10_cmd_ts(timestamptz), public.tmp10_cmd_hash_json(jsonb), public.tmp10_cmd_pausada(uuid),
  public.tmp10_cmd_permitido(uuid, uuid, text), public.tmp10_cmd_novo(), public.tmp10_cmd_fluxo(), public.tmp10_cmd_item_novo(),
  public.tmp10_cmd_pin_ler(uuid, uuid), public.tmp10_cmd_pin_falha(uuid, uuid), public.tmp10_cmd_pin_sucesso(uuid, uuid) from public, anon, authenticated;
grant execute on function public.tmp10_cmd_ts(timestamptz) to service_role;
grant execute on function public.tmp10_cmd_emitir_recibo(uuid) to service_role;
-- funções auxiliares chamadas DENTRO dos gatilhos (rodam com o papel de quem grava = backend)
grant execute on function public.tmp10_cmd_hash_json(jsonb), public.tmp10_cmd_pausada(uuid), public.tmp10_cmd_permitido(uuid, uuid, text) to service_role;
-- PIN: o backend conta erros e libera SÓ por estas funções (atômicas, relógio do banco)
grant execute on function public.tmp10_cmd_pin_ler(uuid, uuid), public.tmp10_cmd_pin_falha(uuid, uuid), public.tmp10_cmd_pin_sucesso(uuid, uuid) to service_role;
commit;
