// DADOS QUE FALTAM NO MODELO — medida e peso da embalagem e código de barras.
// Só LÊ: procura nos anúncios do MESMO produto (equivalencia.js) em todas as contas do Mercado Livre da empresa. Nunca inventa valor.
const { chaveProduto } = require('./equivalencia')
const MEDIDAS = ['HEIGHT', 'WIDTH', 'LENGTH', 'WEIGHT'].map((x) => 'SELLER_PACKAGE_' + x)
const MAX_ANUNCIOS = 15
const valor = (l, id) => { const a = (l || []).find((x) => x && x.id === id); return a && a.value_name ? String(a.value_name).trim() : '' }

// medidas completas (as 4) ou null. Ordem: informada pelo vendedor → medida pelo ML → campo antigo "AxLxC,peso"
function medidasDe(attrs, shipping) {
  for (const p of ['SELLER_PACKAGE_', 'PACKAGE_']) {
    const v = MEDIDAS.map((id) => valor(attrs, id.replace('SELLER_PACKAGE_', p)))
    if (v.every((x) => parseFloat(x.replace(',', '.')) > 0)) return Object.fromEntries(MEDIDAS.map((id, i) => [id, v[i]]))
  }
  const m = String((shipping || {}).dimensions || '').match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/)
  return m && m.slice(1).every((x) => Number(x) > 0) ? { [MEDIDAS[0]]: `${m[1]} cm`, [MEDIDAS[1]]: `${m[2]} cm`, [MEDIDAS[2]]: `${m[3]} cm`, [MEDIDAS[3]]: `${m[4]} g` } : null
}

// medida digitada na tela: 4 números inteiros (cm e gramas); fração arredonda para cima. Nada digitado = null
function medidasDigitadas(e) {
  if (!e || typeof e !== 'object') return null
  const v = ['altura', 'largura', 'comprimento', 'peso_g'].map((k) => (e[k] === undefined || e[k] === null || e[k] === '' ? null : Math.ceil(Number(e[k]))))
  if (v.every((x) => x === null)) return null
  if (v.some((x) => x === null)) throw Object.assign(new Error('Preencha as 3 medidas e o peso da embalagem.'), { status: 400 })
  if (v.some((x) => !Number.isFinite(x) || x < 1) || v.slice(0, 3).some((x) => x > 200) || v[3] > 50000) throw Object.assign(new Error('Medida ou peso da embalagem inválido (até 200 cm e 50.000 g).'), { status: 400 })
  return Object.fromEntries(MEDIDAS.map((id, i) => [id, `${v[i]} ${i === 3 ? 'g' : 'cm'}`]))
}

// lê um anúncio; com variações, vale só a variação do mesmo produto
function dadosDe(it, chave) {
  let attrs = it.attributes || []
  if ((it.variations || []).length) {
    const v = it.variations.find((x) => chaveProduto(valor(x.attributes, 'SELLER_SKU') || x.seller_custom_field) === chave)
    if (!v) return null
    const da = new Set((v.attributes || []).filter((a) => a && a.value_name).map((a) => a.id))
    attrs = [...(v.attributes || []), ...attrs.filter((a) => a && !da.has(a.id) && a.id !== 'GTIN' && a.id !== 'EMPTY_GTIN_REASON')]
  }
  return { gtin: valor(attrs, 'GTIN'), sem_gtin: valor(attrs, 'EMPTY_GTIN_REASON'), medidas: medidasDe(attrs, it.shipping), marca: valor(attrs, 'BRAND'), categoria: it.category_id || null }
}

function criarCompletar({ sb, ml, contaML }) {
  async function procurar(empresaId, sku) {
    const chave = chaveProduto(sku); if (!chave) return []
    const linhas = []
    for (let p = 0; p <= 60; p++) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id, sku, conta_id, status_ml').eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(p * 1000, p * 1000 + 999)
      if (error || !Array.isArray(data)) throw Object.assign(new Error('Não consegui ler a lista de anúncios das contas.'), { status: 500 })
      linhas.push(...data.filter((x) => chaveProduto(x.sku) === chave)); if (data.length < 1000) break
    }
    const mesmo = String(sku).toLowerCase(), nota = (x) => (String(x.sku).toLowerCase() === mesmo ? 0 : 2) + (x.status_ml === 'active' ? 0 : 1)
    const contas = new Map(), achados = []
    for (const x of linhas.sort((a, b) => nota(a) - nota(b)).slice(0, MAX_ANUNCIOS)) {
      try {
        if (!contas.has(x.conta_id)) contas.set(x.conta_id, await contaML(empresaId, x.conta_id))
        const c = contas.get(x.conta_id), it = await ml.item(c, x.item_id)
        if (!it || String(it.seller_id || '') !== String(c.ml_user_id || '')) continue
        const d = dadosDe(it, chave); if (d) achados.push({ item: x.item_id, conta: c.nickname, sku: x.sku, situacao: it.status || null, ...d })
      } catch (e) { /* um anúncio que não abre não impede os outros */ }
    }
    return achados
  }
  // a medida que mais se repete; no empate, a mais pesada (não cobra frete a menos)
  function escolherMedidas(achados) {
    const m = new Map()
    for (const a of achados) if (a.medidas) { const k = JSON.stringify(a.medidas), x = m.get(k) || { n: 0, a }; x.n++; m.set(k, x) }
    const gramas = (s) => { const n = parseFloat(String(s).replace(',', '.')); return /kg/i.test(s) ? n * 1000 : n }
    const l = [...m.values()].sort((x, y) => y.n - x.n || gramas(y.a.medidas[MEDIDAS[3]]) - gramas(x.a.medidas[MEDIDAS[3]]))
    return l.length ? { medidas: l[0].a.medidas, item: l[0].a.item, conta: l[0].a.conta, divergentes: l.length - 1 } : null
  }
  return { procurar, escolherMedidas }
}
module.exports = { criarCompletar, medidasDe, medidasDigitadas, dadosDe, MEDIDAS }
