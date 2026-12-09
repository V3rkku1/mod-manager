// Assetto Corsa EVO dedicated servers. The server program comes from Steam (Library → Tools → "Assetto Corsa EVO Dedicated
// Server", app 4564210, needs the game): SteamCMD can't fetch it without the owner's login. Each instance keeps its settings;
// on start they become the two launch payloads the official launcher passes (-serverconfig, -seasondefinition).
// Skipped: Free Roam, assists/mandatory pit stop, entry lists and results upload, live player list (no documented API).
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), { spawn } = require('child_process')
const APP = '4564210', EXE = 'AssettoCorsaEVOServer.exe'
const str = (v, max) => String(v ?? '').replace(/[\r\n]/g, '').slice(0, max)
const WEATHER = ['CLEAR', 'SCATTERED_CLOUDS', 'BROKEN_CLOUDS', 'OVERCAST', 'DRIZZLE', 'RAIN', 'HEAVY_RAIN', 'DAMP']

// Payload: 4-byte big-endian length + zlib, base64. Stored (level 0) blocks: the server sometimes crashes reading compressed ones.
const payload = doc => { const b = Buffer.from(JSON.stringify(doc)), n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, zlib.deflateSync(b, { level: 0 })]).toString('base64') }

// Settings + the server's own catalogs (cars.json, events_*.json next to the exe) -> [server doc, season doc].
function docs(o, admin, cat) {
  const weekend = o.mode === 'race', ev = (weekend ? cat.race : cat.practice).find(e => `${e.track}|${e.layout}|${e.event_name}` === o.track)
  if (!ev) throw new Error('Pick a track in Settings first')
  const time = { year: 2024, month: 8, day: 15, hour: o.hour, minute: 0, second: 0, time_multiplier: o.timeSpeed }
  const gc = {}, sess = (n, min) => min > 0 && Object.assign(gc, { [`${n}_duration`]: min * 60, [`${n}_time_of_day`]: time, [`${n}_overtime_waiting_next_session`]: 10, [`${n}_max_wait_to_box`]: 10 })
  sess('practice', weekend ? o.practiceMin : o.practiceMin || 60) // Practice mode needs its one session
  if (weekend) {
    sess('qualify', o.qualifyMin); sess('warmup', o.warmupMin); sess('race', o.raceLaps ? 1 : o.raceMin)
    Object.assign(gc, { race_start_mode: 'Standing_Grid', race_duration_type: o.raceLaps ? 'GameModeSelectionDuration_LAPS' : 'GameModeSelectionDuration_TIME', min_waiting_for_players: 60, max_waiting_for_players: 60 })
    if (o.raceLaps) gc.race_duration = o.raceLaps
  }
  const want = new Set(o.cars), cars = cat.cars.filter(c => want.size ? want.has(c.name) : c.is_selected)
  return [{
    server_tcp_listener_port: o.port, server_udp_listener_port: o.port, server_tcp_internal_port: o.port, server_udp_internal_port: o.port, server_http_port: o.httpPort,
    server_name: o.hostname, max_players: Math.min(o.maxPlayers, ev.max_pit_slot || o.maxPlayers), cycle: o.cycle,
    allowed_cars_list_full: cars.map(c => ({ car_name: c.name, ballast: 0, restrictor: 0 })),
    driver_password: o.password, spectator_password: '', admin_password: admin,
    type: `MultiplayerServerListSessionType_${o.ranked ? 'RANKED' : 'UNRANKED'}`, tuning_type: o.tuning ? 'TuningAllowed' : 'TuningDenied', entry_list_path: '', results_path: '',
  }, {
    game_type: weekend ? 'GameModeType_RACE_WEEKEND' : 'GameModeType_PRACTICE', game_config: gc,
    event: { track: ev.track, layout: ev.layout, event_name: ev.event_name, track_length: String(ev.track_length) },
    weather_type: `GameModeSelectionWeatherType_${o.weather}`, weather_behaviour: `GameModeSelectionWeatherBehaviour_${o.dynamicWeather ? 'DYNAMIC' : 'STATIC'}`,
    initial_grip: `InitialGrip_${o.grip}`, export_json: false,
  }]
}

