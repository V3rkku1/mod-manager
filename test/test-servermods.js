// Server → Mods: every jar listed, client-only ones skipped automatically, any mod can be kept off the server (and a
// client-only one forced on), without touching the profile's own on/off. Live Modrinth lookups.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm')), core = require('../core')(path.join(tmp, 'p'))
const realFetch = global.fetch; let lookups = 0
global.fetch = (u, ...a) => { if (/version_files$|\/projects\?/.test(String(u))) lookups++; return realFetch(u, ...a) }
;(async () => {
  let p = await core.createProfile({ name: 'S', type: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' } })
  for (const id of ['P7dR8mSH', 'gvQqBUqZ', 'mOgUt4GM']) p = await core.install(p.id, 'modrinth', id) // Fabric API, Lithium, Mod Menu (client-only)
  const row = (rows, n) => rows.find(r => r.name === n)
  let rows = await core.serverMods(p.id)
  assert(row(rows, 'Lithium').on && row(rows, 'Fabric API').on, 'server mods loaded')
  assert(row(rows, 'Mod Menu').client && !row(rows, 'Mod Menu').on, 'client-only skipped')
  await core.setServerMod(p.id, row(rows, 'Lithium').key, false)
  await core.setServerMod(p.id, row(rows, 'Mod Menu').key, true, true)
  rows = await core.serverMods(p.id)
  assert(!row(rows, 'Lithium').on && row(rows, 'Lithium').off, 'kept off the server')
  assert(row(rows, 'Mod Menu').on && row(rows, 'Mod Menu').forced, 'client-only forced on')
  assert(!core.listProfiles()[0].mods.find(m => m.name === 'Lithium').disabled, 'still on in the game')
  await core.setServerMod(p.id, row(rows, 'Lithium').key, true)
  assert(row(await core.serverMods(p.id), 'Lithium').on, 'back on')
  // A restarted app (new core, same data folder) knows every jar already: no Modrinth lookups.
  lookups = 0; const again = require('../core')(path.join(tmp, 'p'))
  assert(row(await again.serverMods(p.id), 'Mod Menu').client); assert.equal(lookups, 0, 'cached on disk')
  console.log('server mods ok')
})().catch(e => { console.error(e); process.exit(1) })
