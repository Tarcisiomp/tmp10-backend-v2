// Estoque Central — AUDITORIA PARA ATIVAR A SINCRONIZAÇÃO (08/12/2026). SÓ LEITURA.
//
// Antes de passar a empresa do PILOTO para o modo ATIVO, confere TODOS os produtos e TODOS os vínculos com anúncios e diz,
// produto por produto e anúncio por anúncio, o que receberia o estoque do TMP10 e o que fica bloqueado (e por quê):
//   • produto: sem estoque oficial (pendente de contagem), negativo, quantidade suspeita (999+ não definida por uma pessoa),
//     SKU duplicado, sem anúncio, SKU secundário agrupado;
//   • anúncio: conta desconectada, vínculo ambíguo, variação do ML (ainda não suportada), Full/FBS, SKU declarado no anúncio
//     diferente do vínculo, anúncio sem SKU, leitura falhou, sincronização desligada, Shopee aguardando liberação,
//     número da plataforma diferente do TMP10 (divergência: é corrigida no primeiro envio);
//   • agrupamento: principal sem produto/estoque, membro sem vínculo, SKU dividido (anúncios do SKU fora do grupo), encadeado.
//
// NADA é gravado: nenhum saldo, divergência, fila, vínculo, agrupamento ou configuração muda. A leitura das plataformas usa
// a mesma conferência do "Sincronizar Estoque Agora" com registrar:false (só GET, sem registrar divergência).
// As mesmas travas valem no envio (servico.js): quantidade suspeita e SKU diferente são BLOQUEADOS também na fila.

const LIMITE_SUSPEITO = 999
const ORIGENS_DEFINIDAS_POR_PESSOA = ['ajuste_manual', 'revisao_contagem', 'cadastro_estoque_inicial']
const pedacos = (l, n) => { const r = []; for (let i = 0; i < l.length; i += n) r.push(l.slice(i, i + n)); return r }

// código → [situação, texto curto, orientação]   situação: bloqueado | alerta | excluido | info
const MOTIVOS = {
  PRODUTO_DUPLICADO: ['bloqueado', 'SKU cadastrado mais de uma vez', 'Deixe um único produto com este SKU.'],
  PENDENTE_CONTAGEM: ['bloqueado', 'sem estoque oficial (pendente de contagem)', 'Conte a peça e informe pela "Revisão por contagem" ou pelo estoque inicial.'],
  QUANTIDADE_SUSPEITA: ['bloqueado', 'quantidade 999 ou mais não definida por uma pessoa', 'Confira a peça e confirme o número pela "Revisão por contagem" (ou ajuste manual).'],
  NEGATIVO: ['alerta', 'estoque negativo — os anúncios recebem 0 até a contagem', 'Conte a peça e corrija pela "Revisão por contagem".'],
  SEM_ANUNCIO: ['info', 'sem anúncio vinculado (nada a enviar)', null],
  SECUNDARIO_AGRUPADO: ['info', 'SKU agrupado — os anúncios usam o estoque do principal', null],
  CONTA_DESCONECTADA: ['bloqueado', 'conta/loja do anúncio não conectada nesta empresa', 'Reconecte a conta ou remova o vínculo.'],
  VINCULO_AMBIGUO: ['bloqueado', 'o mesmo anúncio está ligado a mais de um produto', 'Deixe o anúncio ligado a um único SKU.'],
  VARIACAO_ML: ['bloqueado', 'anúncio com várias variações vinculado como um produto (só o zero é enviado)', 'Com estoque 0 o TMP10 zera todas as variações. Para enviar outros números, cada variação precisa de um SKU próprio.'],
  SKU_DIFERENTE: ['bloqueado', 'o anúncio declara outro SKU', 'Corrija o SKU no anúncio ou o vínculo no TMP10.'],
  LEITURA_FALHOU: ['bloqueado', 'não foi possível ler o anúncio agora', 'Rode a auditoria de novo; se persistir, confira a conta.'],
  FULL_FBS: ['excluido', 'Full / FBS — o estoque fica com a plataforma (nunca recebe o TMP10)', null],
  DESLIGADO: ['excluido', 'sincronização desligada neste anúncio', null],
  SHOPEE_AGUARDANDO: ['excluido', 'Shopee aguardando liberação (ESTOQUE_SHOPEE_ENVIO_HABILITADO≠1) — só simulação', 'Liga depois que o app da Shopee for aprovado.'],
  SEM_SKU_NO_ANUNCIO: ['alerta', 'o anúncio não declara SKU (as vendas podem chegar sem SKU)', 'Preencha o SKU no anúncio.'],
  DIVERGENTE: ['alerta', 'a plataforma mostra outro número — recebe o do TMP10 no primeiro envio', null],
  NAO_LIDO: ['info', 'anúncio não lido nesta auditoria (leitura das plataformas desligada)', null],
  GRUPO_PRINCIPAL_SEM_PRODUTO: ['bloqueado', 'agrupamento: o produto principal não existe', 'Desfaça o agrupamento ou cadastre o produto.'],
  GRUPO_MEMBRO_SEM_VINCULO: ['alerta', 'agrupamento: anúncio do grupo sem vínculo com o SKU original', 'Confira o vínculo ou tire o anúncio do grupo.'],
  GRUPO_SKU_DIVIDIDO: ['alerta', 'agrupamento: o SKU original tem anúncios FORA do grupo (as vendas deles ficam pendentes)', 'Inclua os anúncios que faltam no grupo.'],
  KIT_BLOQUEADO: ['bloqueado', 'kit: o número não pode ser calculado (componente sem contagem, inexistente ou suspeito)', 'Conte/corrija o componente do kit (veja o motivo). O kit recebe o estoque do componente ÷ quantidade.'],
  KIT: ['info', 'kit — o número é calculado pelos componentes', null],
  GRUPO_ENCADEADO: ['bloqueado', 'agrupamento: o principal também está agrupado em outro produto', 'Desfaça um dos agrupamentos.']
}

