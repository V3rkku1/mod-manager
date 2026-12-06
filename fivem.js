// FiveM servers: instances that share one downloaded FXServer build. Each instance has its own folder with resources and a
// server.cfg the app writes from its settings (own lines go in custom.cfg). An instance can be handed to txAdmin instead.
// Skipped: Linux builds (fx.tar.xz), bans/permissions UI (txAdmin has them), resource store.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process')
const { json, bytes, extract, write } = require('./lib')
const VERSIONS = 'https://changelogs-live.fivem.net/api/changelog/versions/win32/server'
const BASE_RES = 'https://codeload.github.com/citizenfx/cfx-server-data/zip/refs/heads/master'
const PANEL_PORT = 40120
const DEFAULT_ON = ['mapmanager', 'chat', 'spawnmanager', 'sessionmanager', 'basic-gamemode', 'hardcap', 'rconlog']
const BUILDS = ['', '2189', '2372', '2545', '2612', '2699', '2802', '2944', '3095', '3258', '3323', '3407']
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

function cfgText(o, license, resources) {
  const on = new Set(o.enabled)
  return [
    '# Written by Mod Manager on every start. Put your own lines in custom.cfg.',
    `endpoint_add_tcp "0.0.0.0:${o.port}"`, `endpoint_add_udp "0.0.0.0:${o.port}"`,
    `sv_hostname "${str(o.hostname, 120)}"`, `sets sv_projectName "${str(o.hostname, 120)}"`, `sets sv_projectDesc "${str(o.desc, 200)}"`,
    o.tags && `sets tags "${str(o.tags, 200)}"`, `sv_maxclients ${o.maxPlayers}`, `set onesync ${o.onesync ? 'on' : 'off'}`,
    o.gameBuild && `sv_enforceGameBuild ${o.gameBuild}`, o.private && 'sv_master1 ""', license && `sv_licenseKey "${str(license, 200)}"`,
    'add_ace group.admin command allow', 'add_ace resource.mm command allow',
    ...resources.filter(r => on.has(r.name)).map(r => `ensure ${r.name}`),
    'exec custom.cfg', '',
  ].filter(Boolean).join('\n')
}

