// Live share with "Send update": manual mode keeps changes until sent; auto mode still sends by itself. Offline (stubbed GitHub).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const posts = []
global.fetch = async (u, i = {}) => { posts.push(i.method || 'GET'); return Response.json({ id: 'g1', owner: { login: 'me' } }) }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se')), core = require('./core')(path.join(tmp, 'p'), { emit: () => {} })
const wait = ms => new Promise(r => setTimeout(r, ms))
;(async () => {
  await core.setSettings({ githubToken: 'x' })
  let p = await core.createProfile({ name: 'x', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  p = await core.publish(p.id); assert.equal(await core.sharePending(p.id), false)
  await core.updateProfile(p.id, { manualSend: true })
  const pf = path.join(tmp, 'p', p.id, 'profile.json')
  const add = async id => { const j = JSON.parse(fs.readFileSync(pf)); j.mods.push({ id, src: 'modrinth', name: id, version: '1', vid: 'v' + id, files: [] }); fs.writeFileSync(pf, JSON.stringify(j)); await core.updateProfile(p.id, {}) }
  await add('AAAAAAAA')
  const n = posts.length; await wait(5500)
  assert.equal(posts.length, n, 'manual: nothing sent by itself')
  assert.equal(await core.sharePending(p.id), true)
  await core.publish(p.id); assert.equal(await core.sharePending(p.id), false, 'Send update clears it')
  await core.updateProfile(p.id, { manualSend: false }); await add('BBBBBBBB')
  await wait(5500); assert.equal(await core.sharePending(p.id), false, 'auto: sent by itself')
  console.log('send ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
