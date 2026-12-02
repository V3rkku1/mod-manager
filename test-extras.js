// Update channels, conflict Fix, local jar check, TPS parsing, process stats, player history. Offline (stubbed Modrinth).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync, strToU8 } = require('fflate')
const V = {
  aa: [{ id: 'aa3', version_number: '3a', version_type: 'alpha', dependencies: [{ dependency_type: 'incompatible', project_id: 'bb' }] },
    { id: 'aa2', version_number: '2', version_type: 'release', dependencies: [] }],
  bb: [{ id: 'bb1', version_number: '1', version_type: 'release', dependencies: [] }],
}
const ver = v => ({ ...v, files: [{ primary: true, filename: `${v.id}.jar`, url: `https://cdn.modrinth.com/${v.id}`, hashes: {} }] })
let fileHit = null
global.fetch = async u => {
  u = String(u)
  let m
  if ((m = u.match(/\/version_file\/\w+/))) return fileHit ? Response.json(fileHit) : new Response('', { status: 404 })
  if ((m = u.match(/\/v2\/version\/(\w+)/))) return Response.json(ver(Object.values(V).flat().find(v => v.id === m[1])))
  if ((m = u.match(/\/v2\/project\/(\w+)\/version/))) return Response.json(V[m[1]].map(ver))
  if ((m = u.match(/\/v2\/project\/(\w+)/))) return Response.json({ id: m[1], title: m[1].toUpperCase(), project_type: 'mod' })
  if (u.includes('cdn.modrinth.com')) return new Response(`jar ${u}`)
  return Response.json({})
}
const Core = require('./core'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ex')), core = Core(path.join(tmp, 'p'))
;(async () => {
  // TPS answers: Paper, Forge, NeoForge, vanilla tick query.
  assert.equal(Core.tpsOf('[INFO]: TPS from last 1m, 5m, 15m: *20.0, 19.5, 18.0'), 20)
  assert.equal(Core.tpsOf('Overall: Mean tick time: 2.000 ms. Mean TPS: 17.500'), 17.5)
  assert.equal(Core.tpsOf('Overall: 19.000 TPS (3.000 ms/tick)'), 19)
  assert.equal(Core.tpsOf('Average time per tick: 100.0ms (Target: 50.0ms)'), 10)
  assert.equal(Core.tpsOf('Some player joined the game'), null)
  assert(Core.verGe('1.20.4', '1.20.3') && !Core.verGe('1.20.1', '1.20.3') && Core.verGe('1.21', '1.20.3'))
  if (process.platform === 'linux') { const s = await Core.procSample(process.pid); assert(s.mem > 1e6 && s.cpu >= 0, 'own process stats') }

  // Conflict Fix: aa's newest (alpha) says bb is incompatible; Fix installs the newest that doesn't and pins it.
  let p = await core.createProfile({ name: 'X', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  p = await core.install(p.id, 'modrinth', 'aa'); p = await core.install(p.id, 'modrinth', 'bb')
  const c = (await core.conflicts(p.id)).find(x => x.type === 'incompatible')
  assert.deepEqual(c.pair, ['aa', 'bb'])
  const r = await core.resolveConflict(p.id, ...c.pair), aa = r.profile.mods.find(m => m.id === 'aa')
  assert.equal(aa.vid, 'aa2'); assert(aa.pinned)
  assert(!(await core.conflicts(p.id)).some(x => x.type === 'incompatible'), 'conflict gone')

  // Channel: releases only skips the alpha; any channel offers it.
  await core.updateMod(p.id, 'aa', { pinned: false, channel: 'release' })
  assert(!(await core.checkUpdates(p.id)).aa, 'release channel: no update to the alpha')
  await core.updateMod(p.id, 'aa', { channel: '' })
  assert.equal((await core.checkUpdates(p.id)).aa?.vid, 'aa3')
  await core.updateMod(p.id, 'bb', { channel: 'beta' }); p = await core.update(p.id, 'bb')
  assert.equal(p.mods.find(m => m.id === 'bb').channel, 'beta', 'channel kept across updates')

  // Local jars: Modrinth knows it (wrong game version), or its metadata says another loader.
  const jar = (name, files) => { const f = path.join(tmp, name); fs.writeFileSync(f, zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))); return f }
  fileHit = { loaders: ['fabric'], game_versions: ['1.21'] }
  p = await core.addLocal(p.id, [jar('a.jar', { 'fabric.mod.json': '{"id":"a"}' })])
  assert.match(p.warn[0], /made for fabric 1\.21/)
  fileHit = null
  p = await core.addLocal(p.id, [jar('b.jar', { 'META-INF/mods.toml': 'modId="b"' })])
  assert.match(p.warn[0], /is a forge mod/)
  p = await core.addLocal(p.id, [jar('c.jar', { 'fabric.mod.json': '{"id":"c"}' })])
  assert.equal(p.warn.length, 0)

  // Player history saved by a server run shows in Players with play time.
  const sdir = core.serverDir(p.id)
  fs.writeFileSync(path.join(sdir, 'mm-players.json'), JSON.stringify({ Steve: { first: 1, last: 2, secs: 3600, joins: 2 } }))
  assert.equal(core.serverPlayers(p.id).history.Steve.secs, 3600)
  console.log('extras ok')
})().catch(e => { console.error(e); process.exit(1) })
