const test = require('node:test'), assert = require('node:assert/strict')
const { margemComPiso, lerPisos } = require('../src/promocoes/piso')
const v = (s) => ({ attributes: [{ id: 'SELLER_SKU', value_name: s }] }), P = lerPisos()
test('piso de 50% só nos kits novos de tela branca; nunca baixa a margem do robô', () => {
  for (const s of ['7Tela10cmBranco', '100Tela15cmBranco', '1Tela10cm1Tela15cmBranco', '4Tela10cmE4Tela15cmBranco']) { assert.equal(margemComPiso(10, v(s), null, P), 50, s); assert.equal(margemComPiso(60, v(s), null, P), 60) }
  for (const s of ['7Tela10cmPreto', '1Tela10cmBranco', 'kit14tela10cmBranco', '4Tela10cmBranco', '2Tela10cmE2Tela15cmPreto', '']) assert.equal(margemComPiso(10, v(s), null, P), 10, s)
  assert.equal(margemComPiso(10, {}, { sku: '9Tela10cmBranco' }, P), 50); assert.equal(margemComPiso(10, {}, null, P), 10)
  assert.deepEqual(lerPisos('0'), []); assert.equal(margemComPiso(10, v('ABC'), null, lerPisos('^ABC$=35;ruim')), 35)
})
