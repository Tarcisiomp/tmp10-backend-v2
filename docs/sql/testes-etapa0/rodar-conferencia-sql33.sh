#!/bin/bash
# TMP10 — Etapa 0.9 — prova LOCAL (nunca no Supabase) de que o SQL 33 EXECUTADO é compatível com o SQL 33 ORIGINAL
# e de que a conferência 36 encontra cada tipo de divergência. Uso: sudo bash rodar-conferencia-sql33.sh
# Requer: PostgreSQL local, python3 com pglast. Cria e apaga bancos temporários próprios.
set -u
S=$(cd "$(dirname "$0")/.." && pwd)
W=/tmp/sql33_$$; cp -r "$S" "$W"; chmod -R a+r "$W"; S=$W; T=$S/testes-etapa0
# versão executável do transcrito: só tira a trava da linha "do $trava$" (o resto fica idêntico)
grep -v '^do \$trava\$' "$S/33-EXECUTADO-NO-SUPABASE-transcrito.sql" > "$S/33x.sql"
psqlq(){ su postgres -c "psql -X -q -d $1 ${*:2}" 2>&1 | grep -v -E "NOTICE|^$"; }
FALHAS=0; ok(){ echo "  OK   $1"; }; nok(){ echo "  FALHA $1"; FALHAS=$((FALHAS+1)); }

# Banco no formato do Supabase: papéis anon/authenticated/service_role e os PRIVILÉGIOS PADRÃO do Supabase
# (toda tabela/função nova no schema public nasce liberada para os 3 papéis — é por isso que o SQL 33 precisa revogar).
novo_banco(){
  su postgres -c "dropdb --if-exists $1" >/dev/null 2>&1; su postgres -c "createdb $1"
  psqlq "$1" "-f $T/esquema-simulado.sql" >/dev/null
  psqlq "$1" "-c \"alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant all on functions to anon, authenticated, service_role\"" >/dev/null
}
conferir(){ su postgres -c "psql -X -At -F'|' -d $1 -f $S/36-etapa0-conferir-sql33-somente-leitura.sql" 2>&1; }
falsos(){ conferir "$1" | awk -F'|' '$4=="f"{print $1}'; }
# 100% ok = SEM erro, exatamente 22 itens "t" e os 2 informativos (vazio). Qualquer outra coisa conta como falha.
completo(){ local r; r=$(conferir "$1"); ! echo "$r" | grep -qE "ERRO|ERROR|psql:" && [ "$(echo "$r" | awk -F'|' '$4=="t"' | wc -l)" = 22 ] && [ "$(echo "$r" | awk -F'|' '$4==""' | wc -l)" = 2 ] && [ "$(echo "$r" | wc -l)" = 24 ]; }
assinatura(){ # retrato do catálogo de tudo que o SQL 33 cria (sem dados)
  su postgres -c "psql -X -At -d $1" <<'EOS' 2>&1
select 'col|'||column_name||'|'||data_type||'|'||is_nullable||'|'||coalesce(column_default,'') from information_schema.columns where table_schema='public' and table_name in ('ml_account_tokens') or (table_name='ml_accounts' and column_name='tokens_versao') order by 1;
select 'con|'||conname||'|'||pg_get_constraintdef(oid) from pg_constraint where conrelid='public.ml_account_tokens'::regclass order by 1;
select 'acl|'||coalesce(array_to_string(relacl,','),'')||'|rls='||relrowsecurity||'|force='||relforcerowsecurity from pg_class where oid='public.ml_account_tokens'::regclass;
select 'pol|'||count(*) from pg_policy where polrelid='public.ml_account_tokens'::regclass;
select 'fun|'||array_to_string(proacl,',')||'|def='||prosecdef||'|cfg='||coalesce(array_to_string(proconfig,','),'')||'|'||md5(rtrim(regexp_replace(regexp_replace(lower(prosrc), '--[^\n]*', '', 'g'), '\s+', '', 'g'), ';')) from pg_proc where proname='tmp10_ml_tokens_guarda';
select 'trg|'||tgname||'|'||tgtype||'|'||tgenabled from pg_trigger where tgrelid='public.ml_accounts'::regclass and not tgisinternal order by 1;
select 'com|'||obj_description('public.ml_account_tokens'::regclass,'pg_class');
EOS
}

