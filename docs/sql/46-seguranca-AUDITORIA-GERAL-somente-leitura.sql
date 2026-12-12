-- ============================================================================================================
-- TMP10 — ETAPA 0.11 — AUDITORIA GERAL DE SEGURANÇA. SOMENTE LEITURA. Nenhum token, senha ou dado de cliente é mostrado.
-- ATENÇÃO À NUMERAÇÃO: 40 a 45 são da Etapa 1 (TMP10-Etapa1/sql — Central e Testemunha). Estes são 46, 46b e 47.
-- ============================================================================================================
-- Substitui, numa execução só, a 1ª consulta do SQL 35 e acrescenta: metas_financeiras, users, empresas, funções
-- tmp10_seg, funções P13, RLS das tabelas de public, cofre/Etapa 0.10, agendamentos no banco e permissões POR COLUNA.
-- Todos os itens de escrita/leitura consideram o acesso EFETIVO (tabela + coluna + PUBLIC), não só o da tabela.
-- Só SELECT. Pode rodar quantas vezes quiser (antes e depois do SQL 47).
--
-- EXECUÇÃO (Revisão 4): o arquivo tem SÓ DOIS comandos — "set transaction read only;" e UM select. O SQL Editor do
-- Supabase envia o texto inteiro de uma vez (uma transação implícita) e mostra só o ÚLTIMO resultado; por isso:
--   • a 1ª linha torna a transação SOMENTE LEITURA: qualquer escrita seria recusada pelo próprio banco;
--   • tudo (checklist + detalhes) sai numa ÚNICA tabela, que é o resultado visível. Use "Download CSV" para me enviar.
--   • NÃO use BEGIN/COMMIT aqui (o último resultado viraria o COMMIT e nada apareceria).
-- COMO LER (colunas: secao | item | ok | esperado_agora | detalhe):
--   ok = true  → seguro;  ok = false → precisa de atenção;  ok vazio (null) → objeto não existe neste banco.
--   "esperado_agora" diz o que é normal ANTES do SQL 47 ("true", "false" ou "informativo").
--   Linhas E0…AG = checklist. Linhas "D2 tabela" … "D7 repasse" = detalhes (antigas consultas 2 a 7).
--   Me envie a tabela inteira (Download CSV).
-- ============================================================================================================


set transaction read only;   -- 1º comando: a transação inteira fica SOMENTE LEITURA (o banco recusa qualquer escrita)

-- ÚNICO resultado: checklist + detalhes
with
erp_empresas(col) as (values ('caixa_saldo_inicial'), ('revenda_chave_pix_recebimento'), ('revenda_custo_maquininha_parcelas'),
  ('revenda_desconto_avista'), ('revenda_logo_url'), ('revenda_max_parcelas_cartao'), ('revenda_percentual_nf'), ('revenda_prazos_dias'),
  ('revenda_taxas_cartao_parcela'), ('revenda_tipo_chave_pix_recebimento'), ('revenda_valor_minimo_parcela'),
  ('revenda_valor_minimo_parcela_cartao'), ('revenda_valor_minimo_pedido')),
