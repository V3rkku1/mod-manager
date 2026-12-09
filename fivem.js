// FiveM servers: instances that share one downloaded FXServer build. Each instance has its own folder with resources and a
// server.cfg the app writes from its settings (own lines go in custom.cfg). An instance can be handed to txAdmin instead.
// Templates: Default (cfx-server-data), Qbox or any txAdmin recipe URL, run here without txAdmin.
// Skipped: Linux builds (fx.tar.xz), bans/permissions UI (txAdmin has them), resource store.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), net = require('net'), { spawn, execFile } = require('child_process'), { unzipSync } = require('fflate')
const { json, bytes, extract, write, inside } = require('./lib')
const yaml = require('js-yaml')
const VERSIONS = 'https://changelogs-live.fivem.net/api/changelog/versions/win32/server'
// GTA V Enhanced servers are a separate build (cfx-server.exe) with no versions API: its link is read from the download page.
const ENHANCED_PAGE = 'https://docs.fivem.net/docs/server-download/'
const ENHANCED_BUILDS = ['', '1'] // Enhanced runs only the latest game build; 1 = base game without DLC
const BASE_RES = 'https://codeload.github.com/citizenfx/cfx-server-data/zip/refs/heads/master'
const PANEL_PORT = 40120
// MySQL for frameworks (ESX, QBCore…): MariaDB's portable Windows zip (checksum from its API) and the oxmysql resource.
const MARIADB = 'https://downloads.mariadb.org/rest-api/mariadb/11.4/latest/'
const OXMYSQL = 'https://github.com/overextended/oxmysql/releases/latest/download/oxmysql.zip'
const DEFAULT_ON = ['mapmanager', 'chat', 'spawnmanager', 'sessionmanager', 'basic-gamemode', 'hardcap', 'rconlog']
const BUILDS = ['', '2189', '2372', '2545', '2612', '2699', '2802', '2944', '3095', '3258', '3323', '3407']
const QBOX = 'https://raw.githubusercontent.com/Qbox-project/txAdminRecipe/main/qbox.yaml'
const startName = l => l.match(/^\s*(?:ensure|start)\s+(\S+)/)?.[1]
const str = (v, max) => String(v ?? '').replace(/["\r\n]/g, '').slice(0, max) // cfg values: no quotes or line breaks

// Resources: folders with fxmanifest.lua / __resource.lua; [name] folders are categories and are searched inside.
function findResources(dir, cat = '') {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).flatMap(d => {
    const full = path.join(dir, d.name)
    if (/^\[.*\]$/.test(d.name)) return findResources(full, d.name)
    return ['fxmanifest.lua', '__resource.lua'].some(f => fs.existsSync(path.join(full, f))) ? [{ name: d.name, category: cat, dir: full }] : []
  })
}

function cfgText(o, license, dbPassword, steamKey) {
  return [
    '# Written by Mod Manager on every start. Put your own lines in custom.cfg.',
    `endpoint_add_tcp "0.0.0.0:${o.port}"`, `endpoint_add_udp "0.0.0.0:${o.port}"`,
    `sv_hostname "${str(o.hostname, 120)}"`, `sets sv_projectName "${str(o.hostname, 120)}"`, `sets sv_projectDesc "${str(o.desc, 200)}"`,
    o.tags && `sets tags "${str(o.tags, 200)}"`, `sv_maxclients ${o.maxPlayers}`, `set onesync ${o.onesync || o.game === 'enhanced' ? 'on' : 'off'}`,
    o.gameBuild && `sv_enforceGameBuild ${o.gameBuild}`, o.private && 'sv_master1 ""', license && `sv_licenseKey "${str(license, 200)}"`,
    steamKey && `set steam_webApiKey "${str(steamKey, 100)}"`, o.hideIps && 'sv_endpointPrivacy true', o.scriptHook && 'sv_scriptHookAllowed 1',
    'add_ace group.admin command allow', 'add_ace resource.mm command allow',
    dbPassword && `set mysql_connection_string "mysql://root:${dbPassword}@127.0.0.1:${o.dbPort}/fivem?charset=utf8mb4"`,
    // A template's own config (from its server.cfg), then the startup list (the Resources tab and you edit it, never rewritten).
    o.recipeCfg && 'exec recipe.cfg', 'exec resources.cfg', 'exec custom.cfg', '',
  ].filter(Boolean).join('\n')
}

// txAdmin recipe (YAML tasks) run into dir. Paths stay inside dir: a custom recipe is untrusted.
// The recipe's server.cfg becomes recipe.cfg, minus the lines Mod Manager writes from its settings.
// shortcut: only the actions Qbox/ESX/QBCore recipes use; others stop with an error.
async function runRecipe(dir, text, { get = bytes, query, log = () => {} }) {
  const rec = yaml.load(text), at = p => inside(dir, String(p))
  if (!Array.isArray(rec?.tasks)) throw new Error('Not a txAdmin recipe (no tasks)')
  const put = (base, files) => Object.entries(files).forEach(([f, d]) => write(base, f, d))
  const move = (a, b, over) => { if (fs.existsSync(b)) { if (!over) return; fs.rmSync(b, { recursive: true, force: true }) } fs.mkdirSync(path.dirname(b), { recursive: true }); fs.renameSync(a, b) }
  for (const [i, t] of rec.tasks.entries()) {
    log(`Template step ${i + 1}/${rec.tasks.length}: ${t.action} ${t.src || t.url || t.file || t.path || ''}`)
    switch (t.action) {
      case 'download_github': {
        const m = String(t.src).match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(\.git)?\/?$/)
        if (!m) throw new Error(`Not a GitHub repository: ${t.src}`)
        const files = await extract('repo.zip', await get(`https://codeload.github.com/${m[1]}/${m[2]}/zip/${t.ref || 'HEAD'}`)), sub = t.subpath ? String(t.subpath).replace(/^\.?\/|\/$/g, '') + '/' : ''
        put(at(t.dest), Object.fromEntries(Object.entries(files).map(([f, d]) => [f.split('/').slice(1).join('/'), d]).filter(([f]) => f.startsWith(sub)).map(([f, d]) => [f.slice(sub.length), d])))
        break
      }
      case 'download_file': write(dir, path.relative(dir, at(t.path)), await get(String(t.url))); break
      case 'unzip': { const src = at(t.src); put(at(t.dest), await extract(path.basename(src), fs.readFileSync(src))); break }
      case 'move_path': move(at(t.src), at(t.dest), t.overwrite); break
      case 'copy_path': fs.cpSync(at(t.src), at(t.dest), { recursive: true, force: !!t.overwrite }); break
      case 'remove_path': fs.rmSync(at(t.path), { recursive: true, force: true }); break
      case 'ensure_dir': fs.mkdirSync(at(t.path), { recursive: true }); break
      case 'write_file': fs.mkdirSync(path.dirname(at(t.file)), { recursive: true }); fs[t.append ? 'appendFileSync' : 'writeFileSync'](at(t.file), String(t.data ?? '')); break
      case 'connect_database': if (!query) throw new Error('This template needs the MySQL database'); break
      case 'query_database': await query(t.file ? fs.readFileSync(at(t.file), 'utf8') : String(t.query)); break
      case 'waste_time': await new Promise(ok => setTimeout(ok, Math.min(+t.seconds || 0, 30) * 1e3)); break
      default: throw new Error(`This template uses "${t.action}", which Mod Manager can't run. Use txAdmin for it.`)
    }
  }
  const cfg = path.join(dir, 'server.cfg')
  const lines = fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8').split(/\r?\n/) : []
  const build = lines.map(l => l.match(/^\s*sv_enforceGameBuild\s+(\d+)/)?.[1]).find(Boolean)
  fs.writeFileSync(path.join(dir, 'recipe.cfg'), lines.filter(l => !/\{\{(svLicense|maxClients|dbConnectionString|serverEndpoints)\}\}|^\s*(sv_enforceGameBuild|set\s+onesync)\b/.test(l))
    .map(l => l.replace(/\{\{\w+\}\}/g, '')).join('\n'))
  fs.rmSync(cfg, { force: true })
  return { name: rec.name, onesync: rec.$onesync, build }
}

