// TROCAR O SKU DE UM ANÚNCIO QUE JÁ EXISTE (30/12/2026) — Mercado Livre.
// Muda só o SKU: título, preço, fotos, promoção e estoque do anúncio ficam como estão. O SKU novo precisa estar cadastrado nos produtos.
// Depois de o Mercado Livre confirmar, a ligação com o estoque do TMP10 passa para o SKU novo.
'use strict'
const erro = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const skuDe = (i) => String(((i.attributes || []).find((a) => a.id === 'SELLER_SKU') || {}).value_name || i.seller_custom_field || '').trim()
const SKU_OK = (s) => s.length >= 1 && s.length <= 100 && !/[\u0000-\u001f<>]/.test(s)

function criarTrocaDeSku({ sb, ml, apoio, explicarErro, log = console.log, agora = () => Date.now(), esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const iso = () => new Date(agora()).toISOString()
  async function trocar(empresaId, usuario, contaId, itemId, p) {
    const x = p && typeof p === 'object' ? p : {}, id = String(itemId || ''), de = String(x.sku_atual || '').trim(), para = String(x.novo_sku || '').trim()
    if (x.confirmar !== true) throw erro('Confirme a troca do SKU.'); if (!/^MLB\d{5,15}$/.test(id)) throw erro('Código de anúncio inválido.')
    if (!SKU_OK(para)) throw erro('SKU novo inválido.'); if (de === para) throw erro('O SKU novo é igual ao atual.')
    const conta = await apoio.contaML(empresaId, contaId), it = await ml.item(conta, id)
    if (!it || String(it.id) !== id || String(it.seller_id || '') !== String(conta.ml_user_id || '')) throw erro('Este anúncio não é desta conta.', 404)
    if ((it.variations || []).length) throw erro('Este anúncio tem variações: o SKU fica em cada variação e não é trocado aqui.', 409)
    if (it.status === 'closed') throw erro('Este anúncio está encerrado.', 409)
    const atual = skuDe(it)
    if (atual !== de && atual !== para) throw erro(`O SKU deste anúncio é ${atual || '(vazio)'}, e não ${de}. Nada foi enviado.`, 409)
    const { data: ps, error } = await sb.from('products').select('sku').eq('empresa_id', empresaId).eq('sku', para).limit(2)
    if (error) throw erro('Não consegui ler os produtos agora.', 500); if (!ps || ps.length !== 1) throw erro(`O SKU ${para} não está cadastrado nos produtos do TMP10.`, 409)

    // atual === para: o Mercado Livre já mudou numa tentativa anterior e falta só a ligação do estoque
    if (atual !== para) {
      const { data, error: e1 } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: id, titulo: String(it.family_name || it.title || '').slice(0, 200), campos: ['sku'], antes: { sku: atual }, depois: { sku: para }, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
      if (e1) throw erro(e1.code === '23505' ? 'Já existe uma alteração em andamento neste anúncio. Espere terminar.' : 'Não foi possível gravar o histórico. Nada foi enviado.', e1.code === '23505' ? 409 : 503)
      const reg = (Array.isArray(data) ? data[0] : data).id
      let falha = null, incerto = false, agoraSku = null
      try { await ml.alterar(conta, id, { attributes: [{ id: 'SELLER_SKU', value_name: para }] }) } catch (e) { falha = explicarErro(e); incerto = !e.statusML || e.statusML >= 500 }
      if (!falha || incerto) for (let n = 0; n < 4 && agoraSku !== para; n++) { if (n) await esperar(1500); try { agoraSku = skuDe(await ml.item(conta, id)) } catch (e) { /* tenta de novo */ } }
      const ok = agoraSku === para
      await sb.from('anuncios_alteracoes').update({ estado: ok ? 'aplicado' : falha && !incerto ? 'recusado' : 'erro', resultado: { sku: agoraSku, mensagem: ok ? null : falha || 'o Mercado Livre ainda mostra o SKU antigo' }, atualizado_em: iso() }).eq('id', reg)
      if (!ok) throw erro(falha && !incerto ? `O Mercado Livre recusou: ${falha}` : 'O Mercado Livre ainda não mostra o SKU novo. Confira daqui a pouco e tente de novo.', 409)
    }
    const l = await sb.from('product_ml_links').upsert({ empresa_id: empresaId, sku: para, account_nickname: conta.nickname, ml_item_id: id, ml_user_id: conta.ml_user_id, quantity: Number(it.available_quantity) || 0, updated_at: iso() }, { onConflict: 'account_nickname,ml_item_id' })
    if (l && l.error) throw erro('O SKU mudou no Mercado Livre, mas a ligação com o estoque não foi gravada. Repita a troca.', 500)
    const m = await sb.from('promocoes_anuncios').update({ sku: para }).eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('item_id', id)
    if (m && m.error) log(`[ANUNCIOS] ${id}: lista da Central ainda com o SKU antigo (${m.error.message})`)
    log(`[ANUNCIOS][auditoria] ${conta.nickname} ${id}: SKU ${de} → ${para}, por ${usuario.id}`)
    return { item: id, antes: de, sku: para, estoque_ligado: true }
  }
  return { trocar }
}
module.exports = { criarTrocaDeSku }
