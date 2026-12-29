// DESCONTO ESCOLHIDO EM TODAS AS PROMOÇÕES (24/12/2026) — pedido do Tarcisio: "coloca 10% de desconto em todas as promoções que tiver".
// O administrador escolhe os anúncios e a porcentagem; o TMP10 coloca ESSE desconto em cada promoção aberta em que o vendedor
// define o preço: campanha do Mercado Livre (DEAL), campanha da loja (SELLER_CAMPAIGN) e desconto próprio (PRICE_DISCOUNT).
//   • promoção com preço fixado pelo ML (cofinanciada etc.) e Oferta Relâmpago (reserva estoque) não entram: aparecem com o motivo;
//   • preço fora da faixa que o ML aceita não entra, e nunca é trocado por outra porcentagem;
//   • nunca com prejuízo. Custo pelo vínculo do anúncio ou, sem vínculo, pelo SKU exatamente igual;
//   • desconto próprio já no ar com outro preço é trocado (o ML só aceita um). Se o novo falhar, o anterior é devolvido;
//   • conferir → aplicar com confirmar=true e a mesma impressão digital. O preço cheio NUNCA muda;
//   • tudo fica em promocoes_relampago_adesoes. Não precisa de SQL novo.
//
// TIRAR DA PROMOÇÃO (29/12/2026) — pedido do Tarcisio: subir o preço cheio e tirar o desconto das telas que não chegam a 50% livre.
//   • só sai das promoções em que o vendedor define o preço (as mesmas em que este módulo coloca), valendo ou programadas;
//   • tirarConferir (só lê) → tirar com confirmar=true e a mesma impressão digital. O preço cheio NUNCA muda aqui;
//   • a prova é a releitura: só conta como "saiu" o que o Mercado Livre não mostra mais.
const crypto = require('crypto')
const { calcularItem, avaliarBloqueio, r2 } = require('./calculo')
const { classificarPromocoes } = require('./classificar')

const FAIXA = { DEAL: 'Campanha do Mercado Livre', SELLER_CAMPAIGN: 'Campanha da loja', PRICE_DISCOUNT: 'Desconto próprio' }
const OUTRAS = { LIGHTNING: 'reserva estoque: use a tela da Oferta Relâmpago', SMART_LIGHTNING: 'o preço é definido pelo Mercado Livre' }
const DIAS = [30, 14], DIA_MS = 864e5, MAX_ITENS = 20
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const erro = (m, status = 400, extra = {}) => Object.assign(new Error(m), { status, ...extra })
const dia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
const igual = (a, b) => num(a) !== null && num(b) !== null && Math.abs(a - b) < 0.005

