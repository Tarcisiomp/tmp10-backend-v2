// Estoque Central — 🩺 PROBLEMAS DA SINCRONIZAÇÃO (10/12/2026). SÓ LEITURA.
//
// Anúncio por anúncio: por que NÃO foi atualizado, com a causa EXATA, conta, plataforma, SKU, ID, última tentativa,
// histórico de tentativas (estoque_sync_log) e a AÇÃO RECOMENDADA. Junta três fontes, sem gravar nada:
//   • a auditoria (ativacao.auditar) — regras de bloqueio (SKU, vínculo, Full/FBS, variação, quantidade suspeita, Shopee…);
//   • a fila (estoque_sync_fila) — resultado da última tentativa de envio de cada anúncio;
//   • o log (estoque_sync_log) — histórico das tentativas (resultado, HTTP, quantidade, data).
// Problemas DIFERENTES nunca são somados no mesmo tipo: cada anúncio recebe UM tipo (o motivo que impede o envio agora) e
// o texto original da plataforma/da trava fica no "motivo".
// Também traz, para quantidade suspeita, a ORIGEM do saldo (movimentos por origem) e, para SKU inexistente, SKUs parecidos
// do cadastro (sugestão — nunca vincula sozinho).

const TIPOS = {
  ERRO_AUTORIZACAO_ML: ['erro', 'Mercado Livre recusou por autorização/política (403 PolicyAgent)',
    'O Mercado Livre recusou o acesso para esta conta (PA_UNAUTHORIZED_RESULT_FROM_POLICIES). O TMP10 já renovou o token uma vez e não contorna o bloqueio. Confira: (1) no painel de Developers do ML, se o app TMP10 tem a permissão "Publicação e sincronização" com leitura e escrita; (2) reconecte a conta no TMP10 (Contas) entrando com o usuário administrador da loja; (3) no Mercado Livre, se a conta tem alguma restrição. Depois, use "Reprocessar".'],
  ERRO_ENDPOINT_ML: ['erro', 'Endpoint descontinuado pelo Mercado Livre', 'Atualize o TMP10 (consulta /items/bulk). Não é problema da conta nem do anúncio.'],
  ANUNCIO_NAO_ENCONTRADO: ['erro', 'Anúncio não encontrado / não devolvido para a conta', 'Confira se o anúncio existe, está ativo e pertence a esta conta. Se foi excluído ou é de outra conta, corrija o vínculo.'],
  ERRO_ENVIO: ['erro', 'A plataforma recusou o envio', 'Leia o motivo da plataforma. Corrija no anúncio (ex.: anúncio fechado) e use "Reprocessar".'],
  ERRO_LEITURA: ['erro', 'Não foi possível ler o anúncio', 'Falha de leitura. Use "Reprocessar"; se repetir, confira a conexão da conta.'],
  QUANTIDADE_SUSPEITA: ['bloqueado', 'Quantidade suspeita (999 ou mais, não confirmada por contagem)', 'Confira a origem do saldo abaixo e conte a peça. Corrija pela "Revisão por contagem". Nada é enviado enquanto isso.'],
  PENDENTE_CONTAGEM: ['bloqueado', 'Produto sem estoque oficial (pendente de contagem)', 'Conte a peça e informe pela "Revisão por contagem" ou estoque inicial.'],
  SKU_NAO_CADASTRADO: ['bloqueado', 'Vínculo aponta para SKU que não existe no TMP10', 'Confira se é erro de digitação, SKU antigo ou produto excluído (veja as sugestões). Corrija o vínculo ou cadastre o produto — o TMP10 não escolhe sozinho.'],
  KIT_BLOQUEADO: ['bloqueado', 'Kit sem número calculável (componente sem contagem, inexistente ou suspeito)', 'O kit recebe o estoque do componente ÷ quantidade. Conte ou corrija o componente indicado no motivo — nada é enviado enquanto isso.'],
  VARIACAO_VINCULO: ['bloqueado', 'Problema no vínculo por variação', 'Abra "🧩 Variações, kits e vendas sem baixa", leia as variações do anúncio de novo e confira o SKU de cada uma.'],
  SKU_DUPLICADO: ['bloqueado', 'SKU cadastrado mais de uma vez', 'Deixe um único produto com este SKU.'],
  VINCULO_AMBIGUO: ['bloqueado', 'Anúncio ligado a mais de um produto', 'Revise os vínculos: o anúncio (ou variação) deve apontar para um único SKU. Veja os produtos envolvidos.'],
  SKU_DIFERENTE: ['bloqueado', 'O anúncio declara outro SKU', 'Corrija o SKU no anúncio ou o vínculo no TMP10.'],
  CONTA_DESCONECTADA: ['bloqueado', 'Conta/loja não conectada', 'Reconecte a conta em Contas.'],
  AGRUPAMENTO: ['bloqueado', 'Problema no agrupamento', 'Corrija o agrupamento (veja o motivo).'],
  RESERVA_SHOPEE: ['bloqueado', 'Reserva de promoção da Shopee maior que o TMP10', 'Reduza a reserva ou tire o item da promoção na Shopee.'],
  FULL_INCERTO: ['bloqueado', 'Não foi possível confirmar se é Full', 'Tente de novo depois; sem confirmar, o TMP10 não envia.'],
  FULL_FBS: ['bloqueado', 'Full / FBS — estoque controlado pela plataforma', 'Nada a fazer: o estoque próprio nunca é enviado para Full/FBS.'],
  VARIACAO_ML: ['bloqueado', 'Anúncio com várias variações vinculado como um produto', 'Com estoque 0 o TMP10 zera todas as variações sozinho. Outros números não são enviados: o TMP10 não sabe quantos são de cada tamanho/cor. Ajuste direto no Mercado Livre ou separe as variações em SKUs próprios.'],
  SHOPEE_AGUARDANDO: ['bloqueado', 'Shopee aguardando autorização administrativa', 'O envio à Shopee está desligado (ESTOQUE_SHOPEE_ENVIO_HABILITADO≠1). Liga só depois da aprovação do app e da sua autorização.'],
  DESLIGADO: ['bloqueado', 'Sincronização desligada neste anúncio', 'Foi desligada de propósito no vínculo.'],
  BLOQUEADO_OUTRO: ['bloqueado', 'Bloqueado pela fila', 'Leia o motivo.'],
  AGUARDANDO_ENVIO: ['pendente', 'Elegível — mostra outro número e recebe o do TMP10 na próxima sincronização', 'Use "Reprocessar" ou "Sincronizar todo o estoque".'],
  NAO_VERIFICADO: ['pendente', 'Não verificado nesta análise (leitura das plataformas desligada)', 'Rode a análise lendo as plataformas.'],
  ATUALIZADO: ['atualizado', 'Atualizado (mostra o número do TMP10)', null]
}

