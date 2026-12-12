-- TMP10 — ETAPA 0 — PÓS-VERIFICAÇÃO. SOMENTE LEITURA. Rode depois de cada fase. Nenhum token é mostrado.
-- RESULTADO ESPERADO no fim da Etapa 0: todas as 12 linhas da consulta 1 com "ok" = true.

-- 1) Checklist
select 'clientes_saas: RLS ligado' as item, (select relrowsecurity from pg_class where oid='public.clientes_saas'::regclass) as ok
union all select 'clientes_saas: sem acesso do navegador', not exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='clientes_saas' and grantee in ('anon','authenticated'))
union all select 'cofre: tabela existe', to_regclass('public.ml_account_tokens') is not null
union all select 'cofre: sem acesso do navegador', not exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='ml_account_tokens' and grantee in ('anon','authenticated'))
union all select 'cofre: backend sem DELETE/TRUNCATE (menor privilégio)', not exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='ml_account_tokens' and grantee='service_role' and privilege_type in ('DELETE','TRUNCATE'))
union all select 'cofre: sem políticas (só backend)', not exists (select 1 from pg_policies where schemaname='public' and tablename='ml_account_tokens')
union all select 'metas: sem acesso anon', not exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='metas_financeiras' and grantee = 'anon')
union all select 'metas: sem política aberta (true)', not exists (select 1 from pg_policies where schemaname='public' and tablename='metas_financeiras' and qual = 'true')
union all select 'ml_accounts: versão da credencial + guarda contra gravação pelo navegador', exists (select 1 from pg_trigger where tgname = 'tmp10_ml_tokens_guarda')
union all select 'ml_accounts: nenhum token real na tabela (fase final)', not exists (select 1 from public.ml_accounts where (access_token is not null and access_token <> '[protegido-no-cofre]') or (refresh_token is not null and refresh_token <> '[protegido-no-cofre]'))
-- access e refresh conferidos SEPARADAMENTE: cada marcador precisa da SUA credencial cifrada no cofre
union all select 'ml_accounts: todo marcador de ACCESS tem access cifrado no cofre', not exists (select 1 from public.ml_accounts a where a.access_token = '[protegido-no-cofre]' and not exists (select 1 from public.ml_account_tokens t where t.ml_account_id = a.id and t.access_token_cifrado is not null))
union all select 'ml_accounts: todo marcador de REFRESH tem refresh cifrado no cofre', not exists (select 1 from public.ml_accounts a where a.refresh_token = '[protegido-no-cofre]' and not exists (select 1 from public.ml_account_tokens t where t.ml_account_id = a.id and t.refresh_token_cifrado is not null));

-- 2) Conexões por conta (deve continuar: 4 Mercado Livre + 1 Shopee com autorização)
select a.nickname, a.platform, e.nome_empresa,
       (a.access_token is not null and a.access_token <> '[protegido-no-cofre]') as access_real_na_tabela,
       (a.refresh_token is not null and a.refresh_token <> '[protegido-no-cofre]') as refresh_real_na_tabela,
       (t.access_token_cifrado is not null) as access_no_cofre,
       (t.refresh_token_cifrado is not null) as refresh_no_cofre,
       coalesce(t.expires_at, a.expires_at) as validade
from public.ml_accounts a
left join public.empresas e on e.id = a.empresa_id
left join public.ml_account_tokens t on t.ml_account_id = a.id
order by e.nome_empresa, a.platform, a.nickname;
