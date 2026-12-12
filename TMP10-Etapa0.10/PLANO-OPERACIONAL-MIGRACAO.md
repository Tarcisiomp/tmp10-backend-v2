# TMP10 — Etapa 0.10 — Plano operacional da migração dos tokens, conta por conta

**Situação de partida (12/12/2026):** `TOKENS_MODO=legado`; 5 contas com token real em `ml_accounts`; cofre vazio; 3 Shopee sem credencial; Central e Testemunha desligadas.

**Regra de ouro:** cada passo marcado com **⛔ PARE** só acontece com a sua autorização explícita. Nenhum passo pede, mostra ou copia token. Quem executa é você; o Claude e o ChatGPT só leem os resultados que você colar (sem tokens, porque nenhuma rota e nenhum SQL deste plano mostra token).

---

## 1. Contas e ordem

| Ordem | Conta | Empresa | Plataforma | Ação |
|---|---|---|---|---|
| 1 | TARCISIOMORAISPEREIRA | Tarcisio | Mercado Livre | **Piloto.** Empresa separada, nenhuma outra conta com credencial |
| 2 a 4 | as 3 contas ML da TMP10 | TMP10 | Mercado Livre | Uma por vez, só depois do piloto aprovado. A ordem exata sai da rota `plano` |
| 5 | a conta Shopee com credencial | TMP10 | Shopee | Por último (o token da Shopee dura poucas horas e o refresh muda a cada renovação) |
| — | 3 registros Shopee sem credencial | TMP10 | Shopee | **Não migrar.** Não há o que migrar. Se um dia forem conectados, entram depois |

A rota `GET /api/seguranca/tokens/migracao/plano` e o SQL 37 (consulta 2) mostram essa lista com os ids reais.

---

## 2. Como cada conta passa a usar o cofre (duas chaves independentes)

1. **Chave 1 — `TOKENS_CONTAS_COFRE` (Railway):** lista dos ids que o backend pode tocar no cofre. Vazia = nenhuma. Incluir uma conta exige um deploy feito por você.
2. **Chave 2 — situação `migrada` (banco, tabela `ml_token_migracoes`):** só é gravada pela rota de migração **depois** de:
   - cifrar;
   - gravar;
   - conferir a integridade (decifra; access e refresh iguais aos da tabela; validade igual; chave atual; pacote preso ao id da conta; estado ok);
   - confirmar a leitura pelo mecanismo oficial do backend (`obter()`, o mesmo dos webhooks e sincronizações).

Sem as duas chaves, a conta lê **da tabela**, exatamente como hoje. Enquanto estiver no modo duplo, toda renovação grava **nos dois lugares**. Por isso a volta é sempre segura.

---

## 3. Fases

### Fase A — Fechar a Etapa 0 (pendência herdada) ⛔ PARE
1. Rodar o `docs/sql/35-etapa0-POS-VERIFICACAO-somente-leitura.sql` e enviar **a primeira consulta** (`item` / `ok`).
   - Esperado nesta fase: todos `true`, **exceto** "nenhum token real na tabela (fase final)". Esse item só fica `true` no fim do modo cofre, que é outra etapa.
2. Confirmar se o **SQL 34** (metas_financeiras) foi executado. A consulta 1 do SQL 35 e o item I03 do SQL 37 mostram isso.
3. **Sem essas duas confirmações, não seguir para a Fase B.**

### Fase B — Publicar o código da 0.10 com tudo como está ⛔ PARE (você publica)
1. Subir os arquivos do ZIP de alterados no GitHub, em um único commit. O Railway faz o deploy.
2. **Não mudar nenhuma variável.** Com `TOKENS_MODO` ausente ou `legado`, nada muda. Isso está provado pelo teste `migracao-servidor-legado.test.js`.
3. Conferir:
   - log do Railway: `🔐 [COFRE] tokens dos marketplaces — modo: legado` (sem "BLOQUEADO");
   - `GET /api/seguranca/tokens/migracao/plano` (com X-Admin-Token): `modo: "legado"` e a ordem sugerida;
   - pedidos e sincronização normais por 1 hora.

### Fase C — Tabelas de controle e auditoria ⛔ PARE (você executa no Supabase)
1. `37-etapa010-PRE-VERIFICACAO-somente-leitura.sql`. Esperado:
   - P01–P11 `true`;
   - 5 contas com credencial completa;
   - 3 sem credencial;
   - piloto com 0 outras contas.
2. `38-etapa010-controle-migracao.sql`. Cria só as 2 tabelas novas, sem tocar em contas nem no cofre.
3. `39-etapa010-POS-VERIFICACAO-somente-leitura.sql`. Esperado: M01–M14 `true`.

### Fase D — Ligar o modo duplo só para a conta piloto ⛔ PARE (você, no Railway)
1. **Criar a chave no seu computador** (nunca no chat):
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - Guarde uma cópia fora do Railway, num gerenciador de senhas.
   - Sem a chave, o que está no cofre não abre. No modo duplo, a tabela continua sendo a reserva.
