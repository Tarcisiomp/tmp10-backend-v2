// Estoque Central TMP10 — serviço único (migração 21).
//
// REGRAS
//   • O TMP10 é a fonte oficial. O estoque só muda por estoque_movimentar (banco): trava a linha do produto,
//     grava o movimento e usa uma chave de idempotência (a mesma venda/cancelamento/ajuste nunca aplica duas vezes).
//   • Toda mudança aplicada coloca na fila TODOS os anúncios vinculados ao SKU (ML e Shopee). A fila junta
//     alterações seguidas: vai um envio por anúncio, sempre com o número ATUAL do TMP10 (absoluto, nunca "tira 1").
//   • O número que o ML/Shopee mostra NUNCA vira movimento sozinho. Diferença vira divergência (uma por anúncio);
//     NENHUMA ação transforma o número da plataforma em estoque: "aceitar o número da plataforma" foi DESATIVADO
//     (regra definitiva: o estoque central do TMP10 é a única fonte da quantidade física). Por isso não existe loop TMP10 → ML → TMP10.
//   • Envio real só se: ESTOQUE_ENVIO_HABILITADO=1 no Railway E a empresa estiver em 'ativo', ou em 'piloto' com o
//     SKU na lista do piloto. Fora disso tudo roda em SIMULAÇÃO (calcula, registra, não envia).
//   • Full (ML) e FBS (Shopee) nunca recebem envio; anúncio de outra conta/empresa nunca recebe envio.
//     Full do ML = vendas Full no histórico OU anúncio com inventory_id (lido ao vivo antes de cada envio — migração 27).
//   • O saldo FULL (armazém do ML) é outro saldo: nunca vira estoque normal, nunca é somado, nunca é comparado com o TMP10.

const crypto = require('crypto')
const { ErroPlataforma, resumir } = require('./plataformas')

const ESPERAS = [60, 300, 900, 3600, 10800]   // segundos entre tentativas (1 min, 5 min, 15 min, 1 h, 3 h)
const MAX_TENTATIVAS = 6
const LIMITE_LOOP = { envios: 10, minutos: 10 } // mais que isso no mesmo anúncio = pausa ("pausado_loop")
const ROTULO = { mercadolivre: 'Mercado Livre', shopee: 'Shopee' }
const ehShopee = (conta) => conta.platform === 'shopee'
const tentarJson = (t) => { try { return JSON.parse(t) } catch { return t } }

// Diagnóstico de cada chamada de envio à Shopee (gravado em estoque_sync_log.resposta como JSON; SEM credenciais).
// classificacao: sucesso | erro_negocio (HTTP 200 com "error"/failure_list) | reserva_promocao | erro_comunicacao | erro_autenticacao
const CLASSIFICACAO = { negocio: 'erro_negocio', comunicacao: 'erro_comunicacao', autenticacao: 'erro_autenticacao', reserva_promocao: 'reserva_promocao' }
const ROTULO_CLASSE = { erro_negocio: 'Erro de negócio da Shopee (HTTP 200 com recusa)', erro_comunicacao: 'Falha de comunicação com a Shopee',
  erro_autenticacao: 'Falha de autenticação/permissão na Shopee', reserva_promocao: 'Reserva de promoção da Shopee' }
function registroShopee(item, conta, alvo, { classificacao, http = null, dados = null, requisicao = null, extra = {} }) {
  const d = dados && typeof dados === 'object' ? dados : {}
  const r = d.response && typeof d.response === 'object' ? d.response : {}
  return JSON.stringify({ classificacao, quando: new Date().toISOString(), loja: conta ? conta.nickname : null, shop_id: item.conta_ref,
    item_id: item.anuncio_id, model_id: item.variacao_id || null, quantidade: alvo, http_status: http,
    request_id: d.request_id ?? null, error: d.error ?? null, message: d.message ?? null,
    failure_list: Array.isArray(r.failure_list) ? r.failure_list.map((f) => ({ model_id: f && f.model_id !== undefined ? f.model_id : null, failed_reason: f && (f.failed_reason ?? f.fail_reason ?? null) })) : [],
    success_list: Array.isArray(r.success_list) ? r.success_list : [], ...extra, requisicao, resposta: dados })
}
const mensagemReserva = (reserva, alvo, quando) => `RESERVA DA SHOPEE: a Shopee tem ${reserva} unidade(s) em estoque reservado para promoção e só aceita estoque maior ou igual a isso; o TMP10 tem ${alvo}. ` +
  `${quando}. O TMP10 NÃO aumenta o número. A Shopee continua com o estoque antigo — risco de vender sem ter: reduza a reserva ou tire a variação da promoção ` +
  `(Central do Vendedor → Marketing) e depois use "Tentar 1 vez". Veja "Diagnóstico Shopee".`
const { criarAjusteMassa } = require('./ajusteMassa')
const { criarGrupos } = require('./grupos')
const { criarAgrupamento } = require('./agrupamento')
const { criarFull } = require('./full')
const { criarDiagnostico } = require('./diagnostico')
const { criarRevisao } = require('./revisao')
// 08/12/2026: 999 ou mais = quantidade suspeita (número de preenchimento), a menos que uma pessoa a tenha definido
const LIMITE_SUSPEITO = 999
const ORIGENS_DEFINIDAS_POR_PESSOA = ['ajuste_manual', 'revisao_contagem', 'cadastro_estoque_inicial']
const { criarAtivacao } = require('./ativacao')
const { criarSincronizacaoTotal } = require('./sincronizacaoTotal')
const { criarProblemas } = require('./problemas')
const { criarComposicao } = require('./composicao')
const { criarGestaoComposicao } = require('./gestaoComposicao')
const inteiro = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)))

// lista de SKUs: igual, ou começo do SKU quando termina com "*" (o começo precisa ter 4 letras ou mais: "*" sozinho nunca libera tudo)
const skuNaLista = (lista, sku) => lista.some((p) => (p.endsWith('*') ? p.length > 4 && String(sku).startsWith(p.slice(0, -1)) : String(sku) === p))

