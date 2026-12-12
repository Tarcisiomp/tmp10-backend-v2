#!/bin/bash
# Ciclo COMPLETO da Etapa 0 em PostgreSQL LOCAL (nunca no Supabase): instala 2x, cenários, pós-verificação,
# reversão com travas, reversão completa e conferência de que NADA sobrou. Uso: sudo bash rodar-ciclo-completo.sh
set -u
S=$(cd "$(dirname "$0")/.." && pwd); T="$S/testes-etapa0"
DB=etapa0_ciclo_$$; su postgres -c "createdb $DB"
run(){ su postgres -c "psql -X -q -d $DB $*" 2>&1 | grep -v -E "NOTICE|^$"; return ${PIPESTATUS[0]}; }
cp -r "$S" /tmp/sql_$$; chmod -R a+r /tmp/sql_$$; S=/tmp/sql_$$; T=$S/testes-etapa0
echo "RESULTADO — ciclo completo da Etapa 0 — PostgreSQL $(su postgres -c 'psql -XAtc "show server_version"') LOCAL, esquema SIMULADO. Gerado em $(date '+%d/%m/%Y %H:%M')."
run "-f $T/esquema-simulado.sql" >/dev/null
echo "== pré-verificação (30) — conta com SÓ o refresh real (access já com marcador): esperado alguma_credencial_real = t"
run "-c \"update ml_accounts set refresh_token='RT-SIM-SOZINHO' where id='aaaaaaaa-0000-0000-0000-000000000001'\"" >/dev/null
echo "  apelido|plataforma|ativa|empresa|access_real|refresh_real|alguma_credencial_real|access_marcador|refresh_marcador|validade"
run "-At -f $S/30-etapa0-PRE-VERIFICACAO-somente-leitura.sql" | grep "^ADAO MATERIAIS|" | sed 's/^/  /'
run "-c \"update ml_accounts set refresh_token='[protegido-no-cofre]' where id='aaaaaaaa-0000-0000-0000-000000000001'\"" >/dev/null
echo "== instalação 31→34 (1ª vez)"; for f in 31-etapa0-backup 32-clientes-saas-bloquear 33-ml-account-tokens-criar 34-metas-financeiras-isolar; do run "-v ON_ERROR_STOP=1 -f $S/$f.sql" >/dev/null && echo "  $f ok" || echo "  $f FALHOU"; done
echo "== instalação 32→34 (2ª vez — idempotente)"; for f in 32-clientes-saas-bloquear 33-ml-account-tokens-criar 34-metas-financeiras-isolar; do run "-v ON_ERROR_STOP=1 -f $S/$f.sql" >/dev/null && echo "  $f ok" || echo "  $f FALHOU"; done
echo "== cenários E0-1..E0-9"; su postgres -c "psql -X -d $DB -f $T/cenarios-etapa0.sql" 2>&1 | grep -v -E "NOTICE|CONTEXT|^$|^\(1 row\)|^-+$|tokens_versao *$" | sed "s#psql:[^ ]*: ##"
echo "== pós-verificação (35) na fase final simulada (tabela só com marcador)"
run "-c \"alter table ml_accounts disable trigger tmp10_ml_tokens_guarda; update ml_accounts set access_token='[protegido-no-cofre]', refresh_token='[protegido-no-cofre]'; alter table ml_accounts enable trigger tmp10_ml_tokens_guarda\"" >/dev/null
echo "  (a) ANTES de criar as linhas do cofre — esperado: os 2 itens de marcador = f e a lista das contas"
run "-At -f $S/35-etapa0-POS-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "  (a2) cofre só com ACCESS cifrado (refresh faltando) — esperado: item de ACCESS = t e item de REFRESH = f"
run "-c \"insert into ml_account_tokens(ml_account_id, access_token_cifrado, refresh_token_cifrado, chave_versao) select id, 'v1.sim', null, 'sim' from ml_accounts\"" >/dev/null
run "-At -f $S/35-etapa0-POS-VERIFICACAO-somente-leitura.sql" | grep "marcador de" | sed 's/^/  /'
run "-c \"update ml_account_tokens set refresh_token_cifrado='v1.sim'\"" >/dev/null
echo "  (b) DEPOIS (cada conta com access E refresh cifrados no cofre) — esperado: todos t"
run "-At -f $S/35-etapa0-POS-VERIFICACAO-somente-leitura.sql" | sed 's/^/  /'
echo "== R1 reverter 33 com tokens só no cofre (esperado RECUSA, nada removido)"; run "-f $S/33-ml-account-tokens-criar-reverter.sql" | grep -o "REVERSÃO RECUSADA[^.]*"
run "-Atc \"select '  cofre existe='||(to_regclass('public.ml_account_tokens') is not null)||' gatilho='||(select count(*) from pg_trigger where tgname='tmp10_ml_tokens_guarda')\""
echo "== R2 reverter 33 com renovação pendente (esperado RECUSA)"
run "-c \"alter table ml_accounts disable trigger tmp10_ml_tokens_guarda; update ml_accounts set access_token='AT-SIM', refresh_token='RT-SIM'; alter table ml_accounts enable trigger tmp10_ml_tokens_guarda; update ml_account_tokens set estado='pendente' where ml_account_id=(select id from ml_accounts order by id limit 1)\"" >/dev/null
run "-f $S/33-ml-account-tokens-criar-reverter.sql" | grep -o "REVERSÃO RECUSADA[^.]*"
echo "== R3 reverter 33 liberado (tokens restaurados na tabela, sem pendência)"; run "-c \"update ml_account_tokens set estado='ok'\"" >/dev/null; run "-v ON_ERROR_STOP=1 -f $S/33-ml-account-tokens-criar-reverter.sql" && echo "  ok"
echo "== R4 reverter 33 de novo (idempotente)"; run "-v ON_ERROR_STOP=1 -f $S/33-ml-account-tokens-criar-reverter.sql" && echo "  ok"
echo "== R5 reverter 34"; run "-v ON_ERROR_STOP=1 -f $S/34-metas-financeiras-isolar-reverter.sql" && echo "  ok"
echo "== R6 reverter 32 SEM confirmação (esperado RECUSA, tabela continua fechada)"; run "-f $S/32-clientes-saas-bloquear-reverter.sql" | grep -o "REVERSÃO RECUSADA[^—]*"
run "-Atc \"select '  RLS clientes_saas='||relrowsecurity from pg_class where relname='clientes_saas'\""
echo "== R7 reverter 32 COM confirmação"; sed 's/^-- select set_config/select set_config/' $S/32-clientes-saas-bloquear-reverter.sql > $S/32c.sql; run "-v ON_ERROR_STOP=1 -f $S/32c.sql" >/dev/null && echo "  ok"
echo "== objetos da Etapa 0 que SOBRARAM depois da reversão completa (esperado 0 em tudo)"
run "-Atc \"select '  ml_account_tokens='||(to_regclass('public.ml_account_tokens') is not null)::int||' gatilho='||(select count(*) from pg_trigger where tgname='tmp10_ml_tokens_guarda')||' função='||(select count(*) from pg_proc where proname='tmp10_ml_tokens_guarda')||' coluna tokens_versao='||(select count(*) from information_schema.columns where table_name='ml_accounts' and column_name='tokens_versao')||' RLS clientes_saas='||(select relrowsecurity::int from pg_class where relname='clientes_saas')\""
echo "  (o schema tmp10_backup do 31 fica de propósito: backup só é apagado com autorização do Tarcisio)"
su postgres -c "dropdb $DB"; rm -rf /tmp/sql_$$
