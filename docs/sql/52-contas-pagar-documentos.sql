-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- TMP10 — SQL 52: Contas a Pagar — cadastro de boletos e notas fiscais por FOTO / PDF
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- O que este SQL faz (e o que NÃO faz):
--   • CRIA 3 tabelas novas: fin_fornecedores (cadastro por CNPJ), fin_compras (a compra: nota + boletos)
--     e fin_documentos (os arquivos originais: fotos e PDFs).
--   • ACRESCENTA colunas OPCIONAIS em fin_contas_pagar (fornecedor_id, cnpj, compra_id, codigo_barras,
--     linha_digitavel, numero_boleto, documento_path). As contas que já existem ficam exatamente como estão.
--   • Impede boleto repetido: o mesmo código de barras não entra duas vezes na mesma empresa.
--   • CRIA a pasta PRIVADA "fin-documentos" (só a própria empresa abre, por link temporário).
--   • CRIA a função fin_cadastrar_compra: grava tudo de uma vez (ou nada), SÓ quando a pessoa confirma na tela.
--   • NÃO apaga nada, NÃO altera os avisos, a baixa (botão Pagar), os lançamentos nem outros módulos.
-- Pode ser rodado mais de uma vez (não duplica nada). Para desfazer: 52-contas-pagar-documentos-reverter.sql
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- 1) Fornecedores (um cadastro por empresa; CNPJ não repete dentro da empresa)
create table if not exists public.fin_fornecedores (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  nome text not null check (length(btrim(nome)) between 1 and 200),
  cnpj text check (cnpj is null or cnpj ~ '^[0-9A-Z]{12}[0-9]{2}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists fin_fornecedores_empresa_cnpj on public.fin_fornecedores (empresa_id, cnpj) where cnpj is not null;
create index if not exists fin_fornecedores_empresa_nome on public.fin_fornecedores (empresa_id, lower(nome));

-- 2) Compras (a nota fiscal e os boletos que pagam essa compra)
create table if not exists public.fin_compras (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  fornecedor_id uuid references public.fin_fornecedores(id),
  fornecedor_nome text not null,
  cnpj text,
  numero_nota text,
  valor_nota numeric(14,2) check (valor_nota is null or valor_nota > 0),
  data_emissao date,
  observacao text,
  criado_por uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists fin_compras_empresa on public.fin_compras (empresa_id, created_at desc);

-- 3) Documentos (arquivos originais guardados para consulta; nunca são apagados pela tela)
create table if not exists public.fin_documentos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id),
  compra_id uuid references public.fin_compras(id),
  tipo text not null check (tipo in ('nota_fiscal', 'boleto', 'outro')),
  arquivo_path text not null,
  nome_arquivo text,
  mime text,
  criado_por uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint fin_documentos_pasta_da_empresa check (split_part(arquivo_path, '/', 1) = empresa_id::text)
);
create index if not exists fin_documentos_compra on public.fin_documentos (compra_id);
create unique index if not exists fin_documentos_arquivo on public.fin_documentos (empresa_id, arquivo_path, compra_id);

-- 4) Colunas novas (opcionais) em fin_contas_pagar
alter table public.fin_contas_pagar add column if not exists fornecedor_id uuid references public.fin_fornecedores(id);
alter table public.fin_contas_pagar add column if not exists cnpj text;
alter table public.fin_contas_pagar add column if not exists compra_id uuid references public.fin_compras(id);
alter table public.fin_contas_pagar add column if not exists codigo_barras text;
alter table public.fin_contas_pagar add column if not exists linha_digitavel text;
alter table public.fin_contas_pagar add column if not exists numero_boleto text;
alter table public.fin_contas_pagar add column if not exists documento_path text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'fin_contas_pagar_codigo_barras_formato') then
    alter table public.fin_contas_pagar add constraint fin_contas_pagar_codigo_barras_formato check (codigo_barras is null or codigo_barras ~ '^[0-9]{44}$');
  end if;
end $$;
-- boleto repetido não entra (mesma empresa + mesmo código de barras)
create unique index if not exists fin_contas_pagar_boleto_unico on public.fin_contas_pagar (empresa_id, codigo_barras) where codigo_barras is not null;
create index if not exists fin_contas_pagar_compra on public.fin_contas_pagar (compra_id) where compra_id is not null;

