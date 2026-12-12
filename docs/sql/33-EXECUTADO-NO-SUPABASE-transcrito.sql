-- ============================================================================================================
-- TMP10 — ETAPA 0 — REGISTRO DO SQL 33 QUE FOI EXECUTADO NO SUPABASE (somente documentação — NÃO EXECUTAR)
-- ============================================================================================================
-- Origem: texto que o ChatGPT passou ao Tarcisio na conversa "Automação do Mercado Livre" e que foi colado no
-- SQL Editor do Supabase (resultado da conferência que veio junto: rls_ligado = true, politicas = 0,
-- acessos_navegador = 0). O próprio ChatGPT avisou depois: "o SQL 33 que te passei anteriormente não era uma cópia
-- literal do arquivo original do pacote".
-- Transcrito pelo Claude em 12/12/2026, lendo a conversa (somente leitura). Só a formatação foi copiada como estava;
-- nenhuma palavra foi alterada. O arquivo ORIGINAL continua sendo docs/sql/33-ml-account-tokens-criar.sql.
-- Para que serve: comparar com o original (ver TMP10-Etapa0.9/PENDENCIA-SQL33.md). A primeira instrução abaixo
-- PARA o script de propósito, para que ninguém execute este arquivo por engano.
-- ============================================================================================================
do $trava$ begin raise exception 'ARQUIVO SÓ DE REGISTRO (SQL 33 executado, transcrito). NÃO EXECUTAR. Use 36-etapa0-conferir-sql33-somente-leitura.sql para conferir.'; end $trava$;
-- ===== INÍCIO DO TEXTO EXECUTADO (sem alteração) =====
-- TMP10 — ETAPA 0 — Cria o COFRE de tokens.
-- Não migra tokens e não altera as conexões existentes.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ml_account_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ml_account_id uuid NOT NULL UNIQUE REFERENCES public.ml_accounts(id) ON DELETE CASCADE,
  access_token_cifrado text,
  refresh_token_cifrado text,
  expires_at timestamptz,
  chave_versao text NOT NULL DEFAULT 'v1',
  renovacao_ate timestamptz,
  renovacao_dono text,
  estado text NOT NULL DEFAULT 'ok'
    CHECK (estado IN ('ok','pendente','reconectar')),
  estado_motivo text,
  estado_em timestamptz,
  recusas_renovacao integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS renovacao_ate timestamptz;
ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS renovacao_dono text;
ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'ok';
ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS estado_motivo text;
ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS estado_em timestamptz;
ALTER TABLE public.ml_account_tokens
  ADD COLUMN IF NOT EXISTS recusas_renovacao integer NOT NULL DEFAULT 0;

ALTER TABLE public.ml_accounts
  ADD COLUMN IF NOT EXISTS tokens_versao bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.tmp10_ml_tokens_guarda()
RETURNS TRIGGER
LANGUAGE plpgsql AS $f$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF (
      NEW.access_token IS NOT NULL
      AND NEW.access_token <> '[protegido-no-cofre]'
      AND (TG_OP = 'INSERT' OR NEW.access_token IS DISTINCT FROM OLD.access_token)
    ) OR (
      NEW.refresh_token IS NOT NULL
      AND NEW.refresh_token <> '[protegido-no-cofre]'
      AND (TG_OP = 'INSERT' OR NEW.refresh_token IS DISTINCT FROM OLD.refresh_token)
    ) THEN
      RAISE EXCEPTION 'o navegador não pode gravar credenciais de marketplace';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.tokens_versao := 0;
  ELSE
    NEW.tokens_versao := OLD.tokens_versao
      + CASE
          WHEN NEW.access_token IS DISTINCT FROM OLD.access_token
            OR NEW.refresh_token IS DISTINCT FROM OLD.refresh_token
          THEN 1 ELSE 0
        END;
  END IF;

  RETURN NEW;
END;
$f$;

DROP TRIGGER IF EXISTS tmp10_ml_tokens_guarda ON public.ml_accounts;
CREATE TRIGGER tmp10_ml_tokens_guarda
BEFORE INSERT OR UPDATE ON public.ml_accounts
FOR EACH ROW
EXECUTE FUNCTION public.tmp10_ml_tokens_guarda();

REVOKE EXECUTE ON FUNCTION public.tmp10_ml_tokens_guarda()
FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.ml_account_tokens IS
'TMP10 Etapa 0: tokens ML/Shopee criptografados (AES-256-GCM). Acesso SOMENTE do backend (service_role).';

ALTER TABLE public.ml_account_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ml_account_tokens
FROM PUBLIC, anon, authenticated;

REVOKE DELETE, TRUNCATE ON TABLE public.ml_account_tokens
FROM service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.ml_account_tokens
TO service_role;

COMMIT;

-- Conferência
SELECT
  relname,
  relrowsecurity AS rls_ligado,
  (
    SELECT COUNT(*)
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'ml_account_tokens'
  ) AS politicas,
  (
    SELECT COUNT(*)
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name = 'ml_account_tokens'
      AND grantee IN ('anon', 'authenticated')
  ) AS acessos_navegador
FROM pg_class
WHERE oid = 'public.ml_account_tokens'::regclass;
-- ===== FIM DO TEXTO EXECUTADO =====
