/* ============================================================================================================
   TMP10 - ETAPA 0.11 - SQL 49 - landing_config: SO A LEITURA PUBLICA DO WHATSAPP. UMA transacao: tudo ou nada.
   NAO EXECUTAR sem autorizacao. Para desfazer: 49-landing-config-reverter.sql

   ESTADO REAL DE PARTIDA (SQL 48 R3, 13/12): RLS ligado e NENHUMA politica. anon e authenticated com SELECT, INSERT,
   UPDATE, DELETE, TRUNCATE e TRIGGER. Concedente: postgres. Linhas: whatsapp_numero + 4 de Pix.

   O QUE FAZ (so permissoes e UMA politica. NAO altera nem apaga nenhuma linha. NAO toca em outra tabela):
     1) Pre-condicoes: a tabela existe, tem as colunas chave e valor, o RLS esta LIGADO, nao ha politica nenhuma e
        anon/authenticated NAO repassaram permissoes a terceiros (sem CASCADE). Qualquer surpresa: ABORTA.
     2) Foto exata ANTES em tmp10_backup.etapa012_landing_*: toda permissao de anon, authenticated e PUBLIC na TABELA
        e em CADA COLUNA (privilegio, grant option, concedente) e as politicas. A foto original nunca e sobrescrita.
     3) Retira TUDO de anon, authenticated e PUBLIC, na tabela e coluna por coluna, uma permissao por vez, cada uma
        como o seu CONCEDENTE (assumindo o papel dele quando o USUARIO DA CONEXAO (session_user) pode fazer SET ROLE - opcao SET no 16+).
     4) Concede a anon SO: SELECT nas colunas chave e valor (o site le "chave=eq.whatsapp_numero&select=valor").
        authenticated fica SEM nada: ninguem usa a tabela com sessao (o Super Admin usa o backend, chave de servico).
     5) Cria a politica landing_config_leitura_publica_whatsapp: SELECT para anon, so a linha chave = whatsapp_numero.
        As linhas de Pix continuam invisiveis para o navegador.
     6) CONFERE: (a) as permissoes de anon/authenticated/PUBLIC na tabela e nas colunas sao EXATAMENTE as esperadas
        (nem uma a mais), (b) o acesso EFETIVO de SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER e REFERENCES,
        (c) a unica politica e a nova, (d) TESTE REAL como anon dentro da transacao: le so o WhatsApp, nao le Pix, nao
        grava, nao apaga. Se QUALQUER coisa sair do esperado: ABORTA e nada muda.
   Formato: so comentarios de bloco (funciona mesmo colado sem quebras de linha). O ultimo resultado e uma tabela.
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';

/* 1) Pre-condicoes */
do $$
declare v_t regclass := to_regclass('public.landing_config'); v_pol text; v_dep text;
begin
  if v_t is null then raise exception 'ABORTADO (nada mudou): public.landing_config nao existe.'; end if;
  if (select count(*) from pg_attribute where attrelid = v_t and attname in ('chave', 'valor') and attnum > 0 and not attisdropped) <> 2 then
    raise exception 'ABORTADO (nada mudou): landing_config precisa das colunas chave e valor.';
  end if;
  if not (select relrowsecurity from pg_class where oid = v_t) then
    raise exception 'ABORTADO (nada mudou): o RLS de landing_config esta DESLIGADO. Com ele desligado a leitura publica exporia o Pix.';
  end if;
  select string_agg(policyname, ', ') into v_pol from pg_policies where schemaname = 'public' and tablename = 'landing_config' and policyname <> 'landing_config_leitura_publica_whatsapp';
  if v_pol is not null then raise exception 'ABORTADO (nada mudou): landing_config tem politica(s) nao prevista(s): %', v_pol; end if;
  select string_agg(x, ' | ') into v_dep from (
    select 'tabela ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor) as x
      from pg_class c cross join lateral aclexplode(c.relacl) a where c.oid = v_t and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
    union all
    select 'coluna ' || at.attname || ' ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor)
      from pg_attribute at cross join lateral aclexplode(at.attacl) a where at.attrelid = v_t and at.attnum > 0 and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')) d;
  if v_dep is not null then
    raise exception 'ABORTADO (nada mudou): anon/authenticated repassaram permissoes de landing_config a outros papeis (retirar exigiria CASCADE): %', v_dep;
  end if;
  /* o teste real do passo 6 precisa agir como anon */
  if not (select rolsuper from pg_roles where rolname = session_user)
     and not (case when current_setting('server_version_num')::int >= 160000 then pg_has_role(session_user, 'anon', 'SET') else pg_has_role(session_user, 'anon', 'MEMBER') end) then
    raise exception 'ABORTADO (nada mudou): o usuario da conexao (%) nao pode assumir o papel anon para o teste final.', session_user;
  end if;
end $$;

/* 2) Foto ANTES (so na primeira execucao) */
create schema if not exists tmp10_backup;
revoke all on schema tmp10_backup from public, anon, authenticated;
create table if not exists tmp10_backup.etapa012_landing_privilegios (tipo text not null, coluna text, papel text not null,
  privilegio text not null, com_grant boolean not null, concedente text not null);
create table if not exists tmp10_backup.etapa012_landing_politicas (nome text not null, permissiva text, comando text, papeis text[], usando text, checando text);
create table if not exists tmp10_backup.etapa012_landing_marcas (chave text primary key, valor text, em timestamptz default now());
alter table tmp10_backup.etapa012_landing_privilegios enable row level security;
alter table tmp10_backup.etapa012_landing_politicas enable row level security;
alter table tmp10_backup.etapa012_landing_marcas enable row level security;
revoke all on tmp10_backup.etapa012_landing_privilegios, tmp10_backup.etapa012_landing_politicas, tmp10_backup.etapa012_landing_marcas
  from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from tmp10_backup.etapa012_landing_marcas where chave = 'foto') then
    raise notice 'Foto anterior ja existe (de %): mantida. Esta execucao so confirma a correcao.', (select valor from tmp10_backup.etapa012_landing_marcas where chave = 'foto');
    return;
  end if;
  insert into tmp10_backup.etapa012_landing_privilegios (tipo, coluna, papel, privilegio, com_grant, concedente)
  select 'tabela', null, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_get_userbyid(a.grantor)
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid = 'public.landing_config'::regclass and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'));
  insert into tmp10_backup.etapa012_landing_privilegios (tipo, coluna, papel, privilegio, com_grant, concedente)
  select 'coluna', at.attname, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_get_userbyid(a.grantor)
  from pg_attribute at cross join lateral aclexplode(at.attacl) a
  where at.attrelid = 'public.landing_config'::regclass and at.attnum > 0 and not at.attisdropped and at.attacl is not null
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'));
  insert into tmp10_backup.etapa012_landing_politicas (nome, permissiva, comando, papeis, usando, checando)
  select policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'landing_config';
  insert into tmp10_backup.etapa012_landing_marcas (chave, valor) values ('foto', now()::text);