echo "RESULTADO — conferência do SQL 33 (original x executado) — PostgreSQL $(su postgres -c 'psql -XAtc "show server_version"') LOCAL, esquema SIMULADO no formato do Supabase. Gerado em $(date '+%d/%m/%Y %H:%M')."
echo
echo "== C1 comparação instrução por instrução (analisador oficial do PostgreSQL; sem banco)"
python3 -I "$T/comparar-sql33-original-x-executado.py" "$S/33-ml-account-tokens-criar.sql" "$S/33-EXECUTADO-NO-SUPABASE-transcrito.sql" | sed 's/^/  /'
[ "${PIPESTATUS[0]}" = 0 ] && ok "C1 as 20 instruções são iguais" || nok "C1"

echo "== C2 o comparador ENXERGA diferença de verdade (cópias alteradas de propósito do texto executado)"
for alt in "s/ON DELETE CASCADE/ON DELETE NO ACTION/|tirar a cascata" "s/'reconectar'))/'reconecta'))/|mudar um estado" "s/IN ('authenticated', 'anon')/IN ('authenticated')/|tirar anon da guarda" "s/^REVOKE DELETE, TRUNCATE/-- REVOKE DELETE, TRUNCATE/|não revogar DELETE" "s/NEW.tokens_versao := 0;/NEW.tokens_versao := 1;/|versão inicial 1"; do
  expr="${alt%%|*}"; desc="${alt##*|}"
  sed "$expr" "$S/33-EXECUTADO-NO-SUPABASE-transcrito.sql" > "$S/33alt.sql"
  if [ "$desc" = "não revogar DELETE" ]; then sed -i '/^FROM service_role;$/d' "$S/33alt.sql"; fi
  python3 -I "$T/comparar-sql33-original-x-executado.py" "$S/33-ml-account-tokens-criar.sql" "$S/33alt.sql" >/dev/null 2>&1 && nok "C2 não percebeu: $desc" || ok "C2 percebeu: $desc"
done

echo "== C3 banco A recebe o SQL 33 ORIGINAL; banco B recebe o SQL 33 EXECUTADO (transcrito)"
A=sql33_orig_$$; B=sql33_exec_$$; novo_banco $A; novo_banco $B
psqlq $A "-v ON_ERROR_STOP=1 -f $S/33-ml-account-tokens-criar.sql" >/dev/null && ok "C3 original aplicado" || nok "C3 original"
psqlq $B "-v ON_ERROR_STOP=1 -f $S/33x.sql" >/dev/null && ok "C3 executado aplicado" || nok "C3 executado"

echo "== C4 retrato do catálogo (colunas, restrições, permissões, RLS, função, gatilho, comentário) A x B"
assinatura $A > "$S/assA.txt"; assinatura $B > "$S/assB.txt"
echo "  linhas no retrato: A=$(wc -l < "$S/assA.txt") B=$(wc -l < "$S/assB.txt")"
diff "$S/assA.txt" "$S/assB.txt" >/dev/null && ok "C4 retratos idênticos" || { nok "C4 retratos diferentes"; diff "$S/assA.txt" "$S/assB.txt" | sed 's/^/    /'; }

echo "== C5 conferência 36 no banco A (original) — esperado: todos os itens ok"
conferir $A | sed 's/^/  /'
completo $A && ok "C5 banco A: 22 itens ok, 0 falsos, sem erro" || nok "C5 banco A: $(falsos $A | tr '\n' ';')"
echo "== C6 conferência 36 no banco B (executado) — esperado: todos os itens ok"
completo $B && ok "C6 banco B: 22 itens ok, 0 falsos, sem erro" || nok "C6 banco B: $(falsos $B | tr '\n' ';')"
diff <(conferir $A) <(conferir $B) >/dev/null && ok "C6 resultado da conferência idêntico em A e B" || nok "C6 resultado diferente entre A e B"

echo "== C7 mesmos cenários de comportamento da Etapa 0 (E0-1..E0-9) em A e em B — saídas devem ser iguais"
for d in $A $B; do su postgres -c "psql -X -d $d -f $T/cenarios-etapa0.sql" 2>&1 | grep -v -E "NOTICE|CONTEXT|^$" | sed "s#psql:[^ ]*: ##" > "$S/cen_$d.txt"; done
echo "  linhas de saída: A=$(wc -l < "$S/cen_$A.txt") B=$(wc -l < "$S/cen_$B.txt")"
grep -E "^E0-|ERRO|ERROR|UPDATE|INSERT" "$S/cen_$B.txt" | head -30 | sed 's/^/    /'
diff "$S/cen_$A.txt" "$S/cen_$B.txt" >/dev/null && ok "C7 comportamento idêntico" || { nok "C7 comportamento diferente"; diff "$S/cen_$A.txt" "$S/cen_$B.txt" | head -20 | sed 's/^/    /'; }

