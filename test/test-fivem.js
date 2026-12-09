// FiveM server instances: settings validation, server.cfg, resources, start checks. Run: node test/test-fivem.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync, strToU8 } = require('fflate')
const F = require('../fivem'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fivem'))
const fivem = F(dir, { pit: {}, playitSecret: () => null, encrypt: s => 'enc:' + s, decrypt: s => s.slice(4) })
;(async () => {
  const a = fivem.create('Drift "night"'), b = fivem.create('Second')
  assert.strictEqual(a.port, 30120); assert.strictEqual(b.port, 30121) // each instance gets its own port
  assert.strictEqual(a.name, 'Drift night') // quotes can't break server.cfg
  let o = fivem.update(a.id, { maxPlayers: 500, onesync: false, port: 80, gameBuild: '9999', license: ' cfxk_abc ', hostname: 'x\nquit' })
  assert.strictEqual(o.maxPlayers, 48); assert.strictEqual(o.port, 1024); assert.strictEqual(o.gameBuild, ''); assert.strictEqual(o.hostname, 'xquit')
  assert.strictEqual(o.license, undefined); assert.strictEqual(o.hasLicense, true)
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(fivem.dir(a.id), 'instance.json'))).license, 'enc:cfxk_abc')
  assert.throws(() => fivem.status('../x'), /Unknown FiveM server/)
  // Enhanced: OneSync forced, Legacy build pin dropped, only '' or 1 allowed.
  o = fivem.update(b.id, { gameBuild: '3095' }); o = fivem.update(b.id, { game: 'enhanced', onesync: false })
  assert.strictEqual(o.game, 'enhanced'); assert.strictEqual(o.onesync, true); assert.strictEqual(o.gameBuild, '')
  assert.strictEqual(fivem.update(b.id, { gameBuild: '3095' }).gameBuild, ''); assert.strictEqual(fivem.update(b.id, { gameBuild: '1' }).gameBuild, '1')
  assert.strictEqual(fivem.update(b.id, { game: 'nope' }).game, 'enhanced')
  assert.strictEqual(fivem.update(b.id, { game: 'legacy' }).gameBuild, '') // Legacy has no build 1

  // Resources: category folders are searched, toggles saved, zip import finds fxmanifest folders.
  const res = path.join(fivem.dir(a.id), 'resources')
  for (const r of ['chat', '[gameplay]/spawnmanager', 'notres']) fs.mkdirSync(path.join(res, r), { recursive: true })
  fs.writeFileSync(path.join(res, 'chat/fxmanifest.lua'), ''); fs.writeFileSync(path.join(res, '[gameplay]/spawnmanager/__resource.lua'), '')
  assert.deepStrictEqual(fivem.resources(a.id).map(r => [r.name, r.category, r.on]), [['chat', '', true], ['spawnmanager', '[gameplay]', true]])
  fivem.setResource(a.id, 'chat', false)
  assert.strictEqual(fivem.resources(a.id).find(r => r.name === 'chat').on, false)
  assert.throws(() => fivem.setResource(a.id, 'nope', true), /Unknown resource/)
  const zip = path.join(dir, 'cars.zip'); fs.writeFileSync(zip, zipSync({ 'cars-main/fxmanifest.lua': strToU8('fx_version "cerulean"'), 'cars-main/stream/a.yft': strToU8('x') }))
  assert.deepStrictEqual(await fivem.addResource(a.id, zip), ['cars'])
  assert(fs.existsSync(path.join(res, '[added]/cars/stream/a.yft')))
  const cfg = F.cfgText(fivem.status(a.id), 'cfxk_abc', F.findResources(res))
  assert.match(cfg, /endpoint_add_udp "0\.0\.0\.0:1024"/); assert.match(cfg, /sv_maxclients 48/); assert.match(cfg, /set onesync off/)
  assert.match(cfg, /ensure cars/); assert.doesNotMatch(cfg, /ensure chat/); assert.match(cfg, /sv_licenseKey "cfxk_abc"/)

  // MySQL: own port and password per server, password never sent to the window, oxmysql ensured first.
  o = fivem.update(a.id, { db: true }); const o2 = fivem.update(b.id, { db: true })
  assert.strictEqual(o.dbPort, 3306); assert.strictEqual(o2.dbPort, 3307); assert.strictEqual(o.dbPassword, undefined)
  const login = fivem.dbInfo(a.id); assert.match(login.password, /^[0-9a-f]{32}$/); assert.notStrictEqual(login.password, fivem.dbInfo(b.id).password)
  assert.strictEqual(fivem.update(a.id, { db: false }).dbPort, 3306); fivem.update(a.id, { db: true }); assert.strictEqual(fivem.dbInfo(a.id).password, login.password) // off/on keeps the database login
  fs.mkdirSync(path.join(res, '[added]/oxmysql'), { recursive: true }); fs.writeFileSync(path.join(res, '[added]/oxmysql/fxmanifest.lua'), ''); fivem.setResource(a.id, 'oxmysql', true)
  const dbcfg = F.cfgText(fivem.status(a.id), 'k', F.findResources(res), login.password)
  assert.match(dbcfg, new RegExp(`set mysql_connection_string "mysql://root:${login.password}@127\\.0\\.0\\.1:3306/fivem`))
  assert(dbcfg.indexOf('ensure oxmysql') < dbcfg.indexOf('ensure cars'))

  // Start: needs a license key (unless txAdmin), and Windows.
  await assert.rejects(fivem.start(b.id), /license key/)
  if (process.platform !== 'win32') { await assert.rejects(fivem.start(a.id), /Windows only/); assert.deepStrictEqual(fivem.running(), []) }
  await assert.rejects(fivem.share(a.id), /Start the server first/)
  assert(fivem.remove(b.id)); assert.deepStrictEqual(fivem.list().map(x => x.id), [a.id])
  console.log('fivem ok')
})().catch(e => { console.error(e); process.exit(1) })