function criarAtivacao({ sb, q, grupos, composicao = null, kitsVirtuais = null, conferir, full, lerConfig, envioHabilitado, envioShopeeHabilitado, log = console.log, agora = () => new Date() }) {
  async function todos(montar, contexto) {
    const r = []
    for (let de = 0; ; de += 1000) {
      const lote = await q(montar().range(de, de + 999), contexto)
      r.push(...(lote || []))
      if (!lote || lote.length < 1000) break
    }
    return r
  }

  // SKUs com 999+ cujo último movimento "definir" foi feito por uma pessoa (mesma regra da fila)
  async function definidosPorPessoa(empresaId, skus) {
    const ok = new Set()
    for (const lote of pedacos(skus, 100)) {
      const m = await q(sb.from('estoque_movimentos').select('sku, origem, usuario_id, criado_em').eq('empresa_id', empresaId).eq('tipo', 'definir').eq('aplicado', true)
        .in('sku', lote).order('criado_em', { ascending: false }).limit(5000), 'movimentos definir')
      const visto = new Set()
      for (const x of (m || [])) {
        if (visto.has(x.sku)) continue
        visto.add(x.sku)
        if (x.usuario_id && ORIGENS_DEFINIDAS_POR_PESSOA.includes(x.origem)) ok.add(x.sku)
      }
    }
    return ok
  }

  async function auditar({ empresaId, lerPlataformas = true, progresso = () => {} }) {
    const inicio = agora()
    const cfg = await lerConfig(empresaId)
    const produtosLista = await todos(() => sb.from('products').select('sku, name, estoque_atual').eq('empresa_id', empresaId).order('sku'), 'produtos')
    const produtos = new Map()
    for (const p of produtosLista) { if (!p.sku) continue; produtos.set(p.sku, produtos.has(p.sku) ? { ...p, duplicado: true } : p) }
    const linksML = await todos(() => sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, ml_user_id, sincronizar, ml_variation_id').eq('empresa_id', empresaId).order('ml_item_id'), 'vínculos ML')
    const linksSh = await todos(() => sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, sincronizar').eq('empresa_id', empresaId).order('item_id'), 'vínculos Shopee')
    const contas = await q(sb.from('ml_accounts').select('id, nickname, ml_user_id, platform, active').eq('empresa_id', empresaId), 'contas')
    const ehShopee = (c) => c && c.platform === 'shopee'
    const g = await grupos.carregar(empresaId)
    // 11/12/2026 — kits (produtos virtuais, número calculado) e variações do ML vinculadas (migração 31)
    const comp = composicao ? await composicao.carregar(empresaId) : null
    if (kitsVirtuais) for (const k of await kitsVirtuais(empresaId, g, comp)) produtos.set(k.sku, k)
    const shopeeLiberada = !!envioShopeeHabilitado()

    // anúncios (um por vínculo), com o SKU efetivo (principal, se agrupado)
    const anuncios = []
    for (const l of linksML) {
      if (!l.ml_item_id) continue
      if (comp && comp.controladoPorVariacao(String(l.ml_item_id))) continue   // cada variação é auditada com o SKU dela
      const conta = (contas || []).find((c) => !ehShopee(c) && c.active === true && (l.ml_user_id ? String(c.ml_user_id) === String(l.ml_user_id) : c.nickname === l.account_nickname))
      anuncios.push({ destino: 'mercadolivre', conta_ref: l.ml_user_id ? String(l.ml_user_id) : `nick:${l.account_nickname}`, conta_nome: l.account_nickname, anuncio_id: String(l.ml_item_id), variacao_id: '',
        sku_vinculo: l.sku, sincronizar: l.sincronizar, ml_variation_id: l.ml_variation_id || null, conta_ok: !!conta })
    }
    for (const v of (comp ? comp.variacoes : [])) {
      const conta = (contas || []).find((c) => !ehShopee(c) && c.active === true && String(c.ml_user_id) === String(v.conta_ref))
      anuncios.push({ destino: 'mercadolivre', conta_ref: String(v.conta_ref), conta_nome: v.conta_nome || String(v.conta_ref), anuncio_id: String(v.anuncio_id), variacao_id: String(v.variacao_id),
        sku_vinculo: v.sku, sincronizar: true, ml_variation_id: null, conta_ok: !!conta, por_variacao: true })
    }
    for (const l of linksSh) {
      if (!l.item_id) continue
      const conta = (contas || []).find((c) => ehShopee(c) && c.active === true && String(c.ml_user_id) === String(l.shop_id))
      anuncios.push({ destino: 'shopee', conta_ref: String(l.shop_id), conta_nome: conta ? conta.nickname : String(l.shop_id), anuncio_id: String(l.item_id), variacao_id: l.model_id ? String(l.model_id) : '',
        sku_vinculo: l.sku, sincronizar: l.sincronizar, conta_ok: !!conta })
    }
    for (const a of anuncios) { a.chave = `${a.destino}:${a.conta_ref}:${a.anuncio_id}:${a.variacao_id}`; a.sku = g.skuEfetivo(a.destino, a.anuncio_id, a.variacao_id, a.sku_vinculo) }
    // vínculo ambíguo: o mesmo anúncio/variação aponta para mais de um produto (efetivo)
    const porChave = new Map()
    for (const a of anuncios) { const k = `${a.destino}:${a.anuncio_id}:${a.variacao_id}`; if (!porChave.has(k)) porChave.set(k, new Set()); porChave.get(k).add(a.sku) }

    // leitura das plataformas: a MESMA conferência do "Sincronizar Estoque Agora", sem registrar nada
    let leituras = new Map(), conferencia = null
    if (lerPlataformas) {
      conferencia = await conferir({ empresaId, registrar: false, progresso })
      for (const l of conferencia.linhas) leituras.set(l.chave, l)
    }
    // vendas Full/FBS no histórico (mesma fonte da fila)
    let comVendasFull = new Set()
    try { comVendasFull = (await full.vendasFull(empresaId, anuncios.map((a) => a.anuncio_id))).ids } catch (e) { log(`[ESTOQUE] auditoria: vendas Full não consultadas: ${e.message}`) }

    const altos = [...produtos.values()].filter((p) => !p.duplicado && p.estoque_atual !== null && p.estoque_atual !== undefined && Number(p.estoque_atual) >= LIMITE_SUSPEITO).map((p) => p.sku)
    const confirmados = altos.length ? await definidosPorPessoa(empresaId, altos) : new Set()

    // ── anúncio por anúncio ──
    const anunciosPor = new Map()   // sku efetivo → [anúncios]
    for (const a of anuncios) {
      const l = leituras.get(a.chave)
      const r = { destino: a.destino, conta: a.conta_nome || a.conta_ref, anuncio_id: a.anuncio_id, variacao_id: a.variacao_id, sku_vinculo: a.sku_vinculo,
        sku_declarado: l ? (l.sku_declarado ?? null) : null, plataforma_qtd: l ? l.plataforma_qtd : null, situacao_leitura: l ? l.situacao : null, codigos: [] }
      const add = (c) => r.codigos.push(c)
      if (!a.conta_ok) add('CONTA_DESCONECTADA')
      if ((porChave.get(`${a.destino}:${a.anuncio_id}:${a.variacao_id}`) || new Set()).size > 1) add('VINCULO_AMBIGUO')
      if (a.sincronizar === false) add('DESLIGADO')
      if (a.ml_variation_id || (l && l.situacao === 'variacao_ml')) add('VARIACAO_ML')
      if (comVendasFull.has(a.anuncio_id) || (l && l.situacao === 'full')) add('FULL_FBS')
      if (a.destino === 'shopee' && !shopeeLiberada) add('SHOPEE_AGUARDANDO')
      if (lerPlataformas && a.conta_ok) {
        if (!l || l.situacao === 'erro_leitura') { if (!r.codigos.includes('FULL_FBS') && !r.codigos.includes('VARIACAO_ML')) add('LEITURA_FALHOU'); r.erro = l ? l.erro || null : 'não lido' }
        else if (!['full', 'variacao_ml'].includes(l.situacao)) {
          if (r.sku_declarado && r.sku_declarado !== String(a.sku_vinculo).trim()) add('SKU_DIFERENTE')
          else if (!r.sku_declarado) add('SEM_SKU_NO_ANUNCIO')
          if (l.situacao === 'diferente') add('DIVERGENTE')
        }
      } else if (!lerPlataformas) add('NAO_LIDO')
      const tipos = r.codigos.map((c) => MOTIVOS[c][0])
      r.situacao = tipos.includes('bloqueado') ? 'bloqueado' : tipos.includes('excluido') ? 'excluido' : 'elegivel'
      r.motivo = r.codigos.map((c) => MOTIVOS[c][1]).join(' · ') || (l && l.situacao === 'igual' ? 'já mostra o número do TMP10' : '')
      if (!anunciosPor.has(a.sku)) anunciosPor.set(a.sku, [])
      anunciosPor.get(a.sku).push(r)
    }

    // anúncio que estaria liberado, mas o PRODUTO está bloqueado (pendente, suspeito, duplicado, grupo): não recebe
    const bloquearPeloProduto = (ans, codigos) => {
      const txt = codigos.filter((c) => MOTIVOS[c] && MOTIVOS[c][0] === 'bloqueado').map((c) => MOTIVOS[c][1]).join(' · ')
      for (const a of ans) if (a.situacao === 'elegivel') { a.situacao = 'bloqueado_produto'; a.motivo = `não recebe enquanto o produto estiver bloqueado (${txt})` + (a.motivo ? ' · ' + a.motivo : '') }
    }
    // ── produto por produto ──
    const linhas = []
    for (const p of produtos.values()) {
      const codigos = []
      const est = p.estoque_atual === null || p.estoque_atual === undefined ? null : Number(p.estoque_atual)
      const principal = g.principalDe(p.sku)
      if (p.duplicado) codigos.push('PRODUTO_DUPLICADO')
      if (p.kit) codigos.push(p.kit_bloqueio ? 'KIT_BLOQUEADO' : 'KIT')
      if (principal) codigos.push('SECUNDARIO_AGRUPADO')
      else if (p.kit) { /* número calculado; as travas do componente já estão em KIT_BLOQUEADO */ }
      else {
        if (est === null) codigos.push('PENDENTE_CONTAGEM')
        else if (est < 0) codigos.push('NEGATIVO')
        else if (est >= LIMITE_SUSPEITO && !confirmados.has(p.sku)) codigos.push('QUANTIDADE_SUSPEITA')
      }
      const ans = principal ? [] : (anunciosPor.get(p.sku) || [])
      if (!principal && !ans.length) codigos.push('SEM_ANUNCIO')
      const bloqueiaProduto = codigos.some((c) => MOTIVOS[c][0] === 'bloqueado')
      if (bloqueiaProduto) bloquearPeloProduto(ans, codigos)
      const elegiveis = bloqueiaProduto ? 0 : ans.filter((a) => a.situacao === 'elegivel').length
      const situacao = principal ? 'agrupado' : !ans.length ? (bloqueiaProduto ? 'bloqueado' : 'sem_anuncio') : bloqueiaProduto ? 'bloqueado'
        : elegiveis === 0 ? (ans.every((a) => a.situacao === 'excluido') ? 'so_excluidos' : 'bloqueado') : elegiveis < ans.filter((a) => a.situacao !== 'excluido').length ? 'parcial' : 'elegivel'
      linhas.push({ sku: p.sku, nome: p.name || null, estoque: est, principal: principal || null, situacao, codigos, kit: !!p.kit, kit_bloqueio: p.kit_bloqueio || null,
        motivos: codigos.map((c) => (c === 'KIT_BLOQUEADO' && p.kit_bloqueio ? p.kit_bloqueio : MOTIVOS[c][1])), anuncios: ans, anuncios_elegiveis: elegiveis,
        divergentes: bloqueiaProduto ? 0 : ans.filter((a) => a.situacao === 'elegivel' && a.codigos.includes('DIVERGENTE')).length })
    }
    // anúncios cujo SKU não existe no TMP10
    for (const [sku, ans] of anunciosPor) {
      if (produtos.has(sku)) continue
      linhas.push({ sku, nome: null, estoque: null, principal: null, situacao: 'bloqueado', codigos: ['PRODUTO_INEXISTENTE'], motivos: ['SKU do vínculo não cadastrado no TMP10'], anuncios: ans, anuncios_elegiveis: 0, divergentes: 0 })
    }

    // ── agrupamentos ──
    const gruposProb = []
    const linksPorSku = new Map()
    for (const a of anuncios) { if (!linksPorSku.has(a.sku_vinculo)) linksPorSku.set(a.sku_vinculo, []); linksPorSku.get(a.sku_vinculo).push(a) }
    const principais = [...new Set(g.linhas.map((x) => x.produto_sku))]
    for (const ps of principais) {
      const probs = []
      if (!produtos.has(ps)) probs.push({ codigo: 'GRUPO_PRINCIPAL_SEM_PRODUTO', texto: MOTIVOS.GRUPO_PRINCIPAL_SEM_PRODUTO[1] })
      if (g.principalDe(ps)) probs.push({ codigo: 'GRUPO_ENCADEADO', texto: `${MOTIVOS.GRUPO_ENCADEADO[1]} (${g.principalDe(ps)})` })
      for (const m of g.membros(ps)) {
        const temVinculo = (linksPorSku.get(m.sku_original) || []).some((a) => a.destino === m.plataforma && a.anuncio_id === String(m.anuncio_id) && a.variacao_id === (m.variacao_id || ''))
        if (!temVinculo) probs.push({ codigo: 'GRUPO_MEMBRO_SEM_VINCULO', texto: `${MOTIVOS.GRUPO_MEMBRO_SEM_VINCULO[1]}: ${m.plataforma} ${m.anuncio_id}${m.variacao_id ? '/' + m.variacao_id : ''} (SKU ${m.sku_original})` })
      }
      for (const orig of [...new Set(g.membros(ps).map((m) => m.sku_original))]) {
        const fora = (linksPorSku.get(orig) || []).filter((a) => !g.doAnuncio(a.destino, a.anuncio_id, a.variacao_id))
        if (fora.length) probs.push({ codigo: 'GRUPO_SKU_DIVIDIDO', texto: `${MOTIVOS.GRUPO_SKU_DIVIDIDO[1]}: SKU ${orig} → ${fora.map((a) => `${a.destino} ${a.anuncio_id}${a.variacao_id ? '/' + a.variacao_id : ''}`).join(', ')}` })
      }
      if (probs.length) gruposProb.push({ principal: ps, membros: g.membros(ps).length, problemas: probs })
      if (probs.some((x) => MOTIVOS[x.codigo][0] === 'bloqueado')) {
        const lp = linhas.find((x) => x.sku === ps)
        if (lp && lp.situacao !== 'bloqueado') { lp.situacao = 'bloqueado'; lp.anuncios_elegiveis = 0; lp.divergentes = 0; bloquearPeloProduto(lp.anuncios, probs.map((x) => x.codigo)) }
      }
      for (const pr of probs) { const lp = linhas.find((x) => x.sku === ps); if (lp && !lp.codigos.includes(pr.codigo)) { lp.codigos.push(pr.codigo); lp.motivos.push(MOTIVOS[pr.codigo][1]) } }
    }

    // ── resumo ──
    const conta = (f) => linhas.filter(f).length
    const todosAnuncios = linhas.flatMap((l) => l.anuncios.map((a) => ({ ...a, produto: l })))
    const porMotivo = {}
    for (const l of linhas) for (const c of l.codigos) porMotivo[c] = (porMotivo[c] || 0) + 1
    const porMotivoAnuncio = {}
    for (const a of todosAnuncios) for (const c of a.codigos) porMotivoAnuncio[c] = (porMotivoAnuncio[c] || 0) + 1
    const anuncioRecebe = (a) => a.situacao === 'elegivel' && ['elegivel', 'parcial'].includes(a.produto.situacao)
    const ordem = { bloqueado: 0, parcial: 1, elegivel: 2, so_excluidos: 3, sem_anuncio: 4, agrupado: 5 }
    linhas.sort((a, b) => (ordem[a.situacao] ?? 9) - (ordem[b.situacao] ?? 9) || String(a.sku).localeCompare(String(b.sku)))
    return {
      gerado_em: agora().toISOString(), duracao_s: Math.round((agora() - inicio) / 1000), leu_plataformas: !!lerPlataformas,
      config: { modo: cfg.modo, skus_piloto: cfg.skus_piloto || [] }, envio_habilitado: !!envioHabilitado(), envio_shopee_habilitado: shopeeLiberada,
      resumo: {
        produtos: produtos.size, elegiveis: conta((l) => l.situacao === 'elegivel'), parciais: conta((l) => l.situacao === 'parcial'), bloqueados: conta((l) => l.situacao === 'bloqueado'),
        so_full_ou_desligados: conta((l) => l.situacao === 'so_excluidos'), sem_anuncio: conta((l) => l.situacao === 'sem_anuncio'), agrupados: conta((l) => l.situacao === 'agrupado'),
        negativos: porMotivo.NEGATIVO || 0, pendentes_contagem: porMotivo.PENDENTE_CONTAGEM || 0, suspeitos: porMotivo.QUANTIDADE_SUSPEITA || 0,
        anuncios: todosAnuncios.length, anuncios_recebem: todosAnuncios.filter(anuncioRecebe).length,
        anuncios_recebem_ml: todosAnuncios.filter((a) => anuncioRecebe(a) && a.destino === 'mercadolivre').length,
        anuncios_divergentes: todosAnuncios.filter((a) => anuncioRecebe(a) && a.codigos.includes('DIVERGENTE')).length,
        anuncios_bloqueados: todosAnuncios.filter((a) => a.situacao === 'bloqueado' || a.situacao === 'bloqueado_produto').length,
        anuncios_excluidos: todosAnuncios.filter((a) => a.situacao === 'excluido').length,
        por_motivo_produto: porMotivo, por_motivo_anuncio: porMotivoAnuncio, grupos_com_problema: gruposProb.length
      },
      // produtos com pelo menos um anúncio que recebe e mostra número diferente: candidatos ao "Sincronizar Estoque Agora"
      skus_divergentes_elegiveis: linhas.filter((l) => ['elegivel', 'parcial'].includes(l.situacao) && l.divergentes > 0).map((l) => l.sku),
      produtos: linhas, grupos: gruposProb, motivos: MOTIVOS
    }
  }

  // execução em segundo plano (a leitura de ~1.000 produtos leva alguns minutos); uma por empresa
  const trabalhos = new Map()
  function iniciar(empresaId, opcoes = {}) {
    const atual = trabalhos.get(empresaId)
    if (atual && atual.rodando) return atual
    const t = { rodando: true, iniciado_em: agora().toISOString(), terminado_em: null, lidos: 0, resultado: null, erro: null }
    trabalhos.set(empresaId, t)
    auditar({ ...opcoes, empresaId, progresso: (n) => { t.lidos = n } })
      .then((r) => { t.resultado = r })
      .catch((e) => { t.erro = e.message; log(`❌ [ESTOQUE] auditoria de ativação ${empresaId}: ${e.message}`) })
      .finally(() => { t.rodando = false; t.terminado_em = agora().toISOString() })
    return t
  }
  const status = (empresaId) => trabalhos.get(empresaId) || { rodando: false, resultado: null }
  return { auditar, iniciar, status, MOTIVOS }
}

MOTIVOS.PRODUTO_INEXISTENTE = ['bloqueado', 'SKU do vínculo não cadastrado no TMP10', 'Cadastre o produto ou corrija o vínculo.']

module.exports = { criarAtivacao, MOTIVOS, LIMITE_SUSPEITO }
