// .mrpack import + update by drop: unchanged mods not downloaded again, changed ones replaced, dropped ones removed, stalls retried. Offline (stubbed fetch).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto')
const { zipSync, strToU8 } = require('fflate')
const sha = d => crypto.createHash('sha1').update(d).digest('hex')
const jar = n => Buffer.from(`jar ${n}`)
const got = []
let stallOnce = true, badOnce = true
global.fetch = async (url, init = {}) => {
  url = String(url)
  if (url.endsWith('/version_files')) return Response.json({}) // all mods treated as local
  if (url.includes('/projects?')) return Response.json([])
  const n = url.match(/cdn\.modrinth\.com\/(.+)$/)?.[1]
  if (!n) throw new Error(`unexpected ${url}`)
  got.push(n)
  if (n === 'slow.jar' && stallOnce) { stallOnce = false; return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason))) }
  if (n === 'c.jar' && badOnce) { badOnce = false; return new Response('truncated') } // wrong hash -> fetched again
  return new Response(jar(n))
}
const pack = (version, names, cfg, mc = '1.21.1') => zipSync({
  'modrinth.index.json': strToU8(JSON.stringify({ formatVersion: 1, game: 'minecraft', name: 'Friends', versionId: version,
    dependencies: { minecraft: mc, 'fabric-loader': '0.16.0' },
    files: names.map(n => ({ path: `mods/${n}`, hashes: { sha1: sha(jar(n)) }, downloads: [`https://cdn.modrinth.com/${n}`], fileSize: 1 })) })),
  'overrides/config/a.txt': strToU8(cfg),
})
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrp'))
const events = [], core = require('../core')(path.join(tmp, 'profiles'), { emit: (e, d) => events.push([e, d]) })
// Modpack installs finish in the background: wait for the profile's 'profile' (done) or 'profileGone' (failed/cancelled) event.
const finished = id => new Promise(r => { const t = setInterval(() => { const ev = events.find(([e, d]) => (e === 'profile' || e === 'profileGone') && d.id === id); if (ev) clearInterval(t), r(ev) }, 5) })
const t0 = setTimeout; global.setTimeout = (f, ms, ...a) => t0(f, ms === 30e3 ? 50 : ms, ...a) // speed up stall timeout
;(async () => {
  const f1 = path.join(tmp, 'pack.mrpack'); fs.writeFileSync(f1, pack('1', ['a.jar', 'b.jar', 'slow.jar'], 'v1'))
  let { profile: p } = await core.importInstance(f1, '')
  assert.deepEqual(p.mods.map(m => m.name).sort(), ['Friends configs', 'a', 'b', 'slow'])
  assert.equal(got.filter(n => n === 'slow.jar').length, 2, 'stalled download retried')

  // User adds own mod; friend's v2: b changed, slow dropped, c new. Same filename.
  p = await core.addLocal(p.id, [(fs.writeFileSync(path.join(tmp, 'mine.jar'), 'mine'), path.join(tmp, 'mine.jar'))])
  p = await core.setDisabled(p.id, 'local:a.jar', true)
  got.length = 0
  fs.writeFileSync(f1, pack('2', ['a.jar', 'b2.jar', 'c.jar'], 'v2'))
  p = await core.addLocal(p.id, [f1])
  assert.deepEqual(got.sort(), ['b2.jar', 'c.jar', 'c.jar'], 'only new files downloaded (c twice: bad hash)')
  assert(p.mods.find(m => m.name === 'a').disabled, 'disabled mod stays off')
  assert.deepEqual([p.packUpdate.added.sort(), p.packUpdate.removed.sort(), p.packUpdate.kept], [['b2', 'c'], ['b', 'slow'], 1])
  assert.deepEqual(p.mods.map(m => m.name).sort(), ['Friends configs', 'a', 'b2', 'c', 'mine.jar'])
  const cfg = p.mods.find(m => m.name === 'Friends configs')
  assert.equal(fs.readFileSync(path.join(tmp, 'profiles', p.id, 'files', cfg.stage, 'config/a.txt'), 'utf8'), 'v2')
  for (const m of p.mods) for (const f of m.files) assert(fs.existsSync(path.join(tmp, 'profiles', p.id, 'files', m.stage || '', f)), `${m.name} file present`)

  // Modrinth modpack tab: search (filters optional), install newest release as a new instance.
  const ver = (id, n, type, date, file, mc = '1.21.1') => ({ id, version_number: n, version_type: type, date_published: date, game_versions: [mc], loaders: ['fabric'], changelog: `notes ${n}`,
    files: [{ primary: true, url: `https://cdn.modrinth.com/${file}`, filename: file }] })
  let vers = [ver('B0', '9b', 'beta', '2026-01-02', 'b.mrpack'), ver('V1', '9', 'release', '2026-01-01', 'p.mrpack')]
  const files = { 'p.mrpack': pack('9', ['m.jar'], 'v9'), 'p2.mrpack': pack('10', ['m.jar', 'n.jar'], 'v10', '1.21.4') }, seen = []
  global.fetch = async url => {
    url = String(url); seen.push(url)
    if (url.includes('/search?')) return Response.json({ hits: [{ project_id: 'PACKID01', title: 'Pack', icon_url: 'https://x/i.png', description: 'd', downloads: 5, versions: ['1.20.1', '1.21.1'], categories: ['fabric', 'adventure'] }] })
    if (url.endsWith('/project/PACKID01/version')) return Response.json(vers)
    if (url.endsWith('/project/PACKID01')) return Response.json({ title: 'Friends', icon_url: 'https://cdn.modrinth.com/icon.png', gallery: [{ url: 'https://cdn.modrinth.com/a.png' }, { url: 'https://cdn.modrinth.com/f.png', featured: true }] })
    const v = url.match(/\/version\/(\w+)$/); if (v) return Response.json(vers.find(x => x.id === v[1]))
    if (url.endsWith('/version_files')) return Response.json({})
    const f = url.match(/cdn\.modrinth\.com\/(.+)$/)?.[1]
    if (files[f]) return new Response(files[f])
    if (/^[mn]\.jar$/.test(f)) return new Response(jar(f))
    throw new Error(`unexpected ${url}`)
  }
  assert.deepEqual(await core.modpacks(''), [{ id: 'PACKID01', name: 'Pack', icon: 'https://x/i.png', desc: 'd', downloads: 5, mc: '1.21.1', loaders: ['fabric'] }])
  assert(!seen[0].includes('versions%3A'), 'no Minecraft version filter')
  await core.modpacks('', { version: '1.20.1', loader: 'fabric' }); assert(seen.at(-1).includes(encodeURIComponent('"versions:1.20.1"')) && seen.at(-1).includes(encodeURIComponent('"categories:fabric"')), 'filters')
  assert.deepEqual((await core.modpackVersions('PACKID01')).map(v => v.vid), ['B0', 'V1'])
  const first = await core.installModpack('PACKID01', '')
  assert(first.downloading && first.profile.icon && !first.profile.mods.length, 'profile made at once, mods still downloading')
  assert.equal((await finished(first.profile.id))[0], 'profile')
  assert(events.some(([e, d]) => e === 'status' && d.pid === first.profile.id && /^Downloading mods \d+\/\d+$/.test(d.text)), 'progress on the Play button')
  const mp = await core.getProfile(first.profile.id)
  assert.equal(mp.modpack.vid, 'V1', 'newest release, not the newer beta')
  assert.deepEqual([mp.icon, mp.banner], ['https://cdn.modrinth.com/icon.png', 'https://cdn.modrinth.com/f.png'], 'pack icon + featured banner')
  assert.equal(mp.name, 'Friends'); assert.deepEqual(mp.mc, { version: '1.21.1', loader: 'fabric', loaderVersion: '0.16.0' })
  assert.deepEqual(mp.mods.map(m => m.name).sort(), ['Friends configs', 'm'])
  assert(mp.mods.find(m => m.name === 'm').pinned && !mp.mods.find(m => m.name === 'Friends configs').pinned, 'pack mods locked to the pack')
  await core.updateMod(mp.id, mp.mods.find(m => m.name === 'm').id, { pinned: false })
  assert.equal(await core.modpackUpdate(mp.id), null, 'beta not offered to a release install')
  vers = [ver('V0', '8', 'release', '2025-12-01', 'p.mrpack'), ...vers.slice(1)]
  assert.equal(await core.modpackUpdate(mp.id), null, 'older version never offered')
  // Newer release on another Minecraft version: offered with changelog, worlds backed up, installed in place (m kept, n added).
  vers.unshift(ver('V2', '10', 'release', '2026-02-01', 'p2.mrpack', '1.21.4'))
  const game = path.join(tmp, 'game'); fs.mkdirSync(path.join(game, 'saves', 'W'), { recursive: true }); fs.writeFileSync(path.join(game, 'saves', 'W', 'level.dat'), 'x')
  await core.updateProfile(mp.id, { target: game })
  assert.deepEqual(await core.modpackUpdate(mp.id), { version: '10', vid: 'V2', mc: '1.21.4', mcNow: '1.21.1', changelog: 'notes 10' })
  const up = await core.updateModpack(mp.id, 'V2')
  assert.deepEqual(up.mods.map(m => m.name).sort(), ['Friends configs', 'm', 'n'])
  assert(up.mods.find(m => m.name === 'n').pinned && !up.mods.find(m => m.name === 'm').pinned, 'new pack mod locked, unpinned stays unpinned')
  assert.equal(up.mc.version, '1.21.4'); assert.equal(up.modpack.vid, 'V2'); assert.equal(await core.modpackUpdate(mp.id), null)
  assert.equal((await core.worldBackups(mp.id)).length, 1, 'world backed up before the Minecraft version changed')

  // Cancelled modpack download: Stop removes the half-made profile.
  const c = (await core.installModpack('PACKID01', 'Cancel me')).profile; core.stop(c.id)
  assert.equal((await finished(c.id))[0], 'profileGone'); assert(!(await core.listProfiles()).some(p => p.id === c.id), 'cancelled profile removed')

  // Failed import leaves no half-made profile.
  global.fetch = async () => { throw new TypeError('offline') }
  const n = (await core.listProfiles()).length
  fs.writeFileSync(f1, pack('3', ['z.jar'], 'v3'))
  await assert.rejects(core.importInstance(f1, ''))
  assert.equal((await core.listProfiles()).length, n, 'no empty profile left')
  console.log('mrpack ok')
  process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
