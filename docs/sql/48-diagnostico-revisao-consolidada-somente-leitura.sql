/* ============================================================================================================
   TMP10 - ETAPA 0.11 - SQL 48 (REVISAO 4) - DIAGNOSTICO PARA A REVISAO CONSOLIDADA - SOMENTE LEITURA
   UM UNICO comando SELECT. Nao grava, nao altera permissao, nao chama funcao do TMP10.
   NAO mostra: senha, token, valores de Pix, nome de usuario. Mostra so o necessario para decidir.
   Secoes:
     L  landing_config: permissao de anon/authenticated COLUNA POR COLUNA, politicas e QUAIS CHAVES (linhas)
        cada politica deixa ler. Atencao: WhatsApp e Pix sao LINHAS (chave/valor), nao colunas. Permissao por
        coluna NAO separa WhatsApp de Pix. Quem separa e a politica (RLS). O valor nunca e exibido.
     S  senhas: so contagens e o id de cada um dos usuarios migrados com senha antiga legivel.
     N  o que anon/authenticated podem hoje em users e empresas.
     F  fin_ajustar_saldo: metadados, conferencias de seguranca e o codigo SO se nao houver indicio de segredo.
     P  funcoes p13 e seus gatilhos.
     M  metas_financeiras.
     G  TODAS as permissoes (tabela, COLUNA e funcao, com a ASSINATURA completa) dos objetos do 47, de
        landing_config e de fin_ajustar_saldo dadas a anon, authenticated e PUBLIC: concedente, beneficiario,
        privilegio, grant option e o veredito de cada uma: RESTAURAVEL, NAO RESTAURAVEL ou INCONCLUSIVO.
        RESTAURAVEL exige as duas coisas: (1) o executor consegue agir COMO o concedente (e o proprio concedente,
        ou o USUARIO DA CONEXAO (session_user, que e quem o PostgreSQL confere no SET ROLE) e superusuario ou pode
        fazer SET ROLE para ele - no PostgreSQL 16+ isso exige a opcao SET em toda a cadeia de associacao, conferida
        com pg_has_role(session_user,...,'SET'), e nas versoes anteriores basta ser membro)
        e (2) o concedente ainda pode conceder aquele privilegio (e o dono ou tem WITH GRANT OPTION), conferido
        tambem para FUNCOES. O G RESUMO so diz SIM se TODAS forem RESTAURAVEL.
   COMO RODAR: cole tudo numa consulta nova do SQL Editor, Run, e baixe com "Download CSV".
   ============================================================================================================ */
with
papeis(p) as (values ('anon'), ('authenticated')),
lc as (select to_regclass('public.landing_config') as oid),
lc_cols as (select a.attname, a.attnum from pg_attribute a, lc where a.attrelid = lc.oid and a.attnum > 0 and not a.attisdropped),
lc_pol as (select * from pg_policies where schemaname = 'public' and tablename = 'landing_config'),
fdef as (
  select p.oid, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef, p.proowner, p.proconfig, p.proacl, pg_get_functiondef(p.oid) as def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'fin_ajustar_saldo'
),
fsec as (
  select f.*, array_remove(array[
      case when f.def ~* 'eyJ[A-Za-z0-9_-]{10,}' then 'jwt' end,
      case when f.def ~* 'sb_(secret|publishable)_' then 'chave_supabase' end,
      case when f.def ~* '(service_role|apikey|api_key|secret|bearer|token|password|senha|credencial|pgp_sym)' then 'palavra_sensivel' end,
      case when f.def ~* 'https?:' then 'url' end,
      case when f.def ~ '[A-Za-z0-9+/=_-]{32,}' then 'texto_longo_aleatorio' end
    ], null) as indicios
  from fdef f
),
obj47 as (
  select c.oid, c.relname, c.relowner, c.relacl from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname in ('users', 'empresas', 'metas_financeiras', 'landing_config')
),
g_ent as (
  select 'tabela' as tipo, o.relname::text as objeto, o.relname::text as tabela, null::text as coluna, o.relowner as dono, o.oid as obj_oid, a.*
    from obj47 o cross join lateral aclexplode(coalesce(o.relacl, acldefault('r', o.relowner))) a
  union all
  select 'coluna', o.relname || '.' || at.attname, o.relname, at.attname::text, o.relowner, o.oid, a.*
    from obj47 o join pg_attribute at on at.attrelid = o.oid and at.attnum > 0 and not at.attisdropped cross join lateral aclexplode(at.attacl) a
  union all
  select 'funcao', p.oid::regprocedure::text, null, null, p.proowner, p.oid, a.*
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where n.nspname = 'public' and (left(p.proname, 4) = 'p13_' or p.proname = 'fin_ajustar_saldo')
),
eu as (select r.oid as eu_oid, s.oid as sess_oid, s.rolsuper as sess_super, current_setting('server_version_num')::int >= 160000 as pg16
        from pg_roles r, pg_roles s where r.rolname = current_user and s.rolname = session_user),