-- 5) Segurança: mesma regra do resto do financeiro (só a própria empresa; vendedor externo não entra)
alter table public.fin_fornecedores enable row level security;
alter table public.fin_compras enable row level security;
alter table public.fin_documentos enable row level security;
do $$
declare t text;
begin
  foreach t in array array['fin_fornecedores', 'fin_compras', 'fin_documentos'] loop
    execute format('drop policy if exists tmp10_%1$s_ler on public.%1$I', t);
    execute format('drop policy if exists tmp10_%1$s_criar on public.%1$I', t);
    execute format('drop policy if exists tmp10_%1$s_alterar on public.%1$I', t);
    execute format($p$create policy tmp10_%1$s_ler on public.%1$I for select to authenticated
      using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
    execute format($p$create policy tmp10_%1$s_criar on public.%1$I for insert to authenticated
      with check (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()))$p$, t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert on table public.%I to authenticated', t);
  end loop;
  -- só o cadastro de fornecedor e a compra podem ser corrigidos depois (nome, observação); documentos nunca mudam
  create policy tmp10_fin_fornecedores_alterar on public.fin_fornecedores for update to authenticated
    using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()))
    with check (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));
  create policy tmp10_fin_compras_alterar on public.fin_compras for update to authenticated
    using (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()))
    with check (empresa_id = (select tmp10_seg.minha_empresa_id()) and not (select tmp10_seg.sou_vendedor_externo()));
  grant update (nome, updated_at) on table public.fin_fornecedores to authenticated;
  grant update (observacao) on table public.fin_compras to authenticated;
end $$;

-- 6) Pasta PRIVADA dos documentos: <empresa_id>/... — só a própria empresa envia e abre; ninguém altera nem apaga
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fin-documentos', 'fin-documentos', false, 15728640, array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists tmp10_fin_documentos_ler on storage.objects;
drop policy if exists tmp10_fin_documentos_enviar on storage.objects;
create policy tmp10_fin_documentos_ler on storage.objects for select to authenticated
  using (bucket_id = 'fin-documentos' and (storage.foldername(name))[1] = (select tmp10_seg.minha_empresa_id())::text and not (select tmp10_seg.sou_vendedor_externo()));
create policy tmp10_fin_documentos_enviar on storage.objects for insert to authenticated
  with check (bucket_id = 'fin-documentos' and (storage.foldername(name))[1] = (select tmp10_seg.minha_empresa_id())::text and not (select tmp10_seg.sou_vendedor_externo()));

