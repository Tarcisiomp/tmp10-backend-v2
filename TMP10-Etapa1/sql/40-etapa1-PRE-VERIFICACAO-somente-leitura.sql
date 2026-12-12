-- TMP10 — ETAPA 1 (Central de Comandos IA) — PRÉ-VERIFICAÇÃO. SOMENTE LEITURA.
-- Todos os itens devem dar "ok = true" antes do 41.
-- Os 2 itens "INFORMATIVO" (Etapa 0) NÃO bloqueiam (decisão do Tarcisio, 12/12/2026): o SQL 41/44 não depende do cofre
-- de tokens, e a Central fica limitada a consultas e SIMULAÇÃO. Isso NÃO significa Etapa 0 concluída: a resposta real
-- (sim/não) aparece no texto do item. Execução real em marketplace só depois da Etapa 0 concluída e com nova autorização.
select 'INFORMATIVO (não bloqueia) — Etapa 0: cofre de tokens existe? ' || case when to_regclass('public.ml_account_tokens') is not null then 'SIM' else 'NÃO' end as item, true as ok
union all select 'INFORMATIVO (não bloqueia) — Etapa 0: nenhum token real em ml_accounts (access nem refresh)? ' || case when not exists (select 1 from public.ml_accounts where (access_token is not null and access_token <> '[protegido-no-cofre]') or (refresh_token is not null and refresh_token <> '[protegido-no-cofre]')) then 'SIM' else 'NÃO' end, true
union all select 'empresas.id é uuid', (select data_type = 'uuid' from information_schema.columns where table_schema='public' and table_name='empresas' and column_name='id')
union all select 'users.id é uuid', (select data_type = 'uuid' from information_schema.columns where table_schema='public' and table_name='users' and column_name='id')
union all select 'ml_accounts.id é uuid', (select data_type = 'uuid' from information_schema.columns where table_schema='public' and table_name='ml_accounts' and column_name='id')
union all select 'gen_random_uuid disponível', exists (select 1 from pg_proc where proname = 'gen_random_uuid')
union all select 'users tem empresa_id e active (usados na prova de aprovação)', (select count(*) = 2 from information_schema.columns where table_schema='public' and table_name='users' and column_name in ('empresa_id','active'))
union all select 'PostgreSQL 11+ (sha256 nativo para a auditoria encadeada)', current_setting('server_version_num')::int >= 110000
-- as 11 tabelas criadas pelos scripts, na ordem: 9 do SQL 41 + 2 do SQL 44
union all select 'nomes livres: as 9 tabelas do SQL 41 ainda não existem', not exists (select 1 from information_schema.tables where table_schema='public' and table_name in ('comandos','comandos_itens','comandos_eventos','comandos_config','comandos_empresa','permissoes_usuario','aprovacao_pins','comandos_aprovacoes','comandos_recibos'))
union all select 'nomes livres: as 2 tabelas do SQL 44 ainda não existem', not exists (select 1 from information_schema.tables where table_schema='public' and table_name in ('comandos_recibos_envios','comandos_recibos_confirmacoes'));
