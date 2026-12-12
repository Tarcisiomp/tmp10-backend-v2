# TMP10 — Etapa 0.10: preparação da migração segura dos tokens para o cofre

**Base:** GitHub `main` = **af062af**.

**Esta entrega é só preparação técnica e arquivos locais.** Nada foi executado em produção:
- nenhum SQL rodou no Supabase;
- nenhum token foi migrado, lido ou mostrado;
- nenhuma variável do Railway foi alterada;
- `TOKENS_MODO` continua `legado`;
- nenhuma conta, OAuth ou conexão foi tocada;
- nenhuma chamada foi feita aos marketplaces;
- nada foi publicado no GitHub ou no Railway;
- a Central e a Testemunha continuam desligadas.

**A Etapa 0 ainda NÃO está encerrada.** Faltam a primeira consulta do SQL 35 e a confirmação do SQL 34 (ver RISCOS-E-PENDENCIAS.md, P1/P2). A migração real fica bloqueada até lá e só acontece com a sua autorização, conta por conta.

---

## 1. O que eu encontrei no código atual (e por que mudou o desenho)

1. **Ligar o modo duplo hoje migraria as contas da TMP10 sozinho.**
   - No modo duplo, a primeira renovação de token de qualquer conta cria a linha dela no cofre.
   - As 3 contas ML e a Shopee da TMP10 entrariam no cofre em poucas horas, sem autorização conta por conta.
   - O teste "ACHADO" reproduz isso.
2. **No modo duplo, gravar já era migrar.**
   - Bastava existir linha no cofre para o backend passar a ler dela, sem conferência nenhuma.
   - Isso contraria o seu item F.
3. **A rota antiga `POST /tokens/migrar` sem `conta_id` copiava todas as contas de todas as empresas de uma vez.**

## 2. O desenho da 0.10: duas chaves independentes por conta

| Chave | Onde fica | Quem liga | Efeito |
|---|---|---|---|
| `TOKENS_CONTAS_COFRE` | variável do Railway | você (deploy) | A conta pode **tocar** o cofre: grava nos dois lugares. Conta fora da lista funciona exatamente como no legado |
| situação `migrada` | tabela `ml_token_migracoes` | a rota de migração, **só** depois da integridade + leitura oficial | A conta passa a **ler** do cofre |

**Gravar no cofre não é migrar.** A conta só fica `migrada` quando todas estas conferências passam:
- o pacote decifra;
- o access e o refresh são iguais aos da tabela;
- a validade é igual;
- a chave é a atual;
- o pacote está preso ao id da conta;
- o estado é ok;
- o `obter()` oficial do backend devolve o mesmo token **vindo do cofre**.

Se a leitura oficial não confirmar, a conta volta na hora para a tabela.

## 3. Arquivos

**Código (backend):**

| Arquivo | O que é |
|---|---|
| `src/seguranca/cofreTokens.js` (alterado) | Escopo por conta, leitura só depois de `migrada`, conferência, alinhamento e restauração por conta. O caminho do modo legado não mudou |
| `src/seguranca/migracaoTokens.js` (novo) | Plano; pré-verificação (16 bloqueios + avisos); migração de **uma** conta; trava; idempotência; auditoria; falhas; pós-verificação; reversão |
| `src/seguranca/rotasMigracao.js` (novo) | 6 rotas de administração (X-Admin-Token). Nenhuma devolve token. Não existe "migrar todas" |
| `server.js` (alterado) | A chamada que cria o cofre ganhou 2 parâmetros. As rotas novas foram montadas. Nada mais foi alterado |
| `.env.example` (alterado) | Só os **nomes** das variáveis `TOKENS_*` |

**SQL (nenhum executado — você executa, na ordem do plano):**

| Arquivo | Tipo |
|---|---|
| `docs/sql/37-etapa010-PRE-VERIFICACAO-somente-leitura.sql` | Somente leitura: pré-requisitos, contas por empresa e plataforma, id da conta piloto |
| `docs/sql/38-etapa010-controle-migracao.sql` | Cria o controle e a auditoria. Não mexe em contas nem no cofre |
| `docs/sql/38-etapa010-controle-migracao-reverter.sql` | Desfaz o 38. Tem travas: confirmação obrigatória e recusa se houver conta `migrada` |
| `docs/sql/39-etapa010-POS-VERIFICACAO-somente-leitura.sql` | Somente leitura: 14 itens + situação por conta + auditoria. Compara tokens dentro do banco sem mostrá-los |

**Testes:**
- `test/migracao-tokens.test.js` (30);
- `test/migracao-servidor.test.js` (7);
- `test/migracao-servidor-legado.test.js` (3);
- `docs/sql/testes-etapa010/` (ciclo SQL com 54 verificações + dados simulados + resultado).

**Documentos (`TMP10-Etapa0.10/`):**
- este arquivo;
- `PLANO-OPERACIONAL-MIGRACAO.md`;
- `PROCEDIMENTO-RECUPERACAO.md`;
- `VARIAVEIS.md`;
- `RISCOS-E-PENDENCIAS.md`;
- `RELATORIO-TESTES-ETAPA0.10.txt`.

## 4. Resultado dos testes (detalhes no relatório)

- **Backend:** 346/346. São os 306 que já existiam, sem nenhuma alteração, mais 40 novos.
- **SQL 0.10 em PostgreSQL 16 local:** 54/54.
- **Baterias existentes:** Etapa 0 (saída idêntica), conferência do SQL 33 (43/43) e Etapa 1 (SQL ok; 34/34 JS com PostgreSQL real).
- **Comparação com o GitHub:** fora os arquivos listados acima, diff = 0. Sincronizações, estoque, OAuth, Central e Testemunha sem nenhuma alteração.
- **Não rodado:** Node 20 (o download foi bloqueado no ambiente). A suíte rodou em Node 22. Sugestão: rodar `npm test` com Node 20 antes de publicar.

## 5. Critério de aprovação

| Critério | Situação |
|---|---|
| Sem perda de tokens | Atendido nos testes |
| Sem duplicidade | Atendido nos testes |
| Sem mistura de empresas | Atendido nos testes |
| Sem interrupção das conexões | Atendido nos testes |

Riscos residuais de probabilidade muito baixa estão descritos em RISCOS-E-PENDENCIAS.md (seção C). Nenhum deles causa perda silenciosa.

**A preparação está pronta. A execução não está:** depende de P1–P5 e da sua autorização a cada passo do plano.

## 6. Próximo passo (seu)

Fase A do plano:
1. Enviar a primeira consulta do SQL 35.
2. Confirmar o SQL 34.

Depois disso, publicar este pacote sem mudar variáveis (Fase B).
