-- TMP10 — SQL 52 REVERTER: desliga o cadastro por foto/PDF SEM APAGAR NADA do que já foi gravado.
-- Remove a função de gravação e as regras da pasta privada (ninguém mais envia/abre por ali).
-- As tabelas fin_fornecedores, fin_compras, fin_documentos, as colunas novas de fin_contas_pagar e os arquivos
-- FICAM (contas, histórico de pagamentos e anexos não se perdem). As contas continuam no Contas a Pagar normal.
begin;
drop function if exists public.fin_cadastrar_compra(jsonb);
drop policy if exists tmp10_fin_documentos_ler on storage.objects;
drop policy if exists tmp10_fin_documentos_enviar on storage.objects;
select 'SQL 52 revertido: função e regras da pasta removidas; dados e arquivos preservados' as resultado;
commit;
