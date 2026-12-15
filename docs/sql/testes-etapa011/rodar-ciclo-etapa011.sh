#!/bin/bash
# Ciclo de testes dos SQL 46, 46b, 47 e 47-reverter (Etapa 0.11) em PostgreSQL LOCAL — NUNCA no Supabase.
# Banco: esquema-supabase-simulado.sql (pior estado plausível) + SQL 33 original. Sessões do navegador simuladas como
# o Supabase faz: papel anon/authenticated + id do login em request.jwt.claims. Uso: sudo bash rodar-ciclo-etapa011.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/etapa011_$$; mkdir -p $TMP; cp "$SQL"/*.sql "$AQUI"/*.sql "$AQUI"/*.sh $TMP/; chmod -R a+rX $TMP
DB=etapa011_$$
OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
# executa SQL como o navegador: $1 = anon | uuid do login (auth_id); $2 = SQL. Tudo numa transação desfeita no fim.
como(){ local claims papel
  if [ "$1" = "anon" ]; then papel=anon; claims=''; else papel=authenticated; claims="{\"sub\":\"$1\",\"role\":\"authenticated\"}"; fi
  printf "begin;\nselect set_config('request.jwt.claims', '%s', true);\nset local role %s;\n%s\nrollback;\n" "$claims" "$papel" "$2" > $TMP/c.sql; chmod a+r $TMP/c.sql
  su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1 | grep -v '^$' | grep -v '^{' | sed '/^$/d'; }
# executa como o backend (service_role)
backend(){ printf "begin;\nset local role service_role;\n%s\nrollback;\n" "$1" > $TMP/b.sql; chmod a+r $TMP/b.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/b.sql" 2>&1; }
# 46 e 46b rodam como o SQL Editor do Supabase: o ARQUIVO INTEIRO num único comando (transação implícita)
sup(){ su postgres -c "bash $TMP/executar-como-supabase.sh $DB $TMP/$1" 2>&1; }
item46(){ sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | awk -F'|' -v p="$1" 'index($2, p) == 1 { print $3; exit }'; }
# código do 46 sem comentários de bloco/linha e sem textos entre aspas (para procurar comandos)
codigo46(){ perl -0pe "s{/\*.*?\*/}{}gs; s{'(?:[^']|'')*'}{''}g; s{--[^\n]*}{}g" $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql; }
# impressão digital das permissões EFETIVAS + política + NOT NULL (para provar que o reverter volta exatamente ao antes)
DIGITAL="select md5(string_agg(x, ';' order by x)) from (
  select r || ':' || t || ':' || pv || '=' || has_table_privilege(r, t::regclass, pv) as x from unnest(array['anon','authenticated','public']) r,
    unnest(array['public.metas_financeiras','public.users','public.empresas']) t, unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) pv
  union all select r || ':' || a.attrelid::regclass || '.' || a.attname || ':' || pv || '=' || has_column_privilege(r, a.attrelid, a.attname, pv)
    from pg_attribute a, unnest(array['anon','authenticated']) r, unnest(array['SELECT','INSERT','UPDATE']) pv
    where a.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and a.attnum > 0 and not a.attisdropped
  union all select r || ':' || p.proname || '=' || has_function_privilege(r, p.oid, 'EXECUTE') from pg_proc p, unnest(array['anon','authenticated','public']) r where p.proname like 'p13\_%'
  union all select 'pol:' || policyname || cmd || array_to_string(roles, ',') || coalesce(qual, '') || coalesce(with_check, '') from pg_policies where tablename = 'metas_financeiras'
  union all select 'nn:' || attnotnull from pg_attribute where attrelid = 'public.metas_financeiras'::regclass and attname = 'empresa_id') s;"
# ACL EXATO (tabela + COLUNA + grant option + concedente) de anon/authenticated/PUBLIC nas 3 tabelas e nas p13_*
ACLX="select md5(coalesce(string_agg(x, ';' order by x), '')) from (
  select c.relname || '|t||' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor) as x
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  union all select at.attrelid::regclass || '|c|' || at.attname || '|' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable || '|' || pg_get_userbyid(a.grantor)
  from pg_attribute at cross join lateral aclexplode(at.attacl) a
  where at.attrelid in ('public.metas_financeiras'::regclass, 'public.users'::regclass, 'public.empresas'::regclass) and at.attnum > 0 and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  union all select p.proname || '|f||' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || '|' || a.privilege_type || '|' || a.is_grantable
  from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.proname like 'p13\_%' and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))) s;"
# acessos PROIBIDOS que ainda existem (efetivos: tabela + coluna + PUBLIC) — deve ser vazio depois do 47
PROIBIDOS="select coalesce(string_agg(x, ', ' order by x), 'nenhum') from (
  select r || ':' || pv || ':users.' || a.attname as x from pg_attribute a, unnest(array['anon','authenticated']) r, unnest(array['INSERT','UPDATE']) pv
   where a.attrelid = 'public.users'::regclass and a.attnum > 0 and not a.attisdropped and has_column_privilege(r, a.attrelid, a.attname, pv)
  union all select 'authenticated:SELECT:users.password' where has_column_privilege('authenticated', 'public.users', 'password', 'SELECT')
  union all select r || ':INSERT:empresas.' || a.attname from pg_attribute a, unnest(array['anon','authenticated']) r
   where a.attrelid = 'public.empresas'::regclass and a.attnum > 0 and not a.attisdropped and has_column_privilege(r, a.attrelid, a.attname, 'INSERT')
  union all select r || ':UPDATE:empresas.' || a.attname from pg_attribute a, unnest(array['anon','authenticated']) r
   where a.attrelid = 'public.empresas'::regclass and a.attnum > 0 and not a.attisdropped and has_column_privilege(r, a.attrelid, a.attname, 'UPDATE')
     and not (r = 'authenticated' and a.attname in ('caixa_saldo_inicial','revenda_chave_pix_recebimento','revenda_custo_maquininha_parcelas','revenda_desconto_avista','revenda_logo_url','revenda_max_parcelas_cartao','revenda_percentual_nf','revenda_prazos_dias','revenda_taxas_cartao_parcela','revenda_tipo_chave_pix_recebimento','revenda_valor_minimo_parcela','revenda_valor_minimo_parcela_cartao','revenda_valor_minimo_pedido'))
  union all select r || ':' || pv || ':metas.' || a.attname from pg_attribute a, unnest(array['anon','authenticated']) r, unnest(array['INSERT','UPDATE','REFERENCES']) pv
   where a.attrelid = 'public.metas_financeiras'::regclass and a.attnum > 0 and not a.attisdropped and has_column_privilege(r, a.attrelid, a.attname, pv)
  union all select 'anon:SELECT:metas.' || a.attname from pg_attribute a where a.attrelid = 'public.metas_financeiras'::regclass and a.attnum > 0 and not a.attisdropped and has_column_privilege('anon', a.attrelid, a.attname, 'SELECT')
  union all select r || ':DELETE:' || t from unnest(array['anon','authenticated']) r, unnest(array['public.users','public.empresas','public.metas_financeiras']) t where has_table_privilege(r, t, 'DELETE,TRUNCATE')) s;"
