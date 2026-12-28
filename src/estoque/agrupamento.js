// Estoque Central — AGRUPAR ANÚNCIOS POR PRODUTO PRINCIPAL (operação administrativa, decisão MANUAL).
//
// O sistema NUNCA agrupa sozinho (nem por nome, imagem, SKU parecido...). O administrador escolhe o produto principal e
// marca os anúncios que conferiu serem a MESMA peça física. Aqui só se: lista o catálogo de anúncios (vínculos que o TMP10
// já importou), lê ao vivo (só leitura) título/imagem/variações, monta a PRÉVIA com bloqueios e alertas e grava pela
// função atômica do banco (migração 26) depois do "CONFIRMAR AGRUPAMENTO".
//
// NADA É SOMADO, ZERADO OU COPIADO, NADA VAI PARA A FILA E NADA É ENVIADO. Ao agrupar (com anúncios entrando) a QUANTIDADE
// FÍSICA DO PRINCIPAL é obrigatória (migração 28, numa transação só com o agrupamento):
//   • "confirmar"  — o saldo central já está correto (0 a 998): nenhum movimento; fica no histórico do grupo que você confirmou;
//   • "contagem"   — quantidade CONFERIDA: um movimento oficial 'revisao_contagem' (usuário, data, anterior, nova, diferença,
//                    motivo). Nunca vem do Mercado Livre/Shopee nem da soma dos anúncios secundários.
// "Editar quantidade" de um grupo usa o mesmo registro. Nenhum dos dois põe nada na fila de envio.
//
// BLOQUEIA (não deixa confirmar) quando:
//   • principal: não cadastrado / duplicado / sem estoque oficial · já agrupado em outro principal · está no PILOTO
//     (anúncios novos passariam a receber envio real sem decisão sua)
//   • anúncio: não encontrado no catálogo · conta/loja não conectada · já está em OUTRO agrupamento · vínculo ligado a mais
//     de um SKU · vínculo ML com variação / anúncio ML com variações (decisão: fora desta versão) · item Shopee com
//     variações vinculado sem model_id · item Shopee sem variação ligado também a outros SKUs · SKU declarado no anúncio
//     (ao vivo) diferente do SKU original do vínculo · leitura ao vivo falhou
//   • SKU original: é produto principal de outro grupo (não encadeia) · tem anúncios que ficariam FORA do grupo (tudo ou
//     nada: um SKU original nunca fica dividido entre dois produtos)
//   • variações diferentes do mesmo item Shopee no mesmo produto (inclusive contra os anúncios do próprio principal)
//   • pedidos ainda NÃO importados dos anúncios que entram ou saem · falha ao consultar os pedidos · divergência NÃO
//     resolvida dos SKUs que entram
//   • desfazer/remover: remover só parte dos anúncios de um SKU original
//   • anúncio FULL do ML (inventory_id) cujo saldo Full NÃO pôde ser consultado agora (sem confirmar o Full, não agrupa)
// ALERTA (mostra, você decide): saldo do SKU original que fica CONGELADO (não é somado) · vendas sem baixa (pendências) ·
//   Full/FBS (o saldo Full fica NO ANÚNCIO: não é somado ao principal nem aos outros anúncios) · reserva de promoção · sincronização desligada · modo ATIVO (o estoque do principal irá aos anúncios na
//   próxima movimentação). Em PILOTO, anúncio agrupado NUNCA recebe envio real (servico.decidirEnvio).
const crypto = require('crypto')
const { classificarDivergencia, codificar, tipoPedido } = require('./regrasDiagnostico')
const ROT = { mercadolivre: 'ML', shopee: 'Shopee' }
const erroHttp = (msg, status, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const ehUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''))
const chaveDe = (a) => `${a.plataforma}|${a.conta_ref}|${a.anuncio_id}|${a.variacao_id || ''}`
const JANELA_DIAS = 30

