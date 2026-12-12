#!/bin/bash
# Ciclo COMPLETO da Etapa 1 em PostgreSQL LOCAL (nunca no Supabase): pré → instala 2x → pós → cenários →
# idempotência com 2 sessões SIMULTÂNEAS → reversão → conferência de sobras. Uso: sudo bash rodar-ciclo-completo-etapa1.sh
set -u
ORIG=$(cd "$(dirname "$0")/.." && pwd); W=/tmp/etapa1_$$; cp -r "$ORIG" $W; chmod -R a+rwX $W; S=$W
DB=etapa1_ciclo_$$; su postgres -c "createdb $DB"
run(){ su postgres -c "cd $S && psql -X -q -d $DB $*" 2>&1 | grep -v -E "NOTICE|^$"; return ${PIPESTATUS[0]}; }
echo "RESULTADO — ciclo completo da Etapa 1 — PostgreSQL $(su postgres -c 'psql -XAtc "show server_version"') LOCAL, esquema SIMULADO (NÃO é o Supabase). Gerado em $(date '+%d/%m/%Y %H:%M')."
run "-f $S/testes/esquema-simulado-para-teste.sql" >/dev/null
echo "== pré-verificação (40)"; run "-At -f $S/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "== pré-verificação (40) — testes NEGATIVOS (cada falha tem de ser acusada; banco volta ao normal depois de cada um)"
run "-c \"update ml_accounts set refresh_token='RT-SIM-SOZINHO' where id=(select id from ml_accounts order by id limit 1)\"" >/dev/null
run "-At -f $S/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql" | grep "nenhum token real" | sed 's/^/  INFO refresh real sozinho (deve mostrar NÃO e NÃO bloquear) → /'
run "-c \"update ml_accounts set refresh_token='[protegido-no-cofre]' where id=(select id from ml_accounts order by id limit 1)\"" >/dev/null
for tb in comandos comandos_recibos aprovacao_pins; do
  run "-c \"create table public.$tb (x int)\"" >/dev/null
  run "-At -f $S/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql" | grep "nomes livres: as 9" | sed "s/^/  NEG tabela $tb já existe → /"
  run "-c \"drop table public.$tb\"" >/dev/null
done
for tb in comandos_recibos_envios comandos_recibos_confirmacoes; do
  run "-c \"create table public.$tb (x int)\"" >/dev/null
  run "-At -f $S/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql" | grep "nomes livres: as 2" | sed "s/^/  NEG tabela $tb já existe → /"
  run "-c \"drop table public.$tb\"" >/dev/null