FOTO="select md5(coalesce((select string_agg(objeto||tipo||coalesce(coluna,'')||papel||privilegio||com_grant||coalesce(concedente,''), ';' order by objeto,tipo,coluna,papel,privilegio) from tmp10_backup.etapa011_privilegios), '') || coalesce((select string_agg(chave||valor, ';' order by chave) from tmp10_backup.etapa011_marcas), ''))"
UA=a1000000-0000-0000-0000-000000000001   # admin A
UF=a1000000-0000-0000-0000-000000000002   # funcionário A
UV=a1000000-0000-0000-0000-000000000003   # vendedor externo A
UB=b1000000-0000-0000-0000-000000000001   # admin B
EA=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa; EB=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb
CAMPOS="id, name, username, email, role, active, created_at, phone, cargo, empresa_id, is_vendedor_externo, auth_id" # CAMPOS_USUARIO_ERP do ERP publicado
novo_banco(){ su postgres -c "dropdb --if-exists $DB" >/dev/null 2>&1; su postgres -c "createdb $DB"
  su postgres -c "psql -X -q -v ON_ERROR_STOP=1 -d $DB -f $TMP/esquema-supabase-simulado.sql" >/dev/null 2>&1
  su postgres -c "psql -X -q -v ON_ERROR_STOP=1 -d $DB -f $TMP/33-ml-account-tokens-criar.sql" >/dev/null 2>&1; }

echo "RESULTADO — testes dos SQL 46/46b/47/47-reverter (Etapa 0.11) — PostgreSQL $(su postgres -c 'psql -XAtc "show server_version"' | cut -d' ' -f1) LOCAL, banco SIMULADO. Gerado em $(date '+%d/%m/%Y %H:%M')."
novo_banco; echo "== base: Supabase simulado (pior estado plausível) + SQL 33 original"

echo "== T1 — auditoria 46 ANTES acha cada problema"
for i in "M05" "M06" "M07" "M08" "U02" "U04" "U05" "U06" "U11" "EM01" "EM02" "EM03" "P02" "P03"; do confere "T1 $i = false (problema detectado)" "$(item46 $i)" "f"; done
for i in "M01" "M02" "M04" "U01" "U07" "U08" "F01" "F02" "F03" "F04" "F05" "F06" "P01" "R01" "C03"; do confere "T1 $i = true" "$(item46 $i)" "t"; done
confere "T1 E0 (1ª consulta do SQL 35): 11 true e só o 'fase final' false" "$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | awk -F'|' '$1=="E0"{print $3}' | sort | uniq -c | tr -s ' ' | tr '\n' ';')" " 1 f; 11 t;"
S=$(su postgres -c "psql -X -q -At -d $DB -c 'begin transaction read only' -f $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql -c 'commit'" 2>&1 | grep -ci 'error'); confere "T1 46 também roda dentro de uma transação READ ONLY EXTERNA (aberta pelo teste)" "$S" "0"
contem "T1 46b: função devolve a empresa certa para todos os logins" "$(su postgres -c "psql -X -q -d $DB -f $TMP/46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql" 2>&1)" "4 login(s) ativo(s) conferido(s); minha_empresa_id errada em 0; inativo com empresa em 0; sou_vendedor_externo diferente do cadastro em 0; sem login (anon) devolve NULL (correto)"
for s in SIM-AT SIM-RT SENHA-LEGADO senhaAntiga; do confere "T1 saída do 46 sem segredo ($s)" "$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | grep -c $s)" "0"; done
confere "T1 46 e 46b sem comando que grava em tabela" "$( { codigo46; sed -e 's/--.*$//' $TMP/46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql | sed -e "s/'[^']*'//g"; } | grep -ciE '\b(insert|update|delete|truncate|alter|create|drop|grant|revoke)\b')" "0"

echo "== T2 — os buracos existem ANTES (prova de que os testes do 'depois' valem)"
confere "T2.1 chave pública lê a senha do usuário do login antigo" "$(como anon "select password from public.users;")" "SENHA-LEGADO-VISIVEL"
confere "T2.2 funcionário se promove a admin no próprio cadastro" "$(como $UF "update public.users set role = 'admin' where auth_id = auth.uid() returning role;")" "admin"
confere "T2.3 admin desbloqueia/estende a própria empresa (status)" "$(como $UA "update public.empresas set status = 'ativo', trial_fim = '2030-01-01' where id = '$EA' returning status;")" "ativo"
confere "T2.4 vendedor externo lê metas da empresa" "$(como $UV "select count(*) from public.metas_financeiras;")" "1"
F0=$(q "$DIGITAL"); A0=$(q "$ACLX")

echo "== T3 — aplicar o 47 (há 1 usuário no login antigo)"
R=$(arq 47-seguranca-correcoes.sql); confere "T3.1 47 aplica sem erro" "$(echo "$R" | grep -ci error)" "0"
contem "T3.2 47 avisa que manteve a leitura da chave pública (login antigo)" "$(su postgres -c "psql -X -d $DB -c 'select 1' " >/dev/null; echo "$R"; q "select valor from tmp10_backup.etapa011_marcas where chave='anon_leitura'")" "mantida (1 no login antigo)"
F1=$(q "$DIGITAL")
for i in "M05" "M06" "M07" "M08" "U04" "U05" "U06" "EM01" "EM02" "EM03" "P02" "P03"; do confere "T3 46 depois: $i = true" "$(item46 $i)" "t"; done
confere "T3 46 depois: U02 continua false (login antigo ainda existe — pendência)" "$(item46 U02)" "f"
confere "T3 dados intactos (users, empresas, metas, ml_accounts)" "$(q "select (select count(*) from public.users)||'/'||(select count(*) from public.empresas)||'/'||(select count(*) from public.metas_financeiras)||'/'||(select count(*) from public.ml_accounts where access_token like 'SIM-AT-%')")" "6/2/2/1"

