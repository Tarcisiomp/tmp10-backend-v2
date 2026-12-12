#!/bin/bash
# Ciclo de testes dos SQL 37, 38, 38-reverter e 39 da Etapa 0.10 em PostgreSQL LOCAL (NUNCA no Supabase).
# Banco montado como o Supabase: papéis anon/authenticated/service_role e privilégios PADRÃO do Supabase para tabelas
# e funções novas (é isso que o 38 precisa revogar). Uso: sudo bash rodar-ciclo-etapa010.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/etapa010_$$; mkdir -p $TMP; cp -r "$SQL"/*.sql "$SQL"/testes-etapa0 "$AQUI" $TMP/; chmod -R a+rX $TMP
DB=etapa010_$$; su postgres -c "createdb $DB"
psqlx(){ su postgres -c "psql -X -q -v ON_ERROR_STOP=1 -d $DB $*" 2>&1; }
q(){ su postgres -c "psql -X -q -At -v ON_ERROR_STOP=1 -d $DB -c \"$1\"" 2>&1; }
comoPapel(){ printf 'set role %s;\n%s\n' "$1" "$2" > $TMP/papel.sql; chmod a+r $TMP/papel.sql; su postgres -c "psql -X -q -At -d $DB -f $TMP/papel.sql" 2>&1; }
OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
# conta linhas "true/false" do checklist (coluna 2) — itens começando por um prefixo
# texto do arquivo sem comentários e sem o conteúdo entre aspas simples (para procurar comandos de escrita)
semTextos(){ sed -e 's/--.*$//' "$1" | sed -e "s/'[^']*'//g"; }
checklist(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $1" 2>&1 | awk -F'|' -v p="$2" '$1 ~ "^"p { print $2 }' | sort | uniq -c | tr -s ' ' | sed 's/^ //' | tr '\n' ';'; }

echo "RESULTADO — testes dos SQL da Etapa 0.10 — PostgreSQL $(su postgres -c 'psql -XAtc "show server_version"') LOCAL, esquema SIMULADO. Gerado em $(date '+%d/%m/%Y %H:%M')."
psqlx "-f $TMP/testes-etapa0/esquema-simulado.sql" >/dev/null
q "alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant all on functions to anon, authenticated, service_role; alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" >/dev/null
psqlx "-f $TMP/33-ml-account-tokens-criar.sql" >/dev/null && echo "== base: esquema simulado + SQL 33 original aplicados"
psqlx "-f $TMP/testes-etapa010/dados-simulados-etapa010.sql" >/dev/null && echo "== dados simulados: TMP10 3 ML + 1 Shopee com credencial, 3 Shopee sem; Tarcisio 1 ML"

echo "== T1 — SQL 37 (pré-verificação) no estado de 12/12/2026"
R=$(checklist $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql "P"); confere "T1.1 itens P01–P11 todos true" "$R" "11 t;"
R=$(checklist $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql "I0[12]"); confere "T1.2 informativos I01 (cofre vazio) = t e I02 (38 ainda não criado) = f" "$R" "1 f;1 t;"
SAIDA=$(su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql" 2>&1)
confere "T1.3 contas com credencial completa = 5" "$(echo "$SAIDA" | awk -F'|' 'NF>=10 && $9=="t"' | wc -l)" "5"
confere "T1.4 contas 'NÃO MIGRAR — sem credencial' = 3" "$(echo "$SAIDA" | grep -c 'NÃO MIGRAR — sem credencial')" "3"
confere "T1.5 conta piloto é a 1ª da lista" "$(echo "$SAIDA" | grep -m1 '1º — conta piloto' | awk -F'|' '{print $3}')" "TARCISIOMORAISPEREIRA"
confere "T1.6 piloto isolado (0 outras contas com credencial na empresa Tarcisio)" "$(echo "$SAIDA" | grep '^aaaaaaaa-0000-0000-0000-000000000002|' | awk -F'|' '{print $6}')" "0"
for s in SIM-AT SIM-RT; do confere "T1.7 saída do 37 sem token ($s)" "$(echo "$SAIDA" | grep -c $s)" "0"; done
R=$(su postgres -c "psql -X -q -At -d $DB -c 'begin transaction read only' -f $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql -c 'commit'" 2>&1 | grep -ci error); confere "T1.8 37 roda dentro de transação READ ONLY sem erro" "$R" "0"
confere "T1.9 arquivo 37 sem comando de escrita (fora de textos entre aspas)" "$(semTextos $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql | grep -ciE '\b(insert|update|delete|truncate|alter|create|drop|grant|revoke|set|do|call|copy|lock)\b')" "0"
q "update ml_accounts set ml_user_id='4' where id='aaaaaaaa-0000-0000-0000-000000000003'" >/dev/null 2>&1
q "alter table ml_accounts drop constraint ml_accounts_ml_user_id_key" >/dev/null
q "update ml_accounts set ml_user_id='4' where id='aaaaaaaa-0000-0000-0000-000000000003'" >/dev/null
R=$(checklist $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql "P10"); confere "T1.10 37 aponta usuário duplicado (P10 = f)" "$R" "1 f;"
q "update ml_accounts set ml_user_id='3' where id='aaaaaaaa-0000-0000-0000-000000000003'; alter table ml_accounts add constraint ml_accounts_ml_user_id_key unique (ml_user_id)" >/dev/null
q "update ml_accounts set access_token='[protegido-no-cofre]' where id='aaaaaaaa-0000-0000-0000-000000000004'" >/dev/null
R=$(checklist $TMP/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql "P08"); confere "T1.11 37 aponta marcador na tabela (P08 = f)" "$R" "1 f;"
q "update ml_accounts set access_token='SIM-AT-TMPV-0004' where id='aaaaaaaa-0000-0000-0000-000000000004'" >/dev/null

echo "== T2 — SQL 38 (controle e auditoria): aplicar 2 vezes (idempotente)"
ANTES_CONTAS=$(q "select md5(string_agg(id||coalesce(access_token,'')||coalesce(refresh_token,'')||tokens_versao, ',' order by id)) from ml_accounts")
psqlx "-f $TMP/38-etapa010-controle-migracao.sql" >/dev/null; confere "T2.1 1ª aplicação sem erro" "$?" "0"
psqlx "-f $TMP/38-etapa010-controle-migracao.sql" >/dev/null; confere "T2.2 2ª aplicação sem erro" "$?" "0"
R=$(checklist $TMP/39-etapa010-POS-VERIFICACAO-somente-leitura.sql "M"); confere "T2.3 39: M01–M14 todos true" "$R" "14 t;"
confere "T2.4 38 não alterou ml_accounts (tokens e tokens_versao iguais a antes)" "$(q "select md5(string_agg(id||coalesce(access_token,'')||coalesce(refresh_token,'')||tokens_versao, ',' order by id)) from ml_accounts")" "$ANTES_CONTAS"
confere "T2.5 38 não criou linha no cofre" "$(q "select count(*) from ml_account_tokens")" "0"

echo "== T3 — permissões e gatilhos (comportamento real dos papéis)"
contem "T3.1 anon NÃO lê o controle" "$(comoPapel anon 'select * from ml_token_migracoes;')" "permission denied"
contem "T3.2 authenticated NÃO lê a auditoria" "$(comoPapel authenticated 'select * from ml_token_migracao_eventos;')" "permission denied"
contem "T3.3 authenticated NÃO grava no controle" "$(comoPapel authenticated "insert into ml_token_migracoes(ml_account_id, empresa_id, plataforma) values ('aaaaaaaa-0000-0000-0000-000000000002','22222222-2222-2222-2222-222222222222','mercadolivre');")" "permission denied"
contem "T3.4 service_role: empresa ERRADA no controle é recusada (isolamento)" "$(comoPapel service_role "insert into ml_token_migracoes(ml_account_id, empresa_id, plataforma) values ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111','mercadolivre');")" "não é a dona da conta"
confere "T3.5 service_role: empresa CERTA no controle é aceita" "$(comoPapel service_role "insert into ml_token_migracoes(ml_account_id, empresa_id, plataforma, apelido) values ('aaaaaaaa-0000-0000-0000-000000000002','22222222-2222-2222-2222-222222222222','mercadolivre','TARCISIOMORAISPEREIRA') returning situacao;")" "preparada"
contem "T3.6 service_role: trocar a empresa de um registro é recusado" "$(comoPapel service_role "update ml_token_migracoes set empresa_id='11111111-1111-1111-1111-111111111111' where ml_account_id='aaaaaaaa-0000-0000-0000-000000000002';")" "não é a dona da conta"
contem "T3.7 service_role: situação fora da lista é recusada" "$(comoPapel service_role "update ml_token_migracoes set situacao='qualquer' where ml_account_id='aaaaaaaa-0000-0000-0000-000000000002';")" "violates check constraint"
contem "T3.8 service_role NÃO apaga o controle" "$(comoPapel service_role "delete from ml_token_migracoes;")" "permission denied"
confere "T3.9 service_role inclui evento na auditoria" "$(comoPapel service_role "insert into ml_token_migracao_eventos(ml_account_id, empresa_id, evento, resultado, detalhes) values ('aaaaaaaa-0000-0000-0000-000000000002','22222222-2222-2222-2222-222222222222','inicio','info','{\"pre_verificacao_ok\":true}') returning evento;")" "inicio"
contem "T3.10 service_role NÃO altera a auditoria" "$(comoPapel service_role "update ml_token_migracao_eventos set resultado='ok';")" "permission denied"
contem "T3.11 service_role NÃO apaga a auditoria" "$(comoPapel service_role "delete from ml_token_migracao_eventos;")" "permission denied"
contem "T3.12 nem o dono altera a auditoria (gatilho somente-inclusão)" "$(q "update ml_token_migracao_eventos set resultado='ok'")" "somente de inclusão"
contem "T3.13 anon NÃO executa as funções de gatilho" "$(comoPapel anon 'select public.tmp10_migracao_confere_empresa();')" "permission denied"

echo "== T4 — 39 aponta cada problema (cada caso desfeito com ROLLBACK)"
caso(){ # $1 nome, $2 SQL de preparação, $3 item esperado false
  printf 'begin;\n%s\n\\i %s\nrollback;\n' "$2" "$TMP/39-etapa010-POS-VERIFICACAO-somente-leitura.sql" > $TMP/caso.sql; chmod a+r $TMP/caso.sql
  R=$(su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/caso.sql" 2>&1 | awk -F'|' '$2=="f" {print substr($1,1,3)}' | tr '\n' ' ' | sed 's/ $//')
  confere "T4 [$1] → só $3 falso" "$R" "$3"; }
caso "migrada sem linha no cofre" "update ml_token_migracoes set situacao='migrada';" "M08"
caso "migrada com só o access cifrado" "insert into ml_account_tokens(ml_account_id, access_token_cifrado, chave_versao) values ('aaaaaaaa-0000-0000-0000-000000000002','v1.sim','sim'); update ml_token_migracoes set situacao='migrada';" "M08"
caso "migrada sem credencial real na tabela" "insert into ml_account_tokens(ml_account_id, access_token_cifrado, refresh_token_cifrado, chave_versao) values ('aaaaaaaa-0000-0000-0000-000000000002','v1.a','v1.r','sim'); update ml_token_migracoes set situacao='migrada'; update ml_accounts set access_token='[protegido-no-cofre]', refresh_token='[protegido-no-cofre]' where id='aaaaaaaa-0000-0000-0000-000000000002';" "M09 M14"
caso "migração presa em andamento" "update ml_token_migracoes set situacao='em_andamento', trava_ate=now()-interval '1 minute';" "M10"
caso "token vazado na auditoria" "insert into ml_token_migracao_eventos(ml_account_id, evento, resultado, detalhes) values ('aaaaaaaa-0000-0000-0000-000000000002','x','info','{\"t\":\"SIM-RT-TARC-0002\"}');" "M11"
caso "token vazado no controle" "update ml_token_migracoes set ultimo_erro='falhou com SIM-AT-ADAO-0001';" "M12"
caso "cofre pendente" "insert into ml_account_tokens(ml_account_id, access_token_cifrado, refresh_token_cifrado, chave_versao, estado) values ('aaaaaaaa-0000-0000-0000-000000000003','v1.a','v1.r','sim','pendente');" "M13"
caso "política criada no controle" "create policy x on ml_token_migracoes for select to authenticated using (true);" "M02"
caso "navegador com acesso à auditoria" "grant select on ml_token_migracao_eventos to anon;" "M03"
caso "backend com DELETE no controle" "grant delete on ml_token_migracoes to service_role;" "M04"
caso "gatilho de isolamento desligado" "alter table ml_token_migracoes disable trigger tmp10_migracao_confere_empresa;" "M06"
caso "empresa misturada (gatilho desligado)" "alter table ml_token_migracoes disable trigger tmp10_migracao_confere_empresa; update ml_token_migracoes set empresa_id='11111111-1111-1111-1111-111111111111';" "M06 M07"
R=$(checklist $TMP/39-etapa010-POS-VERIFICACAO-somente-leitura.sql "M"); confere "T4.z depois dos ROLLBACKs o 39 volta a 14 true" "$R" "14 t;"
confere "T4.y arquivo 39 sem comando de escrita (fora de textos entre aspas)" "$(semTextos $TMP/39-etapa010-POS-VERIFICACAO-somente-leitura.sql | grep -ciE '\b(insert|update|delete|truncate|alter|create|drop|grant|revoke|set|do|call|copy|lock)\b')" "0"
SAIDA=$(su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/39-etapa010-POS-VERIFICACAO-somente-leitura.sql" 2>&1)
confere "T4.x saída do 39 sem token" "$(echo "$SAIDA" | grep -c 'SIM-')" "0"

echo "== T5 — 38-reverter (travas)"
contem "T5.1 sem confirmação → RECUSA" "$(psqlx "-f $TMP/38-etapa010-controle-migracao-reverter.sql")" "REVERSÃO RECUSADA: confirme"
sed 's/^-- select set_config/select set_config/' $TMP/38-etapa010-controle-migracao-reverter.sql > $TMP/38c.sql; chmod a+r $TMP/38c.sql
q "insert into ml_account_tokens(ml_account_id, access_token_cifrado, refresh_token_cifrado, chave_versao) values ('aaaaaaaa-0000-0000-0000-000000000002','v1.a','v1.r','sim'); update ml_token_migracoes set situacao='migrada'" >/dev/null
contem "T5.2 com conta migrada → RECUSA" "$(psqlx "-f $TMP/38c.sql")" "conta(s) migrada(s)"
confere "T5.3 nada foi removido" "$(q "select (to_regclass('public.ml_token_migracoes') is not null)::int + (to_regclass('public.ml_token_migracao_eventos') is not null)::int")" "2"
q "update ml_token_migracoes set situacao='revertida'" >/dev/null
psqlx "-f $TMP/38c.sql" >/dev/null; confere "T5.4 revertida + confirmação → reverte sem erro" "$?" "0"
confere "T5.5 objetos do 38 removidos (tabelas, funções)" "$(q "select (to_regclass('public.ml_token_migracoes') is not null)::int + (to_regclass('public.ml_token_migracao_eventos') is not null)::int + (select count(*) from pg_proc where proname like 'tmp10_migracao%')")" "0"
confere "T5.6 cofre e ml_accounts intactos depois da reversão (linha do cofre e tokens da tabela continuam)" "$(q "select (select count(*) from ml_account_tokens)||'/'||(select count(*) from ml_accounts where access_token like 'SIM-AT-%')")" "1/5"
psqlx "-f $TMP/38c.sql" >/dev/null; confere "T5.7 reverter de novo (idempotente)" "$?" "0"
psqlx "-f $TMP/38-etapa010-controle-migracao.sql" >/dev/null; confere "T5.8 reaplicar o 38 depois da reversão" "$?" "0"

echo "== T6 — 36 (conferência do SQL 33 da Etapa 0.9) continua 22/22 com o 38 aplicado"
R=$(su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/36-etapa0-conferir-sql33-somente-leitura.sql" 2>&1 | awk -F'|' '$NF=="t"||$NF=="f" {print $NF}' | sort | uniq -c | tr -s ' ' | sed 's/^ //' | tr '\n' ';')
confere "T6.1 36: 22 itens true e nenhum false" "$R" "22 t;"

echo
echo "TOTAL: $OKS OK, $FALHAS falha(s)"
su postgres -c "dropdb $DB"; rm -rf $TMP
[ $FALHAS -eq 0 ]
