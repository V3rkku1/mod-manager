// Group with a Modrinth modpack whose jar is not on Modrinth: friends get it by installing the same pack version.
// Offline: fake GitHub gists + fake Modrinth.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-grp-'))
const { zipSync, strToU8 } = require('fflate')
const pack = v => zipSync({ 'modrinth.index.json': strToU8(JSON.stringify({ formatVersion: 1, game: 'minecraft', versionId: v, name: 'Tiny', files: [], dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' } })),
  [`overrides/mods/custom-${v}.jar`]: strToU8('jar ' + v), 'overrides/config/tiny.toml': strToU8(`v = "${v}"\n`) })
const ver = v => ({ id: `ver${v}`, project_id: 'PaCkId01', version_number: v, version_type: 'release', date_published: `2026-0${v}-01T00:00:00Z`, game_versions: ['1.20.1'], loaders: ['fabric'],
  files: [{ primary: true, filename: `tiny-${v}.mrpack`, url: `https://cdn.modrinth.com/data/PaCkId01/versions/ver${v}/tiny-${v}.mrpack` }] })
const modrinth = async url => {
  const r = x => new Response(JSON.stringify(x)), p = new URL(url).pathname
  if (p === '/v2/project/PaCkId01') return r({ id: 'PaCkId01', title: 'Tiny', project_type: 'modpack', gallery: [] })
  if (p === '/v2/project/PaCkId01/version') return r([ver(2), ver(1)])
  let m; if ((m = p.match(/^\/v2\/version\/ver(\d)$/))) return r(ver(m[1]))
  if ((m = p.match(/tiny-(\d)\.mrpack$/))) return new Response(pack(m[1]))
  if (p === '/v2/version_files') return r({})
  if (p === '/v2/projects') return r([])
  return new Response('{}', { status: 404 })
}
const gists = {}, users = { 'tok-a': 'alice', 'tok-b': 'bob', 'tok-c': 'carol' }
let n = 0
global.fetch = async (url, init = {}) => {
  if (url.includes('modrinth.com')) return modrinth(url)
  if (!url.startsWith('https://api.github.com')) return new Response('{}', { status: 404 })
  const me = users[(init.headers?.authorization || '').replace('Bearer ', '')], p = new URL(url).pathname, res = (x, status = 200) => new Response(JSON.stringify(x), { status })
  if (p === '/user') return res({ login: me })
  let m
  if ((m = p.match(/^\/users\/([^/]+)\/gists$/))) return res(Object.values(gists).filter(g => g.owner.login === m[1]))
  if ((m = p.match(/^\/users\/([^/]+)$/))) return Object.values(users).includes(m[1]) ? res({ login: m[1] }) : res({}, 404)
  const files = () => Object.fromEntries(Object.entries(JSON.parse(init.body).files).map(([k, v]) => [k, { content: v.content }]))
  if (p === '/gists' && init.method === 'POST') { const g = { id: `g${++n}`, owner: { login: me }, files: files() }; gists[g.id] = g; return res(g, 201) }
  if ((m = p.match(/^\/gists\/(\w+)\/comments$/))) { // a member's mailbox
    const g = gists[m[1]]; if (!g) return res({}, 404)
    if (init.method === 'POST') { (g.cm ||= []).push({ id: ++n, body: JSON.parse(init.body).body, user: { login: me }, created_at: new Date().toISOString() }); return res({}, 201) }
    return res(g.cm || [])
  }
  if ((m = p.match(/^\/gists\/(\w+)$/))) {
    const g = gists[m[1]]; if (!g) return res({}, 404)
    if (!init.method) return res({ ...g, comments: (g.cm || []).length })
    if (init.method === 'PATCH') { assert.strictEqual(g.owner.login, me, 'only the owner writes a gist'); g.files = files() }
    return res(g)
  }
  return res({}, 404)
}
const A = require('../core')(path.join(tmp, 'a', 'profiles'), { emit: () => {} }), B = require('../core')(path.join(tmp, 'b', 'profiles'), { emit: () => {} })
const until = async f => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 50)); assert(f(), 'timed out') }
const files = c => c.listProfiles()[0].mods.flatMap(m => m.files).sort()
;(async () => {
  await A.setSettings({ githubToken: 'tok-a' }); await B.setSettings({ githubToken: 'tok-b' })
  await A.presenceTick(); await B.presenceTick()
  const pa = (await A.installModpack('PaCkId01', 'Tiny', 'ver1')).profile
  await until(() => A.listProfiles()[0].mods.length)
  assert.deepStrictEqual(files(A), ['config/tiny.toml', 'mods/custom-1.jar'])
  const gid = (await A.groupCreate(pa.id)).profile.shared.id; await A.groupInvite(pa.id, 'bob')
  const pb = (await B.groupJoin('alice', gid)).profile
  assert.deepStrictEqual(files(B), ['config/tiny.toml', 'mods/custom-1.jar'], 'bob got the non-Modrinth jar and configs from the pack')
  assert.strictEqual(B.getProfile(pb.id).modpack.vid, 'ver1')
  const d = await B.groupCheck(pb.id); assert.deepStrictEqual([d.diff.missing, d.diff.onlyHere], [[], []], 'nothing missing, nothing flagged local')
  // Alice updates the pack: Bob follows on his next sync.
  await A.updateModpack(pa.id, 'ver2'); await A.groupSync(pa.id); await B.groupSync(pb.id)
  assert.deepStrictEqual(files(B), ['config/tiny.toml', 'mods/custom-2.jar'], 'bob follows the pack update')
  await A.groupSync(pa.id); assert.deepStrictEqual(files(A), ['config/tiny.toml', 'mods/custom-2.jar'], 'alice unchanged')
  console.log('group modpack ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
