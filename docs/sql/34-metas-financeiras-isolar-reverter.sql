-- TMP10 — REVERTE o 34: volta metas_financeiras ao comportamento de 11/12/2026 (aberta para todos, inclusive anon).
-- A coluna empresa_id é mantida (não atrapalha). Use só se algo quebrou.
begin;
drop policy if exists metas_financeiras_da_empresa on public.metas_financeiras;
create policy metas_financeiras_acesso_total on public.metas_financeiras for all to public using (true) with check (true);
grant all on table public.metas_financeiras to anon, authenticated;
commit;
