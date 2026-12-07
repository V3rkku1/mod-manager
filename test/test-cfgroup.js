// CurseForge mods in groups: the group entry carries the file, and a member without a CurseForge API key downloads it from
// CurseForge's public file server. A file downloaded on the CurseForge site becomes that CurseForge mod. Offline (stubbed).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const gists = {}, users = { 'tok-a': 'alice', 'tok-b': 'bob' }, cdn = []
let n = 0
global.fetch = async (url, init = {}) => {
  const res = (x, status = 200) => new Response(JSON.stringify(x), { status }), u = new URL(url)
  if (u.host === 'mediafilez.forgecdn.net') { cdn.push(u.pathname); return new Response(new Uint8Array([80, 75, 3, 4, 1])) }
  if (u.host === 'api.modrinth.com') return res({})
  if (u.host !== 'api.github.com') throw new Error('offline: ' + url)
  const me = users[(init.headers?.authorization || '').replace('Bearer ', '')], p = u.pathname; let m
  if (p === '/user') return res({ login: me })
  if ((m = p.match(/^\/users\/([^/]+)\/gists$/))) return res(Object.values(gists).filter(g => g.owner.login === m[1]))
  if ((m = p.match(/^\/users\/([^/]+)$/))) return res({ login: m[1] })
  const files = () => Object.fromEntries(Object.entries(JSON.parse(init.body).files).map(([k, v]) => [k, { content: v.content }]))
  if (p === '/gists' && init.method === 'POST') { const g = { id: `g${++n}`, owner: { login: me }, files: files() }; gists[g.id] = g; return res(g, 201) }
  if ((m = p.match(/^\/gists\/(\w+)$/))) { const g = gists[m[1]]; if (!g) return res({}, 404); if (init.method === 'PATCH') g.files = files(); return res(g) }
  return res({}, 404)
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-')), A = require('../core')(path.join(tmp, 'a', 'profiles')), B = require('../core')(path.join(tmp, 'b', 'profiles'))
;(async () => {
  await A.setSettings({ githubToken: 'tok-a' }); await B.setSettings({ githubToken: 'tok-b' })
  await A.friendAdd('bob'); await B.friendAdd('alice')
  const pa = await A.createProfile({ name: 'G', type: 'modrinth', mc: { version: '1.20.1', loader: 'forge' } })
  // Alice downloaded em4c on the CurseForge site: link .../mods/123456/files/5432001/download
  const jar = path.join(tmp, 'em4c-1.0.jar'); fs.writeFileSync(jar, 'jar')
  await A.addLocal(pa.id, [jar]); const p1 = await A.cfAdopt(pa.id, jar, '123456', '5432001')
  assert(p1.mods.some(m => m.id === '123456' && m.src === 'curseforge' && m.vid === '5432001'), 'site download kept as the CurseForge mod')
  const gid = (await A.groupCreate(pa.id)).profile.shared.id; await A.groupInvite(pa.id, 'bob')
  const pb = (await B.groupJoin('alice', gid)).profile
  assert.deepEqual(cdn, ['/files/5432/1/em4c-1.0.jar'], 'bob (no API key) downloaded from the CurseForge file server')
  const bm = B.listProfiles().find(p => p.id === pb.id).mods.find(m => m.id === '123456')
  assert(bm && bm.src === 'curseforge' && bm.files[0] === 'mods/em4c-1.0.jar', 'bob has the CurseForge mod')
  assert.deepEqual((await B.groupCheck(pb.id)).diff, { missing: [], version: [], onlyHere: [] }, 'no mismatch')
  console.log('curseforge groups ok')
})().catch(e => { console.error(e); process.exit(1) })
