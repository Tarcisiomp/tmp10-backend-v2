// PREÇO DE ATACADO E OBJETIVOS DO ANÚNCIO (31/12/2026) — Mercado Livre.
// Atacado = "preços por quantidade % B2B": a partir de N unidades, X% de desconto, só para comprador com CNPJ. O desconto vale sobre o preço
// do momento (se há promoção, soma com ela). Por isso o lucro é conferido no MENOR preço: o cheio e o de cada promoção ativa ou já marcada.
// Regra da loja: com prejuízo, sem custo ou sem dado para calcular, nada é enviado.
'use strict'
const { calcularItem, avaliarBloqueio, r2 } = require('../promocoes/calculo')
const { classificarPromocoes } = require('../promocoes/classificar')
const erro = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const pct = (v) => String(r2(v)).replace('.', ',') + '%'
const CONTEXTO = ['channel_marketplace', 'user_type_business']
const skuDe = (x) => String(((x.attributes || []).find((a) => a && a.id === 'SELLER_SKU') || {}).value_name || x.seller_custom_field || '').trim()

function criarAtacado({ sb, ml, mlPromo, apoio, explicarErro, log = console.log, agora = () => Date.now(), esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = apoio
  const iso = () => new Date(agora()).toISOString()
  const empresas = new Map() // conta → já está liberada para vender no atacado?

  async function liberada(conta) {
    const k = String(conta.ml_user_id), c = empresas.get(k)
    if (c && agora() - c.em < 36e5) return c.ok
    const u = await ml.vendedor(conta), ok = ((u && u.tags) || []).includes('business')
    empresas.set(k, { ok, em: agora() }); return ok
  }
  function faixasDe(p) {
    const novas = (p.price_per_quantity || []).map((x) => ({ id: String(x.id), minimo: num((x.conditions || {}).min_purchase_unit), desconto_pct: num(x.percentage), preco: null }))
    const antigas = (p.prices || []).filter((x) => x && x.conditions && num(x.conditions.min_purchase_unit) > 1).map((x) => ({ id: String(x.id), minimo: num(x.conditions.min_purchase_unit), desconto_pct: null, preco: num(x.amount) }))
    return { faixas: [...novas, ...antigas], antigas: antigas.length }
  }
  // custo do anúncio; com variações de SKUs diferentes vale o MAIOR custo (nenhuma variação pode dar prejuízo)
  async function produtoDe(empresaId, conta, it) {
    const id = String(it.id), vars = it.variations || []
    if (!vars.length) return (await produtosPorItem(empresaId, conta, [id])).get(id) || null
    const skus = [...new Set(vars.map(skuDe))]
    if (skus.some((s) => !s)) { if (skus.length === 1) return (await produtosPorItem(empresaId, conta, [id])).get(id) || null; throw erro('Há variação sem SKU: não dá para conferir o custo de todas.', 409) }
    const { data, error } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).in('sku', skus)
    if (error) throw erro('Não consegui ler os custos agora.', 500)
    const falta = skus.filter((s) => !(data || []).some((p) => p.sku === s && num(p.custo_produto) > 0))
    if (falta.length) throw erro(`Bloqueado: variação sem preço de custo (${falta.slice(0, 5).join(', ')}).`, 409)
    const total = (p) => ['custo_produto', 'custo_embalagem', 'custo_saquinho', 'custo_frete', 'custo_outros'].reduce((s, k) => s + (num(p[k]) || 0), 0)
    return data.sort((a, b) => total(b) - total(a))[0]
  }
  async function conta1(empresaId, conta, it, produto, preco) {
    const imposto = await impostoDaEmpresa(empresaId)
    let t = null, f = null
    try { t = await tarifa(conta, { preco, categoria: it.category_id, tipoAnuncio: it.listing_type_id }) } catch (e) { t = null }
    try { f = await freteDaLoja(conta, { item_id: String(it.id), frete_gratis: !!(it.shipping && it.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularItem({ precoOriginal: preco, descontoPct: 0, produto, impostoPct: imposto, tarifa: t, frete: f })
    const av = avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
    return { preco, lucro: k.lucro, margem_pct: k.margem_pct, custo: k.custo_produto, envio: k.frete, aprovado: av.aprovado, motivo: av.motivo }
  }

  function pedido(p) {
    const x = p && typeof p === 'object' ? p : {}, minimo = num(x.minimo), desconto = num(x.desconto_pct)
    if (!Number.isInteger(minimo) || minimo < 2 || minimo > 100) throw erro('A quantidade mínima do atacado vai de 2 a 100.')
    if (desconto === null || desconto <= 0 || desconto > 50 || Math.abs(Math.round(desconto * 100) - desconto * 100) > 1e-6) throw erro('Desconto do atacado inválido (até 50%).')
    return { minimo, desconto }
  }
  async function ler(empresaId, contaId, itemId) {
    const id = String(itemId || ''); if (!/^MLB\d{5,15}$/.test(id)) throw erro('Código de anúncio inválido.')
    const conta = await contaML(empresaId, contaId), it = await ml.item(conta, id)
    if (!it || String(it.id) !== id || String(it.seller_id || '') !== String(conta.ml_user_id || '')) throw erro('Este anúncio não é desta conta.', 404)
    return { id, conta, it }
  }

  // só lê: atacado que já existe, o cálculo no menor preço e o que o Mercado Livre exige
  async function conferir(empresaId, contaId, itemId, p) {
    const { minimo, desconto } = pedido(p), { id, conta, it } = await ler(empresaId, contaId, itemId)
    const base = { item: id, minimo, desconto_pct: desconto, sku: skuDe(it) || null, preco: num(it.price) }
    if (!(await liberada(conta))) return { ...base, situacao: 'conta_nao_liberada', motivo: 'O Mercado Livre ainda não liberou o preço de atacado para esta conta.' }
    const precos = await ml.precos(conta, id), { faixas, antigas } = faixasDe(precos), volta = { ...base, versao: num(precos.version), faixas, antigas }
    if (faixas.length === 1 && faixas[0].minimo === minimo && faixas[0].desconto_pct === desconto) volta.igual = true
    if (it.status !== 'active' && it.status !== 'paused') return { ...volta, situacao: 'bloqueado', motivo: `O anúncio está "${it.status}" no Mercado Livre.` }
    const promos = classificarPromocoes(await mlPromo.promocoesDoItem(conta, id)).ativas.map((a) => a.preco).filter((v) => v > 0)
    const cheios = [num(it.price), ...(it.variations || []).map((v) => num(v.price))].filter((v) => v > 0)
    if (!cheios.length) return { ...volta, situacao: 'bloqueado', motivo: 'Anúncio sem preço.' }
    const menor = Math.min(...cheios, ...promos)
    let k; try { k = await conta1(empresaId, conta, it, await produtoDe(empresaId, conta, it), r2(menor * (1 - desconto / 100))) } catch (e) { if (e.status === 409) return { ...volta, situacao: 'bloqueado', motivo: e.message }; throw e }
    Object.assign(volta, { menor_preco: menor, preco_atacado: k.preco, lucro: k.lucro, margem_pct: k.margem_pct, custo: k.custo })
    if (!k.aprovado || !(k.lucro > 0)) return { ...volta, situacao: 'bloqueado', motivo: k.motivo || 'Bloqueado: no atacado não sobra lucro.' }
    if (volta.igual) return { ...volta, situacao: 'ja_tem' }
    // outro atacado (inclusive o do modelo antigo, em reais) só é trocado se pedirem
    if (faixas.length && !(p && p.substituir === true)) return { ...volta, situacao: 'tem_outro', motivo: 'Já existe outro preço de atacado neste anúncio.' }
    const rec = await ml.recomendacaoAtacado(conta, id, minimo, num(it.price)), x = ((rec && rec.recommendations) || []).find((y) => num(y.quantity) === minimo)
    if (x) {
      volta.minimo_ml_pct = num((x.discount || {}).percentage)
      if (x.is_incoherent_quantity) return { ...volta, situacao: 'recusado_ml', motivo: `O Mercado Livre não aceita atacado a partir de ${minimo} unidades neste anúncio.` }
      if (volta.minimo_ml_pct !== null && volta.minimo_ml_pct > desconto) return { ...volta, situacao: 'recusado_ml', motivo: `O Mercado Livre só aceita a partir de ${pct(volta.minimo_ml_pct)} de desconto para ${minimo} unidades.` }
    }
    // frete das N unidades juntas, informado pelo Mercado Livre: se for maior que o já contado (N × o frete de 1), a diferença sai do lucro
    const envio = x && x.shipping ? num(x.shipping.cost) : null
    if (envio !== null) {
      volta.envio_total_ml = envio
      const extra = envio - (num(k.envio) || 0) * minimo
      if (extra > 0) { volta.lucro = r2(k.lucro - extra / minimo); volta.margem_pct = r2(volta.lucro / k.preco * 100) }
      if (!(volta.lucro > 0)) return { ...volta, situacao: 'bloqueado', motivo: `Bloqueado: com o frete de ${minimo} unidades juntas não sobra lucro no atacado.` }
    }
    return { ...volta, situacao: 'pode' }
  }

  async function gravar(empresaId, usuario, contaId, id, conta, it, antes, depois, enviar, conferiu) {
    const { data, error } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: id, titulo: String(it.family_name || it.title || '').slice(0, 200), campos: ['atacado'], antes: { atacado: antes }, depois: { atacado: depois }, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
    if (error) throw erro(error.code === '23505' ? 'Já existe uma alteração em andamento neste anúncio. Espere terminar.' : 'Não foi possível gravar o histórico. Nada foi enviado.', error.code === '23505' ? 409 : 503)
    const reg = (Array.isArray(data) ? data[0] : data).id
    let falha = null, incerto = false, faixas = null, ok = false
    try { await enviar() } catch (e) { falha = explicarErro(e); incerto = !e.statusML || e.statusML >= 500 }
    if (!falha || incerto) for (let n = 0; n < 4 && !ok; n++) { if (n) await esperar(1500); try { faixas = faixasDe(await ml.precos(conta, id)).faixas; ok = conferiu(faixas) } catch (e) { /* tenta de novo */ } }
    await sb.from('anuncios_alteracoes').update({ estado: ok ? 'aplicado' : falha && !incerto ? 'recusado' : 'erro', resultado: { atacado: faixas, mensagem: ok ? null : falha || 'o Mercado Livre ainda não mostra a mudança' }, atualizado_em: iso() }).eq('id', reg)
    if (!ok) throw erro(falha && !incerto ? falha : 'O Mercado Livre ainda não mostra o preço de atacado. Confira daqui a pouco.', 409)
    log(`[ANUNCIOS][auditoria] ${conta.nickname} ${id}: atacado ${JSON.stringify(depois)}, por ${usuario.id}`)
    return faixas
  }

  async function aplicar(empresaId, usuario, contaId, itemId, p) {
    const x = p && typeof p === 'object' ? p : {}; if (x.confirmar !== true) throw erro('Confirme o preço de atacado.')
    if (x.remover === true) {
      const { id, conta, it } = await ler(empresaId, contaId, itemId), pr = await ml.precos(conta, id), { faixas, antigas } = faixasDe(pr)
      if (!faixas.length) return { item: id, situacao: 'sem_atacado' }
      if (antigas) throw erro('Este atacado foi feito no modelo antigo: tire pelo Mercado Livre.', 409)
      await gravar(empresaId, usuario, contaId, id, conta, it, faixas, [], () => ml.gravarAtacado(conta, id, pr.version, []), (f) => !f.length)
      return { item: id, situacao: 'removido' }
    }
    const c = await conferir(empresaId, contaId, itemId, x)
    if (c.situacao === 'ja_tem') return c
    if (c.situacao !== 'pode') throw erro(c.motivo, 409, { situacao: c.situacao })
    if (c.versao === null) throw erro('O Mercado Livre não informou a versão do preço. Nada foi enviado.', 409)
    const { id, conta, it } = await ler(empresaId, contaId, itemId)
    if (num(it.price) !== c.preco) throw erro('O preço mudou agora. Confira de novo. Nada foi enviado.', 409)
    const faixa = { type: 'discount_percentage', percentage: c.desconto_pct, conditions: { context_restrictions: CONTEXTO, min_purchase_unit: c.minimo, eligible: true } }
    const faixas = await gravar(empresaId, usuario, contaId, id, conta, it, c.faixas, [{ minimo: c.minimo, desconto_pct: c.desconto_pct }], () => ml.gravarAtacado(conta, id, c.versao, [faixa], c.antigas > 0), (f) => f.length === 1 && f[0].minimo === c.minimo && f[0].desconto_pct === c.desconto_pct)
    return { ...c, faixas, situacao: 'aplicado' }
  }

  // objetivos que o Mercado Livre mostra na tela do anúncio (só lê)
  async function objetivos(empresaId, contaId, itemId) {
    const { id, conta, it } = await ler(empresaId, contaId, itemId)
    let d = null
    try { d = await ml.objetivos(conta, id) } catch (e) { if (e.statusML !== 404) throw e }
    if (!d) return { item: id, calculado: false, nota: null, nivel: null, faltam: [] }
    const faltam = (d.buckets || []).flatMap((b) => (b.variables || []).flatMap((v) => (v.rules || []).filter((r) => r && r.status === 'PENDING').map((r) => ({ grupo: v.key, regra: r.key, aviso: r.mode === 'WARNING', feito: num(r.progress), texto: String((r.wordings || {}).title || v.title || '').slice(0, 300) }))))
    return { item: id, sku: skuDe(it) || null, calculado: true, nota: num(d.score), nivel: d.level_wording || d.level || null, calculado_em: d.calculated_at || null, faltam }
  }
  return { conferir, aplicar, objetivos }
}
module.exports = { criarAtacado }
