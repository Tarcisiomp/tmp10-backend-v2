-- TMP10 — ETAPA 0 (segurança) — PRÉ-VERIFICAÇÃO. SOMENTE LEITURA: não altera nada e não mostra nenhum token/senha.
-- Rode ANTES dos arquivos 31 a 34. Supabase → SQL Editor → cole → Run. Uma única linha de resultado por consulta.

-- 1) Contas de marketplace: quantas têm token real, quantas já têm só o marcador do cofre (nenhum valor é mostrado)
select a.nickname, a.platform, a.active, e.nome_empresa,
       -- access e refresh conferidos SEPARADAMENTE (refresh real sozinho também é credencial real)
       (a.access_token is not null and a.access_token <> '[protegido-no-cofre]') as access_real_na_tabela,
       (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]') as refresh_real_na_tabela,
       ((a.access_token is not null and a.access_token <> '[protegido-no-cofre]')
         or (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]')) as alguma_credencial_real,
       (a.access_token = '[protegido-no-cofre]') as access_com_marcador,
       (a.refresh_token = '[protegido-no-cofre]') as refresh_com_marcador,
       a.expires_at
from public.ml_accounts a left join public.empresas e on e.id = a.empresa_id
order by e.nome_empresa, a.platform, a.nickname;

-- 2) clientes_saas: a coluna senha guarda texto puro ou hash? (só formato e tamanho — o conteúdo NÃO é exibido)
select count(*) as linhas,
       count(*) filter (where senha is null or senha = '') as sem_senha,
       count(*) filter (where senha ~ '^\$2[aby]\$\d\d\$') as parece_bcrypt,
       count(*) filter (where senha ~ '^[0-9a-f]{64}$') as parece_sha256,
       count(*) filter (where senha is not null and senha <> '' and senha !~ '^\$2[aby]\$\d\d\$' and senha !~ '^[0-9a-f]{64}$') as provavel_texto_puro
from public.clientes_saas;

-- 3) Estado atual das 3 tabelas que a Etapa 0 corrige
select c.relname as tabela, c.relrowsecurity as rls_ligado,
       (select string_agg(distinct grantee || ':' || privilege_type, ', ') from information_schema.role_table_grants g
         where g.table_schema = 'public' and g.table_name = c.relname and g.grantee in ('anon','authenticated')) as acessos_navegador,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as politicas
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('clientes_saas','metas_financeiras','ml_accounts','ml_account_tokens');

-- 4) metas_financeiras: quantas linhas existem (a tabela não é usada pelo ERP, admin, site nem backend)
select count(*) as linhas_metas from public.metas_financeiras;

-- 5) Pré-requisito do PUSH_EXIGIR_SESSAO=1: usuários ativos SEM login do Supabase Auth (ficariam sem notificação)
select count(*) filter (where active and auth_id is null) as ativos_sem_login_novo,
       count(*) filter (where active) as ativos
from public.users;
