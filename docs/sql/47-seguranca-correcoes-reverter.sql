/* ============================================================================================================ */
/* TMP10 — ETAPA 0.11 — REVERTE o 47: devolve EXATAMENTE as permissões (de tabela E de coluna, com grant option) e a */
/* política que existiam antes dele, e o NOT NULL de metas, se o 47 o aplicou. */
/* ATENÇÃO À NUMERAÇÃO: 40 a 45 são da Etapa 1 (TMP10-Etapa1/sql — Central e Testemunha). Estes são 46, 46b e 47. */
/* ============================================================================================================ */
/* Usa a foto gravada pelo 47 em tmp10_backup.etapa011_* (sem foto = aborta sem mudar nada). */
/* Sem CASCADE (Revisão 2): tudo com RESTRICT; concessões dependentes → aborta. O concedente ORIGINAL é obrigatório: se */
/* não der para conceder como ele, aborta (nunca concede "como outro"). A conferência final compara também o concedente. */
/* Ordem: 1) retira TUDO o que anon/authenticated/PUBLIC têm hoje nas 3 tabelas (tabela e coluna, inclusive o que foi */
/* concedido por outro papel) e nas p13_*; 2) confere que zerou; 3) devolve a foto (com grant option; com o concedente */
/* original quando quem executa pode assumi-lo); 4) CONFERE que ficou idêntico à foto — se não, ABORTA (nada muda). */
/* Não mexe em dados, tokens, contas, cofre nem OAuth. UMA transação: tudo ou nada. */
/* Depois de reverter, a foto é apagada (um novo 47 tira uma foto nova). */
/* ============================================================================================================ */
begin;
set local lock_timeout = '10s';

do $$
begin
  if to_regclass('tmp10_backup.etapa011_marcas') is null or not exists (select 1 from tmp10_backup.etapa011_marcas where chave = 'foto') then
    raise exception 'REVERSÃO RECUSADA (nada mudou): não existe a foto de antes do 47 (tmp10_backup.etapa011_*).';
  end if;
end $$;

/* Pode quem executa assumir (SET ROLE) o papel p_papel? O PostgreSQL confere isso pelo SESSION_USER (o usuário da */
/* conexão), não pelo current_user: superusuário pode tudo; no 16+ exige a opção SET (direta ou em cadeia); antes, ser membro. */
create or replace function pg_temp.tmp10_pode_assumir(p_papel oid) returns boolean language plpgsql as $f$
begin
  if (select rolsuper from pg_roles where rolname = session_user) then return true; end if;
  if current_setting('server_version_num')::int >= 160000 then return pg_has_role(session_user, p_papel, 'SET'); end if;
  return pg_has_role(session_user, p_papel, 'MEMBER');
end $f$;

/* ferramenta temporária: retira de um papel TODAS as permissões numa tabela (tabela + coluna, qualquer concedente) */
create or replace function pg_temp.tmp10_zerar(p_tabela regclass, p_papel text) returns void language plpgsql as $f$
declare
  r record; v_eu text := current_user;
  v_alvo text := case when p_papel = 'PUBLIC' then 'public' else quote_ident(p_papel) end;
  v_oid oid := case when p_papel = 'PUBLIC' then 0 else (select oid from pg_roles where rolname = p_papel) end;
  v_cmd text;
begin
  for r in
    select null::name as coluna, a.privilege_type as priv, a.grantor from pg_class c cross join lateral aclexplode(c.relacl) a where c.oid = p_tabela and a.grantee = v_oid
    union all
    select at.attname, a.privilege_type, a.grantor from pg_attribute at cross join lateral aclexplode(at.attacl) a
     where at.attrelid = p_tabela and at.attnum > 0 and not at.attisdropped and a.grantee = v_oid
  loop
    v_cmd := case when r.coluna is null then format('revoke %s on table %s from %s restrict', r.priv, p_tabela, v_alvo)
                  else format('revoke %s (%I) on table %s from %s restrict', r.priv, r.coluna, p_tabela, v_alvo) end;
    if pg_get_userbyid(r.grantor) <> v_eu and pg_temp.tmp10_pode_assumir(r.grantor) then
      execute format('set local role %I', pg_get_userbyid(r.grantor)); execute v_cmd; execute format('set local role %I', v_eu);
    else
      execute v_cmd;
    end if;
  end loop;
end $f$;

/* fotografia do estado ATUAL no mesmo formato da foto (COM o concedente), para comparar */
create or replace function pg_temp.tmp10_estado() returns setof text language sql as $f$
  select c.oid::regclass::text || '|tabela||' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  union all
  select at.attrelid::regclass::text || '|coluna|' || at.attname || '|' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_attribute at cross join lateral aclexplode(at.attacl) a
  where at.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and at.attnum > 0 and at.attacl is not null
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  union all
  select p.oid::regprocedure::text || '|funcao||' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where n.nspname = 'public' and p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
$f$;

