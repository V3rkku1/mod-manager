// Steam games, signed in: the profile follows the account's subscriptions. Offline (stubbed Steam).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
global.fetch = async (u, i = {}) => {
  const b = new URLSearchParams(i.body), n = +b.get('itemcount')
  return Response.json({ response: { publishedfiledetails: Array.from({ length: n }, (_, k) => ({ result: 1, publishedfileid: b.get(`publishedfileids[${k}]`), consumer_app_id: 4000, title: `Addon ${b.get(`publishedfileids[${k}]`)}`, time_updated: 1700000000 })) } })
}
let subs = ['1', '2', '3'], signedIn = true
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss'))
const core = require('../core')(path.join(tmp, 'p'), { emit: () => {}, steamWeb: { call: async () => {}, subscriptions: async () => signedIn ? subs : null } })
;(async () => {
  const p = await core.createProfile({ name: 'GMod', type: 'steam', game: '4000', gameName: "Garry's Mod" })
  let r = await core.steamSync(p.id)
  assert.deepEqual(r.added.sort(), ['Addon 1', 'Addon 2', 'Addon 3'])
  // unsubscribed in Steam (and not added just now) -> dropped; new subscription -> added
  const pf = path.join(tmp, 'p', p.id, 'profile.json'), j = JSON.parse(fs.readFileSync(pf)); j.mods.forEach(m => m.added = 1); fs.writeFileSync(pf, JSON.stringify(j))
  subs = ['1', '3', '4']; r = await core.steamSync(p.id)
  assert.deepEqual([r.added, r.removed], [['Addon 4'], ['Addon 2']])
  assert.deepEqual(r.profile.mods.map(m => m.id).sort(), ['1', '3', '4'])
  signedIn = false; assert.equal(await core.steamSync(p.id), null)
  // Steam hiccup (empty or mostly-empty list, e.g. an expired sign-in page): nothing is dropped.
  signedIn = true; subs = Array.from({ length: 10 }, (_, k) => String(k + 1)); r = await core.steamSync(p.id)
  const q = JSON.parse(fs.readFileSync(pf)); q.mods.forEach(m => m.added = 1); fs.writeFileSync(pf, JSON.stringify(q))
  subs = []; r = await core.steamSync(p.id); assert.equal(r.removed.length, 0, 'empty list drops nothing'); assert.equal(r.profile.mods.length, 10)
  subs = ['1', '2']; r = await core.steamSync(p.id); assert.equal(r.removed.length, 0, '8 of 10 gone at once: kept')
  subs = Array.from({ length: 9 }, (_, k) => String(k + 1)); r = await core.steamSync(p.id); assert.deepEqual(r.removed, ['Addon 10'], 'one real unsubscribe still follows Steam')
  assert(core.snapshots(p.id).some(s => /Steam subscriptions/.test(s.reason)), 'History snapshot before dropping')
  console.log('steamsync ok')
})().catch(e => { console.error(e); process.exit(1) })
