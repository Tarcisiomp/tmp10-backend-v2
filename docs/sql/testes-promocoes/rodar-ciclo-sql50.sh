#!/bin/bash
# Ciclo de testes do SQL 50 (pré-teste, aplicar, regras do banco, repetir, reverter, aplicar de novo) em PostgreSQL LOCAL.
# NUNCA no Supabase. Uso: sudo bash rodar-ciclo-sql50.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql50_$$; mkdir -p $TMP; cp "$SQL"/50-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql50_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
backend(){ printf "begin;\nset local role service_role;\n%s\ncommit;\n" "$1" > $TMP/b.sql; chmod a+r $TMP/b.sql; su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/b.sql" 2>&1; }
como(){ printf "begin;\nset local role %s;\n%s\nrollback;\n" "$1" "$2" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
DIGITAL="select md5(coalesce(string_agg(c.relname || ':' || c.relkind, ',' order by c.relname), '')) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'"
EA=0a000000-0000-4000-8000-00000000000a; EB=0b000000-0000-4000-8000-00000000000b; CA=ca000000-0000-4000-8000-00000000000a; CB=cb000000-0000-4000-8000-00000000000b
U=a1000000-0000-4000-8000-000000000001
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null

echo "== 1. Pré-teste (somente leitura) antes do 50"
P=$(arq 50-pre-teste-somente-leitura.sql)
confere "pré-teste: todos os itens P ok" "$(echo "$P" | grep '^P' | grep -c '|t|')" "6"
contem "pré-teste: informa 0 tabelas promocoes" "$P" "P3 nenhuma tabela promocoes_\* ainda|t|0 encontrada"
ANTES=$(q "$DIGITAL")
confere "pré-teste não gravou nada" "$(q "$DIGITAL")" "$ANTES"

echo "== 2. Aplicar o 50"
R=$(arq 50-central-promocoes.sql); contem "50 aplicado" "$R" "SQL 50 aplicado"
confere "6 tabelas criadas" "$(q "select count(*) from pg_tables where schemaname='public' and tablename like 'promocoes\_%'")" "6"
confere "RLS ligado nas 6" "$(q "select count(*) from pg_class where relname like 'promocoes\_%' and relkind='r' and relrowsecurity")" "6"
confere "anon sem nenhum acesso" "$(como anon "select count(*) from public.promocoes_anuncios" | grep -c 'permission denied')" "1"
X=$(como authenticated "insert into public.promocoes_lotes (empresa_id, conta_id, usuario_id, estado, inicio, fim) values ('$EA','$CA','$U','preparando',current_date,current_date);"); confere "authenticated sem nenhum acesso" "$(echo "$X" | grep -c "permission denied")" "1"

echo "== 3. Regras do banco (como o backend, service_role)"
contem "conta de OUTRA empresa é recusada" "$(backend "insert into public.promocoes_anuncios (empresa_id, conta_id, item_id) values ('$EA','$CB','MLB1234567');")" "não pertence\|nao pertence"
confere "anúncio da própria conta é aceito" "$(backend "insert into public.promocoes_anuncios (empresa_id, conta_id, item_id, preco, situacao_promo) values ('$EA','$CA','MLB1234567',100,'sem_promocao');" | grep -c ERROR)" "0"
contem "desconto inválido (100%) recusado" "$(backend "insert into public.promocoes_rascunhos (empresa_id, conta_id, usuario_id, desconto_geral, inicio, fim) values ('$EA','$CA','$U',100,current_date,current_date);")" "violates check"
contem "período acima de 14 dias recusado" "$(backend "insert into public.promocoes_rascunhos (empresa_id, conta_id, usuario_id, inicio, fim) values ('$EA','$CA','$U',current_date,current_date+15);")" "violates check"
backend "insert into public.promocoes_rascunhos (id, empresa_id, conta_id, usuario_id, desconto_geral, inicio, fim) values ('11111111-0000-4000-8000-000000000001','$EA','$CA','$U',10,current_date,current_date+7);" >/dev/null
contem "autorização de prejuízo sem autor recusada" "$(backend "insert into public.promocoes_selecao (rascunho_id, empresa_id, conta_id, item_id, prejuizo_autorizado) values ('11111111-0000-4000-8000-000000000001','$EA','$CA','MLB1234567',true);")" "promocoes_selecao_autorizacao"
backend "insert into public.promocoes_lotes (id, empresa_id, conta_id, usuario_id, estado, inicio, fim) values ('22222222-0000-4000-8000-000000000001','$EA','$CA','$U','preparando',current_date,current_date+7);" >/dev/null
contem "segundo lote ativo na mesma conta recusado (sem duplicidade)" "$(backend "insert into public.promocoes_lotes (empresa_id, conta_id, usuario_id, estado, inicio, fim) values ('$EA','$CA','$U','pronto',current_date,current_date+7);")" "promocoes_um_lote_ativo_por_conta"
contem "item com prejuízo SEM autorização não entra como incluido" "$(backend "insert into public.promocoes_lote_itens (lote_id, empresa_id, conta_id, item_id, preco_original, desconto_pct, preco_promocional, calculo, estado) values ('22222222-0000-4000-8000-000000000001','$EA','$CA','MLB1234567',100,10,90,'{\"lucro\":-2}','incluido');")" "promocoes_item_prejuizo_autorizado"
confere "item com prejuízo AUTORIZADO entra" "$(backend "insert into public.promocoes_lote_itens (lote_id, empresa_id, conta_id, item_id, preco_original, desconto_pct, preco_promocional, calculo, estado, prejuizo_autorizado) values ('22222222-0000-4000-8000-000000000001','$EA','$CA','MLB1234567',100,10,90,'{\"lucro\":-2}','incluido',true);" | grep -c ERROR)" "0"
contem "item de outra conta no lote recusado" "$(backend "insert into public.promocoes_lote_itens (lote_id, empresa_id, conta_id, item_id, estado) values ('22222222-0000-4000-8000-000000000001','$EB','$CB','MLB7654321','fora_dados');")" "nao confere\|não confere"
backend "update public.promocoes_lotes set estado='pronto' where id='22222222-0000-4000-8000-000000000001';" >/dev/null
contem "lote congelado: item novo recusado" "$(backend "insert into public.promocoes_lote_itens (lote_id, empresa_id, conta_id, item_id, estado) values ('22222222-0000-4000-8000-000000000001','$EA','$CA','MLB1111111','fora_dados');")" "lote congelado"
contem "lote congelado: preço não muda" "$(backend "update public.promocoes_lote_itens set preco_promocional=80 where item_id='MLB1234567';")" "lote congelado"
confere "lote congelado: estado do item pode mudar (simulado/ativado)" "$(backend "update public.promocoes_lote_itens set estado='simulado' where item_id='MLB1234567';" | grep -c ERROR)" "0"

echo "== 4. Rodar o 50 de novo: aborta e não muda nada"
D1=$(q "$DIGITAL"); R2=$(arq 50-central-promocoes.sql)
contem "segunda execução aborta" "$R2" "ABORTADO (nada mudou)"
confere "nada mudou" "$(q "$DIGITAL")" "$D1"

echo "== 5. Reverter volta ao estado de antes; aplicar de novo funciona"
R3=$(arq 50-central-promocoes-reverter.sql); contem "reverter aplicado" "$R3" "SQL 50 revertido"
confere "estado idêntico ao de antes do 50" "$(q "$DIGITAL")" "$ANTES"
confere "tabelas existentes intactas (empresas, contas)" "$(q "select (select count(*) from public.empresas) || '/' || (select count(*) from public.ml_accounts)")" "2/2"
R4=$(arq 50-central-promocoes.sql); contem "50 aplicado de novo" "$R4" "SQL 50 aplicado"

echo "== 6. Sem o SQL 41 (comandos), o 50 aborta"
su postgres -c "createdb ${DB}_b"; DB0=$DB; DB=${DB}_b; arq esquema-minimo.sql >/dev/null; q "drop table public.comandos" >/dev/null
R5=$(arq 50-central-promocoes.sql); contem "aborta sem a Central de Comandos" "$R5" "SQL 41"
confere "nenhuma tabela criada" "$(q "select count(*) from pg_tables where tablename like 'promocoes\_%'")" "0"
DB=$DB0
su postgres -c "dropdb $DB; dropdb ${DB}_b"; rm -rf $TMP
echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
