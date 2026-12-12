-- TMP10 — ETAPA 1 — TESTEMUNHA EXTERNA: FILA PERSISTENTE DE ENVIO DOS RECIBOS + CONFIRMAÇÃO DE RECEBIMENTO.
-- Aplicar DEPOIS do 41. Pode rodar mais de uma vez. PARA DESFAZER: 44-etapa1-testemunha-fila-reverter.sql
--
-- O QUE GARANTE (no banco, além do backend):
--   • todo recibo nasce JUNTO com a sua fila de envio (um envio por canal: email/push) — na MESMA transação;
--   • recibo novo NÃO é emitido enquanto houver recibo anterior ainda não aceito por algum canal (pendente/enviando):
--     um recibo nunca "esconde" outro que não saiu. A função devolve o recibo antigo para ser reenviado;
--   • o reenvio manda SEMPRE O MESMO recibo (os dados vêm da tabela imutável comandos_recibos);
--   • fila sobrevive a queda do backend: envio preso em 'enviando' (o processo caiu) volta a ser pego quando a
--     reserva (lease) vence; duas instâncias nunca pegam o mesmo envio ao mesmo tempo (FOR UPDATE SKIP LOCKED);
--   • distingue 'aceito' (a API do e-mail/push aceitou) de 'confirmado' (uma pessoa conferiu o recibo RECEBIDO e o
--     hash bateu com o do banco). Confirmações são só-inclusão (nunca alteradas/apagadas);
--   • o backend NÃO grava direto nessas tabelas: só por funções (SECURITY DEFINER) com regras. Ele também perde o
--     acesso direto à emissão "solta" (tmp10_cmd_emitir_recibo) — só emite pela fila;
--   • erro guardado é cortado em 300 caracteres e limpo de chaves (api-key/Bearer/token) por segurança extra.
begin;
set local lock_timeout = '10s';

do $$ begin
  if to_regclass('public.comandos_recibos') is null then raise exception 'rode antes o 41-etapa1-central-comandos.sql'; end if;
end $$;

create table if not exists public.comandos_recibos_envios (
  recibo_id bigint not null references public.comandos_recibos(id) on delete restrict,
  empresa_id uuid not null references public.empresas(id),
  canal text not null check (canal in ('email','push')),
  estado text not null default 'pendente' check (estado in ('pendente','enviando','aceito')),
  tentativas integer not null default 0,
  proximo_em timestamptz not null default now(),
  dono text,                      -- instância do backend que reservou o envio
  reservado_ate timestamptz,      -- se o processo cair, depois disto outro pega
  ultimo_erro text,
  id_externo text,                -- id devolvido pela API (ex.: messageId da Brevo)
  aceito_em timestamptz,
  criado_em timestamptz not null default now(),
  primary key (recibo_id, canal)
);
create index if not exists comandos_recibos_envios_fila_idx on public.comandos_recibos_envios (estado, proximo_em);

create table if not exists public.comandos_recibos_confirmacoes (
  id bigint generated always as identity primary key,
  recibo_id bigint not null references public.comandos_recibos(id) on delete restrict,
  empresa_id uuid not null references public.empresas(id),
  hash_recibo text not null,
  confirmado_por uuid,
  confirmado_em timestamptz not null default now()
);

-- envio aceito nunca volta atrás; envios nunca são apagados (mesmo pelo dono, só desligando o gatilho)
create or replace function public.tmp10_cmd_envio_regras() returns trigger language plpgsql
set search_path = public, pg_catalog as $f$
begin
  if tg_op = 'DELETE' then raise exception 'envio de recibo não pode ser apagado'; end if;
  if old.estado = 'aceito' and (new.estado <> 'aceito' or new.id_externo is distinct from old.id_externo or new.aceito_em is distinct from old.aceito_em) then
    raise exception 'envio aceito não volta atrás';
  end if;
  if new.recibo_id <> old.recibo_id or new.canal <> old.canal or new.empresa_id <> old.empresa_id then raise exception 'identidade do envio não muda'; end if;
  return new;
end $f$;
drop trigger if exists tmp10_cmd_envio_regras on public.comandos_recibos_envios;
create trigger tmp10_cmd_envio_regras before update or delete on public.comandos_recibos_envios for each row execute function public.tmp10_cmd_envio_regras();
drop trigger if exists tmp10_cmd_envios_sem_truncate on public.comandos_recibos_envios;
create trigger tmp10_cmd_envios_sem_truncate before truncate on public.comandos_recibos_envios for each statement execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_confirmacoes_sem_alterar on public.comandos_recibos_confirmacoes;
create trigger tmp10_cmd_confirmacoes_sem_alterar before update or delete on public.comandos_recibos_confirmacoes for each row execute function public.tmp10_cmd_eventos_imutaveis();
drop trigger if exists tmp10_cmd_confirmacoes_sem_truncate on public.comandos_recibos_confirmacoes;
create trigger tmp10_cmd_confirmacoes_sem_truncate before truncate on public.comandos_recibos_confirmacoes for each statement execute function public.tmp10_cmd_eventos_imutaveis();