echo "== T4 — ERP continua funcionando (mesmas consultas do ERP publicado) e o isolamento entre empresas"
confere "T4.1 login: ERP acha o próprio cadastro pelo auth_id (CAMPOS_USUARIO_ERP)" "$(como $UA "select name from public.users where auth_id = auth.uid();")" "Admin A"
confere "T4.2 tela de usuários: admin A lista só a empresa A, ordenado por nome" "$(como $UA "select count(*) from (select $CAMPOS from public.users where empresa_id = '$EA' order by name) s;")" "5"
confere "T4.3 admin A não vê usuários da empresa B" "$(como $UA "select count(*) from public.users where empresa_id = '$EB';")" "0"
contem "T4.4 navegador logado NÃO lê password" "$(como $UA "select password from public.users limit 1;")" "permission denied"
contem "T4.5 funcionário NÃO se promove a admin" "$(como $UF "update public.users set role = 'admin' where auth_id = auth.uid();")" "permission denied"
contem "T4.6 navegador NÃO muda a própria empresa" "$(como $UA "update public.users set empresa_id = '$EB' where auth_id = auth.uid();")" "permission denied"
contem "T4.7 navegador NÃO cria usuário" "$(como $UA "insert into public.users (name, password, empresa_id) values ('x','x','$EA');")" "permission denied"
confere "T4.8 configuração de caixa (ERP) continua gravando" "$(como $UA "update public.empresas set caixa_saldo_inicial = 10 where id = '$EA' returning caixa_saldo_inicial;")" "10"
confere "T4.9 configuração de revenda (ERP, 6 colunas) continua gravando" "$(como $UA "update public.empresas set revenda_desconto_avista = 5, revenda_valor_minimo_parcela = 100, revenda_prazos_dias = '[30]', revenda_taxas_cartao_parcela = '{}', revenda_max_parcelas_cartao = 3, revenda_valor_minimo_pedido = 50 where id = '$EA' returning revenda_max_parcelas_cartao;")" "3"
contem "T4.10 navegador NÃO altera status/trial da empresa" "$(como $UA "update public.empresas set status = 'ativo' where id = '$EA';")" "permission denied"
confere "T4.11 admin A não altera a empresa B (RLS)" "$(como $UA "with u as (update public.empresas set caixa_saldo_inicial = 99 where id = '$EB' returning 1) select count(*) from u;")" "0"
confere "T4.12 metas: admin A lê só a meta da empresa A" "$(como $UA "select meta_faturamento from public.metas_financeiras;")" "1000"
confere "T4.13 metas: admin B lê só a meta da empresa B" "$(como $UB "select meta_faturamento from public.metas_financeiras;")" "2000"
confere "T4.14 metas: vendedor externo não lê nada" "$(como $UV "select count(*) from public.metas_financeiras;")" "0"
contem "T4.15 metas: navegador não grava" "$(como $UA "insert into public.metas_financeiras (mes, ano, meta_faturamento, empresa_id) values (1, 2027, 1, '$EA');")" "permission denied"
contem "T4.16 metas: navegador não apaga" "$(como $UA "delete from public.metas_financeiras;")" "permission denied"
confere "T4.17 gatilho P13 continua calculando a comissão (insert pelo navegador)" "$(como $UA "insert into public.revenda_pedidos (empresa_id, total) values ('$EA', 100) returning comissao;")" "10.00"
confere "T4.18 gatilho P13 de produto continua funcionando" "$(como $UA "insert into public.products (empresa_id, name, estoque_atual) values ('$EA', 'Telinha', 3) returning so_estoque;")" "t"
contem "T4.19 navegador NÃO chama a função P13 direto" "$(como anon "select public.p13_comissao_vendedor();")" "permission denied"
confere "T4.20 RPC do ERP (fin_ajustar_saldo) continua: conta da própria empresa" "$(como $UA "select public.fin_ajustar_saldo('e0000000-0000-0000-0000-00000000000a', 5); select saldo from public.fin_contas where id = 'e0000000-0000-0000-0000-00000000000a';")" "5"
confere "T4.21 RPC do ERP não mexe na conta de outra empresa" "$(como $UA "select public.fin_ajustar_saldo('e0000000-0000-0000-0000-00000000000b', 5);") $(q "select saldo from public.fin_contas where id = 'e0000000-0000-0000-0000-00000000000b'")" " 0"
confere "T4.20b RPC chamada como o ERP publicado chama (parâmetros nomeados p_conta_id/p_valor)" "$(como $UA "select public.fin_ajustar_saldo(p_conta_id => 'e0000000-0000-0000-0000-00000000000a', p_valor => 0);" 2>&1 | grep -ciE 'error|denied')" "0"
confere "T4.20c o 47 NÃO retira EXECUTE de authenticated em fin_ajustar_saldo (o ERP depende dela)" "$(q "select has_function_privilege('authenticated', 'public.fin_ajustar_saldo(uuid, numeric)', 'EXECUTE')")" "t"
confere "T4.22 login antigo (chave pública) ainda funciona enquanto houver usuário antigo" "$(como anon "select name from public.users where username = 'legadoa' and active;")" "Legado A"
confere "T4.23 chave pública ainda lê o status da empresa (empresaSemAcesso do login antigo)" "$(como anon "select status from public.empresas where id = '$EA';")" "ativo"
contem "T4.24 chave pública NÃO grava em empresas" "$(como anon "update public.empresas set status = 'ativo';")" "permission denied"
confere "T4.25 backend (service_role) continua criando e alterando usuário e empresa" "$(backend "insert into public.users (name, password, empresa_id) values ('Novo', '!supabase-auth:x', '$EA'); update public.users set role = 'admin' where username = 'funca'; update public.empresas set status = 'bloqueado' where id = '$EB'; select count(*) from public.users;")" "7"
confere "T4.26 backend lê password (login por usuário do backend)" "$(backend "select password from public.users where username = 'legadoa';")" "SENHA-LEGADO-VISIVEL"
confere "T4.27 cofre e ml_accounts intactos (token simulado continua na tabela)" "$(q "select access_token from public.ml_accounts")" "SIM-AT-1"

