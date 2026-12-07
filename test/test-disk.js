// Disk space overview: profile sizes, unused shared files, caches; each cleanup button frees its part only. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dk')), data = path.join(tmp, 'data'), core = require('../core')(path.join(data, 'profiles'), { emit: () => {} })
const put = (f, n) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(n, 1)) }
;(async () => {
  const p = await core.createProfile({ name: 'Big', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  put(path.join(data, 'profiles', p.id, 'files', 'modrinth-gone', 'mods', 'x.jar'), 3000) // leftover of a removed mod
  put(path.join(data, 'store', 'a'.repeat(40)), 5000) // shared file no profile links to
  put(path.join(data, 'workshop', 'steamapps', 'x.bin'), 7000) // download cache
  const d = await core.diskOverview()
  assert.equal(d.profiles[0].name, 'Big'); assert.equal(d.profiles[0].leftover, 3000)
  assert.equal(d.store.unused, 5000); assert.equal(d.caches.find(c => c.key === 'workshop').size, 7000)
  assert(d.total >= 15000)
  assert.equal(await core.diskClean('store'), 5000)
  assert.equal(await core.diskClean('caches'), 7000)
  assert.equal(await core.diskClean('leftovers'), 3000)
  const after = await core.diskOverview()
  assert.deepEqual([after.store.unused, after.profiles[0].leftover, after.caches.reduce((n, c) => n + c.size, 0)], [0, 0, 0])
  // Automatic cleanup: only what has been untouched for a week.
  const oldDir = path.join(data, 'profiles', p.id, 'files', 'modrinth-old'), newDir = path.join(data, 'profiles', p.id, 'files', 'modrinth-new')
  put(path.join(oldDir, 'mods', 'o.jar'), 60e6); put(path.join(newDir, 'mods', 'n.jar'), 10)
  put(path.join(data, 'store', 'b'.repeat(40)), 10)
  const week = (Date.now() - 8 * 86400e3) / 1000; fs.utimesSync(oldDir, week, week); fs.utimesSync(path.join(data, 'store', 'b'.repeat(40)), week, week)
  put(path.join(data, 'store', 'c'.repeat(40)), 10)
  assert(await core.autoClean() >= 60e6)
  assert(!fs.existsSync(oldDir) && fs.existsSync(newDir), 'only the week-old leftover goes')
  assert.deepEqual(fs.readdirSync(path.join(data, 'store')), ['c'.repeat(40)], 'only the week-old unused shared file goes')
  console.log('disk ok')
})().catch(e => { console.error(e); process.exit(1) })
