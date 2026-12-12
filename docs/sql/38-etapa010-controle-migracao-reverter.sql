-- ============================================================================================================
-- TMP10 — ETAPA 0.10 — REVERTE o 38: apaga as tabelas de controle e de auditoria da migração.
-- ============================================================================================================
-- NÃO mexe em ml_accounts nem em ml_account_tokens (os tokens ficam onde estão).
-- PROTEÇÕES (o script ABORTA e não remove nada — tudo ou nada, numa transação):
--   • se alguma conta está com situacao = 'migrada' (ela lê do cofre): reverta cada conta antes pela rota
--     POST /api/seguranca/tokens/migracao/conta/:id/reverter;
--   • se alguma migração está em andamento;
--   • sem a confirmação abaixo (apagar a auditoria é definitivo). Descomente a linha do set_config:
--       select set_config('tmp10.confirmo_apagar_controle_migracao', 'sim', true);
-- Observação: mesmo sem estas tabelas o backend continua funcionando — no modo duplo, sem o controle, nenhuma conta
-- lê do cofre (todas leem da tabela).
-- ============================================================================================================
begin;
-- select set_config('tmp10.confirmo_apagar_controle_migracao', 'sim', true);
do $$
declare v_migradas int := 0; v_andamento int := 0;
begin
  if coalesce(current_setting('tmp10.confirmo_apagar_controle_migracao', true), '') <> 'sim' then
    raise exception 'REVERSÃO RECUSADA: confirme com set_config(''tmp10.confirmo_apagar_controle_migracao'',''sim'',true) — a auditoria será apagada.';
  end if;
  if to_regclass('public.ml_token_migracoes') is not null then
    execute 'select count(*) from public.ml_token_migracoes where situacao = ''migrada''' into v_migradas;
    execute 'select count(*) from public.ml_token_migracoes where situacao = ''em_andamento'' and trava_ate > now()' into v_andamento;
    if v_migradas > 0 then
      raise exception 'REVERSÃO RECUSADA: % conta(s) migrada(s) lendo do cofre. Reverta cada uma pela rota de reversão antes.', v_migradas;
    end if;
    if v_andamento > 0 then
      raise exception 'REVERSÃO RECUSADA: % migração(ões) em andamento. Espere terminar.', v_andamento;
    end if;
  end if;
end $$;
drop table if exists public.ml_token_migracao_eventos;
drop table if exists public.ml_token_migracoes;
drop function if exists public.tmp10_migracao_confere_empresa();
drop function if exists public.tmp10_migracao_eventos_somente_inclusao();
commit;
