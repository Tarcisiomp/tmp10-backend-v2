#!/bin/bash
# Ciclo de testes do SQL 53 em PostgreSQL LOCAL (NUNCA no Supabase). Uso: sudo bash rodar-ciclo-sql53.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql53_$$; mkdir -p $TMP; cp "$SQL"/53-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql53_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
como(){ printf "begin;\nset local role %s;\n%s\nrollback;\n" "$1" "$2" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null
OUTRAS="select md5(string_agg(id||coalesce(ml_user_id,'')||coalesce(nickname,'')||coalesce(access_token,'')||coalesce(refresh_token,'')||coalesce(expires_at::text,'')||coalesce(active::text,''), ',' order by id)) from public.ml_accounts where id <> '59f823b3-6de8-4873-ac53-864f64454d3a'"
H0=$(q "$OUTRAS")

echo "== 1. Pré-teste"
P=$(arq 53-pre-teste-somente-leitura.sql)
confere "P1–P4 ok" "$(echo "$P" | grep '^P[1-4]' | grep -c '|t|')" "4"
confere "pré-teste não gravou nada" "$(q "$OUTRAS")" "$H0"
echo "== 2. Aplicar (2 vezes)"
R=$(arq 53-shopee-segundo-app.sql); contem "53 aplicado e conferência mostra a conta nova como app2" "$R" "tarcisiompereira@hotmail.com|shopee_1797014966089_8419|app2|f"
contem "loja principal aparece como (principal) com token" "$R" "Adao Materiais Shopee|351876554|(principal)|t"
contem "53 aplicado 2ª vez sem erro" "$(arq 53-shopee-segundo-app.sql)" "app2"
confere "SÓ a conta escolhida virou app2" "$(q "select string_agg(nickname, ',') from public.ml_accounts where shopee_app is not null")" "tarcisiompereira@hotmail.com"
confere "nenhuma outra linha mudou (Adao, ML, TMP SHOPEE)" "$(q "$OUTRAS")" "$H0"
echo "== 3. Travas"
contem "navegador não muda o app da loja principal" "$(como authenticated "update public.ml_accounts set shopee_app='app2' where ml_user_id='351876554';")" "SHOPEE_APP"
contem "navegador não tira o app2 da conta nova" "$(como authenticated "update public.ml_accounts set shopee_app=null where id='59f823b3-6de8-4873-ac53-864f64454d3a';")" "SHOPEE_APP"
contem "navegador não cria conta já com app" "$(como authenticated "insert into public.ml_accounts (ml_user_id, nickname, platform, shopee_app) values ('x1','X','shopee','app2');")" "SHOPEE_APP"
confere "navegador continua podendo desativar/reativar (como hoje)" "$(como authenticated "update public.ml_accounts set active=false where ml_user_id='351876554' returning 'ok';")" "ok"
confere "navegador continua criando conta Shopee manual (como hoje)" "$(como authenticated "insert into public.ml_accounts (ml_user_id, nickname, platform, active) values ('shopee_x','Nova manual','shopee',true) returning 'ok';")" "ok"
confere "servidor (service_role) grava o token e o App ID da conta nova" "$(como service_role "update public.ml_accounts set ml_user_id='998877', access_token='AT', refresh_token='RT', shopee_partner_id='2002' where id='59f823b3-6de8-4873-ac53-864f64454d3a' and shopee_app='app2' returning 'ok';")" "ok"
contem "app desconhecido recusado" "$(q "update public.ml_accounts set shopee_app='app3' where id='cb7474b3-c0bd-4e56-9c0b-6f065d26280f';")" "ml_accounts_shopee_app_valores"
contem "conta do Mercado Livre não pode ser app2" "$(q "update public.ml_accounts set shopee_app='app2' where nickname='ML Adao';")" "ml_accounts_shopee_app_valores"
contem "mesma loja em duas contas continua impossível (índice único de sempre)" "$(q "update public.ml_accounts set ml_user_id='351876554' where id='59f823b3-6de8-4873-ac53-864f64454d3a';")" "ml_accounts_ml_user_id_key"
echo "== 4. Conta já conectada NÃO é marcada"
q "update public.ml_accounts set shopee_app=null where id='59f823b3-6de8-4873-ac53-864f64454d3a'; update public.ml_accounts set access_token='AT-X', refresh_token='RT-X' where id='59f823b3-6de8-4873-ac53-864f64454d3a';" >/dev/null
arq 53-shopee-segundo-app.sql >/dev/null
confere "com token, o 53 não marca a conta" "$(q "select coalesce(shopee_app,'vazio') from public.ml_accounts where id='59f823b3-6de8-4873-ac53-864f64454d3a'")" "vazio"
q "update public.ml_accounts set access_token=null, refresh_token=null where id='59f823b3-6de8-4873-ac53-864f64454d3a';" >/dev/null; arq 53-shopee-segundo-app.sql >/dev/null
echo "== 5. Reverter (app principal intocado) e aplicar de novo"
H1=$(q "$OUTRAS")
contem "reverter" "$(arq 53-shopee-segundo-app-reverter.sql)" "SQL 53 revertido"
confere "conta do app2 ficou INATIVA" "$(q "select active from public.ml_accounts where id='59f823b3-6de8-4873-ac53-864f64454d3a'")" "f"
confere "loja principal e demais intocadas" "$(q "$OUTRAS")" "$H1"
confere "colunas removidas" "$(q "select count(*) from information_schema.columns where table_name='ml_accounts' and column_name like 'shopee_%'")" "0"
contem "aplicar de novo" "$(arq 53-shopee-segundo-app.sql)" "(principal)"
su postgres -c "dropdb $DB"; rm -rf $TMP
echo; echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
[ $FALHAS -eq 0 ]
