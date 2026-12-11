// Estoque Central — 🔄 SINCRONIZAR TODO O ESTOQUE (botão único, 09/12/2026)
//
// Um clique e o sistema faz tudo sozinho, em segundo plano, uma execução por empresa:
//   1. VERIFICA todos os anúncios (mesma conferência do "Sincronizar Estoque Agora", só leitura, sem registrar nada);
//   2. ATUALIZA, em lotes internos pequenos, só os anúncios que mostram outro número (ou que não deu para ler) — o
//      envio passa pela MESMA fila e pelas MESMAS travas de sempre (Full/FBS, variação do ML, SKU diferente, quantidade
//      suspeita, vínculo, Shopee aguardando liberação, anti-loop, versão da fila);
//   3. TENTA DE NOVO o que falhou: falha passageira (rede, limite, 5xx) no tempo de espera da própria fila (1 e 5 min) e
//      UMA nova tentativa para os demais erros (nunca para "endpoint descontinuado" nem anúncio pausado por loop);
//   4. termina com 4 números: total, atualizados, com erro, bloqueados (+ a lista dos erros/bloqueios, se a pessoa quiser).
// Pode ser INTERROMPIDO: termina só o lote pequeno que está em andamento (nada fica pendente na fila) e para.
// Só roda com o envio real ligado (ESTOQUE_ENVIO_HABILITADO=1 e empresa em ATIVO) — fora disso recusa, sem gravar nada.

const BLOQUEIO_DA_CONFERENCIA = {
  full: 'Full / FBS — o estoque fica com a plataforma',
  variacao_ml: 'anúncio com várias variações vinculado como um produto — só o zero é enviado',
  sem_estoque_oficial: 'produto sem estoque oficial (pendente de contagem)',
  sem_produto: 'SKU do vínculo não cadastrado no TMP10',
  sku_duplicado: 'SKU cadastrado mais de uma vez',
  desligado: 'sincronização desligada neste anúncio'
}
const CANDIDATAS = ['diferente', 'em_envio', 'erro_leitura']
const NAO_REPETE = /ENDPOINT DESCONTINUADO|pausado para conferência|AUTORIZAÇÃO\/POLÍTICA|PA_UNAUTHORIZED/i