-- limpa segredo de uma mensagem de erro (segunda barreira; o backend já não põe segredo no erro)
create or replace function public.tmp10_cmd_limpar_erro(t text) returns text language sql immutable
set search_path = pg_catalog as $f$
  select left(regexp_replace(regexp_replace(coalesce(t, ''), '(api[-_ ]?key|authorization|bearer|token|senha|password)[^,;}\s]*[\s:=\"'']*[^\s,;}\"'']+', '\1=[removido]', 'gi'),
              'xkeysib-[A-Za-z0-9-]+', '[removido]', 'g'), 300) $f$;

-- EMITIR (rotina diária): se ainda há recibo desta empresa sem aceite em algum canal, NÃO cria outro — devolve o
-- pendente mais antigo (o backend reenvia ESSE). Senão emite o recibo e cria a fila de envio, tudo na mesma transação.
create or replace function public.tmp10_cmd_testemunha_emitir(p_empresa uuid, p_canais text[])
returns table (recibo_id bigint, numero integer, novo boolean) language plpgsql security definer
set search_path = public, pg_catalog as $f$
declare r public.comandos_recibos; pend bigint; c text;
begin
  if p_canais is null or cardinality(p_canais) = 0 then raise exception 'informe ao menos um canal'; end if;
  perform pg_advisory_xact_lock(hashtext('tmp10_cmd_eventos:' || p_empresa::text));
  select min(e.recibo_id) into pend from public.comandos_recibos_envios e where e.empresa_id = p_empresa and e.estado <> 'aceito';
  if pend is not null then
    return query select x.id, x.numero, false from public.comandos_recibos x where x.id = pend; return;
  end if;
  r := public.tmp10_cmd_emitir_recibo(p_empresa);
  foreach c in array p_canais loop
    insert into public.comandos_recibos_envios (recibo_id, empresa_id, canal) values (r.id, p_empresa, c);
  end loop;
  return query select r.id, r.numero, true;
end $f$;

-- PEGAR envios da fila (pendentes vencidos ou reservas vencidas de processo que caiu). Devolve o recibo COMPLETO.
create or replace function public.tmp10_cmd_testemunha_pegar(p_dono text, p_reserva_segundos integer default 120, p_limite integer default 20)
returns table (recibo_id bigint, canal text, tentativas integer, empresa_id uuid, numero integer, ultimo_evento_id bigint, ultimo_hash text,
               eventos bigint, hash_recibo_anterior text, hash_recibo text, criado_txt text) language plpgsql security definer
set search_path = public, pg_catalog as $f$
begin
  if coalesce(p_dono, '') = '' then raise exception 'informe a instância (dono)'; end if;
  return query
  with alvo as (
    select e.recibo_id, e.canal from public.comandos_recibos_envios e
     where (e.estado = 'pendente' and e.proximo_em <= now()) or (e.estado = 'enviando' and e.reservado_ate < now())
     order by e.recibo_id, e.canal limit greatest(1, least(p_limite, 100)) for update skip locked),
  marcado as (
    update public.comandos_recibos_envios e set estado = 'enviando', dono = p_dono, tentativas = e.tentativas + 1,
           reservado_ate = now() + make_interval(secs => greatest(30, least(p_reserva_segundos, 900)))
      from alvo where e.recibo_id = alvo.recibo_id and e.canal = alvo.canal
    returning e.recibo_id, e.canal, e.tentativas)
  select m.recibo_id, m.canal, m.tentativas, r.empresa_id, r.numero, r.ultimo_evento_id, r.ultimo_hash, r.eventos, r.hash_recibo_anterior,
         r.hash_recibo, public.tmp10_cmd_ts(r.criado_em)
    from marcado m join public.comandos_recibos r on r.id = m.recibo_id order by m.recibo_id, m.canal;
end $f$;

-- RESULTADO de um envio. Só quem reservou (dono) e enquanto 'enviando'. Falha → volta para pendente com espera
-- crescente (1, 2, 4… minutos, até 6 h). Devolve false se a reserva já não era dele (outra instância assumiu).
create or replace function public.tmp10_cmd_testemunha_resultado(p_recibo bigint, p_canal text, p_dono text, p_ok boolean, p_id_externo text default null, p_erro text default null)
returns boolean language plpgsql security definer
set search_path = public, pg_catalog as $f$
declare n integer;
begin
  update public.comandos_recibos_envios e set
     estado = case when p_ok then 'aceito' else 'pendente' end,
     aceito_em = case when p_ok then now() else null end,
     id_externo = case when p_ok then left(p_id_externo, 200) else null end,
     ultimo_erro = case when p_ok then null else public.tmp10_cmd_limpar_erro(p_erro) end,
     proximo_em = case when p_ok then e.proximo_em else now() + make_interval(mins => least(360, power(2, least(e.tentativas - 1, 9))::int)) end,
     dono = null, reservado_ate = null
   where e.recibo_id = p_recibo and e.canal = p_canal and e.dono = p_dono and e.estado = 'enviando';
  get diagnostics n = row_count;
  return n = 1;
