# TMP10 — Etapa 1.0: Central de Comandos + Testemunha — ENTREGA PARA REVISÃO

Preparado em 12/12/2026. Base: GitHub `main` **`fd1271e`**, o mesmo commit ativo no Railway.
**Atualizado às 12h com a 2ª rodada (correções da auditoria): seção 10.**

**Nada foi publicado**: nada no GitHub, nada no Railway, nenhum SQL no Supabase, nenhuma variável alterada. Também não houve nenhuma chamada ao Mercado Livre ou à Shopee, nem mudança no cofre, em tokens ou em contas.

---

## 1. O que foi feito

| Peça | Arquivo | O que faz |
|---|---|---|
| **Catálogo** | `src/comandos/catalogo.js` | O ÚNICO lugar com as ações que a IA pode pedir. Valida os parâmetros (recusa campo desconhecido, campo com cara de segredo e formato inválido). Monta a prévia **só lendo o TMP10**. Todas as ações têm `execucaoReal: false` |
| **Motor** | `src/comandos/motor.js` | Fluxo completo: criar (com idempotência) → permissão → modo → prévia → aguardando aprovação → aprovar (PIN + prévia vista) → **SIMULAR** → auditoria em cada passo. Também cancela, expira, lista, mostra o detalhe e faz a pausa geral |
| **PIN** | `src/comandos/pin.js` | 6 a 12 números, sem repetição nem sequência. Hash scrypt. Conferência em tempo constante. Nunca vai para log ou resposta. **Contagem de erros e bloqueio (5 erros → 15 min) feitos NO BANCO**, por funções atômicas, com o relógio do banco (2ª rodada) |
| **Permissões** | `src/comandos/permissoes.js` | Nega por padrão. O admin começa só com as consultas; o funcionário começa sem nada; vendedor e vendedor externo nunca. Modos permitidos: só `desligado` ou `simulacao` |
| **Rotas** | `src/comandos/rotas.js` | `/api/comandos/*` e a página `/central`. Ligar/desligar por `COMANDOS_HABILITADO`; só as empresas de `COMANDOS_EMPRESAS_PILOTO` |
| **Página** | `src/comandos/paginas.js` | Aprovação humana e painel: pendentes, histórico, PIN, pausa e, para o admin, modos e permissões. Sessão só na memória da aba; dados sempre escritos como texto (sem HTML vindo do servidor) |
| **Testemunha** | `src/comandos/testemunha.js`, `integracaoTestemunha.js` | Trazidos da pasta `TMP10-Etapa1` **sem nenhuma mudança** (uma cópia só). Ficam desligados por `TESTEMUNHA_HABILITADA=0` |
| **Integração** | `server.js` (+9 linhas antes do `module.exports`) | Monta as rotas da Central e instala a testemunha. Nada mais muda no `server.js` |

### Rotas
Todas as rotas de dados passam por:
- sessão Supabase;
- usuário ativo;
- empresa **da sessão**;
- empresa com acesso;
- empresa piloto;
- papel admin ou employee.

| Rota | Quem | Observação |
|---|---|---|
| `GET /central` | qualquer um (página sem dados) | Login com o mesmo usuário do TMP10 |
| `POST /api/comandos/entrar` | e-mail + senha (com limite de tentativas) | Login da página para quem usa e-mail. Quem usa só usuário entra pela rota `/api/conta/entrar-usuario`, que já existe |
| `GET /api/comandos/acoes` | usuário | Catálogo, modo de cada ação e as minhas permissões |
| `POST /api/comandos` | usuário (IA ou pessoa) | `{acao, parametros, chave_idempotencia}`. Origem = `navegador`. Recusa `origem`, `empresa_id`, `usuario_id`, `estado`, `risco`… no corpo |
| `GET /api/comandos`, `GET /api/comandos/:id` | usuário | O admin vê os da empresa; o funcionário vê só os próprios (e os que ele pode aprovar) |
| `GET /api/comandos/aprovacoes` | quem tem `<domínio>.aprovar` | Pedidos aguardando aprovação |
| `POST /api/comandos/:id/aprovar` | quem tem `<domínio>.aprovar` | `{pin, previa_hash}`. Depois de aprovado → **simulado** |
| `POST /api/comandos/:id/cancelar` | quem pediu ou admin | — |
| `GET/PUT /api/comandos/pin` | usuário | Cadastrar ou trocar o PIN **exige a senha de login** |
| `GET/PUT /api/comandos/permissoes` | admin; a mudança **exige o PIN** | — |
| `GET/PUT /api/comandos/config` | admin; a mudança **exige o PIN** | Só `desligado` ou `simulacao` |
| `GET /api/comandos/pausa`, `POST …/pausa/ligar`, `POST …/pausa/desligar` | admin | **Ligar não pede PIN** (segurança primeiro); **desligar pede PIN** |