echo "== C8 rodar o SQL 33 ORIGINAL de novo por cima do banco B (o que aconteceria se alguém reaplicasse) — idempotente"
psqlq $B "-v ON_ERROR_STOP=1 -f $S/33-ml-account-tokens-criar.sql" >/dev/null && ok "C8 reaplicado sem erro" || nok "C8 erro ao reaplicar"
completo $B && ok "C8 conferência continua 22/22 ok" || nok "C8 $(falsos $B | tr '\n' ';')"

echo "== C9 a conferência 36 é SOMENTE LEITURA e não lê nenhuma linha de ml_accounts / ml_account_tokens"
su postgres -c "psql -X -q -d $B -c \"drop role if exists auditor_sem_acesso; create role auditor_sem_acesso login; grant usage on schema public to auditor_sem_acesso; revoke all on ml_accounts, ml_account_tokens from auditor_sem_acesso\"" >/dev/null 2>&1
saida=$(su postgres -c "psql -X -At -F'|' -d $B" <<EOS 2>&1
set role auditor_sem_acesso;
begin transaction read only;
\\i $S/36-etapa0-conferir-sql33-somente-leitura.sql
select 'papel_atual|'||current_user||'|somente_leitura='||current_setting('transaction_read_only');
commit;
EOS
)
echo "$saida" | grep '^papel_atual' | sed 's/^/  /'
echo "  prova de que o papel realmente NÃO lê as tabelas: $(su postgres -c "psql -X -At -d $B -c 'set role auditor_sem_acesso' -c 'select count(*) from ml_account_tokens'" 2>&1 | grep -oE 'permission denied[^"]*' | head -1)"
echo "$saida" | grep -qiE "permission denied|permissão negada|ERRO|ERROR" && nok "C9 precisou de acesso a dados: $(echo "$saida" | grep -iE 'denied|negada|ERR' | head -2)" || { [ "$(echo "$saida" | awk -F'|' '$4=="t"' | wc -l)" = 22 ] && ok "C9 rodou com papel SEM acesso às duas tabelas, em transação READ ONLY, 22/22 ok" || nok "C9 resultado incompleto"; }
grep -niE "^\s*(insert|update|delete|truncate|alter|create|drop|grant|revoke|comment|do |call |set )" "$S/36-etapa0-conferir-sql33-somente-leitura.sql" | grep -v -- "--" && nok "C9 o arquivo 36 tem comando de escrita" || ok "C9 o arquivo 36 não tem nenhum comando de escrita"
su postgres -c "psql -X -q -d $B -c 'drop role auditor_sem_acesso'" >/dev/null 2>&1