echo "== T5 — idempotência e reversão exata"
R=$(arq 47-seguranca-correcoes.sql); confere "T5.1 47 de novo: sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T5.2 47 de novo: permissões iguais às da 1ª vez" "$(q "$DIGITAL")" "$F1"
confere "T5.3 47 de novo: foto original preservada (não sobrescrita)" "$(q "select count(*) from tmp10_backup.etapa011_marcas where chave='foto'")" "1"
R=$(arq 47-seguranca-correcoes-reverter.sql); confere "T5.4 reverter sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T5.5 reverter: permissões, política e NOT NULL EXATAMENTE como antes do 47" "$(q "$DIGITAL")" "$F0"
confere "T5.5b reverter: ACL EXATO (tabela + coluna + grant option + concedente) igual ao de antes" "$(q "$ACLX")" "$A0"
confere "T5.6 reverter: buraco de antes volta (prova de que reverteu de verdade)" "$(como $UF "update public.users set role = 'admin' where auth_id = auth.uid() returning role;")" "admin"
contem "T5.7 reverter de novo sem foto: RECUSA sem mudar nada" "$(arq 47-seguranca-correcoes-reverter.sql)" "REVERSÃO RECUSADA"
confere "T5.8 permissões continuam como antes depois da recusa" "$(q "$DIGITAL")" "$F0"
R=$(arq 47-seguranca-correcoes.sql); confere "T5.9 aplicar o 47 de novo depois da reversão" "$(q "$DIGITAL")" "$F1"
arq 47-seguranca-correcoes-reverter.sql >/dev/null

echo "== T6 — sem nenhum usuário no login antigo: a chave pública perde a leitura de users e empresas"
novo_banco; q "update public.users set auth_id = 'a1000000-0000-0000-0000-000000000005' where username = 'legadoa'" >/dev/null
F0B=$(q "$DIGITAL")
arq 47-seguranca-correcoes.sql >/dev/null
confere "T6.1 marca: leitura da chave pública retirada" "$(q "select valor from tmp10_backup.etapa011_marcas where chave='anon_leitura'")" "retirada (0 usuários no login antigo)"
contem "T6.2 chave pública NÃO lê users (nem senhas)" "$(como anon "select password from public.users;")" "permission denied"
contem "T6.3 chave pública NÃO lê empresas" "$(como anon "select status from public.empresas;")" "permission denied"
confere "T6.4 46 depois: U02 e U11 = true" "$(item46 U02)$(item46 U11)" "tt"
confere "T6.5 usuário logado continua entrando (acha o cadastro)" "$(como $UA "select name from public.users where auth_id = auth.uid();")" "Admin A"
arq 47-seguranca-correcoes-reverter.sql >/dev/null; confere "T6.6 reverter volta exatamente ao antes" "$(q "$DIGITAL")" "$F0B"

echo "== T7 — metas com linha sem empresa: 47 NÃO força NOT NULL e não apaga nada"
novo_banco; q "insert into public.metas_financeiras (mes, ano, meta_faturamento) values (1, 2020, 1)" >/dev/null
F0C=$(q "$DIGITAL"); R=$(su postgres -c "psql -X -q -d $DB -f $TMP/47-seguranca-correcoes.sql" 2>&1)
contem "T7.1 aviso de linha sem empresa" "$R" "NÃO foi tornado obrigatório"
confere "T7.2 linha preservada e empresa_id continua opcional" "$(q "select count(*)||'/'||(select attnotnull from pg_attribute where attrelid='public.metas_financeiras'::regclass and attname='empresa_id') from public.metas_financeiras")" "3/false"
arq 47-seguranca-correcoes-reverter.sql >/dev/null; confere "T7.3 reverter volta exatamente ao antes" "$(q "$DIGITAL")" "$F0C"

echo "== T8 — trava: estado inesperado ABORTA sem mudar nada"
novo_banco; q "create policy extra on public.metas_financeiras for select to authenticated using (true)" >/dev/null
F0D=$(q "$DIGITAL"); R=$(arq 47-seguranca-correcoes.sql)
contem "T8.1 política não prevista em metas → ABORTADO" "$R" "ABORTADO (nada mudou)"
confere "T8.2 nada mudou" "$(q "$DIGITAL")" "$F0D"
confere "T8.3 nenhuma foto gravada (tabela da foto nem foi criada)" "$(q "select to_regclass('tmp10_backup.etapa011_marcas') is null")" "t"
novo_banco; q "drop function tmp10_seg.sou_vendedor_externo() cascade" >/dev/null 2>&1
contem "T8.4 função de segurança ausente → ABORTADO" "$(arq 47-seguranca-correcoes.sql)" "ABORTADO (nada mudou)"

echo "== T9 — arquivos de correção não alteram dados de negócio"
confere "T9.1 47 e reverter: nenhum INSERT/UPDATE/DELETE em tabela de public" "$(sed -e 's/--.*$//' $TMP/47-seguranca-correcoes.sql $TMP/47-seguranca-correcoes-reverter.sql | grep -ciE '(insert into|update|delete from) +public\.')" "0"

echo "== T10 — PERMISSÕES POR COLUNA (cenários pedidos na revisão)"
# cada cenário: banco novo + concessão por coluna → 46 acusa → acesso existe → 47 → 46 ok, acesso negado, nada proibido
#               → reverter → ACL EXATO (inclusive a coluna) igual ao de antes → acesso volta
cenario(){ # $1 nome  $2 SQL de preparo (como dono)  $3 itens do 46 que devem acusar  $4 consulta de acesso efetivo
  novo_banco; q "$2" >/dev/null
  local A0 D0; A0=$(q "$ACLX"); D0=$(q "$DIGITAL")
  for i in $3; do confere "T10 [$1] 46 ANTES acusa $i" "$(item46 $i)" "f"; done
  confere "T10 [$1] acesso existe antes" "$(q "$4")" "t"
  local R; R=$(arq 47-seguranca-correcoes.sql); confere "T10 [$1] 47 aplica sem erro" "$(echo "$R" | grep -ci error)" "0"
  for i in $3; do confere "T10 [$1] 46 DEPOIS $i = true" "$(item46 $i)" "t"; done
  confere "T10 [$1] acesso NEGADO depois" "$(q "$4")" "f"
  confere "T10 [$1] nenhum acesso proibido restante (tabela + coluna)" "$(q "$PROIBIDOS")" "nenhum"
  arq 47-seguranca-correcoes-reverter.sql >/dev/null
  confere "T10 [$1] reverter: ACL EXATO igual ao de antes (inclusive a coluna)" "$(q "$ACLX")" "$A0"
  confere "T10 [$1] reverter: acesso efetivo igual ao de antes" "$(q "$DIGITAL")" "$D0"
  confere "T10 [$1] acesso volta depois da reversão" "$(q "$4")" "t"; }
