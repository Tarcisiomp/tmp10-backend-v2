/* ============================================================================================================
   TMP10 - EDITAR ANUNCIO - SQL 59 - PRE-TESTE (SOMENTE LEITURA). UM unico SELECT: nao grava nada.
   Rodar no SQL Editor do Supabase ANTES do 59. As linhas P precisam sair ok = true.
   ============================================================================================================ */
select 'P1 SQL 50 aplicado (funcao promocoes_conta_da_empresa)' as item, to_regprocedure('public.promocoes_conta_da_empresa()') is not null as ok
union all select 'P2 tabela anuncios_alteracoes ainda nao existe', to_regclass('public.anuncios_alteracoes') is null
union all select 'P3 papel service_role', exists (select 1 from pg_roles where rolname = 'service_role')
union all select 'P4 gen_random_uuid disponivel', exists (select 1 from pg_proc where proname = 'gen_random_uuid');