g0 as (
  select e.*, case when e.grantee = 0 then 'PUBLIC' else pg_get_userbyid(e.grantee) end as beneficiario, pg_get_userbyid(e.grantor) as concedente,
         exists (select 1 from pg_roles r where r.oid = e.grantor) as concedente_existe
  from g_ent e where e.grantee = 0 or pg_get_userbyid(e.grantee) in ('anon', 'authenticated')
),
g as (
  select g0.*,
    /* (1) o executor consegue agir COMO o concedente? */
    case when not g0.concedente_existe then null
         when g0.grantor = eu.eu_oid then true
         when eu.sess_super then true
         when eu.pg16 then pg_has_role(eu.sess_oid, g0.grantor, 'SET')
         else pg_has_role(eu.sess_oid, g0.grantor, 'MEMBER') end as pode_agir,
    case when not g0.concedente_existe then 'concedente nao existe mais'
         when g0.grantor = eu.eu_oid then 'executor (current_user) e o proprio concedente'
         when eu.sess_super then 'usuario da conexao (session_user) e superusuario'
         when eu.pg16 then 'SET ROLE do usuario da conexao pela cadeia (opcao SET, PostgreSQL 16+)'
         else 'usuario da conexao e membro do papel (PostgreSQL anterior ao 16)' end as como_age,
    /* (2) o concedente ainda pode conceder? (dono, ou WITH GRANT OPTION no proprio objeto) */
    case when not g0.concedente_existe then null
         when g0.grantor = g0.dono then true
         when g0.tipo = 'tabela' then has_table_privilege(g0.grantor, g0.obj_oid, g0.privilege_type || ' WITH GRANT OPTION')
         when g0.tipo = 'coluna' then has_column_privilege(g0.grantor, g0.obj_oid, g0.coluna, g0.privilege_type || ' WITH GRANT OPTION')
         when g0.tipo = 'funcao' then has_function_privilege(g0.grantor, g0.obj_oid, g0.privilege_type || ' WITH GRANT OPTION')
         else null end as pode_conceder,
    /* membro sem a opcao SET (so informativo: e o caso que o 47 e o reverter atuais nao distinguem) */
    case when g0.concedente_existe and eu.pg16 and g0.grantor <> eu.eu_oid and not eu.sess_super
         then pg_has_role(eu.sess_oid, g0.grantor, 'MEMBER') and not pg_has_role(eu.sess_oid, g0.grantor, 'SET') else false end as membro_sem_set
  from g0 cross join eu
),
gv as (
  select g.*, case when g.pode_agir is null or g.pode_conceder is null then 'INCONCLUSIVO'
                   when g.pode_agir and g.pode_conceder then 'RESTAURAVEL' else 'NAO RESTAURAVEL' end as veredito
  from g
),
linhas as (
  /* ── L: landing_config ── */
  select 100 as ord, 'L landing_config' as secao, '0 existe / RLS ligado / RLS forcado' as item,
         coalesce((select 'sim / ' || c.relrowsecurity || ' / ' || c.relforcerowsecurity from pg_class c, lc where c.oid = lc.oid), 'NAO EXISTE') as detalhe
  union all select 101, 'L landing_config', '1 colunas', (select string_agg(attname, ', ' order by attnum) from lc_cols)
  union all select 102, 'L landing_config', '2 coluna ' || c.attname || ' - ' || p,
         'SELECT=' || has_column_privilege(p, lc.oid, c.attname, 'SELECT') || ' INSERT=' || has_column_privilege(p, lc.oid, c.attname, 'INSERT')
         || ' UPDATE=' || has_column_privilege(p, lc.oid, c.attname, 'UPDATE') || ' REFERENCES=' || has_column_privilege(p, lc.oid, c.attname, 'REFERENCES')
    from lc_cols c cross join papeis cross join lc
  union all select 103, 'L landing_config', '3 tabela inteira - ' || p,
         'DELETE=' || has_table_privilege(p, lc.oid, 'DELETE') || ' TRUNCATE=' || has_table_privilege(p, lc.oid, 'TRUNCATE') || ' TRIGGER=' || has_table_privilege(p, lc.oid, 'TRIGGER')
    from papeis cross join lc where lc.oid is not null
  union all select 104, 'L landing_config', '4 politica ' || policyname,
         'comando=' || cmd || ' papeis=' || array_to_string(roles, '/') || ' permissiva=' || permissive || ' using=' || coalesce(qual, '-') || ' with_check=' || coalesce(with_check, '-')
    from lc_pol
  union all select 105, 'L landing_config', '5 chave (linha) ' || k.chave,
         'preenchida=' || (k.valor is not null and k.valor <> '') || ' (valor NAO exibido)'
         || ' | politicas de LEITURA para anon/public que citam esta chave: ' || coalesce((select string_agg(policyname, ', ') from lc_pol where cmd in ('SELECT', 'ALL') and roles && array['anon', 'public']::name[] and qual like '%' || k.chave || '%'), 'nenhuma')
    from (select (to_jsonb(t) ->> 'chave') as chave, (to_jsonb(t) ->> 'valor') as valor from public.landing_config t) k
  union all select 106, 'L landing_config', '6 AVALIACAO: anon le linhas de Pix?',
         case when (select oid from lc) is null then 'tabela nao existe'
              when not has_any_column_privilege('anon', (select oid from lc), 'SELECT') then 'NAO (sem permissao de leitura)'
              when not (select c.relrowsecurity from pg_class c, lc where c.oid = lc.oid) then 'SIM (RLS desligado: le todas as linhas)'
              when not exists (select 1 from lc_pol where cmd in ('SELECT', 'ALL') and roles && array['anon', 'public']::name[]) then 'NAO (RLS ligado e nenhuma politica de leitura para anon)'
              when exists (select 1 from lc_pol where cmd in ('SELECT', 'ALL') and roles && array['anon', 'public']::name[] and (qual is null or qual = 'true')) then 'SIM (politica de leitura aberta: using=true)'
              else 'A CONFERIR (ha politica com filtro: ler o texto do item 4)' end
  union all select 107, 'L landing_config', '7 AVALIACAO: anon/authenticated gravam?',
         case when (select oid from lc) is null then 'tabela nao existe' else
           'permissao_anon=' || (has_any_column_privilege('anon', (select oid from lc), 'INSERT,UPDATE') or has_table_privilege('anon', (select oid from lc), 'DELETE'))
           || ' permissao_authenticated=' || (has_any_column_privilege('authenticated', (select oid from lc), 'INSERT,UPDATE') or has_table_privilege('authenticated', (select oid from lc), 'DELETE'))
           || ' politicas_de_gravacao=' || coalesce((select string_agg(policyname || '(' || cmd || ':' || array_to_string(roles, '/') || ')', ', ') from lc_pol where cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')), 'nenhuma') end

  /* ── S: senhas (sem nome, sem senha, sem tamanho) ── */
  union all select 200, 'S senhas', '1 ativos no login antigo (sem auth_id)', (select count(*)::text from public.users where active and auth_id is null)
  union all select 201, 'S senhas', '2 inativos no login antigo (sem auth_id)', (select count(*)::text from public.users where not active and auth_id is null)
  union all select 202, 'S senhas', '3 migrados com senha antiga legivel (total)', (select count(*)::text from public.users where auth_id is not null and password is not null and password not like '!supabase-auth:%')
  union all select 203, 'S senhas', '4 migrado com senha antiga legivel', u.id::text || ' | ativo=' || u.active || ' | login=' || case when lower(coalesce(u.email, '')) like '%@login.tmp10.com.br' then 'usuario+senha' else 'e-mail' end
    from public.users u where u.auth_id is not null and u.password is not null and u.password not like '!supabase-auth:%'

  /* ── N: navegador em users/empresas ── */
  union all select 300, 'N navegador', t.tab || ' - ' || p,
         'SELECT=' || has_any_column_privilege(p, to_regclass('public.' || t.tab), 'SELECT') || ' INSERT=' || has_any_column_privilege(p, to_regclass('public.' || t.tab), 'INSERT')
         || ' UPDATE=' || has_any_column_privilege(p, to_regclass('public.' || t.tab), 'UPDATE') || ' DELETE=' || has_table_privilege(p, to_regclass('public.' || t.tab), 'DELETE')
         || case when t.tab = 'users' then ' le_password=' || has_column_privilege(p, to_regclass('public.users'), 'password', 'SELECT') else '' end
    from (values ('users'), ('empresas')) t(tab) cross join papeis
  union all select 301, 'N navegador', 'politica ' || tablename || '.' || policyname,
         'comando=' || cmd || ' papeis=' || array_to_string(roles, '/') || ' using=' || coalesce(qual, '-') || ' with_check=' || coalesce(with_check, '-')
    from pg_policies where schemaname = 'public' and tablename in ('users', 'empresas') and (roles && array['anon', 'public']::name[])

  /* ── F: fin_ajustar_saldo ── */
  union all select 400, 'F financeiro', '1 fin_ajustar_saldo(' || f.args || ')',
         'security_definer=' || f.prosecdef || ' dono=' || pg_get_userbyid(f.proowner) || ' search_path=' || coalesce((select substr(c, 13) from unnest(f.proconfig) c where c like 'search_path=%' limit 1), '(nao fixado)')
    from fsec f
  union all select 401, 'F financeiro', '2 conferencias no codigo',
         'cita_minha_empresa_id=' || (f.def ilike '%minha_empresa_id%') || ' cita_auth_uid=' || (f.def ilike '%auth.uid()%') || ' filtra_empresa_id=' || (f.def ilike '%empresa_id%')
         || ' tem_where=' || (f.def ~* 'where') || ' indicios_de_segredo=' || coalesce(nullif(array_to_string(f.indicios, ','), ''), 'nenhum')
    from fsec f
  union all select 402, 'F financeiro', '3 codigo',
         case when cardinality(f.indicios) = 0 then regexp_replace(f.def, '[[:space:]]+', ' ', 'g')
              else 'OCULTADO: o codigo tem indicio(s) de segredo (' || array_to_string(f.indicios, ',') || '). Me avise e combinamos como conferir.' end
    from fsec f
  union all select 403, 'F financeiro', '4 ' || c.relname || ' RLS e politicas',
         'rls=' || c.relrowsecurity || ' | ' || coalesce((select string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, '/') || ' using=' || coalesce(qual, '-') || ' check=' || coalesce(with_check, '-'), ' | ')
                                                          from pg_policies pp where pp.schemaname = 'public' and pp.tablename = c.relname), 'sem politica')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('fin_contas', 'fin_lancamentos', 'fin_contas_pagar')
  union all select 404, 'F financeiro', '5 colunas de ' || c.relname, (select string_agg(attname, ', ' order by attnum) from pg_attribute where attrelid = c.oid and attnum > 0 and not attisdropped)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('fin_contas', 'fin_lancamentos')

  /* ── P: p13 ── */
  union all select 500, 'P p13', 'funcao ' || p.oid::regprocedure::text, 'retorna=' || p.prorettype::regtype || ' security_definer=' || p.prosecdef || ' dono=' || pg_get_userbyid(p.proowner)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and left(p.proname, 4) = 'p13_'
  union all select 501, 'P p13', 'gatilho ' || t.tgrelid::regclass::text || '.' || t.tgname, 'funcao=' || p.oid::regprocedure::text || ' ligado=' || (t.tgenabled <> 'D')
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal and left(p.proname, 4) = 'p13_'

  /* ── M: metas ── */
  union all select 600, 'M metas', 'linhas / sem empresa', coalesce((select count(*)::text || ' / ' || count(*) filter (where empresa_id is null) from public.metas_financeiras), '-')
  union all select 601, 'M metas', 'politica ' || policyname, 'comando=' || cmd || ' papeis=' || array_to_string(roles, '/') || ' using=' || coalesce(qual, '-') || ' with_check=' || coalesce(with_check, '-')
    from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras'

  /* ── G: cada permissao (tabela, coluna, funcao) com concedente e veredito ── */
  union all select 700, 'G concedentes', gv.tipo || ' ' || gv.objeto || ' | ' || gv.privilege_type || ' | para ' || gv.beneficiario,
         gv.veredito || ' | concedente=' || gv.concedente || ' | grant_option=' || gv.is_grantable || ' | dono=' || pg_get_userbyid(gv.dono)
         || ' | executor_age_como_concedente=' || coalesce(gv.pode_agir::text, 'INCONCLUSIVO') || ' (' || gv.como_age || ')'
         || ' | concedente_pode_conceder=' || coalesce(gv.pode_conceder::text, 'INCONCLUSIVO') || case when gv.grantor = gv.dono then ' (dono)' else ' (WITH GRANT OPTION)' end
         || case when gv.membro_sem_set then ' | ATENCAO: executor e membro do concedente mas SEM a opcao SET' else '' end
    from gv
  union all select 701, 'G concedentes', 'RESUMO',
         'REVERTER RESTAURA EXATAMENTE: ' || case when count(*) filter (where veredito = 'NAO RESTAURAVEL') > 0 then 'NAO'
                                                    when count(*) filter (where veredito = 'INCONCLUSIVO') > 0 then 'INCONCLUSIVO'
                                                    when count(*) = 0 then 'INCONCLUSIVO (nenhuma permissao encontrada)'
                                                    else 'SIM' end
         || ' | total=' || count(*) || ' | por coluna=' || count(*) filter (where tipo = 'coluna') || ' | de funcao=' || count(*) filter (where tipo = 'funcao')
         || ' | concedente diferente do dono=' || count(*) filter (where grantor <> dono)
         || ' | RESTAURAVEL=' || count(*) filter (where veredito = 'RESTAURAVEL') || ' | NAO RESTAURAVEL=' || count(*) filter (where veredito = 'NAO RESTAURAVEL')
         || ' | INCONCLUSIVO=' || count(*) filter (where veredito = 'INCONCLUSIVO')
         || ' | membro sem opcao SET=' || count(*) filter (where membro_sem_set)
    from gv
  union all select 702, 'G concedentes', 'RESUMO - itens que impedem',
         coalesce(string_agg(veredito || ': ' || tipo || ' ' || objeto || ' ' || privilege_type || ' para ' || beneficiario || ' (concedente ' || concedente || ')', ' | ' order by objeto, privilege_type), 'nenhum')
    from gv where veredito <> 'RESTAURAVEL'
  union all select 703, 'G concedentes', 'executor desta consulta',
         'current_user=' || current_user::text || ' | session_user=' || session_user::text || ' | session_user_superusuario=' || (select sess_super from eu) || ' | versao=' || current_setting('server_version_num')
)
select secao, item, detalhe from linhas order by ord, item
limit 100000;