echo "== C10 a conferência 36 aponta CADA tipo de divergência (cada alteração é desfeita com ROLLBACK)"
negativo(){ # $1 = item esperado como falso (número da ordem impresso), $2 = descrição, $3 = SQL de alteração
  r=$(su postgres -c "psql -X -At -F'|' -d $B" <<EOS 2>&1
begin;
$3
\i $S/36-etapa0-conferir-sql33-somente-leitura.sql
rollback;
EOS
)
  f=$(echo "$r" | awk -F'|' '$4=="f"{print $1}')
  if echo "$r" | grep -qE "^ERRO|^ERROR|psql:"; then nok "C10 [$2] erro: $(echo "$r" | grep -E 'ERRO|ERROR' | head -1)"; return; fi
  if echo "$f" | grep -qF "$1"; then ok "C10 [$2] → falso: $(echo "$f" | tr '\n' ';' | sed 's/;$//')"; else nok "C10 [$2] não apontou \"$1\" (falsos: $(echo "$f" | tr '\n' ';'))"; fi
}
negativo "NÃO pode APAGAR"               "service_role com DELETE"            "grant delete on ml_account_tokens to service_role;"
negativo "privilégios do navegador"      "anon com SELECT"                    "grant select on ml_account_tokens to anon;"
negativo "privilégios do navegador"      "PUBLIC com SELECT"                  "grant select on ml_account_tokens to public;"
negativo "pode LER, CRIAR e ATUALIZAR"   "service_role sem UPDATE"            "revoke update on ml_account_tokens from service_role;"
negativo "valor padrão diferente"        "chave_versao sem padrão"            "alter table ml_account_tokens alter column chave_versao drop default;"
negativo "valor padrão diferente"        "expires_at como timestamp sem fuso" "alter table ml_account_tokens alter column expires_at type timestamp;"
negativo "colunas a mais"                "coluna extra"                       "alter table ml_account_tokens add column extra text;"
negativo "colunas faltando"              "coluna faltando"                    "alter table ml_account_tokens drop column estado_em;"
negativo "ml_account_id único"           "sem UNIQUE"                         "alter table ml_account_tokens drop constraint ml_account_tokens_ml_account_id_key;"
negativo "apaga junto (cascata)"         "FK sem cascata"                     "alter table ml_account_tokens drop constraint ml_account_tokens_ml_account_id_fkey; alter table ml_account_tokens add foreign key (ml_account_id) references ml_accounts(id);"
negativo "só ok / pendente / reconectar" "CHECK diferente"                    "alter table ml_account_tokens drop constraint ml_account_tokens_estado_check; alter table ml_account_tokens add check (estado in ('ok','pendente'));"
negativo "RLS ligado"                    "RLS desligado"                      "alter table ml_account_tokens disable row level security;"
negativo "políticas de RLS"              "política criada"                    "create policy p on ml_account_tokens for select to authenticated using (true);"
negativo "comentário da tabela"          "comentário diferente"               "comment on table ml_account_tokens is 'outro';"
negativo "tokens_versao"                 "tokens_versao aceita nulo"          "alter table ml_accounts alter column tokens_versao drop not null;"
negativo "conteúdo da função"            "função sem a guarda do anon"        "create or replace function public.tmp10_ml_tokens_guarda() returns trigger language plpgsql as \$f\$ begin if current_user in ('authenticated') then null; end if; return new; end \$f\$;"
negativo "SECURITY DEFINER"              "função SECURITY DEFINER"            "alter function public.tmp10_ml_tokens_guarda() security definer;"
negativo "executar a função"             "authenticated pode executar"        "grant execute on function public.tmp10_ml_tokens_guarda() to authenticated;"
negativo "executar a função"             "PUBLIC pode executar"               "grant execute on function public.tmp10_ml_tokens_guarda() to public;"
negativo "ANTES de INSERT e UPDATE"      "gatilho desligado"                  "alter table ml_accounts disable trigger tmp10_ml_tokens_guarda;"
negativo "ANTES de INSERT e UPDATE"      "gatilho só em UPDATE"               "drop trigger tmp10_ml_tokens_guarda on ml_accounts; create trigger tmp10_ml_tokens_guarda before update on ml_accounts for each row execute function public.tmp10_ml_tokens_guarda();"
negativo "tabela public.ml_account_tokens existe" "cofre não existe"          "drop table ml_account_tokens;"
negativo "função public.tmp10_ml_tokens_guarda() existe" "função não existe"  "drop function public.tmp10_ml_tokens_guarda() cascade;"
completo $B && ok "C10 depois dos ROLLBACKs o banco B continua 22/22 ok" || nok "C10 rollback deixou resto"

echo "== C11 o arquivo transcrito NÃO executa por engano (trava na primeira instrução)"
C=sql33_trava_$$; novo_banco $C
r=$(psqlq $C "-v ON_ERROR_STOP=1 -f $S/33-EXECUTADO-NO-SUPABASE-transcrito.sql"); echo "$r" | grep -q "NÃO EXECUTAR" && ok "C11 parou com a mensagem da trava" || nok "C11 não parou"
[ "$(su postgres -c "psql -XAt -d $C -c \"select to_regclass('public.ml_account_tokens') is null\"")" = "t" ] && ok "C11 nada foi criado" || nok "C11 criou objeto"

su postgres -c "dropdb $A; dropdb $B; dropdb $C"; rm -rf "$W"
echo
[ $FALHAS = 0 ] && echo "TOTAL: 0 falhas" || echo "TOTAL: $FALHAS falha(s)"
exit $FALHAS
