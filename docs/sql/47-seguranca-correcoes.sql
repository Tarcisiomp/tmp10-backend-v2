/* ============================================================================================================ */
/* TMP10 — ETAPA 0.11 — CORREÇÕES DE SEGURANÇA (permissões do navegador). UMA transação: tudo ou nada. */
/* ATENÇÃO À NUMERAÇÃO: 40 a 45 são da Etapa 1 (TMP10-Etapa1/sql — Central e Testemunha). Estes são 46, 46b e 47. */
/* ============================================================================================================ */
/* PRÉ-REQUISITO: rodar o 46 e o 46b e me enviar os resultados ANTES. Este arquivo só deve ser executado com a sua */
/* autorização, depois dessa análise. */

/* O QUE FAZ (só PERMISSÕES e UMA política; NÃO apaga nem altera nenhum dado; NÃO toca em tokens, contas, cofre, OAuth): */
/* A) metas_financeiras (sem uso, 0 linhas): o navegador logado fica SÓ com leitura da própria empresa, e o vendedor */
/* externo não lê. anon e PUBLIC: nada (nem por coluna). empresa_id obrigatório (só se não houver linha sem empresa). */
/* B) funções p13_* (gatilhos): ninguém do navegador executa diretamente. Os gatilhos continuam funcionando. */
/* C) users: o navegador (anon, authenticated, PUBLIC) fica sem INSERT/UPDATE/DELETE — nem na tabela nem em coluna. */
/* O navegador logado lê todas as colunas MENOS password. A chave pública (anon) só perde a leitura se NÃO houver */
/* usuário ativo no login antigo (sem auth_id) — senão o login antigo dele pararia (ver relatório). */
/* D) empresas: o navegador logado só ALTERA as 13 colunas de configuração usadas pelo ERP (caixa e revenda) — nenhuma */
/* outra, nem por permissão de coluna. Sem INSERT/DELETE. A chave pública perde a escrita; a leitura sai junto com */
/* a de users (mesma condição do login antigo). */

/* SEM CASCADE (Revisão 2): todas as retiradas usam RESTRICT. Se anon/authenticated tiverem REPASSADO alguma permissão a */
/* outro papel (concessão dependente), o 47 aborta ANTES de mudar qualquer coisa — CASCADE derrubaria em silêncio */
/* permissões de terceiros que não estão na foto. */
/* COMO RETIRA (corrigido na Revisão 1): no PostgreSQL, um REVOKE só retira o que foi concedido por QUEM o executa. */
/* Permissão de COLUNA dada por OUTRO papel sobrevive ao REVOKE de tabela e ao REVOKE de coluna. Por isso o 47: */
/* 1) lê do catálogo cada permissão (de tabela E de coluna) do papel e a retira uma por uma; */
/* 2) se ela foi concedida por outro papel, retira ASSUMINDO esse papel — quando quem executa tem direito a isso; */
/* 3) no fim CONFERE o resultado EFETIVO (has_column_privilege / has_any_column_privilege). Se sobrar QUALQUER acesso */
/* proibido, ABORTA a transação inteira (nada muda) e diz qual permissão sobrou e quem a concedeu. */

/* SEGURANÇA DA OPERAÇÃO: foto exata ANTES (tabela, coluna, grant option, concedente, política, NOT NULL) em */
/* tmp10_backup.etapa011_*; trava de pré-condições; idempotente (a foto original nunca é sobrescrita). */
/* PARA DESFAZER: 47-seguranca-correcoes-reverter.sql */
/* ============================================================================================================ */
begin;
set local lock_timeout = '10s';

