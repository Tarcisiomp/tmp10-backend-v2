# TMP10 — ETAPA 1 — Central de Comandos IA — DESENHO DEFINITIVO

Versão de 11/12/2026, revisada 3 vezes pelo ChatGPT. **Nada implementado em produção.**
- **SQL** (`sql/40` a `43`): testado num PostgreSQL 16 **local** com esquema **simulado** e duas empresas. **38 cenários** deram o resultado esperado, incluindo os limites documentados que **não** são detectados no banco. Pré-verificação 9 de 9, pós-verificação 19 de 19. Aplica 2× e reverte até zero. Saída bruta: `sql/testes/RESULTADO-cenarios-etapa1.txt`.
- **Testemunha externa** (`codigo/src/comandos/testemunha.js`): **implementada e testada**, com 8 de 8 testes JS sobre a cadeia **gerada pelo PostgreSQL** (`codigo/RESULTADO-testes-testemunha.txt`). **Ainda não ligada** a um backend em produção: isso faz parte da implementação da Etapa 1 (passo 1.6b).

## 1. Decisões fechadas

| Tema | Decisão |
|---|---|
| Aprovação de ação sensível | **PIN de 6 dígitos ou senha**, digitados pelo humano numa confirmação independente da IA. A autorização expira e mostra operação, conta, empresa e valor antes → depois. Push no celular é só complemento. |
| Permissões | **Matriz individual por usuário e por ação, negando por padrão.** Só vale o que estiver em `permissoes_usuario` com `permitido = true` (o administrador da empresa tem um conjunto-base de leitura). |
| Texto livre | Começa **só com comandos estruturados** no backend. Linguagem natural entra depois, pelo mesmo contrato. |
| Origem do comando | **Definida pelo backend** a partir do canal autenticado (`navegador` = sessão do ERP/Central; `api` = chave de integração; `sistema` = rotinas internas). O campo `origem` do corpo da requisição é **ignorado**. |
| Tela | **Página separada** ("Central de Comandos TMP10", mesmo login do ERP) até o código-fonte do ERP ser localizado e validado. |
| Primeiro catálogo | Só consultas → uma escrita controlada (estoque de 1 SKU, piloto, com aprovação). Preço, perguntas e promoções entram **desligados**. |

## 2. Princípios
1. O TMP10 executa; a IA pede. Tudo passa pelo backend e pelas APIs oficiais. A IA nunca vê token nem mexe nos painéis dos marketplaces.
2. A IA herda **exatamente** as permissões do usuário da sessão: (permissões do usuário) ∩ (política da origem). Não existe "usuário IA".
   **Limite honesto:** o backend **não consegue distinguir** o Claude operando o navegador de uma pessoa clicando, porque a sessão é a mesma. Por isso **toda requisição de origem `navegador` recebe a política mais restrita, como se fosse IA**. O único passo que comprova um humano é o **PIN/senha** da aprovação.
3. Negar por padrão, em tudo: permissão, modo da ação (`desligado`) e acesso ao banco (RLS sem política).
4. Prévia real antes de qualquer escrita, e revalidação no momento de executar.
5. Idempotência: nenhum comando executa duas vezes.
6. "Concluído" só com a confirmação da API. Falha e parcial aparecem como falha e parcial.
7. Auditoria imutável, garantida pelo banco.

## 3. Componentes (backend, pasta `src/comandos/`)

| Arquivo | Papel |
|---|---|
| `catalogo.js` | Registro das ações: `id`, `versao`, `descricao`, `parametros` (esquema), `permissao`, `risco` (`leitura`/`interno`/`estoque`/`marketplace`/`financeiro`), `exigeAprovacao`, `escopo`, `politicaIA`; funções `validar`, `previa`, `executar`, `verificar` |
| `motor.js` | Máquina de estados, idempotência, `parametros_hash`/`previa_hash`, expiração, travas por alvo, limites, pausa geral, gravação dos eventos |
| `permissoes.js` | Matriz (negar por padrão), conjunto-base do administrador, política por origem |
| `aprovacao.js` | PIN: hash **scrypt** com sal, até 5 tentativas e bloqueio de 15 min; senha: reautenticação no Supabase Auth; o PIN nunca vai para log, evento ou resposta |
| `testemunha.js` | **Já implementado e testado** (`codigo/`): monta o recibo, envia por e-mail (Brevo) e push, roda a rotina diária e confere o banco contra os recibos recebidos |
| `sanitizar.js` | Limpa as respostas das APIs antes de gravar (sem token, cabeçalho, assinatura ou `access_token`) |
| `rotas.js` | Endpoints (item 6) |
| `acoes/leitura.js` | Consultas, reaproveitando `inteligencia/servico.js` (DRE, vendas, indicadores), alertas e estoque |
| `acoes/estoque.js` | `estoque.ajustar_sku` pelo serviço oficial do estoque, que já tem idempotência, fila e piloto |
| `pagina/central.html` | Página separada: catálogo, prévia, aprovação com PIN e histórico |

