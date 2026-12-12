-- TMP10 — PÓS-VERIFICAÇÃO do 44 (fila da testemunha). SOMENTE LEITURA. Esperado: todas as linhas = true.
select 'fila: tabelas existem com RLS e sem política' as item,
  (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('comandos_recibos_envios','comandos_recibos_confirmacoes') and c.relrowsecurity) = 2
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('comandos_recibos_envios','comandos_recibos_confirmacoes')) as ok
union all select 'fila: navegador sem nenhum acesso', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public'
  and table_name in ('comandos_recibos_envios','comandos_recibos_confirmacoes') and grantee in ('anon','authenticated','PUBLIC'))
union all select 'fila: backend só LÊ as tabelas (escreve só pelas funções)', not exists (select 1 from information_schema.role_table_grants where table_schema = 'public'
  and table_name in ('comandos_recibos_envios','comandos_recibos_confirmacoes') and grantee = 'service_role' and privilege_type <> 'SELECT')
union all select 'fila: backend NÃO emite recibo solto (sem fila)', not has_function_privilege('service_role', 'public.tmp10_cmd_emitir_recibo(uuid)', 'EXECUTE')
union all select 'fila: backend executa as 5 funções da testemunha',
  has_function_privilege('service_role', 'public.tmp10_cmd_testemunha_emitir(uuid, text[])', 'EXECUTE')
  and has_function_privilege('service_role', 'public.tmp10_cmd_testemunha_pegar(text, integer, integer)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.tmp10_cmd_testemunha_resultado(bigint, text, text, boolean, text, text)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.tmp10_cmd_testemunha_confirmar(uuid, integer, text, uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.tmp10_cmd_testemunha_situacao(uuid)', 'EXECUTE')
union all select 'fila: navegador não executa as funções da testemunha',
  not has_function_privilege('anon', 'public.tmp10_cmd_testemunha_emitir(uuid, text[])', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.tmp10_cmd_testemunha_confirmar(uuid, integer, text, uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.tmp10_cmd_testemunha_situacao(uuid)', 'EXECUTE')
union all select 'fila: envios sem apagar/voltar e confirmações imutáveis (gatilhos)',
  (select count(*) from pg_trigger where tgname in ('tmp10_cmd_envio_regras','tmp10_cmd_envios_sem_truncate','tmp10_cmd_confirmacoes_sem_alterar','tmp10_cmd_confirmacoes_sem_truncate')) = 4
union all select 'fila: todo recibo tem a sua fila de envio', not exists (select 1 from public.comandos_recibos r
  where not exists (select 1 from public.comandos_recibos_envios e where e.recibo_id = r.id));