function criarAgrupamento({ sb, ml, shopee, grupos, q, rpc, lerConfig, ajusteMassa, full = null, log = console.log, agora = () => new Date(), dormir = () => Promise.resolve(), sincronizarSkus = null }) {
  // 07/12/2026 — REGRA NOVA: salvar o agrupamento / editar a quantidade é alteração manual de estoque → fila de sincronização.
  // Nunca derruba a gravação: se enfileirar falhar, o agrupamento continua gravado e o erro vai para o log.
  async function sincronizarDepois(empresaId, skus, motivo) {
    if (!sincronizarSkus) return 0
    try { return await sincronizarSkus(empresaId, skus, motivo) } catch (e) { log(`⚠️ [ESTOQUE] agrupamento gravado, mas não entrou na fila de sincronização: ${e.message}`); return 0 }
  }
  async function lerTodos(montar, contexto) {
    const todos = []
    for (let de = 0; ; de += 1000) {
      const lote = await q(montar().range(de, de + 999), contexto)
      todos.push(...(lote || []))
      if (!lote || lote.length < 1000) return todos
    }
  }
  const pedacos = (l, n) => { const r = []; for (let i = 0; i < l.length; i += n) r.push(l.slice(i, i + n)); return r }
  async function contasDaEmpresa(empresaId) {
    return (await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', empresaId), 'contas')) || []
  }
  async function produtosMap(empresaId, skus = null) {
    const lista = skus ? await (async () => { const r = []; for (const l of pedacos([...new Set(skus)], 300)) r.push(...((await q(sb.from('products').select('id, sku, name, estoque_atual, photo').eq('empresa_id', empresaId).in('sku', l), 'produtos')) || [])); return r })()
      : await lerTodos(() => sb.from('products').select('id, sku, name, estoque_atual, photo').eq('empresa_id', empresaId), 'produtos')
    const m = new Map()
    for (const p of lista) m.set(p.sku, m.has(p.sku) ? { ...m.get(p.sku), duplicado: true } : p)
    return m
  }

  // ── Catálogo: TODOS os anúncios que o TMP10 conhece (vínculos), de todas as contas e lojas ─────────────────────────
  async function catalogo(empresaId, g, contas) {
    const linksML = await lerTodos(() => sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, ml_user_id, sincronizar, ml_variation_id').eq('empresa_id', empresaId), 'vínculos ML')
    const linksSh = await lerTodos(() => sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', empresaId), 'vínculos Shopee')
    const porChave = new Map()
    const skusDoAnuncio = new Map()   // plataforma|anuncio|variacao → Set(sku) (vínculo ambíguo)
    const doItemSh = new Map()        // item Shopee → [vínculos]
    const marcar = (k, sku) => { if (!skusDoAnuncio.has(k)) skusDoAnuncio.set(k, new Set()); skusDoAnuncio.get(k).add(sku) }
    for (const l of linksML) {
      if (!l.ml_item_id) continue
      const c = contas.filter((x) => x.platform !== 'shopee' && (l.ml_user_id ? String(x.ml_user_id) === String(l.ml_user_id) : x.nickname === l.account_nickname))
      const a = { plataforma: 'mercadolivre', conta_ref: l.ml_user_id ? String(l.ml_user_id) : `nick:${l.account_nickname}`, conta_nome: c.length === 1 ? c[0].nickname : l.account_nickname,
        conta_conectada: c.length === 1 && c[0].active === true, anuncio_id: String(l.ml_item_id), variacao_id: '', sku_original: l.sku, sincronizar: l.sincronizar,
        ml_variation_id: l.ml_variation_id || null, _conta: c.length === 1 ? c[0] : null }
      a.chave = chaveDe(a)
      marcar(`mercadolivre|${a.anuncio_id}|`, l.sku)
      if (porChave.has(a.chave)) { porChave.get(a.chave).outros_skus = [...new Set([...(porChave.get(a.chave).outros_skus || []), l.sku])]; continue }
      porChave.set(a.chave, a)
    }
    for (const l of linksSh) {
      if (!l.item_id || !l.shop_id) continue
      const c = contas.filter((x) => x.platform === 'shopee' && String(x.ml_user_id) === String(l.shop_id))
      const a = { plataforma: 'shopee', conta_ref: String(l.shop_id), conta_nome: c.length === 1 ? c[0].nickname : `loja ${l.shop_id}`, conta_conectada: c.length === 1 && c[0].active === true,
        anuncio_id: String(l.item_id), variacao_id: l.model_id ? String(l.model_id) : '', sku_original: l.sku, sincronizar: l.sincronizar, _conta: c.length === 1 ? c[0] : null }
      a.chave = chaveDe(a)
      marcar(`shopee|${a.anuncio_id}|${a.variacao_id}`, l.sku)
      const k = `${l.shop_id}|${l.item_id}`; if (!doItemSh.has(k)) doItemSh.set(k, []); doItemSh.get(k).push(a)
      if (porChave.has(a.chave)) { porChave.get(a.chave).outros_skus = [...new Set([...(porChave.get(a.chave).outros_skus || []), l.sku])]; continue }
      porChave.set(a.chave, a)
    }
    for (const a of porChave.values()) {
      const skus = skusDoAnuncio.get(`${a.plataforma}|${a.anuncio_id}|${a.variacao_id}`) || new Set([a.sku_original])
      a.ambiguo = skus.size > 1 ? [...skus].sort() : null
      if (a.plataforma === 'shopee') {
        const doItem = doItemSh.get(`${a.conta_ref}|${a.anuncio_id}`) || []
        a.item_misto = !a.variacao_id && doItem.some((o) => o.sku_original !== a.sku_original) ? [...new Set(doItem.map((o) => o.sku_original))].sort() : null
      }
      const gr = g.doAnuncio(a.plataforma, a.anuncio_id, a.variacao_id)
      a.grupo = gr ? { id: gr.id, produto_sku: gr.produto_sku } : null
    }
    return porChave
  }
  const publico = (a) => { const { _conta, ...resto } = a; return resto }

  // ── Leitura AO VIVO (só GET) de até 50 anúncios: título, imagem, quantidade, variações, SKU declarado ────────────
  async function lerAoVivo(lista) {
    const res = new Map()
    const ml1 = new Map(), shSimples = new Map(), shModelos = new Map()
    for (const a of lista) {
      if (!a._conta || !a.conta_conectada) { res.set(a.chave, { erro: 'conta/loja não conectada/ativa nesta empresa' }); continue }
      if (a.plataforma === 'mercadolivre') { if (!ml1.has(a._conta.id)) ml1.set(a._conta.id, { conta: a._conta, itens: [] }); ml1.get(a._conta.id).itens.push(a) }
      else if (a.variacao_id) { const k = `${a._conta.id}|${a.anuncio_id}`; if (!shModelos.has(k)) shModelos.set(k, { conta: a._conta, item: a.anuncio_id, itens: [] }); shModelos.get(k).itens.push(a) }
      else { if (!shSimples.has(a._conta.id)) shSimples.set(a._conta.id, { conta: a._conta, itens: [] }); shSimples.get(a._conta.id).itens.push(a) }
    }
    for (const { conta, itens } of ml1.values()) for (const lote of pedacos(itens, 20)) {
      let mapa = null, erro = null
      try { mapa = await ml.lerAnuncios(conta, [...new Set(lote.map((a) => a.anuncio_id))]) } catch (e) { erro = e.message }
      for (const a of lote) {
        const l = mapa ? mapa.get(a.anuncio_id) : null
        res.set(a.chave, !l ? { erro: erro || 'anúncio não devolvido pelo ML' } : l.erro ? { erro: l.erro }
          : { titulo: l.titulo ?? null, imagem: l.imagem ?? null, quantidade: l.quantidade, variacoes: l.variacoes || 0, sku_declarado: l.sku_declarado || a.anuncio_id, inventory_id: l.inventory_id || null })
      }
      await dormir()
    }
    const infoItens = new Map()   // nome/imagem/sku/has_model do item Shopee
    const lerInfo = async (conta, ids) => {
      for (const lote of pedacos(ids.filter((i) => !infoItens.has(`${conta.id}|${i}`)), 20)) {
        let mapa = null, erro = null
        try { mapa = await shopee.lerItens(conta, lote) } catch (e) { erro = e.message }
        for (const i of lote) infoItens.set(`${conta.id}|${i}`, mapa ? (mapa.get(i) || { erro: 'item não devolvido pela Shopee' }) : { erro })
        await dormir()
      }
    }
    for (const { conta, itens } of shSimples.values()) await lerInfo(conta, [...new Set(itens.map((a) => a.anuncio_id))])
    for (const { conta, item } of shModelos.values()) await lerInfo(conta, [item])
    const dadosItem = (b) => ({ titulo: b.item_name ?? null, imagem: b.image && Array.isArray(b.image.image_url_list) ? b.image.image_url_list[0] || null : null })
    const soma = (l) => (Array.isArray(l) ? l.reduce((t, x) => t + (Number(x && x.stock) || 0), 0) : null)
    for (const { conta, itens } of shSimples.values()) for (const a of itens) {
      const v = infoItens.get(`${conta.id}|${a.anuncio_id}`)
      if (!v || v.erro || v.quantidade === null || v.quantidade === undefined) { res.set(a.chave, { erro: (v && v.erro) || 'sem quantidade' }); continue }
      const b = v.bruto || {}; const si = b.stock_info_v2 || {}
      res.set(a.chave, { ...dadosItem(b), quantidade: v.quantidade, reserva: v.reservada ?? null, tem_variacao: !!v.tem_variacao, estoque_shopee: soma(si.shopee_stock),
        sku_declarado: String(b.item_sku || a.anuncio_id).trim() })
    }
    for (const { conta, item, itens } of shModelos.values()) {
      let mapa = null, erro = null
      try { mapa = await shopee.lerModelos(conta, item) } catch (e) { erro = e.message }
      const info = infoItens.get(`${conta.id}|${item}`) || {}
      for (const a of itens) {
        const v = mapa ? mapa.get(a.variacao_id) : null
        if (!v || v.quantidade === null || v.quantidade === undefined) { res.set(a.chave, { erro: erro || 'variação não devolvida pela Shopee' }); continue }
        const b = v.bruto || {}; const si = b.stock_info_v2 || {}
        res.set(a.chave, { ...dadosItem(info.bruto || {}), imagem: v.imagem || dadosItem(info.bruto || {}).imagem, variacao_nome: v.nome || null, quantidade: v.quantidade, reserva: v.reservada ?? null,
          estoque_shopee: soma(si.shopee_stock), sku_declarado: String(b.model_sku || `${a.anuncio_id}-${a.variacao_id}`).trim() })
      }
      await dormir()
    }
    return res
  }

  // ── Telas: produtos, anúncios, consulta ao vivo, grupos ────────────────────────────────────────────────────────────
  async function produtos({ empresaId, busca = '', limite = 50 }) {
    const g = await grupos.carregar(empresaId)
    const qb = String(busca || '').trim().toLowerCase()
    const prods = [...(await produtosMap(empresaId)).values()]
    const achados = prods.filter((p) => !qb || String(p.sku).toLowerCase().includes(qb) || String(p.name || '').toLowerCase().includes(qb))
      .sort((a, b) => String(a.sku).localeCompare(String(b.sku)))
    return { total: achados.length, produtos: achados.slice(0, Math.min(Number(limite) || 50, 200)).map((p) => ({ sku: p.sku, nome: p.name, estoque: p.estoque_atual, foto: p.photo || null,
      duplicado: !!p.duplicado, agrupado_em: g.principalDe(p.sku), anuncios_agrupados: g.membros(p.sku).length })) }
  }

  async function anuncios({ empresaId, plataforma = '', conta = '', busca = '', principal = '', pagina = 1, porPagina = 100 }) {
    const g = await grupos.carregar(empresaId)
    const contas = await contasDaEmpresa(empresaId)
    const cat = await catalogo(empresaId, g, contas)
    const prods = await produtosMap(empresaId, [...new Set([...cat.values()].map((a) => a.sku_original))])
    const qb = String(busca || '').trim().toLowerCase()
    let lista = [...cat.values()].map((a) => { const p = prods.get(a.sku_original); return { ...publico(a), produto_original: p ? { nome: p.name, estoque: p.estoque_atual, foto: p.photo || null } : null } })
    lista = lista.filter((a) => (!plataforma || a.plataforma === plataforma) && (!conta || a.conta_ref === conta)
      && (!qb || a.sku_original.toLowerCase().includes(qb) || a.anuncio_id.toLowerCase().includes(qb) || String((a.produto_original && a.produto_original.nome) || '').toLowerCase().includes(qb)))
    lista.sort((a, b) => a.sku_original.localeCompare(b.sku_original) || a.chave.localeCompare(b.chave))
    if (principal) for (const a of lista) a.do_principal = a.sku_original === principal
    const pp = Math.max(1, Math.min(Number(porPagina) || 100, 500)); const pg = Math.max(1, Number(pagina) || 1)
    const contasTela = contas.filter((c) => c.active === true).map((c) => ({ conta_ref: String(c.ml_user_id), nome: c.nickname, plataforma: c.platform === 'shopee' ? 'shopee' : 'mercadolivre' }))
    return { total: lista.length, pagina: pg, paginas: Math.max(1, Math.ceil(lista.length / pp)), contas: contasTela, anuncios: lista.slice((pg - 1) * pp, pg * pp) }
  }

  async function aoVivo({ empresaId, chaves }) {
    const ks = [...new Set((Array.isArray(chaves) ? chaves : []).map(String))]
    if (!ks.length) throw erroHttp('Escolha ao menos um anúncio.', 400)
    if (ks.length > 50) throw erroHttp('No máximo 50 anúncios por consulta ao vivo.', 400)
    const g = await grupos.carregar(empresaId)
    const cat = await catalogo(empresaId, g, await contasDaEmpresa(empresaId))
    const lista = ks.map((k) => cat.get(k)).filter(Boolean)
    const lidos = await lerAoVivo(lista)
    return { consultado_em: agora().toISOString(), anuncios: ks.map((k) => (cat.has(k) ? { chave: k, ...(lidos.get(k) || {}) } : { chave: k, erro: 'anúncio não encontrado no catálogo do TMP10' })),
      observacao: 'Somente leitura. Nada foi gravado, somado ou enviado.' }
  }

  async function listarGrupos({ empresaId }) {
    const g = await grupos.carregar(empresaId)
    const principais = [...new Set(g.linhas.map((l) => l.produto_sku))].sort()
    const prods = await produtosMap(empresaId, principais)
    return { grupos: principais.map((sku) => { const ms = g.membros(sku); const p = prods.get(sku)
      return { produto_sku: sku, nome: p ? p.name : null, estoque: p ? p.estoque_atual : null, foto: p ? p.photo || null : null, anuncios_agrupados: ms.length,
        skus_originais: [...new Set(ms.map((m) => m.sku_original))].sort(), plataformas: [...new Set(ms.map((m) => m.plataforma))], contas: [...new Set(ms.map((m) => `${ROT[m.plataforma]} ${m.conta_nome || m.conta_ref}`))] } }) }
  }

  async function detalheGrupo({ empresaId, produtoSku }) {
    const sku = String(produtoSku || '').trim(); if (!sku) throw erroHttp('Informe o produto principal.', 400)
    const g = await grupos.carregar(empresaId)
    const ms = g.membros(sku)
    const prods = await produtosMap(empresaId, [sku, ...ms.map((m) => m.sku_original)])
    const p = prods.get(sku)
    const eventos = (await q(sb.from('estoque_agrupamento_eventos').select('operacao_id, acao, usuario_id, adicionados, removidos, detalhe, criado_em').eq('empresa_id', empresaId).eq('produto_sku', sku).order('criado_em', { ascending: false }).limit(50), 'histórico')) || []
    const usuarios = [...new Set(eventos.map((e) => e.usuario_id).filter(Boolean))]
    const nomes = usuarios.length ? new Map(((await q(sb.from('users').select('id, name').eq('empresa_id', empresaId).in('id', usuarios), 'usuários')) || []).map((u) => [u.id, u.name])) : new Map()
    return { produto: p ? { sku, nome: p.name, estoque: p.estoque_atual, foto: p.photo || null } : { sku, nome: null, estoque: null }, agrupado_em: g.principalDe(sku),
      anuncios: ms.map((m) => { const o = prods.get(m.sku_original); return { id: m.id, chave: chaveDe(m), plataforma: m.plataforma, conta_ref: m.conta_ref, conta_nome: m.conta_nome, anuncio_id: m.anuncio_id,
        variacao_id: m.variacao_id, sku_original: m.sku_original, agrupado_em: m.criado_em, saldo_congelado_original: o ? o.estoque_atual : null } }),
      historico: eventos.map((e) => ({ ...e, usuario: nomes.get(e.usuario_id) || null })) }
  }

  // ── PRÉVIA (não grava nada) ──────────────────────────────────────────────────────────────────────────────────────
  async function previa({ empresaId, produtoSku, adicionar = [], remover = [] }) {
    const sku = String(produtoSku || '').trim()
    if (!sku) throw erroHttp('Escolha o produto principal.', 400)
    const add = [...new Set((Array.isArray(adicionar) ? adicionar : []).map(String))]
    const rem = [...new Set((Array.isArray(remover) ? remover : []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))]
    if (add.length > 500 || rem.length > 500) throw erroHttp('No máximo 500 anúncios por operação.', 400)
    const g = await grupos.carregar(empresaId)
    const contas = await contasDaEmpresa(empresaId)
    const cat = await catalogo(empresaId, g, contas)
    const cfg = await lerConfig(empresaId)
    // 2026-11-18: os outros anúncios do MESMO SKU original (mesmo produto físico, por definição) entram AUTOMATICAMENTE —
    // um SKU nunca fica dividido, e o usuário não precisa caçar cada anúncio. Anúncio já agrupado não é puxado.
    const incluidosAuto = []
    for (const k of [...add]) {
      const a = cat.get(k); if (!a || a.sku_original === sku) continue
      for (const b of cat.values()) if (b.sku_original === a.sku_original && !add.includes(b.chave) && !b.grupo) { add.push(b.chave); incluidosAuto.push(b) }
    }
    if (add.length > 500) throw erroHttp('No máximo 500 anúncios por operação.', 400)
    const bloqueios = [], alertas = []
    // sku (2026-11-16): SKU original a que o achado se refere, quando é de um SKU inteiro (ex.: divergências) — a tela usa
    // para oferecer "tirar da seleção". Não muda nenhuma regra: o bloqueio continua bloqueando.
    const bloq = (motivo, chave = null, skuDe = null) => bloqueios.push({ chave, motivo, sku: skuDe })
    const alerta = (motivo, chave = null, skuDe = null, codigo = null) => alertas.push({ chave, motivo, sku: skuDe, codigo })
    // AGRUPAMENTO SIMPLES (2026-11-18): o que NÃO mexe no estoque central nem libera envio é tratado AUTOMATICAMENTE — vira
    // aviso e vai para a auditoria do agrupamento. Nada é aceito, ignorado, resolvido ou enviado: divergência continua ABERTA,
    // Full nunca vira zero nem é somado, e o envio a Full/FBS continua bloqueado no servico.js antes de cada envio.
    const automaticos = []
    const automatico = (ref, codigo, motivo, chave, skuDe) => { automaticos.push({ ref, codigo, chave, sku: skuDe }); alerta(motivo, chave, skuDe, codigo) }
    // causa provável da falha na consulta do saldo Full (pelo texto do erro, que traz o código HTTP do ML) — só explica
    const causaFull = (erro) => { const e = String(erro || '')
      if (/aponta para outro anúncio/.test(e)) return 'o inventory_id é COMPARTILHADO com outro anúncio (comum quando há anúncio de catálogo e anúncio tradicional do mesmo produto no Full): o ML devolve o saldo ligado ao outro anúncio, por isso o TMP10 não usa o número aqui'
      if (/devolveu o inventory/.test(e)) return 'o ML devolveu outro inventory_id'
      if (/inconsistente|sem available_quantity/.test(e)) return 'resposta do ML incompleta ou inconsistente'
      if (/HTTP 401|sem token/.test(e)) return 'token da conta inválido ou vencido (reconecte a conta no TMP10)'
      if (/HTTP 403/.test(e)) return 'o ML recusou a consulta do Full para esta conta (HTTP 403 — permissão do aplicativo/conta)'
      if (/HTTP 429/.test(e)) return 'limite de chamadas do ML (HTTP 429) — tente de novo em alguns minutos'
      if (/HTTP 5\d\d|sem resposta|ECONN|ETIMEDOUT|timeout/i.test(e)) return 'ML instável ou sem resposta — tente de novo'
      return null }
    const nome = (a) => `${ROT[a.plataforma]} ${a.conta_nome || a.conta_ref} ${a.anuncio_id}${a.variacao_id ? '/' + a.variacao_id : ''}`
    if (incluidosAuto.length) alerta(`${incluidosAuto.length} anúncio(s) do mesmo SKU incluído(s) automaticamente (${incluidosAuto.slice(0, 10).map((b) => nome(b) + ' · ' + b.sku_original).join(' · ')}${incluidosAuto.length > 10 ? '…' : ''}) — um SKU nunca fica dividido`, null, null, 'AUTO_INCLUIDOS')

    // principal
    const membrosAtuais = g.membros(sku)
    const todosSkus = new Set([sku, ...membrosAtuais.map((m) => m.sku_original), ...add.map((k) => (cat.get(k) || {}).sku_original).filter(Boolean)])
    const prods = await produtosMap(empresaId, [...todosSkus])
    const p = prods.get(sku)
    if (!p) bloq(`o produto principal ${sku} não está cadastrado no TMP10`)
    else if (p.duplicado) bloq(`há mais de um produto com o SKU ${sku} no cadastro — corrija antes de agrupar`)
    // o estoque do principal vira o número de TODOS os anúncios do grupo: sem estoque oficial, negativo ou 999+ (provável
    // preenchimento) NÃO pode ser só confirmado — o agrupamento exige a quantidade contada fisicamente (campo obrigatório)
    else if (add.length && (p.estoque_atual === null || p.estoque_atual === undefined)) alerta(`o produto principal ${sku} não tem estoque oficial definido — para agrupar, informe a quantidade contada fisicamente (fica registrada no histórico)`)
    else if (add.length && Number(p.estoque_atual) >= 999) alerta(`o produto principal ${sku} tem ${p.estoque_atual} unidade(s) — 999 ou mais é provável número de preenchimento, não estoque físico. Para agrupar, informe a quantidade contada fisicamente`)
    else if (add.length && Number(p.estoque_atual) < 0) alerta(`o produto principal ${sku} está com estoque NEGATIVO (${p.estoque_atual}) — para agrupar, informe a quantidade contada fisicamente`)
    const absorvido = g.principalDe(sku)
    if (absorvido) bloq(`${sku} já está agrupado no produto principal ${absorvido} — escolha ${absorvido} como principal (agrupamentos não se encadeiam)`)
    if (add.length && cfg.modo === 'piloto' && (cfg.skus_piloto || []).includes(sku)) bloq(`${sku} está na lista do PILOTO (envio real). Anúncios novos passariam a receber envio real sem a sua decisão — tire ${sku} do piloto, agrupe, confira e decida depois`)

    // remover (desfazer/editar)
    const idsAtuais = new Map(membrosAtuais.map((m) => [m.id, m]))
    const removidos = []
    // ao remover, os outros anúncios agrupados do MESMO SKU saem juntos (automático)
    for (const id of [...rem]) { const m = idsAtuais.get(id); if (m) for (const o of membrosAtuais) if (o.sku_original === m.sku_original && !rem.includes(o.id)) rem.push(o.id) }
    for (const id of rem) { const m = idsAtuais.get(id); if (!m) bloq(`o anúncio #${id} não está (mais) agrupado em ${sku} — atualize a tela`); else removidos.push(m) }
    const ficam = membrosAtuais.filter((m) => !rem.includes(m.id))

    // adicionar
    const novos = []
    for (const k of add) {
      const a = cat.get(k)
      if (!a) { bloq(`anúncio ${k.split('|').slice(2).join('/')} não encontrado entre os vínculos do TMP10 (importe o anúncio primeiro)`, k); continue }
      if (a.grupo && a.grupo.produto_sku === sku && !rem.includes(a.grupo.id)) { alerta(`${nome(a)} já faz parte deste agrupamento — ignorado`, k); continue }
      if (a.grupo && a.grupo.produto_sku !== sku) { bloq(`${nome(a)} já está agrupado em ${a.grupo.produto_sku} — desfaça lá antes`, k); continue }
      if (a.sku_original === sku) { alerta(`${nome(a)} já é um anúncio do próprio ${sku} (mesmo SKU) — não precisa agrupar`, k); continue }
      novos.push(a)
    }
    const finais = [...ficam.map((m) => ({ ...m, chave: chaveDe(m), atual: true })), ...novos]

    for (const a of novos) {
      if (!a.conta_conectada) bloq(`${nome(a)}: conta/loja não conectada ou inativa nesta empresa`, a.chave)
      if (a.ambiguo || a.outros_skus) bloq(`${nome(a)} está vinculado a mais de um SKU (${[...new Set([...(a.ambiguo || []), a.sku_original, ...(a.outros_skus || [])])].join(', ')}) — vínculo ambíguo; corrija o vínculo antes`, a.chave)
      if (a.item_misto) bloq(`${nome(a)}: item Shopee vinculado sem variação, mas o mesmo item também está ligado a ${a.item_misto.filter((s) => s !== a.sku_original).join(', ')} — não dá para saber a peça`, a.chave)
      if (a.ml_variation_id) bloq(`${nome(a)}: vínculo com variação do Mercado Livre — fora desta versão (o pedido do ML não traz a variação)`, a.chave)
      if (g.ehPrincipal(a.sku_original)) bloq(`${a.sku_original} (de ${nome(a)}) é produto principal de outro agrupamento — desfaça aquele antes (agrupamentos não se encadeiam)`, a.chave)
      if (a.sincronizar === false) alerta(`${nome(a)}: sincronização desligada neste vínculo — o anúncio não receberá envio`, a.chave)
    }

    // SKU original: tudo ou nada (nunca fica dividido entre dois produtos)
    const chavesFinais = new Set(finais.map((a) => a.chave))
    // variações DIFERENTES do mesmo item Shopee no mesmo produto (inclui os anúncios do próprio principal): são peças
    // com estoque independente na Shopee (cor/tamanho/kit) — nunca a mesma peça física
    const doPrincipal = [...cat.values()].filter((a) => a.sku_original === sku && a.plataforma === 'shopee')
    const porItemSh = new Map()
    for (const a of [...finais.filter((x) => x.plataforma === 'shopee'), ...doPrincipal]) {
      const k = `${a.conta_ref}|${a.anuncio_id}`; if (!porItemSh.has(k)) porItemSh.set(k, new Set()); porItemSh.get(k).add(a.variacao_id || '')
    }
    for (const [k, vs] of porItemSh) if (vs.size > 1) bloq(`o item Shopee ${k.split('|')[1]} entraria com ${vs.size} variações diferentes (${[...vs].map((v) => v || 'sem variação').join(', ')}) no mesmo produto — cada variação é uma peça diferente (cor/tamanho/kit); escolha só a variação que é este produto`)
    const doSku = new Map()
    for (const a of cat.values()) { if (!doSku.has(a.sku_original)) doSku.set(a.sku_original, []); doSku.get(a.sku_original).push(a) }
    const originaisFinais = [...new Set(finais.map((a) => a.sku_original))]
    for (const x of originaisFinais) {
      const fora = (doSku.get(x) || []).filter((a) => !chavesFinais.has(a.chave))
      if (fora.length) bloq(`o SKU ${x} também tem ${fora.length} anúncio(s) fora deste agrupamento (${fora.slice(0, 5).map(nome).join(' · ')}${fora.length > 5 ? '…' : ''}). Um SKU original não pode ficar dividido: inclua todos ou corrija o SKU nos anúncios`)
    }
    for (const x of new Set(removidos.map((m) => m.sku_original))) {
      const restam = ficam.filter((m) => m.sku_original === x)
      if (restam.length) bloq(`remova juntos todos os anúncios do SKU ${x} (${restam.length} continuariam agrupados) — um SKU original não pode ficar dividido`)
    }

    // leitura AO VIVO dos anúncios que entram (só GET)
    const lidos = novos.length ? await lerAoVivo(novos.filter((a) => a.conta_conectada)) : new Map()
    // 2026-11-18: falha de leitura (rede/limite da plataforma) → 2ª tentativa automática antes de bloquear
    const falhasLeitura = novos.filter((a) => a.conta_conectada && lidos.get(a.chave) && lidos.get(a.chave).erro)
    if (falhasLeitura.length) {
      await new Promise((ok) => setTimeout(ok, 1500))
      const l2 = await lerAoVivo(falhasLeitura)
      for (const a of falhasLeitura) { const x = l2.get(a.chave); if (x && !x.erro) lidos.set(a.chave, x) }
    }
    for (const a of novos) {
      const l = lidos.get(a.chave); if (!l) continue
      a.ao_vivo = l
      if (l.erro) { bloq(`${nome(a)}: não foi possível ler agora, nem na 2ª tentativa (${l.erro}) — sem conferir, não agrupa. Tente salvar de novo em alguns minutos; se continuar, reconecte a conta`, a.chave); continue }
      if (a.plataforma === 'mercadolivre' && l.variacoes > 0) bloq(`${nome(a)} tem ${l.variacoes} variação(ões) no Mercado Livre — fora desta versão`, a.chave)
      if (a.plataforma === 'shopee' && !a.variacao_id && l.tem_variacao) bloq(`${nome(a)}: o item tem variações na Shopee, mas o vínculo está sem model_id — vincule a variação certa`, a.chave)
      if (l.sku_declarado !== a.sku_original) bloq(`${nome(a)} declara hoje o SKU "${l.sku_declarado}", diferente do vínculo "${a.sku_original}" — os pedidos chegariam com outro SKU; corrija o vínculo/anúncio antes`, a.chave)
      if (l.reserva > 0) alerta(`${nome(a)}: ${l.reserva} unidade(s) reservada(s) para promoção na Shopee — a fila nunca envia menos que a reserva`, a.chave)
      if (l.estoque_shopee > 0) alerta(`${nome(a)}: há estoque no armazém da Shopee (FBS) — esse anúncio não recebe envio do TMP10`, a.chave)
    }

    // Full/FBS (histórico de vendas — função estoque_anuncios_full, migração 22)
    let idsVendasFull = new Set()
    if (novos.length) {
      // sem a migração 22 a consulta usa a função da migração 21 (anúncio por anúncio): a conferência RODA mesmo assim
      try {
        const vf = full ? await full.vendasFull(empresaId, novos.map((a) => a.anuncio_id))
          : { ids: new Set(((await rpc('estoque_anuncios_full', { p_empresa: empresaId, p_dias: 90 })) || []).map((x) => String(typeof x === 'object' && x !== null ? Object.values(x)[0] : x))) }
        idsVendasFull = vf.ids
        for (const a of novos) if (vf.ids.has(a.anuncio_id)) alerta(`${nome(a)}: anúncio com vendas Full/FBS — não recebe envio; vendas Full não baixam o TMP10`, a.chave)
      } catch (e) {
        automatico('FULL_VENDAS', 'FULL_VENDAS_NAO_CONFERIDAS', `o histórico de vendas Full/FBS não pôde ser conferido agora (${e.message}). Não impede: antes de CADA envio o TMP10 confere de novo se o anúncio é Full/FBS e não envia a ele`)
      }
    }
    // Full do ML pela API (inventory_id + /inventories/{id}/stock/fulfillment) — SÓ LEITURA. O saldo Full fica NO ANÚNCIO.
    const novosML = novos.filter((a) => a.plataforma === 'mercadolivre' && a.ao_vivo && !a.ao_vivo.erro && !(a.ao_vivo.variacoes > 0))
    if (full && novosML.length) {
      const lidosFull = await full.lerAoVivo(novosML)
      for (const a of novosML) {
        const f = lidosFull.get(a.chave); if (!f) continue
        a.full = f
        if (f.situacao === 'atualizado' && f.total === 0 && f.logistica && f.logistica !== 'fulfillment') alerta(`${nome(a)}: Full habilitado SEM estoque no Full (inventory ${f.inventory_id}, total 0 confirmado; logística ${f.logistica}) — vende do depósito: recebe o estoque de ${sku} como os anúncios normais`, a.chave)
        else if (f.situacao === 'atualizado') {
          const conf = [f.validacao && f.validacao.inventory_confere ? 'inventory confere' : null, f.validacao && f.validacao.total_confere ? 'total = disponível + não disponível' : null,
            f.validacao && f.validacao.anuncio_confere ? 'anúncio confere nas referências do ML' : 'o ML não informou a referência do anúncio'].filter(Boolean).join(', ')
          alerta(`${nome(a)}: anúncio FULL (inventory ${f.inventory_id}) — saldo Full lido no ML: ${f.disponivel} disponível(is), ${f.nao_disponivel ?? '—'} não disponível(is), total ${f.total} (validado: ${conf}).${f.total === 0 ? ' Zero CONFIRMADO pela API: o armazém do ML não tem unidades deste anúncio agora.' : ''} Esse saldo fica NO ANÚNCIO: NÃO é somado ao ${sku} nem aos outros anúncios, NÃO altera o estoque normal, o TMP10 não envia estoque para ele e vendas Full não baixam o ${sku}`, a.chave)
        }
        else if (f.situacao === 'erro' && f.inventory_id) automatico(`FULL:${a.chave}`, 'FULL_NAO_LIDO', `${nome(a)}: anúncio FULL (inventory_id ${f.inventory_id}) — o saldo Full não foi lido agora (${f.erro})${causaFull(f.erro) ? ' — causa provável: ' + causaFull(f.erro) : ''}. Fica SEPARADO: não vira zero, não é somado ao ${sku} e o TMP10 não envia estoque para este anúncio`, a.chave, a.sku_original)
        else if (f.situacao === 'erro') automatico(`FULL:${a.chave}`, 'FULL_NAO_LIDO', `${nome(a)}: não foi possível consultar o Full deste anúncio agora (${f.erro}). Não impede: antes de CADA envio o TMP10 lê o anúncio e não envia a anúncio Full`, a.chave, a.sku_original)
        // inventory_id presente, mas o ML não informa o saldo (ex.: 404 — o anúncio pode ter saído do Full mantendo o identificador
        // antigo). Sem informação confiável da logística/saldo, NÃO agrupa: o anúncio fica fora até o ML confirmar.
        // 2026-11-16: o PRÓPRIO ML informa que a logística atual NÃO é Full (shipping.logistic_type ≠ 'fulfillment') e não tem
        // saldo Full para o inventory_id antigo (404) → anúncio que SAIU do Full. Pode agrupar (AVISO): o saldo não vira zero,
        // nada é somado, e o envio do estoque normal para ele continua bloqueado no servico.js enquanto o ML mostrar inventory_id.
        // Logística 'fulfillment' ou não informada continua BLOQUEANDO (abaixo).
        else if (f.situacao === 'indisponivel' && f.inventory_id && f.logistica && f.logistica !== 'fulfillment') alerta(`${nome(a)}: anúncio que SAIU DO FULL — o ML informa a logística "${f.logistica}" (não é Full) e não tem saldo Full para o inventory_id antigo ${f.inventory_id} (HTTP 404). Esse saldo NÃO é tratado como zero e NÃO é somado ao ${sku}. Sem estoque no Full, o anúncio vende do depósito e recebe o estoque de ${sku} como os anúncios normais`, a.chave)
        else if (f.situacao === 'indisponivel' && f.inventory_id) automatico(`FULL:${a.chave}`, 'FULL_NAO_LIDO', `${nome(a)}: anúncio com inventory_id ${f.inventory_id} (tratado como FULL) — o ML não informou o saldo Full (${f.erro}). Fica SEPARADO: não vira zero, não é somado ao ${sku} e o TMP10 não envia estoque para este anúncio enquanto o ML mostrar inventory_id`, a.chave, a.sku_original)
        else if (f.situacao === 'indisponivel') alerta(`${nome(a)}: Full indisponível para consulta (${f.erro}) — NÃO é tratado como zero`, a.chave)
      }
    }

    // saldos que ficam CONGELADOS (não são somados), vendas sem baixa e divergências abertas dos SKUs originais
    const originaisNovos = [...new Set(novos.map((a) => a.sku_original))]
    for (const x of originaisNovos) {
      const o = prods.get(x)
      if (o && o.duplicado) alerta(`há mais de um produto com o SKU ${x} no cadastro (o saldo dele fica congelado)`)
      else if (o && o.estoque_atual !== null && o.estoque_atual !== undefined && Number(o.estoque_atual) !== 0) alerta(`o produto ${x} tem ${o.estoque_atual} unidade(s) registradas. Esse saldo fica CONGELADO e NÃO é somado ao ${sku} (${p ? p.estoque_atual : '—'}). Se essas peças existem fisicamente e não estão contadas no ${sku}, ajuste o ${sku} manualmente depois`)
    }
    const divMantidas = []
    const desde = new Date(agora().getTime() - JANELA_DIAS * 86400000).toISOString()
    const envolvidos = [...new Set([...originaisNovos, ...removidos.map((m) => m.sku_original)])]
    if (envolvidos.length) {
      const sem = (await q(sb.from('estoque_movimentos').select('sku, referencia, observacao').eq('empresa_id', empresaId).eq('aplicado', false).in('origem', ['venda_mercadolivre', 'venda_shopee']).in('sku', envolvidos).gte('criado_em', desde).limit(200), 'vendas sem baixa')) || []
      for (const x of envolvidos) { const n = sem.filter((m) => m.sku === x).length; if (n) alerta(`o SKU ${x} tem ${n} venda(s) SEM baixa nos últimos ${JANELA_DIAS} dias (pendências) — confira o estoque do ${sku} depois`) }
      const div = (await q(sb.from('estoque_divergencias').select('id, sku, plataforma, conta_ref, anuncio_id, variacao_id, estoque_tmp10, estoque_ml, ocorrencias, detectado_em, atualizado_em').eq('empresa_id', empresaId).not('chave', 'is', null).not('resolvido', 'is', true).in('sku', envolvidos).limit(200), 'divergências')) || []
      // classificação ÚNICA (regrasDiagnostico.js — a mesma do diagnóstico completo), com a leitura AO VIVO dos anúncios que entram
      const porChaveNovo = new Map(novos.map((a) => [`${a.conta_ref}|${a.anuncio_id}|${a.variacao_id || ''}`, a]))
      const desc = (d) => `#${d.id} ${ROT[d.plataforma] || d.plataforma || '?'} ${d.anuncio_id || '?'}${d.variacao_id ? '/' + d.variacao_id : ''}: TMP10 ${d.estoque_tmp10 ?? '—'} × plataforma ${d.estoque_ml ?? '—'}${d.ocorrencias > 1 ? ` (${d.ocorrencias}×)` : ''}, desde ${d.detectado_em ? new Date(d.detectado_em).toISOString().slice(0, 10) : '—'}`
      const TEXTO = {
        full: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) antiga(s) em anúncio FULL confirmado pela API (${l.map(desc).join(' · ')}). Ela comparava o saldo Full com o estoque normal — não é divergência do estoque normal e NÃO bloqueia. Nada foi alterado: no painel do Estoque, use "Ignorar" nela (não use "Aceitar")`,
        obsoleta: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) que o anúncio já resolveu (${l.map((d) => desc(d) + ` → hoje o anúncio mostra ${d._vivo}`).join(' · ')}): o anúncio já mostra o número atual do TMP10 — NÃO bloqueia; "Conferir de novo" fecha`,
        reserva: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) com reserva de promoção maior que o TMP10 na Shopee (${l.map((d) => desc(d) + ` · reserva ${d._reserva}`).join(' · ')}) — a Shopee recusa o número do TMP10 enquanto a reserva existir`,
        preenchimento: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) em anúncio com número de preenchimento (999 ou mais) (${l.map((d) => desc(d) + ` → hoje ${d._vivo}`).join(' · ')}) — não é estoque físico`,
        tmp10_negativo: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) e o estoque normal do TMP10 está negativo (${prods.get(x) ? prods.get(x).estoque_atual : '—'}) (${l.map(desc).join(' · ')})`,
        sem_leitura: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) sem leitura atual do anúncio (${l.map((d) => desc(d) + (d._det ? ': ' + d._det : '')).join(' · ')}) — sem conferir, não decide`,
        fora: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) antiga(s) de anúncio que NÃO está nesta seleção (${l.map(desc).join(' · ')}) — o anúncio não está mais vinculado a ${x} nesta empresa (ou é de outra conta/variação), então não é lido nem agrupado`,
        real: (x, l) => `o SKU ${x} tem ${l.length} divergência(s) NÃO resolvida(s) (TMP10 × plataforma): ${l.map((d) => desc(d) + (d._vivo !== undefined ? ` → hoje ${d._vivo}` : '')).join(' · ')} — resolva antes de agrupar: confira a peça e use "Enviar número do TMP10", "Revisar contagem" ou "Ignorar" (o número da plataforma nunca vira o estoque oficial)`
      }
      for (const x of envolvidos) {
        const doSku = div.filter((d) => d.sku === x)
        if (!doSku.length) continue
        if (!originaisNovos.includes(x)) { alerta(`o SKU ${x} tem ${doSku.length} divergência(s) aberta(s) (${doSku.map(desc).join(' · ')}) — depois, use "Conferir de novo"`); continue }
        const porClasse = {}
        for (const d of doSku) {
          const a = porChaveNovo.get(`${d.conta_ref}|${d.anuncio_id}|${d.variacao_id || ''}`)
          // 2026-11-17: divergência de anúncio que NÃO está entre os que entram (o SKU inteiro entra — regra do SKU não
          // dividido —, então o anúncio não está mais vinculado a este SKU): antes caía em "sem leitura" e bloqueava para sempre
          if (!a) { (porClasse.fora = porClasse.fora || []).push({ ...d }); continue }
          const fullOk = !!(a && d.plataforma === 'mercadolivre' && a.full && a.full.situacao === 'atualizado' && a.full.inventory_id)
          const vivo = a && a.ao_vivo ? a.ao_vivo : null
          const c = classificarDivergencia(d, { vivo, tmp10Atual: prods.get(x) ? prods.get(x).estoque_atual : null, fullConfirmado: fullOk })
          ;(porClasse[c.classe] = porClasse[c.classe] || []).push({ ...d, _chave: a.chave, _vivo: vivo ? vivo.quantidade : undefined, _reserva: vivo ? vivo.reserva : undefined, _det: c.detalhe })
        }
        // 2026-11-18: divergência HISTÓRICA nunca impede o agrupamento: compara o anúncio com o saldo do SKU secundário (que fica
        // congelado) — o estoque do principal vem só da quantidade informada e o número do anúncio nunca vira estoque. Ela
        // continua ABERTA no painel (não é aceita, ignorada nem apagada) e fica registrada na auditoria do agrupamento.
        const ROTULO = { full: 'anúncio Full', obsoleta: 'o anúncio já mostra o número do TMP10', reserva: 'reserva de promoção Shopee', preenchimento: 'número de preenchimento — não é estoque',
          tmp10_negativo: 'SKU com saldo negativo', sem_leitura: 'anúncio não lido agora', fora: 'anúncio fora da seleção / sem vínculo', real: 'diferença antiga' }
        const linhas = []
        for (const [classe, l] of Object.entries(porClasse)) for (const d of l) { linhas.push(`${desc(d)}${d._vivo !== undefined ? ' → hoje ' + d._vivo : ''}${d._reserva ? ' · reserva ' + d._reserva : ''} (${ROTULO[classe] || classe})`); divMantidas.push({ id: d.id, sku: d.sku, plataforma: d.plataforma, anuncio_id: d.anuncio_id, estoque_tmp10: d.estoque_tmp10, estoque_ml: d.estoque_ml, classe }) }
        alerta(`o SKU ${x} tem ${doSku.length} divergência(s) histórica(s): ${linhas.join(' · ')}. Continuam ABERTAS no painel (não foram aceitas nem apagadas) e NÃO impedem o agrupamento: o estoque de ${sku} vem só da quantidade informada e o número do anúncio nunca vira estoque`, null, x, 'DIVERGENCIA_HISTORICA')
      }
    }

    // pedidos ainda NÃO importados dos anúncios envolvidos (só leitura nas plataformas)
    const envolvidosAn = [...novos, ...removidos]
    if (envolvidosAn.length && ajusteMassa && ajusteMassa.pedidosPendentes) {
      const refs = [...new Set(envolvidosAn.map((a) => (a.plataforma === 'shopee' ? 'sh:' : 'ml:') + String(a.conta_ref).replace(/^nick:.*/, '')).filter((r) => !/:$/.test(r)))]
      let pend = null
      try { pend = await ajusteMassa.pedidosPendentes(empresaId, refs) } catch (e) { pend = { naoImportados: [], erroConta: { geral: e.message } } }
      const afetados = (lista) => {
        const ids = new Set(lista.map((a) => `${a.plataforma}|${a.anuncio_id}`)); const skus = new Set(lista.map((a) => a.sku_original))
        return pend.naoImportados.filter((pd) => (pd.itens || []).some((it) => skus.has(it.sku) || ids.has(`${pd.plataforma}|${String(it.anuncio || it.item_id || '')}`)))
      }
      // Tipo de cada pedido pendente. Venda Full/FBS NÃO baixa o estoque normal (regra da importação no server.js), então não
      // deixa a baixa ambígua: vira AVISO. Regra do ML = a do server.js (detectOrderType/isFulfillment): tag 'meli_fulfillment' ou
      // logistic_type 'fulfillment' no pedido; senão GET /shipments/{id}. Sem conseguir confirmar → continua BLOQUEANDO.
      const tipos = new Map()
      const tipoDe = async (pd) => { const k = `${pd.plataforma}|${pd.id || pd.sn}`; if (!tipos.has(k)) tipos.set(k, await tipoPedido(pd, { contas, ml })); return tipos.get(k) }
      const nomePd = (x) => `${ROT[x.plataforma]} ${x.id || x.sn}`
      const separar = async (lista) => { const r = { full: [], comum: [], incerto: [] }; for (const pd of lista.slice(0, 100)) { const t = await tipoDe(pd); (t.full === true ? r.full : t.full === false ? r.comum : r.incerto).push({ ...pd, motivo_tipo: t.motivo }) } if (lista.length > 100) r.incerto.push(...lista.slice(100)); return r }
      const errosConta = Object.values(pend.erroConta || {})
      if (removidos.length) {
        const pr = await separar(afetados(removidos))
        if (pr.comum.length) bloq(`há ${pr.comum.length} pedido(s) ainda NÃO importado(s) desses anúncios (${pr.comum.slice(0, 5).map(nomePd).join(', ')}). Desfazer agora faria a baixa cair no produto antigo — aguarde a importação`)
        if (pr.incerto.length) bloq(`há ${pr.incerto.length} pedido(s) não importado(s) cujo tipo (Full ou comum) não foi possível confirmar (${pr.incerto.slice(0, 5).map((x) => nomePd(x) + (x.motivo_tipo ? ': ' + x.motivo_tipo : '')).join(' · ')}) — aguarde a importação`)
        if (pr.full.length) alerta(`${pr.full.length} pedido(s) Full/FBS ainda não importado(s) (${pr.full.slice(0, 5).map(nomePd).join(', ')}): venda Full/FBS não baixa o estoque normal — não impede`)
        if (errosConta.length) bloq(`não foi possível confirmar os pedidos (${errosConta.join(' · ')}) — sem essa conferência não dá para desfazer com segurança`)
      }
      if (novos.length) {
        const pn = await separar(afetados(novos))
        if (pn.comum.length) bloq(`há ${pn.comum.length} pedido(s) ainda NÃO importado(s) desses anúncios (${pn.comum.slice(0, 5).map(nomePd).join(', ')}) — aguarde a importação dos pedidos antes de agrupar (a baixa ficaria ambígua)`)
        if (pn.incerto.length) bloq(`há ${pn.incerto.length} pedido(s) não importado(s) cujo tipo (Full ou comum) não foi possível confirmar (${pn.incerto.slice(0, 5).map((x) => nomePd(x) + (x.motivo_tipo ? ': ' + x.motivo_tipo : '')).join(' · ')}) — aguarde a importação dos pedidos antes de agrupar`)
        if (pn.full.length) alerta(`${pn.full.length} pedido(s) Full/FBS ainda não importado(s) (${pn.full.slice(0, 5).map(nomePd).join(', ')}): venda Full/FBS não baixa o estoque normal, então não deixa a baixa ambígua — não impede o agrupamento`)
        if (errosConta.length && !removidos.length) bloq(`não foi possível confirmar os pedidos (${errosConta.join(' · ')}) — sem essa conferência não dá para agrupar com segurança`)
      }
    }
    if (novos.length && cfg.modo === 'piloto') alerta(`modo PILOTO: os anúncios agrupados ficam SEMPRE em simulação — mesmo que ${sku} entre na lista do piloto, só os anúncios com o próprio SKU ${sku} recebem envio real`)
    if (novos.length && cfg.modo === 'ativo') alerta(`modo ATIVO: na próxima movimentação de ${sku} (ou no "Sincronizar Estoque Agora"), o estoque de ${sku} será enviado também aos anúncios agrupados. O agrupamento em si não envia nada.`)
    if (novos.length) alerta(`o agrupamento NÃO envia nada agora e NÃO soma saldos. O saldo de ${sku} só muda se você informar uma quantidade contada (registrada no histórico). Os anúncios agrupados passam a mostrar o estoque de ${sku} quando você sincronizar ("Sincronizar Estoque Agora", com prévia) ou na próxima venda/cancelamento`)

    const assinatura = crypto.createHash('sha256').update(JSON.stringify([sku, novos.map((a) => a.chave).sort(), removidos.map((m) => m.id).sort(), membrosAtuais.map((m) => m.id).sort()])).digest('hex').slice(0, 32)
    const detalhe = (a) => ({ chave: a.chave, plataforma: a.plataforma, conta_ref: a.conta_ref, conta_nome: a.conta_nome, anuncio_id: a.anuncio_id, variacao_id: a.variacao_id || '',
      sku_original: a.sku_original, saldo_original: prods.get(a.sku_original) ? prods.get(a.sku_original).estoque_atual : null, ao_vivo: a.ao_vivo || null,
      full: a.full ? { situacao: a.full.situacao, inventory_id: a.full.inventory_id || null, logistica: a.full.logistica || null, disponivel: a.full.disponivel ?? null, total: a.full.total ?? null, consultado_em: a.full.consultado_em || null } : null })
    return {
      principal: { sku, nome: p ? p.name : null, estoque: p ? p.estoque_atual : null, foto: p ? p.photo || null : null },
      adicionar: novos.map(detalhe), remover: removidos.map((m) => ({ id: m.id, ...detalhe({ ...m, chave: chaveDe(m) }) })),
      final: finais.map((a) => ({ chave: a.chave, plataforma: a.plataforma, conta_nome: a.conta_nome, anuncio_id: a.anuncio_id, variacao_id: a.variacao_id || '', sku_original: a.sku_original, novo: !a.atual })),
      quantidade_final: finais.length, bloqueios: bloqueios.map((b) => codificar(b, 'bloqueio')), alertas: alertas.map((x) => codificar(x, 'aviso')), pode_confirmar: bloqueios.length === 0 && (novos.length + removidos.length) > 0, assinatura,
      config: { modo: cfg.modo },
      // 2026-11-18: o que o sistema tratou sozinho (vai para a auditoria no SALVAR)
      tratados_automaticamente: automaticos, divergencias_mantidas: divMantidas, incluidos_automaticamente: incluidosAuto.map((b) => b.chave),
      full_fbs: novos.filter((a) => (a.full && a.full.situacao && a.full.situacao !== 'sem_full' && !(a.full.situacao === 'atualizado' && a.full.total === 0 && a.full.logistica && a.full.logistica !== 'fulfillment')) || (a.ao_vivo && a.ao_vivo.estoque_shopee > 0) || idsVendasFull.has(a.anuncio_id)).map((a) => a.chave),
      // quantidade física do principal: obrigatória quando entram anúncios. "confirmar" só se o saldo atual for 0–998.
      saldo_principal: saldoPrincipal(p, novos.length > 0, cfg)
    }
  }

  function saldoPrincipal(p, obrigatorio, cfg) {
    const atual = p && !p.duplicado && p.estoque_atual !== undefined ? p.estoque_atual : null
    const confirmavel = atual !== null && Number(atual) >= 0 && Number(atual) <= 998
    return { atual, obrigatorio: !!obrigatorio, confirmavel, exige_contagem: !confirmavel,
      piloto: !!(p && cfg && cfg.modo === 'piloto' && (cfg.skus_piloto || []).includes(p.sku)), limite_piloto: 998 }
  }

  // Valida o bloco "saldo" ANTES de ir ao banco (o banco confere tudo de novo, travado). Devolve o p_saldo da migração 28.
  function validarSaldo(saldo, atual, { piloto = false, soContagem = false, sku = '' } = {}) {
    if (!saldo || !saldo.modo) throw erroHttp(`Informe a quantidade física do produto principal ${sku} (confirme o saldo atual ou informe a quantidade contada).`, 400)
    const visto = saldo.estoque_visto === null || saldo.estoque_visto === undefined || Number.isNaN(saldo.estoque_visto) ? null : Math.trunc(Number(saldo.estoque_visto))
    if (visto !== (atual === undefined ? null : atual)) throw erroHttp(`O estoque de ${sku} agora é ${atual ?? 'sem estoque oficial'} (a tela mostrava ${visto ?? 'sem estoque oficial'}). Confira e informe de novo.`, 409, { atual })
    if (saldo.modo === 'confirmar' && !soContagem && (atual === null || atual < 0 || atual > 998)) throw erroHttp(`O saldo atual de ${sku} (${atual ?? 'sem estoque oficial'}) não pode ser só confirmado: informe a quantidade contada fisicamente.`, 400)
    const n = Number(saldo.quantidade)
    if (saldo.quantidade === null || saldo.quantidade === undefined || !Number.isInteger(n)) throw erroHttp('Informe a quantidade (número inteiro).', 400)
    if (saldo.modo === 'confirmar' && !soContagem) {
      if (n !== atual) throw erroHttp(`Para confirmar o saldo atual, a quantidade tem de ser ${atual}. Se o número é outro, informe como quantidade contada.`, 400)
      return { modo: 'confirmar', quantidade: n, esperado: atual }
    }
    if (saldo.modo !== 'contagem') throw erroHttp('Escolha: confirmar o saldo atual ou informar a quantidade contada.', 400)
    if (saldo.contei !== true) throw erroHttp('Marque "Contei fisicamente" para registrar a quantidade contada.', 400)
    if (n < 0 || n > 1000000) throw erroHttp('Informe a quantidade contada (0 a 1.000.000).', 400)
    const mot = String(saldo.motivo || '').trim(); if (mot.length < 5) throw erroHttp('Descreva o motivo da contagem (ex.: "contagem física 31/10").', 400)
    if (n >= 999 && saldo.acima_999 !== true) throw erroHttp(`${n} unidades: 999 ou mais costuma ser número de preenchimento. Se você contou mesmo, marque "Confirmo que contei ${n} unidades".`, 400)
    if (n >= 999 && piloto) throw erroHttp(`${sku} está na lista do PILOTO: a quantidade tem de ficar entre 0 e 998.`, 409)
    return { modo: 'contagem', quantidade: n, esperado: atual, motivo: mot, contei: true, acima_999: n >= 999 }
  }
  // chamada à função da migração 28; sem ela, recusa (nunca agrupa sem registrar a quantidade)
  async function aplicarComSaldo(args) {
    try { return await rpc('estoque_agrupamento_aplicar_saldo', args) } catch (e) {
      const m = String(e.message || '')
      if (/estoque_agrupamento_aplicar_saldo/.test(m) && /(Could not find|does not exist|PGRST202|schema cache)/i.test(m)) throw erroHttp('A migração 28 (quantidade no agrupamento) ainda não foi aplicada no banco: agrupar com anúncios novos e "Editar quantidade" ficam indisponíveis. Nada foi gravado.', 409, { codigo: 'MIGRACAO_28' })
      if (/agrupamento_saldo: saldo_mudou/.test(m)) throw erroHttp(m.replace(/^.*agrupamento_saldo: saldo_mudou — /, '') + ' Nada foi gravado.', 409)
      if (/agrupamento_saldo:|agrupamento:/.test(m)) throw erroHttp(`${m.replace(/^rpc [^:]+: /, '').replace(/^agrupamento_saldo: /, '')}. Nada foi gravado.`, 409)
      throw e
    }
  }

  // ── CONFIRMAR AGRUPAMENTO (grava atômico; nada de estoque muda) ──────────────────────────────────────────────────
  async function confirmar({ empresaId, usuarioId, produtoSku, adicionar = [], remover = [], conferido, assinatura, operacaoId, produtos = [], origem = 'estoque', saldo = null, direto = false }) {
    if (conferido !== true) throw erroHttp('Marque "Conferi que todos estes anúncios são exatamente a mesma peça física" antes de confirmar.', 400)
    const pv = await previa({ empresaId, produtoSku, adicionar, remover })
    // direto (SALVAR AGRUPAMENTO, 2026-11-18): as verificações rodam AGORA, nesta mesma chamada — não há prévia anterior a comparar
    if (!direto && (!assinatura || pv.assinatura !== assinatura)) throw erroHttp('A seleção ou o agrupamento mudou desde a prévia. Gere a prévia de novo e confira.', 409, { previa: pv })
    if (pv.bloqueios.length) throw erroHttp(direto ? `Não foi possível salvar: ${pv.bloqueios.length} impedimento(s). Nada foi gravado.` : `Não é possível confirmar: ${pv.bloqueios.map((b) => b.motivo).join(' | ')}`, 409, { previa: pv })
    if (!pv.adicionar.length && !pv.remover.length) {
      // mesma operação repetida (clique duplo / reenvio depois de uma resposta perdida): devolve o que JÁ foi gravado, sem gravar de novo
      if (ehUuid(operacaoId)) {
        const ja = await q(sb.from('estoque_agrupamento_eventos').select('acao, adicionados, removidos, detalhe').eq('empresa_id', empresaId).eq('operacao_id', operacaoId).limit(1), 'operação')
        if (ja && ja.length) return { ok: true, operacao_id: operacaoId, acao: ja[0].acao, duplicado: true, adicionados: ja[0].adicionados, removidos: ja[0].removidos,
          saldo: (ja[0].detalhe && ja[0].detalhe.saldo) || null, enviado: false, grupo: await detalheGrupo({ empresaId, produtoSku: pv.principal.sku }) }
      }
      throw erroHttp('Nada a alterar.', 400)
    }
    const acao = pv.adicionar.length && pv.final.length === pv.adicionar.length ? 'agrupar' : (!pv.final.length ? 'desfazer' : 'editar')
    const op = ehUuid(operacaoId) ? operacaoId : crypto.randomUUID()
    const detalhe = { principal: pv.principal, adicionados: pv.adicionar.map(({ ao_vivo, ...x }) => ({ ...x, titulo: ao_vivo ? ao_vivo.titulo : null, quantidade_lida: ao_vivo ? ao_vivo.quantidade : null })),
      removidos: pv.remover, alertas_mostrados: pv.alertas.map((a) => a.motivo), quantidade_final: pv.quantidade_final, modo: pv.config.modo,
      // de onde veio a operação e quais PRODUTOS do catálogo o usuário selecionou (tela Produtos → "Agrupar selecionados")
      origem: origem === 'produtos' ? 'produtos' : 'estoque', produtos_selecionados: [...new Set((Array.isArray(produtos) ? produtos : []).map(String))].slice(0, 200),
      // decisões tomadas anúncio a anúncio na prévia (quem/quando = usuário e data do evento)
      // tratado automaticamente pelo sistema (2026-11-18): Full não lido, divergências mantidas ABERTAS, anúncios do mesmo SKU
      tratados_automaticamente: pv.tratados_automaticamente || [], divergencias_mantidas: pv.divergencias_mantidas || [],
      incluidos_automaticamente: pv.incluidos_automaticamente || [], full_fbs: pv.full_fbs || [], salvar_direto: direto === true }
    const args = { p_empresa: empresaId, p_operacao: op, p_produto: pv.principal.sku, p_usuario: usuarioId || null, p_acao: acao,
      p_adicionar: pv.adicionar.map((a) => ({ plataforma: a.plataforma, conta_ref: a.conta_ref, conta_nome: a.conta_nome, anuncio_id: a.anuncio_id, variacao_id: a.variacao_id, sku_original: a.sku_original })),
      p_remover: pv.remover.map((m) => m.id), p_detalhe: detalhe }
    let r
    if (pv.adicionar.length) {
      // anúncios ENTRANDO: a quantidade física do principal é obrigatória e é gravada na MESMA transação (migração 28)
      const sp = pv.saldo_principal
      const pSaldo = validarSaldo(saldo, sp.atual, { piloto: sp.piloto, sku: pv.principal.sku })
      r = await aplicarComSaldo({ ...args, p_saldo: pSaldo })
    } else {
      // só remover/desfazer: nenhum saldo é pedido nem alterado (função da migração 26)
      try { r = await rpc('estoque_agrupamento_aplicar', args) } catch (e) {
        // conflito detectado pelo banco (outro administrador agrupou ao mesmo tempo): nada foi gravado
        if (/agrupamento:/.test(e.message)) throw erroHttp(`${e.message.replace(/^rpc [^:]+: /, '')}. Clique em SALVAR de novo.`, 409)
        throw e
      }
    }
    const sd = r && r.saldo ? r.saldo : null
    const naFila = r && r.duplicado ? 0 : await sincronizarDepois(empresaId, [pv.principal.sku, ...pv.remover.map((m) => m.sku_original)], `Agrupamento ${acao} (operação ${op})`)
    log(`🔗 [ESTOQUE] agrupamento ${acao} — ${pv.principal.sku}: +${pv.adicionar.length} / -${pv.remover.length} anúncio(s) (operação ${op}, usuário ${usuarioId || '-'})` +
      (sd ? ` · quantidade ${sd.modo === 'contagem' ? `CONTADA ${sd.anterior ?? 'sem estoque'} → ${sd.novo} (diferença ${sd.diferenca})` : `CONFIRMADA ${sd.novo}`}` : '') + ` · ${naFila} anúncio(s) na fila de sincronização`)
    return { ok: true, operacao_id: op, acao, duplicado: !!(r && r.duplicado), adicionados: pv.adicionar.length, removidos: pv.remover.length, saldo: sd, enviado: false, fila_anuncios: naFila,
      resumo: { avisos: pv.alertas, full_fbs: (pv.full_fbs || []).length, divergencias_mantidas: (pv.divergencias_mantidas || []).length, incluidos_automaticamente: (pv.incluidos_automaticamente || []).length },
      grupo: await detalheGrupo({ empresaId, produtoSku: pv.principal.sku }) }
  }

  // SALVAR AGRUPAMENTO (2026-11-18): selecionar → informar a quantidade → salvar. Faz todas as verificações agora e grava, ou
  // devolve 409 com os impedimentos (nada gravado). Mesmo caminho do confirmar: mesma transação, mesma auditoria, nada enviado.
  async function salvar(params) { return confirmar({ ...params, conferido: true, direto: true }) }

  // ── ✏️ EDITAR QUANTIDADE de um grupo: contagem física auditada do principal (mesmo registro do agrupamento). NÃO envia nada.
  async function editarQuantidade({ empresaId, usuarioId, produtoSku, saldo, operacaoId }) {
    const sku = String(produtoSku || '').trim(); if (!sku) throw erroHttp('Informe o produto principal.', 400)
    const g = await grupos.carregar(empresaId)
    if (!g.ehPrincipal(sku)) throw erroHttp(`${sku} não é produto principal de um agrupamento ativo.`, 409)
    const p = (await produtosMap(empresaId, [sku])).get(sku)
    if (!p) throw erroHttp(`O produto ${sku} não está cadastrado.`, 404)
    if (p.duplicado) throw erroHttp(`Há mais de um produto com o SKU ${sku}. Corrija o cadastro antes.`, 409)
    const cfg = await lerConfig(empresaId)
    const sp = saldoPrincipal({ ...p, sku }, true, cfg)
    const pSaldo = validarSaldo({ ...(saldo || {}), modo: 'contagem' }, sp.atual, { piloto: sp.piloto, soContagem: true, sku })
    const op = ehUuid(operacaoId) ? operacaoId : crypto.randomUUID()
    const r = await aplicarComSaldo({ p_empresa: empresaId, p_operacao: op, p_produto: sku, p_usuario: usuarioId || null, p_acao: 'editar',
      p_adicionar: [], p_remover: [], p_detalhe: { tipo: 'editar_quantidade', principal: { sku, nome: p.name }, modo: cfg.modo }, p_saldo: pSaldo })
    const sd = r && r.saldo ? r.saldo : null
    const naFila = r && r.duplicado ? 0 : await sincronizarDepois(empresaId, [sku], `Quantidade do grupo ${sku} (operação ${op})`)
    log(`✏️ [ESTOQUE] quantidade do grupo ${sku}: ${sd ? `${sd.anterior ?? 'sem estoque'} → ${sd.novo} (diferença ${sd.diferenca})` : '-'} (operação ${op}, usuário ${usuarioId || '-'}) · ${naFila} anúncio(s) na fila de sincronização`)
    return { ok: true, operacao_id: op, duplicado: !!(r && r.duplicado), saldo: sd, enviado: false, fila_anuncios: naFila, grupo: await detalheGrupo({ empresaId, produtoSku: sku }) }
  }

  // ── Tela PRODUTOS → "Agrupar selecionados": para cada PRODUTO selecionado, os anúncios vinculados a ele (ML e Shopee,
  // todas as contas/lojas) e a situação de agrupamento. SÓ LÊ o banco (nada é gravado, nada é consultado nas plataformas).
  // Produto ≠ anúncio: cada produto traz a lista dos SEUS anúncios; o agrupamento continua sendo feito por anúncio.
  async function produtosAnuncios({ empresaId, skus }) {
    const lista = [...new Set((Array.isArray(skus) ? skus : []).map((x) => String(x).trim()).filter(Boolean))]
    if (!lista.length) throw erroHttp('Selecione ao menos um produto.', 400)
    if (lista.length > 200) throw erroHttp('No máximo 200 produtos por agrupamento.', 400)
    const g = await grupos.carregar(empresaId)
    const cat = await catalogo(empresaId, g, await contasDaEmpresa(empresaId))
    const prods = await produtosMap(empresaId, lista)
    const porSku = new Map()
    for (const a of cat.values()) { if (!porSku.has(a.sku_original)) porSku.set(a.sku_original, []); porSku.get(a.sku_original).push(publico(a)) }
    return {
      produtos: lista.map((sku) => {
        const p = prods.get(sku)
        return { sku, nome: p ? p.name : null, estoque: p ? p.estoque_atual : null, foto: p ? p.photo || null : null, cadastrado: !!p, duplicado: !!(p && p.duplicado),
          agrupado_em: g.principalDe(sku), anuncios: (porSku.get(sku) || []).sort((a, b) => a.chave.localeCompare(b.chave)),
          // anúncios de OUTROS SKUs que já estão agrupados neste produto (quando ele já é principal)
          ja_agrupados: g.membros(sku).map((m) => ({ id: m.id, chave: chaveDe(m), plataforma: m.plataforma, conta_nome: m.conta_nome, anuncio_id: m.anuncio_id, variacao_id: m.variacao_id, sku_original: m.sku_original })) }
      })
    }
  }

  return { produtos, anuncios, aoVivo, listarGrupos, detalheGrupo, previa, confirmar, salvar, editarQuantidade, produtosAnuncios,
    interno: { catalogo, lerAoVivo, contasDaEmpresa, produtosMap, publico } }
}

module.exports = { criarAgrupamento }