Variáveis novas: `COMANDOS_HABILITADO` (padrão `0`, a Central inteira desligada) e `COMANDOS_PREVIA_MINUTOS` (padrão `15`).

## 4. Máquina de estados

| De → Para | Quem dispara | Condição |
|---|---|---|
| — → `recebido` | `POST /api/comandos` | sessão válida; chave de idempotência nova |
| `recebido` → `recusado` | motor | sem permissão, ação desligada, pausa geral, parâmetros inválidos, limite |
| `recebido` → `validado` → `previa_pronta` | motor | prévia calculada com leitura real (zero escrita) |
| `previa_pronta` → `concluido` | motor | **somente risco `leitura`** (a consulta é a própria resposta) |
| `previa_pronta` → `aguardando_aprovacao` | motor | `exige_aprovacao` |
| `aguardando_aprovacao` → `aprovado` | `POST /:id/aprovar` | **humano** com permissão de aprovar + PIN/senha corretos + `previa_hash` igual + prévia dentro da validade |
| `previa_pronta`/`aprovado` → `executando` | `POST /:id/executar` | `previa_hash` igual; revalidação ok (se os dados mudaram: `expirado` e pede prévia nova) |
| `executando` → `concluido` / `parcial` / `falhou` | motor | conforme a confirmação real de cada item |
| antes de `executando` → `cancelado` / `expirado` | usuário / tempo | — |

**O banco reforça** (`41-…sql`, 2ª camada — vale mesmo se o backend tiver um erro ou for chamado direto):
- comando **nasce só** `recebido` (ou `recusado`, para registrar), sem aprovação, prévia, início ou fim; a data é do banco; o usuário tem de ser **ativo da mesma empresa**;
- `parametros_hash` e `previa_hash` são **calculados pelo banco** (sha256 do JSON);
- só as transições desta tabela; estado final nunca muda; prévia, validade e itens previstos congelam ao pedir aprovação; itens só entram antes disso;
- validar, concluir consulta e executar exigem **permissão do usuário para a ação** (nega por padrão) e usuário ainda ativo;
- executar exige: **sem pausa geral**, ação em **piloto** (todos os alvos na lista) ou **ativo** — `desligado` e `simulacao` nunca executam —, prévia dentro da validade e, se exigir aprovação, a prova;
- a prova de aprovação exige aprovador ativo da empresa **com a permissão `<domínio>.aprovar`**, mesma prévia em aprovação e não vencida, sem pausa e, no método PIN, PIN cadastrado e não bloqueado; aprovado_em/iniciado_em/concluido_em são do banco;
- pausa geral: nada avança (só cancelar/expirar/recusar e registrar o fim do que já estava executando); item não começa a executar; comando novo só nasce `recusado`;
- risco `financeiro` nunca chega a `aprovado`/`executando`/`concluido`/`parcial`;
- empresa, usuário, origem, ação, parâmetros, risco e chave do comando não mudam depois de criados.
- **O que o banco NÃO consegue garantir sozinho:** que a prévia foi recalculada com dados reais do marketplace logo antes de executar (revalidação) — isso é do motor do backend, ainda não implementado.

## 5. Idempotência
- `chave_idempotencia` é obrigatória (8 a 120 caracteres) e **única por empresa** (restrição no banco).
- Mesma chave + mesmo `parametros_hash` → devolve o comando existente (evento `duplicado`) e não cria outro.
- Mesma chave + parâmetros diferentes → **409** ("chave já usada para outro pedido").
- Cada item tem `referencia` única `cmd:<comando>:<n>`, repassada aos serviços que já são idempotentes (ex.: `estoque_movimentar`). Repetir a execução nunca duplica.
- `executar` em comando já `executando` ou finalizado → devolve o estado atual, sem executar de novo.

## 6. Endpoints (todos com sessão; a empresa vem SEMPRE da sessão)

| Método e caminho | Entrada | Saída / regras |
|---|---|---|
| `GET /api/comandos/catalogo` | — | Só as ações que **este usuário** pode pedir, com esquema, risco, se exige aprovação e o modo na empresa |
| `POST /api/comandos` | `acao`, `parametros`, `chave_idempotencia`, `texto_original?` | Cria, valida e gera prévia. **A origem é definida pelo backend** (um `origem` no corpo é ignorado e registrado como tentativa). Devolve `id`, `estado`, `previa`, `previa_hash` e `previa_expira_em` |
| `GET /api/comandos` · `/:id` · `/:id/itens` · `/:id/eventos` | filtros | Só da empresa da sessão; o usuário comum vê só os próprios comandos |
| `POST /api/comandos/:id/aprovar` | `previa_hash`, `pin` **ou** `senha` | Só humano com permissão `<ação>.aprovar`; tentativas limitadas; evento `aprovado` ou `aprovacao_negada` |
| `POST /api/comandos/:id/executar` | `previa_hash` | Revalida e executa; resposta com o resultado real por item |
| `POST /api/comandos/:id/cancelar` | — | Antes de `executando` |
| `PUT /api/comandos/pin` | `pin_novo` + `senha_atual` | Cadastra ou troca o PIN (exige a senha do usuário; a IA não digita senhas) |
| `GET/PUT /api/comandos/config` | modo/limites/piloto por ação; pausa geral | Só administrador da empresa |
| `GET/PUT /api/comandos/permissoes` | usuário, permissão, permitido | Só administrador; negar por padrão |