/* 0) Pré-condições */
do $$
declare v_pol text[]; v_dep text;
begin
  if to_regprocedure('tmp10_seg.minha_empresa_id()') is null or to_regprocedure('tmp10_seg.sou_vendedor_externo()') is null then
    raise exception 'ABORTADO (nada mudou): tmp10_seg.minha_empresa_id() e tmp10_seg.sou_vendedor_externo() precisam existir.';
  end if;
  if to_regclass('public.metas_financeiras') is null or to_regclass('public.users') is null or to_regclass('public.empresas') is null then
    raise exception 'ABORTADO (nada mudou): metas_financeiras, users e empresas precisam existir.';
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.users'::regclass and attname = 'password' and not attisdropped) then
    raise exception 'ABORTADO (nada mudou): users.password não existe — este arquivo foi feito para a estrutura atual.';
  end if;
  select array_agg(policyname order by policyname) into v_pol from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras';
  if v_pol is not null and not (v_pol <@ array['metas_financeiras_da_empresa', 'metas_financeiras_leitura_da_empresa']::text[]) then
    raise exception 'ABORTADO (nada mudou): metas_financeiras tem políticas não previstas: %', v_pol;
  end if;
  /* Concessões DEPENDENTES: se anon/authenticated repassaram (com grant option) alguma permissão destas tabelas ou das */
  /* p13_* a OUTRO papel, retirar exigiria CASCADE, que derrubaria em silêncio permissões de terceiros que não estão na */
  /* foto. Por isso o 47 usa RESTRICT e ABORTA aqui, antes de qualquer mudança, listando o que existe. Escopo: SÓ os objetos */
  /* que o 47 altera (mesmo escopo do item X02a do 46). Repasses em outros objetos (X02b) não bloqueiam e não são tocados. */
  select string_agg(x, '; ') into v_dep from (
    select c.relname || ': ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor) || ' a ' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as x
    from pg_class c cross join lateral aclexplode(c.relacl) a
    where c.oid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
    union all
    select at.attrelid::regclass || '.' || at.attname || ': ' || a.privilege_type || ' repassado por ' || pg_get_userbyid(a.grantor) || ' a ' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
    from pg_attribute at cross join lateral aclexplode(at.attacl) a
    where at.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and at.attnum > 0 and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
    union all
    select p.proname || ': EXECUTE repassado por ' || pg_get_userbyid(a.grantor) || ' a ' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join lateral aclexplode(p.proacl) a
    where n.nspname = 'public' and p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')) d;
  if v_dep is not null then
    raise exception 'ABORTADO (nada mudou): anon/authenticated repassaram permissões a outros papéis (retirar exigiria CASCADE e derrubaria permissões de terceiros que não estão na foto): %. Me envie esta mensagem.', v_dep;
  end if;
end $$;

/* 1) Foto ANTES (só na primeira execução) */
create schema if not exists tmp10_backup;
revoke all on schema tmp10_backup from public, anon, authenticated;
create table if not exists tmp10_backup.etapa011_privilegios (objeto text not null, tipo text not null, coluna text, papel text not null,
  privilegio text not null, com_grant boolean not null, concedente text);
create table if not exists tmp10_backup.etapa011_politicas (tabela text not null, nome text not null, permissiva text, comando text, papeis text[], usando text, checando text);
create table if not exists tmp10_backup.etapa011_marcas (chave text primary key, valor text, em timestamptz default now());
alter table tmp10_backup.etapa011_privilegios enable row level security;
alter table tmp10_backup.etapa011_politicas enable row level security;
alter table tmp10_backup.etapa011_marcas enable row level security;
revoke all on tmp10_backup.etapa011_privilegios, tmp10_backup.etapa011_politicas, tmp10_backup.etapa011_marcas from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from tmp10_backup.etapa011_marcas where chave = 'foto') then
    raise notice 'Foto anterior já existe (de %): mantida — esta execução só confirma as correções.', (select valor from tmp10_backup.etapa011_marcas where chave = 'foto');
    return;
  end if;
  insert into tmp10_backup.etapa011_privilegios (objeto, tipo, coluna, papel, privilegio, com_grant, concedente)
  select c.oid::regclass::text, 'tabela', null, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_get_userbyid(a.grantor)
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass)
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'));
  insert into tmp10_backup.etapa011_privilegios (objeto, tipo, coluna, papel, privilegio, com_grant, concedente)
  select at.attrelid::regclass::text, 'coluna', at.attname, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_get_userbyid(a.grantor)
  from pg_attribute at cross join lateral aclexplode(at.attacl) a
  where at.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and at.attnum > 0 and at.attacl is not null
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'));
  insert into tmp10_backup.etapa011_privilegios (objeto, tipo, coluna, papel, privilegio, com_grant, concedente)
  select p.oid::regprocedure::text, 'funcao', null, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_get_userbyid(a.grantor)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where n.nspname = 'public' and p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'));
  insert into tmp10_backup.etapa011_politicas (tabela, nome, permissiva, comando, papeis, usando, checando)
  select tablename, policyname, permissive, cmd, roles::text[], qual, with_check from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras';
  insert into tmp10_backup.etapa011_marcas (chave, valor) values
    ('foto', now()::text),
    ('metas_empresa_id_era_not_null', (select attnotnull::text from pg_attribute where attrelid = 'public.metas_financeiras'::regclass and attname = 'empresa_id'));
end $$;