-- 7) Gravação confirmada: tudo ou nada, com as regras da empresa da SESSÃO (não confia em empresa vinda da tela)
-- p = { fornecedor: {id?, nome, cnpj?}, nota?: {numero?, valor?, emissao?, arquivo?, nome_arquivo?, mime?},
--       contas: [{valor, vencimento, numero?, codigo_barras?, linha_digitavel?, arquivo?, nome_arquivo?, mime?, categoria?}],
--       documentos_extras?: [{arquivo, nome_arquivo?, mime?}], observacao? }
create or replace function public.fin_cadastrar_compra(p jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $f$
declare
  e uuid := tmp10_seg.minha_empresa_id();
  forn jsonb := coalesce(p -> 'fornecedor', '{}'::jsonb);
  nota jsonb := p -> 'nota';
  contas jsonb := coalesce(p -> 'contas', '[]'::jsonb);
  f_id uuid; f_nome text; f_cnpj text; c_id uuid; c jsonb; i int := 0; n int; dup text; arq text;
  doc_nota text; cods text[];
begin
  if e is null then raise exception 'FIN_SEM_EMPRESA: sessão sem empresa' using errcode = '42501'; end if;
  if tmp10_seg.sou_vendedor_externo() then raise exception 'FIN_SEM_PERMISSAO: vendedor externo não usa o financeiro' using errcode = '42501'; end if;
  n := jsonb_array_length(contas);
  if n = 0 then raise exception 'FIN_SEM_CONTAS: nenhuma conta para cadastrar'; end if;
  if n > 60 then raise exception 'FIN_MUITAS_CONTAS: no máximo 60 contas por vez'; end if;

  -- fornecedor
  f_nome := nullif(btrim(forn ->> 'nome'), '');
  f_cnpj := nullif(upper(regexp_replace(coalesce(forn ->> 'cnpj', ''), '[^0-9A-Za-z]', '', 'g')), '');
  if f_nome is null then raise exception 'FIN_FORNECEDOR: informe o nome da empresa'; end if;
  if f_cnpj is not null and f_cnpj !~ '^[0-9A-Z]{12}[0-9]{2}$' then raise exception 'FIN_CNPJ: CNPJ inválido (%)', f_cnpj; end if;
  if nullif(forn ->> 'id', '') is not null then
    select id into f_id from fin_fornecedores where id = (forn ->> 'id')::uuid and empresa_id = e;
    if f_id is null then raise exception 'FIN_FORNECEDOR: fornecedor não encontrado nesta empresa'; end if;
    if f_cnpj is not null then update fin_fornecedores set cnpj = coalesce(cnpj, f_cnpj), updated_at = now() where id = f_id and cnpj is null; end if;
  elsif f_cnpj is not null then
    select id into f_id from fin_fornecedores where empresa_id = e and cnpj = f_cnpj;
    if f_id is null then insert into fin_fornecedores (empresa_id, nome, cnpj) values (e, f_nome, f_cnpj) returning id into f_id; end if;
  else
    select id into f_id from fin_fornecedores where empresa_id = e and lower(nome) = lower(f_nome) order by created_at limit 1;
    if f_id is null then insert into fin_fornecedores (empresa_id, nome) values (e, f_nome) returning id into f_id; end if;
  end if;

  -- boletos repetidos (no próprio envio ou já cadastrados) → nada é gravado
  select array_agg(x) into cods from (select nullif(regexp_replace(coalesce(v ->> 'codigo_barras', ''), '\D', '', 'g'), '') x from jsonb_array_elements(contas) v) s where x is not null;
  if cods is not null then
    if exists (select 1 from unnest(cods) x where length(x) <> 44) then raise exception 'FIN_CODIGO: código de barras precisa ter 44 números'; end if;
    if (select count(*) from unnest(cods)) <> (select count(distinct x) from unnest(cods) x) then raise exception 'FIN_BOLETO_DUPLICADO: o mesmo boleto aparece duas vezes nesta confirmação'; end if;
    select string_agg(format('%s (vence %s, R$ %s)', fornecedor, to_char(vencimento, 'DD/MM/YYYY'), to_char(valor, 'FM999G999G990D00')), '; ') into dup
      from fin_contas_pagar where empresa_id = e and codigo_barras = any(cods);
    if dup is not null then raise exception 'FIN_BOLETO_DUPLICADO: boleto já cadastrado: %', dup; end if;
  end if;

  -- compra (nota + boletos)
  insert into fin_compras (empresa_id, fornecedor_id, fornecedor_nome, cnpj, numero_nota, valor_nota, data_emissao, observacao)
  values (e, f_id, f_nome, f_cnpj, nullif(btrim(nota ->> 'numero'), ''), nullif(nota ->> 'valor', '')::numeric, nullif(nota ->> 'emissao', '')::date, nullif(btrim(p ->> 'observacao'), ''))
  returning id into c_id;

  -- documentos (só arquivos da pasta da própria empresa — a regra da tabela confere)
  doc_nota := nullif(nota ->> 'arquivo', '');
  if doc_nota is not null then
    insert into fin_documentos (empresa_id, compra_id, tipo, arquivo_path, nome_arquivo, mime) values (e, c_id, 'nota_fiscal', doc_nota, nota ->> 'nome_arquivo', nota ->> 'mime') on conflict do nothing;
  end if;
  for c in select * from jsonb_array_elements(coalesce(p -> 'documentos_extras', '[]'::jsonb)) loop
    insert into fin_documentos (empresa_id, compra_id, tipo, arquivo_path, nome_arquivo, mime) values (e, c_id, 'outro', c ->> 'arquivo', c ->> 'nome_arquivo', c ->> 'mime') on conflict do nothing;
  end loop;

  -- uma conta a pagar por boleto (cada uma com vencimento e situação próprios). A nota NÃO vira despesa extra.
  for c in select * from jsonb_array_elements(contas) loop
    i := i + 1;
    if nullif(c ->> 'valor', '') is null or (c ->> 'valor')::numeric <= 0 then raise exception 'FIN_VALOR: valor inválido na conta %', i; end if;
    if nullif(c ->> 'vencimento', '') is null then raise exception 'FIN_VENCIMENTO: falta o vencimento na conta %', i; end if;
    arq := nullif(c ->> 'arquivo', '');
    if arq is not null then
      insert into fin_documentos (empresa_id, compra_id, tipo, arquivo_path, nome_arquivo, mime) values (e, c_id, 'boleto', arq, c ->> 'nome_arquivo', c ->> 'mime') on conflict do nothing;
    end if;
    insert into fin_contas_pagar (empresa_id, fornecedor, documento, descricao, valor, vencimento, categoria, status,
      fornecedor_id, cnpj, compra_id, codigo_barras, linha_digitavel, numero_boleto, documento_path)
    values (e, f_nome,
      concat_ws(' - ', case when nullif(btrim(nota ->> 'numero'), '') is not null then 'NF ' || btrim(nota ->> 'numero') end,
                       case when n > 1 then format('Boleto %s/%s', i, n) else 'Boleto' end),
      'Cadastrado por foto/PDF',
      round((c ->> 'valor')::numeric, 2), (c ->> 'vencimento')::date, coalesce(nullif(c ->> 'categoria', ''), 'Fornecedor'), 'pendente',
      f_id, f_cnpj, c_id, nullif(regexp_replace(coalesce(c ->> 'codigo_barras', ''), '\D', '', 'g'), ''),
      nullif(regexp_replace(coalesce(c ->> 'linha_digitavel', ''), '\D', '', 'g'), ''), nullif(btrim(c ->> 'numero'), ''), arq);
  end loop;
  return jsonb_build_object('compra_id', c_id, 'fornecedor_id', f_id, 'contas', n);
end $f$;
revoke all on function public.fin_cadastrar_compra(jsonb) from public, anon;
grant execute on function public.fin_cadastrar_compra(jsonb) to authenticated;

select 'SQL 52 aplicado: fin_fornecedores, fin_compras, fin_documentos, colunas novas em fin_contas_pagar, pasta privada fin-documentos e fin_cadastrar_compra' as resultado;
commit;