function criarSincronizacaoTotal({ sb, q, rpc, conferir, processarFila, lerConfig, envioHabilitado, log = console.log,
  loteSkus = 10, pausaMs = 1000, esperaMaxTemporarioMs = 7 * 60 * 1000, agora = () => new Date() }) {
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
  const trabalhos = new Map()
  const chaveDe = (x) => `${x.destino}:${x.conta_ref}:${x.anuncio_id}:${x.variacao_id || ''}`

  async function filaDos(empresaId, linhas) {
    const ids = [...new Set(linhas.map((l) => String(l.anuncio_id)))]
    const mapa = new Map()
    for (let i = 0; i < ids.length; i += 200) {
      const r = await q(sb.from('estoque_sync_fila').select('id, destino, conta_ref, anuncio_id, variacao_id, status, quantidade_alvo, quantidade_enviada, ultimo_erro, proxima_tentativa, tentativas')
        .eq('empresa_id', empresaId).in('anuncio_id', ids.slice(i, i + 200)), 'fila da sincronização')
      for (const f of (r || [])) mapa.set(chaveDe(f), f)
    }
    return mapa
  }
  // processa a fila até nenhum item DESTE lote estar pendente/enviando (o processamento automático pode estar rodando junto)
  async function processarAteTerminar(t, empresaId, linhas) {
    for (let volta = 0; volta < 2000; volta++) {
      const f = await filaDos(empresaId, linhas)
      // aberto = ainda vai ser processado agora: pendente/enviando, ou falha passageira cuja nova tentativa JÁ venceu
      const abertos = linhas.filter((l) => { const x = f.get(l.chave); return x && (['pendente', 'enviando'].includes(x.status) || (x.status === 'erro_temporario' && x.proxima_tentativa && new Date(x.proxima_tentativa) <= agora())) })
      if (!abertos.length) return f
      const r = await processarFila({ limite: 20 })
      if (r && r.ignorado) await dormir(Math.min(pausaMs, 500))
    }
    return filaDos(empresaId, linhas)
  }
  function apurar(t, filas) {
    const c = { atualizados: t.ja_certos, erros: 0, bloqueados: t.bloqueados_conferencia.length, nao_processados: 0 }
    const detalhes = [...t.bloqueados_conferencia]
    for (const l of t.candidatas) {
      const f = filas.get(l.chave)
      const st = f ? f.status : (t.enfileiradas.has(l.chave) ? 'pendente' : 'nao_processado')
      const base = { sku: l.sku, plataforma: l.destino, conta: l.conta_nome || l.conta_ref, anuncio_id: l.anuncio_id, variacao_id: l.variacao_id || '', tmp10: l.tmp10, plataforma_qtd: l.plataforma_qtd }
      if (st === 'ok') c.atualizados++
      else if (st === 'bloqueado' || st === 'simulado') { c.bloqueados++; detalhes.push({ ...base, situacao: 'bloqueado', motivo: String(f.ultimo_erro || '').replace(/^SIMULAÇÃO — enviaria \d+\. Não enviado: /, '') }) }
      else if (['erro', 'erro_temporario', 'pausado_loop'].includes(st)) { c.erros++; detalhes.push({ ...base, situacao: 'erro', motivo: f.ultimo_erro || st }) }
      else { c.nao_processados++; if (st !== 'nao_processado') detalhes.push({ ...base, situacao: 'nao_processado', motivo: 'interrompido antes de terminar' }) }
    }
    return { contagem: c, detalhes }
  }

  async function executar(t, empresaId) {
    // 1) VERIFICAR (só leitura)
    t.fase = 'verificando'
    const conf = await conferir({ empresaId, skus: t.skus, registrar: false, progresso: (n) => { t.verificados = n } })
    t.total = conf.total; t.verificados = conf.total
    t.ja_certos = conf.linhas.filter((l) => l.situacao === 'igual').length
    t.bloqueados_conferencia = conf.linhas.filter((l) => BLOQUEIO_DA_CONFERENCIA[l.situacao]).map((l) => ({ sku: l.sku, plataforma: l.destino, conta: l.conta_nome || l.conta_ref,
      anuncio_id: l.anuncio_id, variacao_id: l.variacao_id || '', tmp10: l.tmp10, plataforma_qtd: l.plataforma_qtd, situacao: 'bloqueado', motivo: BLOQUEIO_DA_CONFERENCIA[l.situacao] }))
    t.candidatas = conf.linhas.filter((l) => CANDIDATAS.includes(l.situacao)).map((l) => ({ ...l, chave: chaveDe(l) }))
    t.a_atualizar = t.candidatas.length
    const atualizar = () => { t.resultado = apurar(t, t.ultimaFila || new Map()).contagem }
    atualizar()
    // 2) ATUALIZAR em lotes internos (por SKU, para o produto sair inteiro)
    t.fase = 'atualizando'
    const skus = [...new Set(t.candidatas.map((l) => l.sku))]
    for (let i = 0; i < skus.length && !t.interromper; i += loteSkus) {
      const doLote = new Set(skus.slice(i, i + loteSkus))
      const linhas = t.candidatas.filter((l) => doLote.has(l.sku))
      for (const l of linhas) {
        await rpc('estoque_fila_enfileirar', { p_empresa: empresaId, p_sku: l.sku, p_destino: l.destino, p_conta_ref: l.conta_ref, p_anuncio: l.anuncio_id, p_variacao: l.variacao_id || '',
          p_motivo: 'Sincronizar todo o estoque', p_movimento: null })
        t.enfileiradas.add(l.chave)
      }
      const f = await processarAteTerminar(t, empresaId, linhas)
      t.ultimaFila = new Map([...(t.ultimaFila || new Map()), ...f])
      t.processados = t.candidatas.filter((l) => t.enfileiradas.has(l.chave)).length
      atualizar()
    }
    // 3) TENTAR DE NOVO
    if (!t.interromper) {
      t.fase = 'tentando_novamente'
      const enviadas = t.candidatas.filter((l) => t.enfileiradas.has(l.chave))
      // 3a) falha passageira: espera o tempo da própria fila (1 min, depois 5 min) — no máximo esperaMaxTemporarioMs
      const fimEspera = Date.now() + esperaMaxTemporarioMs
      while (!t.interromper && Date.now() < fimEspera) {
        const f = await filaDos(empresaId, enviadas)
        t.ultimaFila = f; atualizar()
        const temp = enviadas.filter((l) => { const x = f.get(l.chave); return x && x.status === 'erro_temporario' })
        if (!temp.length) break
        const vencidos = temp.filter((l) => new Date(f.get(l.chave).proxima_tentativa) <= agora())
        if (vencidos.length) { await processarAteTerminar(t, empresaId, vencidos); continue }
        t.aguardando_ate = temp.map((l) => f.get(l.chave).proxima_tentativa).sort()[0]
        await dormir(pausaMs)
      }
      t.aguardando_ate = null
      // 3b) UMA nova tentativa para os demais erros (exceto endpoint descontinuado e anúncio pausado por loop)
      if (!t.interromper) {
        const f = await filaDos(empresaId, enviadas)
        const repetir = enviadas.filter((l) => { const x = f.get(l.chave); return x && x.status === 'erro' && !NAO_REPETE.test(x.ultimo_erro || '') })
        for (const l of repetir) {
          const x = f.get(l.chave)
          await q(sb.from('estoque_sync_fila').update({ status: 'pendente', proxima_tentativa: agora().toISOString(), atualizado_em: agora().toISOString() }).eq('id', x.id).eq('empresa_id', empresaId).eq('status', 'erro'), 'nova tentativa')
        }
        t.repetidos = repetir.length
        if (repetir.length) await processarAteTerminar(t, empresaId, repetir)
      }
    }
    t.ultimaFila = await filaDos(empresaId, t.candidatas)
    const fim = apurar(t, t.ultimaFila)
    t.resultado = fim.contagem; t.detalhes = fim.detalhes.slice(0, 3000)
    t.fase = t.interromper ? 'interrompido' : 'concluido'
    log(`🔄 [ESTOQUE] sincronizar todo o estoque — empresa ${empresaId}: ${t.fase} · total ${t.total} · atualizados ${t.resultado.atualizados} · erros ${t.resultado.erros} · bloqueados ${t.resultado.bloqueados}${t.resultado.nao_processados ? ' · não processados ' + t.resultado.nao_processados : ''}`)
  }

  // skus (opcional): REPROCESSAR só estes produtos (ex.: os que tiveram o problema corrigido) — mesma verificação e travas
  async function iniciar({ empresaId, usuarioId, skus = null }) {
    const atual = trabalhos.get(empresaId)
    if (atual && atual.rodando) return atual
    if (reservando.has(empresaId)) return reservando.get(empresaId)   // dois cliques ao mesmo tempo → a MESMA execução
    let liberar
    reservando.set(empresaId, new Promise((ok) => { liberar = ok }).then(() => trabalhos.get(empresaId)))
    try {
      const cfg = await lerConfig(empresaId)
      if (!envioHabilitado() || cfg.modo !== 'ativo') {
        throw Object.assign(new Error('O envio de estoque para o Mercado Livre e a Shopee está desligado. Nada foi feito. Para sincronizar, ative o envio (modo ATIVO).'), { status: 409, codigo: 'ENVIO_DESLIGADO' })
      }
      return comecar({ empresaId, usuarioId, skus })
    } finally { reservando.delete(empresaId); liberar() }
  }
  const reservando = new Map()
  function comecar({ empresaId, usuarioId, skus }) {
    const lista = Array.isArray(skus) ? [...new Set(skus.map((x) => String(x || '').trim()).filter(Boolean))] : null
    if (lista && !lista.length) throw Object.assign(new Error('Nenhum produto para reprocessar.'), { status: 400 })
    if (lista && lista.length > 5000) throw Object.assign(new Error('No máximo 5.000 produtos por reprocessamento.'), { status: 400 })
    const t = { rodando: true, fase: 'iniciando', tipo: lista ? 'reprocessar' : 'tudo', skus: lista, iniciado_em: agora().toISOString(), terminado_em: null, usuario_id: usuarioId || null, total: null, verificados: 0,
      a_atualizar: 0, processados: 0, repetidos: 0, ja_certos: 0, bloqueados_conferencia: [], candidatas: [], enfileiradas: new Set(), ultimaFila: null,
      resultado: { atualizados: 0, erros: 0, bloqueados: 0, nao_processados: 0 }, detalhes: [], erro: null, interromper: false, aguardando_ate: null }
    trabalhos.set(empresaId, t)
    log(`🔄 [ESTOQUE] ${lista ? `reprocessar ${lista.length} produto(s)` : 'sincronizar todo o estoque'} — empresa ${empresaId}: iniciado por ${usuarioId || '-'}`)
    executar(t, empresaId)
      .catch((e) => { t.erro = e.message; t.fase = 'falhou'; log(`❌ [ESTOQUE] sincronizar todo o estoque ${empresaId}: ${e.message}`) })
      .finally(() => { t.rodando = false; t.terminado_em = agora().toISOString() })
    return t
  }
  function interromper(empresaId) {
    const t = trabalhos.get(empresaId)
    if (t && t.rodando) { t.interromper = true; log(`⏹️ [ESTOQUE] sincronizar todo o estoque — empresa ${empresaId}: interrupção pedida`) }
    return t || null
  }
  // o que a tela precisa (sem a lista interna de anúncios)
  function status(empresaId) {
    const t = trabalhos.get(empresaId)
    if (!t) return { rodando: false, fase: null }
    return { rodando: t.rodando, fase: t.fase, tipo: t.tipo, produtos: t.skus ? t.skus.length : null, iniciado_em: t.iniciado_em, terminado_em: t.terminado_em, interrompendo: t.interromper && t.rodando,
      total: t.total, verificados: t.verificados, a_atualizar: t.a_atualizar, processados: t.processados, aguardando_ate: t.aguardando_ate,
      resultado: t.resultado, erro: t.erro, detalhes: t.rodando ? [] : t.detalhes }
  }
  return { iniciar, interromper, status }
}

module.exports = { criarSincronizacaoTotal }
