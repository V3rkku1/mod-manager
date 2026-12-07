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
  if (u.includes("cdn.modrinth.com")) return new Response(zipSync({ "fabric.mod.json": strToU8(`{"id":"${u.split("/").pop()}"}`) }))
  return Response.json({})
}
const Core = require('../core'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ex')), core = Core(path.join(tmp, 'p'))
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

  // Fix everything: a switched-off dependency, the incompatible pair and a damaged jar, fixed in one go.
  p = await core.updateMod(p.id, 'aa', { pinned: false })
  const q = JSON.parse(fs.readFileSync(path.join(tmp, 'p', p.id, 'profile.json')))
  const aa2 = q.mods.find(m => m.id === 'aa'); aa2.vid = 'aa3'; aa2.incompat = ['bb']; aa2.deps = ['bb']; q.mods.find(m => m.id === 'bb').disabled = true
  fs.writeFileSync(path.join(tmp, 'p', p.id, 'profile.json'), JSON.stringify(q))
  fs.writeFileSync(path.join(tmp, 'p', p.id, 'files', aa2.stage || '', aa2.files[0]), 'cut off')
  const plan = await core.fixPlan(p.id)
  assert.deepEqual(plan.map(s => s.kind).sort(), ['enable', 'reinstall'], JSON.stringify(plan)) // bb is off, so no incompatible pair yet
  let fx = await core.fixApply(p.id, plan.map(s => s.key))
  assert.equal(fx.failed.length, 0, fx.failed.join())
  const plan2 = await core.fixPlan(p.id); assert.deepEqual(plan2.map(s => s.kind), ['resolve'], JSON.stringify(plan2))
  fx = await core.fixApply(p.id, (await core.fixPlan(p.id)).map(s => s.key))
  assert.equal(fx.failed.length, 0, fx.failed.join()); const left = await core.fixPlan(p.id); assert.equal(left.length, 0, JSON.stringify(left))

  // Config editor: form edit keeps comments, remembers the original, text files edit as text.
  const cdir = path.join(p.target, 'config'); fs.mkdirSync(cdir, { recursive: true })
  fs.writeFileSync(path.join(cdir, 'map.toml'), '[client]\n\t#Range: 1 ~ 64\n\tzoom = 8\n')
  fs.writeFileSync(path.join(cdir, 'notes.yml'), 'a: 1\n')
  assert.deepEqual(core.configs(p.id).map(c => c.rel), ['map.toml', 'notes.yml'])
  let cf = core.configRead(p.id, 'map.toml'); assert.equal(cf.fields[0].max, 64)
  cf = await core.configSave(p.id, 'map.toml', { changes: { [cf.fields[0].id]: '16' } })
  assert.equal(fs.readFileSync(path.join(cdir, 'map.toml'), 'utf8'), '[client]\n\t#Range: 1 ~ 64\n\tzoom = 16\n')
  assert.equal(cf.fields[0].orig, '8', 'original remembered')
  await assert.rejects(core.configSave(p.id, 'map.toml', { changes: { [cf.fields[0].id]: '999' } }), /1 to 64/)
  assert.equal(core.configRead(p.id, 'notes.yml').text, 'a: 1\n')
  assert.equal(core.configSearch(p.id, 'zoom')[0].key, 'zoom')
  assert.throws(() => core.configRead(p.id, '../profile.json'))

  // Singleplayer world → server: copied, old server world backed up, host player moved to playerdata/<uuid>.dat, friends kept.
  {
    const zlib = require('zlib'), nbtStr = s => { const b = Buffer.from(s), l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]) }
    const tag = (t, name, pl) => Buffer.concat([Buffer.from([t]), nbtStr(name), pl]), comp = (...t) => Buffer.concat([...t, Buffer.from([0])])
    const playerNbt = comp(tag(8, 'id', nbtStr('minecraft:diamond')))
    const w = path.join(p.target, 'saves', 'Our world'); fs.mkdirSync(path.join(w, 'playerdata'), { recursive: true })
    fs.writeFileSync(path.join(w, 'level.dat'), zlib.gzipSync(Buffer.concat([Buffer.from([10]), nbtStr(''), comp(tag(10, 'Data', comp(tag(10, 'Player', playerNbt))))])))
    fs.writeFileSync(path.join(w, 'playerdata', 'friend.dat'), 'friend'); fs.writeFileSync(path.join(w, 'session.lock'), 'x')
    fs.writeFileSync(path.join(tmp, 'accounts.json'), JSON.stringify([{ uuid: '0123456789abcdef0123456789abcdef', name: 'Host', refresh: 'r', token: 't' }]))
    const sw = path.join(core.serverDir(p.id), 'world'); fs.mkdirSync(sw, { recursive: true }); fs.writeFileSync(path.join(sw, 'level.dat'), 'old')
    const r = await core.worldToServer(p.id, 'Our world')
    assert(r.backup && r.host === 'Host' && !r.warn, JSON.stringify(r))
    assert.equal(fs.readFileSync(path.join(sw, 'playerdata', 'friend.dat'), 'utf8'), 'friend')
    assert(!fs.existsSync(path.join(sw, 'session.lock')))
    assert.deepEqual(zlib.gunzipSync(fs.readFileSync(path.join(sw, 'playerdata', '01234567-89ab-cdef-0123-456789abcdef.dat'))), Buffer.concat([Buffer.from([10, 0, 0]), playerNbt]))
    assert(fs.existsSync(path.join(w, 'level.dat')), 'singleplayer copy untouched')
    await assert.rejects(core.worldToServer(p.id, '../x'), /Unsafe path/)
  }

  // Share codes carry version locks: a mod pinned by the owner arrives pinned.
  {
    await core.updateMod(p.id, 'bb', { pinned: true }); await core.updateMod(p.id, 'aa', { pinned: false })
    const code = await core.exportCode(p.id), { profile: got } = await core.importCode(code, 'Friend copy')
    assert(got.mods.find(m => m.id === 'bb').pinned && !got.mods.find(m => m.id === 'aa').pinned, 'pins came along: ' + JSON.stringify(got.mods.map(m => [m.id, m.pinned])))
  }

  // Player history saved by a server run shows in Players with play time.
  const sdir = core.serverDir(p.id)
  fs.writeFileSync(path.join(sdir, 'mm-players.json'), JSON.stringify({ Steve: { first: 1, last: 2, secs: 3600, joins: 2 } }))
  assert.equal(core.serverPlayers(p.id).history.Steve.secs, 3600)
  // Skin editor: only Minecraft's texture server is fetched; its PNG is checked before anything is sent.
  await assert.rejects(core.skinPng('https://example.com/x.png'), /Not a Minecraft skin/)
  await assert.rejects(core.skinByName('bad name!'), /Not a Minecraft name/)
  // Prism player name for the skin editor: from a portable Prism's accounts.json (name only).
  const pz = path.join(tmp, 'prism'); fs.mkdirSync(pz); fs.writeFileSync(path.join(pz, 'prismlauncher'), ''); fs.writeFileSync(path.join(pz, 'portable.txt'), '')
  fs.writeFileSync(path.join(pz, 'accounts.json'), JSON.stringify({ formatVersion: 3, accounts: [{ profile: { name: 'Alex' } }, { active: true, profile: { name: 'Steve' } }] }))
  await core.setSettings({ launcher: 'prism', prismPath: path.join(pz, 'prismlauncher') }); assert.equal(await core.launcherPlayer(), 'Steve')
  await core.setSettings({ launcher: 'official' }); assert.equal(await core.launcherPlayer(), null)
  await assert.rejects(core.skinSet('u', { png: Buffer.from('not a png').toString('base64') }, 'classic'), /64×64/)
  console.log('extras ok')
})().catch(e => { console.error(e); process.exit(1) })