## 7. Permissões (negar por padrão)

| Permissão | Base do administrador | Funcionário (só se concedido) | Vendedor externo | IA pode pedir | Aprovação |
|---|---|---|---|---|---|
| `vendas.ler`, `estoque.ler`, `anuncios.ler`, `alertas.ler` | ✅ | se concedido | ❌ (segue com "meu desempenho") | ✅ | — |
| `financeiro.ler` (DRE, lucro, contas a pagar) | ✅ | ❌ por padrão | ❌ | ✅ | — |
| `alertas.gerir`, `memoria.gerir` | ✅ | se concedido | ❌ | ✅ | — |
| `compras.preparar` (rascunho) | ✅ | se concedido | ❌ | ✅ | — |
| `estoque.ajustar` | concedido explicitamente | se concedido | ❌ | ✅ | **sempre** |
| `estoque.aprovar` | concedido explicitamente | se concedido | ❌ | ❌ **nunca** | — |
| `precos.alterar` / `promocoes.gerir` | desligados nesta etapa | bloqueado | ❌ | — | sempre + margem mínima |
| pagamentos | **não existe ação** | — | — | ❌ | sempre humano, fora da Central |
| tokens / credenciais | **não existe ação** | — | — | ❌ | — |

Qualquer permissão `*.aprovar` **nunca** pode ser exercida por uma requisição que não traga PIN/senha válidos, e a API para IAs externas (fase futura) não tem rota de aprovação.

## 8. Aprovação humana (por que a IA não consegue aprovar)
- O Claude opera o navegador **com a sessão do usuário**. Por isso, botão sozinho não basta.
- A aprovação exige **PIN** (hash scrypt no banco) ou **senha** (reautenticação no Supabase). O Claude não digita senhas nem PINs, e o TMP10 não os mostra em lugar nenhum.
- Cadastrar ou trocar o PIN exige a senha atual. O PIN é bloqueado por 15 min depois de 5 erros, e cada erro gera um evento `aprovacao_negada`.
- A tela de aprovação mostra empresa, conta, operação, antes → depois, quantidade de itens e validade. O backend confere o `previa_hash`, para que a aprovação valha **exatamente** para o que foi mostrado.
- **Quem confere o PIN é o backend.** O banco não sabe o PIN. O que o banco garante é que, **sem a prova gravada pelo backend**, nada avança. A prova é uma linha em `comandos_aprovacoes` com aprovador, método e `previa_hash`, gravada só depois de conferir o PIN/senha do **usuário autenticado** e a permissão `*.aprovar`. O banco ainda exige:
  - aprovador **ativo da mesma empresa**;
  - prova para a **mesma prévia** que está em aprovação;
  - prova **inalterável**;
  - prévia e aprovador que não mudam depois de aprovado.

  Um aprovador inventado (UUID qualquer) ou de outra empresa é recusado (cenários T08–T12).
- A prova de aprovação **não pode ser alterada nem apagada**. O backend só tem SELECT/INSERT nessa tabela (T29), e gatilhos recusam DELETE/TRUNCATE até para o dono, enquanto ligados (T30).

## 9. Auditoria — o que é garantido e o que NÃO é
`comandos_eventos` registra os eventos `criado`, `duplicado`, `validado`, `recusado`, `previa`, `aprovacao_pedida`, `aprovado`, `aprovacao_negada`, `executando`, `item_concluido`, `item_falhou`, `concluido`, `parcial`, `falhou`, `cancelado`, `expirado` e `pausa`. Cada um traz usuário, origem e dados (sem segredos).

