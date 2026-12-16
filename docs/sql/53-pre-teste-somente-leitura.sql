-- TMP10 — SQL 53 PRÉ-TESTE (SOMENTE LEITURA). Rode antes do 53: os itens P1–P4 devem dar ok = true.
select item, ok, detalhe from (
  select 1 o, 'P1 ml_accounts existe' item, to_regclass('public.ml_accounts') is not null ok, '' detalhe
  union all select 2, 'P2 conta 59f823b3 é Shopee e está SEM token (pode ser marcada app2)',
    exists (select 1 from public.ml_accounts where id = '59f823b3-6de8-4873-ac53-864f64454d3a' and platform = 'shopee' and coalesce(access_token, '') = '' and coalesce(refresh_token, '') = ''),
    coalesce((select nickname from public.ml_accounts where id = '59f823b3-6de8-4873-ac53-864f64454d3a'), 'conta não encontrada')
  union all select 3, 'P3 loja principal 351876554 existe e tem token (não será alterada)',
    exists (select 1 from public.ml_accounts where ml_user_id = '351876554' and platform = 'shopee' and coalesce(access_token, '') <> ''), ''
  union all select 4, 'P4 nenhum apelido repetido entre as contas da empresa da conta nova',
    not exists (select 1 from public.ml_accounts a join public.ml_accounts b on a.empresa_id = b.empresa_id and a.nickname = b.nickname and a.id <> b.id
                 where a.id = '59f823b3-6de8-4873-ac53-864f64454d3a'), ''
  union all select 5, 'P5 colunas novas já existem? (false = primeira vez)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ml_accounts' and column_name = 'shopee_app'), ''
) x order by o;