pol as (select * from pg_policies where schemaname = 'public'),
fn as (
  select p.oid, n.nspname, p.proname, p.prosecdef, p.proconfig, p.prorettype, pg_get_functiondef(p.oid) as def,
         coalesce(p.proacl, acldefault('f', p.proowner)) as acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f' and (n.nspname = 'tmp10_seg' or (n.nspname = 'public' and (p.proname like 'p13\_%' or p.proname = 'fin_ajustar_saldo')))
),
fn_exec as (
  select f.nspname, f.proname, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as papel
  from fn f cross join lateral aclexplode(f.acl) a where a.privilege_type = 'EXECUTE'
),
rep as (   -- permissões REPASSADAS por anon/authenticated (concedente) em objetos de public
  select c.relname::text as objeto, 'tabela' as tipo, a.privilege_type as privilegio, pg_get_userbyid(a.grantor) as concedente,
         case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as beneficiario,
         c.relname in ('users', 'empresas', 'metas_financeiras') as escopo_47
  from pg_class c join pg_namespace n on n.oid = c.relnamespace cross join lateral aclexplode(c.relacl) a
  where n.nspname = 'public' and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
  union all
  select c.relname || '.' || at.attname, 'coluna', a.privilege_type, pg_get_userbyid(a.grantor),
         case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, c.relname in ('users', 'empresas', 'metas_financeiras')
  from pg_attribute at join pg_class c on c.oid = at.attrelid join pg_namespace n on n.oid = c.relnamespace cross join lateral aclexplode(at.attacl) a
  where n.nspname = 'public' and at.attnum > 0 and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
  union all
  select p.proname || '()', 'funcao', a.privilege_type, pg_get_userbyid(a.grantor),
         case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, p.proname like 'p13\_%' and p.prorettype = 'trigger'::regtype
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join lateral aclexplode(p.proacl) a
  where n.nspname = 'public' and pg_get_userbyid(a.grantor) in ('anon', 'authenticated')
),
tabs as (
  select c.oid, c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as forcado,
         exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'empresa_id' and not a.attisdropped) as tem_empresa
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
),
checklist as (
-- ── E0: Etapa 0 — a 1ª consulta do SQL 35 (mesmos 12 itens) ──
select 'E0' as secao, 'E01 clientes_saas: RLS ligado' as item, (select relrowsecurity from pg_class where oid = to_regclass('public.clientes_saas')) as ok, 'true' as esperado_agora, null::text as detalhe
union all select 'E0', 'E02 clientes_saas: sem acesso do navegador', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'clientes_saas' and grantee in ('anon', 'authenticated')), 'true', null
union all select 'E0', 'E03 cofre: tabela existe', to_regclass('public.ml_account_tokens') is not null, 'true', null
union all select 'E0', 'E04 cofre: sem acesso do navegador', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'ml_account_tokens' and grantee in ('anon', 'authenticated')), 'true', null
union all select 'E0', 'E05 cofre: backend sem DELETE/TRUNCATE (menor privilégio)', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'ml_account_tokens' and grantee = 'service_role' and privilege_type in ('DELETE', 'TRUNCATE')), 'true', null
union all select 'E0', 'E06 cofre: sem políticas (só backend)', not exists (select 1 from pol where tablename = 'ml_account_tokens'), 'true', null
union all select 'E0', 'E07 metas: sem acesso anon', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'metas_financeiras' and grantee = 'anon'), 'true', null
union all select 'E0', 'E08 metas: sem política aberta (true)', not exists (select 1 from pol where tablename = 'metas_financeiras' and qual = 'true'), 'true', null
union all select 'E0', 'E09 ml_accounts: versão da credencial + guarda contra gravação pelo navegador', exists (select 1 from pg_trigger where tgname = 'tmp10_ml_tokens_guarda'), 'true', null
union all select 'E0', 'E10 ml_accounts: nenhum token real na tabela (fase final)', not exists (select 1 from public.ml_accounts where (access_token is not null and access_token <> '[protegido-no-cofre]') or (refresh_token is not null and refresh_token <> '[protegido-no-cofre]')), 'false (só true no modo cofre)', null
union all select 'E0', 'E11 ml_accounts: todo marcador de ACCESS tem access cifrado no cofre', not exists (select 1 from public.ml_accounts a where a.access_token = '[protegido-no-cofre]' and not exists (select 1 from public.ml_account_tokens t where t.ml_account_id = a.id and t.access_token_cifrado is not null)), 'true', null
union all select 'E0', 'E12 ml_accounts: todo marcador de REFRESH tem refresh cifrado no cofre', not exists (select 1 from public.ml_accounts a where a.refresh_token = '[protegido-no-cofre]' and not exists (select 1 from public.ml_account_tokens t where t.ml_account_id = a.id and t.refresh_token_cifrado is not null)), 'true', null