/* 2) Ferramenta temporária (some no fim da sessão): retira de um papel, numa tabela, as permissões indicadas — de */
/* TABELA e de COLUNA —, uma por uma, inclusive as concedidas por outro papel (assumindo esse papel, se possível). */
/* Pode quem executa assumir (SET ROLE) o papel p_papel? O PostgreSQL confere isso pelo SESSION_USER (o usuário da */
/* conexão), não pelo current_user: superusuário pode tudo; no 16+ exige a opção SET (direta ou em cadeia); antes, ser membro. */
create or replace function pg_temp.tmp10_pode_assumir(p_papel oid) returns boolean language plpgsql as $f$
begin
  if (select rolsuper from pg_roles where rolname = session_user) then return true; end if;
  if current_setting('server_version_num')::int >= 160000 then return pg_has_role(session_user, p_papel, 'SET'); end if;
  return pg_has_role(session_user, p_papel, 'MEMBER');
end $f$;

create or replace function pg_temp.tmp10_retirar(p_tabela regclass, p_papel text, p_privs text[]) returns void language plpgsql as $f$
declare
  r record;
  v_eu text := current_user;
  v_alvo text := case when p_papel = 'PUBLIC' then 'public' else quote_ident(p_papel) end;
  v_oid oid := case when p_papel = 'PUBLIC' then 0 else (select oid from pg_roles where rolname = p_papel) end;
  v_cmd text;
begin
  for r in
    select null::name as coluna, a.privilege_type as priv, a.grantor from pg_class c cross join lateral aclexplode(c.relacl) a
     where c.oid = p_tabela and a.grantee = v_oid and a.privilege_type = any (p_privs)
    union all
    select at.attname, a.privilege_type, a.grantor from pg_attribute at cross join lateral aclexplode(at.attacl) a
     where at.attrelid = p_tabela and at.attnum > 0 and not at.attisdropped and a.grantee = v_oid and a.privilege_type = any (p_privs)
  loop
    v_cmd := case when r.coluna is null then format('revoke %s on table %s from %s restrict', r.priv, p_tabela, v_alvo)
                  else format('revoke %s (%I) on table %s from %s restrict', r.priv, r.coluna, p_tabela, v_alvo) end;
    if pg_get_userbyid(r.grantor) = v_eu or not pg_temp.tmp10_pode_assumir(r.grantor) then
      execute v_cmd;                                   /* concedida por mim/dono (ou sem como assumir o concedente: a conferência final decide) */
    else
      execute format('set local role %I', pg_get_userbyid(r.grantor));
      execute v_cmd;                                   /* concedida por outro papel: retira como ele */
      execute format('set local role %I', v_eu);
    end if;
  end loop;
end $f$;