/* sem CASCADE: se anon/authenticated repassaram permissões a outros papéis, aborta antes de mexer */
do $$
declare v_dep text;
begin
  select string_agg(x, '; ') into v_dep from (
    select c.relname || ': ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor) as x
    from pg_class c cross join lateral aclexplode(c.relacl) a
    where c.oid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
    union all
    select at.attrelid::regclass || '.' || at.attname || ': ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor)
    from pg_attribute at cross join lateral aclexplode(at.attacl) a
    where at.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and at.attnum > 0 and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')) d;
  if v_dep is not null then
    raise exception 'REVERSÃO ABORTADA (nada mudou): anon/authenticated repassaram permissões a outros papéis depois do 47: %', v_dep;
  end if;
end $$;

do $$
declare r record; f regprocedure; v_papel text; v_eu text := current_user; v_dest text; v_cmd text; v_faltam text; v_sobram text;
begin
  /* 1) retira tudo o que o navegador tem hoje */
  foreach v_papel in array array['anon', 'authenticated', 'PUBLIC'] loop
    perform pg_temp.tmp10_zerar('public.metas_financeiras', v_papel);
    perform pg_temp.tmp10_zerar('public.users', v_papel);
    perform pg_temp.tmp10_zerar('public.empresas', v_papel);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;

  /* 2) conferência: zerou mesmo? */
  if exists (select 1 from pg_temp.tmp10_estado()) then
    raise exception 'REVERSÃO ABORTADA (nada mudou): não consegui retirar todas as permissões atuais: %', (select string_agg(e.x, '; ') from pg_temp.tmp10_estado() as e(x));
  end if;

  /* 3) devolve a foto (com grant option; com o concedente original quando possível) */
  for r in select * from tmp10_backup.etapa011_privilegios loop
    v_dest := case when r.papel = 'PUBLIC' then 'public' else quote_ident(r.papel) end;
    v_cmd := case r.tipo
      when 'tabela' then format('grant %s on table %s to %s', r.privilegio, r.objeto, v_dest)
      when 'coluna' then format('grant %s (%I) on table %s to %s', r.privilegio, r.coluna, r.objeto, v_dest)
      when 'funcao' then case when to_regprocedure(r.objeto) is not null then format('grant %s on function %s to %s', r.privilegio, r.objeto, v_dest) end
    end || case when r.com_grant then ' with grant option' else '' end;
    continue when v_cmd is null;
    /* o concedente ORIGINAL é obrigatório: sem conseguir conceder como ele, a reversão ABORTA (nunca concede "como outro") */
    if r.concedente is null or r.concedente = v_eu then
      execute v_cmd;
    elsif exists (select 1 from pg_roles where rolname = r.concedente) and pg_temp.tmp10_pode_assumir((select oid from pg_roles where rolname = r.concedente)) then
      execute format('set local role %I', r.concedente);
      execute v_cmd;   /* se o concedente original não tiver mais direito, o PostgreSQL recusa e a reversão inteira aborta */
      execute format('set local role %I', v_eu);
    else
      raise exception 'REVERSÃO ABORTADA (nada mudou): não consigo conceder como o concedente original % (% em %). Me envie esta mensagem.', r.concedente, r.privilegio, r.objeto || coalesce('.' || r.coluna, '');
    end if;
  end loop;

  /* 4) política de metas: remove a do 47 e recria a(s) de antes */
  execute 'drop policy if exists metas_financeiras_leitura_da_empresa on public.metas_financeiras';
  for r in select * from tmp10_backup.etapa011_politicas where tabela = 'metas_financeiras' loop
    execute format('drop policy if exists %I on public.metas_financeiras', r.nome);
    execute format('create policy %I on public.metas_financeiras as %s for %s to %s%s%s',
      r.nome, r.permissiva, r.comando, array_to_string(array(select quote_ident(x) from unnest(r.papeis) x), ', '),
      case when r.usando is not null then ' using (' || r.usando || ')' else '' end,
      case when r.checando is not null then ' with check (' || r.checando || ')' else '' end);
  end loop;

  /* 5) empresa_id de metas volta a aceitar vazio, se era assim antes e o 47 tornou obrigatório */
  if (select valor from tmp10_backup.etapa011_marcas where chave = 'metas_not_null_aplicado') = 'sim'
     and coalesce((select valor from tmp10_backup.etapa011_marcas where chave = 'metas_empresa_id_era_not_null'), 'false') = 'false' then
    execute 'alter table public.metas_financeiras alter column empresa_id drop not null';
  end if;

  /* 6) CONFERÊNCIA FINAL: estado atual == foto (tabela, coluna, papel, privilégio, grant option E CONCEDENTE) e políticas == foto */
  select string_agg(x, '; ') into v_faltam from (
    select objeto || '|' || tipo || '|' || coalesce(coluna, '') || '|' || papel || '|' || privilegio || '|' || com_grant || '|' || coalesce(concedente, '?') as x from tmp10_backup.etapa011_privilegios
    where tipo <> 'funcao' or to_regprocedure(objeto) is not null
    except select e.x from pg_temp.tmp10_estado() as e(x)) s;
  select string_agg(x, '; ') into v_sobram from (
    select e.x from pg_temp.tmp10_estado() as e(x)
    except select objeto || '|' || tipo || '|' || coalesce(coluna, '') || '|' || papel || '|' || privilegio || '|' || com_grant || '|' || coalesce(concedente, '?') from tmp10_backup.etapa011_privilegios) s;
  if v_faltam is not null or v_sobram is not null then
    raise exception 'REVERSÃO ABORTADA (nada mudou): o resultado não ficou idêntico à foto. Faltam: % | Sobram: %', coalesce(v_faltam, '-'), coalesce(v_sobram, '-');
  end if;
  if exists (select nome, permissiva, comando, papeis, usando, checando from tmp10_backup.etapa011_politicas
             except select policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras')
     or exists (select policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras'
             except select nome, permissiva, comando, papeis, usando, checando from tmp10_backup.etapa011_politicas) then
    raise exception 'REVERSÃO ABORTADA (nada mudou): as políticas de metas_financeiras não ficaram idênticas à foto.';
  end if;

  /* 7) apaga a foto (o próximo 47 tira outra) */
  delete from tmp10_backup.etapa011_privilegios;
  delete from tmp10_backup.etapa011_politicas;
  delete from tmp10_backup.etapa011_marcas;
end $$;

commit;

select 'reversão do 47 concluída e conferida (idêntica à foto) — rode o 46 para conferir' as resultado;