2. Pegar o **id** da conta piloto: SQL 37, consulta 3, coluna `conta_id_para_TOKENS_CONTAS_COFRE`.
3. No Railway → Variables, **num único deploy**:
   - `TOKENS_CHAVE` = a chave criada;
   - `TOKENS_CONTAS_COFRE` = o id da conta piloto (só ele);
   - `TOKENS_MODO` = `duplo`.
4. Conferir:
   - log: `modo: duplo` **sem** "BLOQUEADO";
   - `GET /api/seguranca/tokens/status`: `escopo.contas` = [id da piloto]; as contas da TMP10 com `no_escopo: false`; `no_cofre: false` em todas;
   - 30 minutos sem `[COFRE] CRÍTICO` no log; pedidos das contas da TMP10 chegando normalmente.
5. **Se algo estiver estranho:** voltar `TOKENS_MODO=legado` (ver PROCEDIMENTO-RECUPERACAO.md, caso R0). Nada foi migrado ainda.

### Fase E — Migrar a conta piloto ⛔ PARE (você dispara)
Substitua `URL`, `ADMIN`, `ID` e `EMPRESA` pelos seus valores. O X-Admin-Token é digitado só por você.
1. Pré-verificação (somente leitura):
   ```
   curl -s -H "X-Admin-Token: ADMIN" "URL/api/seguranca/tokens/migracao/conta/ID/pre-verificacao?empresa_id=EMPRESA&apelido=TARCISIOMORAISPEREIRA"
   ```
   Esperado: `"apta": true`. Se `false`, **pare** e me envie a resposta. Ela não contém token.
2. Migração:
   ```
   curl -s -X POST -H "X-Admin-Token: ADMIN" -H "Content-Type: application/json" -d '{"confirmar":true,"empresa_id":"EMPRESA","apelido":"TARCISIOMORAISPEREIRA"}' "URL/api/seguranca/tokens/migracao/conta/ID/migrar"
   ```
   Esperado: `"resultado": "migrada"`, `"leitura_oficial": {"fonte": "cofre"}` e todas as conferências `true`.
   - `falhou` ou `recusada`: a conta continua na tabela. Envie a resposta.
3. Pós-verificação:
   - `GET .../conta/ID/pos-verificacao?empresa_id=EMPRESA` → `"ok": true`;
   - SQL 39 → M01–M14 `true`; na consulta 2, só a piloto aparece "migrada".
4. **Observação de 24 horas.** Precisa passar por pelo menos uma renovação do token do ML (cerca de 6 h). Depois disso:
   - pós-verificação de novo → `ok: true` (cofre = tabela depois da renovação);
   - nenhum alerta 🔐 no ERP;
   - pedidos da conta piloto chegando.

### Fase F — Próximas contas (uma de cada vez) ⛔ PARE a cada conta
Critério para seguir: piloto com pós-verificação `ok` depois de pelo menos uma renovação, nenhum alerta e a sua autorização.

Para cada conta, na ordem da tabela 1:
1. Acrescentar o id em `TOKENS_CONTAS_COFRE` (separado por vírgula) e fazer o deploy.
2. Rodar a pré-verificação, a migração e a pós-verificação, como na Fase E, com o `empresa_id` e o apelido **daquela** conta.
3. Observar 24 h. Para a Shopee, verificar pelo menos 2 renovações (cerca de 4 h cada).
4. Sugestão: **uma conta por dia**. Nunca duas no mesmo deploy.

### Fora desta etapa (só depois de TODAS migradas e observadas)
- `TOKENS_MODO=cofre` + `TOKENS_CONTAS_COFRE=todas`;
- "limpar legado" (troca os tokens da tabela pelo marcador);
- SQL 35 com o item da fase final `true`.

Isso é uma etapa separada, com plano próprio. O backend recusa o modo cofre com lista parcial (falha fechada).

---

## 4. Rotas (todas com X-Admin-Token; nenhuma devolve token)

| Rota | Efeito |
|---|---|
| `GET /api/seguranca/tokens/migracao/plano` | Contas por empresa e plataforma, ordem sugerida, o que não migrar |
| `GET .../conta/:id/pre-verificacao?empresa_id=&apelido=` | 16 verificações bloqueantes + avisos. Somente leitura |
| `POST .../conta/:id/migrar` `{confirmar, empresa_id, apelido}` | Migra **uma** conta. Rodar de novo só confere |
| `GET .../conta/:id/pos-verificacao?empresa_id=` | Integridade + leitura oficial. Somente leitura |
| `POST .../conta/:id/reverter` `{confirmar, empresa_id, apelido, motivo}` | Volta a conta para a tabela na hora |
| `GET .../conta/:id/historico` | Situação e auditoria da conta |
| `GET /api/seguranca/tokens/status` (já existia) | Agora mostra também `escopo` e `no_escopo` por conta |

Não existe rota para migrar várias contas de uma vez. A rota antiga `POST /tokens/migrar` agora respeita `TOKENS_CONTAS_COFRE` e **não** marca nenhuma conta como migrada.
