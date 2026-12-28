// Estoque Central — 🧩 VARIAÇÕES, KITS e VENDAS SEM BAIXA: cadastro e consulta (11/12/2026, migração 31).
//
// • VARIAÇÕES (Mercado Livre): lê as variações de UM anúncio (com o SKU de cada uma — atributo SELLER_SKU) e liga cada variação
//   ao produto do TMP10 com o MESMO SKU. Nunca escolhe produto por semelhança: só o SKU que está na própria variação.
//   Produto que ainda não existe só é criado se o usuário pedir — e nasce SEM estoque oficial (pendente de contagem).
// • KITS: "kit X = N × produto Y". O kit não tem estoque próprio; a venda baixa os componentes.
// • VENDAS SEM BAIXA: pedidos dos últimos N dias com SKU que não existe no TMP10 (nem é kit nem agrupado) — só leitura,
//   com sugestão (nunca aplicada sozinha) de kit quando o SKU parece "6X" / "kit5X" e o "1X" existe.
// Nada aqui altera saldo, anúncio ou preço. Depois de ligar variações/kits, os anúncios entram na fila normal (que
// respeita desligado/piloto/ativo e todas as travas).

const { tabelaFaltando } = require('./composicao')

const erro = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const txt = (v, max = 120) => String(v === null || v === undefined ? '' : v).trim().slice(0, max)
const ehShopee = (c) => c && c.platform === 'shopee'
const itensDoPedido = (items) => { if (Array.isArray(items)) return items; if (typeof items === 'string') { try { const x = JSON.parse(items); return Array.isArray(x) ? x : [] } catch (e) { return [] } } return [] }
const norm = (s) => String(s || '').toUpperCase().replace(/[\s\-_.\/]/g, '')

