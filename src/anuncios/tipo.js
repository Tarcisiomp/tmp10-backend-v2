// TROCAR PREMIUM POR CLÁSSICO (24/12/2026) — pedido do Tarcisio: "todos que for premium você muda para clássico".
// Clássico = gold_special, Premium = gold_pro. API oficial: POST /items/{id}/listing_type { id }.
//   • lista AO VIVO os anúncios ativos e pausados da conta; mostra a comissão de hoje e a nova (por categoria);
//   • só mexe no TIPO: preço, título, fotos, descrição, estoque e promoções não são enviados;
//   • envia só os anúncios escolhidos (até 10 por pedido, a tela manda em blocos), com confirmar=true. Cada um é relido antes e depois;
//   • grava em anuncios_alteracoes (SQL 59) ANTES de enviar. Voltar para Premium só para o anúncio que o TMP10 trocou.
const { emLotes } = require('../promocoes/mercadoLivre')
const PREMIUM = 'gold_pro', CLASSICO = 'gold_special', NOMES = { [PREMIUM]: 'Premium', [CLASSICO]: 'Clássico' }, MAX = 10
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const erro = (m, status = 400) => Object.assign(new Error(m), { status })
const r2 = (v) => Math.round(v * 100) / 100

function criarTrocaDeTipo({ sb, ml, mlPromo, apoio, log = console.log, agora = () => Date.now(), explicarErro, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { contaML, tarifa } = apoio, emAndamento = new Set(), iso = () => new Date(agora()).toISOString()

  async function conferir(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId), ids = await mlPromo.idsDaConta(conta), blocos = [], itens = [], pct = new Map()
    for (let i = 0; i < ids.length; i += 20) blocos.push(ids.slice(i, i + 20))
    let naoLidos = 0
    for (const [i, x] of (await emLotes(blocos, (b) => mlPromo.detalhes(conta, b), { concorrencia: 3, pausaMs: 100, esperar })).entries()) { if (!x.ok) { naoLidos += blocos[i].length; continue } naoLidos += blocos[i].length - x.valor.length; itens.push(...x.valor) }
    const premium = itens.filter((v) => v.listing_type_id === PREMIUM && ['active', 'paused'].includes(v.status))
    const cats = [...new Map(premium.filter((v) => num(v.price) > 0).map((v) => [v.category_id, v])).values()]
    await emLotes(cats, async (v) => {
      const [a, b] = await Promise.all([PREMIUM, CLASSICO].map((t) => tarifa(conta, { preco: num(v.price), categoria: v.category_id, tipoAnuncio: t })))
      if (a && b && num(a.percentual) !== null && num(b.percentual) !== null) pct.set(v.category_id, [num(a.percentual), num(b.percentual)])
    }, { concorrencia: 3, pausaMs: 100, esperar })
    return { conta: conta.nickname, lidos: itens.length, nao_lidos: naoLidos, max_por_envio: MAX, classicos: itens.filter((v) => v.listing_type_id === CLASSICO).length,
      itens: premium.map((v) => { const c = pct.get(v.category_id) || [null, null], p = num(v.price); return { item_id: String(v.id), titulo: String(v.title || '').slice(0, 120), preco: p, situacao: v.status, comissao_hoje_pct: c[0], comissao_nova_pct: c[1], economia: c[0] === null || !p ? null : r2(p * (c[0] - c[1]) / 100) } }) }
  }

  async function trocarUm({ empresaId, usuario, conta, id, para }) {
    const de = para === CLASSICO ? PREMIUM : CLASSICO, r = { item_id: id }
    let v
    try { v = await ml.item(conta, id) } catch (e) { return { ...r, situacao: 'erro', motivo: explicarErro(e) } }
    if (String(v.seller_id || '') !== String(conta.ml_user_id || '')) return { ...r, situacao: 'nao_mudou', motivo: 'este anúncio não é desta conta' }
    if (v.listing_type_id === para) return { ...r, situacao: 'ja_estava' }
    if (v.listing_type_id !== de) return { ...r, situacao: 'nao_mudou', motivo: `o tipo hoje é ${v.listing_type_id}` }
    if (!['active', 'paused'].includes(v.status)) return { ...r, situacao: 'nao_mudou', motivo: `anúncio ${v.status}` }
    if (para === PREMIUM) {
      const { data, error } = await sb.from('anuncios_alteracoes').select('id').eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('item_id', id).contains('campos', ['tipo']).limit(1)
      if (error || !data || !data.length) return { ...r, situacao: 'nao_mudou', motivo: 'só volta para Premium o anúncio que o TMP10 trocou' }
    }
    const { data, error } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: id, titulo: String(v.title || '').slice(0, 200), campos: ['tipo'], antes: { tipo: de, preco: num(v.price) }, depois: { tipo: para }, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
    if (error) return { ...r, situacao: 'erro', motivo: error.code === '23505' ? 'há outra alteração em andamento neste anúncio' : 'não consegui gravar o histórico (nada foi enviado)' }
    const reg = Array.isArray(data) ? data[0].id : data.id
    const fechar = (estado, resultado) => sb.from('anuncios_alteracoes').update({ estado, resultado, atualizado_em: iso() }).eq('id', reg)
    let falha = null
    try { await ml.mudarTipo(conta, id, para) } catch (e) { falha = e }
    // a resposta não basta: relê o anúncio (o ML pode demorar a mostrar, ou ter trocado mesmo sem responder)
    let d = null
    if (!falha || !(falha.statusML >= 400 && falha.statusML < 500)) for (let i = 0; i < 3; i++) { if (i) await esperar(2000); try { d = await ml.item(conta, id) } catch (e) { d = null } if (d && d.listing_type_id === para) break }
    if (d && d.listing_type_id === para) {
      const mudou = num(d.price) !== num(v.price) ? `o preço mostrado mudou de R$ ${v.price} para R$ ${d.price}` : (d.status !== v.status ? `a situação mudou para ${d.status}` : null)
      await fechar(mudou ? 'parcial' : 'aplicado', { mensagem: mudou || `agora é ${NOMES[para]}` })
      log(`[ANUNCIOS][auditoria] ${conta.nickname} ${id}: ${NOMES[de]} → ${NOMES[para]} por ${usuario.id}`)
      return { ...r, situacao: 'trocado', aviso: mudou }
    }
    const recusa = falha && falha.statusML >= 400 && falha.statusML < 500, motivo = falha ? explicarErro(falha) : 'o Mercado Livre aceitou, mas ainda mostra o tipo antigo'
    await fechar(recusa ? 'recusado' : 'erro', { mensagem: motivo.slice(0, 500) })
    return { ...r, situacao: recusa ? 'recusado' : 'erro', motivo }
  }

  async function trocar(empresaId, usuario, contaId, { itens, para = 'classico', confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme a troca.')
    const alvo = { classico: CLASSICO, premium: PREMIUM }[para]; if (!alvo) throw erro('Tipo inválido.')
    const ids = [...new Set((Array.isArray(itens) ? itens : []).map(String))]
    if (!ids.length || ids.length > MAX || ids.some((i) => !/^MLB\d{5,15}$/.test(i))) throw erro(`Envie de 1 a ${MAX} anúncios por vez.`)
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma troca em andamento nesta conta.', 409)
    emAndamento.add(conta.id)
    try { const x = await emLotes(ids, (id) => trocarUm({ empresaId, usuario, conta, id, para: alvo }), { concorrencia: 2, pausaMs: 200, esperar }); return { resultado: x.map((y, i) => (y.ok ? y.valor : { item_id: ids[i], situacao: 'erro', motivo: String((y.erro && y.erro.message) || 'falha').slice(0, 200) })) } } finally { emAndamento.delete(conta.id) }
  }
  return { conferir, trocar }
}
module.exports = { criarTrocaDeTipo }
