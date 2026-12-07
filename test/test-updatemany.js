// Update all: mods update in parallel, keep their place, flags and notes; a failed one keeps its old version. Offline (stubbed Modrinth).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
let ver = 1, live = 0, peak = 0
const proj = id => ({ id, title: id.toUpperCase(), project_type: 'mod', icon_url: null })
const version = id => ({ id: `${id}-v${ver}`, version_number: String(ver), dependencies: [], files: [{ primary: true, filename: `${id}-${ver}.jar`, url: `https://cdn.modrinth.com/${id}/${ver}`, hashes: {} }] })
global.fetch = async u => {
  u = String(u)
  const m = u.match(/\/v2\/project\/(\w+)(\/version)?/)
  if (m && m[2]) { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 30)); live--; return Response.json(m[1] === 'bad' && ver > 1 ? [] : [version(m[1])]) }
  if (m) return Response.json(proj(m[1]))
  if (u.includes('cdn.modrinth.com')) return new Response(`jar ${u}`)
  return Response.json({})
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'um')), core = require('../core')(path.join(tmp, 'p'), { emit: () => {} })
;(async () => {
  let p = await core.createProfile({ name: 'U', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  for (const id of ['aa', 'bad', 'cc', 'dd']) p = await core.install(p.id, 'modrinth', id)
  await core.setDisabled(p.id, 'cc', true)
  ver = 2
  const r = await core.updateMany(p.id, ['aa', 'bad', 'cc', 'dd'])
  assert.deepEqual(r.failedIds, ['bad'])
  assert.deepEqual(r.profile.mods.map(m => [m.id, m.version]), [['aa', '2'], ['bad', '1'], ['cc', '2'], ['dd', '2']], 'order kept, failed one stays at v1')
  assert(r.profile.mods.find(m => m.id === 'cc').disabled, 'switched-off mod stays off')
  const bad = r.profile.mods.find(m => m.id === 'bad'), f = path.join(tmp, 'p', p.id, 'files', bad.stage, bad.files[0])
  assert.equal(fs.readFileSync(f, 'utf8'), 'jar https://cdn.modrinth.com/bad/1', 'old file back')
  assert(peak > 1, 'ran in parallel')
  console.log('update many ok')
})().catch(e => { console.error(e); process.exit(1) })
