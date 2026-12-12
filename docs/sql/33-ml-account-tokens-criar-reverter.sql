-- TMP10 — REVERTE o 33: apaga o cofre de tokens e tira de ml_accounts a coluna tokens_versao e o gatilho de guarda.
-- SÓ RODE DEPOIS DE: (1) página /seguranca/cofre → "Voltar (restaurar legado)" concluído sem falhas;
--                    (2) TOKENS_MODO=legado no Railway e deploy feito; (3) status mostrando "Token na tabela = sim" em
--                        todas as contas conectadas.
-- PROTEÇÕES AUTOMÁTICAS (o script ABORTA e não remove nada — tudo ou nada, numa transação):
--   • se alguma conta em ml_accounts ainda tem o marcador [protegido-no-cofre] (o token real só existe no cofre:
--     apagar o cofre faria a conta perder a autorização);
--   • se alguma conta do cofre está 'pendente' (havia token novo ainda não confirmado).
-- ATENÇÃO (inevitável): voltar ao legado significa tokens de novo em ml_accounts — a tabela continua protegida pelo RLS
-- por empresa, mas o ERP do navegador volta a conseguir lê-los, como era antes da Etapa 0.
begin;
do $$
declare v_marcador int := 0; v_pendente int := 0;
begin
  if to_regclass('public.ml_account_tokens') is not null then
    select count(*) into v_marcador from public.ml_accounts
     where access_token = '[protegido-no-cofre]' or refresh_token = '[protegido-no-cofre]';
    execute 'select count(*) from public.ml_account_tokens where estado = ''pendente''' into v_pendente;
    if v_marcador > 0 then
      raise exception 'REVERSÃO RECUSADA: % conta(s) só têm o token no cofre. Rode antes "Voltar (restaurar legado)" no modo duplo.', v_marcador;
    end if;
    if v_pendente > 0 then
      raise exception 'REVERSÃO RECUSADA: % conta(s) com renovação pendente no cofre. Espere a reconciliação ou reconecte essas contas.', v_pendente;
    end if;
  end if;
end $$;
drop table if exists public.ml_account_tokens;
drop trigger if exists tmp10_ml_tokens_guarda on public.ml_accounts;
drop function if exists public.tmp10_ml_tokens_guarda();
alter table public.ml_accounts drop column if exists tokens_versao;
commit;