### Ações do catálogo
| Ação | Tipo | Nesta etapa |
|---|---|---|
| `vendas.resumo`, `estoque.consultar`, `contas.listar` | consulta | Lê o banco do TMP10 pelos serviços que já existem. `contas.listar` **nunca** lê colunas de token |
| `estoque.ajustar`, `anuncio.alterar_preco`, `fiscal.emitir_nota` | alteração | Prévia → aprovação por PIN → **SIMULADO**. Nada é gravado no TMP10 e nada é enviado ao marketplace. `alterar_preco` não consulta o preço atual (exigiria chamar o marketplace) |
| `financeiro.pagar` | pagamento | **Sempre recusado.** Nunca vira permissão, nunca é aprovado nem simulado |

### Por que a IA não consegue contornar
- A IA usa a sessão do usuário logado, então tem exatamente as permissões dele.
- **Aprovar exige o PIN**, que a IA não tem.
- **Quem pediu não aprova o próprio pedido** (nem admin com permissão de aprovar). O bloqueio está no backend e no banco (2ª rodada).
- **Criar ou trocar o PIN exige a senha de login.** Sem isso, a IA, com a sessão do admin, poderia criar um PIN e aprovar os próprios pedidos.
- **Dar permissão, mudar modo e tirar a pausa exigem o PIN do admin.**
- O banco (SQL 41) recusa sozinho qualquer atalho. O teste PG4 tenta os atalhos direto no banco, com o mesmo usuário do backend, e todos são recusados.

---

## 2. Decisões do Tarcisio aplicadas
1. **SQL 40:** os 2 itens da Etapa 0 viraram **INFORMATIVOS**. Mostram SIM/NÃO no texto e não bloqueiam. Isso **não** significa Etapa 0 concluída.
2. **Aprovação:** só PIN, com sessão, permissão específica (`<domínio>.aprovar`), mínimo de 6 dígitos, scrypt, 5 tentativas e 15 min de bloqueio. A IA nunca vê o PIN.
3. **Permissões:** o admin começa com as consultas seguras; as alterações começam desmarcadas; o funcionário começa sem nada.
4. **Piloto:** só as empresas listadas em `COMANDOS_EMPRESAS_PILOTO`. Será **só a empresa Tarcisio**; a TMP10 operacional fica de fora.
5. **`empresaComAcesso`:** as cópias de estoque e inteligência **não foram mexidas**. A Central tem a sua própria, igual.

---

## 3. Mudanças no SQL em relação à versão congelada (precisam da sua revisão)

1. **`41` — novo estado final `simulado`.**
   - Sem ele, uma alteração aprovada em simulação não tinha um fim honesto no banco. Ela não pode ir para `executando`, que exige o modo piloto ou ativo.
   - O banco só aceita `simulado` com:
     - a ação em modo `simulacao`;
     - a permissão do usuário;
     - sem pausa;
     - a prévia ainda válida;
     - a prova de aprovação, quando a ação exige aprovação.
   - **Nunca** aceita `simulado` para o financeiro.
   - É um estado final.
   - Novo tipo de evento: `simulado`.
   - Testado nos cenários S01 a S07.
2. **`41` — DEFEITO ENCONTRADO E CORRIGIDO na cadeia de auditoria.**
   - O que acontecia: com eventos da mesma empresa gravados **ao mesmo tempo**, o `id` era sorteado **antes** da trava que ordena a cadeia. A verificação 43 acusava "evento removido ou fora de ordem" **sem nenhuma adulteração** (falso alarme).
   - Foi o teste de concorrência que achou. O defeito estava no SQL congelado.
   - **Correção:** o gatilho sorteia o `id` de novo **depois** de pegar a trava, de modo que a ordem dos ids é sempre a ordem da cadeia.
   - A função passou a `SECURITY DEFINER` (com `search_path` fixo) para não dar ao backend acesso direto à sequência.
   - **Prova:**
     - teste PG11, com 30 eventos simultâneos;
     - sem a correção, PG10 e PG11 falharam nas 3 rodadas de controle;
     - com a correção, passaram em 15 rodadas seguidas.
3. **`40`:** os itens informativos (decisão 1).

