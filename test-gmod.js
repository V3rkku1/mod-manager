// Garry's Mod workshop items: .gma kept, old *_legacy.bin (LZMA "alone") unpacked to .gma. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const { gma } = require('./sources/workshop')
const g = Buffer.concat([Buffer.from('GMAD\x03'), Buffer.alloc(5000, 120)])
const LEGACY = 'XQAAgAD//////////wAjk0QlyKh7UxhJAIvlSL5MvdeR5Ax4rTlF31ozlkPxbj2L8///48qAAA==' // lzma.compress(g, FORMAT_ALONE)
;(async () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'gm'))
  fs.mkdirSync(path.join(t, 'new')); fs.writeFileSync(path.join(t, 'new', 'a.gma'), g)
  fs.mkdirSync(path.join(t, 'old')); fs.writeFileSync(path.join(t, 'old', '1_legacy.bin'), Buffer.from(LEGACY, 'base64'))
  assert.deepEqual(Buffer.from(await gma(path.join(t, 'new'))), g)
  assert.deepEqual(Buffer.from(await gma(path.join(t, 'old'))), g)
  assert.equal(await gma(t + '/none'), null)
  console.log('gmod ok')
})().catch(e => { console.error(e); process.exit(1) })
