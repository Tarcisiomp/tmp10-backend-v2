-- ═══════════════════════════════════════════════════════════════
-- TMP10 — SQL 62: CAIXA DAS LOJAS (as contas do Mercado Livre e da Shopee num caixa só)
-- ═══════════════════════════════════════════════════════════════
-- O que este SQL faz (e o que NÃO faz):
--   • CRIA 3 tabelas novas: caixa_lojas (ligado desde quando), caixa_lojas_contas (última leitura de cada conta)
--     e caixa_lojas_movimentos (tudo que entrou e saiu; nada é apagado, erro se corrige com estorno).
--   • CRIA 4 funções usadas só pelo servidor: resumo, ligar, saída (com baixa do boleto junto) e estorno.
--   • Usa as Contas a Pagar e a pasta de documentos que já existem (SQL 52).
--   • NÃO altera o Fluxo de Caixa, as vendas, o estoque nem os anúncios. NÃO apaga nada.
-- Precisa do SQL 52 já aplicado. Pode ser rodado mais de uma vez. Para desfazer: 62-caixa-das-lojas-reverter.sql
-- ═══════════════════════════════════════════════════════════════
begin;

create table if not exists public.caixa_lojas (
  empresa_id uuid primary key references public.empresas(id),
  desde timestamptz not null,
  ligado_por uuid,
  created_at timestamptz not null default now()
);
create table if not exists public.caixa_lojas_contas (
  empresa_id uuid not null references public.empresas(id),
  conta_id uuid not null,
  nome text not null,
  plataforma text not null check (plataforma in ('mercadolivre', 'shopee')),
  a_liberar numeric(14,2),
  lido_em timestamptz,
  erro text,
  primary key (empresa_id, conta_id)
);
create table if not exists public.caixa_lojas_movimentos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  origem text not null check (origem in ('inicial', 'loja', 'saida', 'estorno')),
  chave text not null,                      -- impede lançar a mesma coisa duas vezes
  valor numeric(14,2) not null check (valor <> 0 and abs(valor) < 10000000), -- positivo entra, negativo sai
  em timestamptz not null default now(),
  conta_id uuid,
  motivo text,
  descricao text,
  pedido text,
  conta_pagar_id uuid references public.fin_contas_pagar(id) on delete set null,
  comprovante_path text,
  estorno_de uuid references public.caixa_lojas_movimentos(id),
  usuario_id uuid,
  usuario_nome text,
  created_at timestamptz not null default now(),
  constraint caixa_lojas_mov_pasta check (comprovante_path is null or split_part(comprovante_path, '/', 1) = empresa_id::text),
  constraint caixa_lojas_mov_sinal check (origem <> 'saida' or valor < 0)
);
create unique index if not exists caixa_lojas_mov_chave on public.caixa_lojas_movimentos (empresa_id, chave);
create unique index if not exists caixa_lojas_mov_estorno on public.caixa_lojas_movimentos (estorno_de) where estorno_de is not null;
create index if not exists caixa_lojas_mov_data on public.caixa_lojas_movimentos (empresa_id, em desc);

-- Segurança: só o servidor do TMP10 lê e grava (é ele quem confere a empresa da sessão e quem pode mexer no caixa)
alter table public.caixa_lojas enable row level security;
alter table public.caixa_lojas_contas enable row level security;
alter table public.caixa_lojas_movimentos enable row level security;
revoke all on table public.caixa_lojas, public.caixa_lojas_contas, public.caixa_lojas_movimentos from public, anon, authenticated;
grant select, insert, update on table public.caixa_lojas, public.caixa_lojas_contas to service_role;
grant select, insert on table public.caixa_lojas_movimentos to service_role;

-- ligar: grava a data e o saldo inicial de cada conta, tudo ou nada, uma vez só
create or replace function public.caixa_lojas_ligar(p_empresa uuid, p_desde timestamptz, p_saldos jsonb, p_usuario uuid, p_nome text)
returns void language plpgsql set search_path = public, pg_temp as $f$
declare s jsonb;
begin
  insert into caixa_lojas (empresa_id, desde, ligado_por) values (p_empresa, p_desde, p_usuario);
  for s in select * from jsonb_array_elements(p_saldos) loop
    insert into caixa_lojas_contas (empresa_id, conta_id, nome, plataforma) values (p_empresa, (s ->> 'conta_id')::uuid, s ->> 'nome', s ->> 'plataforma');
    if round((s ->> 'valor')::numeric, 2) <> 0 then
      insert into caixa_lojas_movimentos (empresa_id, origem, chave, valor, em, conta_id, descricao, usuario_id, usuario_nome)
      values (p_empresa, 'inicial', 'inicial:' || (s ->> 'conta_id'), round((s ->> 'valor')::numeric, 2), p_desde, (s ->> 'conta_id')::uuid, 'Saldo para começar', p_usuario, p_nome);
    end if;
  end loop;
end $f$;

