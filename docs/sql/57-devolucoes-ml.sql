-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- TMP10 — SQL 57: DEVOLUÇÕES E CANCELAMENTOS DO MERCADO LIVRE (Etapa B)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- O que este SQL faz (e o que NÃO faz):
--   • CRIA 1 tabela nova: ml_devolucoes — uma linha por PEDIDO que teve reclamação, devolução ou cancelamento no ML,
--     com a situação, se o dinheiro voltou para o cliente e se a venda ficou ANULADA (reembolso total ou pedido
--     cancelado). Quem grava é só o backend do TMP10 (lendo a API oficial do ML).
--   • Segurança: cada empresa só LÊ os próprios registros; vendedor externo não lê; ninguém grava pela tela.
--   • NÃO altera ml_orders, estoque, lucro, DRE nem nenhum outro módulo (isso é a Etapa C, separada).
-- Pode ser rodado mais de uma vez. Para desligar: 57-devolucoes-ml-reverter.sql (não apaga nada).
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.ml_devolucoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  ml_account_id uuid,
  conta_apelido text,
  ml_order_id text not null,
  tipo text not null check (tipo in ('devolucao', 'cancelamento', 'reclamacao')),
  reclamacoes jsonb not null default '[]'::jsonb,
  aberta_em timestamptz,
  devolucao_situacao text,
  devolucao_subtipo text,
  devolucao_destino text,
  dinheiro text,
  pedido_status_ml text,
  data_venda timestamptz,
  valor_venda numeric(14,2),
  valor_pago numeric(14,2),
  valor_reembolsado numeric(14,2) not null default 0,
  anulada boolean not null default false,
  parcial boolean not null default false,
  sincronizado_em timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (empresa_id, ml_order_id)
);
create index if not exists ml_devolucoes_empresa_aberta on public.ml_devolucoes (empresa_id, aberta_em);
create index if not exists ml_devolucoes_empresa_anulada on public.ml_devolucoes (empresa_id, ml_order_id) where anulada;

alter table public.ml_devolucoes enable row level security;
drop policy if exists tmp10_ml_devolucoes_ler on public.ml_devolucoes;
create policy tmp10_ml_devolucoes_ler on public.ml_devolucoes for select to authenticated
  using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));

-- pela tela: SÓ LEITURA. Quem grava é o backend (chave de serviço).
revoke all on table public.ml_devolucoes from anon, authenticated;
grant select on table public.ml_devolucoes to authenticated;

select 'SQL 57 aplicado: tabela ml_devolucoes pronta (só leitura pela tela, separada por empresa)' as resultado;
commit;