done
echo "== pré-verificação (40) de novo, banco limpo — esperado: todos t"; run "-At -f $S/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "== instalação 41 (1ª vez)"; run "-v ON_ERROR_STOP=1 -f $S/41-etapa1-central-comandos.sql" >/dev/null && echo "  ok" || echo "  FALHOU"
echo "== instalação 41 (2ª vez — idempotente)"; run "-v ON_ERROR_STOP=1 -f $S/41-etapa1-central-comandos.sql" >/dev/null && echo "  ok" || echo "  FALHOU"
echo "== instalação 44 (fila da testemunha) 1ª e 2ª vez"; run "-v ON_ERROR_STOP=1 -f $S/44-etapa1-testemunha-fila.sql" >/dev/null && echo "  ok" || echo "  FALHOU"; run "-v ON_ERROR_STOP=1 -f $S/44-etapa1-testemunha-fila.sql" >/dev/null && echo "  ok (idempotente)" || echo "  FALHOU"
echo "== pós-verificação (42)"; run "-At -f $S/42-etapa1-POS-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "== pós-verificação do 44 (45)"; run "-At -f $S/45-etapa1-testemunha-POS-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "== cenários"
su postgres -c "cd $S && psql -X -d $DB -f testes/cenarios-etapa1.sql" 2>&1 | grep -v -E "^NOTICE|^CONTEXT|^$|^\(1 row\)|^\([0-9]+ rows\)|^-+(\+-+)*$|^SET$|^RESET$" | sed "s#psql:[^ ]*: ##"
cp $S/testes/fixture-auditoria.json "$ORIG/testes/fixture-auditoria.json" 2>/dev/null
echo "== IDEMPOTÊNCIA com 2 sessões SIMULTÂNEAS (a 1ª segura a transação 2 s; a 2ª tenta a MESMA chave ao mesmo tempo)"
SQL1="set role service_role; begin; insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values ('11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-00000000000a','api','vendas.resumo','h','chave-paralela-01','leitura'); select pg_sleep(2); commit;"
SQL2="set role service_role; insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values ('11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-00000000000a','navegador','vendas.resumo','h','chave-paralela-01','leitura');"
( su postgres -c "psql -X -q -d $DB -c \"$SQL1\"" > $W/s1.txt 2>&1 ) &
sleep 0.5; ( su postgres -c "psql -X -q -d $DB -c \"$SQL2\"" > $W/s2.txt 2>&1 ) & wait
echo "  sessão 1: $(grep -c ERROR $W/s1.txt) erro(s)"; echo "  sessão 2: $(grep -o 'ERROR:.*' $W/s2.txt | head -1)"
run "-Atc \"select '  comandos com a chave chave-paralela-01: '||count(*)||' (esperado 1), origem gravada: '||string_agg(origem,',') from comandos where chave_idempotencia='chave-paralela-01'\""
echo "== PIN: erros SIMULTÂNEOS em CONEXÕES INDEPENDENTES (um processo psql por tentativa, todos ao mesmo tempo)"
U2="a0000000-0000-0000-0000-0000000000a2"; EA="11111111-1111-1111-1111-111111111111"
for N in 3 8; do
  run "-c \"update aprovacao_pins set tentativas_falhas = 0, bloqueado_ate = null where usuario_id = '$U2'\"" >/dev/null
  for i in $(seq 1 $N); do ( su postgres -c "psql -X -q -At -d $DB -c \"set role service_role; select tentativas||'|'||bloqueado from tmp10_cmd_pin_falha('$U2','$EA')\"" > $W/pin_${N}_$i.txt 2>&1 ) & done; wait
  run "-Atc \"select '  PIN '||$N||' erros simultâneos → tentativas_falhas='||tentativas_falhas||' bloqueado='||coalesce(bloqueado_ate > now(), false)||' (bloqueio em s: '||coalesce(round(extract(epoch from bloqueado_ate - now()))::text,'-')||')' from aprovacao_pins where usuario_id = '$U2'\""
  echo "  respostas das $N conexões: $(cat $W/pin_${N}_*.txt | sort | tr '\n' ' ')"
  rm -f $W/pin_${N}_*.txt
done
echo "== reversão: 41-reverter ANTES do 44-reverter (esperado RECUSA, nada removido)"
run "-f $S/41-etapa1-central-comandos-reverter.sql" | grep -o "rode antes o 44[^ ]*"
run "-Atc \"select '  tabela comandos ainda existe: '||(to_regclass('public.comandos') is not null)\""
echo "== 44-reverter (2x) e depois 41-reverter (2x); sobras (esperado 0)"
run "-v ON_ERROR_STOP=1 -f $S/44-etapa1-testemunha-fila-reverter.sql" && echo "  44-reverter ok"
run "-v ON_ERROR_STOP=1 -f $S/44-etapa1-testemunha-fila-reverter.sql" && echo "  44-reverter 2ª vez ok"
run "-v ON_ERROR_STOP=1 -f $S/41-etapa1-central-comandos-reverter.sql" && echo "  reverter ok"
run "-v ON_ERROR_STOP=1 -f $S/41-etapa1-central-comandos-reverter.sql" && echo "  reverter 2ª vez ok (idempotente)"
run "-Atc \"select '  tabelas='||(select count(*) from pg_class where relname in ('comandos','comandos_itens','comandos_eventos','comandos_config','comandos_empresa','permissoes_usuario','aprovacao_pins','comandos_aprovacoes','comandos_recibos','comandos_recibos_envios','comandos_recibos_confirmacoes') and relnamespace='public'::regnamespace)||' funções='||(select count(*) from pg_proc where proname like 'tmp10_cmd_%')||' gatilhos='||(select count(*) from pg_trigger where tgname like 'tmp10_cmd_%')\""
su postgres -c "dropdb $DB"; rm -rf $W
