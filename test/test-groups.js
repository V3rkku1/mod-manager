// Shared groups + friends between two users, against an in-memory fake of the GitHub gist API (mods come from Modrinth).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-grp-'))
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
const ids = c => c.listProfiles()[0].mods.map(m => m.id).sort()
;(async () => {
  await A.setSettings({ githubToken: 'tok-a' }); await B.setSettings({ githubToken: 'tok-b' })
  await A.presenceTick(); await B.presenceTick() // both apps signed in once (their status gist is the mailbox)
  // Alice adds Bob: Bob sees a request without typing her name, and accepting it makes them friends.
  await A.friendAdd('bob'); await new Promise(r => setTimeout(r, 50))
  assert.deepStrictEqual((await B.friends(true)).requests, ['alice'], 'request arrived')
  assert.strictEqual(await B.friendAdd('alice'), 'alice')
  assert.deepStrictEqual((await B.friends(true)).requests, [], 'accepted')
  await assert.rejects(A.friendAdd('nobody-here'))
  let pa = await A.createProfile({ name: 'Our pack', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  await A.install(pa.id, 'modrinth', 'AANobbMI') // Sodium
  const gid = (await A.groupCreate(pa.id)).profile.shared.id
  await A.groupInvite(pa.id, 'bob')
  const fb = await B.friends(true)
  assert.deepStrictEqual(fb.invites.map(i => [i.from, i.group]), [['alice', gid]], 'bob sees the invite')
  assert(fb.friends[0].online && fb.friends[0].mutual, 'alice online, added bob back')
  { // Alice's app closed mid-game: her stale gist still lists the game, but she shows offline, not playing.
    const g = Object.values(gists).find(g => g.owner.login === 'alice'), [k] = Object.keys(g.files), old = g.files[k].content
    g.files[k] = { content: JSON.stringify({ ...JSON.parse(old), t: Date.now() - 3600e3, playing: ['Our pack'] }) }
    const f = (await B.friends(true)).friends[0]; assert(!f.online && f.playing === '', 'stale playing hidden')
    g.files[k] = { content: old }; await B.friends(true)
  }
  const pb = (await B.groupJoin('alice', gid)).profile
  assert.deepStrictEqual(ids(B), ['AANobbMI'], 'bob got the pack')
  assert.strictEqual((await B.friends()).invites.length, 0, 'invite gone after joining')
  // Bob adds Lithium and switches Sodium off; Alice gets both.
  await B.install(pb.id, 'modrinth', 'gvQqBUqZ'); await B.setDisabled(pb.id, 'AANobbMI', true)
  await B.groupSync(pb.id)
  const ra = await A.groupSync(pa.id)
  assert.deepStrictEqual(ids(A), ['AANobbMI', 'gvQqBUqZ'])
  assert(A.listProfiles()[0].mods.find(m => m.id === 'AANobbMI').disabled, 'disable synced')
  assert(ra.changes.length >= 2 && ra.changes.every(c => c.by === 'bob'), 'changes credited to bob')
  const log = A.listProfiles()[0].shared.log.map(l => `${l.by} ${l.text}`)
  assert(log.includes('bob added Lithium') && log.includes('bob joined') && log.includes('alice invited bob'), 'activity feed: ' + log)
  assert.deepStrictEqual(A.listProfiles()[0].shared.joined, ['bob'], 'bob joined')
  // Version locks sync: Bob pins Lithium, Alice gets the pin (and the feed says so); Alice unpins it, Bob's goes too.
  await B.updateMod(pb.id, 'gvQqBUqZ', { pinned: true }); await B.groupSync(pb.id); await A.groupSync(pa.id)
  assert(A.listProfiles()[0].mods.find(m => m.id === 'gvQqBUqZ').pinned, 'pin synced')
  assert(A.listProfiles()[0].shared.log.some(l => l.by === 'bob' && l.text === 'pinned Lithium'), 'feed: bob pinned Lithium')
  await A.updateMod(pa.id, 'gvQqBUqZ', { pinned: false }); await A.groupSync(pa.id); await B.groupSync(pb.id)
  assert(!B.listProfiles()[0].mods.find(m => m.id === 'gvQqBUqZ').pinned, 'unpin synced')
  // Alice removes Bob's mod (anyone edits everything); Bob loses it.
  await A.uninstall(pa.id, 'gvQqBUqZ'); await A.groupSync(pa.id); await B.groupSync(pb.id)
  assert.deepStrictEqual(ids(B), ['AANobbMI'], 'removal synced')
  // Nothing changed: a sync writes nothing.
  const before = JSON.stringify(gists); await A.groupSync(pa.id); assert.strictEqual(JSON.stringify(gists), before, 'idle sync is read-only')
  // Play, the 30 s tick and Sync now: calls while a sync still waits in the queue share that one run.
  const s1 = A.groupSync(pa.id), s2 = A.groupSync(pa.id), s3 = A.groupSync(pa.id)
  assert(s1 === s2 && s2 === s3, 'queued syncs share one run'); await s1
  assert(A.groupSync(pa.id) !== s1, 'a later call runs again'); await A.groupSync(pa.id)
  // A jar Alice added as a file (here: Lithium's own jar) is found on Modrinth by its hash, so Bob gets it too (no mismatch).
  const lith = path.join(tmp, 'my-lithium.jar'); await A.install(pa.id, 'modrinth', 'gvQqBUqZ')
  const la = A.listProfiles()[0], lm = la.mods.find(m => m.id === 'gvQqBUqZ')
  fs.copyFileSync(path.join(tmp, 'a', 'profiles', pa.id, 'files', lm.stage, lm.files[0]), lith)
  await A.uninstall(pa.id, 'gvQqBUqZ'); await A.groupSync(pa.id); await B.groupSync(pb.id)
  await A.addLocal(pa.id, [lith]); await A.groupSync(pa.id); await B.groupSync(pb.id)
  assert(A.listProfiles()[0].mods.some(m => m.id === 'gvQqBUqZ' && m.src === 'modrinth'), 'local jar became the Modrinth mod')
  assert.deepStrictEqual(ids(B), ['AANobbMI', 'gvQqBUqZ'], 'friend got the mod added as a file')
  // Check: nothing differs. Re-sync: every mod downloaded again, still the same list, still nothing differs.
  assert.deepStrictEqual((await B.groupCheck(pb.id)).diff, { missing: [], version: [], onlyHere: [] })
  await B.updateMod(pb.id, 'gvQqBUqZ', { pinned: true }); await B.groupSync(pb.id); await A.groupSync(pa.id)
  const rs = await B.groupResync(pb.id)
  assert.deepStrictEqual(rs.diff, { missing: [], version: [], onlyHere: [] }); assert.deepStrictEqual(ids(B), ['AANobbMI', 'gvQqBUqZ'])
  assert(B.listProfiles()[0].mods.find(m => m.id === 'gvQqBUqZ').pinned, 're-sync keeps the pin'); await A.groupSync(pa.id)
  assert(A.listProfiles()[0].mods.find(m => m.id === 'gvQqBUqZ').pinned, 're-sync does not unpin it for the group')
  assert.deepStrictEqual(ids(A), ['AANobbMI', 'gvQqBUqZ'], 're-sync on one PC removes nothing from the group')
  // Carol never added Alice: Alice's invite still reaches her (mailbox), and she can join.
  const C = require('../core')(path.join(tmp, 'c', 'profiles')); await C.setSettings({ githubToken: 'tok-c', presence: false }); await C.presenceTick()
  await A.groupInvite(pa.id, 'carol')
  const ci = (await C.friends(true)).invites
  assert.deepStrictEqual(ci.map(i => [i.from, i.group]), [['alice', gid]], 'invite reached a non-friend with status sharing off')
  assert.deepStrictEqual((await C.friends(true)).requests, [], 'an invite is not a friend request')
  const pc = (await C.groupJoin('alice', gid)).profile
  assert.deepStrictEqual(C.listProfiles().find(p => p.id === pc.id).mods.map(m => m.id).sort(), ids(A), 'carol got the pack')
  // Alice removes Bob from the group: his profile stays, unshared.
  await A.groupKick(pa.id, 'bob'); const rb = await B.groupSync(pb.id)
  assert(rb.left && !B.listProfiles()[0].shared && ids(B).length === 2, 'kicked: profile kept, no longer shared')
  console.log('ok groups')
})().catch(e => { console.error(e); process.exit(1) })
