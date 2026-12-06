// FiveM server module: state stays clean when start fails, and share needs a running server. Run: node test-fivem.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const events = [], fivem = require('./fivem')(fs.mkdtempSync(path.join(os.tmpdir(), 'fivem')), { emit: (e, d) => events.push([e, d]), pit: {}, playitSecret: () => null })
;(async () => {
  assert.deepStrictEqual(fivem.status().running, false)
  await assert.rejects(fivem.share(), /Start the server first/)
  if (process.platform !== 'win32') {
    await assert.rejects(fivem.start(), /Windows only/)
    assert.strictEqual(fivem.running(), false)
    assert.match(fivem.status().log.at(-1), /Windows only/)
    assert(events.every(([e]) => e === 'fivem'))
  }
  assert.strictEqual(fivem.stop(), true)
  console.log('fivem ok')
})().catch(e => { console.error(e); process.exit(1) })