module.exports = (dataDir, { emit = () => {}, pit, playitSecret, encrypt = s => s, decrypt = s => s, fetchJson = json }) => {
  const base = path.join(dataDir, 'fivem'), art = path.join(base, 'server'), idir = id => path.join(base, 'instances', id)
  const run = {}, lastLog = {}
  const checkId = id => { if (!/^[a-z0-9]+$/.test(id || '') || !fs.existsSync(path.join(idir(id), 'instance.json'))) throw new Error('Unknown FiveM server'); return id }
  const load = id => JSON.parse(fs.readFileSync(path.join(idir(checkId(id)), 'instance.json'), 'utf8'))
  const save = o => (fs.writeFileSync(path.join(idir(o.id), 'instance.json'), JSON.stringify(o, null, 1)), o)
  const pub = o => ({ ...o, license: undefined, hasLicense: !!o.license }) // the key never goes back to the window
  const log = (id, line) => { const l = run[id]?.log || (lastLog[id] ||= []); l.push(line); if (l.length > 2000) l.shift(); emit('fivem', { id, line }) }
  const changed = id => emit('fivem', { id })

  // Shared FXServer build, updated to the recommended one when a new one is out (only while no instance runs).
  async function binary(id) {
    if (process.platform !== 'win32') throw new Error('The FiveM server runs on Windows only in Mod Manager')
    const exe = path.join(art, 'FXServer.exe'), verFile = path.join(art, '.version')
    const v = await fetchJson(VERSIONS).catch(() => null), have = fs.existsSync(exe) && fs.existsSync(verFile) && fs.readFileSync(verFile, 'utf8')
    if (v?.recommended_download && have !== v.recommended && (!have || Object.keys(run).length === 1)) {
      log(id, `Downloading FiveM server build ${v.recommended}…`)
      for (const [f, d] of Object.entries(await extract('server.zip', await bytes(v.recommended_download)))) write(art, f, d)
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

  const api = {
    list: () => fs.existsSync(path.join(base, 'instances')) ? fs.readdirSync(path.join(base, 'instances')).filter(id => { try { return checkId(id) } catch { return false } })
      .map(id => ({ ...pub(load(id)), running: !!run[id], ready: !!run[id]?.ready })).sort((a, b) => a.created - b.created) : [],
    create: name => {
      const id = Date.now().toString(36) + crypto.randomBytes(2).toString('hex')
      fs.mkdirSync(idir(id), { recursive: true })
      const used = new Set(api.list().map(o => o.port))
      let port = 30120; while (used.has(port)) port++
      return pub(save({ id, created: Date.now(), name: str(name, 40) || 'FiveM server', hostname: str(name, 120) || 'My FiveM server', desc: '', tags: '',
        port, maxPlayers: 32, onesync: true, gameBuild: '', private: false, autoRestart: true, txadmin: false, enabled: DEFAULT_ON }))
    },
    update: (id, patch = {}) => {
      if (run[id]) throw new Error('Stop the server before changing its settings')
      const o = load(id), p = patch, n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(+v) || lo))
      if ('name' in p) o.name = str(p.name, 40) || o.name
      for (const k of ['hostname', 'desc', 'tags']) if (k in p) o[k] = str(p[k], k === 'hostname' ? 120 : 200)
      if ('port' in p) o.port = n(p.port, 1024, 65535)
      for (const k of ['onesync', 'private', 'autoRestart', 'txadmin']) if (k in p) o[k] = !!p[k]
      if ('maxPlayers' in p) o.maxPlayers = n(p.maxPlayers, 1, 2048)
      if (!o.onesync) o.maxPlayers = Math.min(o.maxPlayers, 48) // more than 48 needs OneSync
      if ('gameBuild' in p && BUILDS.includes(String(p.gameBuild))) o.gameBuild = String(p.gameBuild)
      if (p.license !== undefined) o.license = String(p.license).trim() ? encrypt(String(p.license).trim()) : ''
      return pub(save(o))
    },
    remove: id => {
      if (run[id]) throw new Error('Stop the server first')
      fs.rmSync(idir(checkId(id)), { recursive: true, force: true }); delete lastLog[id]; return true
    },
    dir: id => idir(checkId(id)),
    builds: () => BUILDS,
    status: id => { const o = load(id), s = run[id]; return { ...pub(o), running: !!s, ready: !!s?.ready, since: s?.since, address: s?.address, log: s?.log || lastLog[id] || [], panel: o.txadmin ? `http://localhost:${PANEL_PORT}` : null, playit: !!playitSecret() } },

    start: async id => {
      const o = load(id)
      if (run[id]) return true
      const clash = Object.keys(run).map(load).find(x => x.port === o.port || (o.txadmin && x.txadmin))
      if (clash) throw new Error(clash.port === o.port ? `${clash.name} already uses port ${o.port}. Pick another port in Settings.` : 'Only one txAdmin server can run at a time')
      if (!o.txadmin && !o.license) throw new Error('Add your free license key in Settings first (portal.cfx.re → Server keys)')
      const s = run[id] = { log: [], crashes: [] }; lastLog[id] = []; changed(id)
      try {
        const exe = await binary(id)
        if (!o.txadmin) await baseResources(id)
        if (run[id] !== s) return false // stopped while downloading
        let args = [], env = process.env
        if (o.txadmin) env = { ...process.env, TXHOST_DATA_PATH: path.join(idir(id), 'txData'), TXHOST_TXA_PORT: String(PANEL_PORT) }
        else fs.writeFileSync(path.join(idir(id), 'server.cfg'), cfgText(o, decrypt(o.license), findResources(path.join(idir(id), 'resources')))), args = ['+exec', 'server.cfg']
        log(id, o.txadmin ? `Starting with txAdmin: http://localhost:${PANEL_PORT}` : `Starting on port ${o.port}…`)
        s.child = spawn(exe, args, { cwd: idir(id), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        s.since = Date.now()
        const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
          log(id, l)
          if (!s.ready && (o.txadmin ? /txAdmin|40120/i : /Started resource|Server license key authentication succeeded/i).test(l)) s.ready = true, changed(id)
        })
        s.child.stdout.on('data', out); s.child.stderr.on('data', out)
        s.child.on('error', e => log(id, e.message))
        s.child.on('exit', c => {
          lastLog[id] = s.log; s.log.push(`FiveM server stopped (${c})`); delete run[id]; changed(id)
          if (s.restart) return api.start(id).catch(e => log(id, e.message))
          // Crash: start again, at most 3 times in 10 minutes.
          const recent = s.crashes.filter(t => Date.now() - t < 600e3)
          if (!s.stopping && c && load(id).autoRestart && recent.length < 3) {
            log(id, 'The server crashed. Starting it again in 5 seconds…')
            setTimeout(() => !run[id] && api.start(id).then(() => run[id] && (run[id].crashes = [...recent, Date.now()])).catch(e => log(id, e.message)), 5000)
          }
        })
      } catch (e) { s.log.push(e.message); lastLog[id] = s.log; delete run[id]; changed(id); throw e }
      return true
    },
    // txAdmin runs the game server as a child process: stop the whole tree.
    stop: (id, restart = false) => {
      const s = run[id]; if (!s) return true
      s.stopping = true; s.restart = restart
      if (!s.child) { delete run[id]; changed(id); return true }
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

    resources: id => { const on = new Set(load(id).enabled); return findResources(path.join(idir(id), 'resources')).map(r => ({ name: r.name, category: r.category, on: on.has(r.name) })).sort((a, b) => a.name.localeCompare(b.name)) },
    // Turning a resource on/off is saved for the next start and applied now when the server runs.
    setResource: (id, name, on) => {
      const o = load(id)
      if (!findResources(path.join(idir(id), 'resources')).some(r => r.name === name)) throw new Error('Unknown resource')
      o.enabled = on ? [...new Set([...o.enabled, name])] : o.enabled.filter(n => n !== name); save(o)
      if (run[id]?.ready && !o.txadmin) api.cmd(id, `${on ? 'ensure' : 'stop'} ${name}`)
      return true
    },
    restartResource: (id, name) => api.cmd(id, `restart ${str(name, 80).replace(/\s/g, '')}`),
    // A resource .zip: every folder in it with an fxmanifest.lua is copied in and turned on.
    addResource: async (id, file) => {
      const o = load(id), res = path.join(idir(id), 'resources', '[added]'), files = await extract(path.basename(file), fs.readFileSync(file))
      const roots = [...new Set(Object.keys(files).filter(f => /(^|\/)(fxmanifest|__resource)\.lua$/.test(f)).map(f => f.split('/').slice(0, -1).join('/')))]
      if (!roots.length) throw new Error('No FiveM resource (fxmanifest.lua) in this file')
      const added = []
      for (const r of roots) {
        const name = (r.split('/').pop() || path.basename(file, path.extname(file))).replace(/-(main|master)$/, '').replace(/[^\w.-]/g, '') || 'resource'
        for (const [f, d] of Object.entries(files)) if (r ? f.startsWith(r + '/') : true) write(path.join(res, name), r ? f.slice(r.length + 1) : f, d)
        added.push(name)
      }
      o.enabled = [...new Set([...o.enabled, ...added])]; save(o)
      if (run[id]?.ready && !o.txadmin) api.cmd(id, 'refresh'), added.forEach(n => api.cmd(id, `ensure ${n}`))
      return added
    },

    // FiveM needs TCP and UDP on one port: a playit.gg "both" tunnel keeps them on the same public port.
    share: async id => {
      const s = run[id], o = load(id)
      if (!s) throw new Error('Start the server first')
      if (s.address) return s.address
      const secret = playitSecret()
      if (!secret) throw new Error('Link a free playit.gg account in Settings → Accounts first (FiveM needs TCP and UDP)')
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
