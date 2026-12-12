-- TMP10 — REVERTE o 32: volta clientes_saas ao estado de 11/12/2026 (RLS desligado e acesso total para anon/authenticated).
-- ATENÇÃO: isso REABRE a tabela (inclusive a coluna senha) para qualquer pessoa com a chave pública. Use só se algo quebrou.
-- TRAVA: só roda se, NA MESMA EXECUÇÃO, a confirmação abaixo vier antes (descomente a linha do set_config):
--   select set_config('tmp10.confirmo_reabrir_clientes_saas', 'sim', true);
-- Sem ela o script aborta e não muda nada.
begin;
-- select set_config('tmp10.confirmo_reabrir_clientes_saas', 'sim', true);
do $$
begin
  if coalesce(current_setting('tmp10.confirmo_reabrir_clientes_saas', true), '') <> 'sim' then
    raise exception 'REVERSÃO RECUSADA: confirme com set_config(''tmp10.confirmo_reabrir_clientes_saas'',''sim'',true) — isso reexpõe a coluna senha.';
  end if;
end $$;
grant all on table public.clientes_saas to anon, authenticated;
alter table public.clientes_saas disable row level security;
commit;