/* A) metas_financeiras */
select pg_temp.tmp10_retirar('public.metas_financeiras', 'anon', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
select pg_temp.tmp10_retirar('public.metas_financeiras', 'PUBLIC', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
select pg_temp.tmp10_retirar('public.metas_financeiras', 'authenticated', array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
grant select on table public.metas_financeiras to authenticated;
drop policy if exists metas_financeiras_da_empresa on public.metas_financeiras;
drop policy if exists metas_financeiras_leitura_da_empresa on public.metas_financeiras;
create policy metas_financeiras_leitura_da_empresa on public.metas_financeiras
  for select to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));
do $$
begin
  if exists (select 1 from public.metas_financeiras where empresa_id is null) then
    raise notice 'metas_financeiras tem linha(s) sem empresa: empresa_id NÃO foi tornado obrigatório (nada apagado).';
    insert into tmp10_backup.etapa011_marcas (chave, valor) values ('metas_not_null_aplicado', 'nao') on conflict (chave) do update set valor = excluded.valor;
  else
    alter table public.metas_financeiras alter column empresa_id set not null;
    insert into tmp10_backup.etapa011_marcas (chave, valor) values ('metas_not_null_aplicado', 'sim') on conflict (chave) do nothing;
  end if;
end $$;

/* B) funções p13_* de gatilho: sem execução direta pelo navegador */
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

/* C) users */
do $$
declare v_cols text; v_legado int; v_lia boolean;
begin
  v_lia := has_any_column_privilege('authenticated', 'public.users'::regclass, 'SELECT');
  perform pg_temp.tmp10_retirar('public.users', 'authenticated', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
  perform pg_temp.tmp10_retirar('public.users', 'PUBLIC', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
  if v_lia then
    select string_agg(quote_ident(attname), ', ' order by attnum) into v_cols from pg_attribute
    where attrelid = 'public.users'::regclass and attnum > 0 and not attisdropped and attname <> 'password';
    execute format('grant select (%s) on table public.users to authenticated', v_cols);
  end if;
  select count(*) into v_legado from public.users where active and auth_id is null;
  if v_legado = 0 then
    perform pg_temp.tmp10_retirar('public.users', 'anon', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
    perform pg_temp.tmp10_retirar('public.empresas', 'anon', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
    insert into tmp10_backup.etapa011_marcas (chave, valor) values ('anon_leitura', 'retirada (0 usuários no login antigo)') on conflict (chave) do update set valor = excluded.valor;
  else
    perform pg_temp.tmp10_retirar('public.users', 'anon', array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
    raise notice 'ATENÇÃO: % usuário(s) ativo(s) ainda no login antigo — a LEITURA de users/empresas pela chave pública FOI MANTIDA (senão eles não entram). Migre esses usuários e rode este arquivo de novo.', v_legado;
    insert into tmp10_backup.etapa011_marcas (chave, valor) values ('anon_leitura', 'mantida (' || v_legado || ' no login antigo)') on conflict (chave) do update set valor = excluded.valor;
  end if;
end $$;

/* D) empresas */
do $$
declare v_cols text; v_alterava boolean;
begin
  v_alterava := has_any_column_privilege('authenticated', 'public.empresas'::regclass, 'UPDATE');
  perform pg_temp.tmp10_retirar('public.empresas', 'authenticated', array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
  perform pg_temp.tmp10_retirar('public.empresas', 'PUBLIC', array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
  perform pg_temp.tmp10_retirar('public.empresas', 'anon', array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']);
  select string_agg(quote_ident(attname), ', ' order by attname) into v_cols from pg_attribute
  where attrelid = 'public.empresas'::regclass and attnum > 0 and not attisdropped
    and attname in ('caixa_saldo_inicial', 'revenda_chave_pix_recebimento', 'revenda_custo_maquininha_parcelas', 'revenda_desconto_avista',
                    'revenda_logo_url', 'revenda_max_parcelas_cartao', 'revenda_percentual_nf', 'revenda_prazos_dias', 'revenda_taxas_cartao_parcela',
                    'revenda_tipo_chave_pix_recebimento', 'revenda_valor_minimo_parcela', 'revenda_valor_minimo_parcela_cartao', 'revenda_valor_minimo_pedido');
  if v_alterava and v_cols is not null then execute format('grant update (%s) on table public.empresas to authenticated', v_cols); end if;
end $$;

/* E) CONFERÊNCIA EFETIVA dentro da transação: sobrou acesso proibido? → ABORTA tudo (nada muda) */
do $$
declare v_erros text[] := '{}'; r record; v_anon_retirada boolean;
  v_13 text[] := array['caixa_saldo_inicial', 'revenda_chave_pix_recebimento', 'revenda_custo_maquininha_parcelas', 'revenda_desconto_avista',
                       'revenda_logo_url', 'revenda_max_parcelas_cartao', 'revenda_percentual_nf', 'revenda_prazos_dias', 'revenda_taxas_cartao_parcela',
                       'revenda_tipo_chave_pix_recebimento', 'revenda_valor_minimo_parcela', 'revenda_valor_minimo_parcela_cartao', 'revenda_valor_minimo_pedido'];
begin
  v_anon_retirada := (select valor from tmp10_backup.etapa011_marcas where chave = 'anon_leitura') like 'retirada%';
  /* has_*_privilege considera tabela + coluna + PUBLIC + papéis herdados = o acesso REAL do papel */
  for r in select unnest(array['anon', 'authenticated']) as papel loop
    if has_any_column_privilege(r.papel, 'public.users'::regclass, 'INSERT') then v_erros := v_erros || (r.papel || ': INSERT em users'); end if;
    if has_any_column_privilege(r.papel, 'public.users'::regclass, 'UPDATE') then v_erros := v_erros || (r.papel || ': UPDATE em users'); end if;
    if has_table_privilege(r.papel, 'public.users'::regclass, 'DELETE,TRUNCATE') then v_erros := v_erros || (r.papel || ': DELETE/TRUNCATE em users'); end if;
    if has_any_column_privilege(r.papel, 'public.empresas'::regclass, 'INSERT') then v_erros := v_erros || (r.papel || ': INSERT em empresas'); end if;
    if has_table_privilege(r.papel, 'public.empresas'::regclass, 'DELETE,TRUNCATE') then v_erros := v_erros || (r.papel || ': DELETE/TRUNCATE em empresas'); end if;
    if has_any_column_privilege(r.papel, 'public.metas_financeiras'::regclass, 'INSERT,UPDATE,REFERENCES') or has_table_privilege(r.papel, 'public.metas_financeiras'::regclass, 'DELETE,TRUNCATE,TRIGGER') then
      v_erros := v_erros || (r.papel || ': escrita em metas_financeiras'); end if;
  end loop;
  if has_column_privilege('authenticated', 'public.users'::regclass, 'password', 'SELECT') then v_erros := v_erros || 'authenticated: lê users.password'::text; end if;
  if has_any_column_privilege('anon', 'public.empresas'::regclass, 'UPDATE') then v_erros := v_erros || 'anon: UPDATE em empresas'::text; end if;
  for r in select attname from pg_attribute where attrelid = 'public.empresas'::regclass and attnum > 0 and not attisdropped and attname <> all (v_13)
             and has_column_privilege('authenticated', 'public.empresas'::regclass, attname, 'UPDATE') loop
    v_erros := v_erros || ('authenticated: UPDATE em empresas.' || r.attname);
  end loop;
  if has_any_column_privilege('anon', 'public.metas_financeiras'::regclass, 'SELECT') then v_erros := v_erros || 'anon: lê metas_financeiras'::text; end if;
  if v_anon_retirada and has_any_column_privilege('anon', 'public.users'::regclass, 'SELECT') then v_erros := v_erros || 'anon: ainda lê users'::text; end if;
  if v_anon_retirada and has_any_column_privilege('anon', 'public.empresas'::regclass, 'SELECT') then v_erros := v_erros || 'anon: ainda lê empresas'::text; end if;
  for r in select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'p13\_%'
             and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')) loop
    v_erros := v_erros || ('navegador executa ' || r.proname);
  end loop;
  if array_length(v_erros, 1) > 0 then
    raise exception 'ABORTADO (nada mudou): sobrou acesso proibido depois das retiradas: %. Concedentes que não consegui assumir: %. Me envie esta mensagem.',
      array_to_string(v_erros, '; '),
      coalesce((select string_agg(distinct pg_get_userbyid(a.grantor), ', ') from pg_attribute at cross join lateral aclexplode(at.attacl) a
                where at.attrelid in ('public.users'::regclass, 'public.empresas'::regclass, 'public.metas_financeiras'::regclass)
                  and pg_get_userbyid(a.grantor) <> current_user and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))), 'nenhum');
  end if;
end $$;

commit;

/* Conferência rápida (a completa é o 46 de novo). Considera permissões de tabela E de coluna. */
select 'metas: navegador só lê' as item, not has_any_column_privilege('authenticated', 'public.metas_financeiras', 'INSERT,UPDATE') and not has_table_privilege('authenticated', 'public.metas_financeiras', 'DELETE') as ok
union all select 'metas: anon sem nada (nem coluna)', not has_any_column_privilege('anon', 'public.metas_financeiras', 'SELECT,INSERT,UPDATE,REFERENCES')
union all select 'metas: política exclui vendedor externo', exists (select 1 from pg_policies where tablename = 'metas_financeiras' and qual ilike '%sou_vendedor_externo%')
union all select 'p13: navegador não executa', not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'p13\_%' and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')))
union all select 'users: navegador sem escrita (nem coluna)', not has_any_column_privilege('authenticated', 'public.users', 'INSERT,UPDATE') and not has_any_column_privilege('anon', 'public.users', 'INSERT,UPDATE') and not has_table_privilege('authenticated', 'public.users', 'DELETE')
union all select 'users: navegador logado não lê password', not has_column_privilege('authenticated', 'public.users', 'password', 'SELECT')
union all select 'empresas: navegador só altera as 13 colunas do ERP (status/plano/trial/vencimento/módulos só pelo backend)', not exists (select 1 from pg_attribute a where a.attrelid = 'public.empresas'::regclass and a.attnum > 0 and not a.attisdropped
  and a.attname not in ('caixa_saldo_inicial', 'revenda_chave_pix_recebimento', 'revenda_custo_maquininha_parcelas', 'revenda_desconto_avista', 'revenda_logo_url', 'revenda_max_parcelas_cartao', 'revenda_percentual_nf', 'revenda_prazos_dias', 'revenda_taxas_cartao_parcela', 'revenda_tipo_chave_pix_recebimento', 'revenda_valor_minimo_parcela', 'revenda_valor_minimo_parcela_cartao', 'revenda_valor_minimo_pedido')
  and has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE'))
union all select 'chave pública (anon) sem leitura de users — ' || coalesce((select valor from tmp10_backup.etapa011_marcas where chave = 'anon_leitura'), '?'), not has_any_column_privilege('anon', 'public.users', 'SELECT');