-- saída: tira do caixa e, se for boleto, dá a baixa na mesma hora (ou faz as duas coisas, ou nenhuma)
create or replace function public.caixa_lojas_saida(p_empresa uuid, p jsonb)
returns uuid language plpgsql set search_path = public, pg_temp as $f$
declare b record; v numeric(14,2) := round((p ->> 'valor')::numeric, 2); m uuid; d date := (p ->> 'dia')::date; cp uuid := nullif(p ->> 'conta_pagar_id', '')::uuid;
begin
  if v is null or v <= 0 then raise exception 'CAIXA: valor inválido'; end if;
  if not exists (select 1 from caixa_lojas where empresa_id = p_empresa) then raise exception 'CAIXA: o caixa ainda não foi ligado'; end if;
  select id into m from caixa_lojas_movimentos where empresa_id = p_empresa and chave = 'saida:' || (p ->> 'id_operacao');
  if m is not null then return m; end if; -- toque duplo: não lança de novo
  if cp is not null then
    select * into b from fin_contas_pagar where id = cp and empresa_id = p_empresa for update;
    if not found then raise exception 'CAIXA: conta não encontrada'; end if;
    if b.status = 'pago' then raise exception 'CAIXA: esta conta já está paga'; end if;
    update fin_contas_pagar set status = 'pago', data_pagamento = d where id = cp;
  end if;
  insert into caixa_lojas_movimentos (empresa_id, origem, chave, valor, em, motivo, descricao, conta_pagar_id, comprovante_path, usuario_id, usuario_nome)
  values (p_empresa, 'saida', 'saida:' || (p ->> 'id_operacao'), -v, case when d = (now() at time zone 'America/Sao_Paulo')::date then now() else (d + time '12:00') at time zone 'America/Sao_Paulo' end,
    p ->> 'motivo', nullif(p ->> 'descricao', ''), cp, nullif(p ->> 'comprovante', ''), (p ->> 'usuario_id')::uuid, p ->> 'usuario_nome') returning id into m;
  return m;
end $f$;

-- estorno: devolve ao caixa e reabre o boleto
create or replace function public.caixa_lojas_estornar(p_empresa uuid, p_id uuid, p_usuario uuid, p_nome text)
returns uuid language plpgsql set search_path = public, pg_temp as $f$
declare o record; m uuid;
begin
  select * into o from caixa_lojas_movimentos where id = p_id and empresa_id = p_empresa;
  if not found or o.origem <> 'saida' then raise exception 'CAIXA: só dá para estornar uma saída'; end if;
  insert into caixa_lojas_movimentos (empresa_id, origem, chave, valor, em, motivo, descricao, conta_pagar_id, estorno_de, usuario_id, usuario_nome)
  values (p_empresa, 'estorno', 'estorno:' || p_id, -o.valor, now(), o.motivo, o.descricao, o.conta_pagar_id, p_id, p_usuario, p_nome) returning id into m;
  if o.conta_pagar_id is not null then
    update fin_contas_pagar set status = case when vencimento < (now() at time zone 'America/Sao_Paulo')::date then 'vencido' else 'pendente' end, data_pagamento = null where id = o.conta_pagar_id and empresa_id = p_empresa and status = 'pago';
  end if;
  return m;
exception when unique_violation then raise exception 'CAIXA: esta saída já foi estornada';
end $f$;

-- resumo de um período (p_ini até antes de p_fim) + saldo de agora
create or replace function public.caixa_lojas_resumo(p_empresa uuid, p_ini timestamptz, p_fim timestamptz)
returns jsonb language sql stable set search_path = public, pg_temp as $f$
  with m as (select * from caixa_lojas_movimentos where empresa_id = p_empresa), k as (select * from m where em >= p_ini and em < p_fim)
  select jsonb_build_object(
    'saldo', coalesce((select sum(valor) from m), 0),
    'tinha', coalesce((select sum(valor) from m where em < p_ini), 0) + coalesce((select sum(valor) from k where origem = 'inicial'), 0),
    'entrou', coalesce((select sum(valor) from k where origem = 'loja'), 0),
    'saiu', -coalesce((select sum(valor) from k where origem in ('saida', 'estorno')), 0),
    'contas', coalesce((select jsonb_object_agg(conta_id, v) from (select conta_id, sum(valor) v from k where origem = 'loja' group by conta_id) a), '{}'::jsonb),
    'motivos', coalesce((select jsonb_agg(jsonb_build_object('motivo', motivo, 'valor', v) order by v desc) from (select coalesce(motivo, 'Outro') motivo, -sum(valor) v from k where origem in ('saida', 'estorno') group by 1 having sum(valor) <> 0) b), '[]'::jsonb));
$f$;

do $$ declare f text; begin
  foreach f in array array['caixa_lojas_ligar(uuid,timestamptz,jsonb,uuid,text)', 'caixa_lojas_saida(uuid,jsonb)', 'caixa_lojas_estornar(uuid,uuid,uuid,text)', 'caixa_lojas_resumo(uuid,timestamptz,timestamptz)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;

select 'SQL 62 aplicado: caixa das lojas pronto' as resultado;
commit;
