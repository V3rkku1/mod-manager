// Update check on big Minecraft instances: jars are hashed in chunks (the app keeps responding) and the hashes are kept
// in jar-hashes.json, so the next start doesn't read every jar again. Offline (stubbed Modrinth).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto')
global.fetch = async () => Response.json({})
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jh')), root = path.join(tmp, 'profiles')
const stall = async fn => { let worst = 0, t = Date.now(); const iv = setInterval(() => { worst = Math.max(worst, Date.now() - t - 5); t = Date.now() }, 5); await fn(); clearInterval(iv); return Math.max(worst, Date.now() - t - 5) }
;(async () => {
  const core = require('../core')(root, { emit: () => {} })
  const p = await core.createProfile({ name: 'Big', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } }), f = path.join(root, p.id, 'profile.json'), j = JSON.parse(fs.readFileSync(f))
  j.mods = Array.from({ length: 40 }, (_, k) => ({ id: `m${k}`, name: `M${k}`, version: '1', vid: 'v', src: 'modrinth', files: [`mods/m${k}.jar`] }))
  fs.mkdirSync(path.join(root, p.id, 'files', 'mods'), { recursive: true })
  for (const m of j.mods) fs.writeFileSync(path.join(root, p.id, 'files', m.files[0]), crypto.randomBytes(5e6))
  fs.writeFileSync(f, JSON.stringify(j))
  const cold = await stall(() => core.checkUpdates(p.id))
  assert(cold < 150, `200 MB of jars blocked the app for ${cold} ms`)
  await new Promise(r => setTimeout(r, 3500))
  assert(fs.existsSync(path.join(tmp, 'jar-hashes.json')), 'hashes saved for the next start')
  const warm = await stall(() => require('../core')(root, { emit: () => {} }).checkUpdates(p.id))
  console.log(`jar hash ok (worst stall ${cold} ms, after restart ${warm} ms)`)
})().catch(e => { console.error(e); process.exit(1) })
