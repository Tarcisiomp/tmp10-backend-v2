-- ============================================================================================================
-- TMP10 — ETAPA 0.9 — CONFERÊNCIA COMPLETA DO SQL 33 (cofre de tokens) — SOMENTE LEITURA
-- ============================================================================================================
-- Para que serve: o SQL 33 que foi executado no Supabase não era uma cópia literal do arquivo original
-- (docs/sql/33-ml-account-tokens-criar.sql). Algumas partes já foram conferidas em 12/12/2026 (RLS, políticas,
-- acesso do navegador, 14 colunas, gatilho, função, tokens_versao, restrição de estado). Este arquivo confere TUDO o
-- que o original cria — inclusive o que ainda não tinha sido conferido — e mostra uma linha por item:
--   item | esperado | encontrado | ok
-- Todas as linhas com ok = true  → o banco está compatível com o SQL 33 original. Nada precisa ser refeito.
-- Qualquer ok = false           → NÃO corrija sozinho. Envie o resultado para análise.
--
-- GARANTIAS: só faz SELECT em catálogos do PostgreSQL (pg_catalog). NÃO lê nenhuma linha das
-- tabelas ml_accounts ou ml_account_tokens (nenhum token, nem cifrado, nem contagem). Não altera nada. Pode rodar
-- quantas vezes quiser.
-- COMO RODAR: Supabase → SQL Editor → New query → cole TUDO → Run. Envie a tabela de resultado inteira.
-- ============================================================================================================
with
esperado_colunas(pos, coluna, tipo, nulo, padrao) as (values
  ( 1, 'id',                    'uuid',                     'NO',  'gen_random_uuid()'),
  ( 2, 'ml_account_id',         'uuid',                     'NO',  null),
  ( 3, 'access_token_cifrado',  'text',                     'YES', null),
  ( 4, 'refresh_token_cifrado', 'text',                     'YES', null),
  ( 5, 'expires_at',            'timestamp with time zone', 'YES', null),
  ( 6, 'chave_versao',          'text',                     'NO',  '''v1''::text'),
  ( 7, 'renovacao_ate',         'timestamp with time zone', 'YES', null),
  ( 8, 'renovacao_dono',        'text',                     'YES', null),
  ( 9, 'estado',                'text',                     'NO',  '''ok''::text'),
  (10, 'estado_motivo',         'text',                     'YES', null),
  (11, 'estado_em',             'timestamp with time zone', 'YES', null),
  (12, 'recusas_renovacao',     'integer',                  'NO',  '0'),
  (13, 'criado_em',             'timestamp with time zone', 'NO',  'now()'),
  (14, 'atualizado_em',         'timestamp with time zone', 'NO',  'now()')
),
tabela as (select to_regclass('public.ml_account_tokens') as oid),
contas as (select to_regclass('public.ml_accounts') as oid),
-- colunas lidas de pg_attribute (catálogo): funciona para qualquer papel — information_schema só mostraria as colunas
-- em que quem roda tem permissão, e isso daria um resultado falso para quem não é o dono.
colunas_de(tabela_oid, coluna, tipo, nulo, padrao) as (
  select a.attrelid, a.attname::text, format_type(a.atttypid, a.atttypmod), case when a.attnotnull then 'NO' else 'YES' end,
         pg_get_expr(d.adbin, d.adrelid)
  from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attnum > 0 and not a.attisdropped
),
reais as (select coluna, tipo, nulo, padrao from colunas_de where tabela_oid = (select oid from tabela)),
cmp_colunas as (
  select coalesce(e.coluna, r.coluna) as coluna, e.tipo as tipo_e, r.tipo as tipo_r, e.nulo as nulo_e, r.nulo as nulo_r,
         e.padrao as padrao_e, r.padrao as padrao_r
  from esperado_colunas e full join reais r on r.coluna = e.coluna
),
func as (
  select p.oid, p.prosecdef, p.proconfig, l.lanname, p.prorettype::regtype::text as retorno,
         -- corpo normalizado: minúsculas, sem comentários "--", sem espaços e sem ";" no fim — assim o texto do
         -- arquivo original e o texto executado (maiúsculas, outra quebra de linha) ficam iguais se o conteúdo for igual.
         md5(rtrim(regexp_replace(regexp_replace(lower(p.prosrc), '--[^\n]*', '', 'g'), '\s+', '', 'g'), ';')) as corpo_md5
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
  where n.nspname = 'public' and p.proname = 'tmp10_ml_tokens_guarda' and p.pronargs = 0
),
gat as (
  select t.tgname, t.tgenabled, t.tgtype, t.tgfoid
  from pg_trigger t where t.tgrelid = (select oid from contas) and t.tgname = 'tmp10_ml_tokens_guarda' and not t.tgisinternal
),
itens(ordem, item, esperado, encontrado, ok) as (
  -- 1. tabela
  select 1, 'tabela public.ml_account_tokens existe', 'sim',
         case when (select oid from tabela) is null then 'não' else 'sim' end, (select oid from tabela) is not null
  -- 2. colunas
  union all select 2, 'quantidade de colunas', '14', (select count(*)::text from reais), (select count(*) from reais) = 14
  union all select 3, 'colunas faltando (estão no original e não no banco)', '(nenhuma)',
         coalesce((select string_agg(coluna, ', ' order by coluna) from cmp_colunas where tipo_r is null), '(nenhuma)'),
         not exists (select 1 from cmp_colunas where tipo_r is null)
  union all select 4, 'colunas a mais (estão no banco e não no original)', '(nenhuma)',
         coalesce((select string_agg(coluna, ', ' order by coluna) from cmp_colunas where tipo_e is null), '(nenhuma)'),
         not exists (select 1 from cmp_colunas where tipo_e is null)
  union all select 5, 'colunas com tipo, obrigatoriedade ou valor padrão diferente do original', '(nenhuma)',
         coalesce((select string_agg(coluna || ' [' || coalesce(tipo_r,'?') || ' / nulo=' || coalesce(nulo_r,'?') || ' / padrão=' || coalesce(padrao_r,'(sem)') || ']', '; ' order by coluna)
                   from cmp_colunas where tipo_e is not null and tipo_r is not null
                     and (tipo_e <> tipo_r or nulo_e <> nulo_r or coalesce(padrao_e,'') <> coalesce(padrao_r,''))), '(nenhuma)'),
         not exists (select 1 from cmp_colunas where tipo_e is not null and tipo_r is not null
                     and (tipo_e <> tipo_r or nulo_e <> nulo_r or coalesce(padrao_e,'') <> coalesce(padrao_r,'')))
  -- 3. restrições
  union all select 6, 'chave primária em (id)', 'sim',
         case when exists (select 1 from pg_constraint where conrelid = (select oid from tabela) and contype = 'p'
                           and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)') then 'sim' else 'não' end,
         exists (select 1 from pg_constraint where conrelid = (select oid from tabela) and contype = 'p' and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)')
  union all select 7, 'ml_account_id único (o backend grava com upsert por conta)', 'UNIQUE (ml_account_id)',
         coalesce((select string_agg(pg_get_constraintdef(oid), '; ') from pg_constraint where conrelid = (select oid from tabela) and contype = 'u'), '(nenhuma)'),
         exists (select 1 from pg_constraint where conrelid = (select oid from tabela) and contype = 'u' and pg_get_constraintdef(oid) = 'UNIQUE (ml_account_id)')
  union all select 8, 'ml_account_id aponta para ml_accounts(id) e apaga junto (cascata)', 'FOREIGN KEY (ml_account_id) REFERENCES ml_accounts(id) ON DELETE CASCADE',
         coalesce((select string_agg(pg_get_constraintdef(oid), '; ') from pg_constraint where conrelid = (select oid from tabela) and contype = 'f'), '(nenhuma)'),
         exists (select 1 from pg_constraint where conrelid = (select oid from tabela) and contype = 'f'
                 and confrelid = (select oid from contas) and confdeltype = 'c'
                 and pg_get_constraintdef(oid) like 'FOREIGN KEY (ml_account_id) REFERENCES %ml_accounts(id) ON DELETE CASCADE')
  union all select 9, 'estado aceita só ok / pendente / reconectar', 'CHECK com os 3 estados',
         coalesce((select string_agg(pg_get_constraintdef(oid), '; ') from pg_constraint where conrelid = (select oid from tabela) and contype = 'c'), '(nenhuma)'),
         (select count(*) from pg_constraint where conrelid = (select oid from tabela) and contype = 'c') = 1
         and exists (select 1 from pg_constraint where conrelid = (select oid from tabela) and contype = 'c'
                     and pg_get_constraintdef(oid) = 'CHECK ((estado = ANY (ARRAY[''ok''::text, ''pendente''::text, ''reconectar''::text])))')
  -- 4. proteção de acesso
  union all select 10, 'RLS ligado no cofre', 'true', coalesce((select relrowsecurity::text from pg_class where oid = (select oid from tabela)), '?'),
         coalesce((select relrowsecurity from pg_class where oid = (select oid from tabela)), false)
  union all select 11, 'políticas de RLS no cofre (nenhuma = ninguém do navegador passa)', '0',
         (select count(*)::text from pg_policy where polrelid = (select oid from tabela)),
         (select count(*) from pg_policy where polrelid = (select oid from tabela)) = 0
  union all select 12, 'privilégios do navegador (anon / authenticated / PUBLIC) no cofre', '(nenhum)',
         coalesce((select string_agg(distinct coalesce(nullif(a.grantee::regrole::text, '-'), 'PUBLIC') || ':' || a.privilege_type, ', ')
                   from pg_class c, aclexplode(c.relacl) a
                   where c.oid = (select oid from tabela)
                     and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon','authenticated')))), '(nenhum)'),
         not exists (select 1 from pg_class c, aclexplode(c.relacl) a
                     where c.oid = (select oid from tabela)
                       and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon','authenticated'))))
  union all select 13, 'backend (service_role) pode LER, CRIAR e ATUALIZAR linhas do cofre', 'SELECT, INSERT, UPDATE = sim',
         case when not exists (select 1 from pg_roles where rolname = 'service_role') then 'papel service_role não existe'
              else 'SELECT=' || has_table_privilege('service_role', (select oid from tabela), 'SELECT')::text
                || ' INSERT=' || has_table_privilege('service_role', (select oid from tabela), 'INSERT')::text
                || ' UPDATE=' || has_table_privilege('service_role', (select oid from tabela), 'UPDATE')::text end,
         exists (select 1 from pg_roles where rolname = 'service_role')
         and has_table_privilege('service_role', (select oid from tabela), 'SELECT')
         and has_table_privilege('service_role', (select oid from tabela), 'INSERT')
         and has_table_privilege('service_role', (select oid from tabela), 'UPDATE')
  union all select 14, 'backend (service_role) NÃO pode APAGAR nem ESVAZIAR o cofre', 'DELETE, TRUNCATE = não',
         case when not exists (select 1 from pg_roles where rolname = 'service_role') then 'papel service_role não existe'
              else 'DELETE=' || has_table_privilege('service_role', (select oid from tabela), 'DELETE')::text
                || ' TRUNCATE=' || has_table_privilege('service_role', (select oid from tabela), 'TRUNCATE')::text end,
         exists (select 1 from pg_roles where rolname = 'service_role')
         and not has_table_privilege('service_role', (select oid from tabela), 'DELETE')
         and not has_table_privilege('service_role', (select oid from tabela), 'TRUNCATE')
  union all select 15, 'comentário da tabela igual ao original', 'TMP10 Etapa 0: tokens ML/Shopee criptografados (AES-256-GCM). Acesso SOMENTE do backend (service_role).',
         coalesce(obj_description((select oid from tabela), 'pg_class'), '(sem comentário)'),
         obj_description((select oid from tabela), 'pg_class') = 'TMP10 Etapa 0: tokens ML/Shopee criptografados (AES-256-GCM). Acesso SOMENTE do backend (service_role).'
  -- 5. ml_accounts.tokens_versao
  union all select 16, 'ml_accounts.tokens_versao (bigint, obrigatório, padrão 0)', 'bigint / NO / 0',
         coalesce((select tipo || ' / ' || nulo || ' / ' || coalesce(padrao, '(sem)') from colunas_de
                   where tabela_oid = (select oid from contas) and coluna = 'tokens_versao'), '(coluna não existe)'),
         exists (select 1 from colunas_de where tabela_oid = (select oid from contas) and coluna = 'tokens_versao'
                 and tipo = 'bigint' and nulo = 'NO' and padrao = '0')
  -- 6. função do gatilho
  union all select 17, 'função public.tmp10_ml_tokens_guarda() existe (plpgsql, retorna trigger)', 'plpgsql / trigger',
         coalesce((select lanname || ' / ' || retorno from func), '(não existe)'),
         exists (select 1 from func where lanname = 'plpgsql' and retorno = 'trigger')
  union all select 18, 'conteúdo da função igual ao do SQL 33 original (comparado sem maiúsculas, espaços e comentários)', '9ed5a2b0b25ea168d25f7d5734f5fdff',
         coalesce((select corpo_md5 from func), '(não existe)'),
         exists (select 1 from func where corpo_md5 = '9ed5a2b0b25ea168d25f7d5734f5fdff')
  union all select 19, 'função roda com o papel de quem chamou (não é SECURITY DEFINER) e sem configuração extra', 'SECURITY INVOKER / sem config',
         coalesce((select case when prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end || ' / ' || coalesce(array_to_string(proconfig, ','), 'sem config') from func), '(não existe)'),
         exists (select 1 from func where not prosecdef and proconfig is null)
  union all select 20, 'navegador (anon / authenticated / PUBLIC) NÃO pode executar a função diretamente', 'EXECUTE = não para os 3',
         coalesce((select 'anon=' || has_function_privilege('anon', oid, 'EXECUTE')::text
                       || ' authenticated=' || has_function_privilege('authenticated', oid, 'EXECUTE')::text
                       || ' PUBLIC=' || exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = func.oid), acldefault('f', (select proowner from pg_proc where oid = func.oid)))) a
                                                where a.grantee = 0 and a.privilege_type = 'EXECUTE')::text
                   from func), '(não existe)'),
         exists (select 1 from func)
         and not exists (select 1 from func where has_function_privilege('anon', oid, 'EXECUTE') or has_function_privilege('authenticated', oid, 'EXECUTE'))
         and not exists (select 1 from func, aclexplode(coalesce((select proacl from pg_proc where oid = func.oid), acldefault('f', (select proowner from pg_proc where oid = func.oid)))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE')
  -- 7. gatilho
  union all select 21, 'gatilho tmp10_ml_tokens_guarda em ml_accounts: ANTES de INSERT e UPDATE, por linha, ligado', 'BEFORE / INSERT+UPDATE / ROW / ligado',
         coalesce((select case when tgtype & 2 = 2 then 'BEFORE' else 'AFTER' end
                       || ' / ' || concat_ws('+', case when tgtype & 4 = 4 then 'INSERT' end, case when tgtype & 16 = 16 then 'UPDATE' end, case when tgtype & 8 = 8 then 'DELETE' end)
                       || ' / ' || case when tgtype & 1 = 1 then 'ROW' else 'STATEMENT' end
                       || ' / ' || case tgenabled when 'O' then 'ligado' when 'D' then 'DESLIGADO' else 'modo ' || tgenabled::text end
                   from gat), '(não existe)'),
         exists (select 1 from gat where tgtype = 23 and tgenabled = 'O')
  union all select 22, 'gatilho chama a função public.tmp10_ml_tokens_guarda()', 'sim',
         case when exists (select 1 from gat join func on func.oid = gat.tgfoid) then 'sim' else 'não' end,
         exists (select 1 from gat join func on func.oid = gat.tgfoid)
  -- 8. informativo (não decide nada): outros gatilhos e outros papéis com acesso ao cofre
  union all select 90, 'INFORMATIVO — gatilhos na tabela do cofre', '(nenhum no original)',
         coalesce((select string_agg(tgname, ', ') from pg_trigger where tgrelid = (select oid from tabela) and not tgisinternal), '(nenhum)'), null
  union all select 91, 'INFORMATIVO — papéis com algum privilégio no cofre', '(postgres e service_role, no mínimo)',
         coalesce((select string_agg(distinct coalesce(nullif(a.grantee::regrole::text, '-'), 'PUBLIC'), ', ')
                   from pg_class c, aclexplode(c.relacl) a where c.oid = (select oid from tabela)), '(nenhum)'), null
)
select item, esperado, encontrado, ok from itens order by ordem;