Na 1ª rodada, `41-reverter`, `42`, `43`, `44`, `44-reverter` e `45` não mudaram. **Na 2ª rodada (seção 10)** mudaram: `41` (autoaprovação, PIN atômico, `search_path`), `41-reverter` (apaga as funções do PIN), `42` (+3 itens) e `44` (`search_path`). `43`, `44-reverter` e `45` continuam sem mudança.

---

## 4. Resultado dos testes (reais, Node **20.20.2**, a mesma versão do Railway)

| Suíte | Resultado | Onde |
|---|---|---|
| Backend inteiro (`npm ci && npm test`), banco e APIs simulados | **306 de 306**: os 269 de antes + 37 novos | `RELATORIO-TESTES-ETAPA1.0.txt` (seção 1) |
| `TMP10-Etapa1/codigo` (`npm ci && npm test`) com **PostgreSQL 16 local real** como `service_role` | **34 de 34**: 8 testemunha + 11 recuperação + **15 do motor real contra os gatilhos reais** | Seção 2 do relatório e `codigo/RESULTADO-testes-testemunha.txt` |
| SQL: ciclo completo (pré, instalação 2×, pós, cenários, idempotência paralela, PIN com conexões independentes, reversão) | **79 cenários + 11 conferências gerais, 0 divergentes** | `sql/testes/RESULTADO-ciclo-completo-etapa1.txt` |

### O que os 37 testes novos do backend cobrem
| Pedido do Tarcisio | Testes |
|---|---|
| Inicialização do servidor | Ligada (log, rotas, página sem dados). Desligada: 503 **sem tocar no banco**, as mesmas 16 rotinas, rotas antigas respondendo |
| Autenticação | Sem sessão 401, sessão inválida 401, usuário inativo 403 |
| Isolamento entre empresas | SKU, conta, pedido, cancelamento, lista e permissão da empresa B invisíveis para A. Empresa fora do piloto: 403 |
| Permissões | Padrão admin/funcionário. Funcionário sem permissão: recusado e auditado. Funcionário não se dá permissão. Admin dá permissão só com PIN. Vendedor externo nunca |
| PIN | Senha obrigatória para cadastrar. PIN fraco recusado. Hash scrypt. 5 erros → 423. Bloqueio vence em 15 min (relógio simulado). Contagem recomeça |
| Aprovação humana | Quem pediu não aprova. Admin sem `estoque.aprovar` não aprova. Prévia diferente: 409. Aprovado → **simulado**; estoque intacto; nenhuma gravação fora da Central; não aprova 2 vezes |
| Idempotência | Repetir devolve o mesmo comando. Chave com outros parâmetros ou de outro usuário: 409. **6 chamadas simultâneas** = 1 comando (no PostgreSQL real: 8 simultâneas) |
| Auditoria | Sequência de eventos em cada fluxo. Detalhe com eventos. No PostgreSQL real: cadeia contínua, verificação 43 "íntegra" e **adulteração detectada** (controle negativo) |
| Falhas | Auditoria indisponível interrompe o pedido. Erro do banco nunca volta cru, nem na resposta nem no log |
| Segredos | Em todas as respostas, logs, eventos, comandos e itens: **nenhum** token, PIN ou senha |
| Regras de negócio | Pagamento recusado. Modo `ativo`/`piloto` recusado. Ação desligada recusa pedidos. Ação desligada depois do pedido: encerra sem executar. Pausa bloqueia pedidos e aprovações. Prévia vencida: expira |

### O que NÃO pôde ser testado aqui
- **Supabase real:**
  - PostgREST/supabase-js de verdade (o `upsert` com `ignoreDuplicates`, `.select()` depois de `update`);
  - o `SECURITY DEFINER` com o dono do Supabase;
  - RLS com JWT real.
  
  O motor foi testado contra o PostgreSQL 16 local por um adaptador que imita o supabase-js.
- **Login real** do Supabase Auth na página `/central` e na confirmação de senha do PIN (simulado nos testes).
- **Navegador real** na página `/central`: a página foi verificada só pelo HTML devolvido, não clicando nela.
- **Push real** do aviso "aprovação pendente" e **Brevo real** da testemunha (simulados).
- **Railway** (deploy, várias réplicas).

---

## 5. Lista exata de arquivos