end $$;

/* 3) Ferramenta temporaria (some no fim da sessao): pode o executor agir como o concedente? (opcao SET no 16+) */
create or replace function pg_temp.tmp10_pode_assumir(p_papel oid) returns boolean language plpgsql as $f$
begin
  /* o PostgreSQL confere SET ROLE pelo SESSION_USER (usuario da conexao), nao pelo current_user */
  if (select rolsuper from pg_roles where rolname = session_user) then return true; end if;
  if current_setting('server_version_num')::int >= 160000 then return pg_has_role(session_user, p_papel, 'SET'); end if;
  return pg_has_role(session_user, p_papel, 'MEMBER');
end $f$;

/* retira TODAS as permissoes de um papel em landing_config: tabela e cada coluna, cada uma como o seu concedente */
create or replace function pg_temp.tmp10_zerar_landing(p_papel text) returns void language plpgsql as $f$
declare
  r record; v_eu text := current_user; v_cmd text;
  v_alvo text := case when p_papel = 'PUBLIC' then 'public' else quote_ident(p_papel) end;
  v_oid oid := case when p_papel = 'PUBLIC' then 0 else (select oid from pg_roles where rolname = p_papel) end;
begin
  for r in
    select null::name as coluna, a.privilege_type as priv, a.grantor from pg_class c cross join lateral aclexplode(c.relacl) a
     where c.oid = 'public.landing_config'::regclass and a.grantee = v_oid
    union all
    select at.attname, a.privilege_type, a.grantor from pg_attribute at cross join lateral aclexplode(at.attacl) a
     where at.attrelid = 'public.landing_config'::regclass and at.attnum > 0 and not at.attisdropped and a.grantee = v_oid
  loop
    v_cmd := case when r.coluna is null then format('revoke %s on table public.landing_config from %s restrict', r.priv, v_alvo)
                  else format('revoke %s (%I) on table public.landing_config from %s restrict', r.priv, r.coluna, v_alvo) end;
    if pg_get_userbyid(r.grantor) <> v_eu and pg_temp.tmp10_pode_assumir(r.grantor) then
      execute format('set local role %I', pg_get_userbyid(r.grantor)); execute v_cmd; execute format('set local role %I', v_eu);
    else
      execute v_cmd;   /* concedida por mim (ou sem como assumir o concedente: a conferencia do passo 6 aborta) */
    end if;
  end loop;