// tipos que não mudam com uma correção do usuário no TMP10/anúncio — ficam fora do "Reprocessar"
const NAO_REPROCESSA = ['FULL_FBS', 'VARIACAO_ML', 'SHOPEE_AGUARDANDO', 'DESLIGADO']
const norm = (s) => String(s || '').toUpperCase().replace(/[\s\-_.\/]/g, '')
function distancia(a, b) {   // Levenshtein (curtas)
  if (Math.abs(a.length - b.length) > 2) return 9
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

function criarProblemas({ sb, q, ativacao, log = console.log, agora = () => new Date() }) {
  async function todos(montar, contexto) {
    const r = []
    for (let de = 0; ; de += 1000) {
      const lote = await q(montar().range(de, de + 999), contexto)
      r.push(...(lote || []))
      if (!lote || lote.length < 1000 || r.length >= 60000) break
    }
    return r
  }
  const tipoDoErro = (txt) => /AUTORIZAÇÃO\/POLÍTICA|PA_UNAUTHORIZED|PolicyAgent/i.test(txt) ? 'ERRO_AUTORIZACAO_ML' : /DESCONTINUADO|deprecat/i.test(txt) ? 'ERRO_ENDPOINT_ML'
    : /não devolveu o anúncio|não encontrado|not_found/i.test(txt) ? 'ANUNCIO_NAO_ENCONTRADO' : 'ERRO_ENVIO'
  const tipoDoBloqueioDaFila = (txt) => /^KIT /.test(txt) ? 'KIT_BLOQUEADO'
    : /vínculo da variação|variação está vinculada|variação agora pertence|controlado por variação|variação .* sem SKU/i.test(txt) ? 'VARIACAO_VINCULO'
    : /QUANTIDADE SUSPEITA/.test(txt) ? 'QUANTIDADE_SUSPEITA' : /SKU DIFERENTE/.test(txt) ? 'SKU_DIFERENTE' : /RESERVA DA SHOPEE/.test(txt) ? 'RESERVA_SHOPEE'
    : /ERRO DE CONSULTA/.test(txt) ? 'FULL_INCERTO' : /Full|FBS/.test(txt) ? 'FULL_FBS' : /variaç/i.test(txt) ? 'VARIACAO_ML' : /ambíguo/i.test(txt) ? 'VINCULO_AMBIGUO'
    : /sem estoque oficial/.test(txt) ? 'PENDENTE_CONTAGEM' : /não cadastrado/.test(txt) ? 'SKU_NAO_CADASTRADO' : /não está conectada|não conectada/.test(txt) ? 'CONTA_DESCONECTADA'
    : /Shopee aguardando/.test(txt) ? 'SHOPEE_AGUARDANDO' : /desligada neste anúncio/.test(txt) ? 'DESLIGADO' : 'BLOQUEADO_OUTRO'
  const ORDEM_PRODUTO = [['PRODUTO_INEXISTENTE', 'SKU_NAO_CADASTRADO'], ['KIT_BLOQUEADO', 'KIT_BLOQUEADO'], ['PRODUTO_DUPLICADO', 'SKU_DUPLICADO'], ['PENDENTE_CONTAGEM', 'PENDENTE_CONTAGEM'], ['QUANTIDADE_SUSPEITA', 'QUANTIDADE_SUSPEITA']]
  const ORDEM_ANUNCIO = [['CONTA_DESCONECTADA', 'CONTA_DESCONECTADA'], ['VINCULO_AMBIGUO', 'VINCULO_AMBIGUO'], ['FULL_FBS', 'FULL_FBS'], ['VARIACAO_ML', 'VARIACAO_ML'],
    ['SKU_DIFERENTE', 'SKU_DIFERENTE'], ['DESLIGADO', 'DESLIGADO'], ['SHOPEE_AGUARDANDO', 'SHOPEE_AGUARDANDO']]

  async function analisar({ empresaId, lerPlataformas = true, progresso = () => {} }) {
    const inicio = agora()
    const aud = await ativacao.auditar({ empresaId, lerPlataformas, progresso })
    const fila = await todos(() => sb.from('estoque_sync_fila').select('id, sku, destino, conta_ref, anuncio_id, variacao_id, status, quantidade_alvo, quantidade_enviada, tentativas, ultimo_erro, atualizado_em, enviado_em')
      .eq('empresa_id', empresaId).order('id'), 'fila')
    const filaPor = new Map(fila.map((f) => [`${f.destino}:${f.anuncio_id}:${f.variacao_id || ''}`, f]))
    const desde = new Date(agora().getTime() - 30 * 86400000).toISOString()
    const logs = await todos(() => sb.from('estoque_sync_log').select('fila_id, anuncio_id, destino, variacao_id, resultado, http_status, quantidade, resposta, criado_em')
      .eq('empresa_id', empresaId).gte('criado_em', desde).order('criado_em', { ascending: false }), 'log')
    const logsPor = new Map()
    for (const l of logs) { const k = `${l.destino}:${l.anuncio_id}:${l.variacao_id || ''}`; if (!logsPor.has(k)) logsPor.set(k, []); const a = logsPor.get(k); if (a.length < 10) a.push({ resultado: l.resultado, http: l.http_status, quantidade: l.quantidade, em: l.criado_em, resposta: l.resposta ? String(l.resposta).slice(0, 300) : null }) }

    // vínculos: SKUs envolvidos em cada anúncio (para o vínculo ambíguo) e todos os SKUs do cadastro (sugestões)
    const linksML = await todos(() => sb.from('product_ml_links').select('sku, ml_item_id, account_nickname').eq('empresa_id', empresaId).order('ml_item_id'), 'vínculos ML')
    const linksSh = await todos(() => sb.from('product_shopee_links').select('sku, item_id, model_id').eq('empresa_id', empresaId).order('item_id'), 'vínculos Shopee')
    const skusDoAnuncio = new Map()
    const addS = (k, sku) => { if (!skusDoAnuncio.has(k)) skusDoAnuncio.set(k, new Set()); skusDoAnuncio.get(k).add(sku) }
    for (const l of linksML) addS(`mercadolivre:${l.ml_item_id}:`, l.sku)
    for (const l of linksSh) addS(`shopee:${l.item_id}:${l.model_id || ''}`, l.sku)
    const skusCadastro = aud.produtos.filter((p) => !p.codigos.includes('PRODUTO_INEXISTENTE')).map((p) => p.sku)
    // sugestão (nunca vincula sozinho): mesmo SKU sem espaço/traço/maiúscula; se não houver, diferença de 1 caractere (SKUs com 5+)
    const sugerir = (sku) => { const n = norm(sku); const iguais = skusCadastro.filter((s) => s !== sku && norm(s) === n)
      return (iguais.length ? iguais : skusCadastro.filter((s) => s !== sku && n.length >= 5 && distancia(norm(s), n) <= 1)).slice(0, 5) }

    // origem do saldo dos produtos com quantidade suspeita (movimentos por origem; só leitura)
    const suspeitos = aud.produtos.filter((p) => p.codigos.includes('QUANTIDADE_SUSPEITA')).map((p) => p.sku)
    const origem = new Map()
    for (let i = 0; i < suspeitos.length; i += 100) {
      const m = await q(sb.from('estoque_movimentos').select('sku, origem, tipo, quantidade, estoque_anterior, estoque_novo, aplicado, usuario_id, motivo, criado_em').eq('empresa_id', empresaId)
        .in('sku', suspeitos.slice(i, i + 100)).order('criado_em', { ascending: true }).limit(20000), 'movimentos dos suspeitos')
      for (const x of (m || [])) {
        if (!origem.has(x.sku)) origem.set(x.sku, { movimentos: 0, por_origem: {}, primeiro: null, ultimo_definir: null, saldo_antes_do_primeiro: null })
        const o = origem.get(x.sku); o.movimentos++
        if (!o.primeiro) { o.primeiro = { origem: x.origem, em: x.criado_em, anterior: x.estoque_anterior, novo: x.estoque_novo, motivo: x.motivo ? String(x.motivo).slice(0, 160) : null }; o.saldo_antes_do_primeiro = x.estoque_anterior }
        const po = o.por_origem[x.origem] || (o.por_origem[x.origem] = { movimentos: 0, soma: 0 }); po.movimentos++; if (x.aplicado) po.soma += Number(x.quantidade) || 0
        if (x.tipo === 'definir' && x.aplicado) o.ultimo_definir = { origem: x.origem, novo: x.estoque_novo, por_pessoa: !!x.usuario_id, em: x.criado_em }
      }
    }
    const explicarSuspeito = (sku, saldo) => {
      const o = origem.get(sku)
      if (!o) return `Nenhum movimento registrado no Estoque Central: o saldo ${saldo} já existia antes do estoque central (cadastro/importação antiga). Precisa de contagem.`
      if (o.saldo_antes_do_primeiro !== null && o.saldo_antes_do_primeiro !== undefined && Number(o.saldo_antes_do_primeiro) >= 999) return `O saldo já era ${o.saldo_antes_do_primeiro} antes do primeiro movimento do Estoque Central (${o.primeiro.origem}, ${o.primeiro.em.slice(0, 10)}): veio do cadastro/importação antiga, não de um ajuste. ${o.movimentos} movimento(s) depois disso.`
      if (o.ultimo_definir && !o.ultimo_definir.por_pessoa) return `O último saldo absoluto (${o.ultimo_definir.novo}) foi gravado por "${o.ultimo_definir.origem}" sem usuário (${String(o.ultimo_definir.em).slice(0, 10)}).`
      return `Saldo formado pelos movimentos: ${Object.entries(o.por_origem).map(([k, v]) => `${k} ${v.movimentos}× (${v.soma >= 0 ? '+' : ''}${v.soma})`).join(', ')}. Precisa de investigação/contagem.`
    }

    // ── classificação: UM tipo por anúncio ──
    const itens = []
    for (const p of aud.produtos) {
      if (p.situacao === 'agrupado') continue   // os anúncios dele aparecem no principal
      for (const a of p.anuncios) {
        const k = `${a.destino}:${a.anuncio_id}:${a.variacao_id || ''}`
        const f = filaPor.get(k)
        const txtFila = f ? String(f.ultimo_erro || '') : ''
        let tipo = null, daFila = false
        for (const [c, t] of ORDEM_PRODUTO) if (p.codigos.includes(c)) { tipo = t; break }
        if (!tipo) for (const [c, t] of ORDEM_ANUNCIO) if (a.codigos.includes(c)) { tipo = t; break }
        if (!tipo && p.codigos.some((c) => /^GRUPO_/.test(c)) && p.situacao === 'bloqueado') tipo = 'AGRUPAMENTO'
        const igualAgora = a.situacao_leitura === 'igual'
        if (!tipo && f && ['erro', 'erro_temporario', 'pausado_loop'].includes(f.status) && !igualAgora) { tipo = tipoDoErro(txtFila); daFila = true }
        if (!tipo && f && f.status === 'bloqueado' && !igualAgora) { tipo = tipoDoBloqueioDaFila(txtFila); daFila = true }
        if (!tipo && a.codigos.includes('LEITURA_FALHOU')) tipo = /AUTORIZAÇÃO\/POLÍTICA|PA_UNAUTHORIZED|PolicyAgent/i.test(a.erro || '') ? 'ERRO_AUTORIZACAO_ML' : 'ERRO_LEITURA'
        if (!tipo) tipo = igualAgora ? 'ATUALIZADO' : a.codigos.includes('NAO_LIDO') ? (f && f.status === 'ok' ? 'ATUALIZADO' : 'NAO_VERIFICADO') : a.codigos.includes('DIVERGENTE') ? 'AGUARDANDO_ENVIO' : 'ATUALIZADO'
        const [situacao, titulo, acao] = TIPOS[tipo]
        const it = { tipo, situacao, titulo, acao, sku: p.sku, sku_vinculo: a.sku_vinculo, sku_declarado: a.sku_declarado, nome: p.nome, estoque_tmp10: p.estoque, plataforma: a.destino, conta: a.conta,
          anuncio_id: a.anuncio_id, variacao_id: a.variacao_id || '', plataforma_qtd: a.plataforma_qtd,
          motivo: tipo === 'ATUALIZADO' ? null : daFila ? txtFila : tipo === 'ERRO_LEITURA' || tipo === 'ERRO_AUTORIZACAO_ML' ? (a.erro || titulo) : (a.motivo || p.motivos.join(' · ') || titulo),
          observacao: tipo === 'ATUALIZADO' && f && ['erro', 'erro_temporario', 'bloqueado'].includes(f.status) ? 'a última tentativa não foi concluída, mas o anúncio já mostra o número do TMP10' : null,
          fila_status: f ? f.status : null, ultima_tentativa: f ? f.atualizado_em : null, tentativas: f ? f.tentativas : 0, historico: logsPor.get(k) || [] }
        if (tipo === 'SKU_NAO_CADASTRADO') it.sugestoes = sugerir(p.sku)
        if (p.kit) it.kit = true
        if (tipo === 'KIT_BLOQUEADO') it.motivo = p.kit_bloqueio || it.motivo
        if (tipo === 'VINCULO_AMBIGUO') it.produtos_envolvidos = [...(skusDoAnuncio.get(k) || [])].sort()
        if (tipo === 'QUANTIDADE_SUSPEITA') { it.origem_saldo = origem.get(p.sku) || null; it.explicacao = explicarSuspeito(p.sku, p.estoque) }
        itens.push(it)
      }
    }
    const conta = (f) => itens.filter(f).length
    const porTipo = {}, porConta = {}
    for (const it of itens) {
      porTipo[it.tipo] = (porTipo[it.tipo] || 0) + 1
      const kc = `${it.plataforma === 'shopee' ? 'Shopee' : 'Mercado Livre'} · ${it.conta}`
      const c = porConta[kc] || (porConta[kc] = { atualizado: 0, erro: 0, bloqueado: 0, pendente: 0 }); c[it.situacao]++
    }
    const ordem = { erro: 0, bloqueado: 1, pendente: 2, atualizado: 3 }
    itens.sort((x, y) => ordem[x.situacao] - ordem[y.situacao] || x.tipo.localeCompare(y.tipo) || String(x.sku).localeCompare(String(y.sku)))
    return { gerado_em: agora().toISOString(), duracao_s: Math.round((agora() - inicio) / 1000), leu_plataformas: !!lerPlataformas,
      config: aud.config, envio_habilitado: aud.envio_habilitado, envio_shopee_habilitado: aud.envio_shopee_habilitado,
      resumo: { analisados: itens.length, atualizados: conta((i) => i.situacao === 'atualizado'), com_erro: conta((i) => i.situacao === 'erro'), bloqueados: conta((i) => i.situacao === 'bloqueado'), pendentes: conta((i) => i.situacao === 'pendente') },
      por_tipo: porTipo, por_conta: porConta, tipos: TIPOS, grupos: aud.grupos,
      // produtos que podem ser reprocessados (erro ou aguardando envio); bloqueados pelo próprio produto ficam fora até a correção
      // (o reprocessamento verifica TUDO de novo: o que continuar com problema é bloqueado outra vez, sem envio)
      skus_reprocessaveis: [...new Set(itens.filter((i) => i.situacao !== 'atualizado' && !NAO_REPROCESSA.includes(i.tipo)).map((i) => i.sku))],
      itens }
  }

  const trabalhos = new Map()
  function iniciar(empresaId, opcoes = {}) {
    const atual = trabalhos.get(empresaId)
    if (atual && atual.rodando) return atual
    const t = { rodando: true, iniciado_em: agora().toISOString(), terminado_em: null, lidos: 0, resultado: null, erro: null }
    trabalhos.set(empresaId, t)
    analisar({ ...opcoes, empresaId, progresso: (n) => { t.lidos = n } })
      .then((r) => { t.resultado = r })
      .catch((e) => { t.erro = e.message; log(`❌ [ESTOQUE] problemas da sincronização ${empresaId}: ${e.message}`) })
      .finally(() => { t.rodando = false; t.terminado_em = agora().toISOString() })
    return t
  }
  const status = (empresaId) => trabalhos.get(empresaId) || { rodando: false, resultado: null }
  return { analisar, iniciar, status, TIPOS }
}

module.exports = { criarProblemas, TIPOS }
