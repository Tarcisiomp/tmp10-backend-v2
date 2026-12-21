#!/bin/bash
# Ciclo de testes do SQL 56 em PostgreSQL LOCAL (NUNCA no Supabase). Uso: sudo bash rodar-ciclo-sql56.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql56_$$; mkdir -p $TMP; cp "$SQL"/56-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql56_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
como(){ printf "begin;\nset local role authenticated;\nselect set_config('request.jwt.claim.sub','%s',true) \\\\g /dev/null\n%s\n%s;\n" "$1" "$2" "${3:-rollback}" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
anon(){ printf "begin;\nset local role anon;\n%s\nrollback;\n" "$1" > $TMP/a.sql; chmod a+r $TMP/a.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/a.sql" 2>&1; }
EA=0a000000-0000-4000-8000-00000000000a; EB=0b000000-0000-4000-8000-00000000000b
UA=aa000000-0000-4000-8000-0000000000a1; UB=bb000000-0000-4000-8000-0000000000b1; UV=aa000000-0000-4000-8000-0000000000a9
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null
FIXAS="select md5(string_agg(id||nome||valor||ativo, ',' order by id)) from public.despesas_fixas"
H0=$(q "$FIXAS")

echo "== 1. Pré-teste (somente leitura)"
P=$(arq 56-pre-teste-somente-leitura.sql)
confere "pré-teste: 6 itens ok" "$(echo "$P" | grep -c '|t|')" "6"
confere "pré-teste não criou a tabela" "$(q "select to_regclass('public.despesas_avulsas') is null")" "t"

echo "== 2. Aplicar o 56 (e de novo: não duplica)"
contem "56 aplicado" "$(arq 56-gastos-do-dia.sql)" "SQL 56 aplicado"
contem "56 aplicado 2ª vez sem erro" "$(arq 56-gastos-do-dia.sql)" "SQL 56 aplicado"
confere "despesas fixas intactas" "$(q "$FIXAS")" "$H0"
confere "RLS ligado" "$(q "select relrowsecurity from pg_class where oid='public.despesas_avulsas'::regclass")" "t"
confere "pré-teste depois do 56 continua ok" "$(arq 56-pre-teste-somente-leitura.sql | grep -c '|t|')" "6"

echo "== 3. Lançar, corrigir e excluir (como a tela faz)"
R=$(como $UA "insert into public.despesas_avulsas (empresa_id, descricao, valor) values ('$EA','Posto Ipiranga - combustível',150) returning to_char(data,'YYYY-MM-DD')||'|'||valor;" commit)
confere "gasto lançado com a data de hoje (Brasília)" "$R" "$(TZ=America/Sao_Paulo date +%F)|150.00"
R=$(como $UA "insert into public.despesas_avulsas (empresa_id, data, descricao, valor) values ('$EA','2026-12-18','Peça da seladora',80.5) returning valor;" commit)
confere "gasto com data escolhida" "$R" "80.50"
ID=$(q "select id from public.despesas_avulsas where descricao='Peça da seladora'")
confere "correção de valor, data e descrição" "$(como $UA "update public.despesas_avulsas set valor=95, data='2026-12-19', descricao='Peça da seladora (troca)', updated_at=now() where id='$ID' returning valor||'|'||data;" commit)" "95.00|2026-12-19"
confere "excluir pela tela = desativar" "$(como $UA "update public.despesas_avulsas set ativo=false where id='$ID' returning ativo;" commit)" "f"
contem "apagar de verdade é bloqueado" "$(como $UA "delete from public.despesas_avulsas where id='$ID';")" "permission denied"
contem "trocar a empresa do gasto é bloqueado" "$(como $UA "update public.despesas_avulsas set empresa_id='$EB' where id='$ID';")" "permission denied"
contem "valor zero recusado" "$(como $UA "insert into public.despesas_avulsas (empresa_id, descricao, valor) values ('$EA','X',0);")" "check constraint"
contem "sem descrição recusado" "$(como $UA "insert into public.despesas_avulsas (empresa_id, descricao, valor) values ('$EA','  ',10);")" "check constraint"

echo "== 4. Isolamento entre empresas"
confere "B não vê gastos de A" "$(como $UB "select count(*) from public.despesas_avulsas;")" "0"
contem "B não lança gasto na empresa A" "$(como $UB "insert into public.despesas_avulsas (empresa_id, descricao, valor) values ('$EA','invasão',10);")" "row-level security"
confere "B não altera gasto de A (0 linhas)" "$(como $UB "with u as (update public.despesas_avulsas set valor=1 returning 1) select count(*) from u;")" "0"
confere "vendedor externo de A não vê" "$(como $UV "select count(*) from public.despesas_avulsas;")" "0"
contem "vendedor externo não lança" "$(como $UV "insert into public.despesas_avulsas (empresa_id, descricao, valor) values ('$EA','x',10);")" "row-level security"
contem "anônimo não lê" "$(anon "select count(*) from public.despesas_avulsas;")" "permission denied"
confere "A vê os seus 2" "$(como $UA "select count(*) from public.despesas_avulsas;")" "2"

echo "== 5. Reverter (desliga sem apagar) e religar"
contem "reverter aplicado" "$(arq 56-gastos-do-dia-reverter.sql)" "SQL 56 revertido"
confere "tabela some do nome usado pelo sistema" "$(q "select to_regclass('public.despesas_avulsas') is null")" "t"
confere "dados preservados" "$(q "select count(*) from public.despesas_avulsas_desligada")" "2"
contem "reverter 2ª vez sem erro" "$(arq 56-gastos-do-dia-reverter.sql)" "SQL 56 revertido"
q "alter table public.despesas_avulsas_desligada rename to despesas_avulsas;" >/dev/null
contem "religar: 56 de novo" "$(arq 56-gastos-do-dia.sql)" "SQL 56 aplicado"
confere "religado com os mesmos dados" "$(como $UA "select count(*) from public.despesas_avulsas;")" "2"

su postgres -c "dropdb $DB"; rm -rf $TMP
echo; echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
[ $FALHAS -eq 0 ]