end $f$;

/* estado atual das permissoes do navegador em landing_config, no formato da foto (com concedente) */
create or replace function pg_temp.tmp10_estado_landing() returns setof text language sql as $f$
  select 'tabela||' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid = 'public.landing_config'::regclass and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  union all
  select 'coluna|' || at.attname || '|' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_attribute at cross join lateral aclexplode(at.attacl) a
  where at.attrelid = 'public.landing_config'::regclass and at.attnum > 0 and not at.attisdropped and at.attacl is not null
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
$f$;

/* 4) e 5) Retira tudo, concede so o necessario e cria a politica */
select pg_temp.tmp10_zerar_landing('anon');
select pg_temp.tmp10_zerar_landing('authenticated');
select pg_temp.tmp10_zerar_landing('PUBLIC');
grant select (chave, valor) on table public.landing_config to anon;
drop policy if exists landing_config_leitura_publica_whatsapp on public.landing_config;
create policy landing_config_leitura_publica_whatsapp on public.landing_config
  as permissive for select to anon using (chave = 'whatsapp_numero');

/* 6) Conferencias: qualquer desvio ABORTA a transacao inteira */
do $$
declare
  v_t regclass := 'public.landing_config'::regclass; v_eu text := current_user;
  v_esperado text[]; v_atual text[]; v_falha text := ''; v_n int; v_c record; v_ok boolean; v_conc text;
