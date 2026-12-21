-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- TMP10 — SQL 56: GASTOS DO DIA (despesas avulsas com data: combustível, peça, compra do dia…)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- O que este SQL faz (e o que NÃO faz):
--   • CRIA 1 tabela nova: despesas_avulsas (data, onde foi gasto, valor). Cada gasto conta SÓ no dia em que
--     aconteceu — e por isso também na semana, no mês e em qualquer período que inclua aquele dia.
--   • Segurança: cada empresa só vê e mexe nos próprios gastos; vendedor externo não entra.
--   • Excluir pela tela = desativar (ativo = false); nada é apagado de verdade.
--   • NÃO altera despesas_fixas, o Fluxo de Caixa, Contas a Pagar nem nenhum outro módulo.
-- Pode ser rodado mais de uma vez (não duplica nada). Para desligar: 56-gastos-do-dia-reverter.sql
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.despesas_avulsas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  data date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  descricao text not null check (length(btrim(descricao)) between 1 and 200),
  valor numeric(14,2) not null check (valor > 0 and valor < 10000000),
  ativo boolean not null default true,
  criado_por uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists despesas_avulsas_empresa_data on public.despesas_avulsas (empresa_id, data) where ativo;

alter table public.despesas_avulsas enable row level security;
drop policy if exists tmp10_despesas_avulsas_ler on public.despesas_avulsas;
drop policy if exists tmp10_despesas_avulsas_criar on public.despesas_avulsas;
drop policy if exists tmp10_despesas_avulsas_alterar on public.despesas_avulsas;
create policy tmp10_despesas_avulsas_ler on public.despesas_avulsas for select to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));
create policy tmp10_despesas_avulsas_criar on public.despesas_avulsas for insert to authenticated
  with check (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));
create policy tmp10_despesas_avulsas_alterar on public.despesas_avulsas for update to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()))
  with check (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));

-- a tela só lê, cria e corrige (data, descrição, valor, desativar); ninguém apaga nem troca a empresa
revoke all on table public.despesas_avulsas from anon, authenticated;
grant select, insert on table public.despesas_avulsas to authenticated;
grant update (data, descricao, valor, ativo, updated_at) on table public.despesas_avulsas to authenticated;

select 'SQL 56 aplicado: tabela despesas_avulsas (Gastos do dia) pronta, com segurança por empresa' as resultado;
commit;
