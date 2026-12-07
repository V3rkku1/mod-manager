// Built-in Syncthing world sync in a shared group: two real Syncthing instances on this PC, device ids exchanged through
// an in-memory fake of the GitHub gist API. Downloads Syncthing once. Run: npm run test:syncthing
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-st-'))
const realFetch = global.fetch, gists = {}, users = { 'tok-a': 'alice', 'tok-b': 'bob', 'tok-c': 'carol' }
let n = 0
global.fetch = async (url, init = {}) => {
  if (!url.startsWith('https://api.github.com')) return realFetch(url, init)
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

const A = require('../core')(path.join(tmp, 'a', 'profiles')), B = require('../core')(path.join(tmp, 'b', 'profiles'))
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s) }
const as = (who, fn) => { process.env.MM_SYNC_NAME = who; return fn() }
process.on('exit', () => { A.syncthingStop(); B.syncthingStop() })
;(async () => {
  await A.setSettings({ githubToken: 'tok-a' }); await B.setSettings({ githubToken: 'tok-b' })
  await A.presenceTick(); await B.presenceTick()
  await A.friendAdd('bob'); await B.friendAdd('alice')
  const pa = await A.createProfile({ name: 'World', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  const gid = (await A.groupCreate(pa.id)).profile.shared.id
  await A.groupInvite(pa.id, 'bob')
  const pb = (await B.groupJoin('alice', gid)).profile
  await assert.rejects(A.syncWithGroup((await A.createProfile({ name: 'Solo', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })).id), /shared group/)
  // Alice turns it on first (Bob hasn't published a device yet), then Bob; then Alice again picks Bob up.
  assert.deepStrictEqual((await A.syncWithGroup(pa.id)).waiting, ['bob'])
  const exe = fs.readdirSync(path.join(tmp, 'a', 'syncthing')).find(v => v.startsWith('v')) // reuse the download
  fs.cpSync(path.join(tmp, 'a', 'syncthing', exe), path.join(tmp, 'b', 'syncthing', exe), { recursive: true })
  assert.deepStrictEqual((await B.syncWithGroup(pb.id)).devices.map(d => d.name), ['alice'])
  await A.groupSync(pa.id); assert.deepStrictEqual((await A.syncWithGroup(pa.id)).devices.map(d => d.name), ['bob'])
  // Alice's world goes up; Bob's pull waits for Syncthing and gets it.
  const wa = path.join(tmp, 'a', 'profiles', pa.id, 'server'), wb = path.join(tmp, 'b', 'profiles', pb.id, 'server')
  put(path.join(wa, 'world', 'level.dat'), 'ALICE'); put(path.join(wa, 'world', 'region', 'r.0.0.mca'), 'R'.repeat(100000))
  assert.equal(await as('alice', () => A.syncNow(pa.id)), 1)
  for (let i = 0; i < 60 && !fs.existsSync(path.join(tmp, 'b', 'profiles', pb.id, 'world-sync', 'meta.json')); i++) await new Promise(r => setTimeout(r, 1000))
  await as('bob', () => B.syncPull(pb.id))
  assert.equal(fs.readFileSync(path.join(wb, 'world', 'level.dat'), 'utf8'), 'ALICE')
  const s = await A.syncStatus(pa.id, true)
  assert.equal(s.syncthing.peers[0].name, 'bob'); assert(s.syncthing.peers[0].connected)
  for (let i = 0; i < 30 && await A.syncthingState() === 'sending'; i++) await new Promise(r => setTimeout(r, 1000))
  assert.equal(await A.syncthingState(), null, 'Bob has everything: nothing left to send')
  // Turning it off stops sharing that folder.
  await A.setSyncDir(pa.id, null); assert.equal((await A.syncStatus(pa.id)).syncthing, null)
  console.log('syncthing ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
