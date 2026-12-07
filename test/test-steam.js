// Steam game profiles: Install = subscribe, switch off + Play = unsubscribe, Remove = unsubscribe; nothing copied. Offline (stubbed Steam).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const calls = []
global.fetch = async (u, i = {}) => {
  u = String(u)
  if (u.includes('GetPublishedFileDetails')) { const id = new URLSearchParams(i.body).get('publishedfileids[0]'); return Response.json({ response: { publishedfiledetails: [{ result: 1, consumer_app_id: 4000, title: `Addon ${id}`, time_updated: 1700000000, preview_url: 'https://x/i.png' }] } }) }
  if (u.includes('filedetails')) return new Response('<html></html>')
  throw new Error('unexpected ' + u)
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sw'))
const core = require('../core')(path.join(tmp, 'p'), { emit: () => {}, steamWeb: { call: async (op, app, id) => calls.push(`${op} ${app} ${id}`) } })
;(async () => {
  let p = await core.createProfile({ name: 'GMod', type: 'steam', game: '4000', gameName: "Garry's Mod" })
  p = await core.install(p.id, 'workshop', '123')
  assert.deepEqual(calls, ['subscribe 4000 123']); assert.deepEqual(p.mods[0].files, []); assert.equal(p.mods[0].name, 'Addon 123')
  await core.setDisabled(p.id, '123', true); await core.deploy(p.id)
  assert.deepEqual(calls.at(-1), 'unsubscribe 4000 123', 'switched off + Play: unsubscribed')
  await core.setDisabled(p.id, '123', false); await core.deploy(p.id); assert.equal(calls.at(-1), 'subscribe 4000 123')
  p = await core.uninstall(p.id, '123'); assert.equal(calls.at(-1), 'unsubscribe 4000 123'); assert.equal(p.mods.length, 0)
  assert.deepEqual(await core.checkUpdates(p.id), {})
  assert(!fs.existsSync(path.join(tmp, 'p', p.id, 'files', 'workshop-123', '123')), 'nothing copied')
  console.log('steam ok')
})().catch(e => { console.error(e); process.exit(1) })