end $f$;

-- CONFIRMAR: alguém conferiu o recibo RECEBIDO (e-mail) e o hash bate com o do banco. Divergência → erro (alarme).
create or replace function public.tmp10_cmd_testemunha_confirmar(p_empresa uuid, p_numero integer, p_hash text, p_usuario uuid)
returns bigint language plpgsql security definer
set search_path = public, pg_catalog as $f$
declare r public.comandos_recibos; novo bigint;
begin
  select * into r from public.comandos_recibos x where x.empresa_id = p_empresa and x.numero = p_numero;
  if r.id is null then raise exception 'DIVERGÊNCIA: o recibo nº % recebido não existe no banco', p_numero; end if;
  if r.hash_recibo <> p_hash then raise exception 'DIVERGÊNCIA: o recibo nº % do banco é diferente do recebido', p_numero; end if;
  if p_usuario is not null and not exists (select 1 from public.users u where u.id = p_usuario and u.empresa_id = p_empresa and u.active is true) then
    raise exception 'usuário não é ativo desta empresa';
  end if;
  insert into public.comandos_recibos_confirmacoes (recibo_id, empresa_id, hash_recibo, confirmado_por) values (r.id, p_empresa, p_hash, p_usuario) returning id into novo;
  return novo;
end $f$;

-- SITUAÇÃO (para alertas e painel): nada de segredo, só números e datas.
create or replace function public.tmp10_cmd_testemunha_situacao(p_empresa uuid)
returns table (ultimo_recibo integer, ultimo_recibo_em timestamptz, envios_pendentes bigint, envios_enviando bigint, envios_com_falha bigint,
               maior_tentativa integer, ultimo_aceito_em timestamptz, recibos_sem_aceite bigint, recibos_sem_confirmacao bigint,
               lacunas_numeracao bigint) language sql stable security definer
set search_path = public, pg_catalog as $f$
  select (select max(numero) from public.comandos_recibos where empresa_id = p_empresa),
         (select max(criado_em) from public.comandos_recibos where empresa_id = p_empresa),
         (select count(*) from public.comandos_recibos_envios where empresa_id = p_empresa and estado = 'pendente'),
         (select count(*) from public.comandos_recibos_envios where empresa_id = p_empresa and estado = 'enviando'),
         (select count(*) from public.comandos_recibos_envios where empresa_id = p_empresa and estado <> 'aceito' and ultimo_erro is not null),
         (select coalesce(max(tentativas), 0) from public.comandos_recibos_envios where empresa_id = p_empresa and estado <> 'aceito'),
         (select max(aceito_em) from public.comandos_recibos_envios where empresa_id = p_empresa and estado = 'aceito'),
         (select count(*) from public.comandos_recibos r where r.empresa_id = p_empresa
            and not exists (select 1 from public.comandos_recibos_envios e where e.recibo_id = r.id and e.estado = 'aceito')),
         (select count(*) from public.comandos_recibos r where r.empresa_id = p_empresa
            and not exists (select 1 from public.comandos_recibos_confirmacoes c where c.recibo_id = r.id)),
         (select coalesce(max(numero), 0) - count(*) from public.comandos_recibos where empresa_id = p_empresa)
$f$;

-- ── Acesso: tabelas só leitura para o backend; escrita SÓ pelas funções ───────────────────────────────────────
do $$ declare t text; begin
  foreach t in array array['comandos_recibos_envios','comandos_recibos_confirmacoes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
end $$;
revoke execute on function public.tmp10_cmd_envio_regras(), public.tmp10_cmd_limpar_erro(text),
  public.tmp10_cmd_testemunha_emitir(uuid, text[]), public.tmp10_cmd_testemunha_pegar(text, integer, integer),
  public.tmp10_cmd_testemunha_resultado(bigint, text, text, boolean, text, text), public.tmp10_cmd_testemunha_confirmar(uuid, integer, text, uuid),
  public.tmp10_cmd_testemunha_situacao(uuid) from public, anon, authenticated;
grant execute on function public.tmp10_cmd_testemunha_emitir(uuid, text[]), public.tmp10_cmd_testemunha_pegar(text, integer, integer),
  public.tmp10_cmd_testemunha_resultado(bigint, text, text, boolean, text, text), public.tmp10_cmd_testemunha_confirmar(uuid, integer, text, uuid),
  public.tmp10_cmd_testemunha_situacao(uuid) to service_role;
-- a emissão "solta" (sem fila) deixa de ser chamável pelo backend: recibo só nasce junto com a sua fila
revoke execute on function public.tmp10_cmd_emitir_recibo(uuid) from service_role;
commit;