### Criados (16)
```
src/comandos/catalogo.js
src/comandos/motor.js
src/comandos/permissoes.js
src/comandos/pin.js
src/comandos/rotas.js
src/comandos/paginas.js
src/comandos/testemunha.js                  (cópia sem mudança de TMP10-Etapa1/codigo/src/comandos/)
src/comandos/integracaoTestemunha.js        (cópia sem mudança de TMP10-Etapa1/codigo/src/comandos/)
test/comandos-servidor.test.js
test/comandos-desligada.test.js
test/comandos-pin.test.js
test/testemunha-servidor.test.js            (cópia sem mudança de TMP10-Etapa1/camada-backend/test/)
TMP10-Etapa1/codigo/test/central-pg.test.js
TMP10-Etapa1/codigo/test/apoio-supabase-pg.js
TMP10-Etapa1/ETAPA1.0-ENTREGA.md
TMP10-Etapa1/RELATORIO-TESTES-ETAPA1.0.txt
```
(16 no total: 8 de código, 6 de teste, 2 de documentação.)

### Alterados (16)
```
server.js                                         +9 linhas antes do module.exports (nada mais)
.env.example                                      + COMANDOS_* e TESTEMUNHA_* (todas desligadas)
test/helpers.js                                   só teste: chaves únicas, ignoreDuplicates e ids UUID opcionais
TMP10-Etapa1/sql/40-etapa1-PRE-VERIFICACAO-somente-leitura.sql   itens da Etapa 0 informativos
TMP10-Etapa1/sql/41-etapa1-central-comandos.sql                  "simulado" + cadeia + autoaprovação + PIN atômico + search_path
TMP10-Etapa1/sql/41-etapa1-central-comandos-reverter.sql          apaga também as 3 funções do PIN
TMP10-Etapa1/sql/42-etapa1-POS-VERIFICACAO-somente-leitura.sql   +3 itens (26 no total)
TMP10-Etapa1/sql/44-etapa1-testemunha-fila.sql                    search_path = pg_catalog, public nas 5 funções SECURITY DEFINER
TMP10-Etapa1/sql/testes/esquema-simulado-para-teste.sql           + 2º administrador da empresa A (quem aprova os pedidos do 1º)
TMP10-Etapa1/sql/testes/cenarios-etapa1.sql                       + S01–S07, A01–A03, P01–P08
TMP10-Etapa1/sql/testes/rodar-ciclo-completo-etapa1.sh            pré informativo
TMP10-Etapa1/sql/testes/conferir-esperados.py                     contagens novas
TMP10-Etapa1/sql/testes/RESULTADO-ciclo-completo-etapa1.txt       regerado
TMP10-Etapa1/sql/testes/fixture-auditoria.json                    regerado pelo ciclo
TMP10-Etapa1/codigo/test/fixtures/auditoria-gerada-pelo-postgres.json   regerado pelo ciclo
TMP10-Etapa1/codigo/RESULTADO-testes-testemunha.txt               regerado (30/30)
```

### Mantidos sem mexer
- Todo o resto, inclusive:
  - cofre/Etapa 0 (`src/seguranca/*`, `docs/sql/30–35`);
  - conexões e OAuth ML/Shopee;
  - estoque;
  - inteligência (o assistente continua como está);
  - `src/rotas.js` (cópia antiga, não usada);
  - `package.json` e `package-lock.json` (**nenhuma dependência nova**).
- `TMP10-Etapa1/camada-backend/` ficou **desatualizada**: o `server.js` de lá é a cópia antiga. **Não use.** Recomendo apagar a pasta numa próxima publicação, com sua autorização.

---

## 6. Publicação em UM ÚNICO COMMIT (só quando você autorizar)

> Hoje às 08:50 o backend caiu porque o `server.js` subiu antes dos arquivos que ele carrega. Por isso: **tudo num commit só.**

**Antes de publicar**
1. No Railway, confirme que **não existem** as variáveis `COMANDOS_HABILITADO`, `COMANDOS_EMPRESAS_PILOTO` e `TESTEMUNHA_HABILITADA`. Ausentes = desligadas, que é o certo.

**Para publicar — opção A, GitHub Desktop ou git (recomendada)**
1. Descompacte `TMP10-Etapa1.0-somente-alterados.zip` **na raiz** do repositório, mantendo as pastas.
2. Confira que o `git status` mostra **exatamente** os 32 arquivos da seção 5 (16 criados + 16 alterados).
3. Faça um commit só, por exemplo: `Etapa 1.0: Central de Comandos (desligada) + testemunha (desligada)`.
4. Faça o push.

