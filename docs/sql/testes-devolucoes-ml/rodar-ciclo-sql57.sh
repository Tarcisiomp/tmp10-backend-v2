#!/bin/bash
# Ciclo de testes do SQL 57 em PostgreSQL LOCAL (NUNCA no Supabase). Uso: sudo bash rodar-ciclo-sql57.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql57_$$; mkdir -p $TMP; cp "$SQL"/57-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql57_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
como(){ printf "begin;\nset local role authenticated;\nselect set_config('request.jwt.claim.sub','%s',true) \\\\g /dev/null\n%s\nrollback;\n" "$1" "$2" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
servico(){ printf "begin;\nset local role service_role;\n%s\ncommit;\n" "$1" > $TMP/s.sql; chmod a+r $TMP/s.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/s.sql" 2>&1; }
anon(){ printf "begin;\nset local role anon;\n%s\nrollback;\n" "$1" > $TMP/a.sql; chmod a+r $TMP/a.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/a.sql" 2>&1; }
EA=0a000000-0000-4000-8000-00000000000a; EB=0b000000-0000-4000-8000-00000000000b
UA=aa000000-0000-4000-8000-0000000000a1; UB=bb000000-0000-4000-8000-0000000000b1; UV=aa000000-0000-4000-8000-0000000000a9
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null
PED="select md5(string_agg(ml_order_id||total_amount||status, ',' order by id)) from public.ml_orders"; H0=$(q "$PED")

echo "== 1. Pré-teste (somente leitura)"
confere "pré-teste: 6 itens ok" "$(arq 57-pre-teste-somente-leitura.sql | grep -c '|t|')" "6"
confere "pré-teste não criou a tabela" "$(q "select to_regclass('public.ml_devolucoes') is null")" "t"

echo "== 2. Aplicar o 57 (e de novo)"
contem "57 aplicado" "$(arq 57-devolucoes-ml.sql)" "SQL 57 aplicado"
contem "57 aplicado 2ª vez sem erro" "$(arq 57-devolucoes-ml.sql)" "SQL 57 aplicado"
confere "pedidos intactos" "$(q "$PED")" "$H0"
confere "RLS ligado" "$(q "select relrowsecurity from pg_class where oid='public.ml_devolucoes'::regclass")" "t"
confere "pré-teste depois do 57 continua ok" "$(arq 57-pre-teste-somente-leitura.sql | grep -c '|t|')" "6"

echo "== 3. O backend grava (chave de serviço), inclusive atualizando o mesmo pedido"
servico "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo, valor_venda, valor_pago, valor_reembolsado, anulada, aberta_em) values ('$EA','2000020094919968','devolucao',71.09,71.09,71.09,true,'2026-12-15T10:00:00-03');" >/dev/null
servico "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo, valor_venda, anulada) values ('$EB','999','cancelamento',10,true);" >/dev/null
servico "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo, valor_venda, anulada) values ('$EA','2000020094919968','devolucao',71.09,true) on conflict (empresa_id, ml_order_id) do update set dinheiro='refunded', updated_at=now();" >/dev/null
confere "um registro por pedido (upsert atualiza)" "$(q "select count(*)||'|'||max(dinheiro) from public.ml_devolucoes where ml_order_id='2000020094919968'")" "1|refunded"
contem "tipo inválido recusado" "$(servico "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo) values ('$EA','x','outro');")" "check constraint"

echo "== 4. Pela tela: só leitura e só a própria empresa"
confere "A vê o seu" "$(como $UA "select count(*) from public.ml_devolucoes;")" "1"
confere "B vê só o seu" "$(como $UB "select string_agg(ml_order_id, ',') from public.ml_devolucoes;")" "999"
confere "vendedor externo não vê" "$(como $UV "select count(*) from public.ml_devolucoes;")" "0"
contem "tela não grava" "$(como $UA "insert into public.ml_devolucoes (empresa_id, ml_order_id, tipo) values ('$EA','1','devolucao');")" "permission denied"
contem "tela não altera" "$(como $UA "update public.ml_devolucoes set anulada=false;")" "permission denied"
contem "tela não apaga" "$(como $UA "delete from public.ml_devolucoes;")" "permission denied"
contem "anônimo não lê" "$(anon "select count(*) from public.ml_devolucoes;")" "permission denied"

echo "== 5. Reverter (desliga sem apagar) e religar"
contem "reverter aplicado" "$(arq 57-devolucoes-ml-reverter.sql)" "SQL 57 revertido"
confere "nome usado pelo sistema some" "$(q "select to_regclass('public.ml_devolucoes') is null")" "t"
confere "dados preservados" "$(q "select count(*) from public.ml_devolucoes_desligada")" "2"
contem "reverter 2ª vez sem erro" "$(arq 57-devolucoes-ml-reverter.sql)" "SQL 57 revertido"
q "alter table public.ml_devolucoes_desligada rename to ml_devolucoes;" >/dev/null
contem "religar: 57 de novo" "$(arq 57-devolucoes-ml.sql)" "SQL 57 aplicado"
confere "religado com os mesmos dados" "$(como $UA "select count(*) from public.ml_devolucoes;")" "1"

su postgres -c "dropdb $DB"; rm -rf $TMP
echo; echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
[ $FALHAS -eq 0 ]