cenario "1 users UPDATE só na coluna role" "revoke update on public.users from authenticated; grant update (role) on public.users to authenticated;" "U05 U06" \
  "select has_column_privilege('authenticated','public.users','role','UPDATE')"
confere "T10 [1] prova: has_table_privilege NÃO enxerga a coluna (era o ponto cego do 46 antigo)" "$(novo_banco; q "revoke update on public.users from authenticated; grant update (role) on public.users to authenticated; select has_table_privilege('authenticated','public.users','UPDATE')||'/'||has_any_column_privilege('authenticated','public.users','UPDATE')")" "false/true"
cenario "2 users UPDATE só em empresa_id" "revoke update on public.users from authenticated; grant update (empresa_id) on public.users to authenticated;" "U05 U06" \
  "select has_column_privilege('authenticated','public.users','empresa_id','UPDATE')"
cenario "3 users INSERT só numa coluna" "revoke insert on public.users from authenticated; grant insert (name) on public.users to authenticated;" "U05" \
  "select has_any_column_privilege('authenticated','public.users','INSERT')"
cenario "4 users SELECT só na coluna password" "revoke select on public.users from authenticated; grant select (id, name, empresa_id, auth_id, active, password) on public.users to authenticated;" "U04" \
  "select has_column_privilege('authenticated','public.users','password','SELECT')"
confere "T10 [4] depois do 47 o ERP ainda lê as colunas que já lia" "$(novo_banco; q "revoke select on public.users from authenticated; grant select (id, name, empresa_id, auth_id, active, password) on public.users to authenticated;" >/dev/null; arq 47-seguranca-correcoes.sql >/dev/null; como $UA "select name from public.users where auth_id = auth.uid();")" "Admin A"
cenario "5 empresas UPDATE só em status" "revoke update on public.empresas from authenticated; grant update (caixa_saldo_inicial, status) on public.empresas to authenticated;" "EM01" \
  "select has_column_privilege('authenticated','public.empresas','status','UPDATE')"
cenario "6 empresas UPDATE só em plano" "revoke update on public.empresas from authenticated; grant update (caixa_saldo_inicial, plano) on public.empresas to authenticated;" "EM01" \
  "select has_column_privilege('authenticated','public.empresas','plano','UPDATE')"
cenario "7 metas: anon com SELECT só numa coluna" "grant select (mes) on public.metas_financeiras to anon;" "M04" \
  "select has_column_privilege('anon','public.metas_financeiras','mes','SELECT')"
cenario "7b metas: PUBLIC com UPDATE só numa coluna" "grant update (meta_faturamento) on public.metas_financeiras to public;" "M04 M06" \
  "select has_column_privilege('anon','public.metas_financeiras','meta_faturamento','UPDATE')"

echo "== T10.8–T10.10 — tudo junto, com grant option: 47 elimina tudo; reverter devolve exato; 2ª aplicação não mexe na foto"
TUDO="revoke update, insert, select on public.users from authenticated; revoke update on public.empresas from authenticated;
grant select (id, name, username, email, role, active, created_at, phone, cargo, empresa_id, is_vendedor_externo, auth_id, password) on public.users to authenticated;
grant update (role) on public.users to authenticated with grant option; grant update (empresa_id) on public.users to authenticated; grant insert (name) on public.users to authenticated;
grant update (caixa_saldo_inicial, status, plano, trial_fim, dia_vencimento_fatura, modulos) on public.empresas to authenticated; grant insert (nome_empresa) on public.empresas to authenticated;
grant select (mes) on public.metas_financeiras to anon; grant update (meta_faturamento) on public.metas_financeiras to public; grant references (empresa_id) on public.metas_financeiras to authenticated;"
novo_banco; q "$TUDO" >/dev/null; A0=$(q "$ACLX"); D0=$(q "$DIGITAL")
confere "T10.8a antes: acessos proibidos existem" "$(q "$PROIBIDOS" | grep -c 'authenticated:UPDATE:users.role')" "1"
R=$(arq 47-seguranca-correcoes.sql); confere "T10.8b 47 aplica sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T10.8c 47 eliminou TODOS os acessos proibidos (tabela + coluna)" "$(q "$PROIBIDOS")" "nenhum"
for i in U04 U05 U06 EM01 EM02 M04 M06 X01; do confere "T10.8d 46 depois $i = true" "$(item46 $i)" "t"; done
confere "T10.8e ERP continua: login, caixa e revenda" "$(como $UA "select name from public.users where auth_id = auth.uid();")|$(como $UA "update public.empresas set caixa_saldo_inicial = 7 where id = '$EA' returning caixa_saldo_inicial;")" "Admin A|7"
F1=$(q "$ACLX"); FT1=$(q "$FOTO")
R=$(arq 47-seguranca-correcoes.sql); confere "T10.10a 2ª aplicação sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T10.10b 2ª aplicação: foto original IDÊNTICA (não duplicou nem mudou)" "$(q "$FOTO")" "$FT1"
confere "T10.10c 2ª aplicação: nenhuma linha duplicada na foto" "$(q "select count(*) - count(distinct (objeto,tipo,coalesce(coluna,''),papel,privilegio,com_grant)) from tmp10_backup.etapa011_privilegios")" "0"
confere "T10.10d 2ª aplicação: permissões iguais às da 1ª" "$(q "$ACLX")" "$F1"
R=$(arq 47-seguranca-correcoes-reverter.sql); confere "T10.9a reverter sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T10.9b reverter: ACL EXATO igual ao de antes (tabela, colunas, grant option, concedente)" "$(q "$ACLX")" "$A0"
confere "T10.9c reverter: acesso efetivo igual ao de antes" "$(q "$DIGITAL")" "$D0"
confere "T10.9d reverter: grant option da coluna role voltou" "$(q "select a.is_grantable from pg_attribute at, aclexplode(at.attacl) a where at.attrelid='public.users'::regclass and at.attname='role' and pg_get_userbyid(a.grantee)='authenticated' and a.privilege_type='UPDATE'")" "t"
confere "T10.9e reverter: permissão de coluna de PUBLIC em metas voltou" "$(q "select has_column_privilege('anon','public.metas_financeiras','meta_faturamento','UPDATE')")" "t"