function criarServicoEstoque({ sb, ml, shopee, log = console.log, envioHabilitado = () => false, permitirSandbox = false,
  // 08/12/2026: a Shopee só recebe envio REAL com ESTOQUE_SHOPEE_ENVIO_HABILITADO=1 (liga depois que o app for aprovado e as
  // credenciais de produção estiverem no Railway). Desligada: os anúncios da Shopee ficam em SIMULAÇÃO, mesmo no modo ATIVO.
  envioShopeeHabilitado = () => process.env.ESTOQUE_SHOPEE_ENVIO_HABILITADO === '1',
  // 28/12/2026: com a chave geral DESLIGADA, só estes SKUs têm envio real à Shopee (lista por vírgula; "*" no fim = começa com).
  // Começou pela bolsa de praia, que tem 1 peça por cor em várias contas. ESTOQUE_SHOPEE_SOMENTE=nenhum desliga.
  shopeeSomente = () => String(process.env.ESTOQUE_SHOPEE_SOMENTE || 'BOLSA-PRAIA-*').split(',').map((x) => x.trim()).filter(Boolean),
  opcoesSincronizacaoTotal = null,   // só testes (tempo de pausa/espera)
  agendar = true, esperaEntreEnviosMs = 300, limiteAjusteMassa = 999 }) {
  const dormir = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

  async function q(promessa, contexto) {
    const r = await promessa
    if (r && r.error) throw new Error(`${contexto}: ${r.error.message || r.error}`)
    return r ? r.data : null
  }
  async function rpc(nome, args) { return q(sb.rpc(nome, args), `rpc ${nome}`) }
  const grupos = criarGrupos({ sb, log })   // agrupamento manual de anúncios (migração 26)
  const composicao = criarComposicao({ sb, log })   // vínculo por variação do ML e kits (migração 31) — 11/12/2026
  const escLike = (t) => String(t).replace(/[\\%_]/g, (m) => '\\' + m)
  const itensDoPedido = (items) => { if (Array.isArray(items)) return items; if (typeof items === 'string') { try { const x = JSON.parse(items); return Array.isArray(x) ? x : [] } catch (e) { return [] } } return [] }
  const erroAgrupado = (sku, principal) => Object.assign(new Error(`O SKU ${sku} está agrupado no produto principal ${principal}: o estoque oficial é o do principal. Ajuste pelo produto ${principal}.`), { status: 409, principal })

  // ── Movimentação oficial ─────────────────────────────────────────────────────────────────────────────
  // REGRA 07/12/2026: o estoque central é a fonte oficial — todo movimento aplicado põe os anúncios vinculados na fila de
  // sincronização (vendas, cancelamentos, ajuste manual, contagem, estoque inicial, agrupamento). O envio REAL continua só
  // com as travas (ESTOQUE_ENVIO_HABILITADO=1 + modo ativo/PILOTO). enfileirar=false fica só para uso interno excepcional.
  async function movimentar({ empresaId, sku, tipo, quantidade, origem, motivo = null, referencia = null, usuarioId = null, processo = null, esperado = null, enfileirar = true }) {
    const r = await rpc('estoque_movimentar', {
      p_empresa: empresaId, p_sku: String(sku), p_tipo: tipo, p_quantidade: quantidade, p_origem: origem,
      p_motivo: motivo, p_referencia: referencia, p_usuario: usuarioId, p_processo: processo, p_esperado: esperado
    })
    if (r && r.aplicado && !r.duplicado) {
      if (r.negativo) log(`⚠️ [ESTOQUE] ${sku} ficou NEGATIVO (${r.novo}) — empresa ${empresaId}, origem ${origem}. O marketplace recebe 0.`)
      if (enfileirar) {
        await enfileirarSku(empresaId, String(sku), motivo || origem, r.movimento_id)
        agendarProcessamento()
      }
    } else if (r && !r.aplicado && !r.duplicado && r.erro && r.erro !== 'estoque_mudou') {
      log(`⚠️ [ESTOQUE] movimento NÃO aplicado (${r.erro}) — ${sku}, empresa ${empresaId}, origem ${origem}, ref ${referencia}`)
    }
    return r
  }

  // Venda nova (ML ou Shopee): baixa cada SKU uma única vez por pedido
  // Venda nova (ML ou Shopee): baixa cada SKU uma única vez por pedido. Anúncio AGRUPADO → baixa o produto PRINCIPAL
  // (a referência continua venda:{plataforma}:{pedido}:{SKU original} — reprocessar/webhook repetido nunca duplica).
  // Se o pedido não bate com o agrupamento, NÃO baixa estoque de produto nenhum: grava uma PENDÊNCIA para análise manual.
  async function registrarVenda({ empresaId, plataforma, pedidoId, itens, processo = 'sincronizacao-pedidos' }) {
    if (!empresaId) { log(`⚠️ [ESTOQUE] venda ${plataforma} ${pedidoId} sem empresa — estoque NÃO baixado`); return [] }
    const g = await grupos.carregar(empresaId)
    const comp = await composicao.carregar(empresaId)
    const porSku = new Map()   // SKU original → { alvo, qtd, pendencia }
    for (const it of (itens || [])) {
      const sku = it && it.sku ? String(it.sku).trim() : ''
      if (!sku) continue
      const qtd = inteiro(it.qty) > 0 ? inteiro(it.qty) : 1
      const r = g.resolverVenda(plataforma, it)
      const atual = porSku.get(sku)
      if (!atual) { porSku.set(sku, { alvo: r.sku || null, qtd, pendencia: r.pendencia || null }); continue }
      atual.qtd += qtd
      if (!atual.pendencia && (r.pendencia || (r.sku || null) !== atual.alvo)) atual.pendencia = r.pendencia || `o SKU "${sku}" aparece no mesmo pedido em anúncios de produtos principais diferentes`
    }
    const resultados = []
    for (const [sku, { alvo, qtd, pendencia }] of porSku) {
      const referencia = `venda:${plataforma}:${pedidoId}:${sku}`
      try {
        if (pendencia) { resultados.push({ sku, ...(await registrarPendenciaVenda({ empresaId, plataforma, pedidoId, sku, qtd, motivo: pendencia, referencia, processo })) }); continue }
        // 11/12/2026 — KIT: baixa N unidades de CADA componente (no principal, se o componente estiver agrupado). Uma referência por
        // componente (venda:{plataforma}:{pedido}:{kit}>{componente}) — repetir o pedido nunca baixa de novo.
        if (alvo === sku && comp.ehKit(sku)) {
          const partes = []
          for (const c of comp.componentes(sku)) {
            const alvoC = g.principalDe(c.componente) || c.componente
            const r = await movimentar({ empresaId, sku: alvoC, tipo: 'saida', quantidade: qtd * c.quantidade, origem: `venda_${plataforma}`,
              motivo: `Venda ${ROTULO[plataforma] || plataforma} ${pedidoId} — kit ${sku} (${qtd} × ${c.quantidade} ${c.componente})`, referencia: `${referencia}>${c.componente}`, processo })
            partes.push({ componente: alvoC, quantidade: qtd * c.quantidade, aplicado: !!(r && r.aplicado), duplicado: !!(r && r.duplicado), erro: r && r.erro ? r.erro : null })
          }
          resultados.push({ sku, kit: true, componentes: partes, ok: partes.every((x) => x.aplicado) })
          continue
        }
        resultados.push({ sku, ...(alvo !== sku ? { principal: alvo } : {}), ...(await movimentar({
          empresaId, sku: alvo, tipo: 'saida', quantidade: qtd, origem: `venda_${plataforma}`,
          motivo: alvo !== sku ? `Venda ${ROTULO[plataforma] || plataforma} ${pedidoId} (anúncio agrupado — SKU original ${sku})` : `Venda ${ROTULO[plataforma] || plataforma} ${pedidoId}`,
          referencia, processo
        })) })
      } catch (e) {
        log(`❌ [ESTOQUE] falha ao baixar ${sku} da venda ${plataforma} ${pedidoId}: ${e.message}`)
        resultados.push({ sku, ok: false, erro: e.message })
      }
    }
    return resultados
  }

  // Pendência de venda (não baixa nada): movimento NÃO aplicado com a MESMA referência da venda — reprocessar não duplica
  // e a venda nunca é baixada de outro produto por engano. Aparece em "vendas sem baixa" para análise manual.
  async function registrarPendenciaVenda({ empresaId, plataforma, pedidoId, sku, qtd, motivo, referencia, processo }) {
    const r = await sb.from('estoque_movimentos').insert({ empresa_id: empresaId, sku, tipo: 'registro', quantidade: 0, origem: `venda_${plataforma}`,
      motivo: `Venda ${ROTULO[plataforma] || plataforma} ${pedidoId} (${qtd} un.) — PENDENTE: ${motivo}`.slice(0, 500), referencia, aplicado: false,
      observacao: 'pendencia_agrupamento', processo })
    if (r.error && r.error.code === '23505') return { ok: false, aplicado: false, duplicado: true, pendencia: true, erro: 'pendencia_agrupamento' }
    if (r.error) throw new Error(`pendência da venda: ${r.error.message}`)
    log(`⚠️ [ESTOQUE] venda ${plataforma} ${pedidoId}: SKU ${sku} (${qtd} un.) NÃO baixado — ${motivo}. Pendência registrada para análise manual.`)
    return { ok: false, aplicado: false, duplicado: false, pendencia: true, erro: 'pendencia_agrupamento', motivo }
  }

  // Cancelamento: devolve SOMENTE o que a venda baixou pelo fluxo oficial (venda Full, ou anterior ao estoque central, não)
  async function registrarCancelamento({ empresaId, plataforma, pedidoId, processo = 'cancelamento' }) {
    if (!empresaId) return []
    const pedido = await q(sb.from('ml_orders').select('items').eq('empresa_id', empresaId).eq('ml_order_id', String(pedidoId)).maybeSingle(), 'pedido do cancelamento')
    const skus = [...new Set(itensDoPedido(pedido && pedido.items).map((i) => (i && i.sku ? String(i.sku).trim() : '')).filter(Boolean))]
    const resultados = []
    for (const sku of skus) {
      const venda = await q(sb.from('estoque_movimentos').select('sku, quantidade, aplicado').eq('empresa_id', empresaId).eq('referencia', `venda:${plataforma}:${pedidoId}:${sku}`).maybeSingle(), 'movimento da venda')
      // 11/12/2026 — venda de KIT: devolve cada componente que a venda REALMENTE baixou (pelas referências da venda; vale mesmo que
      // a composição do kit tenha mudado depois). Uma devolução por componente, idempotente.
      if (!venda) {
        const partes = await q(sb.from('estoque_movimentos').select('sku, quantidade, aplicado, referencia').eq('empresa_id', empresaId)
          .like('referencia', `${escLike(`venda:${plataforma}:${pedidoId}:${sku}`)}>%`), 'movimentos do kit')
        const baixadas = (partes || []).filter((x) => x.aplicado && x.quantidade < 0)
        if (baixadas.length) {
          const devolvidos = []
          for (const x of baixadas) {
            const compOriginal = String(x.referencia).split('>').pop()
            const r = await movimentar({ empresaId, sku: x.sku, tipo: 'entrada', quantidade: -x.quantidade, origem: `cancelamento_${plataforma}`,
              motivo: `Cancelamento ${ROTULO[plataforma] || plataforma} ${pedidoId} — kit ${sku}`, referencia: `cancelamento:${plataforma}:${pedidoId}:${sku}>${compOriginal}`, processo })
            devolvidos.push({ componente: x.sku, quantidade: -x.quantidade, devolvido: !!(r && r.aplicado && !r.duplicado), duplicado: !!(r && r.duplicado) })
          }
          resultados.push({ sku, kit: true, componentes: devolvidos, devolvido: devolvidos.some((d) => d.devolvido), duplicado: devolvidos.every((d) => d.duplicado) })
          continue
        }
      }
      if (!venda || !venda.aplicado || !(venda.quantidade < 0)) { resultados.push({ sku, devolvido: false, motivo: 'venda não baixou estoque pelo fluxo oficial' }); continue }
      // devolve ao produto que a venda REALMENTE baixou (o principal, se o anúncio estava agrupado — mesmo que o grupo
      // tenha sido desfeito depois); a referência continua a do SKU original (idempotente)
      const r = await movimentar({
        empresaId, sku: venda.sku || sku, tipo: 'entrada', quantidade: -venda.quantidade, origem: `cancelamento_${plataforma}`,
        motivo: `Cancelamento ${ROTULO[plataforma] || plataforma} ${pedidoId}`, referencia: `cancelamento:${plataforma}:${pedidoId}:${sku}`, processo
      })
      resultados.push({ sku, ...(venda.sku && venda.sku !== sku ? { principal: venda.sku } : {}), devolvido: !!(r && r.aplicado && !r.duplicado), duplicado: !!(r && r.duplicado), novo: r && r.novo })
    }
    return resultados
  }

  // Ajuste manual no TMP10 (tela): "fica com N", só se o estoque ainda for o que estava na tela
  async function ajustar({ empresaId, sku, novoEstoque, estoqueEsperado, motivo, usuarioId, idOperacao }) {
    const novo = inteiro(novoEstoque)
    if (novo === null || novo < 0 || novo > 1000000) throw Object.assign(new Error('Informe um estoque entre 0 e 1.000.000.'), { status: 400 })
    if (!sku || String(sku).length > 120) throw Object.assign(new Error('SKU inválido.'), { status: 400 })
    const esperado = estoqueEsperado === null || estoqueEsperado === undefined || estoqueEsperado === '' ? null : inteiro(estoqueEsperado)
    const op = /^[A-Za-z0-9_-]{8,64}$/.test(String(idOperacao || '')) ? String(idOperacao) : crypto.randomUUID()
    const principal = (await grupos.carregar(empresaId)).principalDe(String(sku))
    if (principal) throw erroAgrupado(sku, principal)   // saldo do SKU agrupado fica CONGELADO
    const r = await movimentar({
      empresaId, sku: String(sku), tipo: 'definir', quantidade: novo, origem: 'ajuste_manual',
      motivo: String(motivo || 'Ajuste manual no TMP10').slice(0, 200), referencia: `ajuste:${op}`, usuarioId, processo: 'erp', esperado
    })
    if (r && r.erro === 'estoque_mudou') throw Object.assign(new Error(`O estoque deste produto mudou para ${r.anterior} enquanto você editava. Confira e salve de novo.`), { status: 409, atual: r.anterior })
    if (r && r.erro === 'produto_inexistente') throw Object.assign(new Error('Produto não encontrado nesta empresa.'), { status: 404 })
    if (r && r.erro === 'sku_duplicado') throw Object.assign(new Error('Há mais de um produto com este SKU. Corrija o cadastro antes de ajustar.'), { status: 409 })
    return r
  }

  // Estoque INICIAL de um produto recém-cadastrado (produto sem estoque oficial → número contado/digitado), pela função
  // oficial: 1 movimento auditado (usuário, motivo, referência única). 07/12/2026: como toda alteração manual, põe os anúncios
  // vinculados na fila de sincronização (a fila decide envio real × simulação). Produto que já tem estoque usa "ajustar"/"revisar".
  async function estoqueInicial({ empresaId, sku, quantidade, motivo, usuarioId, idOperacao }) {
    const qtd = inteiro(quantidade)
    if (qtd === null || qtd < 0 || qtd > 1000000) throw Object.assign(new Error('Informe um estoque inicial entre 0 e 1.000.000.'), { status: 400 })
    if (!sku || String(sku).length > 120) throw Object.assign(new Error('SKU inválido.'), { status: 400 })
    const op = /^[A-Za-z0-9_-]{8,64}$/.test(String(idOperacao || '')) ? String(idOperacao) : crypto.randomUUID()
    const prods = await q(sb.from('products').select('id, estoque_atual').eq('empresa_id', empresaId).eq('sku', String(sku)), 'produto')
    if (!prods || !prods.length) throw Object.assign(new Error('Produto não encontrado nesta empresa.'), { status: 404 })
    if (prods.length > 1) throw Object.assign(new Error('Há mais de um produto com este SKU. Corrija o cadastro antes.'), { status: 409 })
    const ja = await q(sb.from('estoque_movimentos').select('id').eq('empresa_id', empresaId).eq('referencia', `cadastro:${op}`).limit(1), 'operação')
    if (prods[0].estoque_atual !== null && prods[0].estoque_atual !== undefined && !(ja && ja.length)) {
      throw Object.assign(new Error(`O produto ${sku} já tem estoque oficial (${prods[0].estoque_atual}). Para mudar, use o ajuste ou a revisão por contagem.`), { status: 409, atual: prods[0].estoque_atual })
    }
    const principal = (await grupos.carregar(empresaId)).principalDe(String(sku))
    if (principal) throw erroAgrupado(sku, principal)
    const r = await movimentar({
      empresaId, sku: String(sku), tipo: 'definir', quantidade: qtd, origem: 'cadastro_estoque_inicial',
      motivo: String(motivo || 'Estoque inicial informado no cadastro do produto').slice(0, 200), referencia: `cadastro:${op}`, usuarioId, processo: 'erp-cadastro', esperado: 0   // 07/12: entra na fila como toda alteração manual (envio real só com as travas)
    })
    if (r && r.erro === 'estoque_mudou') throw Object.assign(new Error(`O estoque de ${sku} mudou para ${r.anterior} enquanto você cadastrava. Confira antes de informar o estoque inicial.`), { status: 409, atual: r.anterior })
    if (r && r.erro === 'produto_inexistente') throw Object.assign(new Error('Produto não encontrado nesta empresa.'), { status: 404 })
    if (r && r.erro === 'sku_duplicado') throw Object.assign(new Error('Há mais de um produto com este SKU. Corrija o cadastro antes.'), { status: 409 })
    return r
  }

  // ── Fila ───────────────────────────────────────────────────────────────────────────────────────────────
  // Anúncios que recebem o número do SKU: os vínculos dele que NÃO foram agrupados em outro produto + os anúncios
  // agrupados NELE (se for principal). O SKU original agrupado em outro principal não envia nada (saldo congelado).
  async function destinosDoSku(empresaId, sku, g, comp = null) {
    comp = comp || await composicao.carregar(empresaId)
    const linksML = await q(sb.from('product_ml_links').select('account_nickname, ml_item_id, ml_user_id').eq('empresa_id', empresaId).eq('sku', sku), 'vínculos ML')
    const linksSh = await q(sb.from('product_shopee_links').select('shop_id, item_id, model_id').eq('empresa_id', empresaId).eq('sku', sku), 'vínculos Shopee')
    const porChave = new Map()
    for (const l of (linksML || [])) {
      if (!l.ml_item_id || g.skuEfetivo('mercadolivre', String(l.ml_item_id), '', sku) !== sku) continue
      if (comp.controladoPorVariacao(String(l.ml_item_id))) continue   // 11/12: cada variação tem o seu SKU — o anúncio inteiro não envia
      const d = { destino: 'mercadolivre', conta_ref: l.ml_user_id ? String(l.ml_user_id) : `nick:${l.account_nickname}`, anuncio_id: String(l.ml_item_id), variacao_id: '' }
      porChave.set(`${d.destino}:${d.conta_ref}:${d.anuncio_id}:`, d)
    }
    for (const l of (linksSh || [])) {
      if (!l.item_id || !l.shop_id) continue
      const variacao_id = l.model_id ? String(l.model_id) : ''
      if (g.skuEfetivo('shopee', String(l.item_id), variacao_id, sku) !== sku) continue
      const d = { destino: 'shopee', conta_ref: String(l.shop_id), anuncio_id: String(l.item_id), variacao_id }
      porChave.set(`shopee:${d.conta_ref}:${d.anuncio_id}:${variacao_id}`, d)
    }
    for (const m of g.membros(sku)) {
      const d = { destino: m.plataforma, conta_ref: m.conta_ref, anuncio_id: m.anuncio_id, variacao_id: m.variacao_id || '' }
      porChave.set(`${d.destino}:${d.conta_ref}:${d.anuncio_id}:${d.variacao_id}`, d)
    }
    // 11/12/2026 — variações do ML vinculadas a este SKU (cada uma recebe o número deste produto)
    for (const v of comp.variacoesDoSku(sku)) {
      const d = { destino: 'mercadolivre', conta_ref: String(v.conta_ref), anuncio_id: String(v.anuncio_id), variacao_id: String(v.variacao_id) }
      porChave.set(`mercadolivre:${d.conta_ref}:${d.anuncio_id}:${d.variacao_id}`, d)
    }
    return [...porChave.values()]
  }
  async function enfileirarSku(empresaId, sku, motivo, movimentoId = null) {
    const g = await grupos.carregar(empresaId)
    const comp = await composicao.carregar(empresaId)
    const destinos = await destinosDoSku(empresaId, sku, g, comp)
    for (const d of destinos) {
      await rpc('estoque_fila_enfileirar', { p_empresa: empresaId, p_sku: sku, p_destino: d.destino, p_conta_ref: d.conta_ref, p_anuncio: d.anuncio_id, p_variacao: d.variacao_id,
        p_motivo: motivo ? String(motivo).slice(0, 200) : null, p_movimento: movimentoId })
    }
    // 11/12/2026 — KITS que usam este produto (ou um SKU agrupado nele): o saldo do kit mudou junto → anúncios do kit na fila
    let n = destinos.length
    const kits = new Set([...g.originais(String(sku))].flatMap((s) => comp.kitsDoComponente(s)))
    for (const kit of kits) {
      const dk = await destinosDoSku(empresaId, kit, g, comp)
      for (const d of dk) {
        await rpc('estoque_fila_enfileirar', { p_empresa: empresaId, p_sku: kit, p_destino: d.destino, p_conta_ref: d.conta_ref, p_anuncio: d.anuncio_id, p_variacao: d.variacao_id,
          p_motivo: `kit ${kit}: ${motivo ? String(motivo).slice(0, 150) : 'componente mudou'}`, p_movimento: null })
      }
      n += dk.length
    }
    return n // 0 = produto sem anúncio vinculado (ou SKU agrupado em outro principal): estoque só no TMP10, sem erro
  }

  // 11/12/2026 — saldo de um KIT = menor (estoque do componente ÷ quantidade no kit), arredondado para baixo. Componente sem
  // estoque oficial, inexistente ou com quantidade suspeita BLOQUEIA o kit (nada é enviado).
  async function saldoDoKit(empresaId, kitSku, g, comp) {
    const partes = comp.componentes(kitSku)
    if (!partes.length) return { bloqueio: `KIT ${kitSku}: sem componentes cadastrados — nada enviado` }
    let alvo = Infinity; const detalhe = []
    for (const c of partes) {
      const sku = g.principalDe(c.componente) || c.componente
      const prods = await q(sb.from('products').select('estoque_atual').eq('empresa_id', empresaId).eq('sku', sku), 'componente do kit')
      if (!prods || prods.length !== 1) return { bloqueio: `KIT ${kitSku}: o componente ${sku} ${prods && prods.length > 1 ? 'está cadastrado mais de uma vez' : 'não existe no TMP10'} — nada enviado` }
      const e = prods[0].estoque_atual
      if (e === null || e === undefined) return { bloqueio: `KIT ${kitSku}: o componente ${sku} está sem estoque oficial (pendente de contagem) — nada enviado` }
      if (Number(e) >= LIMITE_SUSPEITO && !(await saldoDefinidoPorPessoa(empresaId, sku))) return { bloqueio: `KIT ${kitSku}: QUANTIDADE SUSPEITA no componente ${sku} (${e}) — confirme pela contagem; nada enviado` }
      const n = Math.floor(Math.max(0, Number(e)) / c.quantidade)
      detalhe.push(`${sku}: ${e} ÷ ${c.quantidade} = ${n}`)
      alvo = Math.min(alvo, n)
    }
    return { alvo, detalhe: detalhe.join(' · ') }
  }

  // Movimentos registrados pelo rastro do banco (alteração fora da função oficial): só histórico, NUNCA vão para a fila
  // V4: movimentos "pendentes de sincronização" só nascem do RASTRO do banco (alteração feita FORA da função oficial:
  // 'alteracao_direta' / 'cadastro_produto' da migração 21, ou 'alteracao_administrativa' da 30). Eles NUNCA são enviados
  // aos anúncios: só ficam no histórico e geram um aviso no log. Toda alteração legítima passa por movimentar(), que
  // põe os anúncios na fila (07/12/2026: vendas, cancelamentos, ajuste, contagem, estoque inicial e agrupamento).
  async function processarMovimentosPendentes() {
    const pend = await q(sb.from('estoque_movimentos').select('id, empresa_id, sku, origem').eq('sincronizacao_pendente', true).limit(500), 'movimentos pendentes')
    if (!pend || !pend.length) return 0
    for (const m of pend) log(`⚠️ [ESTOQUE] alteração de estoque FORA da função oficial (${m.origem || '?'}) no SKU ${m.sku}: registrada no histórico e NÃO enviada aos anúncios`)
    await q(sb.from('estoque_movimentos').update({ sincronizacao_pendente: false }).in('id', pend.map((m) => m.id)), 'desmarcar pendentes')
    return 0
  }

  let timer = null
  function agendarProcessamento() {
    if (!agendar || timer) return
    timer = setTimeout(async () => {
      timer = null
      try { await processarMovimentosPendentes(); await processarFila() } catch (e) { log(`❌ [ESTOQUE] processamento: ${e.message}`) }
    }, 1500)
    if (timer.unref) timer.unref()
  }

  async function lerConfig(empresaId) {
    const c = await q(sb.from('estoque_sync_config').select('modo, skus_piloto, atualizado_em').eq('empresa_id', empresaId).maybeSingle(), 'config')
    return { modo: (c && c.modo) || 'desligado', skus_piloto: (c && c.skus_piloto) || [], atualizado_em: c ? c.atualizado_em : null }
  }

  // Decisão de envio de UM SKU com a configuração ATUAL (a mesma usada no processamento da fila e mostrada na tela):
  // real só com ESTOQUE_ENVIO_HABILITADO=1 E (empresa 'ativo' OU 'piloto' com o SKU na lista, comparação exata).
  // { agrupado: true } = anúncio que pertence ao SKU por AGRUPAMENTO (vínculo com outro SKU original): em PILOTO ele
  // NUNCA herda a autorização do principal — só os anúncios com o próprio SKU do piloto recebem envio real.
  // SKU que o anúncio declara × SKU do vínculo: diferente = bloqueio (texto); vazio ou igual = null
  function skuDivergente(declarado, doVinculo) {
    const d = declarado === null || declarado === undefined ? '' : String(declarado).trim()
    const v = doVinculo === null || doVinculo === undefined ? '' : String(doVinculo).trim()
    if (!d || !v || d === v) return null
    return `SKU DIFERENTE: o anúncio declara o SKU "${d}", mas o vínculo do TMP10 é "${v}" — nada enviado. Corrija o SKU no anúncio ou o vínculo no TMP10.`
  }
  const skuDeclaradoShopee = (l, variacao) => { const b = l && l.bruto ? l.bruto : null; const v = b ? (variacao ? b.model_sku : b.item_sku) : null; return v ? String(v).trim() : null }
  // O número atual foi DEFINIDO por uma pessoa? (último movimento "definir" do SKU = ajuste manual, contagem ou estoque inicial,
  // com usuário). Vendas/cancelamentos depois dele só somam/subtraem — continuam valendo.
  async function saldoDefinidoPorPessoa(empresaId, sku) {
    const m = await q(sb.from('estoque_movimentos').select('origem, usuario_id, tipo, aplicado').eq('empresa_id', empresaId).eq('sku', sku).eq('tipo', 'definir').eq('aplicado', true)
      .order('criado_em', { ascending: false }).limit(1), 'último movimento definir')
    const u = m && m[0]
    return !!(u && u.usuario_id && ORIGENS_DEFINIDAS_POR_PESSOA.includes(u.origem))
  }

  const shopeeLiberadaPara = (sku) => envioShopeeHabilitado() || skuNaLista(shopeeSomente(), sku)
  function decidirEnvio(cfg, sku, { agrupado = false, destino = null } = {}) {
    if (!envioHabilitado()) return { real: false, motivo: 'envio desligado no servidor (ESTOQUE_ENVIO_HABILITADO≠1)' }
    if (destino === 'shopee' && (agrupado ? !envioShopeeHabilitado() : !shopeeLiberadaPara(sku))) return { real: false, motivo: 'Shopee aguardando liberação (ESTOQUE_SHOPEE_ENVIO_HABILITADO≠1)' }
    if (cfg.modo === 'ativo') return { real: true, motivo: 'modo ativo' }
    if (cfg.modo === 'piloto' && agrupado) return { real: false, motivo: 'anúncio agrupado — em PILOTO só o anúncio com o próprio SKU do piloto recebe envio real' }
    if (cfg.modo === 'piloto') return (cfg.skus_piloto || []).includes(sku) ? { real: true, motivo: 'SKU no piloto' } : { real: false, motivo: 'SKU fora do piloto' }
    return { real: false, motivo: `modo da empresa: ${cfg.modo}` }
  }

  async function registrarLog(item, resultado, extra = {}) {
    try {
      await q(sb.from('estoque_sync_log').insert({ fila_id: item.id, empresa_id: item.empresa_id, sku: item.sku, destino: item.destino,
        conta_ref: item.conta_ref, anuncio_id: item.anuncio_id, variacao_id: item.variacao_id, versao: item.versao,
        quantidade: extra.quantidade ?? null, resultado, http_status: extra.http ?? null, resposta: extra.resposta ? resumir(extra.resposta, 6000) : null }), 'log')
    } catch (e) { log(`[ESTOQUE] não gravou o log: ${e.message}`) }
  }

  // Valida conta + vínculo do destino (empresa certa, conta dona do anúncio). Devolve { conta, link } ou { bloqueio }
  async function resolverDestino(item) {
    if (item.destino === 'mercadolivre') {
      let consulta = sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', item.empresa_id)
      consulta = item.conta_ref.startsWith('nick:') ? consulta.eq('nickname', item.conta_ref.slice(5)) : consulta.eq('ml_user_id', item.conta_ref)
      const contas = ((await q(consulta, 'conta ML')) || []).filter((c) => !ehShopee(c) && c.active === true)
      if (contas.length !== 1) return { bloqueio: contas.length ? 'mais de uma conta do Mercado Livre com este identificador nesta empresa' : 'conta do Mercado Livre deste anúncio não está conectada/ativa nesta empresa' }
      const conta = contas[0]
      // 11/12/2026 — vínculo por VARIAÇÃO (tabela da migração 31) e anúncio controlado por variação
      const comp = await composicao.carregar(item.empresa_id)
      if (item.variacao_id) {
        const v = comp.variacao(item.anuncio_id, item.variacao_id)
        if (!v) return { bloqueio: 'vínculo da variação não existe mais (variação desvinculada) — este item da fila não envia' }
        if (String(v.conta_ref) !== String(conta.ml_user_id)) return { bloqueio: 'a variação está vinculada a outra conta do Mercado Livre' }
        if (v.sku !== item.sku) return { bloqueio: `a variação agora pertence ao produto ${v.sku} — este item da fila não envia` }
        return { conta, link: { sku: v.sku, ml_user_id: v.conta_ref }, variacao: v }
      }
      if (comp.controladoPorVariacao(item.anuncio_id)) return { bloqueio: 'anúncio controlado por variação (cada variação tem o seu SKU no TMP10): o vínculo do anúncio inteiro não envia — assim o zero do produto antigo nunca zera as variações' }
      const g = await grupos.carregar(item.empresa_id)
      const links = await q(sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, ml_user_id, sincronizar, ml_variation_id').eq('empresa_id', item.empresa_id).eq('ml_item_id', item.anuncio_id), 'vínculo ML')
      const daConta = (links || []).filter((l) => l.account_nickname === conta.nickname)
      // o anúncio tem de representar ESTE produto hoje (vínculo direto ou agrupamento) — item antigo da fila não envia
      const link = daConta.find((l) => g.skuEfetivo('mercadolivre', item.anuncio_id, '', l.sku) === item.sku)
      // vínculo AMBÍGUO: o mesmo anúncio representa mais de um produto — mandar o estoque de um deles seria errado
      const produtosDoAnuncio = [...new Set(daConta.map((l) => g.skuEfetivo('mercadolivre', item.anuncio_id, '', l.sku)))]
      if (link && produtosDoAnuncio.length > 1) return { bloqueio: `vínculo ambíguo: o anúncio ${item.anuncio_id} está ligado a ${produtosDoAnuncio.length} produtos (${produtosDoAnuncio.sort().join(', ')}) — corrija o vínculo; nada é enviado` }
      if (!link) return { bloqueio: daConta.length ? `o anúncio agora pertence ao produto ${g.skuEfetivo('mercadolivre', item.anuncio_id, '', daConta[0].sku)} (agrupamento/vínculo mudou) — este item da fila não envia` : 'vínculo SKU ↔ anúncio não existe mais (ou é de outra conta)' }
      if (link.ml_user_id && String(link.ml_user_id) !== String(conta.ml_user_id)) return { bloqueio: 'vínculo aponta para outra conta do Mercado Livre' }
      if (link.sincronizar === false) return { bloqueio: 'sincronização desligada neste anúncio' }
      if (link.ml_variation_id) return { bloqueio: 'anúncio com variação no ML — PRECISA CONFIRMAR o envio por variação' }
      return { conta, link }
    }
    const contas = ((await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app')
      .eq('empresa_id', item.empresa_id).eq('platform', 'shopee').eq('ml_user_id', item.conta_ref), 'conta Shopee')) || []).filter((c) => c.active === true)
    if (contas.length !== 1) return { bloqueio: contas.length ? 'mais de uma loja Shopee com este shop_id nesta empresa' : 'loja Shopee deste anúncio não está conectada/ativa nesta empresa' }
    const g = await grupos.carregar(item.empresa_id)
    const links = await q(sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', item.empresa_id).eq('shop_id', item.conta_ref).eq('item_id', item.anuncio_id), 'vínculo Shopee')
    const doDestino = (links || []).filter((l) => (l.model_id ? String(l.model_id) : '') === item.variacao_id)
    const link = doDestino.find((l) => g.skuEfetivo('shopee', item.anuncio_id, item.variacao_id, l.sku) === item.sku)
    const produtosDoItem = [...new Set(doDestino.map((l) => g.skuEfetivo('shopee', item.anuncio_id, item.variacao_id, l.sku)))]
    if (link && produtosDoItem.length > 1) return { bloqueio: `vínculo ambíguo: o item/variação ${item.anuncio_id}${item.variacao_id ? '/' + item.variacao_id : ''} da Shopee está ligado a ${produtosDoItem.length} produtos (${produtosDoItem.sort().join(', ')}) — corrija o vínculo; nada é enviado` }
    if (!link) return { bloqueio: doDestino.length ? `o item/variação agora pertence ao produto ${g.skuEfetivo('shopee', item.anuncio_id, item.variacao_id, doDestino[0].sku)} (agrupamento/vínculo mudou) — este item da fila não envia` : 'vínculo SKU ↔ item/variação da Shopee não existe mais' }
    if (link.sincronizar === false) return { bloqueio: 'sincronização desligada neste anúncio' }
    return { conta: contas[0], link }
  }

  // 11/12/2026 — VARIAÇÃO VINCULADA (SKU próprio): só ela recebe o número; as outras vão no envio só com o id (nada muda nelas)
  async function enviarVariacaoVinculada(item, destino, antes0, alvo, concluir) {
    // leitura com os atributos de cada variação (include_attributes=all): é onde fica o SKU da variação
    const antes = { ...antes0, ...(await ml.lerVariacoes(destino.conta, item.anuncio_id)), user_product_id: antes0.user_product_id }
    const vs = (antes.variacoes_detalhe || []).filter((v) => v.id)
    const v = vs.find((x) => x.id === String(item.variacao_id))
    if (!v) return concluir('erro', { alvo, erro: `a variação ${item.variacao_id} não existe mais no anúncio ${item.anuncio_id} — confira o anúncio e vincule as variações de novo` })
    if (!v.sku) return concluir('bloqueado', { alvo, erro: `a variação ${v.id} está sem SKU no Mercado Livre — as vendas não chegariam com o SKU ${destino.link.sku}; nada enviado` })
    const skuErrado = skuDivergente(v.sku, destino.link.sku)
    if (skuErrado) return concluir('bloqueado', { alvo, erro: skuErrado })
    const clsItem = await full.classificarEnvioML(destino.conta, { ...antes, inventory_id: null }, item.anuncio_id)
    if (clsItem.tipo === 'full') return concluir('bloqueado', { alvo, erro: 'anúncio Full no Mercado Livre (logística Full) — o estoque fica com o ML; o TMP10 não envia para ele' })
    if (v.inventory_id) {
      const c = await full.classificarEnvioML(destino.conta, { ...antes, inventory_id: v.inventory_id, user_product_id: null }, item.anuncio_id)   // o user_product do anúncio não vale para a variação
      if (c.tipo === 'full') return concluir('bloqueado', { alvo, erro: `variação ${v.id} é Full no Mercado Livre (inventory_id ${v.inventory_id}) — o estoque dela fica com o ML; nada enviado` })
      if (c.tipo !== 'normal') return concluir('bloqueado', { alvo, erro: `ERRO DE CONSULTA (não é Full) na variação ${v.id}: ${c.motivo}. Nada enviado; tenta de novo no próximo envio` })
    }
    const r = await ml.enviarVariacoes(destino.conta, item.anuncio_id, vs.map((x) => (x.id === v.id ? { id: x.id, available_quantity: alvo } : { id: x.id })))
    const depois = (await ml.lerAnuncios(destino.conta, [item.anuncio_id]).catch(() => new Map())).get(item.anuncio_id)
    const lida = depois && !depois.erro ? (depois.variacoes_detalhe || []).find((x) => x.id === v.id) : null
    const confirmada = lida ? lida.quantidade : null
    return concluir('ok', { alvo, enviada: alvo, confirmada, http: r.http, resposta: `variação ${v.id} (${v.nome || v.sku}) antes ${v.quantidade} → enviado ${alvo} → lido ${confirmada}`,
      erro: confirmada !== null && confirmada !== alvo ? `enviado ${alvo}, o ML mostra ${confirmada} — conferir` : null })
  }

  async function enviarAnuncioComVariacoes(item, destino, antes, alvo, concluir) {
    const vs = (antes.variacoes_detalhe || []).filter((v) => v.id)
    if (vs.length !== antes.variacoes) return concluir('bloqueado', { alvo, erro: `anúncio com ${antes.variacoes} variação(ões) no ML, mas não foi possível ler todas — nada enviado` })
    if (vs.length > 1 && alvo !== 0) {
      return concluir('bloqueado', { alvo, erro: `anúncio com ${vs.length} variações no ML vinculado como UM produto: o TMP10 tem ${alvo} no total e não sabe quantos são de cada variação — nada enviado. Com estoque 0, o TMP10 zera todas as variações. Para enviar outros números, cada variação precisa de um SKU próprio no TMP10.` })
    }
    // Full: logística do anúncio e o Full de CADA variação (inventory_id por variação) — mesma regra única da fila
    const clsItem = await full.classificarEnvioML(destino.conta, { ...antes, inventory_id: null }, item.anuncio_id)
    if (clsItem.tipo === 'full') return concluir('bloqueado', { alvo, erro: `anúncio Full no Mercado Livre (logística Full) — o estoque fica com o ML; o TMP10 não envia para ele (variações incluídas)` })
    for (const v of vs.filter((x) => x.inventory_id)) {
      const c = await full.classificarEnvioML(destino.conta, { ...antes, inventory_id: v.inventory_id }, item.anuncio_id)
      if (c.tipo === 'full') return concluir('bloqueado', { alvo, erro: `variação ${v.id} é Full no Mercado Livre (inventory_id ${v.inventory_id}) — o estoque dela fica com o ML; nada enviado para o anúncio` })
      if (c.tipo !== 'normal') return concluir('bloqueado', { alvo, erro: `ERRO DE CONSULTA (não é Full) na variação ${v.id}: ${c.motivo}. Nada enviado; tenta de novo no próximo envio` })
    }
    const lista = vs.map((v) => ({ id: v.id, available_quantity: vs.length === 1 ? alvo : 0 }))
    const r = await ml.enviarVariacoes(destino.conta, item.anuncio_id, lista)
    const depois = (await ml.lerAnuncios(destino.conta, [item.anuncio_id]).catch(() => new Map())).get(item.anuncio_id)
    const lidas = depois && !depois.erro ? (depois.variacoes_detalhe || []) : null
    const confirmada = lidas && lidas.length && lidas.every((v) => v.quantidade !== null) ? lidas.reduce((t, v) => t + v.quantidade, 0) : (depois && !depois.erro ? depois.quantidade : null)
    const resumoAntes = vs.map((v) => `${v.id}:${v.quantidade ?? '?'}`).join(' ')
    return concluir('ok', { alvo, enviada: alvo, confirmada, http: r.http, resposta: `variações (${vs.length}) antes ${resumoAntes} → enviado ${vs.length === 1 ? alvo : 'ZERO em todas'} → lido total ${confirmada}`,
      erro: confirmada !== null && confirmada !== alvo ? `enviado ${alvo}, o ML mostra ${confirmada} — conferir` : null })
  }

  async function processarItem(item) {
    const concluir = async (status, { alvo = null, enviada = null, confirmada = null, erro = null, atraso = 0, http = null, resposta = null } = {}) => {
      const final = await rpc('estoque_fila_concluir', { p_id: item.id, p_versao: item.versao, p_status: status, p_alvo: alvo,
        p_enviada: enviada, p_confirmada: confirmada, p_erro: erro, p_atraso_segundos: atraso })
      await registrarLog(item, status, { quantidade: enviada ?? alvo, http, resposta: resposta || erro })
      // envio confirmado (a plataforma mostra o número do TMP10): a divergência aberta deste anúncio se resolve sozinha
      if (status === 'ok' && enviada !== null && confirmada === enviada) {
        try {
          await rpc('estoque_divergencia_registrar', { p_empresa: item.empresa_id, p_sku: item.sku, p_chave: `${item.destino}:${item.conta_ref}:${item.anuncio_id}:${item.variacao_id}`,
            p_plataforma: item.destino, p_conta: item.conta_ref, p_anuncio: item.anuncio_id, p_variacao: item.variacao_id, p_tmp10: enviada, p_plataforma_qtd: confirmada })
        } catch (e) { log(`[ESTOQUE] não resolveu a divergência de ${item.anuncio_id}: ${e.message}`) }
      }
      return final
    }
    // 1) produto e número oficial
    const compItem = await composicao.carregar(item.empresa_id)
    const ehKit = compItem.ehKit(item.sku)
    let alvo, detalheKit = null
    if (ehKit) {   // 11/12/2026 — KIT: o número vem dos componentes (menor estoque ÷ quantidade)
      const k = await saldoDoKit(item.empresa_id, item.sku, await grupos.carregar(item.empresa_id), compItem)
      if (k.bloqueio) return concluir('bloqueado', { erro: k.bloqueio })
      alvo = k.alvo; detalheKit = k.detalhe
    } else {
      const prods = await q(sb.from('products').select('id, estoque_atual').eq('empresa_id', item.empresa_id).eq('sku', item.sku), 'produto')
      if (!prods || prods.length !== 1) return concluir('bloqueado', { erro: prods && prods.length > 1 ? 'mais de um produto com este SKU' : 'produto não cadastrado no TMP10' })
      if (prods[0].estoque_atual === null || prods[0].estoque_atual === undefined) return concluir('bloqueado', { erro: 'produto sem estoque oficial definido no TMP10' })
      alvo = Math.max(0, inteiro(prods[0].estoque_atual))
    }
    // 2) conta e vínculo certos
    const destino = await resolverDestino(item)
    if (destino.bloqueio) return concluir('bloqueado', { alvo, erro: destino.bloqueio })
    // 3) Full / FBS nunca recebe envio
    if (await rpc('estoque_anuncio_tem_full', { p_empresa: item.empresa_id, p_anuncio: item.anuncio_id, p_dias: 90 })) {
      return concluir('bloqueado', { alvo, erro: item.destino === 'shopee' ? 'anúncio com vendas FBS (Full da Shopee) — estoque fica com a Shopee' : 'anúncio com vendas Full — estoque fica com o Mercado Livre' })
    }
    if (item.destino === 'shopee' && shopee.ehSandbox(destino.conta) && !permitirSandbox) return concluir('bloqueado', { alvo, erro: 'SHOPEE_HOST aponta para o ambiente de TESTE (sandbox) — envio bloqueado' })
    // 3b) 08/12/2026 — QUANTIDADE SUSPEITA: 999 ou mais só é enviada se o número foi DEFINIDO por uma pessoa (ajuste manual,
    // contagem ou estoque inicial, com usuário). Saldo antigo/importado (ex.: 9.999 de preenchimento) nunca vai sozinho.
    if (!ehKit && alvo >= LIMITE_SUSPEITO && !(await saldoDefinidoPorPessoa(item.empresa_id, item.sku))) {
      return concluir('bloqueado', { alvo, erro: `QUANTIDADE SUSPEITA: o TMP10 tem ${alvo} (999 ou mais) e esse número não foi definido por uma contagem/ajuste manual — nada enviado. Confira a peça e use "Revisar contagem" (ou o ajuste manual) para confirmar o número.` })
    }
    // 4) modo de envio
    const cfg = await lerConfig(item.empresa_id)
    const decisao = decidirEnvio(cfg, item.sku, { agrupado: !!(destino.link && destino.link.sku && destino.link.sku !== item.sku), destino: item.destino })
    if (!decisao.real) return concluir('simulado', { alvo, erro: `SIMULAÇÃO — enviaria ${alvo}. Não enviado: ${decisao.motivo}` })
    // 5) proteção contra loop: envios demais no mesmo anúncio em pouco tempo
    const desde = new Date(Date.now() - LIMITE_LOOP.minutos * 60000).toISOString()
    const recentes = await q(sb.from('estoque_sync_log').select('id').eq('fila_id', item.id).or('resultado.in.(ok,erro,erro_temporario),and(resultado.eq.bloqueado,http_status.not.is.null)').gte('criado_em', desde), 'log recente')
    if ((recentes || []).length >= LIMITE_LOOP.envios) {
      log(`🛑 [ESTOQUE] anúncio ${item.anuncio_id} (${item.sku}) pausado: ${recentes.length} envios em ${LIMITE_LOOP.minutos} min`)
      return concluir('pausado_loop', { alvo, erro: `${recentes.length} envios em ${LIMITE_LOOP.minutos} minutos — pausado para conferência manual` })
    }
    // 6) envio
    try {
      if (item.destino === 'mercadolivre') {
        const antes = (await ml.lerAnuncios(destino.conta, [item.anuncio_id])).get(item.anuncio_id)
        if (!antes || antes.erro) return concluir('erro', { alvo, erro: (antes && antes.erro) || 'anúncio não encontrado no Mercado Livre' })
        if (item.variacao_id) return await enviarVariacaoVinculada(item, destino, antes, alvo, concluir)   // 11/12: variação com SKU próprio
        // 08/12/2026 — vínculo validado: o anúncio tem de declarar o MESMO SKU do vínculo (SKU original, se agrupado)
        const skuErrado = skuDivergente(antes.sku_declarado, destino.link.sku)
        if (skuErrado) return concluir('bloqueado', { alvo, erro: skuErrado })
        // 11/12/2026 — ANÚNCIO COM VARIAÇÕES vinculado como UM produto (o estoque do TMP10 é o total do anúncio):
        //   • estoque 0 → ZERA todas as variações (zero vale para todas — não há o que dividir);
        //   • anúncio com UMA variação → ela recebe o número;
        //   • outro número com 2+ variações → BLOQUEADO (o TMP10 não sabe dividir entre tamanhos/cores; nunca adivinha).
        if (antes.variacoes > 0) return await enviarAnuncioComVariacoes(   // await: recusa do ML cai no tratamento de erro abaixo (11/12)
          item, destino, antes, alvo, concluir)
        // 2026-11-25: Full = logística Full OU saldo no Full (regra única em full.classificarEnvioML). Anúncio com Full
        // habilitado mas VAZIO, que vende do depósito, é NORMAL e recebe o principal. Na dúvida (indefinido), NÃO envia.
        const cls = await full.classificarEnvioML(destino.conta, antes, item.anuncio_id)
        if (cls.tipo === 'full') return concluir('bloqueado', { alvo, erro: `anúncio Full no Mercado Livre (${cls.inventory_id ? `inventory_id ${cls.inventory_id}` : 'logística Full'}) — ${cls.motivo} — o estoque fica com o ML; o TMP10 não envia o estoque normal para ele` })
        if (cls.tipo !== 'normal') return concluir('bloqueado', { alvo, erro: `ERRO DE CONSULTA (não é Full): ${cls.motivo}. Nada enviado; tenta de novo no próximo envio` })
        const r = await ml.enviar(destino.conta, item.anuncio_id, alvo)
        const depois = (await ml.lerAnuncios(destino.conta, [item.anuncio_id]).catch(() => new Map())).get(item.anuncio_id)
        const confirmada = depois && !depois.erro ? depois.quantidade : null
        return concluir('ok', { alvo, enviada: alvo, confirmada, http: r.http, resposta: `antes ${antes.quantidade} → enviado ${alvo} → lido ${confirmada}`,
          erro: confirmada !== null && confirmada !== alvo ? `enviado ${alvo}, o ML mostra ${confirmada} — conferir` : null })
      }
      // Shopee: lê o anúncio ANTES de enviar (como já é feito no ML). Se a leitura falhar ou o item/variação não
      // existir na loja, NÃO envia (anúncio com erro continua sem envio). Erro de rede/limite: tenta de novo depois.
      const lerShopee = () => item.variacao_id ? shopee.lerModelos(destino.conta, item.anuncio_id) : shopee.lerItens(destino.conta, [item.anuncio_id])
      const antesSh = (await lerShopee()).get(item.variacao_id || item.anuncio_id)
      if (!antesSh || antesSh.quantidade === null) return concluir('erro', { alvo, erro: `item${item.variacao_id ? '/variação' : ''} não encontrado na loja Shopee ${destino.conta.nickname} — envio não feito` })
      const skuErradoSh = skuDivergente(skuDeclaradoShopee(antesSh, !!item.variacao_id), destino.link.sku)
      if (skuErradoSh) return concluir('bloqueado', { alvo, erro: skuErradoSh })
      // estoque no armazém da Shopee (FBS): o anúncio é atendido pela Shopee — o TMP10 não envia (mesma regra do Full do ML)
      if (antesSh.fbs > 0) return concluir('bloqueado', { alvo, erro: `item/variação com ${antesSh.fbs} unidade(s) no armazém da Shopee (FBS) — o estoque FBS fica com a Shopee; o TMP10 não envia o estoque normal para ele` })
      if (!item.variacao_id && antesSh.tem_variacao) return concluir('bloqueado', { alvo, erro: 'item com variações na Shopee, mas o vínculo está sem model_id — vincule a variação certa (envio não feito)' })
      // Reserva de PROMOÇÃO (doc da Shopee: estoque enviado tem de ser >= total_reserved_stock). Se a Shopee informou a reserva e o
      // TMP10 tem menos, NÃO envia (seria recusado) e NÃO aumenta o número. Sem a informação, segue e a Shopee decide.
      if (antesSh.reservada !== null && antesSh.reservada !== undefined && alvo < antesSh.reservada) {
        log(`⛔ [ESTOQUE] shopee: SKU ${item.sku}, anúncio ${item.anuncio_id}${item.variacao_id ? '/' + item.variacao_id : ''} — reserva de promoção ${antesSh.reservada} > estoque TMP10 ${alvo}; envio NÃO feito`)
        return concluir('bloqueado', { alvo, erro: mensagemReserva(antesSh.reservada, alvo, 'Verificado ANTES do envio: nada foi enviado'),
          resposta: registroShopee(item, destino.conta, alvo, { classificacao: 'reserva_promocao', extra: { fonte: 'leitura antes do envio', total_reserved_stock: antesSh.reservada,
            total_available_stock: antesSh.quantidade, stock_info_v2: antesSh.bruto ? antesSh.bruto.stock_info_v2 || null : null } }) })
      }
      const r = await shopee.enviar(destino.conta, item.anuncio_id, item.variacao_id || null, alvo)
      let confirmada = null
      try {
        const mapa = item.variacao_id ? await shopee.lerModelos(destino.conta, item.anuncio_id) : await shopee.lerItens(destino.conta, [item.anuncio_id])
        const v = mapa.get(item.variacao_id || item.anuncio_id); confirmada = v ? v.quantidade : null
      } catch (e) { /* leitura de confirmação falhou: o envio continua válido; a conferência mostra depois */ }
      return concluir('ok', { alvo, enviada: alvo, confirmada, http: r.http,
        resposta: r.dados ? registroShopee(item, destino.conta, alvo, { classificacao: 'sucesso', http: r.http, dados: r.dados, requisicao: r.requisicao, extra: { antes: antesSh.quantidade, lido_depois: confirmada } }) : r.resposta,
        erro: confirmada !== null && confirmada !== alvo ? `enviado ${alvo}, a Shopee mostra ${confirmada} — conferir` : null })
    } catch (e) {
      const erro = e instanceof ErroPlataforma ? e : new ErroPlataforma(e.message, { tipo: 'temporario' })
      const sh = item.destino === 'shopee'
      const classe = CLASSIFICACAO[erro.categoria] || 'erro_negocio'
      const regSh = () => registroShopee(item, destino.conta, alvo, { classificacao: classe, http: erro.http, dados: erro.dados || (erro.resposta ? tentarJson(erro.resposta) : null), requisicao: erro.requisicao })
      if (erro.tipo === 'temporario' && item.tentativas < MAX_TENTATIVAS) {
        const atraso = ESPERAS[Math.min(Math.max(item.tentativas - 1, 0), ESPERAS.length - 1)]
        return concluir('erro_temporario', { alvo, erro: `${sh ? ROTULO_CLASSE[classe] + ': ' : ''}${erro.message} — nova tentativa em ${Math.round(atraso / 60)} min`, atraso, http: erro.http, resposta: sh ? regSh() : erro.resposta })
      }
      // recusa da plataforma: grava requisição (sem credenciais) + resposta COMPLETA no log e escreve no log do Railway
      const detalhe = sh ? regSh() : (erro.requisicao ? JSON.stringify({ requisicao: erro.requisicao, resposta: erro.resposta ? tentarJson(erro.resposta) : null }) : erro.resposta)
      log(`❌ [ESTOQUE] ${item.destino} recusou o envio — SKU ${item.sku}, anúncio ${item.anuncio_id}${item.variacao_id ? '/' + item.variacao_id : ''}, quantidade ${alvo}: ${erro.message}${erro.requisicao ? ' · ' + detalhe : ''}`)
      // Shopee: estoque RESERVADO maior que o estoque do TMP10. Repetir não adianta e o TMP10 NUNCA sobe o número
      // para caber na reserva (seria anunciar mais do que existe). Fica BLOQUEADO até o estoque mudar ou a reserva cair.
      if (erro.tipo === 'reserva') {
        return concluir('bloqueado', { alvo, http: erro.http, resposta: detalhe,
          erro: `${mensagemReserva(erro.reserva, alvo, 'A Shopee RECUSOU o envio; o estoque dela não mudou')} Motivo da Shopee: ${erro.message}` })
      }
      return concluir('erro', { alvo, erro: sh ? `${ROTULO_CLASSE[classe]}: ${erro.message}` : erro.message, http: erro.http, resposta: detalhe })
    }
  }

  let processando = false
  async function processarFila({ limite = 20 } = {}) {
    if (processando) return { ignorado: true }
    processando = true
    const resumo = { processados: 0, porStatus: {} }
    try {
      const itens = await rpc('estoque_fila_reservar', { p_limite: limite }) || []
      for (const item of itens) {
        let st
        try { st = await processarItem(item) } catch (e) {
          log(`❌ [ESTOQUE] item da fila ${item.id}: ${e.message}`)
          try { st = await rpc('estoque_fila_concluir', { p_id: item.id, p_versao: item.versao, p_status: 'erro_temporario', p_alvo: null, p_enviada: null, p_confirmada: null, p_erro: `falha interna: ${e.message}`, p_atraso_segundos: 300 }) } catch { st = 'erro_temporario' }
        }
        resumo.processados++; resumo.porStatus[st] = (resumo.porStatus[st] || 0) + 1
        await dormir(esperaEntreEnviosMs)
      }
      return resumo
    } finally { processando = false }
  }

  // 11/12/2026 — leitura de UMA variação a partir da leitura do anúncio (mesmo formato da leitura do anúncio inteiro)
  function leituraDaVariacao(anuncio, variacaoId) {
    if (!anuncio || anuncio.erro) return anuncio || { erro: 'anúncio não encontrado no Mercado Livre' }
    const v = (anuncio.variacoes_detalhe || []).find((x) => x.id === String(variacaoId))
    if (!v) return { erro: `a variação ${variacaoId} não existe mais no anúncio — vincule as variações de novo` }
    return { ...anuncio, quantidade: v.quantidade, inventory_id: v.inventory_id, user_product_id: null, sku_declarado: v.sku, variacoes: 1, variacao_nome: v.nome }
  }

  // ── Conferência (botão "Sincronizar Estoque Agora" e rotina automática) — SÓ LÊ as plataformas ──────────
  async function conferir({ empresaId, skus = null, plataformas = ['mercadolivre', 'shopee'], registrar = true, progresso = () => {} }) {
    const filtroSku = Array.isArray(skus) && skus.length ? new Set(skus.map(String)) : null
    const produtos = new Map()
    for (let de = 0; ; de += 1000) { // products pode ter mais de 1000 linhas
      const lote = await q(sb.from('products').select('sku, name, estoque_atual').eq('empresa_id', empresaId).range(de, de + 999), 'produtos')
      for (const p of (lote || [])) { if (!produtos.has(p.sku)) produtos.set(p.sku, p); else produtos.set(p.sku, { ...p, duplicado: true }) }
      if (!lote || lote.length < 1000) break
    }
    const contas = await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', empresaId), 'contas')
    const fila = await q(sb.from('estoque_sync_fila').select('destino, conta_ref, anuncio_id, variacao_id, status, quantidade_enviada, enviado_em, ultimo_erro, atualizado_em').eq('empresa_id', empresaId), 'fila')
    const cfgAgora = await lerConfig(empresaId)
    const filaPor = new Map((fila || []).map((f) => [`${f.destino}:${f.conta_ref}:${f.anuncio_id}:${f.variacao_id}`, f]))
    const abertas = await q(sb.from('estoque_divergencias').select('id, chave').eq('empresa_id', empresaId).not('chave', 'is', null).not('resolvido', 'is', true), 'divergências abertas')
    const chavesAbertas = new Set((abertas || []).map((d) => d.chave))
    const linhas = []
    const g = await grupos.carregar(empresaId)
    // 11/12/2026 — KITS entram como produtos "virtuais": o número é o calculado pelos componentes; se o cálculo for bloqueado
    // (componente sem contagem, inexistente ou suspeito) o kit fica sem estoque oficial e mostra o motivo
    const comp = await composicao.carregar(empresaId)
    for (const k of await kitsVirtuais(empresaId, g, comp)) produtos.set(k.sku, k)
    // anúncio agrupado é conferido contra o estoque do PRINCIPAL (sku_original guarda o SKU do vínculo)
    const efetivo = (base) => { const sku = g.skuEfetivo(base.destino, base.anuncio_id, base.variacao_id, base.sku); return sku === base.sku ? base : { ...base, sku, sku_original: base.sku } }
    const filtra = (base) => !filtroSku || filtroSku.has(base.sku) || filtroSku.has(efetivo(base).sku)

    const avaliar = async (base0, leitura, conta = null) => {
      const base = efetivo(base0)
      const p = produtos.get(base.sku)
      const chave = `${base.destino}:${base.conta_ref}:${base.anuncio_id}:${base.variacao_id}`
      const f = filaPor.get(chave)
      const envioAgora = decidirEnvio(cfgAgora, base.sku, { agrupado: !!base.sku_original, destino: base.destino })
      const linha = { ...base, chave, nome: p ? p.name : null, tmp10: p ? p.estoque_atual : null, plataforma_qtd: leitura && !leitura.erro ? leitura.quantidade : null,
        fila_status: f ? f.status : null, fila_erro: f ? f.ultimo_erro : null, fila_atualizado_em: f ? f.atualizado_em : null,
        // decisão com a configuração de AGORA (o texto da fila é do último processamento e pode ser de antes do piloto)
        envio_agora: envioAgora,
        fila_desatualizada: !!(f && f.status === 'simulado' && envioAgora.real),
        // SKU que o anúncio declara (só leitura; a fila bloqueia o envio se for diferente do vínculo)
        sku_declarado: leitura && !leitura.erro ? (base.destino === 'shopee' ? skuDeclaradoShopee(leitura, !!base.variacao_id) : (leitura.sku_declarado ?? null)) : null }
      if (!p) linha.situacao = 'sem_produto'
      else if (p.duplicado) linha.situacao = 'sku_duplicado'
      else if (p.estoque_atual === null || p.estoque_atual === undefined) { linha.situacao = 'sem_estoque_oficial'; if (p.kit_bloqueio) { linha.erro = p.kit_bloqueio; linha.kit = true } }
      else if (base.sincronizar === false) linha.situacao = 'desligado'
      else if (!leitura || leitura.erro || leitura.quantidade === null) { linha.situacao = 'erro_leitura'; linha.erro = leitura ? leitura.erro : 'sem leitura' }
      else if (base.destino === 'mercadolivre' && leitura.inventory_id && (linha.classe_full = await full.classificarEnvioML(conta, leitura, base.anuncio_id)).tipo !== 'normal') {
        // anúncio Full (ou não confirmado): o número do ML não é comparado com o estoque normal (nem vira divergência)
        linha.inventory_id = leitura.inventory_id
        if (linha.classe_full.tipo === 'full') { linha.situacao = 'full'; linha.erro = `anúncio Full (${linha.classe_full.motivo}): o número do ML não é comparado com o estoque normal do TMP10` }
        else { linha.situacao = 'erro_leitura'; linha.erro = `erro de consulta do Full (não é Full): ${linha.classe_full.motivo}` }
      }
      else if (base.destino === 'shopee' && leitura.fbs > 0) {
        // Shopee com estoque no armazém dela (FBS): o número não é comparável com o estoque normal
        linha.situacao = 'full'; linha.erro = `${leitura.fbs} unidade(s) no armazém da Shopee (FBS) — não é comparado com o estoque normal do TMP10`
      }
      // 11/12/2026: anúncio com variações é comparado (e enviado) quando o TMP10 tem 0 (zera todas) ou quando tem UMA variação
      else if (leitura.variacoes > 1 && Math.max(0, p.estoque_atual) !== 0) { linha.situacao = 'variacao_ml'; linha.erro = `anúncio com ${leitura.variacoes} variações no ML vinculado como um produto: o TMP10 só envia o ZERO para todas — outros números precisam de um SKU por variação` }
      else if (f && ['pendente', 'enviando', 'erro_temporario'].includes(f.status)) linha.situacao = 'em_envio'
      else if (leitura.quantidade === Math.max(0, p.estoque_atual)) {
        linha.situacao = 'igual'
        if (registrar && chavesAbertas.has(chave)) await rpc('estoque_divergencia_registrar', { p_empresa: empresaId, p_sku: base.sku, p_chave: chave, p_plataforma: base.destino, p_conta: base.conta_ref, p_anuncio: base.anuncio_id, p_variacao: base.variacao_id, p_tmp10: Math.max(0, p.estoque_atual), p_plataforma_qtd: leitura.quantidade })
      } else if (await rpc('estoque_anuncio_tem_full', { p_empresa: empresaId, p_anuncio: base.anuncio_id, p_dias: 90 })) linha.situacao = 'full'
      else {
        linha.situacao = 'diferente'
        if (registrar) {
          const d = await rpc('estoque_divergencia_registrar', { p_empresa: empresaId, p_sku: base.sku, p_chave: chave, p_plataforma: base.destino, p_conta: base.conta_ref, p_anuncio: base.anuncio_id, p_variacao: base.variacao_id, p_tmp10: Math.max(0, p.estoque_atual), p_plataforma_qtd: leitura.quantidade })
          linha.divergencia_id = d && d.id; linha.ocorrencias = d && d.ocorrencias
        }
      }
      linhas.push(linha)
    }

    if (plataformas.includes('mercadolivre')) {
      const links = await q(sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, ml_user_id, sincronizar').eq('empresa_id', empresaId), 'vínculos ML')
      // 11/12/2026 — anúncio controlado por variação: o vínculo do anúncio inteiro não é conferido (cada variação é, com o SKU dela)
      const doFiltro = (links || []).filter((l) => l.ml_item_id && !comp.controladoPorVariacao(String(l.ml_item_id)) && filtra({ sku: l.sku, destino: 'mercadolivre', anuncio_id: String(l.ml_item_id), variacao_id: '' }))
      for (const v of comp.variacoes) {
        if (!filtra({ sku: v.sku, destino: 'mercadolivre', anuncio_id: String(v.anuncio_id), variacao_id: String(v.variacao_id) })) continue
        doFiltro.push({ sku: v.sku, account_nickname: v.conta_nome, ml_item_id: String(v.anuncio_id), ml_user_id: String(v.conta_ref), variacao_id: String(v.variacao_id) })
      }
      const porConta = new Map()
      for (const l of doFiltro) {
        const conta = (contas || []).find((c) => !ehShopee(c) && c.active === true && (l.ml_user_id ? String(c.ml_user_id) === String(l.ml_user_id) : c.nickname === l.account_nickname))
        const base = { sku: l.sku, destino: 'mercadolivre', conta_ref: l.ml_user_id ? String(l.ml_user_id) : `nick:${l.account_nickname}`, conta_nome: l.account_nickname, anuncio_id: String(l.ml_item_id), variacao_id: l.variacao_id || '', sincronizar: l.sincronizar }
        if (!conta) { await avaliar(base, { erro: 'conta do anúncio não conectada/ativa nesta empresa' }); continue }
        if (!porConta.has(conta.id)) porConta.set(conta.id, { conta, itens: [] })
        porConta.get(conta.id).itens.push(base)
      }
      for (const { conta, itens } of porConta.values()) {
        for (let i = 0; i < itens.length; i += 20) {
          const lote = itens.slice(i, i + 20)
          let mapa
          try { mapa = await ml.lerAnuncios(conta, [...new Set(lote.map((x) => x.anuncio_id))]) } catch (e) { mapa = null; for (const b of lote) await avaliar(b, { erro: e.message }) }
          // variação vinculada: a leitura em lote pode não trazer os atributos das variações (SKU) — lê o anúncio com
          // include_attributes=all, uma vez por anúncio (só GET)
          const detalhe = new Map()
          if (mapa) for (const b of lote) {
            if (!b.variacao_id) continue
            const l0 = mapa.get(b.anuncio_id)
            if (!l0 || l0.erro || detalhe.has(b.anuncio_id)) continue
            const v0 = (l0.variacoes_detalhe || []).find((x) => x.id === b.variacao_id)
            if (v0 && v0.sku) continue
            try { detalhe.set(b.anuncio_id, { ...l0, ...(await ml.lerVariacoes(conta, b.anuncio_id)), user_product_id: l0.user_product_id }) } catch (e) { detalhe.set(b.anuncio_id, { erro: e.message }) }
          }
          if (mapa) for (const b of lote) await avaliar(b, b.variacao_id ? leituraDaVariacao(detalhe.get(b.anuncio_id) || mapa.get(b.anuncio_id), b.variacao_id) : mapa.get(b.anuncio_id), conta)
          progresso(linhas.length)
          await dormir(esperaEntreEnviosMs)
        }
      }
    }
    if (plataformas.includes('shopee')) {
      const links = await q(sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', empresaId), 'vínculos Shopee')
      const doFiltro = (links || []).filter((l) => l.item_id && filtra({ sku: l.sku, destino: 'shopee', anuncio_id: String(l.item_id), variacao_id: l.model_id ? String(l.model_id) : '' }))
      const porLoja = new Map()
      for (const l of doFiltro) {
        const conta = (contas || []).find((c) => ehShopee(c) && c.active === true && String(c.ml_user_id) === String(l.shop_id))
        const base = { sku: l.sku, destino: 'shopee', conta_ref: String(l.shop_id), conta_nome: conta ? conta.nickname : String(l.shop_id), anuncio_id: String(l.item_id), variacao_id: l.model_id ? String(l.model_id) : '', sincronizar: l.sincronizar }
        if (!conta) { await avaliar(base, { erro: 'loja Shopee não conectada/ativa nesta empresa' }); continue }
        if (!porLoja.has(conta.id)) porLoja.set(conta.id, { conta, simples: [], variacoes: new Map() })
        const g = porLoja.get(conta.id)
        if (base.variacao_id) { if (!g.variacoes.has(base.anuncio_id)) g.variacoes.set(base.anuncio_id, []); g.variacoes.get(base.anuncio_id).push(base) } else g.simples.push(base)
      }
      for (const { conta, simples, variacoes } of porLoja.values()) {
        for (let i = 0; i < simples.length; i += 20) {
          const lote = simples.slice(i, i + 20)
          let mapa
          try { mapa = await shopee.lerItens(conta, [...new Set(lote.map((x) => x.anuncio_id))]) } catch (e) { mapa = null; for (const b of lote) await avaliar(b, { erro: e.message }) }
          if (mapa) for (const b of lote) await avaliar(b, mapa.get(b.anuncio_id) || { erro: 'item não devolvido pela Shopee' })
          progresso(linhas.length); await dormir(esperaEntreEnviosMs)
        }
        for (const [itemId, bases] of variacoes) {
          let mapa
          try { mapa = await shopee.lerModelos(conta, itemId) } catch (e) { mapa = null; for (const b of bases) await avaliar(b, { erro: e.message }) }
          if (mapa) for (const b of bases) await avaliar(b, mapa.get(b.variacao_id) || { erro: 'variação não devolvida pela Shopee' })
          progresso(linhas.length); await dormir(esperaEntreEnviosMs)
        }
      }
    }
    const resumo = {}
    for (const l of linhas) resumo[l.situacao] = (resumo[l.situacao] || 0) + 1
    const ordem = { diferente: 0, erro_leitura: 1, em_envio: 2, full: 3, variacao_ml: 4, sem_estoque_oficial: 5, sem_produto: 6, sku_duplicado: 7, desligado: 8, igual: 9 }
    linhas.sort((a, b) => (ordem[a.situacao] ?? 9) - (ordem[b.situacao] ?? 9) || String(a.sku).localeCompare(String(b.sku)))
    return { total: linhas.length, resumo, linhas }
  }

  // Conferência em segundo plano (uma por empresa)
  const trabalhos = new Map()
  function iniciarConferencia(empresaId, opcoes = {}) {
    const atual = trabalhos.get(empresaId)
    if (atual && atual.rodando) return atual
    const t = { rodando: true, iniciado_em: new Date().toISOString(), terminado_em: null, lidos: 0, resultado: null, erro: null }
    trabalhos.set(empresaId, t)
    conferir({ ...opcoes, empresaId, progresso: (n) => { t.lidos = n } })
      .then((r) => { t.resultado = { ...r, linhas: r.linhas.slice(0, 5000) } })
      .catch((e) => { t.erro = e.message; log(`❌ [ESTOQUE] conferência ${empresaId}: ${e.message}`) })
      .finally(() => { t.rodando = false; t.terminado_em = new Date().toISOString() })
    return t
  }
  const statusConferencia = (empresaId) => trabalhos.get(empresaId) || { rodando: false, resultado: null }

  // Rotina automática: confere todas as empresas que têm vínculo (só lê; divergência sem duplicar)
  async function conferirTodas({ plataformas }) {
    const vinc = plataformas.includes('shopee') && plataformas.length === 1 ? 'product_shopee_links' : 'product_ml_links'
    const ids = new Set()
    for (let de = 0; ; de += 1000) {
      const lote = await q(sb.from(vinc).select('empresa_id').range(de, de + 999), 'empresas com vínculo')
      for (const l of (lote || [])) if (l.empresa_id) ids.add(l.empresa_id)
      if (!lote || lote.length < 1000) break
    }
    const res = {}
    for (const id of ids) {
      try { const r = await conferir({ empresaId: id, plataformas, registrar: true }); res[id] = r.resumo } catch (e) { res[id] = { erro: e.message }; log(`❌ [ESTOQUE] conferência automática ${id}: ${e.message}`) }
    }
    return res
  }

  // ── Ações explícitas ────────────────────────────────────────────────────────────────────────────────────
  // ── Sincronizar Agora: PRÉVIA (o que será processado) e ENVIO para a fila em lote ──────────────────────
  // Regra central mantida: o SKU é a unidade; TODOS os anúncios vinculados ao SKU recebem o mesmo número do TMP10.
  function listaDeSkus(skus) {
    const lista = [...new Set((Array.isArray(skus) ? skus : []).map((s) => String(s).trim()).filter(Boolean))]
    if (!lista.length) throw Object.assign(new Error('Escolha pelo menos um produto.'), { status: 400 })
    if (lista.length > 200) throw Object.assign(new Error('No máximo 200 produtos por vez.'), { status: 400 })
    return lista
  }
  async function lerTodos(montar, contexto) { // pagina de 1000 em 1000 (limite padrão da API do banco)
    const todos = []
    for (let de = 0; ; de += 1000) {
      const lote = await q(montar().range(de, de + 999), contexto)
      todos.push(...(lote || []))
      if (!lote || lote.length < 1000) return todos
    }
  }
  // Destinos (anúncio/variação) dos SKUs — MESMA regra da fila: ML com ml_item_id; Shopee com item_id e shop_id;
  // o mesmo anúncio ligado a 2 SKUs conta UMA vez (fica com o 1º SKU em ordem alfabética, como no banco).
  async function destinosDosSkus(empresaId, lista, g) {
    // agrupamento: o anúncio vai com o produto que ele representa HOJE (principal); SKU agrupado em outro não leva anúncio
    const consulta = [...new Set(lista.flatMap((sku) => [...g.originais(sku)]))]
    const ml = await lerTodos(() => sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, ml_user_id, sincronizar, ml_variation_id').eq('empresa_id', empresaId).in('sku', consulta), 'vínculos ML')
    const sh = await lerTodos(() => sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', empresaId).in('sku', consulta), 'vínculos Shopee')
    const pedidos = new Set(lista)
    const porChave = new Map()
    const add = (d) => { if (!pedidos.has(d.sku)) return; const atual = porChave.get(d.chave); if (!atual || String(d.sku) < String(atual.sku)) porChave.set(d.chave, d) }
    for (const l of ml) {
      if (!l.ml_item_id) continue
      const conta_ref = l.ml_user_id ? String(l.ml_user_id) : `nick:${l.account_nickname}`
      add({ sku_original: l.sku, sku: g.skuEfetivo('mercadolivre', String(l.ml_item_id), '', l.sku), destino: 'mercadolivre', conta_ref, conta_nome: l.account_nickname, anuncio_id: String(l.ml_item_id), variacao_id: '', sincronizar: l.sincronizar, ml_variation_id: l.ml_variation_id,
        chave: `mercadolivre:${conta_ref}:${l.ml_item_id}:` })
    }
    for (const l of sh) {
      if (!l.item_id || !l.shop_id) continue
      const variacao_id = l.model_id ? String(l.model_id) : ''
      add({ sku_original: l.sku, sku: g.skuEfetivo('shopee', String(l.item_id), variacao_id, l.sku), destino: 'shopee', conta_ref: String(l.shop_id), anuncio_id: String(l.item_id), variacao_id, sincronizar: l.sincronizar,
        chave: `shopee:${l.shop_id}:${l.item_id}:${variacao_id}` })
    }
    return [...porChave.values()]
  }

  // PRÉVIA: só LÊ (banco + resultado da última conferência). Não grava nada, não chama ML/Shopee.
  async function previa({ empresaId, skus }) {
    const g = await grupos.carregar(empresaId)
    const lista = [...new Set(listaDeSkus(skus).map((sku) => g.principalDe(sku) || sku))]   // SKU agrupado → o principal
    const destinos = await destinosDosSkus(empresaId, lista, g)
    const produtos = new Map()
    for (const p of await lerTodos(() => sb.from('products').select('sku, estoque_atual').eq('empresa_id', empresaId).in('sku', lista), 'produtos')) {
      produtos.set(p.sku, produtos.has(p.sku) ? { duplicado: true } : p)
    }
    const contas = await q(sb.from('ml_accounts').select('nickname, ml_user_id, platform, active').eq('empresa_id', empresaId), 'contas')
    let full = new Set()
    try { full = (await fullMod.vendasFull(empresaId, destinos.map((d) => d.anuncio_id))).ids }   // sem a 22: usa a função da 21
    catch (e) { log(`[ESTOQUE] prévia sem a lista de Full: ${e.message}`) }
    const conf = statusConferencia(empresaId)
    const situacaoConf = new Map(((conf.resultado && conf.resultado.linhas) || []).map((l) => [l.chave, l.situacao]))
    const contaAtiva = (d) => (contas || []).some((c) => c.active === true && (d.destino === 'shopee'
      ? c.platform === 'shopee' && String(c.ml_user_id) === d.conta_ref
      : c.platform !== 'shopee' && (d.conta_ref.startsWith('nick:') ? c.nickname === d.conta_ref.slice(5) : String(c.ml_user_id) === d.conta_ref)))
    const categorias = { diferente: 0, igual: 0, bloqueado: 0, erro: 0, em_envio: 0, nao_conferido: 0 }
    const cfgAgora = await lerConfig(empresaId)
    let envioReal = 0, envioSimulado = 0
    const motivosBloqueio = {}
    const porSku = new Map(lista.map((sku) => [sku, { sku, anuncios: 0 }]))
    for (const d of destinos) {
      const p = produtos.get(d.sku)
      let cat, motivo = null
      if (!p) { cat = 'bloqueado'; motivo = 'produto não cadastrado' }
      else if (p.duplicado) { cat = 'bloqueado'; motivo = 'SKU duplicado' }
      else if (p.estoque_atual === null || p.estoque_atual === undefined) { cat = 'bloqueado'; motivo = 'sem estoque oficial no TMP10' }
      else if (d.sincronizar === false) { cat = 'bloqueado'; motivo = 'sincronização desligada no anúncio' }
      else if (full.has(d.anuncio_id)) { cat = 'bloqueado'; motivo = d.destino === 'shopee' ? 'FBS (Full da Shopee)' : 'Full' }
      else if (d.ml_variation_id) { cat = 'bloqueado'; motivo = 'variação no ML (precisa confirmar)' }
      else if (!contaAtiva(d)) { cat = 'bloqueado'; motivo = 'conta não conectada/ativa nesta empresa' }
      else if (d.destino === 'shopee' && shopee.ehSandbox() && !permitirSandbox) { cat = 'bloqueado'; motivo = 'Shopee em sandbox' }
      else {
        const sc = situacaoConf.get(d.chave)
        if (sc === 'diferente') cat = 'diferente'
        else if (sc === 'igual') cat = 'igual'
        else if (sc === 'erro_leitura') cat = 'erro'
        else if (sc === 'em_envio') cat = 'em_envio'
        else if (sc === 'full') { cat = 'bloqueado'; motivo = 'Full' }
        else if (sc === 'variacao_ml') { cat = 'bloqueado'; motivo = 'variação no ML (precisa confirmar)' }
        else if (sc) { cat = 'bloqueado'; motivo = sc }
        else cat = 'nao_conferido'
      }
      categorias[cat]++
      if (cat !== 'bloqueado') { if (decidirEnvio(cfgAgora, d.sku, { agrupado: !!(d.sku_original && d.sku_original !== d.sku), destino: d.destino }).real) envioReal++; else envioSimulado++ }
      if (motivo) motivosBloqueio[motivo] = (motivosBloqueio[motivo] || 0) + 1
      if (porSku.has(d.sku)) porSku.get(d.sku).anuncios++
    }
    const semAnuncio = [...porSku.values()].filter((x) => x.anuncios === 0).map((x) => x.sku)
    return {
      produtos: lista.length, produtos_com_anuncio: lista.length - semAnuncio.length, sem_anuncio: semAnuncio.slice(0, 50),
      anuncios: destinos.length, categorias, motivos_bloqueio: motivosBloqueio,
      // até quantos podem receber o número: todos menos os bloqueados (Full, conta, variação ML...). Os com "erro" na
      // última leitura entram na fila e são lidos de novo no envio; se a leitura do ML falhar, NÃO enviam.
      receberao_envio: destinos.length - categorias.bloqueado,
      envio_real: envioReal, envio_simulado: envioSimulado, // dos que podem receber: quantos de verdade x simulação (modo/piloto de AGORA)
      conferencia_em: conf.terminado_em || null, config: cfgAgora, envio_habilitado: envioHabilitado()
    }
  }

  // ENVIO para a fila: uma operação no banco para todos os SKUs (migração 22). Sem a 22, grava um a um como antes.
  async function sincronizar({ empresaId, skus, usuarioId }) {
    const g = await grupos.carregar(empresaId)
    const lista = [...new Set(listaDeSkus(skus).map((sku) => g.principalDe(sku) || sku))]   // SKU agrupado → o principal
    const motivo = `Sincronizar agora (usuário ${usuarioId || '-'})`
    let destinos = 0, modo = 'lote'
    // produtos principais COM anúncios agrupados: a função em lote do banco só conhece os vínculos — vão pelo caminho
    // anúncio a anúncio, que conhece o agrupamento. Os demais continuam no lote, exatamente como antes.
    const comGrupo = lista.filter((sku) => g.ehPrincipal(sku))
    for (const sku of comGrupo) destinos += await enfileirarSku(empresaId, sku, motivo)
    const resto = lista.filter((sku) => !g.ehPrincipal(sku))
    if (!resto.length) { agendarProcessamento(); return { skus: lista.length, destinos, modo: 'um_a_um', config: await lerConfig(empresaId), envio_habilitado: envioHabilitado() } }
    const r = await sb.rpc('estoque_fila_enfileirar_lote', { p_empresa: empresaId, p_skus: resto, p_motivo: motivo })
    if (r && r.error) {
      const faltaFuncao = r.error.code === 'PGRST202' || /estoque_fila_enfileirar_lote/.test(String(r.error.message || '')) && /(does not exist|Could not find)/i.test(String(r.error.message || ''))
      if (!faltaFuncao) throw new Error(`rpc estoque_fila_enfileirar_lote: ${r.error.message}`)
      log('[ESTOQUE] migração 22 ainda não aplicada — fila gravada anúncio por anúncio (mais lento, mesmo resultado)')
      modo = 'um_a_um'
      for (const sku of resto) destinos += await enfileirarSku(empresaId, sku, motivo)
    } else destinos += (r && r.data && r.data.destinos) || 0
    agendarProcessamento()
    return { skus: lista.length, destinos, modo, config: await lerConfig(empresaId), envio_habilitado: envioHabilitado() }
  }

  async function resolverDivergencia({ empresaId, id, acao, usuarioId, estoqueEsperado }) {
    // DESATIVADO (antes de qualquer leitura/gravação): o número da plataforma nunca substitui o estoque central
    if (acao === 'aceitar') throw Object.assign(new Error('"Aceitar o número da plataforma" foi desativado: o estoque central do TMP10 é a única fonte da quantidade física. Conte a peça e use "Revisar contagem", ou "Enviar número do TMP10" / "Ignorar".'), { status: 410, codigo: 'IMPORTACAO_PLATAFORMA_DESATIVADA' })
    const d = await q(sb.from('estoque_divergencias').select('*').eq('id', id).eq('empresa_id', empresaId).maybeSingle(), 'divergência')
    if (!d || !d.chave) throw Object.assign(new Error('Divergência não encontrada.'), { status: 404 })
    if (d.resolvido === true) throw Object.assign(new Error('Esta divergência já foi resolvida.'), { status: 409 })
    if (acao !== 'ignorar') {   // divergência antiga de um SKU que depois foi agrupado: não mexe no saldo congelado
      const principal = (await grupos.carregar(empresaId)).principalDe(d.sku)
      if (principal) throw Object.assign(new Error(`Esta divergência é de antes do agrupamento: o anúncio agora pertence a ${principal}. Clique em "Conferir de novo" — a nova conferência compara com o estoque de ${principal}.`), { status: 409 })
    }
    let movimento = null
    if (acao === 'enviar_tmp10') {
      await enfileirarSku(empresaId, d.sku, `Divergência ${d.id}: enviar número do TMP10`)
      agendarProcessamento()
    } else if (acao !== 'ignorar') throw Object.assign(new Error('Ação inválida.'), { status: 400 })
    await q(sb.from('estoque_divergencias').update({ resolvido: true, resolucao: acao === 'enviar_tmp10' ? 'enviado_tmp10' : 'ignorada',
      resolvido_em: new Date().toISOString(), resolvido_por: usuarioId || null }).eq('id', d.id).eq('empresa_id', empresaId), 'resolver divergência')
    return { ok: true, movimento }
  }

  async function salvarConfig({ empresaId, modo, skusPiloto, confirmacao, usuarioId }) {
    if (!['desligado', 'piloto', 'ativo'].includes(modo)) throw Object.assign(new Error('Modo inválido.'), { status: 400 })
    const skus = [...new Set((Array.isArray(skusPiloto) ? skusPiloto : []).map((s) => String(s).trim()).filter(Boolean))]
    if (skus.length > 20) throw Object.assign(new Error('No máximo 20 SKUs no piloto.'), { status: 400 })
    if (modo === 'piloto' && !skus.length) throw Object.assign(new Error('Informe o SKU do piloto.'), { status: 400 })
    if (modo === 'ativo' && confirmacao !== 'LIBERAR PARA TODOS') throw Object.assign(new Error('Para liberar para todos, digite exatamente: LIBERAR PARA TODOS'), { status: 400 })
    await q(sb.from('estoque_sync_config').upsert({ empresa_id: empresaId, modo, skus_piloto: skus, atualizado_em: new Date().toISOString(), atualizado_por: usuarioId || null }, { onConflict: 'empresa_id' }), 'salvar config')
    log(`[ESTOQUE] empresa ${empresaId}: modo de envio = ${modo}${skus.length ? ' (' + skus.join(', ') + ')' : ''} por ${usuarioId || '-'}`)
    return lerConfig(empresaId)
  }

  async function painel(empresaId) {
    const config = await lerConfig(empresaId)
    const fila = await q(sb.from('estoque_sync_fila').select('id, sku, destino, conta_ref, anuncio_id, variacao_id, status, quantidade_alvo, quantidade_enviada, quantidade_confirmada, tentativas, proxima_tentativa, ultimo_erro, atualizado_em, enviado_em').eq('empresa_id', empresaId).order('atualizado_em', { ascending: false }).limit(300), 'fila')
    const contagem = {}
    for (const f of (fila || [])) contagem[f.status] = (contagem[f.status] || 0) + 1
    // Divergências ATUAIS (uma por anúncio, com chave): no máximo 300, as mais repetidas primeiro.
    // Filtro "aberta" = NOT (resolvido IS TRUE): usa o índice parcial da migração 23 e lê só as linhas novas,
    // nunca as ~220 mil antigas. Se mesmo assim falhar, o painel continua (fila, modo e movimentos) e avisa.
    let divergencias = [], divergenciasErro = null
    try {
      divergencias = await q(sb.from('estoque_divergencias').select('id, sku, plataforma, conta_ref, anuncio_id, variacao_id, estoque_tmp10, estoque_ml, diferenca, ocorrencias, detectado_em, atualizado_em').eq('empresa_id', empresaId).not('chave', 'is', null).not('resolvido', 'is', true).order('ocorrencias', { ascending: false }).limit(300), 'divergências')
    } catch (e) {
      divergenciasErro = 'Não foi possível carregar as divergências agora.'
      log(`[ESTOQUE] painel: ${e.message}`)
    }
    const movimentos = await q(sb.from('estoque_movimentos').select('id, sku, estoque_anterior, estoque_novo, quantidade, origem, motivo, aplicado, observacao, criado_em').eq('empresa_id', empresaId).order('criado_em', { ascending: false }).limit(50), 'movimentos')
    return { config, envio_habilitado: envioHabilitado(), envio_shopee_habilitado: !!envioShopeeHabilitado(), shopee_sandbox: shopee.ehSandbox(), fila: fila || [], fila_contagem: contagem,
      divergencias: divergencias || [], divergencias_erro: divergenciasErro, divergencias_legado_abertas: await contarLegado(empresaId), movimentos: movimentos || [] }
  }

  // Quantidade de divergências ANTIGAS (sem chave, gravadas pela rotina antiga) ainda abertas — só informativo.
  // Não muda mais (a rotina antiga parou), então é contada no máximo 1 vez por hora por empresa, e nunca
  // derruba o painel: se a contagem falhar, mostra o último número conhecido (ou nada).
  const cacheLegado = new Map()
  async function contarLegado(empresaId) {
    const c = cacheLegado.get(empresaId)
    if (c && Date.now() - c.em < 60 * 60 * 1000) return c.valor
    try {
      const r = await sb.from('estoque_divergencias').select('id', { count: 'exact', head: true }).eq('empresa_id', empresaId).is('chave', null).not('resolvido', 'is', true)
      if (r && r.error) throw new Error(r.error.message)
      cacheLegado.set(empresaId, { valor: r.count, em: Date.now() })
      return r.count
    } catch (e) {
      log(`[ESTOQUE] painel: contagem das divergências antigas indisponível: ${e.message}`)
      if (c) { cacheLegado.set(empresaId, { valor: c.valor, em: Date.now() - 50 * 60 * 1000 }); return c.valor } // tenta de novo em ~10 min
      return null
    }
  }

  // 11/12/2026 — resultado do envio de UM produto (a tela mostra logo depois de salvar: atualizado / não atualizado e por quê)
  async function sincronizacaoDoProduto(empresaId, sku) {
    const s = String(sku || '').trim()
    if (!s) throw Object.assign(new Error('Informe o SKU.'), { status: 400 })
    const gP = await grupos.carregar(empresaId)
    const efetivo = gP.principalDe(s) || s
    // 11/12/2026 — anúncios dos KITS que usam este produto também aparecem (recebem estoque ÷ quantidade)
    const compP = await composicao.carregar(empresaId)
    const kitsP = [...new Set([...gP.originais(efetivo)].flatMap((x) => compP.kitsDoComponente(x)))]
    const fila = await q(sb.from('estoque_sync_fila').select('sku, destino, conta_ref, anuncio_id, variacao_id, status, quantidade_alvo, quantidade_enviada, quantidade_confirmada, ultimo_erro, atualizado_em')
      .eq('empresa_id', empresaId).in('sku', [efetivo, ...kitsP]).order('atualizado_em', { ascending: false }).limit(200), 'fila do produto')
    const contas = await q(sb.from('ml_accounts').select('nickname, ml_user_id').eq('empresa_id', empresaId), 'contas')
    const nome = (ref) => { const c = (contas || []).find((x) => String(x.ml_user_id) === String(ref)); return c ? c.nickname : ref }
    return { sku: efetivo, kits: kitsP, anuncios: (fila || []).map((f) => ({ sku: f.sku, kit: f.sku !== efetivo, plataforma: f.destino, conta: nome(f.conta_ref), anuncio_id: f.anuncio_id, variacao_id: f.variacao_id || '', status: f.status,
      quantidade: f.quantidade_alvo, confirmada: f.quantidade_confirmada, motivo: f.ultimo_erro ? String(f.ultimo_erro).replace(/^SIMULAÇÃO — enviaria \d+\. Não enviado: /, '').slice(0, 300) : null, atualizado_em: f.atualizado_em })) }
  }

  async function movimentosDoSku(empresaId, sku) {
    return q(sb.from('estoque_movimentos').select('*').eq('empresa_id', empresaId).eq('sku', String(sku)).order('criado_em', { ascending: false }).limit(200), 'movimentos do SKU')
  }

  async function liberarPausa({ empresaId, filaId }) {
    const f = await q(sb.from('estoque_sync_fila').select('id, status').eq('id', filaId).eq('empresa_id', empresaId).maybeSingle(), 'fila')
    if (!f) throw Object.assign(new Error('Item da fila não encontrado.'), { status: 404 })
    await q(sb.from('estoque_sync_fila').update({ status: 'pendente', tentativas: 0, proxima_tentativa: new Date().toISOString(), ultimo_erro: null, atualizado_em: new Date().toISOString() }).eq('id', filaId).eq('empresa_id', empresaId), 'liberar')
    agendarProcessamento()
    return { ok: true }
  }

  // DIAGNÓSTICO SHOPEE (só LÊ: banco + get_model_list/get_item_base_info + get_item_promotion). Não grava, não envia.
  // Para cada item/variação vinculado ao SKU: estoque do TMP10 × Shopee (disponível, reservado p/ promoção, seller_stock),
  // promoções que reservam estoque, a linha da fila e as últimas tentativas (com failure_list, request_id, classificação).
  async function diagnosticoShopee(empresaId, sku) {
    sku = String(sku || '').trim()
    if (!sku) throw Object.assign(new Error('informe o SKU'), { status: 400 })
    const g = await grupos.carregar(empresaId)
    const links = ((await q(sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', empresaId).in('sku', [...g.originais(sku)]), 'vínculos Shopee')) || [])
      .filter((l) => g.skuEfetivo('shopee', String(l.item_id), l.model_id ? String(l.model_id) : '', l.sku) === sku)   // anúncios que representam este produto hoje
    const contas = (await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', empresaId).eq('platform', 'shopee'), 'contas Shopee')) || []
    const prod = ((await q(sb.from('products').select('estoque_atual').eq('empresa_id', empresaId).eq('sku', sku), 'produto')) || [])[0]
    const estoqueTmp10 = prod ? prod.estoque_atual : null
    const alvo = estoqueTmp10 === null || estoqueTmp10 === undefined ? null : Math.max(0, inteiro(estoqueTmp10))
    const cfg = await lerConfig(empresaId)
    const anuncios = []
    for (const l of links) {
      const base = { item_id: String(l.item_id), model_id: l.model_id ? String(l.model_id) : '', shop_id: String(l.shop_id), sincronizar: l.sincronizar }
      const fila = (await q(sb.from('estoque_sync_fila').select('id, status, quantidade_alvo, quantidade_enviada, quantidade_confirmada, tentativas, ultimo_erro, atualizado_em')
        .eq('empresa_id', empresaId).eq('destino', 'shopee').eq('conta_ref', base.shop_id).eq('anuncio_id', base.item_id).eq('variacao_id', base.model_id), 'fila')) || []
      const logs = fila.length ? ((await q(sb.from('estoque_sync_log').select('criado_em, resultado, quantidade, http_status, resposta').eq('fila_id', fila[0].id)
        .order('criado_em', { ascending: false }).limit(5), 'tentativas')) || []) : []
      const tentativas = logs.map((g) => {
        const j = tentarJson(g.resposta)
        const o = j && typeof j === 'object' ? j : {}
        return { quando: g.criado_em, resultado: g.resultado, quantidade: g.quantidade, http_status: g.http_status, classificacao: o.classificacao || null,
          request_id: o.request_id ?? (o.resposta && o.resposta.request_id) ?? null, error: o.error ?? (o.resposta && o.resposta.error) ?? null,
          message: o.message ?? (o.resposta && o.resposta.message) ?? null,
          failure_list: o.failure_list || (o.resposta && o.resposta.response && o.resposta.response.failure_list) || [], texto: typeof j === 'string' ? j : null }
      })
      const linha = { ...base, sku_original: l.sku, fila: fila[0] || null, tentativas, envio_agora: decidirEnvio(cfg, sku, { agrupado: l.sku !== sku, destino: 'shopee' }) }
      const conta = contas.find((c) => c.active === true && String(c.ml_user_id) === base.shop_id)
      if (!conta) { anuncios.push({ ...linha, erro: 'loja Shopee não conectada/ativa nesta empresa', conclusao: { pode_enviar: false, motivo: 'loja não conectada' } }); continue }
      linha.loja = conta.nickname
      try {
        const mapa = base.model_id ? await shopee.lerModelos(conta, base.item_id) : await shopee.lerItens(conta, [base.item_id])
        const v = mapa.get(base.model_id || base.item_id)
        if (!v) linha.erro = 'item/variação não devolvido pela Shopee'
        else {
          const si = (v.bruto && v.bruto.stock_info_v2) || null
          linha.shopee = { total_available_stock: v.quantidade, total_reserved_stock: v.reservada,
            seller_stock: si && Array.isArray(si.seller_stock) ? si.seller_stock : null, shopee_stock: si && Array.isArray(si.shopee_stock) ? si.shopee_stock : null, stock_info_v2: si }
        }
      } catch (e) { linha.erro = `${ROTULO_CLASSE[CLASSIFICACAO[e.categoria]] || 'Erro'}: ${e.message}` }
      try {
        const { mapa, falhas } = await shopee.lerPromocoes(conta, [base.item_id])
        const todas = mapa.get(base.item_id) || []
        linha.promocoes = { lista: todas.filter((p) => !base.model_id || !p.model_id || p.model_id === base.model_id || p.model_id === '0'), falhas }
      } catch (e) { linha.promocoes = { erro: `${ROTULO_CLASSE[CLASSIFICACAO[e.categoria]] || 'Erro'}: ${e.message}` } }
      const res = linha.shopee ? linha.shopee.total_reserved_stock : null
      linha.conclusao = alvo === null ? { pode_enviar: false, motivo: 'produto sem estoque oficial no TMP10' }
        : linha.erro ? { pode_enviar: null, motivo: 'não foi possível ler a Shopee agora' }
        : res === null ? { pode_enviar: null, motivo: 'a Shopee não informou a reserva (total_reserved_stock); a decisão fica com a Shopee no envio' }
        : alvo < res ? { pode_enviar: false, motivo: `reserva de promoção ${res} maior que o estoque do TMP10 (${alvo}) — a Shopee recusa; reduza a reserva ou tire a variação da promoção` }
        : { pode_enviar: true, motivo: `estoque do TMP10 (${alvo}) cobre a reserva de promoção (${res})` }
      anuncios.push(linha)
    }
    return { sku, estoque_tmp10: estoqueTmp10, modo: cfg.modo, anuncios }
  }

  // TENTAR 1 VEZ (Shopee): recoloca SÓ este item na fila, uma vez. Passa por TODAS as proteções do processamento
  // (piloto/ativo, Full, conta, leitura antes, reserva). Recusa se o item já está na fila ou se houve envio há menos de 1 minuto.
  async function tentarShopeeUmaVez({ empresaId, filaId }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(filaId || ''))) throw Object.assign(new Error('Informe o item da fila (fila_id).'), { status: 400 })
    const f = await q(sb.from('estoque_sync_fila').select('id, sku, destino, status, conta_ref, anuncio_id, variacao_id').eq('id', filaId).eq('empresa_id', empresaId).maybeSingle(), 'fila')
    if (!f || f.destino !== 'shopee') throw Object.assign(new Error('Item da fila da Shopee não encontrado.'), { status: 404 })
    if (['pendente', 'enviando'].includes(f.status)) throw Object.assign(new Error('Este item já está na fila — aguarde o resultado.'), { status: 409 })
    const desde = new Date(Date.now() - 60000).toISOString()
    const recente = await q(sb.from('estoque_sync_log').select('id').eq('fila_id', filaId).not('http_status', 'is', null).gte('criado_em', desde).limit(1), 'tentativa recente')
    if ((recente || []).length) throw Object.assign(new Error('Houve um envio para este anúncio há menos de 1 minuto — aguarde antes de tentar de novo.'), { status: 429 })
    const gTentar = await grupos.carregar(empresaId)
    const envioAgora = decidirEnvio(await lerConfig(empresaId), f.sku, { agrupado: !!gTentar.doAnuncio('shopee', f.anuncio_id, f.variacao_id || ''), destino: 'shopee' })
    await q(sb.from('estoque_sync_fila').update({ status: 'pendente', tentativas: 0, proxima_tentativa: new Date().toISOString(), atualizado_em: new Date().toISOString() })
      .eq('id', filaId).eq('empresa_id', empresaId).not('status', 'in', '(pendente,enviando)'), 'tentar 1 vez')
    log(`🔁 [ESTOQUE] tentativa manual (1 vez) — fila ${filaId}, SKU ${f.sku}: ${envioAgora.real ? 'envio real' : 'simulação'} (${envioAgora.motivo})`)
    agendarProcessamento()
    return { ok: true, envio_agora: envioAgora }
  }

  // Ajuste em massa Marketplaces (ML e Shopee) → TMP10 — módulo separado, usa o MESMO caminho oficial (só LÊ as plataformas)
  const ajusteMassa = criarAjusteMassa({ sb, ml, shopee, grupos, q, rpc, movimentar, lerConfig, decidirEnvio, log, dormir: () => dormir(esperaEntreEnviosMs),
    limiteQuantidade: limiteAjusteMassa })

  // ── DIAGNÓSTICO DE ENVIO, ANÚNCIO POR ANÚNCIO (2026-11-25) — SÓ LEITURA (GET nas plataformas; nada gravado/enviado) ──
  // Para o produto (ou o principal dele): estoque CENTRAL, saldos congelados dos SKUs secundários (não são estoque oficial) e,
  // para cada anúncio que recebe o número do principal: papel, número na plataforma agora, classificação Full/FBS, o que a
  // fila faria AGORA (recebe N / simulado / bloqueado) e o último resultado da fila.
  async function diagnosticoEnvio({ empresaId, sku: sku0 }) {
    const g = await grupos.carregar(empresaId)
    const sku = g.principalDe(String(sku0 || '').trim()) || String(sku0 || '').trim()
    if (!sku) throw Object.assign(new Error('Informe o SKU.'), { status: 400 })
    const prods = await q(sb.from('products').select('sku, name, estoque_atual').eq('empresa_id', empresaId).eq('sku', sku), 'produto')
    if (!prods || !prods.length) throw Object.assign(new Error(`O produto ${sku} não está cadastrado.`), { status: 404 })
    const p = prods[0]; const alvo = p.estoque_atual === null || p.estoque_atual === undefined ? null : Math.max(0, inteiro(p.estoque_atual))
    const cfg = await lerConfig(empresaId)
    const membros = g.membros(sku)
    const secs = [...new Set(membros.map((m) => m.sku_original))]
    const congelados = secs.length ? (await q(sb.from('products').select('sku, estoque_atual').eq('empresa_id', empresaId).in('sku', secs), 'secundários')) || [] : []
    const destinos = await destinosDoSku(empresaId, sku, g)
    const fila = destinos.length ? (await q(sb.from('estoque_sync_fila').select('destino, conta_ref, anuncio_id, variacao_id, status, quantidade_alvo, quantidade_enviada, ultimo_erro, atualizado_em')
      .eq('empresa_id', empresaId).eq('sku', sku), 'fila')) || [] : []
    const contas = await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', empresaId), 'contas')
    const anuncios = []
    for (const d of destinos) {
      const membro = membros.find((m) => m.plataforma === d.destino && m.anuncio_id === d.anuncio_id && (m.variacao_id || '') === d.variacao_id)
      const linha = { plataforma: d.destino, conta_ref: d.conta_ref, anuncio_id: d.anuncio_id, variacao_id: d.variacao_id,
        papel: membro ? 'secundario' : 'principal', sku_vinculo: membro ? membro.sku_original : sku, estoque_central: alvo }
      const f = fila.find((x) => x.destino === d.destino && x.conta_ref === d.conta_ref && x.anuncio_id === d.anuncio_id && (x.variacao_id || '') === d.variacao_id)
      linha.fila = f ? { status: f.status, alvo: f.quantidade_alvo, enviado: f.quantidade_enviada, erro: f.ultimo_erro, em: f.atualizado_em } : null
      try {
        if (d.destino === 'mercadolivre') {
          const conta = (contas || []).find((c) => !ehShopee(c) && c.active === true && (d.conta_ref.startsWith('nick:') ? c.nickname === d.conta_ref.slice(5) : String(c.ml_user_id) === d.conta_ref))
          if (!conta) throw new Error('conta do anúncio não conectada/ativa')
          linha.conta = conta.nickname
          const l = (await ml.lerAnuncios(conta, [d.anuncio_id])).get(d.anuncio_id)
          if (!l || l.erro) throw new Error((l && l.erro) || 'anúncio não devolvido pelo ML')
          linha.plataforma_agora = l.quantidade
          if (l.variacoes > 1 && alvo !== 0) Object.assign(linha, { tipo: 'variacao', motivo: `anúncio com ${l.variacoes} variações vinculado como um produto — o TMP10 só envia o ZERO para todas; outros números precisam de um SKU por variação` })
          else { const c = await full.classificarEnvioML(conta, l, d.anuncio_id); Object.assign(linha, { tipo: c.tipo, motivo: c.motivo, inventory_id: c.inventory_id, logistica: c.logistica, full_total: c.full_total, user_product_id: c.user_product_id, consulta: c.consulta }) }
        } else {
          const conta = (contas || []).find((c) => ehShopee(c) && c.active === true && String(c.ml_user_id) === d.conta_ref)
          if (!conta) throw new Error('loja Shopee não conectada/ativa')
          linha.conta = conta.nickname
          const l = (await (d.variacao_id ? shopee.lerModelos(conta, d.anuncio_id) : shopee.lerItens(conta, [d.anuncio_id]))).get(d.variacao_id || d.anuncio_id)
          if (!l || l.erro) throw new Error((l && l.erro) || 'item não devolvido pela Shopee')
          linha.plataforma_agora = l.quantidade
          Object.assign(linha, l.fbs > 0 ? { tipo: 'fbs', motivo: `${l.fbs} unidade(s) no armazém da Shopee (FBS)` } : { tipo: 'normal', motivo: 'sem estoque no armazém da Shopee' + (l.reserva > 0 ? ` · reserva de promoção ${l.reserva}` : '') })
        }
        if (linha.tipo === 'normal' && await rpc('estoque_anuncio_tem_full', { p_empresa: empresaId, p_anuncio: d.anuncio_id, p_dias: 90 }))
          Object.assign(linha, { tipo: 'full', motivo: 'vendas Full/FBS nos últimos 90 dias' })
      } catch (e) { Object.assign(linha, { tipo: 'erro_consulta', consulta: 'anuncio', motivo: `leitura do anúncio falhou: ${e.message}`, plataforma_agora: linha.plataforma_agora ?? null }) }
      const decisao = decidirEnvio(cfg, sku, { agrupado: linha.papel === 'secundario', destino: linha.plataforma })
      linha.proximo_envio = alvo === null ? { acao: 'bloqueado', texto: 'produto sem estoque oficial' }
        : linha.tipo === 'erro_consulta' ? { acao: 'erro_consulta', texto: `não recebe agora (erro de consulta, NÃO é Full): ${linha.motivo}` }
        : linha.tipo !== 'normal' ? { acao: 'bloqueado', texto: `não recebe: ${linha.motivo}` }
        : !decisao.real ? { acao: 'simulado', texto: `enviaria ${alvo} — simulação: ${decisao.motivo}` }
        : linha.plataforma_agora === alvo ? { acao: 'igual', texto: `já mostra ${alvo}` }
        : { acao: 'envia', texto: `recebe ${alvo} (hoje ${linha.plataforma_agora ?? '—'})` }
      anuncios.push(linha)
    }
    // principal primeiro; resumo no topo; origem do saldo central (último movimento e último agrupamento com quantidade)
    anuncios.sort((a, b) => (a.papel === b.papel ? 0 : a.papel === 'principal' ? -1 : 1))
    const conta = (t) => anuncios.filter((a) => t(a)).length
    const resumo = { total: anuncios.length, anuncios_do_principal: conta((a) => a.papel === 'principal'), agrupados: conta((a) => a.papel === 'secundario'),
      normais_recebem: conta((a) => a.tipo === 'normal'), full_fbs: conta((a) => ['full', 'fbs'].includes(a.tipo)), erro_consulta: conta((a) => a.tipo === 'erro_consulta'),
      outros_bloqueios: conta((a) => !['normal', 'full', 'fbs', 'erro_consulta'].includes(a.tipo)),
      em_simulacao: conta((a) => a.proximo_envio.acao === 'simulado'), envio_real_agora: conta((a) => a.proximo_envio.acao === 'envia'), ja_iguais: conta((a) => a.proximo_envio.acao === 'igual') }
    const mov = ((await q(sb.from('estoque_movimentos').select('origem, estoque_anterior, estoque_novo, usuario_id, criado_em').eq('empresa_id', empresaId).eq('sku', sku).eq('aplicado', true).order('criado_em', { ascending: false }).limit(1), 'último movimento')) || [])[0] || null
    const evs = (await q(sb.from('estoque_agrupamento_eventos').select('acao, detalhe, criado_em').eq('empresa_id', empresaId).eq('produto_sku', sku).order('criado_em', { ascending: false }).limit(20), 'eventos')) || []
    const evSaldo = evs.find((e) => e.detalhe && e.detalhe.saldo) || null
    const atual = p.estoque_atual === null || p.estoque_atual === undefined ? null : Number(p.estoque_atual)
    const origemSaldo = { valor_oficial: p.estoque_atual, fonte: 'products.estoque_atual (estoque central do TMP10, lido agora)',
      ultimo_movimento: mov ? { origem: mov.origem, anterior: mov.estoque_anterior, novo: mov.estoque_novo, em: mov.criado_em } : null,
      ultimo_agrupamento_com_quantidade: evSaldo ? { acao: evSaldo.acao, modo: evSaldo.detalhe.saldo.modo, anterior: evSaldo.detalhe.saldo.anterior ?? null, novo: evSaldo.detalhe.saldo.novo, em: evSaldo.criado_em } : null,
      alerta: atual === null ? 'sem estoque oficial: registre a contagem física' : atual >= 999 ? `${atual} — 999 ou mais costuma ser número de preenchimento, não estoque físico: confira e registre a contagem física (✏️ Editar quantidade)` : atual < 0 ? 'negativo: registre a contagem física' : null }
    return { consultado_em: new Date().toISOString(), principal: { sku, nome: p.name, estoque_central: p.estoque_atual, origem_saldo: origemSaldo,
        sem_anuncio_proprio: resumo.anuncios_do_principal === 0 }, resumo, config: { modo: cfg.modo, skus_piloto: cfg.skus_piloto, envio_habilitado_no_servidor: !!envioHabilitado() },
      secundarios: congelados.map((x) => ({ sku: x.sku, saldo_congelado: x.estoque_atual, observacao: 'congelado: NÃO é estoque oficial, não é somado e não é enviado a nenhum anúncio' })),
      anuncios, observacao: 'Somente leitura: as plataformas só foram LIDAS; nada foi gravado, somado ou enviado.' }
  }

  // Estoque normal × Full por anúncio (migração 27): só LÊ o ML; grava só as tabelas do Full; nenhum saldo normal muda
  const full = criarFull({ sb, ml, grupos, q, rpc, log, dormir: () => dormir(esperaEntreEnviosMs) })
  const fullMod = full

  // Agrupar anúncios por produto principal (decisão manual; só grava o agrupamento — nenhum saldo muda aqui)
  // 07/12/2026: depois de salvar um agrupamento ou editar a quantidade do grupo, os anúncios afetados vão para a fila
  // (o principal com todos os anúncios dele + os SKUs dos anúncios que SAÍRAM do grupo, que voltam a usar o próprio estoque)
  async function sincronizarSkus(empresaId, skus, motivo) {
    let n = 0
    for (const sku of [...new Set((skus || []).filter(Boolean).map(String))]) n += await enfileirarSku(empresaId, sku, motivo)
    agendarProcessamento()
    return n
  }
  const agrupamento = criarAgrupamento({ sb, ml, shopee, grupos, q, rpc, lerConfig, ajusteMassa, full, log, dormir: () => dormir(esperaEntreEnviosMs), sincronizarSkus })

  // Diagnóstico único (só leitura) antes de agrupar — mesmas regras da prévia
  // Revisão manual auditada (contagem) e devolução recebida — nada automático
  const revisao = criarRevisao({ sb, q, grupos, movimentar, lerConfig, log })
  // Auditoria para ativar a sincronização (só leitura) — 08/12/2026
  // 11/12/2026 — kits como produtos "virtuais" (número calculado pelos componentes) para a auditoria e os problemas
  async function kitsVirtuais(empresaId, g = null, comp = null) {
    g = g || await grupos.carregar(empresaId); comp = comp || await composicao.carregar(empresaId)
    const r = []
    for (const kit of comp.todosKits()) {
      const k = await saldoDoKit(empresaId, kit, g, comp)
      r.push({ sku: kit, name: `Kit ${kit} (${comp.componentes(kit).map((c) => `${c.quantidade} × ${c.componente}`).join(' + ')})`, estoque_atual: k.bloqueio ? null : k.alvo, kit: true, kit_bloqueio: k.bloqueio || null, kit_detalhe: k.detalhe || null })
    }
    return r
  }
  const ativacao = criarAtivacao({ sb, q, grupos, composicao, kitsVirtuais, conferir, full, lerConfig, envioHabilitado, envioShopeeHabilitado, log })
  // 🔄 Sincronizar TODO o estoque — botão único (09/12/2026): verifica, atualiza em lotes, tenta de novo, pode interromper
  const problemas = criarProblemas({ sb, q, ativacao, log })   // 🩺 problemas da sincronização (só leitura) — 10/12/2026
  const sincronizacaoTotal = criarSincronizacaoTotal({ sb, q, rpc, conferir, processarFila, lerConfig, envioHabilitado, log, ...(opcoesSincronizacaoTotal || {}) })
  // 🧩 Variações, kits e vendas sem baixa — cadastro (11/12/2026): só grava nas tabelas da migração 31 e em products (sem estoque)
  const gestaoComposicao = criarGestaoComposicao({ sb, q, ml, composicao, grupos, enfileirarSku, kitsVirtuais, agendar: () => agendarProcessamento(), log })
  const diagnostico = criarDiagnostico({ sb, ml, grupos, q, lerConfig, envioHabilitado, agrupamento, ajusteMassa, full, log })

  return { composicao, gestaoComposicao, kitsVirtuais, saldoDoKit, grupos, agrupamento, full, diagnostico, revisao, ativacao, sincronizacaoTotal, problemas, registrarPendenciaVenda, ajusteMassa, diagnosticoShopee, tentarShopeeUmaVez, movimentar, registrarVenda, registrarCancelamento, ajustar, estoqueInicial, enfileirarSku, processarMovimentosPendentes, processarFila, processarItem,
    conferir, iniciarConferencia, statusConferencia, conferirTodas, previa, sincronizar, diagnosticoEnvio, resolverDivergencia, salvarConfig, lerConfig, painel,
    movimentosDoSku, sincronizacaoDoProduto, liberarPausa, agendarProcessamento }
}

module.exports = { skuNaLista, criarServicoEstoque, ESPERAS, MAX_TENTATIVAS, LIMITE_LOOP }
