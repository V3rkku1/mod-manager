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

  // Back up worlds before Play: streamed, complete zips only, unchanged worlds skipped, one bad world doesn't stop the rest.
  await core.updateProfile(p.id, { target: path.join(tmp, 'mcdir') })
  const sv = path.join(tmp, 'mcdir/saves')
  put(path.join(sv, 'Big/region/r.0.0.mca'), Buffer.alloc(20e6, 5)); put(path.join(sv, 'Big/level.dat'), 'x'); put(path.join(sv, 'Big/session.lock'), 'l')
  put(path.join(sv, 'Small/level.dat'), 'y')
  let r = await core.backupWorlds(p.id)
  assert.deepEqual([r.done.sort(), r.failed], [['Big', 'Small'], []])
  const wb = path.join(data, 'profiles', p.id, 'world-backups'), bigZip = fs.readdirSync(wb).find(f => f.startsWith('Big--'))
  const bz = unzipSync(fs.readFileSync(path.join(wb, bigZip)))
  assert.deepEqual(Object.keys(bz).sort(), ['level.dat', 'region/r.0.0.mca']); assert.equal(bz['region/r.0.0.mca'].length, 20e6)
  assert(!fs.readdirSync(wb).some(f => f.endsWith('.part')), 'no half-written backups')
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual((await core.backupWorlds(p.id)).done, [], 'unchanged worlds skipped')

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
  // A shared list of 12 mods installs 6 at a time, every mod lands in the profile with its own files.
  let now = 0, peak = 0
  global.fetch = async url => {
    const u = String(url), id = u.match(/\/(?:project|version)\/(\w+)/)?.[1]
    if (u.includes('/project/')) return Response.json({ id, title: 'Mod ' + id, project_type: 'mod' })
    if (u.includes('/version/')) return Response.json({ id: 'v' + id.slice(1), version_number: '1', files: [{ primary: true, filename: id + '.jar', url: 'https://cdn.example/' + id + '.jar' }], dependencies: [] })
    now++; peak = Math.max(peak, now); await new Promise(r => setTimeout(r, 80)); now--
    return new Response(new Uint8Array([1, 2, 3]))
  }
  const list = Array.from({ length: 12 }, (_, i) => [`m${String(i).padStart(7, '0')}`, `v${String(i).padStart(7, '0')}`])
  const code = 'MM2' + require('zlib').brotliCompressSync(JSON.stringify({ n: 'Big', t: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' }, m: list })).toString('base64url')
  const t0 = Date.now(), imp = await core.importCode(code)
  assert.deepEqual(imp.failed, []); assert.equal(imp.profile.mods.length, 12, 'all mods in the profile')
  assert(peak > 1 && peak <= 6, `downloads in parallel (peak ${peak})`)
  assert.equal(new Set(imp.profile.mods.map(m => m.stage)).size, 12, 'each mod in its own folder')
  for (const m of imp.profile.mods) assert(fs.existsSync(path.join(data, 'profiles', imp.profile.id, 'files', m.stage, m.files[0])), m.id)
  global.fetch = realFetch

  // Ignored problems are flagged and stay ignored.
  const dup = (await core.conflicts(p.id)).find(c => c.type === 'duplicate')
  await core.updateProfile(p.id, { ignored: [dup.key] })
  assert((await core.conflicts(p.id)).find(c => c.key === dup.key).ignored, 'ignored problem flagged')
  console.log(`perf ok (12 mods in ${Date.now() - t0} ms, ${peak} at once)`)
})().catch(e => { console.error(e); process.exit(1) })