function criarGestaoComposicao({ sb, q, ml, composicao, grupos = null, enfileirarSku, kitsVirtuais, agendar = () => {}, log = console.log, agora = () => new Date() }) {
  // tabelas da migração 31 ausentes → 409 com explicação (nada é gravado)
  const semMigracao = () => erro(409, 'A migração 31 (variações e kits) ainda não foi aplicada no banco. Nada foi gravado.', { codigo: 'migracao_31_ausente' })
  async function exigirMigracao(empresaId) { const c = await composicao.carregar(empresaId); if (!c.disponivel) throw semMigracao(); return c }
  async function gravar(consulta, contexto) {
    const r = await consulta
    if (r.error) { if (tabelaFaltando(r.error)) throw semMigracao(); throw new Error(`${contexto}: ${r.error.message || r.error}`) }
    return r.data
  }
  async function lerTodos(montar, contexto) {
    const r = []
    for (let de = 0; ; de += 1000) {
      const lote = await q(montar().range(de, de + 999), contexto)
      r.push(...(lote || []))
      if (!lote || lote.length < 1000 || r.length >= 100000) break
    }
    return r
  }
  async function produtosPorSku(empresaId, skus) {
    const m = new Map()
    const lista = [...new Set(skus.filter(Boolean))]
    for (let i = 0; i < lista.length; i += 100) {
      const ps = await q(sb.from('products').select('sku, name, estoque_atual').eq('empresa_id', empresaId).in('sku', lista.slice(i, i + 100)), 'produtos')
      for (const p of (ps || [])) m.set(p.sku, m.has(p.sku) ? { ...p, duplicado: true } : p)
    }
    return m
  }
  async function enfileirar(empresaId, skus, motivo) {
    let n = 0
    for (const s of new Set(skus)) { try { n += await enfileirarSku(empresaId, s, motivo) } catch (e) { log(`[ESTOQUE] fila de ${s}: ${e.message}`) } }
    if (n) agendar()
    return n
  }

  // ── VARIAÇÕES ─────────────────────────────────────────────────────────────────────────────────────────────
  // conta do anúncio: primeiro a do vínculo existente; senão, a conta ativa que consegue ler o anúncio
  async function contaDoAnuncio(empresaId, anuncioId) {
    const contas = ((await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active, empresa_id, access_token, refresh_token, expires_at, shopee_app').eq('empresa_id', empresaId), 'contas')) || [])
      .filter((c) => !ehShopee(c) && c.active === true)
    if (!contas.length) throw erro(400, 'Nenhuma conta do Mercado Livre conectada nesta empresa.')
    const links = (await q(sb.from('product_ml_links').select('sku, account_nickname, ml_user_id').eq('empresa_id', empresaId).eq('ml_item_id', anuncioId), 'vínculos do anúncio')) || []
    const ordem = [...contas].sort((a, b) => {
      const v = (c) => links.some((l) => (l.ml_user_id ? String(l.ml_user_id) === String(c.ml_user_id) : l.account_nickname === c.nickname)) ? 0 : 1
      return v(a) - v(b)
    })
    let ultimoErro = null
    for (const c of ordem) {
      try { return { conta: c, links, leitura: await ml.lerVariacoes(c, anuncioId) } } catch (e) { ultimoErro = e }
    }
    throw erro(404, `Não consegui ler o anúncio ${anuncioId} em nenhuma conta conectada${ultimoErro ? ` (${ultimoErro.message})` : ''}. Confira o código MLB.`)
  }

  async function anuncio({ empresaId, anuncioId }) {
    const id = txt(anuncioId, 40).toUpperCase()
    if (!/^MLB[0-9A-Z]{2,20}$/.test(id)) throw erro(400, 'Informe o código do anúncio (ex.: MLB5292712650).')
    const comp = await composicao.carregar(empresaId)
    const { conta, links, leitura } = await contaDoAnuncio(empresaId, id)
    const vs = leitura.variacoes_detalhe.filter((v) => v.id)
    const prods = await produtosPorSku(empresaId, vs.map((v) => v.sku))
    const contagem = new Map(); for (const v of vs) if (v.sku) contagem.set(v.sku, (contagem.get(v.sku) || 0) + 1)
    const variacoes = vs.map((v) => {
      const p = v.sku ? prods.get(v.sku) : null
      const ligado = comp.variacao(id, v.id)
      const problemas = []
      if (!v.sku) problemas.push('variação SEM SKU no Mercado Livre — preencha o SKU dela no anúncio')
      else if (contagem.get(v.sku) > 1) problemas.push(`o SKU ${v.sku} se repete em outra variação deste anúncio — cada variação precisa de um SKU diferente`)
      if (p && p.duplicado) problemas.push(`o SKU ${v.sku} está cadastrado mais de uma vez no TMP10`)
      if (ligado && v.sku && ligado.sku !== v.sku) problemas.push(`ligada hoje ao produto ${ligado.sku}, mas a variação declara ${v.sku}`)
      return { id: v.id, nome: v.nome, sku: v.sku, quantidade_ml: v.quantidade, full: !!v.inventory_id && leitura.logistica === 'fulfillment',
        produto: p ? { existe: true, nome: p.name, estoque_atual: p.estoque_atual } : (v.sku && comp.ehKit(v.sku) ? { existe: true, kit: true, nome: `Kit ${v.sku}`, estoque_atual: null } : { existe: false }),
        vinculada_a: ligado ? ligado.sku : null, problemas }
    })
    return { anuncio: { id, titulo: leitura.titulo, status: leitura.status, conta: conta.nickname, conta_ref: String(conta.ml_user_id), logistica: leitura.logistica,
      quantidade_ml: leitura.quantidade, tem_variacoes: vs.length > 0, controlado_por_variacao: comp.controladoPorVariacao(id),
      vinculo_inteiro: links.map((l) => ({ sku: l.sku, conta: l.account_nickname })), variacoes,
      pode_vincular: vs.length > 1 && variacoes.every((v) => !v.problemas.length) }, migracao_31: comp.disponivel }
  }

  async function vincular({ empresaId, usuarioId, anuncioId, criarProdutos = false }) {
    await exigirMigracao(empresaId)
    const det = await anuncio({ empresaId, anuncioId })
    const a = det.anuncio
    if (!a.tem_variacoes) throw erro(400, 'Este anúncio não tem variações: use o vínculo normal do produto.')
    if (a.variacoes.length < 2) throw erro(400, 'Anúncio com UMA variação já recebe o número do produto pelo vínculo normal.')
    const comProblema = a.variacoes.filter((v) => v.problemas.length)
    if (comProblema.length) throw erro(400, `Nada foi gravado. Corrija antes: ${comProblema.map((v) => `${v.nome || v.id}: ${v.problemas.join('; ')}`).join(' · ')}`, { previa: det })
    const faltando = a.variacoes.filter((v) => !v.produto.existe)
    if (faltando.length && !criarProdutos) throw erro(400, `Nada foi gravado. ${faltando.length} SKU(s) das variações não existem no TMP10: ${faltando.map((v) => v.sku).join(', ')}. Marque "cadastrar os que faltam" (nascem sem estoque — pendentes de contagem) ou cadastre-os antes.`, { codigo: 'produtos_faltando', previa: det })
    const criados = []
    for (const v of faltando) {
      const r = await sb.from('products').insert({ sku: v.sku, name: `${a.titulo || 'Produto'}${v.nome ? ' — ' + v.nome : ''}`.slice(0, 250), empresa_id: empresaId, active: true, source: 'tmp10', estoque_atual: null })
      if (r.error) throw erro(r.error.code === '23505' ? 409 : 500, `Não foi possível cadastrar o produto ${v.sku}: ${r.error.message}. As variações NÃO foram ligadas.`, { codigo: 'produto_nao_criado' })
      criados.push(v.sku)
    }
    const novos = []
    for (const v of a.variacoes) {
      if (v.vinculada_a === v.sku) continue
      await gravar(sb.from('estoque_variacao_vinculo').insert({ empresa_id: empresaId, plataforma: 'mercadolivre', conta_ref: a.conta_ref, conta_nome: a.conta, anuncio_id: a.id,
        variacao_id: v.id, sku: v.sku, ativo: true, criado_por: usuarioId || null }), 'vínculo da variação')
      novos.push({ variacao_id: v.id, sku: v.sku, nome: v.nome })
    }
    log(`🧩 [ESTOQUE] anúncio ${a.id} (${a.conta}) ligado por variação: ${novos.map((n) => `${n.variacao_id}→${n.sku}`).join(', ') || 'nada novo'}${criados.length ? ` · produtos criados sem estoque: ${criados.join(', ')}` : ''}`)
    const naFila = await enfileirar(empresaId, a.variacoes.map((v) => v.sku), `variações do anúncio ${a.id} ligadas`)
    return { anuncio_id: a.id, ligadas: novos, produtos_criados: criados, na_fila: naFila,
      aviso: criados.length ? `Os produtos criados (${criados.join(', ')}) estão SEM estoque oficial: conte e informe pela "Revisão por contagem" — até lá nada é enviado para as variações deles.` : null }
  }

  async function desvincular({ empresaId, usuarioId, anuncioId }) {
    await exigirMigracao(empresaId)
    const id = txt(anuncioId, 40).toUpperCase()
    const ativos = await gravar(sb.from('estoque_variacao_vinculo').select('id, sku').eq('empresa_id', empresaId).eq('anuncio_id', id).eq('ativo', true), 'vínculos da variação')
    if (!ativos || !ativos.length) throw erro(404, 'Este anúncio não tem variações ligadas.')
    await gravar(sb.from('estoque_variacao_vinculo').update({ ativo: false, desativado_em: agora().toISOString(), desativado_por: usuarioId || null })
      .eq('empresa_id', empresaId).eq('anuncio_id', id).eq('ativo', true), 'desligar variações')
    log(`🧩 [ESTOQUE] anúncio ${id}: ${ativos.length} variação(ões) desligada(s)`)
    return { anuncio_id: id, desligadas: ativos.length, aviso: 'As variações deixaram de receber estoque. O vínculo antigo do anúncio inteiro (se houver) volta a valer: ele só envia o zero para todas.' }
  }

  // ── KITS ─────────────────────────────────────────────────────────────────────────────────────────────────
  async function listarKits({ empresaId }) {
    const comp = await composicao.carregar(empresaId)
    const calc = kitsVirtuais ? await kitsVirtuais(empresaId, null, comp) : []
    return { migracao_31: comp.disponivel, kits: comp.todosKits().sort().map((k) => {
      const c = calc.find((x) => x.sku === k) || {}
      return { kit_sku: k, componentes: comp.componentes(k), estoque_calculado: c.estoque_atual ?? null, bloqueio: c.kit_bloqueio || null, detalhe: c.kit_detalhe || null }
    }) }
  }

  async function salvarKit({ empresaId, usuarioId, kitSku, componentes }) {
    const comp = await exigirMigracao(empresaId)
    const kit = txt(kitSku)
    if (!kit) throw erro(400, 'Informe o SKU do kit (o mesmo SKU do anúncio do kit).')
    const lista = (Array.isArray(componentes) ? componentes : []).map((c) => ({ sku: txt(c && c.sku), quantidade: Number(c && c.quantidade) }))
    if (!lista.length) throw erro(400, 'Informe pelo menos um componente.')
    if (lista.length > 20) throw erro(400, 'No máximo 20 componentes por kit.')
    for (const c of lista) {
      if (!c.sku) throw erro(400, 'Componente sem SKU.')
      if (c.sku === kit) throw erro(400, 'O kit não pode ser componente dele mesmo.')
      if (!Number.isInteger(c.quantidade) || c.quantidade < 1 || c.quantidade > 1000) throw erro(400, `Quantidade inválida para ${c.sku} (de 1 a 1000, número inteiro).`)
      if (comp.ehKit(c.sku)) throw erro(400, `${c.sku} já é um kit — kit dentro de kit não é permitido.`)
    }
    if (new Set(lista.map((c) => c.sku)).size !== lista.length) throw erro(400, 'Componente repetido: some as quantidades numa linha só.')
    const prods = await produtosPorSku(empresaId, [kit, ...lista.map((c) => c.sku)])
    const pk = prods.get(kit)
    // o SKU do kit não pode ser um produto COM estoque próprio (o estoque dele seria ignorado — duplicaria estoque)
    if (pk && pk.estoque_atual !== null && pk.estoque_atual !== undefined && Number(pk.estoque_atual) !== 0)
      throw erro(400, `${kit} já é um produto com estoque próprio (${pk.estoque_atual}). Zere/conte esse produto antes ou use outro SKU para o kit. Nada foi gravado.`)
    for (const c of lista) {
      const p = prods.get(c.sku)
      if (!p) throw erro(400, `O componente ${c.sku} não existe no TMP10. Cadastre-o antes. Nada foi gravado.`)
      if (p.duplicado) throw erro(400, `O componente ${c.sku} está cadastrado mais de uma vez. Nada foi gravado.`)
    }
    // troca a composição: desliga a atual e grava a nova (se a nova falhar, a antiga é gravada de novo)
    const antigos = comp.componentes(kit)
    const agoraIso = agora().toISOString()
    if (antigos.length) await gravar(sb.from('estoque_kit_componente').update({ ativo: false, desativado_em: agoraIso, desativado_por: usuarioId || null }).eq('empresa_id', empresaId).eq('kit_sku', kit).eq('ativo', true), 'desligar composição antiga')
    const linhas = (l) => l.map((c) => ({ empresa_id: empresaId, kit_sku: kit, componente_sku: c.sku || c.componente, quantidade: c.quantidade, ativo: true, criado_por: usuarioId || null }))
    const r = await sb.from('estoque_kit_componente').insert(linhas(lista))
    if (r.error) {
      if (antigos.length) await sb.from('estoque_kit_componente').insert(linhas(antigos))
      if (tabelaFaltando(r.error)) throw semMigracao()
      throw new Error(`gravar kit: ${r.error.message}`)
    }
    log(`🧩 [ESTOQUE] kit ${kit} = ${lista.map((c) => `${c.quantidade} × ${c.sku}`).join(' + ')}${antigos.length ? ' (composição trocada)' : ''}`)
    const naFila = await enfileirar(empresaId, [kit], `kit ${kit} cadastrado`)
    return { kit_sku: kit, componentes: lista, trocou: antigos.length > 0, na_fila: naFila,
      aviso: pk ? `Existia um produto ${kit} sem estoque próprio: a partir de agora ele é tratado como KIT (vendas baixam os componentes).` : null }
  }

  async function removerKit({ empresaId, usuarioId, kitSku }) {
    const comp = await exigirMigracao(empresaId)
    const kit = txt(kitSku)
    if (!comp.ehKit(kit)) throw erro(404, `${kit} não é um kit cadastrado.`)
    await gravar(sb.from('estoque_kit_componente').update({ ativo: false, desativado_em: agora().toISOString(), desativado_por: usuarioId || null }).eq('empresa_id', empresaId).eq('kit_sku', kit).eq('ativo', true), 'remover kit')
    log(`🧩 [ESTOQUE] kit ${kit} removido`)
    return { kit_sku: kit, aviso: 'O kit foi desligado: os anúncios dele deixam de receber estoque e as próximas vendas dele ficam sem baixa.' }
  }

  // ── VENDAS SEM BAIXA ───────────────────────────────────────────────────────────────────────────────────────
  async function vendasSemBaixa({ empresaId, dias = 90 }) {
    const d = Math.min(Math.max(parseInt(dias, 10) || 90, 1), 365)
    const desde = new Date(agora().getTime() - d * 86400000).toISOString()
    const pedidos = await lerTodos(() => sb.from('ml_orders').select('ml_order_id, platform, items, is_fulfillment, status, account_nickname, created_at_ml')
      .eq('empresa_id', empresaId).gte('created_at_ml', desde).order('created_at_ml', { ascending: false }), 'pedidos')
    const comp = await composicao.carregar(empresaId)
    const g = grupos ? await grupos.carregar(empresaId) : null
    const porSku = new Map()
    for (const p of pedidos) {
      if (p.is_fulfillment === true) continue   // Full/FBS: não baixa estoque próprio (correto)
      for (const it of itensDoPedido(p.items)) {
        const sku = it && it.sku ? String(it.sku).trim() : ''
        if (!sku) continue
        const qtd = Number(it.qty || it.quantity) > 0 ? Number(it.qty || it.quantity) : 1
        if (!porSku.has(sku)) porSku.set(sku, { sku, pedidos: new Set(), unidades: 0, plataformas: new Set(), contas: new Set(), anuncios: new Set(), ultimo: null, cancelados: 0, nome: null })
        const x = porSku.get(sku)
        if (!x.pedidos.has(p.ml_order_id)) { x.pedidos.add(p.ml_order_id); if (/cancel/i.test(String(p.status || ''))) x.cancelados++ }
        x.unidades += qtd; x.plataformas.add(p.platform === 'shopee' ? 'shopee' : 'mercadolivre'); if (p.account_nickname) x.contas.add(p.account_nickname)
        if (it.ml_item_id || it.item_id) x.anuncios.add(String(it.ml_item_id || it.item_id))
        if (!x.ultimo || String(p.created_at_ml) > x.ultimo) x.ultimo = p.created_at_ml
        if (!x.nome && (it.name || it.title)) x.nome = String(it.name || it.title).slice(0, 160)
      }
    }
    const prods = await produtosPorSku(empresaId, [...porSku.keys()])
    const faltam = [...porSku.values()].filter((x) => !prods.has(x.sku) && !comp.ehKit(x.sku) && !(g && g.principalDe(x.sku)))
    // sugestões (NUNCA aplicadas sozinhas): "6X"/"kit6X"/"6-X" → kit de 6 × "1X" (ou "X") se existir; SKU igual sem espaço/traço/maiúsculas
    const todos = await lerTodos(() => sb.from('products').select('sku').eq('empresa_id', empresaId).order('sku'), 'todos os SKUs')
    const porNorm = new Map(); for (const p of todos) if (p.sku) { const n = norm(p.sku); if (!porNorm.has(n)) porNorm.set(n, []); porNorm.get(n).push(p.sku) }
    const achar = (s) => porNorm.get(norm(s)) || []
    const sugestao = (sku) => {
      const m = /^(?:kit\s*[-_]?\s*)?(\d{1,3})\s*[-_x]?\s*(.+)$/i.exec(sku)
      if (m && Number(m[1]) >= 2) {
        const n = Number(m[1]); const base = m[2]
        const cands = [...new Set([...achar('1' + base), ...achar(base)])].filter((s) => s !== sku)
        if (cands.length === 1) return { tipo: 'kit', quantidade: n, componente: cands[0], texto: `parece um kit: ${n} × ${cands[0]}` }
        if (cands.length > 1) return { tipo: 'kit_ambiguo', quantidade: n, candidatos: cands.slice(0, 5), texto: `parece um kit de ${n}, mas há mais de um produto possível: ${cands.slice(0, 5).join(', ')} — escolha você` }
      }
      const iguais = achar(sku).filter((s) => s !== sku)
      if (iguais.length) return { tipo: 'sku_parecido', candidatos: iguais.slice(0, 5), texto: `SKU parecido já cadastrado: ${iguais.slice(0, 5).join(', ')} — corrija o SKU no anúncio` }
      return { tipo: 'cadastrar', texto: 'sem produto parecido: cadastre o produto (nasce sem estoque) ou corrija o SKU no anúncio' }
    }
    const itens = faltam.map((x) => ({ sku: x.sku, nome: x.nome, pedidos: x.pedidos.size, unidades: x.unidades, cancelados: x.cancelados, plataformas: [...x.plataformas], contas: [...x.contas],
      anuncios: [...x.anuncios].slice(0, 10), ultima_venda: x.ultimo, sugestao: sugestao(x.sku) }))
      .sort((a, b) => b.unidades - a.unidades || a.sku.localeCompare(b.sku))
    return { dias: d, desde, pedidos_lidos: pedidos.length, total_skus: itens.length, total_vendas: itens.reduce((t, i) => t + i.pedidos, 0), total_unidades: itens.reduce((t, i) => t + i.unidades, 0),
      observacao: 'Estas vendas já aconteceram e NÃO baixaram estoque. Cadastrar o kit ou o produto agora NÃO baixa as vendas antigas — confira a peça pela contagem.', itens }
  }

  async function cadastrarSemEstoque({ empresaId, sku, nome }) {
    const s = txt(sku), n = txt(nome, 250)
    if (!s) throw erro(400, 'Informe o SKU.')
    if (!n) throw erro(400, 'Informe o nome do produto.')
    const comp = await composicao.carregar(empresaId)
    if (comp.ehKit(s)) throw erro(400, `${s} já é um kit.`)
    const ex = await q(sb.from('products').select('sku').eq('empresa_id', empresaId).eq('sku', s), 'produto')
    if (ex && ex.length) throw erro(409, `${s} já está cadastrado.`)
    const r = await sb.from('products').insert({ sku: s, name: n, empresa_id: empresaId, active: true, source: 'tmp10', estoque_atual: null })
    if (r.error) throw erro(r.error.code === '23505' ? 409 : 500, `Não foi possível cadastrar ${s}: ${r.error.message}`)
    log(`🧩 [ESTOQUE] produto ${s} cadastrado SEM estoque (pendente de contagem)`)
    return { sku: s, aviso: 'Produto cadastrado SEM estoque oficial: conte a peça e informe pela "Revisão por contagem". Até lá nada é enviado.' }
  }

  return { anuncio, vincular, desvincular, listarKits, salvarKit, removerKit, vendasSemBaixa, cadastrarSemEstoque }
}

module.exports = { criarGestaoComposicao }