-- ── M: metas_financeiras ──
union all select 'M', 'M01 metas: RLS ligado', (select rls from tabs where relname = 'metas_financeiras'), 'true', null
union all select 'M', 'M02 metas: exatamente 1 política', (select count(*) = 1 from pol where tablename = 'metas_financeiras'), 'true', (select string_agg(policyname || ' [' || cmd || ']', ', ') from pol where tablename = 'metas_financeiras')
union all select 'M', 'M03 metas: nenhuma política para anon/public', not exists (select 1 from pol where tablename = 'metas_financeiras' and (roles && array['anon', 'public']::name[])), 'true', null
union all select 'M', 'M04 metas: anon sem nenhum privilégio (tabela OU coluna)', not (coalesce(has_table_privilege('anon', to_regclass('public.metas_financeiras'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'), false) or coalesce(has_any_column_privilege('anon', to_regclass('public.metas_financeiras'), 'SELECT,INSERT,UPDATE,REFERENCES'), false)), 'true', null
union all select 'M', 'M05 metas: navegador (authenticated) sem DELETE', not has_table_privilege('authenticated', to_regclass('public.metas_financeiras'), 'DELETE'), 'false (fecha no SQL 47)', null
union all select 'M', 'M06 metas: navegador sem INSERT/UPDATE, nem por coluna (tabela sem uso)', not coalesce(has_any_column_privilege('authenticated', to_regclass('public.metas_financeiras'), 'INSERT,UPDATE,REFERENCES'), false), 'false (fecha no SQL 47)', null
union all select 'M', 'M07 metas: vendedor externo bloqueado na política', exists (select 1 from pol where tablename = 'metas_financeiras' and coalesce(qual, '') ilike '%sou_vendedor_externo%'), 'false (fecha no SQL 47)', null
union all select 'M', 'M08 metas: empresa_id obrigatório (NOT NULL)', (select attnotnull from pg_attribute where attrelid = to_regclass('public.metas_financeiras') and attname = 'empresa_id'), 'false (fecha no SQL 47)', null
union all select 'M', 'M09 metas: sem gatilho, visão ou publicação realtime', not exists (select 1 from pg_trigger where tgrelid = to_regclass('public.metas_financeiras') and not tgisinternal)
  and not exists (select 1 from pg_depend d join pg_rewrite r on r.oid = d.objid where d.refobjid = to_regclass('public.metas_financeiras') and r.ev_class <> d.refobjid)
  and not exists (select 1 from pg_publication_tables where schemaname = 'public' and tablename = 'metas_financeiras'), 'true', null

-- ── U: users ──
union all select 'U', 'U01 users: RLS ligado', (select rls from tabs where relname = 'users'), 'true', null
union all select 'U', 'U02 users: chave pública (anon) NÃO lê a coluna password', not coalesce(has_column_privilege('anon', to_regclass('public.users'), 'password', 'SELECT'), false), 'a conferir', 'se false: olhe U11 e a consulta 4 (políticas de anon)'
union all select 'U', 'U03 users: nenhuma política deixa anon ler linhas', not exists (select 1 from pol where tablename = 'users' and (roles && array['anon', 'public']::name[]) and cmd in ('SELECT', 'ALL')), 'a conferir', (select string_agg(policyname || ': ' || coalesce(qual, ''), ' | ') from pol where tablename = 'users' and (roles && array['anon', 'public']::name[]))
union all select 'U', 'U04 users: navegador logado (authenticated) NÃO lê a coluna password', not coalesce(has_column_privilege('authenticated', to_regclass('public.users'), 'password', 'SELECT'), false), 'false (fecha no SQL 47)', null
union all select 'U', 'U05 users: navegador (anon/authenticated) sem INSERT/UPDATE/DELETE, nem por coluna (o ERP só lê; quem grava é o backend)',
  not coalesce(has_any_column_privilege('authenticated', to_regclass('public.users'), 'INSERT,UPDATE'), false) and not coalesce(has_table_privilege('authenticated', to_regclass('public.users'), 'DELETE,TRUNCATE'), false)
  and not coalesce(has_any_column_privilege('anon', to_regclass('public.users'), 'INSERT,UPDATE'), false) and not coalesce(has_table_privilege('anon', to_regclass('public.users'), 'DELETE,TRUNCATE'), false), 'a conferir',
  (select string_agg(distinct r || ':' || pv || '(' || a.attname || ')', ', ') from pg_attribute a, unnest(array['anon','authenticated']) r, unnest(array['INSERT','UPDATE']) pv
   where a.attrelid = to_regclass('public.users') and a.attnum > 0 and not a.attisdropped and has_column_privilege(r, a.attrelid, a.attname, pv))
union all select 'U', 'U06 users: navegador NÃO consegue trocar empresa_id/auth_id/role/active/is_vendedor_externo',
  not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.users') and a.attname in ('empresa_id', 'auth_id', 'role', 'active', 'is_vendedor_externo') and not a.attisdropped
              and (has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE') or has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE'))),
  'a conferir — se false, ver U12 e consulta 4', (select string_agg(a.attname, ', ') from pg_attribute a where a.attrelid = to_regclass('public.users') and a.attname in ('empresa_id', 'auth_id', 'role', 'active', 'is_vendedor_externo') and not a.attisdropped and has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE'))
union all select 'U', 'U07 users: auth_id nunca repetido', not exists (select 1 from public.users where auth_id is not null group by auth_id having count(*) > 1), 'true', null
union all select 'U', 'U08 users: nenhum usuário ATIVO com login e sem empresa', not exists (select 1 from public.users where active and auth_id is not null and empresa_id is null), 'true', null
union all select 'U', 'U09 users (informativo): usuários ATIVOS ainda no login antigo (sem auth_id)', (select count(*) = 0 from public.users where active and auth_id is null), 'informativo', (select count(*)::text || ' usuário(s)' from public.users where active and auth_id is null)
union all select 'U', 'U10 users (informativo): migrados que ainda guardam a senha antiga legível (some no passo 0.7)', (select count(*) = 0 from public.users where auth_id is not null and password is not null and password not like '!supabase-auth:%'), 'informativo', (select count(*)::text || ' usuário(s)' from public.users where auth_id is not null and password is not null and password not like '!supabase-auth:%')
union all select 'U', 'U11 users: anon lê password E existe política de anon (senhas expostas pela chave pública)',
  not (coalesce(has_column_privilege('anon', to_regclass('public.users'), 'password', 'SELECT'), false) and exists (select 1 from pol where tablename = 'users' and (roles && array['anon', 'public']::name[]) and cmd in ('SELECT', 'ALL'))), 'a conferir — se false: CRÍTICO', null
union all select 'U', 'U12 users: alguma política de UPDATE/ALL do navegador sem trava de empresa no WITH CHECK',
  not exists (select 1 from pol where tablename = 'users' and cmd in ('UPDATE', 'ALL') and (roles && array['authenticated', 'anon', 'public']::name[]) and coalesce(with_check, qual, '') not ilike '%minha_empresa_id%'), 'a conferir', null

-- ── EM: empresas (o ERP altera só 13 colunas de configuração) ──
union all select 'EM', 'EM01 empresas: navegador NÃO altera colunas fora das 13 usadas pelo ERP (status, plano, trial, vencimento, módulos…)',
  not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.empresas') and a.attnum > 0 and not a.attisdropped
              and a.attname not in (select col from erp_empresas) and has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')),
  'a conferir', (select string_agg(a.attname, ', ' order by a.attname) from pg_attribute a where a.attrelid = to_regclass('public.empresas') and a.attnum > 0 and not a.attisdropped and a.attname not in (select col from erp_empresas) and has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE'))
union all select 'EM', 'EM02 empresas: navegador logado sem INSERT (nem por coluna)/DELETE/TRUNCATE', not coalesce(has_any_column_privilege('authenticated', to_regclass('public.empresas'), 'INSERT'), false) and not coalesce(has_table_privilege('authenticated', to_regclass('public.empresas'), 'DELETE,TRUNCATE'), false), 'a conferir', null
union all select 'EM', 'EM03 empresas: chave pública (anon) sem nenhuma escrita, nem por coluna', not coalesce(has_any_column_privilege('anon', to_regclass('public.empresas'), 'INSERT,UPDATE'), false) and not coalesce(has_table_privilege('anon', to_regclass('public.empresas'), 'DELETE,TRUNCATE'), false), 'a conferir', null
union all select 'EM', 'EM04 empresas: RLS ligado', (select rls from tabs where relname = 'empresas'), 'true', null

-- ── F: funções de segurança ──
union all select 'F', 'F01 tmp10_seg.minha_empresa_id() existe', exists (select 1 from fn where nspname = 'tmp10_seg' and proname = 'minha_empresa_id'), 'true', null
union all select 'F', 'F02 minha_empresa_id() identifica pela sessão (usa auth.uid())', (select bool_or(def ilike '%auth.uid()%') from fn where nspname = 'tmp10_seg' and proname = 'minha_empresa_id'), 'true', null
union all select 'F', 'F03 minha_empresa_id() ignora usuário inativo (filtra active)', (select bool_or(def ilike '%active%') from fn where nspname = 'tmp10_seg' and proname = 'minha_empresa_id'), 'a conferir', null
union all select 'F', 'F04 tmp10_seg.sou_vendedor_externo() existe', exists (select 1 from fn where nspname = 'tmp10_seg' and proname = 'sou_vendedor_externo'), 'true', null
union all select 'F', 'F05 toda função SECURITY DEFINER de tmp10_seg/P13/fin_ajustar_saldo tem search_path fixo',
  not exists (select 1 from fn where prosecdef and not exists (select 1 from unnest(coalesce(proconfig, '{}')) c where c like 'search_path=%')), 'a conferir', (select string_agg(nspname || '.' || proname, ', ') from fn where prosecdef and not exists (select 1 from unnest(coalesce(proconfig, '{}')) c where c like 'search_path=%'))
union all select 'F', 'F06 fin_ajustar_saldo (única RPC do ERP) confere a empresa da sessão', (select bool_or(def ilike '%minha_empresa_id%' or def ilike '%auth.uid()%') from fn where proname = 'fin_ajustar_saldo'), 'a conferir', (select case when bool_or(prosecdef) then 'SECURITY DEFINER' else 'invoker (sujeita ao RLS)' end from fn where proname = 'fin_ajustar_saldo')

-- ── P: funções P13 ──
union all select 'P', 'P01 funções p13_* são todas de gatilho (não feitas para chamada direta)', (select bool_and(prorettype = 'trigger'::regtype) from fn where proname like 'p13\_%'), 'true', (select string_agg(proname, ', ') from fn where proname like 'p13\_%')
union all select 'P', 'P02 chave pública (anon/PUBLIC) NÃO executa funções p13_*', not exists (select 1 from fn_exec where proname like 'p13\_%' and papel in ('PUBLIC', 'anon')), 'false (fecha no SQL 47)', (select string_agg(distinct proname || '→' || papel, ', ') from fn_exec where proname like 'p13\_%' and papel in ('PUBLIC', 'anon', 'authenticated'))
union all select 'P', 'P03 navegador logado NÃO executa funções p13_*', not exists (select 1 from fn_exec where proname like 'p13\_%' and papel = 'authenticated'), 'a conferir (fecha no SQL 47)', null

-- ── X: permissões POR COLUNA (o REVOKE de tabela não retira as concedidas por outro papel) ──
union all select 'X', 'X01 nenhuma permissão por coluna para anon/authenticated/PUBLIC em users, empresas e metas concedida por papel diferente do dono',
  not exists (select 1 from pg_attribute at join pg_class c on c.oid = at.attrelid cross join lateral aclexplode(at.attacl) a
              where at.attrelid in (to_regclass('public.users'), to_regclass('public.empresas'), to_regclass('public.metas_financeiras')) and at.attnum > 0
                and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated')) and a.grantor <> c.relowner), 'a conferir — se false, ver consulta 6',
  (select string_agg(distinct c.relname || '.' || at.attname || ' ' || a.privilege_type || ' por ' || pg_get_userbyid(a.grantor), ', ') from pg_attribute at join pg_class c on c.oid = at.attrelid cross join lateral aclexplode(at.attacl) a
   where at.attrelid in (to_regclass('public.users'), to_regclass('public.empresas'), to_regclass('public.metas_financeiras')) and at.attnum > 0
     and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated')) and a.grantor <> c.relowner)
union all select 'X', 'X02a (BLOQUEIA o 47) anon/authenticated NÃO repassaram permissão nos objetos que o 47 altera (users, empresas, metas_financeiras, funções p13_*)',
  not exists (select 1 from rep where escopo_47), 'true — se false, o 47 aborta (sem CASCADE); ver consulta 7',
  (select string_agg(objeto || ' ' || privilegio || ' de ' || concedente || ' para ' || beneficiario, '; ') from rep where escopo_47)
union all select 'X', 'X02b (informativo, NÃO bloqueia o 47) repasses de anon/authenticated em OUTROS objetos de public',
  not exists (select 1 from rep where not escopo_47), 'informativo — ver consulta 7', (select count(*)::text || ' repasse(s)' from rep where not escopo_47)

-- ── R: RLS das tabelas de public ──
union all select 'R', 'R01 toda tabela de public com RLS ligado', not exists (select 1 from tabs where not rls), 'a conferir', (select count(*)::text || ' de ' || (select count(*) from tabs) || ' sem RLS: ' || coalesce(string_agg(relname, ', '), '-') from tabs where not rls)
union all select 'R', 'R02 nenhuma política com regra aberta (true) para o navegador', not exists (select 1 from pol where (qual = 'true' or with_check = 'true') and (roles && array['anon', 'authenticated', 'public']::name[])), 'a conferir', (select string_agg(tablename || '.' || policyname, ', ') from pol where (qual = 'true' or with_check = 'true') and (roles && array['anon', 'authenticated', 'public']::name[]))
union all select 'R', 'R03 toda política de tabela COM empresa_id usa minha_empresa_id()', not exists (select 1 from pol p join tabs t on t.relname = p.tablename where t.tem_empresa and p.permissive = 'PERMISSIVE' and (p.roles && array['anon', 'authenticated', 'public']::name[]) and coalesce(p.qual, '') || coalesce(p.with_check, '') not ilike '%minha_empresa_id%'), 'a conferir', (select string_agg(p.tablename || '.' || p.policyname, ', ') from pol p join tabs t on t.relname = p.tablename where t.tem_empresa and p.permissive = 'PERMISSIVE' and (p.roles && array['anon', 'authenticated', 'public']::name[]) and coalesce(p.qual, '') || coalesce(p.with_check, '') not ilike '%minha_empresa_id%')
union all select 'R', 'R04 nenhuma política para o papel "public" (vale também para a chave anônima)', not exists (select 1 from pol where roles && array['public']::name[]), 'a conferir', (select string_agg(tablename || '.' || policyname, ', ') from pol where roles && array['public']::name[])
union all select 'R', 'R05 (informativo) tabelas com RLS forçado', true, 'informativo', (select count(*)::text from tabs where forcado)

-- ── C: cofre / Etapa 0.10 ──
union all select 'C', 'C01 tabelas de controle da 0.10 criadas (SQL 38)', to_regclass('public.ml_token_migracoes') is not null and to_regclass('public.ml_token_migracao_eventos') is not null, 'informativo (só depois do SQL 38)', null
union all select 'C', 'C02 navegador logado ainda LÊ tokens em ml_accounts (pendência conhecida: fecha no modo cofre)', not coalesce(has_column_privilege('authenticated', to_regclass('public.ml_accounts'), 'access_token', 'SELECT'), false), 'false (pendência da migração)', null
union all select 'C', 'C03 chave pública (anon) sem acesso a ml_accounts (tabela OU coluna)', not coalesce(has_table_privilege('anon', to_regclass('public.ml_accounts'), 'SELECT,INSERT,UPDATE,DELETE'), false) and not coalesce(has_any_column_privilege('anon', to_regclass('public.ml_accounts'), 'SELECT,INSERT,UPDATE'), false), 'true', null
union all select 'C', 'C04 cofre: navegador sem NENHUM privilégio, nem por coluna', not coalesce(has_any_column_privilege('anon', to_regclass('public.ml_account_tokens'), 'SELECT,INSERT,UPDATE,REFERENCES'), false) and not coalesce(has_any_column_privilege('authenticated', to_regclass('public.ml_account_tokens'), 'SELECT,INSERT,UPDATE,REFERENCES'), false), 'true', null
union all select 'C', 'C05 clientes_saas: navegador sem NENHUM privilégio, nem por coluna', not coalesce(has_any_column_privilege('anon', to_regclass('public.clientes_saas'), 'SELECT,INSERT,UPDATE,REFERENCES'), false) and not coalesce(has_any_column_privilege('authenticated', to_regclass('public.clientes_saas'), 'SELECT,INSERT,UPDATE,REFERENCES'), false), 'true', null

-- ── AG: agendamentos e chamadas automáticas dentro do banco ──
union all select 'AG', 'AG01 (informativo) extensões de agendamento/HTTP instaladas', true, 'informativo', (select coalesce(string_agg(extname || ' ' || extversion, ', '), 'nenhuma') from pg_extension where extname in ('pg_cron', 'pg_net', 'http', 'pg_timetable', 'pgmq'))
union all select 'AG', 'AG02 nenhum gatilho chama HTTP/webhook (pg_net, http, supabase_functions)', not exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal and (p.prosrc ilike '%net.http%' or p.prosrc ilike '%http_post%' or p.prosrc ilike '%http_get%' or p.proname = 'http_request')), 'a conferir', (select string_agg(t.tgrelid::regclass::text || '.' || t.tgname, ', ') from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal and (p.prosrc ilike '%net.http%' or p.prosrc ilike '%http_post%' or p.prosrc ilike '%http_get%' or p.proname = 'http_request'))
union all select 'AG', 'AG03 (informativo) Database Webhooks do Supabase cadastrados', true, 'informativo', case when to_regclass('supabase_functions.hooks') is null then 'nenhum (tabela não existe)' else 'existe supabase_functions.hooks — ver consulta 5' end
union all select 'AG', 'AG04 nenhum gatilho de evento (event trigger) fora dos do próprio Supabase', not exists (select 1 from pg_event_trigger e where pg_get_userbyid(e.evtowner) <> 'supabase_admin'), 'informativo', (select string_agg(evtname || ' (' || pg_get_userbyid(evtowner) || ')', ', ') from pg_event_trigger)
),
-- ── Detalhes (antigas consultas 2 a 7), no mesmo formato de colunas ──
d2 as (   -- tabelas de public: RLS, políticas e acesso do navegador
  select 'D2 tabela' as secao, t.relname::text as item, null::boolean as ok, ''::text as esperado_agora,
         'rls=' || t.rls || '; rls_forcado=' || t.forcado || '; tem_empresa_id=' || t.tem_empresa
         || '; politicas=' || (select count(*) from pol p where p.tablename = t.relname)
         || ' [' || coalesce((select string_agg(p.policyname || ' ' || p.cmd || ' ' || array_to_string(p.roles, '/'), '; ') from pol p where p.tablename = t.relname), '') || ']'
         || '; bloqueia_vendedor_externo=' || coalesce((select bool_or(coalesce(p.qual, '') || coalesce(p.with_check, '') ilike '%sou_vendedor_externo%') from pol p where p.tablename = t.relname)::text, 'sem política')
         || '; anon_le=' || has_any_column_privilege('anon', t.oid, 'SELECT')
         || '; anon_grava=' || (has_any_column_privilege('anon', t.oid, 'INSERT,UPDATE') or has_table_privilege('anon', t.oid, 'DELETE,TRUNCATE'))
         || '; logado_grava=' || (has_any_column_privilege('authenticated', t.oid, 'INSERT,UPDATE') or has_table_privilege('authenticated', t.oid, 'DELETE')) as detalhe
  from tabs t
),
d3 as (   -- funções de segurança, P13 e a RPC do ERP: SÓ metadados (o código das funções NÃO é exibido)
  select 'D3 funcao', f.nspname || '.' || f.proname || '(' || pg_get_function_identity_arguments(f.oid) || ')', null::boolean, '',
         'seguranca=' || case when f.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end
         || '; search_path=' || coalesce((select substr(c, 13) from unnest(f.proconfig) c where c like 'search_path=%' limit 1), '(não fixado)')
         || '; retorna=' || f.prorettype::regtype
         || '; quem_executa=' || coalesce((select string_agg(e.papel, ', ' order by e.papel) from fn_exec e where e.nspname = f.nspname and e.proname = f.proname), '-')
  from fn f
),
d4 as (   -- políticas de users, empresas e metas_financeiras (texto completo)
  select 'D4 politica', p.tablename || '.' || p.policyname, null::boolean, '',
         'permissiva=' || p.permissive || '; papeis=' || array_to_string(p.roles, '/') || '; comando=' || p.cmd
         || '; using=' || coalesce(p.qual, '-') || '; with_check=' || coalesce(p.with_check, '-')
  from pol p where p.tablename in ('users', 'empresas', 'metas_financeiras')
),
d5 as (   -- agendamentos dentro do banco (o pg_cron não existe; aqui ficam as outras formas)
  select 'D5 agendamento', 'extensão: ' || extname, null::boolean, '', 'versão ' || extversion from pg_extension where extname in ('pg_cron', 'pg_net', 'http', 'pg_timetable', 'pgmq')
  union all select 'D5 agendamento', 'esquema: ' || nspname, null, '', 'existe' from pg_namespace where nspname in ('cron', 'net', 'supabase_functions', 'pgmq')
  union all select 'D5 agendamento', 'gatilho que chama HTTP: ' || t.tgrelid::regclass || '.' || t.tgname, null, '', p.proname
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal and (p.prosrc ilike '%net.http%' or p.prosrc ilike '%http_post%' or p.prosrc ilike '%http_get%' or p.proname = 'http_request')
  union all select 'D5 agendamento', 'event trigger: ' || evtname, null, '', evtevent || ' / ' || pg_get_userbyid(evtowner) from pg_event_trigger
),
d6 as (   -- permissões POR COLUNA dos papéis do navegador em users, empresas e metas (com o concedente)
  select 'D6 coluna', c.relname || '.' || at.attname, null::boolean, '',
         'papel=' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '; privilegio=' || a.privilege_type
         || '; pode_repassar=' || a.is_grantable || '; concedente=' || pg_get_userbyid(a.grantor) || '; dono_da_tabela=' || pg_get_userbyid(c.relowner)
  from pg_attribute at join pg_class c on c.oid = at.attrelid cross join lateral aclexplode(at.attacl) a
  where at.attrelid in (to_regclass('public.users'), to_regclass('public.empresas'), to_regclass('public.metas_financeiras')) and at.attnum > 0
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
),
d7 as (   -- permissões REPASSADAS por anon/authenticated (X02a/X02b). esperado_agora = se o objeto é tratado pelo 47
  select 'D7 repasse', r.objeto, null::boolean, case when r.escopo_47 then 'sim (bloqueia o 47)' else 'não (informativo)' end,
         'tipo=' || r.tipo || '; privilegio=' || r.privilegio || '; concedente=' || r.concedente || '; beneficiario=' || r.beneficiario
  from rep r
),
tudo as (
  select 1 as grupo, secao, item, ok, esperado_agora, detalhe from checklist
  union all select 2, * from d2 union all select 3, * from d3 union all select 4, * from d4
  union all select 5, * from d5 union all select 6, * from d6 union all select 7, * from d7
)
select secao, item, ok, esperado_agora, detalhe
from tudo
order by grupo, case secao when 'E0' then 1 when 'M' then 2 when 'U' then 3 when 'EM' then 4 when 'F' then 5 when 'P' then 6
                            when 'X' then 7 when 'R' then 8 when 'C' then 9 when 'AG' then 10 else 11 end, item;
