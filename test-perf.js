// Big-pack paths: zip64 jars read, big archives unpack in a worker, world backup streamed, per-profile queues, async deploy. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process')
const { zipSync, unzipSync, strToU8 } = require('fflate'), lib = require('./lib')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pf')), data = path.join(tmp, 'data'), core = require('./core')(path.join(data, 'profiles'), { emit: () => {} })
const put = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d) }
;(async () => {
  // zip64 jars (zip -fz): the mod ID inside is still found, so two copies of one mod are caught.
  const p = await core.createProfile({ name: 'Z', type: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' } })
  put(path.join(tmp, 'src/fabric.mod.json'), JSON.stringify({ id: 'samemod' }))
  for (const j of ['a-1.jar', 'renamed.jar']) execFileSync('zip', ['-q', '-fz', path.join(tmp, j), 'fabric.mod.json'], { cwd: path.join(tmp, 'src') })
  await core.addLocal(p.id, [path.join(tmp, 'a-1.jar'), path.join(tmp, 'renamed.jar')])
  assert((await core.conflicts(p.id)).some(c => c.type === 'duplicate'), 'zip64 jar mod IDs read')

  // Archives over 8 MB unpack in a worker; same result as in-thread.
  const big = zipSync({ 'Data/a.bin': new Uint8Array(9e6).fill(7), 'Data/b.txt': strToU8('hi') }, { level: 0 })
  const out = await lib.extract('mod.zip', big)
  assert.deepEqual(Object.keys(out).sort(), ['Data/a.bin', 'Data/b.txt']); assert.equal(out['Data/a.bin'].length, 9e6)
  await assert.rejects(lib.extract('bad.7z', new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0])), /Could not extract|.+/)

  // World backup is streamed to disk and readable.
  const w = path.join(data, 'profiles', p.id, 'server', 'world')
  put(path.join(w, 'level.dat'), 'lvl'); put(path.join(w, 'region/r.0.0.mca'), Buffer.alloc(3e6, 3)); put(path.join(w, 'session.lock'), 'x')
  const name = await core.backup(p.id), z = unzipSync(fs.readFileSync(path.join(data, 'profiles', p.id, 'server-backups', name)))
  assert.deepEqual(Object.keys(z).sort(), ['world/level.dat', 'world/region/r.0.0.mca']); assert.equal(z['world/region/r.0.0.mca'].length, 3e6)
  assert(!fs.readdirSync(path.join(data, 'profiles', p.id, 'server-backups')).some(f => f.endsWith('.part')))

  // Queues: a slow call in one profile doesn't block another; a settings change waits for both.
  const q = await core.createProfile({ name: 'Q', type: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' } })
  const realFetch = global.fetch; let release; global.fetch = async () => { if (!release) await new Promise(r => release = r); return new Response('[]') }
  const slow = core.install(p.id, 'modrinth', 'slowmod').catch(() => {})
  await new Promise(r => setTimeout(r, 50))
  const order = [], other = core.updateProfile(q.id, { name: 'Q2' }).then(() => order.push('other profile'))
  const set = core.setSettings({ x: 1 }).then(() => order.push('settings'))
  await other
  assert.deepEqual(order, ['other profile'], 'other profile not blocked, settings wait')
  release(); await slow; await set; global.fetch = realFetch
  assert.deepEqual(order, ['other profile', 'settings'])

  // Async deploy still deploys.
  await core.updateProfile(p.id, { target: path.join(tmp, 'game') })
  await core.deploy(p.id)
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'game/mods')).sort(), ['a-1.jar', 'renamed.jar'])
  console.log('perf ok')
})().catch(e => { console.error(e); process.exit(1) })
