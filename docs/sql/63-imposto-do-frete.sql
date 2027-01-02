-- ═══════════════════════════════════════════════════════════════
-- TMP10 — SQL 63: IMPOSTO DO FRETE PAGO PELO CLIENTE + IMPOSTO COM DATA
-- ═══════════════════════════════════════════════════════════════
-- O que este SQL faz:
--   • ml_orders ganha 1 coluna nova (frete_cliente): quanto o cliente pagou de frete naquela venda.
--   • Nas vendas antigas da Shopee, calcula esse frete com o que já está gravado (total − taxa − líquido − frete da loja).
--   • CRIA a tabela imposto_vigencias: a % do imposto do produto e do frete, com a data em que começa a valer.
--     Até 31/12/2026: 17% no produto e 0% no frete (Simples). De 01/01/2027 em diante: o imposto de hoje no produto e 23% no frete.
--   • Tira o cadastro de imposto REPETIDO (fica o mais novo de cada empresa) e impede que repita.
-- NÃO altera o valor das vendas, estoque, anúncios nem promoções. Pode ser rodado mais de uma vez.
-- ═══════════════════════════════════════════════════════════════
begin;

alter table public.ml_orders add column if not exists frete_cliente numeric(12,2);

update public.ml_orders
   set frete_cliente = case when total_amount - sale_fee - paid_amount - coalesce(shipping_cost_ml, 0) > 0.05
                            then round((total_amount - sale_fee - paid_amount - coalesce(shipping_cost_ml, 0))::numeric, 2) else 0 end
 where platform = 'shopee' and frete_cliente is null and sale_fee > 0 and paid_amount is not null and total_amount is not null;

-- cadastro de imposto: um por empresa
delete from public.config_financeiro c using public.config_financeiro d
 where c.empresa_id = d.empresa_id and c.id <> d.id and (coalesce(c.updated_at, 'epoch'), c.id) < (coalesce(d.updated_at, 'epoch'), d.id);
create unique index if not exists config_financeiro_uma_por_empresa on public.config_financeiro (empresa_id);

create table if not exists public.imposto_vigencias (
  empresa_id uuid not null references public.empresas(id),
  desde date not null,
  produto_pct numeric(5,2) not null check (produto_pct >= 0 and produto_pct <= 100),
  frete_pct numeric(5,2) not null default 0 check (frete_pct >= 0 and frete_pct <= 100),
  usuario_nome text,
  atualizado_em timestamptz not null default now(),
  primary key (empresa_id, desde)
);
alter table public.imposto_vigencias enable row level security;
revoke all on table public.imposto_vigencias from public, anon, authenticated;
grant select, insert, update on table public.imposto_vigencias to service_role;

insert into public.imposto_vigencias (empresa_id, desde, produto_pct, frete_pct)
select empresa_id, date '2000-01-01', case when imposto_global = 25 then 17 else coalesce(imposto_global, 0) end, 0 from public.config_financeiro where empresa_id is not null
on conflict do nothing;
insert into public.imposto_vigencias (empresa_id, desde, produto_pct, frete_pct)
select empresa_id, date '2027-01-01', imposto_global, 23 from public.config_financeiro where empresa_id is not null and imposto_global = 25
on conflict do nothing;

commit;
select 'SQL 63 aplicado: imposto do frete pronto' as resultado,
  (select count(*) from public.ml_orders where frete_cliente > 0) as vendas_com_frete_do_cliente,
  (select count(*) from public.imposto_vigencias) as impostos_com_data;
