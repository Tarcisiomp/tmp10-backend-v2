/* ============================================================================================================
   TMP10 - ETAPA 0.11 - REVERTE o SQL 49: devolve EXATAMENTE as permissoes de anon, authenticated e PUBLIC em
   landing_config (tabela E colunas, com grant option e o CONCEDENTE original) e as politicas que existiam antes.
   Usa a foto gravada pelo 49 em tmp10_backup.etapa012_landing_* (sem foto = recusa sem mudar nada).
   Ordem: 1) pre-condicoes  2) retira tudo o que o navegador tem hoje (tabela e coluna, como cada concedente) e a
   politica do 49  3) confere que zerou  4) devolve a foto, SEMPRE como o concedente original (se nao der: aborta,
   nunca concede "como outro")  5) recria as politicas da foto  6) CONFERE que ficou identico a foto (permissoes com
   concedente e politicas) - se nao, ABORTA  7) apaga a foto.
   NAO altera nem apaga nenhuma linha. UMA transacao: tudo ou nada. So comentarios de bloco.
   ============================================================================================================ */
begin;
set local lock_timeout = '10s';

do $$
declare v_dep text;
begin
  if to_regclass('tmp10_backup.etapa012_landing_marcas') is null or not exists (select 1 from tmp10_backup.etapa012_landing_marcas where chave = 'foto') then
    raise exception 'REVERSAO RECUSADA (nada mudou): nao existe a foto de antes do 49 (tmp10_backup.etapa012_landing_*).';
  end if;
  if to_regclass('public.landing_config') is null then raise exception 'REVERSAO RECUSADA (nada mudou): public.landing_config nao existe.'; end if;
  select string_agg(x, ' | ') into v_dep from (
    select 'tabela ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor) as x
      from pg_class c cross join lateral aclexplode(c.relacl) a where c.oid = 'public.landing_config'::regclass and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
    union all
    select 'coluna ' || at.attname || ' ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor)
      from pg_attribute at cross join lateral aclexplode(at.attacl) a where at.attrelid = 'public.landing_config'::regclass and at.attnum > 0 and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')) d;
  if v_dep is not null then
    raise exception 'REVERSAO ABORTADA (nada mudou): anon/authenticated repassaram permissoes de landing_config depois do 49: %', v_dep;
  end if;
end $$;

create or replace function pg_temp.tmp10_pode_assumir(p_papel oid) returns boolean language plpgsql as $f$
begin
  /* o PostgreSQL confere SET ROLE pelo SESSION_USER (usuario da conexao), nao pelo current_user */
  if (select rolsuper from pg_roles where rolname = session_user) then return true; end if;
  if current_setting('server_version_num')::int >= 160000 then return pg_has_role(session_user, p_papel, 'SET'); end if;
  return pg_has_role(session_user, p_papel, 'MEMBER');
end $f$;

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
      execute v_cmd;
    end if;
  end loop;
end $f$;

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

do $$
declare r record; v_eu text := current_user; v_dest text; v_cmd text; v_faltam text; v_sobram text; v_papel text;
begin
  /* 2) retira tudo o que o navegador tem hoje e a politica do 49 */
  foreach v_papel in array array['anon', 'authenticated', 'PUBLIC'] loop
    perform pg_temp.tmp10_zerar_landing(v_papel);
  end loop;
  execute 'drop policy if exists landing_config_leitura_publica_whatsapp on public.landing_config';

  /* 3) zerou? */
  if exists (select 1 from pg_temp.tmp10_estado_landing()) then
    raise exception 'REVERSAO ABORTADA (nada mudou): nao consegui retirar todas as permissoes atuais: %', (select string_agg(e.x, ' , ') from pg_temp.tmp10_estado_landing() as e(x));
  end if;

  /* 4) devolve a foto, sempre como o concedente original */
  for r in select * from tmp10_backup.etapa012_landing_privilegios order by tipo desc, coluna, papel, privilegio loop
    v_dest := case when r.papel = 'PUBLIC' then 'public' else quote_ident(r.papel) end;
    v_cmd := case r.tipo
               when 'tabela' then format('grant %s on table public.landing_config to %s', r.privilegio, v_dest)
               else format('grant %s (%I) on table public.landing_config to %s', r.privilegio, r.coluna, v_dest) end
             || case when r.com_grant then ' with grant option' else '' end;
    if r.concedente = v_eu then
      execute v_cmd;
    elsif exists (select 1 from pg_roles where rolname = r.concedente) and pg_temp.tmp10_pode_assumir((select oid from pg_roles where rolname = r.concedente)) then
      execute format('set local role %I', r.concedente); execute v_cmd; execute format('set local role %I', v_eu);
    else
      raise exception 'REVERSAO ABORTADA (nada mudou): nao consigo conceder como o concedente original % (% %).', r.concedente, r.privilegio, coalesce(r.coluna, 'tabela');
    end if;
  end loop;

  /* 5) politicas da foto (no estado real de 13/12 eram nenhuma) */
  for r in select * from tmp10_backup.etapa012_landing_politicas loop
    execute format('drop policy if exists %I on public.landing_config', r.nome);
    execute format('create policy %I on public.landing_config as %s for %s to %s%s%s',
      r.nome, r.permissiva, r.comando, array_to_string(array(select case when x = 'public' then 'public' else quote_ident(x) end from unnest(r.papeis) x), ', '),
      case when r.usando is not null then ' using (' || r.usando || ')' else '' end,
      case when r.checando is not null then ' with check (' || r.checando || ')' else '' end);
  end loop;

  /* 6) conferencia final: identico a foto (permissoes COM concedente e politicas) */
  select string_agg(x, ' , ') into v_faltam from (
    select tipo || '|' || coalesce(coluna, '') || '|' || papel || '|' || privilegio || '|' || com_grant || '|' || concedente as x from tmp10_backup.etapa012_landing_privilegios
    except select e.x from pg_temp.tmp10_estado_landing() as e(x)) s;
  select string_agg(x, ' , ') into v_sobram from (
    select e.x from pg_temp.tmp10_estado_landing() as e(x)
    except select tipo || '|' || coalesce(coluna, '') || '|' || papel || '|' || privilegio || '|' || com_grant || '|' || concedente from tmp10_backup.etapa012_landing_privilegios) s;
  if v_faltam is not null or v_sobram is not null then
    raise exception 'REVERSAO ABORTADA (nada mudou): nao ficou identico a foto. Faltam: % / Sobram: %', coalesce(v_faltam, '-'), coalesce(v_sobram, '-');
  end if;
  if exists (select nome, permissiva, comando, papeis, usando, checando from tmp10_backup.etapa012_landing_politicas
             except select policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'landing_config')
     or exists (select policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'landing_config'
             except select nome, permissiva, comando, papeis, usando, checando from tmp10_backup.etapa012_landing_politicas) then
    raise exception 'REVERSAO ABORTADA (nada mudou): as politicas de landing_config nao ficaram identicas a foto.';
  end if;

  /* 7) apaga a foto (um novo 49 tira outra) */
  delete from tmp10_backup.etapa012_landing_privilegios;
  delete from tmp10_backup.etapa012_landing_politicas;
  delete from tmp10_backup.etapa012_landing_marcas;
end $$;

commit;

select 'permissao' as tipo, x as detalhe from pg_temp.tmp10_estado_landing() as e(x)
union all select 'politica', policyname || ' ' || cmd from pg_policies where schemaname = 'public' and tablename = 'landing_config'
union all select 'status', '49 REVERTIDO: permissoes e politicas identicas a foto de antes do 49';