**Para publicar — opção B, upload pelo site do GitHub**
1. Em "Add file → Upload files", arraste **de uma vez** todas as pastas e arquivos descompactados (`src`, `test`, `TMP10-Etapa1`, `server.js`, `.env.example`).
2. Faça **um** "Commit changes".
3. Atenção: o site pode ignorar o `.env.example` (arquivo começando com ponto). Ele é só documentação: sem ele o deploy funciona. Se faltar, edite pelo site depois.

**Depois do deploy, confira**
1. No log do Railway:
   - `🧭 [CENTRAL] desligada (COMANDOS_HABILITADO≠1)`;
   - `🧾 [TESTEMUNHA] desligada`;
   - nenhum `Cannot find module`.
2. `https://tmp10-backend-v2-production.up.railway.app/api/comandos` → `{"ok":false,"desligada":true,…}` (503).
3. `/central` → página dizendo "desligada".
4. A raiz `/` e o ERP funcionando como antes.

**Se algo der errado:** reverter o commit, com o botão "Revert" no GitHub. O Railway volta para o código anterior.

---

## 7. SQL que será necessário DEPOIS (não executado; só com sua autorização)
Ordem no SQL Editor do Supabase, **depois** de conferir o backup diário:

| # | Arquivo | Impacto |
|---|---|---|
| 1 | `40-…PRE-VERIFICACAO-somente-leitura.sql` | Só lê. Todos `ok = true`; os 2 INFORMATIVOS mostram a situação da Etapa 0 |
| 2 | `41-etapa1-central-comandos.sql` | **Cria 9 tabelas novas, vazias**, mais gatilhos e funções `tmp10_cmd_*` (inclusive as 3 do PIN). Não altera nenhuma tabela existente. Navegador (anon/authenticated) sem acesso |
| 3 | `44-etapa1-testemunha-fila.sql` | Cria 2 tabelas vazias da fila da testemunha e as funções. Tira do backend a emissão "solta" de recibo |
| 4 | `42-…POS-VERIFICACAO…` | Só lê. 26 de 26 `true` |
| 5 | `45-…testemunha-POS-VERIFICACAO…` | Só lê. 8 de 8 `true` |
| 6 | `43-…VERIFICAR-AUDITORIA…` | Só lê. "íntegra" |

Depois disso, ligar a Central só para a empresa Tarcisio:
- `COMANDOS_EMPRESAS_PILOTO=<id da empresa Tarcisio>`;
- `COMANDOS_HABILITADO=1`.

Cada passo, com a sua autorização.

---

## 8. Procedimento de reversão
| Situação | O que fazer | Efeito |
|---|---|---|
| Código publicado com problema | "Revert" do commit no GitHub (o Railway refaz o deploy) | Volta ao `fd1271e` |
| Central ligada e algo estranho | `POST /api/comandos/pausa/ligar` pela página (sem PIN) **ou** `COMANDOS_HABILITADO=0` no Railway | Para tudo na hora. Os dados ficam |
| Testemunha | `TESTEMUNHA_HABILITADA=0` | Para os envios. Recibos e confirmações ficam |
| Remover o banco da Etapa 1 | Primeiro `COMANDOS_HABILITADO=0` e `TESTEMUNHA_HABILITADA=0`. Depois **`44-…-reverter.sql`** e então **`41-…-reverter.sql`** (o 41-reverter recusa se o 44 ainda estiver instalado) | Apaga as tabelas da Central, **inclusive o histórico**. Se a Central já tiver sido usada, faça antes a cópia de segurança (procedimento no `RELATORIO-REVISAO-CONSOLIDADA.md`, seção 9) |

Nada nesta etapa altera tokens, contas ou tabelas existentes. Por isso nenhuma reversão mexe nas conexões ML/Shopee.

---

## 9. Riscos e limitações conhecidos
- **Sem transação entre o estado e o evento** (o supabase-js não oferece transação). Se o evento não gravar, o pedido **para** e o log registra CRÍTICO, mas o estado já gravado fica. O banco impede que ele avance sem a sequência certa. Uma função RPC atômica pode resolver isso numa etapa futura.
- **Limite de pedidos e de troca de PIN fica na memória do processo:** reinicia junto com o backend. O bloqueio do PIN (5 tentativas) fica **no banco** e não reinicia.
- **Prévia de `alterar_preco`** não mostra o preço atual: isso exigiria chamar o marketplace, o que está proibido nesta etapa.
- **Aviso por push** de aprovação pendente vai para os aparelhos inscritos da empresa (não só para os aprovadores) e não contém dado sensível.
- O **assistente antigo** (`/api/inteligencia/acoes/executar`) continua existindo, sem nenhum executor. Ligar o assistente à Central fica para uma fase seguinte.

