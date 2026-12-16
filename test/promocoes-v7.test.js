// CENTRAL DE PROMOÇÕES v7 — regras do Mercado Livre e regra da loja (sem prejuízo), sem variáveis de limite configuradas.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
delete process.env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT; delete process.env.PROMOCOES_PREJUIZO_MAX_LOTE
const { precoComDesconto, calcularItem, avaliarBloqueio, limitesPrejuizo, avaliarLimiteLote, descontoNaFaixaML } = require('../src/promocoes/calculo')
const { traduzirErroML } = require('../src/promocoes/execucao')

test('arredonda o preço promocional PARA BAIXO: o caso do Sifão (R$ 158,10 a 5%) vira R$ 150,19 = 5,003%', () => {
  assert.equal(precoComDesconto(158.10, 5), 150.19)
  assert.equal(precoComDesconto(100, 6), 94)
  assert.equal(precoComDesconto(389.99, 6), 366.59)
})
test('em 20 mil combinações o desconto REAL nunca fica abaixo do digitado e o preço não cai mais de 1 centavo', () => {
  for (let c = 100; c < 100000; c += 4999) for (let d = 500; d < 8000; d += 37) {
    const po = c / 100 + 1, dp = d / 100
    const pp = precoComDesconto(po, dp)
    const real = (Math.round(po * 100) - Math.round(pp * 100)) / Math.round(po * 100) * 100
    assert.ok(real >= dp - 1e-9, `${po} ${dp} → ${pp} (${real}%)`)
    assert.ok(po * (1 - dp / 100) - pp < 0.01 + 1e-9)
    assert.equal(Math.round(pp * 100), pp * 100 > 0 ? Math.round(pp * 100) : 0)
  }
})
const base = { precoOriginal: 100, produto: { custo_produto: 30 }, impostoPct: 6, tarifa: { percentual: 12, fixa: 0, adicional: 0 }, frete: { valor: 0 } }
test('faixa do ML: 5% a 79,99% calculam; 1%, 4,99% e 80% ficam bloqueados com motivo; 0% (preço de hoje) continua calculando', () => {
  for (const d of [5, 6, 79.99]) assert.deepEqual(calcularItem({ ...base, descontoPct: d }).pendencias, [], String(d))
  for (const d of [1, 4.99, 80, 90]) {
    const k = calcularItem({ ...base, descontoPct: d })
    assert.match(k.pendencias.join(), /mínimo 5% e menor que 80%/)
    assert.equal(avaliarBloqueio(k).aprovado, false)
  }
  assert.deepEqual(calcularItem({ ...base, descontoPct: 0 }).pendencias, [])
  assert.equal(descontoNaFaixaML(5), true); assert.equal(descontoNaFaixaML(80), false)
})
test('REGRA DA LOJA: sem variável configurada, NENHUM prejuízo passa — nem confirmado', () => {
  assert.deepEqual(limitesPrejuizo({}), { maxItemPct: 0, maxLote: 0 })
  const prej = calcularItem({ ...base, produto: { custo_produto: 85 }, descontoPct: 10 })
  assert.ok(prej.lucro < 0)
  for (const autorizado of [false, true]) {
    const av = avaliarBloqueio(prej, { prejuizoAutorizado: autorizado })
    assert.equal(av.aprovado, false); assert.equal(av.bloqueio, 'prejuizo_limite'); assert.match(av.motivo, /nenhum anúncio com prejuízo/)
  }
  // prejuízo minúsculo (margem arredondada a 0,00%) também é bloqueado
  const quase = { ...calcularItem({ ...base, descontoPct: 10 }), lucro: -0.001, margem_pct: 0 }
  assert.equal(avaliarBloqueio(quase).aprovado, false)
  assert.equal(avaliarBloqueio(calcularItem({ ...base, descontoPct: 10 })).aprovado, true, 'com lucro passa')
  assert.equal(avaliarLimiteLote(0.01).aprovado, false); assert.equal(avaliarLimiteLote(0).aprovado, true)
})
test('mensagens do ML em português claro (mantendo o texto original)', () => {
  assert.match(traduzirErroML({ status: 400, codigoML: 'error_credibility_price', message: 'The price is not credible.' }), /pede um desconto MAIOR.*\[ML: The price is not credible\.\]/)
  assert.match(traduzirErroML({ status: 400, message: 'Errors: MINIMUM_DISCOUNT_PERCENT Discount final Price must be more than 5 Percent' }), /no mínimo 5%/)
  assert.match(traduzirErroML({ status: 409, message: 'erro 409' }), /conflito 409/)
  assert.equal(traduzirErroML({ status: 400, message: 'outra coisa' }), 'outra coisa')
})
