// CENTRAL DE PROMOÇÕES — cliente do Mercado Livre: novas tentativas (sem internet: http simulado).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarClienteML } = require('../src/promocoes/mercadoLivre')

function cliente(respostas) {
  const chamadas = []
  const http = {
    get: async (url) => { chamadas.push(['GET', url]); const r = respostas.shift(); if (r.erro) throw { response: { status: r.erro, data: {} } }; return { data: r.data } },
    post: async (url) => { chamadas.push(['POST', url]); const r = respostas.shift(); if (r.erro) throw { response: { status: r.erro, data: {} } }; return { data: r.data } }
  }
  const ml = criarClienteML({ http, getToken: async () => 'tok', esperar: async () => {}, log: () => {} })
  return { ml, chamadas }
}
const conta = { id: 'c1', ml_user_id: '1', nickname: 'X' }

test('ML1 — consulta com 409 passageiro é repetida e funciona', async () => {
  const { ml, chamadas } = cliente([{ erro: 409 }, { erro: 409 }, { data: [{ id: 'P1', type: 'DEAL', status: 'candidate' }] }])
  const r = await ml.promocoesDoItem(conta, 'MLB1')
  assert.equal(r[0].id, 'P1'); assert.equal(chamadas.length, 3)
})

test('ML2 — adesão (POST) com 409 NÃO é repetida (não duplica promoção)', async () => {
  const { ml, chamadas } = cliente([{ erro: 409 }, { data: {} }])
  await assert.rejects(ml.participarCampanha(conta, 'MLB1', { promocaoId: 'P1', tipo: 'DEAL', preco: 10 }), (e) => e.status === 409)
  assert.equal(chamadas.length, 1)
})

test('ML3 — 400 em consulta não é repetido', async () => {
  const { ml, chamadas } = cliente([{ erro: 400 }, { data: [] }])
  await assert.rejects(ml.promocoesDoItem(conta, 'MLB1'), (e) => e.status === 400)
  assert.equal(chamadas.length, 1)
})
