-- Desfaz o SQL 63: o sistema volta a cobrar o imposto só sobre o valor da venda.
-- (o cadastro repetido que foi tirado não volta: era cópia)
begin;
drop table if exists public.imposto_vigencias;
alter table public.ml_orders drop column if exists frete_cliente;
commit;
select 'SQL 63 desfeito' as resultado;