echo "== T11 — permissão de coluna concedida por OUTRO papel (o REVOKE de tabela não a retira)"
novo_banco; q "create role tmp10_terceiro_$$ nologin; grant update on public.users to tmp10_terceiro_$$ with grant option; revoke update on public.users from authenticated;" >/dev/null
q "set role tmp10_terceiro_$$; grant update (role) on public.users to authenticated; reset role;" >/dev/null
A0=$(q "$ACLX")
confere "T11.1 46 X01 acusa concessão por papel diferente do dono" "$(item46 X01)" "f"
confere "T11.0 prova: permissão de coluna dada pelo DONO sai com o REVOKE de tabela" "$(q "begin; grant update (cargo) on public.users to authenticated; revoke update on public.users from authenticated; select has_column_privilege('authenticated','public.users','cargo','UPDATE'); rollback;" | grep -E '^(t|f)$')" "f"
confere "T11.2 prova do problema: REVOKE de tabela feito pelo dono NÃO retira" "$(q "begin; revoke update on public.users from authenticated; select has_column_privilege('authenticated','public.users','role','UPDATE'); rollback;" | grep -E '^(t|f)$')" "t"
R=$(arq 47-seguranca-correcoes.sql); confere "T11.3 47 retira assumindo o concedente (sem erro)" "$(echo "$R" | grep -ci error)" "0"
confere "T11.4 nada proibido restante" "$(q "$PROIBIDOS")" "nenhum"
arq 47-seguranca-correcoes-reverter.sql >/dev/null
confere "T11.5 reverter devolve EXATO, inclusive com o concedente original" "$(q "$ACLX")" "$A0"
confere "T11.6 concedente original restaurado" "$(q "select pg_get_userbyid(a.grantor) from pg_attribute at, aclexplode(at.attacl) a where at.attrelid='public.users'::regclass and at.attname='role' and pg_get_userbyid(a.grantee)='authenticated'")" "tmp10_terceiro_$$"

echo "== T12 — concedente que quem executa NÃO pode assumir (como no Supabase, onde postgres não é superusuário): 47 ABORTA"
novo_banco
q "create role tmp10_dono_$$ nologin; create role tmp10_outro_$$ nologin; grant create, temporary on database $DB to tmp10_dono_$$;
   alter table public.users owner to tmp10_dono_$$; alter table public.empresas owner to tmp10_dono_$$; alter table public.metas_financeiras owner to tmp10_dono_$$;
   alter function public.p13_comissao_vendedor() owner to tmp10_dono_$$; alter function public.p13_produto_so_estoque() owner to tmp10_dono_$$;
   grant usage on schema tmp10_seg to tmp10_dono_$$;" >/dev/null
q "set role tmp10_dono_$$; grant update on public.users to tmp10_outro_$$ with grant option; reset role; set role tmp10_outro_$$; grant update (role) on public.users to authenticated; reset role;" >/dev/null
A0=$(q "$ACLX")
R=$(su postgres -c "psql -X -q -d $DB -c 'set role tmp10_dono_$$' -f $TMP/47-seguranca-correcoes.sql" 2>&1)
contem "T12.1 47 ABORTA dizendo o que sobrou" "$R" "ABORTADO (nada mudou): sobrou acesso proibido"
contem "T12.2 mensagem cita o concedente que não pôde ser assumido" "$R" "tmp10_outro_$$"
confere "T12.3 nada mudou (ACL exato igual ao de antes)" "$(q "$ACLX")" "$A0"
confere "T12.4 nenhuma foto gravada" "$(q "select to_regclass('tmp10_backup.etapa011_marcas') is null")" "t"
q "drop owned by tmp10_outro_$$; drop owned by tmp10_dono_$$;" >/dev/null 2>&1

