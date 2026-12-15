# TMP10 — Central de Promoções (Mercado Livre) — entrega de 15/12/2026

Base: GitHub `Tarcisiomp/tmp10-backend-v2`, branch `main`, commit `d8af793`.
Nada foi publicado, nenhum SQL foi executado no Supabase e nenhuma variável foi alterada.

## 1. Situação, sem arredondar

| Parte | Situação |
|---|---|
| Pesquisa, filtros (7) e espelho de anúncios pela API oficial | **Pronto e testado** com o ML simulado |
| Seleção em massa no servidor (sem limite de 100) | **Pronto e testado** (1.200 anúncios, várias páginas) |
| Desconto geral e individual, com confirmação antes de substituir ajustes | **Pronto e testado** |
| Lucro líquido por anúncio (custos, comissão, taxas, frete, embalagem, impostos) | **Pronto e testado**, mesmas regras de custo do DRE |
| Alerta de prejuízo na linha, correção no próprio campo, autorização com frase | **Pronto e testado** (inclusive no navegador) |
| ATIVAR → lote revalidado → Central de Comandos (PIN de outra pessoa + Testemunha) | **Pronto e testado — termina em SIMULAÇÃO** (regra atual da Central) |
| Envio real ao ML em lotes, com retomada e sem duplicar | **Executor pronto e testado com o ML simulado; NÃO ligado a nenhuma rota** |
| Histórico (quem criou, quem aprovou, quando, totais) | **Pronto e testado** |
| Campanhas do ML (consulta) | **Pronto** (só leitura) |
| Adesão a campanhas do ML (DEAL etc.) | **Não implementado** |
| Lucro previsto × realizado | **Não implementado** |
| Shopee | **Só preparada**: as contas aparecem como "não suportada ainda" e as rotas respondem 501 |
| Menu PROMOÇÕES no ERP (entre Estoque e Ranking) | **Pendente**: o fonte do ERP não foi localizado |

## 2. Arquivos

**Novos**
- `src/promocoes/calculo.js`: cálculo do lucro líquido.
- `src/promocoes/classificar.js`: separa sem promoção, desconto próprio, campanha, benefício pago pelo ML, compartilhado, convite e encerrada.
- `src/promocoes/mercadoLivre.js`: chamadas ao ML, só recursos oficiais, com espera e nova tentativa em 429/5xx.
- `src/promocoes/servico.js`: espelho, pesquisa, seleção, descontos e lotes.
- `src/promocoes/execucao.js`: executor de envio real (desligado).
- `src/promocoes/rotas.js`: rotas `/api/promocoes/*` e a página `/promocoes`.
- `src/promocoes/pagina.js`: a tela.
- `docs/sql/50-pre-teste-somente-leitura.sql`, `docs/sql/50-central-promocoes.sql`, `docs/sql/50-central-promocoes-reverter.sql`.
- `docs/sql/testes-promocoes/` (esquema simulado + ciclo do SQL 50).
- `test/promocoes.test.js` (16 testes).

**Alterados (só acréscimos)**
- `src/comandos/catalogo.js`: +1 ação, `promocoes.ativar`, com risco "marketplace", aprovação por PIN e `execucaoReal: false`. Nenhuma ação existente mudou.
- `test/helpers.js`: o banco simulado entende pesquisa de texto e paginação **só nas tabelas `promocoes_*`**.
- `server.js`: **+7 linhas no fim**, antes do `module.exports`. Ver o arquivo `server.js-TRECHO-A-ACRESCENTAR.diff`. O `server.js` **não** vai no ZIP.

## 3. Banco (SQL 50 — NÃO executado)
Cria 6 tabelas `promocoes_*` com RLS ligado e **sem nenhum acesso do navegador**. O banco também confere:
- a conta pertence à empresa da linha;
- só existe um lote ativo por conta;
- depois de preparado, o lote fica congelado;
- um item com prejuízo só entra no lote com autorização registrada.

Não altera nem apaga nada existente. Exige que o SQL 41 (Central de Comandos) já esteja aplicado.

**Ordem:** 1) rodar o pré-teste e mandar o resultado; 2) com a sua autorização, rodar o 50. Para desfazer, use o reverter.

**Ciclo em PostgreSQL 16 local: 28/28 OK.** Cobre:
- pré-teste;
- aplicação;
- regras do banco;
- segunda execução, que aborta sem mudar nada;
- reverter, que volta ao estado idêntico;
- reaplicação;
- aborto quando falta o SQL 41.