module.exports = (dataDir, { emit = () => {}, steamLibs = () => [], pit, playitSecret = () => null, forward = () => null, encrypt = s => s, decrypt = s => s }) => {
  const base = path.join(dataDir, 'acevo', 'instances'), idir = id => path.join(base, id)
  const run = {}, lastLog = {}
  const checkId = id => { if (!/^[a-z0-9]+$/.test(id || '') || !fs.existsSync(path.join(idir(id), 'instance.json'))) throw new Error('Unknown AC EVO server'); return id }
  const load = id => JSON.parse(fs.readFileSync(path.join(idir(checkId(id)), 'instance.json'), 'utf8'))
  const save = o => (fs.writeFileSync(path.join(idir(o.id), 'instance.json'), JSON.stringify(o, null, 1)), o)
  const pub = o => ({ ...o, adminPassword: undefined, hasAdmin: !!o.adminPassword })
  const log = (id, line) => { const l = run[id]?.log || (lastLog[id] ||= []); l.push(line); if (l.length > 2000) l.shift(); emit('acevo', { id, line }) }
  const changed = id => emit('acevo', { id })

  // The server folder: chosen in Settings, else found in a Steam library.
  const serverDir = o => [o.serverDir, ...steamLibs().flatMap(l => { const c = path.join(l, 'steamapps', 'common'); try { return fs.readdirSync(c).map(d => path.join(c, d)) } catch { return [] } })]
    .find(d => d && fs.existsSync(path.join(d, EXE)))
  const json = (d, f, k) => { try { return JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))[k] || [] } catch { return [] } }
  const catalog = dir => ({ cars: json(dir, 'cars.json', 'cars'), practice: json(dir, 'events_practice.json', 'events'), race: json(dir, 'events_race_weekend.json', 'events') })

  const api = {
    list: () => fs.existsSync(base) ? fs.readdirSync(base).filter(id => { try { return checkId(id) } catch { return false } })
      .map(id => ({ ...pub(load(id)), running: !!run[id], ready: !!run[id]?.ready })).sort((a, b) => a.created - b.created) : [],
    create: name => {
      const id = Date.now().toString(36) + crypto.randomBytes(2).toString('hex')
      fs.mkdirSync(idir(id), { recursive: true })
      const used = new Set(api.list().map(o => o.port))
      let port = 9700; while (used.has(port)) port += 100
      return pub(save({ id, created: Date.now(), name: str(name, 40) || 'AC EVO server', hostname: str(name, 80) || 'My AC EVO server', port, httpPort: 8080 + (port - 9700) / 100,
        maxPlayers: 16, password: '', adminPassword: '', ranked: false, tuning: true, cycle: true, mode: 'practice', track: '', cars: [],
        weather: 'CLEAR', dynamicWeather: false, grip: 'OPTIMUM', hour: 14, timeSpeed: 1, practiceMin: 60, qualifyMin: 10, warmupMin: 0, raceMin: 20, raceLaps: 0, autoRestart: true, serverDir: '' }))
    },
    update: (id, p = {}) => {
      if (run[id]) throw new Error('Stop the server before changing its settings')
      const o = load(id), n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(+v) || 0))
      if ('name' in p) o.name = str(p.name, 40) || o.name
      if ('hostname' in p) o.hostname = str(p.hostname, 80) || o.hostname
      if ('password' in p) o.password = str(p.password, 40)
      if (p.adminPassword) o.adminPassword = encrypt(str(p.adminPassword, 40))
      for (const k of ['ranked', 'tuning', 'cycle', 'dynamicWeather', 'autoRestart', 'autoPublic']) if (k in p) o[k] = !!p[k]
      if ('port' in p) o.port = n(p.port, 1024, 65535)
      if ('httpPort' in p) o.httpPort = n(p.httpPort, 1024, 65535)
      if ('maxPlayers' in p) o.maxPlayers = n(p.maxPlayers, 1, 64)
      for (const [k, hi] of [['practiceMin', 600], ['qualifyMin', 120], ['warmupMin', 30], ['raceMin', 600], ['raceLaps', 200]]) if (k in p) o[k] = n(p[k], 0, hi)
      if ('hour' in p) o.hour = n(p.hour, 0, 23)
      if ('timeSpeed' in p && [1, 2, 4, 8, 16, 32, 64, 128].includes(+p.timeSpeed)) o.timeSpeed = +p.timeSpeed
      if (['practice', 'race'].includes(p.mode)) o.mode = p.mode
      if (WEATHER.includes(p.weather)) o.weather = p.weather
      if (['GREEN', 'FAST', 'OPTIMUM'].includes(p.grip)) o.grip = p.grip
      if ('track' in p) o.track = str(p.track, 200)
      if (Array.isArray(p.cars)) { o.cars = p.cars.map(c => str(c, 100)).filter(Boolean); if (!o.cars.length) throw new Error('Pick at least one car') }
      if ('serverDir' in p) {
        if (p.serverDir && !fs.existsSync(path.join(String(p.serverDir), EXE))) throw new Error(`No ${EXE} in that folder`)
        o.serverDir = String(p.serverDir || '')
      }
      if (o.port === o.httpPort) throw new Error('The game port and the HTTP port must differ')
      return pub(save(o))
    },
    remove: id => { if (run[id]) throw new Error('Stop the server first'); fs.rmSync(idir(checkId(id)), { recursive: true, force: true }); delete lastLog[id]; return true },
    dir: id => serverDir(load(id)) || idir(checkId(id)),
    // Tracks and cars this server program offers, for Settings.
    catalog: id => { const d = serverDir(load(id)); return { found: !!d, dir: d || null, ...catalog(d || '') } },
    status: id => { const o = load(id), s = run[id]; return { ...pub(o), running: !!s, ready: !!s?.ready, since: s?.since, address: s?.address, log: s?.log || lastLog[id] || [], installed: !!serverDir(o), steamApp: APP, playit: !!playitSecret() } },

    start: async id => {
      const o = load(id)
      if (run[id]) return true
      if (process.platform !== 'win32') throw new Error('The AC EVO server runs on Windows only')
      const dir = serverDir(o)
      if (!dir) throw new Error('Install "Assetto Corsa EVO Dedicated Server" from Steam (Library → Tools) first, then press Start again')
      const clash = Object.keys(run).map(load).find(x => [x.port, x.httpPort].some(p => [o.port, o.httpPort].includes(p)))
      if (clash) throw new Error(`${clash.name} already uses port ${o.port} or ${o.httpPort}. Pick other ports in Settings.`)
      const [server, season] = docs(o, decrypt(o.adminPassword || ''), catalog(dir))
      const s = run[id] = { log: [], crashes: [], since: Date.now() }; lastLog[id] = []; changed(id)
      log(id, `Starting ${season.event.track} ${season.event.layout} on port ${o.port} (TCP and UDP), HTTP ${o.httpPort}…`)
      s.child = spawn(path.join(dir, EXE), ['-serverconfig', payload(server), '-seasondefinition', payload(season)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      // No documented "ready" line: up after the first output, or 15 s without exiting.
      const up = () => { if (!s.ready && run[id] === s) { s.ready = true; changed(id); if (o.autoPublic && !s.address) api.share(id).catch(e => log(id, `Public address failed: ${e.message}`)) } }
      const timer = setTimeout(up, 15e3)
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { log(id, l); up() })
      s.child.stdout.on('data', out); s.child.stderr.on('data', out)
      s.child.on('error', e => log(id, e.message))
      s.child.on('exit', c => {
        clearTimeout(timer); lastLog[id] = s.log; s.log.push(`AC EVO server stopped (${c})`); delete run[id]; s.forward?.close(); changed(id)
        if (s.restart) return api.start(id).catch(e => log(id, e.message))
        const recent = s.crashes.filter(t => Date.now() - t < 600e3) // crash: start again, at most 3 times in 10 minutes
        if (s.stopping || !c || !load(id).autoRestart || recent.length >= 3) return
        log(id, 'The server crashed. Starting it again in 5 seconds…')
        setTimeout(() => !run[id] && api.start(id).then(() => run[id] && (run[id].crashes = [...recent, Date.now()])).catch(e => log(id, e.message)), 5000)
      })
      return true
    },
    stop: (id, restart = false) => {
      const s = run[id]; if (!s) return true
      s.stopping = true; s.restart = restart
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(s.child.pid), '/T', '/F'], { windowsHide: true })
      else s.child.kill()
      return true
    },
    restart: id => run[id] ? api.stop(id, true) : api.start(id),
    running: () => Object.keys(run),

    // Players need TCP and UDP on one port (and the HTTP port for the lobby): router forwarding, else a playit.gg "both" tunnel.
    share: async id => {
      const s = run[id], o = load(id)
      if (!s) throw new Error('Start the server first')
      if (s.address) return s.address
      if (!o.autoPublic) save({ ...o, autoPublic: true })
      const router = forward()
      if (router) {
        log(id, 'Asking your router to forward the ports (UPnP)…')
        s.forward = await router([{ port: o.port, protocol: 'TCP' }, { port: o.port, protocol: 'UDP' }, { port: o.httpPort, protocol: 'TCP' }], o.name)
        if (!run[id]) { s.forward.close(); throw new Error('The server stopped') }
        s.address = `${s.forward.ip}:${o.port}`
        log(id, `Your router forwards ports ${o.port} (TCP and UDP) and ${o.httpPort} to this PC. The server shows in the in-game server list. If friends can't join, allow ${EXE} through Windows Firewall.`)
      } else {
        const secret = playitSecret()
        if (!secret) throw new Error('Link a free playit.gg account, or choose router port forwarding (UPnP), in Settings → Accounts')
        log(id, 'Opening playit.gg tunnel…')
        await pit.startAgent(secret, l => log(id, l))
        s.address = await pit.tunnel(secret, { name: `mm-acevo-${id}`, localPort: o.port, kind: 'both' })
        log(id, `Public address: ${s.address}`)
      }
      changed(id)
      return s.address
    },
  }
  return api
}
module.exports.docs = docs
module.exports.payload = payload
