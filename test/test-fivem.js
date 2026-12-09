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
  const cfg = F.cfgText(fivem.status(a.id), 'cfxk_abc')
  assert.match(cfg, /endpoint_add_udp "0\.0\.0\.0:1024"/); assert.match(cfg, /sv_maxclients 48/); assert.match(cfg, /set onesync off/)
  assert.match(cfg, /exec resources\.cfg\nexec custom\.cfg/); assert.doesNotMatch(cfg, /ensure/); assert.match(cfg, /sv_licenseKey "cfxk_abc"/)
  // Startup list: resources.cfg keeps your own edits; the Resources tab only adds/removes its lines.
  const rcfg = () => fivem.configRead(a.id, 'resources.cfg')
  assert.match(rcfg(), /ensure cars/); assert.doesNotMatch(rcfg(), /ensure chat\b/); assert.match(rcfg(), /ensure spawnmanager/)
  fivem.configSave(a.id, 'resources.cfg', rcfg() + '# my note\nsetr foo 1\n'); fivem.setResource(a.id, 'chat', true)
  assert.match(rcfg(), /# my note\nsetr foo 1\nensure chat\n$/); fivem.setResource(a.id, 'chat', false); assert.match(rcfg(), /setr foo 1\n$/)
  fivem.configSave(a.id, 'custom.cfg', 'ensure [gameplay]'); assert.strictEqual(fivem.resources(a.id).find(r => r.name === 'spawnmanager').on, true)
  assert.throws(() => fivem.setResource(a.id, 'spawnmanager', false), /Remove that line in Config/); fivem.configSave(a.id, 'custom.cfg', '')

  // Config editor: server.cfg is a masked preview until edited by hand; other .cfg files are text.
  fivem.update(a.id, { steamKey: 'STEAMKEY', hideIps: true, scriptHook: true })
  assert.strictEqual(fivem.status(a.id).steamKey, undefined); assert.strictEqual(fivem.status(a.id).hasSteamKey, true)
  assert.deepStrictEqual(fivem.configs(a.id), [{ name: 'server.cfg', locked: true }, { name: 'resources.cfg', locked: false }, { name: 'custom.cfg', locked: false }])
  let prev = fivem.configRead(a.id, 'server.cfg')
  assert.match(prev, /sv_licenseKey "\*{8}"/); assert.match(prev, /steam_webApiKey "\*{8}"/); assert.match(prev, /sv_endpointPrivacy true/); assert.match(prev, /sv_scriptHookAllowed 1/)
  assert.throws(() => fivem.configSave(a.id, 'server.cfg', 'x'), /yourself/)
  assert.throws(() => fivem.configRead(a.id, '../instance.json'), /Not a \.cfg/)
  fivem.configSave(a.id, 'custom.cfg', 'set foo 1'); assert.strictEqual(fivem.configRead(a.id, 'custom.cfg'), 'set foo 1')
  fivem.update(a.id, { manualCfg: true })
  prev = fivem.configRead(a.id, 'server.cfg'); assert.match(prev, /sv_licenseKey "cfxk_abc"/); assert.match(prev, /^# Edited in Mod Manager/)
  fivem.configSave(a.id, 'server.cfg', 'mine'); fivem.update(a.id, { port: 30200 }); assert.strictEqual(fivem.configRead(a.id, 'server.cfg'), 'mine') // settings don't overwrite it
  fivem.update(a.id, { manualCfg: false, port: 1024, steamKey: '', hideIps: false, scriptHook: false }); fs.rmSync(path.join(fivem.dir(a.id), 'server.cfg'))

  // MySQL: own port and password per server, password never sent to the window, oxmysql ensured first.
  o = fivem.update(a.id, { db: true }); const o2 = fivem.update(b.id, { db: true })
  assert.strictEqual(o.dbPort, 3306); assert.strictEqual(o2.dbPort, 3307); assert.strictEqual(o.dbPassword, undefined)
  const login = fivem.dbInfo(a.id); assert.match(login.password, /^[0-9a-f]{32}$/); assert.notStrictEqual(login.password, fivem.dbInfo(b.id).password)
  assert.strictEqual(fivem.update(a.id, { db: false }).dbPort, 3306); fivem.update(a.id, { db: true }); assert.strictEqual(fivem.dbInfo(a.id).password, login.password) // off/on keeps the database login
  fs.mkdirSync(path.join(res, '[added]/oxmysql'), { recursive: true }); fs.writeFileSync(path.join(res, '[added]/oxmysql/fxmanifest.lua'), ''); fivem.setResource(a.id, 'oxmysql', true)
  const dbcfg = F.cfgText(fivem.status(a.id), 'k', login.password)
  assert.match(dbcfg, new RegExp(`set mysql_connection_string "mysql://root:${login.password}@127\\.0\\.0\\.1:3306/fivem`))
  assert(rcfg().indexOf('ensure oxmysql') < rcfg().indexOf('ensure cars')) // oxmysql goes first

  // Templates: chosen before the first start, turn on MySQL; a recipe runs inside the folder only.
  const t = fivem.create('Qbox'); o = fivem.update(t.id, { template: 'qbox', db: false })
  assert.strictEqual(o.template, 'qbox'); assert.strictEqual(o.db, true); assert.deepStrictEqual(o.enabled, [])
  assert.throws(() => fivem.update(t.id, { template: 'custom', recipeUrl: 'http://x' }), /recipe link/)
  fs.mkdirSync(path.join(fivem.dir(t.id), 'resources')); assert.strictEqual(fivem.update(t.id, { template: 'default' }).template, 'qbox') // locked after first start
  const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe')), queries = []
  const get = async url => url.includes('codeload') ? zipSync({ 'base-main/server.cfg': strToU8('sv_licenseKey "{{svLicense}}"\n{{serverEndpoints}}\nsv_enforceGameBuild 3258\nensure [qbx]\n{{addPrincipalsMaster}}\n'), 'base-main/db.sql': strToU8('CREATE TABLE x;'), 'base-main/res/a/fxmanifest.lua': strToU8('') }) : zipSync({ 'b/fxmanifest.lua': strToU8('') })
  const m = await F.runRecipe(rdir, `$onesync: on\nname: Test\ntasks:\n  - action: download_github\n    src: https://github.com/o/base\n    ref: main\n    dest: ./tmp/base\n  - action: move_path\n    src: ./tmp/base/server.cfg\n    dest: ./server.cfg\n  - action: connect_database\n  - action: query_database\n    file: ./tmp/base/db.sql\n  - action: download_github\n    src: https://github.com/o/base.git\n    subpath: res\n    dest: ./resources/[x]\n  - action: download_file\n    url: https://x/b.zip\n    path: ./tmp/b.zip\n  - action: unzip\n    src: ./tmp/b.zip\n    dest: ./resources/[y]\n  - action: remove_path\n    path: ./tmp\n`, { get, query: async q => queries.push(q) })
  assert.deepStrictEqual(m, { name: 'Test', onesync: 'on', build: '3258' }); assert.deepStrictEqual(queries, ['CREATE TABLE x;'])
  assert.deepStrictEqual(F.findResources(path.join(rdir, 'resources')).map(r => r.name).sort(), ['a', 'b'])
  assert.strictEqual(fs.readFileSync(path.join(rdir, 'recipe.cfg'), 'utf8'), 'ensure [qbx]\n\n'); assert(!fs.existsSync(path.join(rdir, 'server.cfg')))
  assert.match(F.cfgText({ ...fivem.status(a.id), recipeCfg: true }, 'k'), /exec recipe\.cfg\nexec resources\.cfg/)
  await assert.rejects(F.runRecipe(rdir, 'tasks:\n  - action: move_path\n    src: ../../etc\n    dest: ./x\n', {}), /Unsafe path/)
  await assert.rejects(F.runRecipe(rdir, 'tasks:\n  - action: run_exe\n', {}), /can't run/)
  await assert.rejects(F.runRecipe(rdir, 'tasks:\n  - action: connect_database\n', {}), /needs the MySQL/)

  // Start: needs a license key (unless txAdmin), and Windows.
  await assert.rejects(fivem.start(b.id), /license key/)
  if (process.platform !== 'win32') { await assert.rejects(fivem.start(a.id), /Windows only/); assert.deepStrictEqual(fivem.running(), []) }
  await assert.rejects(fivem.share(a.id), /Start the server first/)
  assert(fivem.remove(b.id)); assert(fivem.remove(t.id)); assert.deepStrictEqual(fivem.list().map(x => x.id), [a.id])
  console.log('fivem ok')
})().catch(e => { console.error(e); process.exit(1) })