function criarDescontoEscolhido({ sb, ml, servico, descontoAuto, log = console.log, agora = () => Date.now(), execucaoReal = () => false, esperaMs = 4000 }) {
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const emAndamento = new Set(), iso = () => new Date(agora()).toISOString()

  async function planejar(empresaId, contaId, { itens, desconto_pct: pct0 } = {}) {
    const conta = await contaML(empresaId, contaId), pct = num(pct0)
    if (!Number.isInteger(pct) || pct < 5 || pct > 70) throw erro('Informe o desconto: um número inteiro de 5 a 70.')
    const ids = [...new Set((Array.isArray(itens) ? itens : []).map(String))]
    if (!ids.length || ids.length > MAX_ITENS || ids.some((i) => !/^MLB\d{5,15}$/.test(i))) throw erro(`Informe de 1 a ${MAX_ITENS} anúncios.`)
    const vivos = (await ml.detalhes(conta, ids)).filter((v) => String(v.seller_id || conta.ml_user_id) === String(conta.ml_user_id))
    const produtos = await produtosPorItem(empresaId, conta, ids); await descontoAuto.apoio.completarPeloSku(empresaId, vivos, produtos)
    const imposto = await impostoDaEmpresa(empresaId), plano = []
    for (const id of ids) {
      const v = vivos.find((x) => String(x.id) === id), l = { item_id: id, titulo: v ? String(v.title || '').slice(0, 120) : null, promocoes: [], motivo: null }
      plano.push(l)
      if (!v) { l.motivo = 'anúncio não encontrado nesta conta'; continue }
      if (v.status !== 'active' || !(num(v.available_quantity) > 0)) { l.motivo = 'o anúncio precisa estar ativo e com estoque'; continue }
      const cls = classificarPromocoes(await ml.promocoesDoItem(conta, id)), proprio = cls.ativas.find((a) => a.tipo_ml === 'PRICE_DISCOUNT')
      const cheio = [...cls.candidatas, ...cls.ativas].map((x) => x.preco_original).find((x) => x > 0) || num(v.original_price) || num(v.price)
      const previa = calcularItem({ precoOriginal: cheio, descontoPct: pct, produto: produtos.get(id) || null, impostoPct: imposto, tarifa: null, frete: null }), preco = previa.preco_promocional
      let t = null, f = null
      try { t = await tarifa(conta, { preco, categoria: v.category_id, tipoAnuncio: v.listing_type_id }) } catch (e) { t = null }
      try { f = await freteDaLoja(conta, { item_id: id, frete_gratis: !!(v.shipping && v.shipping.free_shipping) }) } catch (e) { f = null }
      const k = calcularItem({ precoOriginal: cheio, descontoPct: pct, produto: produtos.get(id) || null, impostoPct: imposto, tarifa: t, frete: f })
      const av = avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
      Object.assign(l, { preco_cheio: cheio, preco, lucro: k.lucro, margem_pct: k.margem_pct, calculo: k })
      if (!av.aprovado) { l.motivo = av.motivo; continue }
      const por = (c, situacao, motivo = null) => l.promocoes.push({ tipo: c.tipo_ml, nome: c.nome || FAIXA[c.tipo_ml] || c.tipo_ml, promocao_id: c.id || null, inicio: c.inicio, fim: c.fim, situacao, motivo })
      for (const c of cls.candidatas) {
        if (!FAIXA[c.tipo_ml]) por(c, 'nao_entra', OUTRAS[c.tipo_ml] || 'o preço é definido pelo Mercado Livre')
        else if ((c.preco_min && preco < c.preco_min - 0.004) || (c.preco_max && preco > c.preco_max + 0.004)) por(c, 'nao_entra', `o Mercado Livre só aceita de R$ ${c.preco_min} a R$ ${c.preco_max}`)
        else if (c.tipo_ml !== 'PRICE_DISCOUNT' && !c.id) por(c, 'nao_entra', 'o Mercado Livre não informou o código da campanha')
        else if (c.tipo_ml !== 'PRICE_DISCOUNT' || !proprio) por(c, 'entrar')
      }
      for (const a of cls.ativas) {
        if (igual(a.preco, preco)) por(a, 'ja_esta')
        else if (a.tipo_ml === 'PRICE_DISCOUNT') { por(a, 'trocar', `hoje está a R$ ${a.preco}`); Object.assign(l.promocoes[l.promocoes.length - 1], { preco_anterior: a.preco, fim_anterior: a.fim }) }
        else por(a, 'nao_entra', `já está nela a R$ ${a.preco}`)
      }
      // campanha primeiro: com o desconto próprio no ar, o ML pode baixar o teto da campanha
      l.promocoes.sort((a, b) => (a.tipo === 'PRICE_DISCOUNT') - (b.tipo === 'PRICE_DISCOUNT'))
    }
    const digital = crypto.createHash('sha256').update(JSON.stringify([conta.id, pct, plano.map((l) => [l.item_id, l.preco, l.motivo, l.promocoes.map((p) => [p.tipo, p.promocao_id, p.situacao])])])).digest('hex')
    return { conta, pct, plano, digital }
  }
  const publico = (p) => ({ desconto_pct: p.pct, digital: p.digital, real: execucaoReal(), itens: p.plano.map(({ calculo, ...l }) => l) })

  async function proprio(conta, id, preco, dias) {
    const hoje = dia(agora()), fim = dia(agora() + (dias - 1) * DIA_MS)
    await ml.enviarDescontoProprio(conta, id, { preco, inicio: `${hoje}T00:00:00`, fim: `${fim}T23:59:59` })
    return fim
  }
  async function porProprio(conta, id, preco, { insistir = false } = {}) {
    let ult
    for (let i = 0; i < (insistir ? 3 : 1); i++) { // logo depois de tirar o anterior, o ML pode demorar a liberar
      if (i) await ml.esperar(esperaMs)
      for (const d of DIAS) try { return await proprio(conta, id, preco, d) } catch (e) { ult = e; if (![400, 422].includes(e.status) || /credibility/i.test(`${e.message} ${e.codigoML || ''}`)) throw e }
    }
    throw ult
  }

  async function colocar({ empresaId, usuario, conta, l, p, pct }) {
    const hoje = dia(agora()), ehProprio = p.tipo === 'PRICE_DISCOUNT'
    const linha = { empresa_id: empresaId, conta_id: conta.id, item_id: l.item_id, oferta_id: ehProprio ? `PRICE_DISCOUNT@${hoje}@${pct}` : p.promocao_id, inicio: ehProprio ? hoje : p.inicio, fim: ehProprio ? dia(agora() + 29 * DIA_MS) : p.fim, preco_original: l.preco_cheio, preco_oferta: l.preco, estoque_reservado: null,
      lucro_previsto: l.lucro, margem_prevista: l.margem_pct, calculo: { ...l.calculo, tipo: p.tipo, regra: 'desconto_escolhido' }, origem: 'manual', usuario_id: usuario.id, estado: 'enviando', criado_em: iso(), atualizado_em: iso() }
    const { data, error } = await sb.from('promocoes_relampago_adesoes').insert(linha).select('id')
    if (error) return { situacao: 'erro', motivo: error.code === '23505' ? 'já foi enviado hoje: confira a promoção no anúncio' : 'não consegui registrar no banco (nada foi enviado)' }
    const reg = Array.isArray(data) ? data[0].id : data.id
    const fechar = (c) => sb.from('promocoes_relampago_adesoes').update({ ...c, atualizado_em: iso() }).eq('id', reg).eq('empresa_id', empresaId).eq('estado', 'enviando')
    let tirou = false
    try {
      let fim = p.fim
      if (!ehProprio) await ml.participarCampanha(conta, l.item_id, { promocaoId: p.promocao_id, tipo: p.tipo, preco: l.preco })
      else {
        if (p.situacao === 'trocar') { await ml.sairDaPromocao(conta, l.item_id, { tipo: 'PRICE_DISCOUNT' }); tirou = true; await ml.esperar(esperaMs) }
        fim = await porProprio(conta, l.item_id, l.preco, { insistir: tirou })
      }
      await fechar({ estado: 'ativado', fim, resposta: { price: l.preco } })
      log(`[DESCONTO-ESCOLHIDO][auditoria] ${conta.nickname} ${l.item_id}: ${pct}% em ${p.nome} (${p.tipo}) a R$ ${l.preco}, lucro R$ ${l.lucro} — ${usuario.id}`)
      return { situacao: p.situacao === 'trocar' ? 'trocou' : 'entrou', fim }
    } catch (e) {
      const incerto = !(e.status >= 400 && e.status < 500); let msg = String(e.message || 'falha').slice(0, 250)
      if (tirou) { try { await porProprio(conta, l.item_id, p.preco_anterior, { insistir: true }); msg += ' — o desconto anterior voltou' } catch (e2) { msg += ' — ATENÇÃO: o desconto anterior saiu e não voltou' } }
      await fechar({ estado: incerto ? 'erro' : 'recusado', erro: msg })
      return { situacao: incerto ? 'erro' : 'recusado', motivo: msg }
    }
  }

  async function aplicar(empresaId, usuario, contaId, { itens, desconto_pct, digital, confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme clicando em "Colocar desconto".')
    if (!execucaoReal()) throw erro('O envio real está desligado no servidor.', 409)
    if (emAndamento.has(contaId)) throw erro('Já existe um envio em andamento nesta conta.', 409)
    emAndamento.add(contaId)
    try {
      const pl = await planejar(empresaId, contaId, { itens, desconto_pct })
      if (!digital || digital !== pl.digital) throw erro('Algo mudou desde que você conferiu. Nada foi enviado: confira de novo.', 409, { conferir_de_novo: true })
      for (const l of pl.plano) for (const p of l.promocoes) if (['entrar', 'trocar'].includes(p.situacao)) Object.assign(p, { motivo: null }, await colocar({ empresaId, usuario, conta: pl.conta, l, p, pct: pl.pct }))
      try { await servico.atualizarEspelhoDosItens(empresaId, pl.conta, pl.plano.map((l) => l.item_id)) } catch (e) { /* o espelho é só cache */ }
      return publico(pl)
    } finally { emAndamento.delete(contaId) }
  }

  const chave = (a) => `${a.tipo_ml}|${a.id || ''}`
  async function planoTirar(empresaId, contaId, { itens, tipos } = {}) {
    const conta = await contaML(empresaId, contaId), ids = [...new Set((Array.isArray(itens) ? itens : []).map(String))]
    if (!ids.length || ids.length > MAX_ITENS || ids.some((i) => !/^MLB\d{5,15}$/.test(i))) throw erro(`Informe de 1 a ${MAX_ITENS} anúncios.`)
    const quais = Array.isArray(tipos) && tipos.length ? tipos.map(String) : Object.keys(FAIXA)
    if (quais.some((t) => !FAIXA[t])) throw erro('Só dá para tirar de campanha do Mercado Livre, campanha da loja e desconto próprio.')
    const vivos = (await ml.detalhes(conta, ids)).filter((v) => String(v.seller_id || conta.ml_user_id) === String(conta.ml_user_id)), plano = []
    for (const id of ids) {
      const v = vivos.find((x) => String(x.id) === id), l = { item_id: id, titulo: v ? String(v.title || '').slice(0, 120) : null, promocoes: [], motivo: v ? null : 'anúncio não encontrado nesta conta' }
      plano.push(l); if (!v) continue
      for (const a of classificarPromocoes(await ml.promocoesDoItem(conta, id)).ativas) {
        const sai = quais.includes(a.tipo_ml)
        l.promocoes.push({ tipo: a.tipo_ml, nome: a.nome || FAIXA[a.tipo_ml] || a.tipo_ml, promocao_id: a.id || null, preco: a.preco, status: a.status, fim: a.fim, situacao: sai ? 'sair' : 'fica', motivo: sai || FAIXA[a.tipo_ml] ? null : 'o preço é definido pelo Mercado Livre: não sai por aqui' })
      }
      l.promocoes.sort((a, b) => (a.tipo === 'PRICE_DISCOUNT') - (b.tipo === 'PRICE_DISCOUNT'))
    }
    const digital = crypto.createHash('sha256').update(JSON.stringify(['tirar', conta.id, plano.map((l) => [l.item_id, l.motivo, l.promocoes.map((p) => [p.tipo, p.promocao_id, p.preco, p.situacao])])])).digest('hex')
    return { conta, plano, digital }
  }
  const tirarConferir = async (...a) => { const p = await planoTirar(...a); return { itens: p.plano, digital: p.digital, real: execucaoReal() } }
  async function tirar(empresaId, usuario, contaId, { itens, tipos, digital, confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme clicando em "Tirar da promoção".')
    if (!execucaoReal()) throw erro('O envio real está desligado no servidor.', 409)
    if (emAndamento.has(contaId)) throw erro('Já existe um envio em andamento nesta conta.', 409)
    emAndamento.add(contaId)
    try {
      const pl = await planoTirar(empresaId, contaId, { itens, tipos }), { conta } = pl
      if (!digital || digital !== pl.digital) throw erro('Algo mudou desde que você conferiu. Nada foi enviado: confira de novo.', 409, { conferir_de_novo: true })
      for (const l of pl.plano) {
        const alvos = l.promocoes.filter((p) => p.situacao === 'sair'); if (!alvos.length) continue
        for (const p of alvos) try { await ml.sairDaPromocao(conta, l.item_id, { tipo: p.tipo, promocaoId: p.promocao_id }); p.situacao = 'conferir' } catch (e) { p.situacao = e.status >= 400 && e.status < 500 ? 'recusado' : 'conferir'; p.motivo = String(e.message || 'falha').slice(0, 250) }
        // o Mercado Livre pode demorar uns segundos para mostrar a saída
        for (let i = 0; i < 3 && alvos.some((p) => p.situacao === 'conferir'); i++) {
          await ml.esperar(esperaMs)
          try { const ainda = new Set(classificarPromocoes(await ml.promocoesDoItem(conta, l.item_id)).ativas.map(chave)); for (const p of alvos) if (p.situacao === 'conferir' && !ainda.has(`${p.tipo}|${p.promocao_id || ''}`)) Object.assign(p, { situacao: 'saiu', motivo: null }) } catch (e) { /* tenta de novo */ }
        }
        for (const p of alvos) {
          if (p.situacao === 'conferir') p.motivo = p.motivo || 'o Mercado Livre ainda mostra o anúncio nesta promoção: confira de novo em alguns minutos'
          log(`[DESCONTO-ESCOLHIDO][auditoria] ${conta.nickname} ${l.item_id}: TIRAR de ${p.nome} (${p.tipo}, R$ ${p.preco}) → ${p.situacao} — ${usuario.id}`)
        }
      }
      try { await servico.atualizarEspelhoDosItens(empresaId, conta, pl.plano.map((l) => l.item_id)) } catch (e) { /* o espelho é só cache */ }
      return { itens: pl.plano, digital: pl.digital, real: true }
    } finally { emAndamento.delete(contaId) }
  }
  return { conferir: async (...a) => publico(await planejar(...a)), aplicar, tirarConferir, tirar }
}

module.exports = { criarDescontoEscolhido }