| Camada | O que faz | Detecta / impede | NÃO detecta sozinha |
|---|---|---|---|
| Permissões | o navegador não tem acesso; o backend só tem SELECT/INSERT em eventos, provas e recibos | alteração pelo ERP, pelo Claude, por funcionário ou pelo backend (T23, T29, T32) | — |
| Gatilhos | recusam UPDATE, DELETE e TRUNCATE, até para o dono, **enquanto ligados** | comandos normais (T30) | o dono pode **desligar os gatilhos** |
| Cadeia de hash (`43`) | cada evento leva o hash do anterior (sha256, por empresa; data em texto UTC fixo, sem depender do fuso — T38) | evento **alterado** (T27) ou removido **do meio** (T28) | remoção do **fim** da cadeia ou da cadeia **inteira** (a cadeia que sobra continua coerente) |
| Recibos no banco (`comandos_recibos` + `43`) | fotografia diária do fim da cadeia, encadeada | remoção do fim **coberto por recibo** (T34) e da cadeia inteira (T35) | eventos criados **depois do último recibo** (T33, janela de até 1 dia); dono que apaga ou refaz os recibos também (T36, T37) |
| **Testemunha externa** (`testemunha.js`) | o recibo é **enviado por e-mail (Brevo) e push** e a conferência compara o banco com os recibos **recebidos** | recibo apagado ou substituído no banco, fim ou cadeia inteira apagados, cadeia recalculada, e-mail editado ou faltando (T-EXT-2 a 6) | eventos da janela depois do último recibo enviado; e-mails que a própria pessoa apagar |

**Em resumo:** a auditoria **não é imutável para o dono do banco**. Ela é inalterável pelo sistema e pelo navegador, e **toda adulteração é detectável** até o último recibo enviado. A janela sem proteção externa é o período desde o último recibo (diário; pode ser reduzido a cada hora).

**Uso da testemunha:**
- **Fila persistente (SQL 44, revisão consolidada):** o recibo nasce junto com a sua fila de envio (um por canal). Falhou → fica `pendente` e é reenviado **o mesmo recibo** (espera 1, 2, 4… min até 6 h). Processo caiu no meio → a reserva vence e outra instância reenvia. Duas instâncias nunca enviam o mesmo envio. **Enquanto um recibo não sair, nenhum recibo novo é emitido** (um não esconde o outro). O backend não grava direto na fila e não emite recibo "solto": só pelas funções do banco.
- **"Aceito" ≠ "confirmado":** `aceito` = a API do e-mail/push aceitou; `confirmado` = alguém colou o e-mail **recebido** em `POST /api/seguranca/testemunha/confirmar` e o hash bateu com o banco (confirmações são só-inclusão). Divergência → 409 + alerta crítico.
- **Alertas (a cada hora):** recibo sem sair após 3 tentativas, recibo sem aceite há 26 h, nenhum aceite em 26 h, lacuna na numeração.
- **No backend:** `src/comandos/integracaoTestemunha.js`, ligado por `TESTEMUNHA_HABILITADA=1` (desligado = servidor idêntico à Etapa 0). Rotinas: 06:10 emitir, a cada 5 min a fila, a cada hora a situação, e 10 s depois de subir (recuperação após reinício).
- Nenhum segredo em e-mail, push, log ou resposta: o erro da Brevo é reescrito sem a configuração da requisição e limpo de chaves (no backend e de novo no banco).
- Configuração: `TESTEMUNHA_HABILITADA`, `TESTEMUNHA_CANAIS`, `BREVO_API_KEY`, `TESTEMUNHA_EMAIL_DE` e `TESTEMUNHA_EMAIL_PARA`.

## 10. Primeiro catálogo
1. **Leitura:** `vendas.resumo`, `vendas.listar`, `financeiro.dre`, `produtos.prejuizo`, `estoque.consultar`, `anuncios.parados`, `alertas.listar`, `contas_pagar.listar`.
2. **Escrita interna:** `alertas.resolver`, `memoria.anotar`, `compras.preparar_rascunho`.
3. **Escrita controlada com aprovação:** `estoque.ajustar_sku` (1 SKU, modo piloto, conta piloto).
4. **Cadastradas e desligadas:** `perguntas.responder`, `precos.alterar`, `promocoes.participar`.

## 11. Arquivos da implementação (quando aprovada)
- **SQL:** `40` (pré), `41` (+ reverter), `42` (pós), `43` (verificar auditoria), `44` (fila da testemunha, + reverter), `45` (pós do 44) — prontos e testados em PostgreSQL local (60 cenários conferidos automaticamente, idempotência com 2 sessões simultâneas, instalação 2×, reversão completa sem sobras).
- **Testemunha:** `testemunha.js` + `integracaoTestemunha.js` — prontos, **integrados ao backend** (desligados por padrão) e testados: 8 testes de unidade + 11 de recuperação em PostgreSQL real + 4 no servidor inteiro.
- **Backend da Central (motor, rotas, PIN, página): NÃO implementado** — aguarda a aprovação deste desenho. As regras de fluxo, permissão, pausa e modo já estão garantidas no banco (2ª camada), mas a 1ª camada (backend) ainda não existe.
- **Testes:** `test/comandos-*.test.js` (ver o plano de testes).
- **Página:** `src/comandos/pagina/central.html`, servida pelo backend.