## 4. Rotas (todas exigem sessão, empresa da sessão, empresa piloto e papel admin/funcionário)
| Método | Rota | Para quê |
|---|---|---|
| GET | `/promocoes` | Tela (sem dados no HTML). |
| GET | `/api/promocoes/contas` | Contas da empresa. A Shopee aparece como não suportada. |
| POST, GET | `/api/promocoes/contas/:conta/sincronizar`, `…/sincronizacao` | Atualizar pelo ML e ver o andamento. |
| GET | `/api/promocoes/contas/:conta/anuncios` | Pesquisa paginada com filtros. |
| POST | `/api/promocoes/contas/:conta/selecao` | Seleção: adicionar ou remover por lista ou por filtro, ou limpar. |
| PUT | `/api/promocoes/contas/:conta/rascunho` | Desconto geral, período e margem mínima. |
| PUT | `/api/promocoes/contas/:conta/anuncios/:item` | Desconto individual e autorização de prejuízo. |
| POST | `/api/promocoes/contas/:conta/calcular` | Lucro dos anúncios da página. |
| GET | `/api/promocoes/contas/:conta/campanhas`, `…/historico` | Campanhas (leitura) e histórico. |
| POST | `/api/promocoes/contas/:conta/lotes` | ATIVAR, passo 1: congela e revalida no ML. |
| POST | `/api/promocoes/lotes/:lote/enviar` | ATIVAR, passo 2: cria o pedido `promocoes.ativar` na Central. |
| GET, POST | `/api/promocoes/lotes/:lote`, `…/itens`, `…/cancelar` | Painel de andamento, itens e cancelamento. |

## 5. Recursos do Mercado Livre usados (todos da documentação oficial)
`/users/{id}/items/search?search_type=scan`, `/items/bulk`, `/seller-promotions/items/{id}`, `/seller-promotions/users/{id}`,
`/seller-promotions/promotions/{id}/items`, `/sites/MLB/listing_prices`, `/users/{id}/shipping_options/free`.

O envio é `POST /seller-promotions/items/{id}` com `PRICE_DISCOUNT` (deal_price, start_date, finish_date). Ele **não** é chamado por nenhuma rota.

O token vem do `getToken` e do cofre que já existem. Ele nunca aparece em resposta nem em log, e isso foi testado.

## 6. Testes e resultados
- **Suíte completa: 362/362** (346 existentes + 16 novos).
- Testes 1 a 9 da especificação: estão em `RESULTADO-testes-promocoes.txt`.
  - Teste 7: ATIVAR → lote → Central → aprovação por outra pessoa com PIN → **SIMULADO**. Nenhum envio ao ML e nenhum PUT.
  - Testes 7b e 8: o executor real com ML simulado:
    - ativa e grava a resposta;
    - a recusa "preço não crível" isola só aquele anúncio;
    - um 502 depois de o ML ter aplicado não duplica, porque o executor confere antes de reenviar;
    - a retomada não reenvia nada.
- **Tela no Chrome** (imagens `tela-*.png`):
  - login;
  - lista com lucro e margem por linha;
  - alerta de prejuízo;
  - correção no campo: 10% → 2% recalculou de R$ -34,70 para R$ -28,14;
  - versão de celular.

  Essa conferência achou e corrigiu um defeito: a camada da janela de confirmação bloqueava os cliques.
- **Não testado contra o Mercado Livre real.** Os Testes 5 e 7, em versão real (comissão no preço novo e ativação de verdade), dependem da sua autorização com um anúncio de teste da conta TARCISIOMORAISPEREIRA.

## 7. Variáveis (novas; nada foi mudado)
- `PROMOCOES_HABILITADO=1`: liga a Central de Promoções. O padrão é desligada. Só ligar depois do SQL 50.
- `PROMOCOES_PAUSA_MS`: pausa entre chamadas ao ML. Opcional; o padrão é 150.
- As empresas liberadas são as mesmas de `COMANDOS_EMPRESAS_PILOTO`.
- Precisa de `COMANDOS_HABILITADO=1`: sem a Central, não há aprovação.

## 8. O que depende de você
1. **Fonte do ERP**, para pôr o menu PROMOÇÕES entre Estoque e Ranking. Até lá, a tela abre em `…railway.app/promocoes`.
2. Rodar o **pré-teste do SQL 50** e me mandar o resultado. Depois, autorizar o SQL 50.
3. Publicar o pacote e ligar `PROMOCOES_HABILITADO=1`.
4. Na Central de Comandos (com PIN), dar `promocoes.ativar` a quem pede e `promocoes.aprovar` a quem aprova (outra pessoa).
5. **Execução real**: autorizar uma etapa própria para ligar o envio real na Central. Começa por 1 anúncio de teste e só depois em massa.
6. Shopee: concluir a autorização da loja. Só depois disso entra a integração de descontos da Shopee.

## 9. Publicação no GitHub (`Tarcisiomp/tmp10-backend-v2`, `main`)
1. Extraia o ZIP e envie **o conteúdo** com Add file → Upload files: as pastas `src`, `test`, `docs` e `TMP10-Promocoes`. Mantenha a estrutura.
2. **Não substitua o `server.js`.** No GitHub, abra o `server.js`, clique no lápis e cole as 7 linhas do arquivo `.diff` (as que começam com `+`, sem o `+`). Elas entram logo antes da linha `// Exportado só para os testes automáticos`.
3. A Railway publica sozinha. Com `PROMOCOES_HABILITADO` ausente, a função fica desligada e nada muda no funcionamento atual.
