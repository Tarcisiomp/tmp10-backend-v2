-- TMP10 — ETAPA 0 — Bloqueia a tabela legada clientes_saas (estava SEM RLS e com acesso total da chave pública "anon").
--
-- POR QUÊ: a chave anon fica no código do site (é pública). Com RLS desligado, qualquer pessoa conseguia ler a tabela
--   inteira — inclusive a coluna "senha" — e também alterar ou apagar as linhas.
-- QUEM USA: ninguém. Conferido em 11/12/2026: ERP (sistema.tmp10.com.br), Super Admin (admin.tmp10.com.br),
--   site (www.tmp10.com.br) e backend não fazem nenhuma referência a clientes_saas.
-- O QUE FAZ: liga o RLS (sem política = navegador sem acesso) e retira todos os acessos de anon e authenticated.
--   A tabela e os dados FICAM (nada é apagado). O backend (service_role) continua com acesso.
-- PRÉ-REQUISITO: 31-etapa0-backup.sql aplicado.
-- PARA DESFAZER: 32-clientes-saas-bloquear-reverter.sql
-- DEPOIS: a pré-verificação de 11/12/2026 mostrou 1 senha em TEXTO PURO. Considere-a comprometida: descubra onde ela é
--   usada e troque-a (ver LEIA-ME). A tabela não é apagada agora.

begin;
set local lock_timeout = '10s';
alter table public.clientes_saas enable row level security;
revoke all on table public.clientes_saas from anon, authenticated;
commit;

select relname, relrowsecurity as rls_ligado,
       (select count(*) from information_schema.role_table_grants g where g.table_schema='public' and g.table_name='clientes_saas' and g.grantee in ('anon','authenticated')) as acessos_navegador
from pg_class where oid = 'public.clientes_saas'::regclass;