---

## 10. 2ª rodada (12/12, 11h37) — correções pedidas na auditoria

### 10.1 Autoaprovação proibida (duas camadas)
- **Backend** (`motor.js`): se `comandos.usuario_id` = quem está aprovando, a aprovação é recusada (403), mesmo para admin com permissão de aprovar e PIN certo. A recusa fica registrada (evento `aprovacao_negada`, motivo `autoaprovacao`) e nenhuma prova é gravada. O próprio pedido **não aparece** na lista de aprovação de quem pediu.
- **Banco** (SQL 41):
  - o gatilho da prova (`tmp10_cmd_aprovacao_valida`) recusa `aprovador_id = usuario_id` do comando;
  - o gatilho de fluxo recusa `aprovado_por = usuario_id`.
  
  Vale mesmo chamando o banco direto.
- **Nome da permissão:** no TMP10 a permissão de aprovar é **por domínio** (`estoque.aprovar`, `anuncio.aprovar`, `fiscal.aprovar`). Não existe uma `comandos.aprovar` única. Os testes usam `estoque.aprovar`, que é a permissão real de aprovar o pedido testado.
- **Testes:**
  - backend: admin pede e tenta aprovar → bloqueado; admin **com** `estoque.aprovar` e PIN certo → bloqueado; outro usuário autorizado aprova → `simulado`;
  - PostgreSQL real: PG12 (backend + atalho direto no banco recusado + outro admin aprova);
  - SQL: A01–A03.

### 10.2 Contador do PIN atômico no PostgreSQL
- Antes, o backend lia a linha e gravava depois: tentativas simultâneas podiam se perder, e o erro de gravação era ignorado.
- Agora há 3 funções no SQL 41, **SECURITY INVOKER**, com as permissões do backend e nada além:
  - `tmp10_cmd_pin_ler`;
  - `tmp10_cmd_pin_falha`: trava a linha com `FOR UPDATE`, soma 1 e no 5º erro bloqueia por `now() + 15 min`; com o PIN bloqueado, não soma;
  - `tmp10_cmd_pin_sucesso`: só libera se não estiver bloqueado **naquele instante**.
- Quem decide o bloqueio é o banco, com o relógio do banco. Isso vale com várias instâncias do backend.
- Erro do banco em qualquer passo → exceção 500 (**não é ignorado**).
- Trocar o PIN não tira um bloqueio em andamento.
- **Testes (todos executados):**
  - 5 erros sequenciais (unidade, PG13, SQL P01–P02);
  - bloqueio de **900 s** pelo relógio do banco (P02, PG13);
  - PIN certo recusado durante o bloqueio (P03, PG13);
  - bloqueio vencido libera e zera (P05, PG13) e a contagem recomeça em 1 (P06);
  - **erros simultâneos em conexões independentes**:
    - SQL: um processo `psql` por tentativa, todos ao mesmo tempo. 3 → contador 3; 8 → contador 5 e bloqueado;
    - PG14: 3 e 8 clientes PostgreSQL separados, mesmo resultado;
    - PG15: PIN certo + errados ao mesmo tempo perto do limite, 5 rodadas;
  - erros do banco não ignorados (unidade).
- **Limite honesto:** "15 minutos depois" foi provado **movendo o bloqueio para o passado no banco**, sem esperar 15 minutos reais. A duração gravada foi conferida: 900 s.

### 10.3 Funções SECURITY DEFINER
- São 6 na Etapa 1: `tmp10_cmd_eventos_encadear` (41) e as 5 da testemunha (44).
- Revisei todas: os objetos do TMP10 dentro delas **já estavam** todos com `public.`.
- Única mudança: `search_path = pg_catalog, public` (antes `public, pg_catalog`), para que funções internas do PostgreSQL nunca sejam trocadas por outras com o mesmo nome em `public`.
- Nenhuma outra função foi alterada por isso. As novas funções do PIN **não** são SECURITY DEFINER.
- Novo item na pós-verificação 42 confere isso.

### 10.4 Contagem de arquivos do relatório
- O relatório anterior dizia "Criados (11)" mas listava 16. O total certo daquela entrega era 28 (16 + 12).
- Nesta entrega: **16 criados + 16 alterados = 32**.
- Os arquivos que mudaram em relação ao pacote das 11h30 estão listados em `COMPARACAO-ETAPA1.0-RODADA2.txt` (entregue junto, fora dos ZIPs, para não mudar a contagem).
