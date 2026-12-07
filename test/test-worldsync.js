// World sync through a shared folder, offline: only changed files are added, the old world survives a failed pull,
// an older zip-format folder still loads, and damaged lists are refused.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync } = require('fflate')
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ws')), shared = path.join(T, 'shared'); fs.mkdirSync(shared)
const mk = n => require('../core')(path.join(T, n, 'profiles'), { emit: () => {} })
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s) }
const as = (who, fn) => { process.env.MM_SYNC_NAME = who; return fn() }
;(async () => {
  const A = mk('a'), B = mk('b')
  const pa = await A.createProfile({ name: 'W', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  const pb = await B.createProfile({ name: 'W', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  const wa = path.join(T, 'a', 'profiles', pa.id, 'server'), wb = path.join(T, 'b', 'profiles', pb.id, 'server')
  put(path.join(wa, 'world', 'region', 'r.0.0.mca'), 'R1'); put(path.join(wa, 'world', 'level.dat'), 'L1'); put(path.join(wa, 'ops.json'), '[]')
  A.setSyncDir(pa.id, shared); B.setSyncDir(pb.id, shared)
  assert.equal(await as('alice', () => A.syncNow(pa.id)), 1)
  assert.equal(fs.readdirSync(path.join(shared, 'objects')).length, 3)
  // Only the changed file is a new object; the replaced one is kept one round for friends still syncing.
  put(path.join(wa, 'world', 'level.dat'), 'L2')
  assert.equal(await as('alice', () => A.syncNow(pa.id)), 2)
  assert.equal(fs.readdirSync(path.join(shared, 'objects')).length, 4)
  put(path.join(wb, 'world', 'old.txt'), 'mine'); put(path.join(wb, 'world', 'region', 'r.0.0.mca'), 'R1')
  await as('bob', () => B.syncPull(pb.id))
  assert.equal(fs.readFileSync(path.join(wb, 'world', 'level.dat'), 'utf8'), 'L2')
  assert(!fs.existsSync(path.join(wb, 'world', 'old.txt'))); assert(fs.existsSync(path.join(wb, 'ops.json')))
  assert.deepEqual(fs.readdirSync(wb).filter(f => /mm-(new|old)/.test(f)), [])
  // Missing object (cloud app still downloading): refused, Bob's world untouched.
  put(path.join(wa, 'world', 'level.dat'), 'L3'); await as('alice', () => A.syncNow(pa.id))
  const man = JSON.parse(fs.readFileSync(path.join(shared, 'world.json'))), gone = path.join(shared, 'objects', man.files['world/level.dat'])
  fs.renameSync(gone, gone + '.x')
  await assert.rejects(as('bob', () => B.syncPull(pb.id)), /still syncing/)
  assert.equal(fs.readFileSync(path.join(wb, 'world', 'level.dat'), 'utf8'), 'L2')
  fs.renameSync(gone + '.x', gone)
  fs.writeFileSync(path.join(shared, 'world.json'), JSON.stringify({ ...man, files: { 'world/x': '../../etc' } }))
  await assert.rejects(as('bob', () => B.syncPull(pb.id)), /damaged/)
  fs.writeFileSync(path.join(shared, 'world.json'), JSON.stringify(man))
  await as('bob', () => B.syncPull(pb.id)); assert.equal(fs.readFileSync(path.join(wb, 'world', 'level.dat'), 'utf8'), 'L3')
  // A folder written by an older app (world.zip, no format) still loads.
  fs.writeFileSync(path.join(shared, 'world.zip'), zipSync({ 'world/level.dat': Buffer.from('Z') }))
  fs.writeFileSync(path.join(shared, 'meta.json'), JSON.stringify({ version: 9, savedAt: Date.now(), by: 'old' }))
  await as('bob', () => B.syncPull(pb.id)); assert.equal(fs.readFileSync(path.join(wb, 'world', 'level.dat'), 'utf8'), 'Z')
  console.log('world sync ok')
})().catch(e => { console.error(e); process.exit(1) })
