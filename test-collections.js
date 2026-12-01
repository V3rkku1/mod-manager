// Collections tab core: list, items (names from your mods or Steam), tick in/out. Offline (stubbed Steam).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
global.fetch = async (u, i = {}) => { const b = new URLSearchParams(i.body), n = +b.get('itemcount')
  return Response.json({ response: { publishedfiledetails: Array.from({ length: n }, (_, k) => ({ result: 1, publishedfileid: b.get(`publishedfileids[${k}]`), consumer_app_id: 4000, title: `Steam ${b.get(`publishedfileids[${k}]`)}`, time_updated: 1 })) } }) }
const calls = [], items = { 900: ['1', '7'] }
const core = require('./core')(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'co')), 'p'), { emit: () => {}, steamWeb: {
  call: async () => {}, collections: async () => [{ id: '900', title: 'Horror pack' }], collectionItems: async id => items[id],
  collectionSet: async (id, child, on) => calls.push(`${on ? 'add' : 'remove'} ${child} ${id}`) } })
;(async () => {
  let p = await core.createProfile({ name: 'GMod', type: 'steam', game: '4000', gameName: "Garry's Mod" })
  p = await core.install(p.id, 'workshop', '1')
  assert.deepEqual(await core.steamCollections(p.id), [{ id: '900', title: 'Horror pack' }])
  assert.deepEqual((await core.steamCollectionItems(p.id, '900')).map(m => m.name), ['Steam 1', 'Steam 7'])
  await core.steamCollectionSet(p.id, '900', '1', false); await core.steamCollectionSet(p.id, '900', '5', true)
  assert.deepEqual(calls, ['remove 1 900', 'add 5 900'])
  const mc = await core.createProfile({ name: 'MC', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  await assert.rejects(core.steamCollections(mc.id), /Steam game/)
  console.log('collections ok')
})().catch(e => { console.error(e); process.exit(1) })
