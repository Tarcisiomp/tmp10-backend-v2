-- TMP10 — ETAPA 0 — Isola metas_financeiras por empresa (estava com política "true" para todos, inclusive anon).
--
-- QUEM USA: ninguém hoje (conferido em 11/12/2026 no ERP, Super Admin, site e backend). Corrigido para quando for usada.
-- O QUE FAZ:
--   • acrescenta a coluna empresa_id (as linhas antigas ficam com empresa_id vazio → invisíveis no navegador; estão no backup);
--   • remove as políticas abertas e cria a política por empresa (mesma regra das outras tabelas: tmp10_seg.minha_empresa_id());
--   • tira todo acesso de anon; authenticated fica só com select/insert/update/delete (sem truncate).
-- PRÉ-REQUISITO: 31-etapa0-backup.sql aplicado.
-- PARA DESFAZER: 34-metas-financeiras-isolar-reverter.sql

begin;
set local lock_timeout = '10s';

alter table public.metas_financeiras add column if not exists empresa_id uuid references public.empresas(id);
create index if not exists metas_financeiras_empresa_idx on public.metas_financeiras (empresa_id);

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'metas_financeiras' loop
    execute format('drop policy %I on public.metas_financeiras', p.policyname);
  end loop;
end $$;

alter table public.metas_financeiras enable row level security;
create policy metas_financeiras_da_empresa on public.metas_financeiras
  for all to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id()))
  with check (empresa_id = (select tmp10_seg.minha_empresa_id()));

revoke all on table public.metas_financeiras from anon, authenticated;
grant select, insert, update, delete on table public.metas_financeiras to authenticated;
commit;

select policyname, cmd, roles, qual from pg_policies where schemaname='public' and tablename='metas_financeiras';