begin
  /* (a) permissoes exatas: so SELECT de anon em chave e valor, sem grant option. Concedente esperado: quem executa
     ou, se quem executa e o dono ou superusuario, o DONO da tabela (o PostgreSQL registra assim o GRANT do superusuario) */
  v_conc := case when (select rolsuper from pg_roles where rolname = v_eu) or (select relowner from pg_class where oid = v_t) = (select oid from pg_roles where rolname = v_eu)
                 then (select pg_get_userbyid(relowner) from pg_class where oid = v_t) else v_eu end;
  v_esperado := array['coluna|chave|anon|SELECT|false|' || v_conc, 'coluna|valor|anon|SELECT|false|' || v_conc];
  select array_agg(x order by x) into v_atual from pg_temp.tmp10_estado_landing() as e(x);
  if v_atual is distinct from (select array_agg(x order by x) from unnest(v_esperado) x) then
    v_falha := v_falha || ' | permissoes diferentes do esperado: ' || coalesce(array_to_string(v_atual, ', '), 'nenhuma');
  end if;

  /* (b) acesso EFETIVO, papel por papel e coluna por coluna */
  for v_c in select attname from pg_attribute where attrelid = v_t and attnum > 0 and not attisdropped loop
    if has_column_privilege('anon', v_t, v_c.attname, 'SELECT') <> (v_c.attname in ('chave', 'valor')) then
      v_falha := v_falha || ' | anon SELECT inesperado em ' || v_c.attname;
    end if;
    if has_column_privilege('anon', v_t, v_c.attname, 'INSERT') or has_column_privilege('anon', v_t, v_c.attname, 'UPDATE') or has_column_privilege('anon', v_t, v_c.attname, 'REFERENCES') then
      v_falha := v_falha || ' | anon grava/referencia ' || v_c.attname;
    end if;
    if has_column_privilege('authenticated', v_t, v_c.attname, 'SELECT') or has_column_privilege('authenticated', v_t, v_c.attname, 'INSERT')
       or has_column_privilege('authenticated', v_t, v_c.attname, 'UPDATE') or has_column_privilege('authenticated', v_t, v_c.attname, 'REFERENCES') then
      v_falha := v_falha || ' | authenticated ainda tem acesso a ' || v_c.attname;
    end if;
  end loop;
  if has_table_privilege('anon', v_t, 'DELETE') or has_table_privilege('anon', v_t, 'TRUNCATE') or has_table_privilege('anon', v_t, 'TRIGGER') then
    v_falha := v_falha || ' | anon ainda tem DELETE/TRUNCATE/TRIGGER';
  end if;
  if has_table_privilege('authenticated', v_t, 'DELETE') or has_table_privilege('authenticated', v_t, 'TRUNCATE') or has_table_privilege('authenticated', v_t, 'TRIGGER') then
    v_falha := v_falha || ' | authenticated ainda tem DELETE/TRUNCATE/TRIGGER';
  end if;

  /* (c) politicas: exatamente a nova */
  select count(*) into v_n from pg_policies where schemaname = 'public' and tablename = 'landing_config';
  if v_n <> 1 or not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'landing_config'
        and policyname = 'landing_config_leitura_publica_whatsapp' and cmd = 'SELECT' and roles = array['anon']::name[] and with_check is null) then
    v_falha := v_falha || ' | politicas diferentes do esperado';
  end if;
  if not (select relrowsecurity from pg_class where oid = v_t) then v_falha := v_falha || ' | RLS desligado'; end if;

  /* (d) TESTE REAL como anon, dentro desta transacao */
  execute 'set local role anon';
  select count(*) into v_n from public.landing_config where chave <> 'whatsapp_numero';
  if v_n <> 0 then v_falha := v_falha || ' | anon le ' || v_n || ' linha(s) que nao sao o WhatsApp'; end if;
  select count(*) into v_n from public.landing_config where chave = 'whatsapp_numero';
  if v_n = 0 then raise notice 'Aviso: anon nao ve nenhuma linha whatsapp_numero (a linha existe?). O site usara o numero fixo no codigo.'; end if;
  begin
    update public.landing_config set valor = valor where chave = 'whatsapp_numero';
    v_falha := v_falha || ' | anon conseguiu UPDATE';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.landing_config where false;
    v_falha := v_falha || ' | anon conseguiu DELETE';
  exception when insufficient_privilege then null;
  end;
  begin
    execute 'truncate public.landing_config';
    v_falha := v_falha || ' | anon conseguiu TRUNCATE';
  exception when insufficient_privilege then null;
  end;
  execute format('set local role %I', v_eu);

  if v_falha <> '' then
    raise exception 'ABORTADO (nada mudou): a conferencia do 49 falhou:%', v_falha;
  end if;
end $$;

commit;

/* Resultado (ultimo resultado = o que o SQL Editor mostra) */
select 'permissao' as tipo, x as detalhe from pg_temp.tmp10_estado_landing() as e(x)
union all select 'politica', policyname || ' ' || cmd || ' ' || array_to_string(roles, '/') || ' using=' || coalesce(qual, '-') from pg_policies where schemaname = 'public' and tablename = 'landing_config'
union all select 'foto', count(*)::text || ' permissao(oes) e ' || (select count(*) from tmp10_backup.etapa012_landing_politicas) || ' politica(s) guardadas para o reverter' from tmp10_backup.etapa012_landing_privilegios
union all select 'status', '49 APLICADO: anon le so o WhatsApp (colunas chave e valor), authenticated sem acesso, nenhuma gravacao do navegador';
