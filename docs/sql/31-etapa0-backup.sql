-- TMP10 — ETAPA 0 — BACKUP antes das mudanças de segurança.
--
-- O QUE FAZ (só ACRESCENTA): cria o schema privado tmp10_backup (o navegador e a API pública não enxergam) e copia
--   ml_accounts, clientes_saas (SEM a coluna senha) e metas_financeiras como estão agora. Nada muda nas tabelas originais.
--
-- IMPORTANTE SOBRE OS TOKENS: o Mercado Livre e a Shopee trocam o refresh_token a cada renovação (de horas em horas).
--   Por isso a cópia de tokens deste backup fica VELHA rápido e NÃO serve para restaurar conexões depois de algumas horas.
--   A volta segura dos tokens é pela rota "restaurar-legado" do backend (página /seguranca/cofre), que usa o cofre.
--   Este backup serve para restaurar os DEMAIS campos (apelidos, empresa, ativo) se algo der errado.
--
-- ANTES: confira também em Supabase → Database → Backups se existe backup diário recente (plano Pro).
-- COMO APLICAR: SQL Editor → cole o arquivo inteiro → Run. Pode rodar mais de uma vez (não duplica).
-- DEPOIS DA ETAPA 0 VALIDADA: apague as cópias com tokens (ver LEIA-ME, passo "Descarte seguro").

begin;
create schema if not exists tmp10_backup;
revoke all on schema tmp10_backup from public, anon, authenticated;

create table if not exists tmp10_backup.ml_accounts_etapa0 as table public.ml_accounts;
-- clientes_saas SEM a coluna senha (senha em texto puro não vai para backup — deve ser considerada comprometida)
create table if not exists tmp10_backup.clientes_saas_etapa0 as
  select id, empresa, nome, email, whatsapp, usuario, status, modulos, vencimento, ultimo_pagamento, created_at from public.clientes_saas;
create table if not exists tmp10_backup.metas_financeiras_etapa0 as table public.metas_financeiras;

revoke all on all tables in schema tmp10_backup from public, anon, authenticated;
alter table tmp10_backup.ml_accounts_etapa0 enable row level security;
alter table tmp10_backup.clientes_saas_etapa0 enable row level security;
alter table tmp10_backup.metas_financeiras_etapa0 enable row level security;
commit;

-- Conferência (deve mostrar as mesmas quantidades das tabelas originais):
select 'ml_accounts' as tabela, (select count(*) from public.ml_accounts) as original, (select count(*) from tmp10_backup.ml_accounts_etapa0) as backup
union all select 'clientes_saas', (select count(*) from public.clientes_saas), (select count(*) from tmp10_backup.clientes_saas_etapa0)
union all select 'metas_financeiras', (select count(*) from public.metas_financeiras), (select count(*) from tmp10_backup.metas_financeiras_etapa0);
