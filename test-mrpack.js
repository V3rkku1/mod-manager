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
const pack = (version, names, cfg) => zipSync({
  'modrinth.index.json': strToU8(JSON.stringify({ formatVersion: 1, game: 'minecraft', name: 'Friends', versionId: version,
    dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.0' },
    files: names.map(n => ({ path: `mods/${n}`, hashes: { sha1: sha(jar(n)) }, downloads: [`https://cdn.modrinth.com/${n}`], fileSize: 1 })) })),
  'overrides/config/a.txt': strToU8(cfg),
})
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrp'))
const core = require('./core')(path.join(tmp, 'profiles'), { emit: () => {} })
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

  // Modrinth modpack tab: search any version, install newest release as a new instance.
  const mrp = pack('9', ['m.jar'], 'v9'), seen = []
  global.fetch = async url => {
    url = String(url); seen.push(url)
    if (url.includes('/search?')) return Response.json({ hits: [{ project_id: 'PACKID01', title: 'Pack', icon_url: 'https://x/i.png', description: 'd' }] })
    if (url.endsWith('/project/PACKID01/version')) return Response.json([{ version_type: 'beta', files: [] }, { id: 'V1', version_number: '9', version_type: 'release', files: [{ primary: true, url: 'https://cdn.modrinth.com/p.mrpack', filename: 'p.mrpack' }] }])
    if (url.endsWith('/p.mrpack')) return new Response(mrp)
    if (url.endsWith('/version_files')) return Response.json({})
    if (url.endsWith('/m.jar')) return new Response(jar('m.jar'))
    throw new Error(`unexpected ${url}`)
  }
  assert.deepEqual(await core.modpacks(''), [{ id: 'PACKID01', name: 'Pack', icon: 'https://x/i.png', desc: 'd' }])
  assert(!seen[0].includes('versions%3A'), 'no Minecraft version filter')
  const mp = (await core.installModpack('PACKID01', '')).profile
  assert.equal(mp.name, 'Friends'); assert.deepEqual(mp.mc, { version: '1.21.1', loader: 'fabric', loaderVersion: '0.16.0' })
  assert.deepEqual(mp.mods.map(m => m.name).sort(), ['Friends configs', 'm'])
  assert.equal(await core.modpackUpdate(mp.id), null, 'up to date')
  // Newer pack version on Modrinth: found, then installed in place (m kept, n added).
  const mrp2 = pack('10', ['m.jar', 'n.jar'], 'v10'), f0 = global.fetch
  global.fetch = async url => String(url).endsWith('/project/PACKID01/version') ? Response.json([{ id: 'V2', version_number: '10', version_type: 'release', files: [{ url: 'https://cdn.modrinth.com/p2.mrpack', filename: 'p2.mrpack' }] }])
    : String(url).endsWith('/p2.mrpack') ? new Response(mrp2) : String(url).endsWith('/n.jar') ? new Response(jar('n.jar')) : f0(url)
  assert.deepEqual(await core.modpackUpdate(mp.id), { version: '10', vid: 'V2' })
  const up = await core.updateModpack(mp.id)
  assert.deepEqual(up.mods.map(m => m.name).sort(), ['Friends configs', 'm', 'n'])
  assert.equal(up.modpack.vid, 'V2'); assert.equal(await core.modpackUpdate(mp.id), null)

  // Failed import leaves no half-made profile.
  global.fetch = async () => { throw new TypeError('offline') }
  const n = (await core.listProfiles()).length
  fs.writeFileSync(f1, pack('3', ['z.jar'], 'v3'))
  await assert.rejects(core.importInstance(f1, ''))
  assert.equal((await core.listProfiles()).length, n, 'no empty profile left')
  console.log('mrpack ok')
  process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
