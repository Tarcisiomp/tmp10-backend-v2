/* ============================================================================================================ */
/* TMP10 — ETAPA 0.11 — 46b — CONFERE se tmp10_seg.minha_empresa_id() e tmp10_seg.sou_vendedor_externo() devolvem, */
/* para CADA login real, exatamente o que está no cadastro (users). SOMENTE LEITURA. */
/* ATENÇÃO À NUMERAÇÃO: 40 a 45 são da Etapa 1 (TMP10-Etapa1/sql — Central e Testemunha). Estes são 46, 46b e 47. */
/* ============================================================================================================ */
/* Como funciona: para cada usuário com login, finge a sessão dele (exatamente como o Supabase faz numa requisição do */
/* navegador: papel "authenticated" + o id do login) e chama as duas funções. Não grava nada. */

/* O RESULTADO APARECE COMO UMA MENSAGEM DE "ERRO", DE PROPÓSITO: o erro desfaz a transação inteira e garante que */
/* nada fica alterado (nem a sessão fingida). Procure a linha que começa com "RESULTADO 46b". */

/* Esperado:  "minha_empresa_id errada em 0"; "inativo com empresa em 0"; "sou_vendedor_externo diferente em 0"; */
/* "sem login (anon) devolve NULL (correto)". */
/* Não mostra senha, token nem e-mail. Mostra só a contagem (e os ids internos das linhas com divergência, se houver). */
/* EXECUÇÃO (Revisão 4): dois comandos — "set transaction read only;" e o bloco abaixo. No SQL Editor do Supabase (texto */
/* inteiro numa transação implícita) a 1ª linha deixa tudo SOMENTE LEITURA: qualquer escrita seria recusada pelo banco. */
/* ============================================================================================================ */
set transaction read only;   /* 1º comando: transação SOMENTE LEITURA (fingir a sessão com SET ROLE/set_config é permitido) */

do $$
declare
  u record;
  n int := 0; erradas int := 0; inativos_com_empresa int := 0; vend_div int := 0;
  lista text := '';
  e uuid; v boolean; e_anon uuid;
  tem_vend boolean := exists (select 1 from pg_attribute where attrelid = 'public.users'::regclass and attname = 'is_vendedor_externo' and not attisdropped);
begin
  for u in execute 'select id, auth_id, empresa_id, active, '
                   || case when tem_vend then 'coalesce(is_vendedor_externo, false)' else 'null::boolean' end
                   || ' as vend from public.users where auth_id is not null' loop
    perform set_config('request.jwt.claims', json_build_object('sub', u.auth_id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', u.auth_id::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    execute 'set local role authenticated';
    e := tmp10_seg.minha_empresa_id();
    v := tmp10_seg.sou_vendedor_externo();
    execute 'reset role';
    if u.active then
      n := n + 1;
      if e is distinct from u.empresa_id then erradas := erradas + 1; lista := lista || u.id || ' '; end if;
      if u.vend is not null and coalesce(v, false) is distinct from u.vend then vend_div := vend_div + 1; end if;
    elsif e is not null then
      inativos_com_empresa := inativos_com_empresa + 1;
    end if;
  end loop;
  /* sem login (chave pública) */
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin
    e_anon := tmp10_seg.minha_empresa_id();
  exception when insufficient_privilege then
    e_anon := null;
  end;
  execute 'reset role';
  raise exception 'RESULTADO 46b (nada foi gravado): % login(s) ativo(s) conferido(s); minha_empresa_id errada em %; inativo com empresa em %; sou_vendedor_externo diferente do cadastro em %; sem login (anon) devolve %. %',
    n, erradas, inativos_com_empresa, vend_div, coalesce(e_anon::text, 'NULL (correto)'),
    case when erradas > 0 then 'Ids com divergência: ' || lista else '' end;
end $$;