echo "== T13 — Revisão 2: concessões DEPENDENTES (sem CASCADE) e concedente OBRIGATÓRIO na reversão"
novo_banco; q "create role tmp10_t3_$$ nologin; grant update (role) on public.users to authenticated with grant option;" >/dev/null
q "set role authenticated; grant update (role) on public.users to tmp10_t3_$$; reset role;" >/dev/null
A0=$(q "$ACLX")
confere "T13.1 46 X02a acusa: authenticated repassou permissão num objeto do 47" "$(item46 X02a)" "f"
R=$(arq 47-seguranca-correcoes.sql)
contem "T13.2 47 ABORTA antes de mudar (não usa CASCADE)" "$R" "repassaram permissões a outros papéis"
contem "T13.3 mensagem lista a concessão dependente" "$R" "users.role: UPDATE repassado por authenticated a tmp10_t3_$$"
confere "T13.4 nada mudou (ACL exato)" "$(q "$ACLX")" "$A0"
confere "T13.5 a permissão do terceiro continua intacta" "$(q "select has_column_privilege('tmp10_t3_$$','public.users','role','UPDATE')")" "t"
confere "T13.6 nenhuma foto gravada" "$(q "select to_regclass('tmp10_backup.etapa011_marcas') is null")" "t"
novo_banco; q "grant select on public.metas_financeiras to anon with grant option;" >/dev/null
q "set role anon; grant select on public.metas_financeiras to tmp10_t3_$$; reset role;" >/dev/null
A0=$(q "$ACLX"); R=$(arq 47-seguranca-correcoes.sql)
contem "T13.7 anon repassou leitura de metas → 47 ABORTA" "$R" "metas_financeiras: SELECT repassado por anon"
confere "T13.8 nada mudou e o terceiro continua lendo" "$(q "$ACLX")|$(q "select has_table_privilege('tmp10_t3_$$','public.metas_financeiras','SELECT')")" "$A0|t"
novo_banco; q "grant update (role) on public.users to authenticated with grant option;" >/dev/null
A0=$(q "$ACLX"); D0=$(q "$DIGITAL")
R=$(arq 47-seguranca-correcoes.sql); confere "T13.9 grant option SEM dependentes: 47 aplica (RESTRICT basta)" "$(echo "$R" | grep -ci error)" "0"
confere "T13.10 nada proibido restante" "$(q "$PROIBIDOS")" "nenhum"
arq 47-seguranca-correcoes.sql >/dev/null; confere "T13.11 reaplicar: sem erro e sem acesso proibido" "$(q "$PROIBIDOS")" "nenhum"
R=$(arq 47-seguranca-correcoes-reverter.sql); confere "T13.12 reverter sem erro" "$(echo "$R" | grep -ci error)" "0"
confere "T13.13 reverter: ACL EXATO (grant option + concedente) e acesso efetivo iguais aos de antes" "$(q "$ACLX")|$(q "$DIGITAL")" "$A0|$D0"
# reversão nunca concede "como outro"
novo_banco; q "create role tmp10_t4_$$ nologin; grant update on public.users to tmp10_t4_$$ with grant option; revoke update on public.users from authenticated;" >/dev/null
q "set role tmp10_t4_$$; grant update (role) on public.users to authenticated; reset role;" >/dev/null
arq 47-seguranca-correcoes.sql >/dev/null; A47=$(q "$ACLX")
q "update tmp10_backup.etapa011_privilegios set concedente = 'papel_que_nao_existe_$$' where coluna = 'role'" >/dev/null
R=$(arq 47-seguranca-correcoes-reverter.sql)
contem "T13.14 concedente original impossível → reversão ABORTA (não concede como outro)" "$R" "REVERSÃO ABORTADA (nada mudou): não consigo conceder como o concedente original papel_que_nao_existe_$$"
confere "T13.15 nada mudou (estado do 47 preservado)" "$(q "$ACLX")" "$A47"
q "create role tmp10_semdireito_$$ nologin; update tmp10_backup.etapa011_privilegios set concedente = 'tmp10_semdireito_$$' where coluna = 'role'" >/dev/null
R=$(arq 47-seguranca-correcoes-reverter.sql)
contem "T13.16 concedente sem direito de conceder → reversão ABORTA" "$R" "ERROR"
confere "T13.17 nada mudou" "$(q "$ACLX")" "$A47"
q "update tmp10_backup.etapa011_privilegios set concedente = 'tmp10_t4_$$' where coluna = 'role'" >/dev/null
R=$(arq 47-seguranca-correcoes-reverter.sql); confere "T13.18 com o concedente certo, a reversão conclui" "$(echo "$R" | grep -ci error)" "0"
confere "T13.19 concedente restaurado é o original (tmp10_t4)" "$(q "select pg_get_userbyid(a.grantor) from pg_attribute at, aclexplode(at.attacl) a where at.attrelid='public.users'::regclass and at.attname='role' and pg_get_userbyid(a.grantee)='authenticated'")" "tmp10_t4_$$"
confere "T13.20 a conferência interna do reverter compara o concedente" "$(grep -c "coalesce(concedente, '?')" $TMP/47-seguranca-correcoes-reverter.sql)" "2"
q "drop owned by tmp10_t3_$$; drop owned by tmp10_t4_$$; drop owned by tmp10_semdireito_$$;" >/dev/null 2>&1

echo "== T14 — X02 separado por escopo (revisão do ChatGPT): repasse FORA do 47 não bloqueia; DENTRO bloqueia"
novo_banco; q "create role tmp10_t5_$$ nologin; grant select on public.products to authenticated with grant option;" >/dev/null
q "set role authenticated; grant select on public.products to tmp10_t5_$$; reset role;" >/dev/null
confere "T14.1 repasse em products (fora do 47): X02a = true (não bloqueia)" "$(item46 X02a)" "t"
confere "T14.2 repasse em products: X02b = false (informativo, acusa)" "$(item46 X02b)" "f"
C7=$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | grep -E '^D7 repasse\|')
confere "T14.3 detalhe D7 identifica escopo, objeto, tipo, privilégio, concedente e beneficiário" "$C7" "D7 repasse|products||não (informativo)|tipo=tabela; privilegio=SELECT; concedente=authenticated; beneficiario=tmp10_t5_$$"
A0=$(q "$ACLX"); R=$(arq 47-seguranca-correcoes.sql)
confere "T14.4 47 NÃO é bloqueado por repasse fora do seu escopo (aplica sem erro)" "$(echo "$R" | grep -ci error)" "0"
confere "T14.5 47 não tocou no repasse fora do escopo (terceiro continua lendo products)" "$(q "select has_table_privilege('tmp10_t5_$$','public.products','SELECT')")" "t"
confere "T14.6 nada proibido restante nos objetos do 47" "$(q "$PROIBIDOS")" "nenhum"
arq 47-seguranca-correcoes-reverter.sql >/dev/null; confere "T14.7 reverter volta exato" "$(q "$ACLX")" "$A0"
q "grant select (name) on public.users to authenticated with grant option; set role authenticated; grant select (name) on public.users to tmp10_t5_$$; reset role;" >/dev/null
confere "T14.8 repasse em users (dentro do 47): X02a = false" "$(item46 X02a)" "f"
confere "T14.9 detalhe D7 marca o repasse de users como 'sim (bloqueia o 47)'" "$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | grep -cE '^D7 repasse\|users\.name\|\|sim \(bloqueia o 47\)\|tipo=coluna; privilegio=SELECT; concedente=authenticated; beneficiario=tmp10_t5_')" "1"
contem "T14.10 e o 47 aborta nesse caso" "$(arq 47-seguranca-correcoes.sql)" "users.name: SELECT repassado por authenticated a tmp10_t5_$$"
S=$(su postgres -c "psql -X -q -At -d $DB -c 'begin transaction read only' -f $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql -c 'commit'" 2>&1 | grep -ci 'error'); confere "T14.11 46 (com X02a/X02b e detalhe D7) também roda dentro de uma transação READ ONLY EXTERNA (aberta pelo teste)" "$S" "0"
confere "T14.12 46 sem comando de escrita e sem SET/DO/CALL/COPY/LOCK (só SELECT)" "$(codigo46 | grep -ciE '\b(insert|update|delete|truncate|alter|create|drop|grant|revoke|set|do|call|copy|lock|execute|perform)\b')" "0"
confere "T14.13 saída do 46 sem token nem senha" "$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | grep -cE 'SIM-AT|SIM-RT|SENHA-LEGADO|senhaAntiga')" "0"
q "drop owned by tmp10_t5_$$;" >/dev/null 2>&1

