// Play without internet: the newest loader already on disk is used. Automatic memory by mod count, capped at half the RAM. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
global.fetch = async () => { throw new TypeError('offline') }
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'of')), mcl = require('../mc')(base)
const put = id => { fs.mkdirSync(path.join(base, 'versions', id), { recursive: true }); fs.writeFileSync(path.join(base, 'versions', id, `${id}.json`), JSON.stringify({ id, inheritsFrom: '1.20.1', libraries: [] })) }
put('1.20.1'); put('fabric-loader-0.15.11-1.20.1'); put('fabric-loader-0.16.10-1.20.1'); put('fabric-loader-0.16.10-1.21.1')
;(async () => {
  assert.deepEqual(await mcl.installLoader('1.20.1', 'fabric'), { id: 'fabric-loader-0.16.10-1.20.1', loaderVersion: '0.16.10' })
  await assert.rejects(mcl.installLoader('1.19.2', 'fabric'))
  const { autoMem } = require('../core'), mods = n => ({ mods: Array.from({ length: n }, () => ({})) }), half = Math.floor(os.totalmem() / 1048576 / 2 / 512) * 512
  assert.equal(autoMem(mods(5)), Math.max(2048, Math.min(3072, half)))
  assert.equal(autoMem(mods(150)), Math.max(2048, Math.min(6144, half)))
  assert.equal(autoMem({ ...mods(5), memBoost: 2048 }), Math.max(2048, Math.min(3072, half)) + 2048, 'boost after running out of memory')
  assert(autoMem(mods(400)) <= Math.max(2048, half), 'never more than half the RAM')
  // A fetch that ignores its abort signal (Electron's net.fetch can) still times out instead of hanging Play.
  const real = global.fetch, lib = require('../lib')
  global.fetch = () => new Promise(() => {})
  const ac = new AbortController(); setTimeout(() => ac.abort(new DOMException('t', 'TimeoutError')), 50) // AbortSignal.timeout's timer would let node exit
  await assert.rejects(Promise.race([lib.json('https://x.test/a', {}, { signal: ac.signal }), new Promise(r => setTimeout(r, 2000))]), /Timed out/)
  // A version file this app once re-serialized is swapped for Mojang's own bytes (Horizon checks its sha1); offline it was kept above.
  const raw = '{"id": "1.20.1", "libraries": []}', sum = require('crypto').createHash('sha1').update(raw).digest('hex')
  global.fetch = async u => new Response(u.includes('manifest') ? JSON.stringify({ versions: [{ id: '1.20.1', url: 'https://x.test/1.20.1.json', sha1: sum }] }) : raw)
  await require('../mc')(base).installLoader('1.20.1', 'vanilla')
  assert.equal(fs.readFileSync(path.join(base, 'versions', '1.20.1', '1.20.1.json'), 'utf8'), raw)
  global.fetch = real
  console.log('offline ok')
})().catch(e => { console.error(e); process.exit(1) })
