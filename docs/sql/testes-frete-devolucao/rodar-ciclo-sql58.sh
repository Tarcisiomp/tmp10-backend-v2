#!/bin/bash
# Ciclo de testes do SQL 58 em PostgreSQL LOCAL (NUNCA no Supabase). Uso: sudo bash rodar-ciclo-sql58.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql58_$$; mkdir -p $TMP; cp "$SQL"/57-*.sql "$SQL"/58-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql58_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
como(){ printf "begin;\nset local role authenticated;\nselect set_config('request.jwt.claim.sub','%s',true) \\\\g /dev/null\n%s\nrollback;\n" "$1" "$2" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
servico(){ printf "begin;\nset local role service_role;\n%s\ncommit;\n" "$1" > $TMP/s.sql; chmod a+r $TMP/s.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/s.sql" 2>&1; }
EA=0a000000-0000-4000-8000-00000000000a; EB=0b000000-0000-4000-8000-00000000000b
UA=aa000000-0000-4000-8000-0000000000a1; UB=bb000000-0000-4000-8000-0000000000b1
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null; arq 57-devolucoes-ml.sql >/dev/null
servico "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo, valor_venda, anulada) values ('$EA','1','devolucao',71.09,true), ('$EB','2','devolucao',10,true);" >/dev/null
H0=$(q "select md5(string_agg(empresa_id||ml_order_id||tipo||valor_venda||anulada, ',' order by ml_order_id)) from public.ml_devolucoes")

echo "== 1. Pré-teste (somente leitura)"
confere "pré-teste: 3 itens ok" "$(arq 58-pre-teste-somente-leitura.sql | grep -c '|t|')" "3"
confere "pré-teste não criou colunas" "$(q "select count(*) from information_schema.columns where table_name='ml_devolucoes' and column_name like 'frete_devolucao%'")" "0"

echo "== 2. Aplicar o 58 (e de novo)"
contem "58 aplicado" "$(arq 58-frete-devolucao.sql)" "SQL 58 aplicado"
contem "58 aplicado 2ª vez sem erro" "$(arq 58-frete-devolucao.sql)" "SQL 58 aplicado"
confere "dados existentes intactos" "$(q "select md5(string_agg(empresa_id||ml_order_id||tipo||valor_venda||anulada, ',' order by ml_order_id)) from public.ml_devolucoes")" "$H0"
confere "colunas novas começam zeradas" "$(q "select sum(frete_devolucao)||'|'||count(*) filter (where cobrancas_ml = '[]'::jsonb) from public.ml_devolucoes")" "0.00|2"
confere "pré-teste depois do 58 continua ok" "$(arq 58-pre-teste-somente-leitura.sql | grep -c '|t|')" "3"

echo "== 3. Backend grava o frete; a tela só lê o da própria empresa"
servico "update public.ml_devolucoes set frete_devolucao=12.07, frete_devolucao_cobrado=12.07, frete_devolucao_data='2026-12-15', cobrancas_ml='[{\"descricao\":\"Tarifa de devolução\",\"valor\":12.07}]' where ml_order_id='1';" >/dev/null
confere "A lê o frete" "$(como $UA "select frete_devolucao||'|'||frete_devolucao_data from public.ml_devolucoes;")" "12.07|2026-12-15"
confere "B não vê o de A" "$(como $UB "select count(*) from public.ml_devolucoes where ml_order_id='1';")" "0"
contem "tela não altera o frete" "$(como $UA "update public.ml_devolucoes set frete_devolucao=0;")" "permission denied"

echo "== 4. Reverter e refazer"
contem "reverter aplicado" "$(arq 58-frete-devolucao-reverter.sql)" "SQL 58 revertido"
confere "colunas removidas" "$(q "select count(*) from information_schema.columns where table_name='ml_devolucoes' and column_name like 'frete_devolucao%'")" "0"
confere "resto intacto" "$(q "select md5(string_agg(empresa_id||ml_order_id||tipo||valor_venda||anulada, ',' order by ml_order_id)) from public.ml_devolucoes")" "$H0"
contem "reverter 2ª vez sem erro" "$(arq 58-frete-devolucao-reverter.sql)" "SQL 58 revertido"
contem "refazer o 58" "$(arq 58-frete-devolucao.sql)" "SQL 58 aplicado"

su postgres -c "dropdb $DB"; rm -rf $TMP
echo; echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
[ $FALHAS -eq 0 ]