echo "== T15 — Revisões 4/4.2: 46 = UM SELECT robusto ao jeito de colar/enviar; 46b impõe SOMENTE LEITURA (modo SQL Editor)"
novo_banco
OUT=$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql)
confere "T15.1 46 como comando único (Supabase): sem erro e sem aviso" "$(echo "$OUT" | grep -ciE 'error|warning')" "0"
confere "T15.2 o ÚNICO resultado traz o checklist inteiro (E0, M, U, EM, F, P, X, R, C, AG)" "$(echo "$OUT" | cut -d'|' -f1 | grep -vE '^D[0-9]' | sort -u | tr '\n' ' ')" "AG C E0 EM F M P R U X "
confere "T15.3 e também os detalhes (antigas consultas 2–4) na mesma tabela" "$(echo "$OUT" | cut -d'|' -f1 | grep -E '^D[2-4]' | sort -u | tr '\n' ' ')" "D2 tabela D3 funcao D4 politica "
confere "T15.4 E0 completo na tabela única (12 itens)" "$(echo "$OUT" | grep -c '^E0|')" "12"
confere "T15.5 o arquivo é UM único comando (um só ';', no fim)" "$(codigo46 | tr -cd ';' | wc -c)/$(codigo46 | tr -d ' \n' | tail -c 1)" "1/;"
confere "T15.6 robusto: sem comentário de linha, sem ';' dentro de texto, sem barra invertida, com LIMIT explícito no fim" "$(f=$TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql; perl -0ne "s{'(?:[^']|'')*'}{}g; print((/--/ ? 'tem--' : 'ok'), '|')" $f; perl -0ne "my @t = /'(?:[^']|'')*'/g; print((grep(/;/, @t) ? 'tem;' : 'ok'), '|')" $f; grep -c '\\\\' $f; codigo46 | grep -ciE 'limit [0-9]+;\s*$')" "ok|ok|0
1"
contem "T15.7 roda numa sessão em que TODA transação é somente leitura (default_transaction_read_only=on)" "$(su postgres -c "PGOPTIONS='-c default_transaction_read_only=on' bash $TMP/executar-como-supabase.sh $DB $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql" 2>&1 | grep -c '^E0|')" "12"
confere "T15.8 executar o 46 não abre identificador de escrita (pg_current_xact_id_if_assigned continua NULL)" "$(su postgres -c "psql -X -q -At -d $DB -c 'begin' -f $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql -c 'select coalesce(pg_current_xact_id_if_assigned()::text, chr(78)||chr(85)||chr(76)||chr(76))' -c 'rollback'" 2>&1 | tail -1)" "NULL"
# o texto pode chegar ao editor sem quebras de linha, com CRLF ou sem comentários: o resultado tem de ser o MESMO
REF=$(sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | md5sum)
python3 -c "import re,sys; s=open(sys.argv[1]).read(); open(sys.argv[2],'w').write(s.replace(chr(10),' ')); open(sys.argv[3],'w').write(s.replace(chr(10),chr(13)+chr(10))); open(sys.argv[4],'w').write(re.sub(r'/[*].*?[*]/','',s,flags=re.S))" $TMP/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql $TMP/46-uma-linha.sql $TMP/46-crlf.sql $TMP/46-sem-coment.sql; chmod a+r $TMP/46-*.sql
confere "T15.16 46 colado SEM quebras de linha dá o mesmo resultado" "$(sup 46-uma-linha.sql | md5sum)" "$REF"
confere "T15.17 46 com quebras de linha do Windows (CRLF) dá o mesmo resultado" "$(sup 46-crlf.sql | md5sum)" "$REF"
confere "T15.18 46 sem os comentários dá o mesmo resultado" "$(sup 46-sem-coment.sql | md5sum)" "$REF"
contem "T15.9 46b como comando único: SET TRANSACTION READ ONLY + fingir sessões funciona" "$(sup 46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql)" "4 login(s) ativo(s) conferido(s); minha_empresa_id errada em 0"
{ sed -n '1,/^set transaction read only;/p' $TMP/46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql; echo "update public.users set role = 'x';"; sed -n '/^set transaction read only;/,$p' $TMP/46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql | tail -n +2; } > $TMP/46b-com-escrita.sql; chmod a+r $TMP/46b-com-escrita.sql
contem "T15.10 escrita injetada no 46b também é RECUSADA" "$(sup 46b-com-escrita.sql)" "cannot execute UPDATE in a read-only transaction"
confere "T15.11 nada alterado em users" "$(q "select count(*) from public.users where role = 'x'")" "0"
D3=$(echo "$OUT" | grep '^D3 funcao|')
confere "T15.13 D3 lista as funções (tmp10_seg, p13_*, fin_ajustar_saldo)" "$( [ "$(echo "$D3" | grep -c .)" -ge 3 ] && echo sim )" "sim"
confere "T15.14 D3 NÃO mostra o código das funções" "$(echo "$D3" | grep -ciE 'create or replace|language|begin|return |select |\$function\$|\$\$|definicao')" "0"
confere "T15.15 D3 mostra só nome, segurança, search_path, retorno e permissões" "$(echo "$D3" | cut -d'|' -f5 | sed -E 's/=[^;]*//g' | sort -u)" "seguranca; search_path; retorna; quem_executa"
confere "T15.12 com o 47 aplicado, o 46 (comando único) continua respondendo" "$(arq 47-seguranca-correcoes.sql >/dev/null; sup 46-seguranca-AUDITORIA-GERAL-somente-leitura.sql | grep -c '^E0|')" "12"

echo
echo "TOTAL: $OKS OK, $FALHAS falha(s)"
su postgres -c "dropdb --if-exists $DB" >/dev/null 2>&1; su postgres -c "psql -Xq -c 'drop role if exists tmp10_terceiro_$$' -c 'drop role if exists tmp10_dono_$$' -c 'drop role if exists tmp10_outro_$$' -c 'drop role if exists tmp10_t3_$$' -c 'drop role if exists tmp10_t4_$$' -c 'drop role if exists tmp10_semdireito_$$' -c 'drop role if exists tmp10_t5_$$'" >/dev/null 2>&1; rm -rf $TMP
[ $FALHAS -eq 0 ]
