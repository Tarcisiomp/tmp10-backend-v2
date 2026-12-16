#!/bin/bash
# Ciclo de testes do SQL 52 em PostgreSQL LOCAL (NUNCA no Supabase). Uso: sudo bash rodar-ciclo-sql52.sh
set -u
AQUI=$(cd "$(dirname "$0")" && pwd); SQL=$(cd "$AQUI/.." && pwd)
TMP=/tmp/sql52_$$; mkdir -p $TMP; cp "$SQL"/52-*.sql "$AQUI"/*.sql $TMP/; chmod -R a+rX $TMP
DB=sql52_$$; OKS=0; FALHAS=0
confere(){ if [ "$2" = "$3" ]; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — esperado [$3], obtido [$2]"; FALHAS=$((FALHAS+1)); fi; }
contem(){ if echo "$2" | grep -q -- "$3"; then echo "  OK    $1"; OKS=$((OKS+1)); else echo "  FALHA $1 — não encontrou [$3] em: $(echo "$2" | head -3 | tr '\n' ' ')"; FALHAS=$((FALHAS+1)); fi; }
arq(){ su postgres -c "psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1; }
q(){ printf '%s\n' "$1" > $TMP/q.sql; chmod a+r $TMP/q.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/q.sql" 2>&1; }
# como <auth_id> <sql> [commit|rollback] — roda como usuário logado (papel authenticated + sessão)
como(){ printf "begin;\nset local role authenticated;\nselect set_config('request.jwt.claim.sub','%s',true) \\\\g /dev/null\n%s\n%s;\n" "$1" "$2" "${3:-rollback}" > $TMP/c.sql; chmod a+r $TMP/c.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/c.sql" 2>&1; }
anon(){ printf "begin;\nset local role anon;\n%s\nrollback;\n" "$1" > $TMP/a.sql; chmod a+r $TMP/a.sql; su postgres -c "psql -X -q -At -F'|' -d $DB -f $TMP/a.sql" 2>&1; }
EA=0a000000-0000-4000-8000-00000000000a; EB=0b000000-0000-4000-8000-00000000000b
UA=aa000000-0000-4000-8000-0000000000a1; UB=bb000000-0000-4000-8000-0000000000b1; UV=aa000000-0000-4000-8000-0000000000a9
# códigos de barras válidos gerados pela mesma regra do backend (src/financeiro/boleto.js)
B1=34191203400000500001234567890123456789012345
B2=$(node -e "const b=require('$AQUI/../../../src/financeiro/boleto');const g=(v,d,l)=>{const f=Math.round((Date.parse(d)-Date.UTC(2025,1,22))/864e5)+1000;const s='237'+'9'+String(f).padStart(4,'0')+String(Math.round(v*100)).padStart(10,'0')+l;return s.slice(0,4)+b.mod11Banco(s)+s.slice(4)};console.log([g(500,'2027-12-29','1111111111111111111111111'),g(500,'2028-01-23','2222222222222222222222222'),g(500,'2027-12-23','3333333333333333333333333'),g(77.5,new Date().toISOString().slice(0,10),'4444444444444444444444444')].join(' '))")
read B2 B3 B4 BH <<< "$B2"
su postgres -c "createdb $DB"; arq esquema-minimo.sql >/dev/null
ANTIGAS="select md5(string_agg(id||fornecedor||valor||vencimento||status||coalesce(anexo_url,''), ',' order by id)) from public.fin_contas_pagar where id::text like 'd0000000%'"
H0=$(q "$ANTIGAS")

echo "== 1. Pré-teste (somente leitura)"
P=$(arq 52-pre-teste-somente-leitura.sql)
confere "pré-teste: 8 itens ok" "$(echo "$P" | grep -c '|t|')" "8"
confere "pré-teste não alterou nada" "$(q "$ANTIGAS")" "$H0"

echo "== 2. Aplicar o 52 (e de novo: não duplica)"
contem "52 aplicado" "$(arq 52-contas-pagar-documentos.sql)" "SQL 52 aplicado"
contem "52 aplicado 2ª vez sem erro" "$(arq 52-contas-pagar-documentos.sql)" "SQL 52 aplicado"
confere "contas antigas intactas" "$(q "$ANTIGAS")" "$H0"
confere "pasta fin-documentos é PRIVADA" "$(q "select public from storage.buckets where id='fin-documentos'")" "f"
confere "RLS ligado nas 3 tabelas novas" "$(q "select count(*) from pg_class where relname in ('fin_fornecedores','fin_compras','fin_documentos') and relrowsecurity")" "3"
confere "conta do jeito antigo (sem colunas novas) continua sendo criada" "$(como $UA "insert into public.fin_contas_pagar (empresa_id, fornecedor, valor, vencimento, status) values ('$EA','Manual',10,current_date+5,'pendente') returning 'ok';")" "ok"

echo "== 3. Um boleto (fornecedor novo com CNPJ) — vence hoje, para o teste do aviso"
R=$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"EMPRESA TMP\",\"cnpj\":\"11.222.333/0001-81\"},\"contas\":[{\"valor\":77.5,\"vencimento\":\"$(date +%F)\",\"numero\":\"BOL-1\",\"codigo_barras\":\"$BH\",\"arquivo\":\"$EA/2026-12/foto1.jpg\",\"nome_arquivo\":\"foto1.jpg\",\"mime\":\"image/jpeg\"}]}'::jsonb);" commit)
contem "1 boleto gravado" "$R" '"contas": 1'
confere "fornecedor criado com CNPJ" "$(q "select nome||'|'||cnpj from public.fin_fornecedores where empresa_id='$EA'")" "EMPRESA TMP|11222333000181"
confere "conta tem código, nº e documento" "$(q "select status||'|'||numero_boleto||'|'||documento_path||'|'||documento from public.fin_contas_pagar where codigo_barras='$BH'")" "pendente|BOL-1|$EA/2026-12/foto1.jpg|Boleto"

echo "== 4. Nota fiscal + 3 boletos da mesma empresa (fornecedor já existente pelo CNPJ)"
R=$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"Empresa Tmp Ltda\",\"cnpj\":\"11222333000181\"},\"nota\":{\"numero\":\"4521\",\"valor\":1500,\"emissao\":\"2027-11-20\",\"arquivo\":\"$EA/2026-12/nota.pdf\",\"mime\":\"application/pdf\"},\"contas\":[{\"valor\":500,\"vencimento\":\"2027-12-23\",\"codigo_barras\":\"$B4\",\"arquivo\":\"$EA/2026-12/b1.jpg\"},{\"valor\":500,\"vencimento\":\"2027-12-29\",\"codigo_barras\":\"$B2\",\"arquivo\":\"$EA/2026-12/b2.jpg\"},{\"valor\":500,\"vencimento\":\"2028-01-23\",\"codigo_barras\":\"$B3\",\"arquivo\":\"$EA/2026-12/b3.jpg\"}]}'::jsonb);" commit)
contem "3 boletos gravados" "$R" '"contas": 3'
confere "fornecedor REUTILIZADO (continua 1)" "$(q "select count(*) from public.fin_fornecedores where empresa_id='$EA'")" "1"
CID=$(q "select compra_id from public.fin_contas_pagar where codigo_barras='$B2'")
confere "3 contas na compra (a nota NÃO virou despesa)" "$(q "select count(*)||'|'||sum(valor) from public.fin_contas_pagar where compra_id='$CID'")" "3|1500.00"
confere "cada boleto com seu vencimento" "$(q "select string_agg(to_char(vencimento,'DD/MM/YYYY'),',' order by vencimento) from public.fin_contas_pagar where compra_id='$CID'")" "23/12/2027,29/12/2027,23/01/2028"
confere "documentos: nota anexada + 3 boletos" "$(q "select string_agg(tipo,',' order by tipo) from public.fin_documentos where compra_id='$CID'")" "boleto,boleto,boleto,nota_fiscal"
confere "nota vinculada à compra" "$(q "select numero_nota||'|'||valor_nota from public.fin_compras where id='$CID'")" "4521|1500.00"
confere "descrição das contas" "$(q "select string_agg(documento,',' order by vencimento) from public.fin_contas_pagar where compra_id='$CID'")" "NF 4521 - Boleto 1/3,NF 4521 - Boleto 2/3,NF 4521 - Boleto 3/3"

echo "== 5. Duplicidade"
ANTES=$(q "select count(*) from public.fin_compras")
contem "boleto já cadastrado é recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"EMPRESA TMP\"},\"contas\":[{\"valor\":500,\"vencimento\":\"2027-12-29\",\"codigo_barras\":\"$B2\"}]}'::jsonb);" commit)" "FIN_BOLETO_DUPLICADO: boleto já cadastrado"
contem "o mesmo boleto 2x no envio é recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":1,\"vencimento\":\"2027-12-29\",\"codigo_barras\":\"$B1\"},{\"valor\":1,\"vencimento\":\"2027-12-29\",\"codigo_barras\":\"$B1\"}]}'::jsonb);" commit)" "aparece duas vezes"
contem "índice único também barra (inserção direta)" "$(como $UA "insert into public.fin_contas_pagar (empresa_id, fornecedor, valor, vencimento, codigo_barras) values ('$EA','X',1,current_date,'$B2');")" "fin_contas_pagar_boleto_unico"
confere "nada foi gravado nas recusas" "$(q "select count(*) from public.fin_compras")" "$ANTES"
contem "boleto de A pode existir em B (empresas separadas)" "$(como $UB "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"Outra\"},\"contas\":[{\"valor\":500,\"vencimento\":\"2027-12-29\",\"codigo_barras\":\"$B2\"}]}'::jsonb);" commit)" '"contas": 1'

echo "== 6. Correção manual e validações"
R=$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"Fornecedor Sem CNPJ\"},\"contas\":[{\"valor\":\"499.9\",\"vencimento\":\"2028-02-10\",\"numero\":\"corrigido-77\",\"linha_digitavel\":\"\"}]}'::jsonb);" commit)
confere "valor/vencimento/nº corrigidos gravados exatamente" "$(q "select valor||'|'||vencimento||'|'||numero_boleto||'|'||coalesce(codigo_barras,'-') from public.fin_contas_pagar where numero_boleto='corrigido-77'")" "499.90|2028-02-10|corrigido-77|-"
como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"fornecedor sem cnpj\"},\"contas\":[{\"valor\":10,\"vencimento\":\"2028-03-10\"}]}'::jsonb);" commit >/dev/null
confere "fornecedor sem CNPJ reutilizado pelo nome" "$(q "select count(*) from public.fin_fornecedores where empresa_id='$EA' and lower(nome)='fornecedor sem cnpj'")" "1"
contem "valor zero recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":0,\"vencimento\":\"2028-01-01\"}]}'::jsonb);")" "FIN_VALOR"
contem "sem vencimento recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":5}]}'::jsonb);")" "FIN_VENCIMENTO"
contem "sem nome da empresa recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\" \"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\"}]}'::jsonb);")" "FIN_FORNECEDOR"
contem "CNPJ mal formado recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\",\"cnpj\":\"123\"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\"}]}'::jsonb);")" "FIN_CNPJ"
contem "código com 40 números recusado" "$(como $UA "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\",\"codigo_barras\":\"1234567890123456789012345678901234567890\"}]}'::jsonb);")" "44 números"

echo "== 7. Isolamento entre empresas"
confere "B não vê contas de A" "$(como $UB "select count(*) from public.fin_contas_pagar where empresa_id='$EA';")" "0"
confere "B não vê fornecedores/compras/documentos de A" "$(como $UB "select (select count(*) from public.fin_fornecedores where empresa_id='$EA')+(select count(*) from public.fin_compras where empresa_id='$EA')+(select count(*) from public.fin_documentos where empresa_id='$EA');")" "0"
FA=$(q "select id from public.fin_fornecedores where empresa_id='$EA' and cnpj is not null")
contem "B não usa fornecedor de A" "$(como $UB "select public.fin_cadastrar_compra('{\"fornecedor\":{\"id\":\"$FA\",\"nome\":\"X\"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\"}]}'::jsonb);")" "não encontrado nesta empresa"
contem "B não anexa arquivo da pasta de A" "$(como $UB "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\",\"arquivo\":\"$EA/2026-12/b1.jpg\"}]}'::jsonb);")" "fin_documentos_pasta_da_empresa"
contem "B não grava compra em nome de A (insert direto)" "$(como $UB "insert into public.fin_compras (empresa_id, fornecedor_nome) values ('$EA','X');")" "row-level security"
como $UA "insert into storage.objects (bucket_id, name) values ('fin-documentos','$EA/2026-12/foto1.jpg');" commit >/dev/null
confere "A abre o próprio arquivo" "$(como $UA "select count(*) from storage.objects where bucket_id='fin-documentos';")" "1"
confere "B não abre arquivo de A" "$(como $UB "select count(*) from storage.objects where bucket_id='fin-documentos';")" "0"
contem "B não envia arquivo para a pasta de A" "$(como $UB "insert into storage.objects (bucket_id, name) values ('fin-documentos','$EA/x.jpg');")" "row-level security"
confere "B envia para a própria pasta" "$(como $UB "insert into storage.objects (bucket_id, name) values ('fin-documentos','$EB/x.jpg') returning 'ok';")" "ok"
contem "ninguém apaga documento (sem permissão de apagar)" "$(como $UA "delete from public.fin_documentos;")" "permission denied"
contem "vendedor externo de A não cadastra" "$(como $UV "select public.fin_cadastrar_compra('{\"fornecedor\":{\"nome\":\"X\"},\"contas\":[{\"valor\":5,\"vencimento\":\"2028-01-01\"}]}'::jsonb);")" "FIN_SEM_PERMISSAO"
confere "vendedor externo não vê fornecedores" "$(como $UV "select count(*) from public.fin_fornecedores;")" "0"
contem "anônimo sem acesso às tabelas" "$(anon "select count(*) from public.fin_fornecedores;")" "permission denied"
contem "anônimo não executa a gravação" "$(anon "select public.fin_cadastrar_compra('{}'::jsonb);")" "permission denied"

echo "== 8. Baixa individual (mesmo update do botão Pagar do ERP)"
P1=$(q "select id from public.fin_contas_pagar where compra_id='$CID' order by vencimento limit 1")
como $UA "update public.fin_contas_pagar set status='pago', data_pagamento=current_date, conta_id='c0000000-0000-4000-8000-00000000000a' where id='$P1';
insert into public.fin_lancamentos (empresa_id, conta_id, tipo, valor, descricao, data, origem, origem_id) values ('$EA','c0000000-0000-4000-8000-00000000000a','saida',500,'Pagamento — EMPRESA TMP',current_date,'conta_pagar','$P1');" commit >/dev/null
confere "só o boleto pago mudou (1 pago, 2 pendentes)" "$(q "select string_agg(status,',' order by vencimento) from public.fin_contas_pagar where compra_id='$CID'")" "pago,pendente,pendente"
confere "lançamento da baixa registrado" "$(q "select count(*) from public.fin_lancamentos where origem_id='$P1'")" "1"

echo "== 9. Aviso de vencimento existente (mesma consulta do servidor, como o backend)"
AV=$(q "select fornecedor||'|'||valor||'|'||vencimento||'|'||coalesce(numero_boleto,'') from public.fin_contas_pagar where status in ('pendente','vencido') and vencimento <= current_date and empresa_id='$EA' order by vencimento")
contem "boleto que vence hoje entra no aviso" "$AV" "EMPRESA TMP|77.50|$(date +%F)|BOL-1"
contem "conta antiga vencida continua no aviso" "$AV" "Conta antiga A|120"

echo "== 10. Reverter (sem perder dados) e aplicar de novo"
CNT="select (select count(*) from public.fin_contas_pagar)||'|'||(select count(*) from public.fin_compras)||'|'||(select count(*) from public.fin_documentos)"
C1=$(q "$CNT")
contem "reverter" "$(arq 52-contas-pagar-documentos-reverter.sql)" "SQL 52 revertido"
confere "dados preservados" "$(q "$CNT")" "$C1"
confere "função removida" "$(q "select count(*) from pg_proc where proname='fin_cadastrar_compra'")" "0"
contem "aplicar de novo" "$(arq 52-contas-pagar-documentos.sql)" "SQL 52 aplicado"
confere "contas antigas intactas no fim" "$(q "$ANTIGAS")" "$H0"

su postgres -c "dropdb $DB"; rm -rf $TMP
echo; echo "RESULTADO: $OKS ok, $FALHAS falha(s)"
[ $FALHAS -eq 0 ]