module.exports = (dataDir, { emit = () => {}, pit, playitSecret, forward = () => null, encrypt = s => s, decrypt = s => s, fetchJson = json }) => {
  const base = path.join(dataDir, 'fivem'), art = path.join(base, 'server'), idir = id => path.join(base, 'instances', id)
  const run = {}, lastLog = {}, dbs = {}
  const checkId = id => { if (!/^[a-z0-9]+$/.test(id || '') || !fs.existsSync(path.join(idir(id), 'instance.json'))) throw new Error('Unknown FiveM server'); return id }
  const load = id => JSON.parse(fs.readFileSync(path.join(idir(checkId(id)), 'instance.json'), 'utf8'))
  const save = o => (fs.writeFileSync(path.join(idir(o.id), 'instance.json'), JSON.stringify(o, null, 1)), o)
  const pub = o => ({ ...o, license: undefined, hasLicense: !!o.license, dbPassword: undefined, steamKey: undefined, hasSteamKey: !!o.steamKey }) // secrets never go back to the window
  // server.cfg as the app writes it; masked: shown in the window as a preview.
  const genCfg = (id, mask) => { const o = load(id), m = v => v && (mask ? '********' : decrypt(v)); return cfgText(o, m(o.license), o.db && m(o.dbPassword), m(o.steamKey)) }
  // Startup list: resources.cfg, made once from the saved list, then only changed line by line (Resources tab) or by you.
  const resCfg = id => path.join(idir(id), 'resources.cfg')
  const startList = id => {
    if (!fs.existsSync(resCfg(id))) fs.writeFileSync(resCfg(id), ['# Resources started on boot, in this order. The Resources tab adds and removes lines here; edit freely.',
      ...[...load(id).enabled || []].sort((a, b) => (b === 'oxmysql') - (a === 'oxmysql')).map(n => `ensure ${n}`), ''].join('\n'))
    return fs.readFileSync(resCfg(id), 'utf8')
  }
  const setStart = (id, names, on) => {
    let lines = startList(id).split(/\r?\n/)
    for (const n of names) {
      if (!on) { lines = lines.filter(l => startName(l) !== n); continue }
      if (lines.some(l => startName(l) === n)) continue
      const first = lines.findIndex(startName), at = n === 'oxmysql' && first >= 0 ? first : lines.at(-1) === '' ? lines.length - 1 : lines.length // oxmysql first: database users need it
      lines.splice(at, 0, `ensure ${n}`)
    }
    fs.writeFileSync(resCfg(id), lines.join('\n'))
  }
  // Started by recipe.cfg / custom.cfg too (names or [category] lines).
  const startedElsewhere = id => new Set(['recipe.cfg', 'custom.cfg'].flatMap(f => { const p = path.join(idir(id), f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split(/\r?\n/).map(startName).filter(Boolean) : [] }))
  const cfgPath = (id, name) => { if (!/^[\w.-]+\.cfg$/i.test(name || '')) throw new Error('Not a .cfg file'); return path.join(idir(checkId(id)), name) }
  const log = (id, line) => { const l = run[id]?.log || (lastLog[id] ||= []); l.push(line); if (l.length > 2000) l.shift(); emit('fivem', { id, line }) }
  const changed = id => emit('fivem', { id })

  // Enhanced: newest Windows build linked on the download page.
  async function enhancedLatest() {
    const html = await (await fetch(ENHANCED_PAGE)).text()
    const m = html.match(/"enhanced":\{.*?"windows":\[\{[^}]*?"subtitle":"([^"]*)","downloadURL":"(https:\/\/[^"]+\.zip)"/)
    return m && { recommended: m[1].replace(/^build /, ''), recommended_download: m[2] }
  }
  // Shared server build per game (Legacy, Enhanced), updated to the recommended one when a new one is out (only while no instance of that game runs).
  async function binary(id, game) {
    if (process.platform !== 'win32') throw new Error('The FiveM server runs on Windows only in Mod Manager')
    const enh = game === 'enhanced', dir = enh ? art + '-enhanced' : art
    const exe = path.join(dir, enh ? 'cfx-server.exe' : 'FXServer.exe'), verFile = path.join(dir, '.version')
    const v = await (enh ? enhancedLatest() : fetchJson(VERSIONS)).catch(() => null), have = fs.existsSync(exe) && fs.existsSync(verFile) && fs.readFileSync(verFile, 'utf8')
    if (v?.recommended_download && have !== v.recommended && (!have || Object.keys(run).filter(i => (load(i).game === 'enhanced') === enh).length === 1)) {
      log(id, `Downloading FiveM ${enh ? 'Enhanced ' : ''}server build ${v.recommended}…`)
      for (const [f, d] of Object.entries(await extract('server.zip', await bytes(v.recommended_download)))) write(dir, f, d)
      fs.writeFileSync(verFile, v.recommended)
    }
    if (!fs.existsSync(exe)) throw new Error('Could not download the FiveM server. Check your internet connection.')
    return exe
  }
  // The standard resources (chat, spawn, map manager…) on first start.
  async function baseResources(id) {
    const res = path.join(idir(id), 'resources')
    if (fs.existsSync(res)) return
    log(id, 'Downloading the standard resources…')
    const files = await extract('base.zip', await bytes(BASE_RES))
    for (const [f, d] of Object.entries(files)) { const m = f.match(/^[^/]+\/resources\/(.+)$/); if (m) write(res, m[1], d) }
  }

  const exec = (file, args, env = {}, input) => new Promise((ok, no) => execFile(file, args, { windowsHide: true, timeout: 60e3, env: { ...process.env, ...env } },
    (e, out, err) => e ? no(new Error(`${path.basename(file)}: ${(err || e.message).trim().split('\n').pop()}`)) : ok(out)).stdin.end(input))
  const waitPort = async (port, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 500)))
      if (await new Promise(ok => net.connect(port, '127.0.0.1').on('connect', function () { this.destroy(); ok(true) }).on('error', () => ok(false)))) return
    throw new Error('The database did not start in time')
  }
  const dbBin = path.join(base, 'mariadb', 'bin')
  async function mariadb(id) {
    if (fs.existsSync(path.join(dbBin, 'mariadbd.exe'))) return
    const [ver, rel] = Object.entries((await fetchJson(MARIADB)).releases || {})[0] || [], f = rel?.files.find(f => /winx64\.zip$/.test(f.file_name))
    if (!f) throw new Error('Could not find MariaDB for Windows. Check your internet connection.')
    log(id, `Downloading MariaDB ${ver} (MySQL database)…`)
    const data = await bytes(f.file_download_url.replace(/^http:/, 'https:'))
    if (crypto.createHash('sha256').update(data).digest('hex') !== f.checksum?.sha256sum) throw new Error('The MariaDB download is damaged (checksum mismatch). Try again.')
    // Only the programs and their data files: the zip also holds tests and debug files.
    const files = unzipSync(data, { filter: e => /^[^/]+\/(bin|share)\//.test(e.name) && !/\.pdb$/.test(e.name) })
    for (const [n, d] of Object.entries(files)) if (!n.endsWith('/')) write(path.join(base, 'mariadb'), n.split('/').slice(1).join('/'), d)
  }
  // The instance's own database: created on first use, reachable only from this PC.
  async function dbStart(id, o) {
    if (dbs[id]) return
    await mariadb(id)
    const data = path.join(idir(id), 'mysql'), pw = decrypt(o.dbPassword)
    if (!fs.existsSync(path.join(data, 'my.ini'))) {
      log(id, 'Creating the MySQL database…')
      await exec(path.join(dbBin, 'mariadb-install-db.exe'), [`--datadir=${data}`, `--port=${o.dbPort}`, `--password=${pw}`])
    }
    log(id, `Starting MySQL on 127.0.0.1:${o.dbPort}…`)
    const child = dbs[id] = spawn(path.join(dbBin, 'mariadbd.exe'), [`--defaults-file=${path.join(data, 'my.ini')}`, '--bind-address=127.0.0.1', `--port=${o.dbPort}`, '--console'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => log(id, `[mysql] ${l}`))
    child.stdout.on('data', out); child.stderr.on('data', out)
    child.on('error', e => log(id, `[mysql] ${e.message}`))
    child.on('exit', () => { if (dbs[id] === child) delete dbs[id] })
    await waitPort(o.dbPort, 30e3)
    await exec(path.join(dbBin, 'mariadb.exe'), ['-h127.0.0.1', `-P${o.dbPort}`, '-uroot', '-e', 'CREATE DATABASE IF NOT EXISTS fivem CHARACTER SET utf8mb4'], { MYSQL_PWD: pw })
  }
  // Clean shutdown (no recovery on next start); killed if it hasn't stopped after 20 s.
  function dbStop(id) {
    const c = dbs[id]; if (!c) return
    delete dbs[id]
    const o = load(id)
    execFile(path.join(dbBin, 'mariadb-admin.exe'), ['-h127.0.0.1', `-P${o.dbPort}`, '-uroot', 'shutdown'], { windowsHide: true, env: { ...process.env, MYSQL_PWD: decrypt(o.dbPassword) } }, e => e && c.kill())
    setTimeout(() => c.exitCode === null && c.kill(), 20e3)
  }
  // Template on first start. A template that failed half way starts over clean.
  async function install(id, o) {
    if (!o.template || o.template === 'default') return baseResources(id)
    if (o.recipeCfg) return
    const dir = idir(id), url = o.template === 'qbox' ? QBOX : o.recipeUrl
    for (const f of ['resources', 'tmp', 'recipe.cfg']) fs.rmSync(path.join(dir, f), { recursive: true, force: true })
    log(id, `Installing the ${o.template === 'qbox' ? 'Qbox' : 'custom'} template. This downloads many resources and takes a few minutes…`)
    const pw = decrypt(o.dbPassword)
    const query = sql => exec(path.join(dbBin, 'mariadb.exe'), ['-h127.0.0.1', `-P${o.dbPort}`, '-uroot', 'fivem'], { MYSQL_PWD: pw }, sql)
    const m = await runRecipe(dir, await (await fetch(url)).text(), { query: o.db ? query : undefined, log: l => log(id, l) })
    fs.rmSync(path.join(dir, 'tmp'), { recursive: true, force: true })
    const n = load(id)
    if (m.onesync) n.onesync = true
    if (n.game !== 'enhanced' && !n.gameBuild && BUILDS.includes(m.build)) n.gameBuild = m.build // the build the template was made for
    save({ ...n, recipeCfg: true }); Object.assign(o, n, { recipeCfg: true })
    log(id, `Template ${m.name || ''} installed`)
  }
  // Resource folders (with an fxmanifest.lua) from an unpacked archive go to resources/[added] and are turned on.
  function addFiles(id, fallbackName, files) {
    const o = load(id), res = path.join(idir(id), 'resources', '[added]')
    const roots = [...new Set(Object.keys(files).filter(f => /(^|\/)(fxmanifest|__resource)\.lua$/.test(f)).map(f => f.split('/').slice(0, -1).join('/')))]
    if (!roots.length) throw new Error('No FiveM resource (fxmanifest.lua) in this file')
    const added = []
    for (const r of roots) {
      const name = (r.split('/').pop() || fallbackName).replace(/-(main|master)$/, '').replace(/[^\w.-]/g, '') || 'resource'
      for (const [f, d] of Object.entries(files)) if (r ? f.startsWith(r + '/') : true) write(path.join(res, name), r ? f.slice(r.length + 1) : f, d)
      added.push(name)
    }
    setStart(id, added, true)
    if (run[id]?.ready && !o.txadmin) api.cmd(id, 'refresh'), added.forEach(n => api.cmd(id, `ensure ${n}`))
    return added
  }

  const api = {
    list: () => fs.existsSync(path.join(base, 'instances')) ? fs.readdirSync(path.join(base, 'instances')).filter(id => { try { return checkId(id) } catch { return false } })
      .map(id => ({ ...pub(load(id)), running: !!run[id], ready: !!run[id]?.ready })).sort((a, b) => a.created - b.created) : [],
    create: name => {
      const id = Date.now().toString(36) + crypto.randomBytes(2).toString('hex')
      fs.mkdirSync(idir(id), { recursive: true })
      const used = new Set(api.list().map(o => o.port))
      let port = 30120; while (used.has(port)) port++
      return pub(save({ id, created: Date.now(), name: str(name, 40) || 'FiveM server', hostname: str(name, 120) || 'My FiveM server', desc: '', tags: '',
        port, maxPlayers: 32, onesync: true, game: 'legacy', template: 'default', gameBuild: '', private: false, autoRestart: true, txadmin: false, enabled: DEFAULT_ON }))
    },
    update: (id, patch = {}) => {
      if (run[id]) throw new Error('Stop the server before changing its settings')
      const o = load(id), p = patch, n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(+v) || lo))
      if ('name' in p) o.name = str(p.name, 40) || o.name
      for (const k of ['hostname', 'desc', 'tags']) if (k in p) o[k] = str(p[k], k === 'hostname' ? 120 : 200)
      if ('port' in p) o.port = n(p.port, 1024, 65535)
      for (const k of ['onesync', 'private', 'autoRestart', 'autoPublic', 'txadmin', 'hideIps', 'scriptHook']) if (k in p) o[k] = !!p[k]
      if (p.steamKey !== undefined) o.steamKey = String(p.steamKey).trim() ? encrypt(String(p.steamKey).trim()) : ''
      if ('manualCfg' in p && !!p.manualCfg !== !!o.manualCfg) { // switching on: start from what the app wrote
        if (p.manualCfg) save(o), fs.writeFileSync(path.join(idir(id), 'server.cfg'), genCfg(id).replace(/^# Written by .*\n/, '# Edited in Mod Manager. Settings here no longer change this file.\n'))
        o.manualCfg = !!p.manualCfg
      }
      if ('maxPlayers' in p) o.maxPlayers = n(p.maxPlayers, 1, 2048)
      if (!o.onesync) o.maxPlayers = Math.min(o.maxPlayers, 48) // more than 48 needs OneSync
      if (['legacy', 'enhanced'].includes(p.game)) o.game = p.game
      if (o.game === 'enhanced') o.onesync = true // Enhanced has only OneSync
      if ('gameBuild' in p && api.builds(o.game).includes(String(p.gameBuild))) o.gameBuild = String(p.gameBuild)
      if (!api.builds(o.game).includes(o.gameBuild || '')) o.gameBuild = '' // switched game: Legacy build numbers fail on Enhanced
      if (p.license !== undefined) o.license = String(p.license).trim() ? encrypt(String(p.license).trim()) : ''
      if (('template' in p || 'recipeUrl' in p) && !fs.existsSync(path.join(idir(id), 'resources'))) { // only before the first start
        if (['default', 'qbox', 'custom'].includes(p.template)) o.template = p.template
        if ('recipeUrl' in p) o.recipeUrl = /^https:\/\/\S+$/.test(p.recipeUrl) ? String(p.recipeUrl) : ''
        if (o.template === 'custom' && !o.recipeUrl) throw new Error('Paste the recipe link (https://…yaml)')
        if (o.template && o.template !== 'default') o.db = true, o.onesync = true, o.enabled = [], fs.rmSync(resCfg(id), { force: true }) // templates need MySQL and start their own resources
      }
      if ('db' in p && (!o.template || o.template === 'default')) o.db = !!p.db
      if (o.db && !o.dbPassword) { // first time on: own port and a random root password, kept with the database
        const used = new Set(api.list().map(x => x.dbPort)); let port = 3306; while (used.has(port)) port++
        o.dbPort = port; o.dbPassword = encrypt(crypto.randomBytes(16).toString('hex'))
      }
      return pub(save(o))
    },
    remove: id => {
      if (run[id]) throw new Error('Stop the server first')
      fs.rmSync(idir(checkId(id)), { recursive: true, force: true }); delete lastLog[id]; return true
    },
    dir: id => idir(checkId(id)),
    builds: game => game === 'enhanced' ? ENHANCED_BUILDS : BUILDS,
    // For txAdmin's setup or a database tool such as HeidiSQL.
    dbInfo: id => { const o = load(id); if (!o.dbPassword) throw new Error('Turn on the MySQL database in Settings first'); return { host: '127.0.0.1', port: o.dbPort, user: 'root', password: decrypt(o.dbPassword), database: 'fivem' } },
    status: id => { const o = load(id), s = run[id]; return { ...pub(o), fresh: !fs.existsSync(path.join(idir(id), 'resources')), dbOn: !!dbs[id], running: !!s, ready: !!s?.ready, since: s?.since, address: s?.address, log: s?.log || lastLog[id] || [], panel: o.txadmin ? `http://localhost:${PANEL_PORT}` : null, playit: !!playitSecret() } },

    start: async id => {
      const o = load(id)
      if (run[id]) return true
      const clash = Object.keys(run).map(load).find(x => x.port === o.port || (o.txadmin && x.txadmin))
      if (clash) throw new Error(clash.port === o.port ? `${clash.name} already uses port ${o.port}. Pick another port in Settings.` : 'Only one txAdmin server can run at a time')
      if (!o.txadmin && !o.license && !o.manualCfg) throw new Error('Add your free license key in Settings first (portal.cfx.re → Server keys)')
      const s = run[id] = { log: [], crashes: [] }; lastLog[id] = []; changed(id)
      try {
        const exe = await binary(id, o.game)
        if (o.db) await dbStart(id, o)
        if (!o.txadmin) await install(id, o)
        if (o.db && !o.txadmin && !findResources(path.join(idir(id), 'resources')).some(r => r.name === 'oxmysql'))
          log(id, 'Downloading oxmysql…'), addFiles(id, 'oxmysql', await extract('oxmysql.zip', await bytes(OXMYSQL)))
        if (run[id] !== s) return dbStop(id), false // stopped while downloading
        let args = [], env = process.env
        if (o.txadmin) env = { ...process.env, TXHOST_DATA_PATH: path.join(idir(id), 'txData'), TXHOST_TXA_PORT: String(PANEL_PORT) }
        else { startList(id); if (!o.manualCfg || !fs.existsSync(path.join(idir(id), 'server.cfg'))) fs.writeFileSync(path.join(idir(id), 'server.cfg'), genCfg(id)); args = ['+exec', 'server.cfg'] }
        log(id, o.txadmin ? `Starting with txAdmin: http://localhost:${PANEL_PORT}` : `Starting on port ${o.port}…`)
        s.child = spawn(exe, args, { cwd: idir(id), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        s.since = Date.now()
        const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
          log(id, l)
          if (!s.ready && (o.txadmin ? /txAdmin|40120/i : /Started resource|Server license key authentication succeeded/i).test(l)) {
            s.ready = true, changed(id)
            if (o.autoPublic && !s.address) api.share(id).catch(e => log(id, `Public address failed: ${e.message}`))
          }
        })
        s.child.stdout.on('data', out); s.child.stderr.on('data', out)
        s.child.on('error', e => log(id, e.message))
        s.child.on('exit', c => {
          lastLog[id] = s.log; s.log.push(`FiveM server stopped (${c})`); delete run[id]; s.forward?.close(); changed(id)
          if (s.restart) return api.start(id).catch(e => (dbStop(id), log(id, e.message)))
          // Crash: start again, at most 3 times in 10 minutes. The database keeps running in between.
          const recent = s.crashes.filter(t => Date.now() - t < 600e3)
          if (!(!s.stopping && c && load(id).autoRestart && recent.length < 3)) return dbStop(id)
          {
            log(id, 'The server crashed. Starting it again in 5 seconds…')
            setTimeout(() => !run[id] && api.start(id).then(() => run[id] && (run[id].crashes = [...recent, Date.now()])).catch(e => log(id, e.message)), 5000)
          }
        })
      } catch (e) { s.log.push(e.message); lastLog[id] = s.log; delete run[id]; dbStop(id); changed(id); throw e }
      return true
    },
    // txAdmin runs the game server as a child process: stop the whole tree.
    stop: (id, restart = false) => {
      const s = run[id]; if (!s) return true
      s.stopping = true; s.restart = restart
      if (!s.child) { delete run[id]; dbStop(id); changed(id); return true }
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(s.child.pid), '/T', '/F'], { windowsHide: true })
      else s.child.kill()
      return true
    },
    restart: id => run[id] ? api.stop(id, true) : api.start(id),
    cmd: (id, text) => { run[id]?.child?.stdin.write(String(text).replace(/[\r\n]/g, ' ') + '\n'); return true },
    running: () => Object.keys(run),

    // Players from the server's own HTTP endpoint.
    players: async id => {
      const o = load(id)
      if (!run[id]?.ready || o.txadmin) return []
      return (await fetchJson(`http://127.0.0.1:${o.port}/players.json`).catch(() => [])).map(p => ({ id: p.id, name: p.name, ping: p.ping, ids: (p.identifiers || []).filter(i => /^(license|discord|steam|fivem):/.test(i)) }))
    },
    kick: (id, player, reason = 'Kicked') => api.cmd(id, `clientkick ${+player} ${str(reason, 100)}`),

    // Config files in the server folder. server.cfg is read-only (a masked preview) unless "Edit server.cfg yourself" is on.
    configs: id => {
      startList(checkId(id))
      const o = load(id), names = new Set(['server.cfg', 'resources.cfg', 'custom.cfg', ...fs.readdirSync(idir(id)).filter(f => /^[\w.-]+\.cfg$/i.test(f))])
      return [...names].map(name => ({ name, locked: name === 'server.cfg' && !o.manualCfg }))
    },
    configRead: (id, name) => {
      const f = cfgPath(id, name), o = load(id)
      if (name === 'server.cfg' && !o.manualCfg) return genCfg(id, true)
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
    },
    configSave: (id, name, text) => {
      const f = cfgPath(id, name)
      if (name === 'server.cfg' && !load(id).manualCfg) throw new Error('Turn on "Edit server.cfg yourself" first, or put your lines in custom.cfg')
      fs.writeFileSync(f, String(text)); return true
    },
    resources: id => {
      const mine = new Set(startList(checkId(id)).split(/\r?\n/).map(startName).filter(Boolean)), other = startedElsewhere(id), on = r => mine.has(r.name) || other.has(r.name) || other.has(r.category) || mine.has(r.category)
      return findResources(path.join(idir(id), 'resources')).map(r => ({ name: r.name, category: r.category, on: on(r) })).sort((a, b) => a.name.localeCompare(b.name))
    },
    // Turning a resource on/off adds or removes its line in resources.cfg and applies it now when the server runs.
    setResource: (id, name, on) => {
      const o = load(id), r = findResources(path.join(idir(id), 'resources')).find(r => r.name === name)
      if (!r) throw new Error('Unknown resource')
      const other = startedElsewhere(id)
      if (!on && [r.name, r.category].some(n => other.has(n) || n !== r.name && startList(id).split(/\r?\n/).some(l => startName(l) === n)))
        throw new Error(`${name} is started by an ensure line for it or its ${r.category || 'folder'} in recipe.cfg, custom.cfg or resources.cfg. Remove that line in Config`)
      setStart(id, [name], on)
      if (run[id]?.ready && !o.txadmin) api.cmd(id, `${on ? 'ensure' : 'stop'} ${name}`)
      return true
    },
    restartResource: (id, name) => api.cmd(id, `restart ${str(name, 80).replace(/\s/g, '')}`),
    // A resource .zip: every folder in it with an fxmanifest.lua is copied in and turned on.
    addResource: async (id, file) => addFiles(id, path.basename(file, path.extname(file)), await extract(path.basename(file), fs.readFileSync(file))),

    // FiveM needs TCP and UDP on one port: a playit.gg "both" tunnel keeps them on the same public port.
    share: async id => {
      const s = run[id], o = load(id)
      if (!s) throw new Error('Start the server first')
      if (s.address) return s.address
      if (!o.autoPublic) save({ ...o, autoPublic: true }) // pressed once = wanted every start (Settings switch turns it off)
      const router = forward()
      if (router) { // UPnP chosen in Settings → Accounts: the router forwards TCP and UDP on the same port
        log(id, 'Asking your router to forward the port (UPnP)…')
        s.forward = await router([{ port: o.port, protocol: 'TCP' }, { port: o.port, protocol: 'UDP' }], o.name)
        if (!run[id]) { s.forward.close(); throw new Error('The server stopped') }
        s.address = `${s.forward.ip}:${o.port}`
        log(id, `Your router confirmed port ${o.port} (TCP and UDP) is forwarded to this PC. Friends join with F8 → connect ${s.address}. If they can't, allow FXServer through Windows Firewall.`)
        changed(id)
        return s.address
      }
      const secret = playitSecret()
      if (!secret) throw new Error('Link a free playit.gg account, or choose router port forwarding (UPnP), in Settings → Accounts')
      log(id, 'Opening playit.gg tunnel…')
      await pit.startAgent(secret, l => log(id, l))
      s.address = await pit.tunnel(secret, { name: `mm-fivem-${id}`, localPort: o.port, kind: 'both' })
      log(id, `Friends join with F8 → connect ${s.address}`)
      changed(id)
      return s.address
    },
  }
  return api
}
module.exports.cfgText = cfgText
module.exports.findResources = findResources
module.exports.runRecipe = runRecipe
