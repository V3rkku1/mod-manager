// FiveM server: downloads the recommended FXServer build and runs it. Setup (license key, recipe, players, console)
// is done in txAdmin, the web panel FXServer ships with, so none of that is rebuilt here.
// Skipped: Linux builds (fx.tar.xz), own resource manager, server.cfg editor: txAdmin covers them.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process')
const { json, bytes, extract, write } = require('./lib')
const VERSIONS = 'https://changelogs-live.fivem.net/api/changelog/versions/win32/server'
const PANEL = 'http://localhost:40120', PORT = 30120

module.exports = (dataDir, { emit = () => {}, pit, playitSecret }) => {
  const base = path.join(dataDir, 'fivem'), sdir = path.join(base, 'server') // txAdmin keeps its data next to it in fivem/txData
  let s = null, lastLog = []
  const log = line => { (s?.log || lastLog).push(line); if (s?.log.length > 2000) s.log.shift(); emit('fivem', { line }) }
  const changed = () => emit('fivem', {})

  async function prepare() {
    if (process.platform !== 'win32') throw new Error('The FiveM server runs on Windows only in Mod Manager')
    const v = await json(VERSIONS).catch(() => null), verFile = path.join(sdir, '.version'), exe = path.join(sdir, 'FXServer.exe')
    const have = fs.existsSync(exe) && fs.existsSync(verFile) && fs.readFileSync(verFile, 'utf8')
    if (v?.recommended_download && have !== v.recommended) {
      log(`Downloading FiveM server build ${v.recommended}…`)
      for (const [f, d] of Object.entries(await extract('server.zip', await bytes(v.recommended_download)))) write(sdir, f, d)
      fs.writeFileSync(verFile, v.recommended)
    }
    if (!fs.existsSync(exe)) throw new Error('Could not download the FiveM server. Check your internet connection.')
    return exe
  }

  return {
    status: () => ({ running: !!s, ready: !!s?.ready, address: s?.address, log: s?.log || lastLog, panel: PANEL, port: PORT, playit: !!playitSecret() }),
    running: () => !!s,
    start: async () => {
      if (s) return true
      s = { log: [] }; lastLog = []; changed()
      try {
        const exe = await prepare()
        if (!s) return false // stopped while downloading
        log('Starting FiveM server… txAdmin opens at ' + PANEL)
        s.child = spawn(exe, [], { cwd: sdir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
          log(l)
          if (!s.ready && /txAdmin|40120/i.test(l)) s.ready = true, changed()
        })
        s.child.stdout.on('data', out); s.child.stderr.on('data', out)
        s.child.on('exit', c => { lastLog = s?.log || []; lastLog.push(`FiveM server stopped (${c})`); s = null; changed() })
        s.child.on('error', e => { log(e.message); s = null; changed() })
      } catch (e) { lastLog = [...s?.log || [], e.message]; s = null; changed(); throw e }
      return true
    },
    // txAdmin runs the game server as a child process: stop the whole tree.
    stop: () => {
      if (!s) return true
      if (!s.child) { s = null; changed(); return true }
      spawn('taskkill', ['/pid', String(s.child.pid), '/T', '/F'], { windowsHide: true })
      return true
    },
    cmd: text => { s?.child?.stdin.write(String(text).replace(/\n/g, ' ') + '\n'); return true },
    // FiveM needs TCP and UDP on one port: a playit.gg "both" tunnel keeps them on the same public port.
    share: async () => {
      if (!s) throw new Error('Start the server first')
      if (s.address) return s.address
      const secret = playitSecret()
      if (!secret) throw new Error('Link a free playit.gg account in Settings → Accounts first (FiveM needs TCP and UDP)')
      log('Opening playit.gg tunnel…')
      await pit.startAgent(secret, log)
      s.address = await pit.tunnel(secret, { name: 'mm-fivem', localPort: PORT, kind: 'both' })
      log(`Friends join with F8 → connect ${s.address}`)
      changed()
      return s.address
    },
  }
}
