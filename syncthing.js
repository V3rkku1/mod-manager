// Built-in Syncthing for World sync with a shared group: nothing to install or set up. It runs hidden, with its own settings
// folder, only while Mod Manager runs, and is driven through its local REST API (127.0.0.1, random port, random key).
// Skipped: the release's GPG signature (the archive hashes are pinned below instead), Syncthing's own web page.
// shortcut: pinned to v2.0.0; to update, bump VERSION and copy the new hashes from that release's sha256sum.txt.asc.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), net = require('net')
const { spawn, execFile } = require('child_process')
const { unzipSync } = require('fflate')
const { bytes } = require('./lib')

const VERSION = 'v2.0.0'
const SUMS = {
  'windows-amd64': ['zip', '431db53c30e9e0d721a8b25251cd0948bb59298f01bb652ed72a74f3a382e99f'],
  'windows-arm64': ['zip', '93c94aa4ea3fb3e4d43afdffa505f899abe9deb8532ad7fb8c24acb16b64de83'],
  'linux-amd64': ['tar.gz', 'a30a4e92724607cb3f4efd9569a21c520eab16e8a3e7de4ce0fef49487f24640'],
  'macos-universal': ['zip', 'eebc830667bff8964c694706877ebe65a3fcbc5513e227acc88bd20f82e20e04'],
}
const PLATFORM = { win32: process.arch === 'arm64' ? 'windows-arm64' : 'windows-amd64', linux: process.arch === 'x64' ? 'linux-amd64' : null, darwin: 'macos-universal' }[process.platform]
const DEVICE = /^[A-Z2-7]{7}(-[A-Z2-7]{7}){7}$/

// Files of a .tar (ustar) archive: { name: data }.
const untar = buf => {
  const out = {}
  for (let i = 0; i + 512 <= buf.length;) {
    const h = buf.subarray(i, i + 512), s = (a, b) => h.toString('utf8', a, b).replace(/\0[\s\S]*$/, '')
    if (!h[0]) break
    const size = parseInt(s(124, 136).trim() || '0', 8), name = s(257, 262) === 'ustar' && s(345, 500) ? `${s(345, 500)}/${s(0, 100)}` : s(0, 100)
    out[name] = buf.subarray(i + 512, i + 512 + size); i += 512 + Math.ceil(size / 512) * 512
  }
  return out
}

module.exports = (dataDir, { kill = p => p.kill() } = {}) => {
  const dir = path.join(dataDir, 'syncthing'), home = path.join(dir, 'home')
  let proc = null, port, key, myID, ready = null

  async function binary() {
    if (!PLATFORM) throw new Error('Built-in Syncthing needs Windows, macOS or 64-bit Linux')
    const exe = path.join(dir, VERSION, process.platform === 'win32' ? 'syncthing.exe' : 'syncthing')
    if (fs.existsSync(exe)) return exe
    const [ext, sum] = SUMS[PLATFORM], name = `syncthing-${PLATFORM}-${VERSION}.${ext}`
    const data = Buffer.from(await bytes(`https://github.com/syncthing/syncthing/releases/download/${VERSION}/${name}`))
    if (crypto.createHash('sha256').update(data).digest('hex') !== sum) throw new Error('The Syncthing download is damaged (checksum mismatch). Try again.')
    const bin = Object.entries(ext === 'zip' ? unzipSync(data) : untar(zlib.gunzipSync(data))).find(([n]) => /(^|\/)syncthing(\.exe)?$/.test(n))
    if (!bin) throw new Error('No Syncthing program in the download')
    fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe + '.tmp', bin[1]); fs.chmodSync(exe + '.tmp', 0o755); fs.renameSync(exe + '.tmp', exe)
    return exe
  }
  const freePort = () => new Promise((ok, no) => { const s = net.createServer().on('error', no).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)) }) })
  const api = async (method, route, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/rest/${route}`, { method, signal: AbortSignal.timeout(30e3),
      headers: { 'X-API-Key': key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
    if (!r.ok) throw new Error(`Syncthing: ${(await r.text()).trim() || `HTTP ${r.status}`}`)
    return /json/.test(r.headers.get('content-type') || '') ? r.json() : null
  }

  // A Syncthing left running by an earlier app run (crash, force close, update) holds the settings folder, so a new one
  // exits at once. Only our own copy (matched by its full path) is stopped: never a Syncthing the user runs themselves.
  const killStale = exe => new Promise(ok => process.platform === 'win32'
    // Matched by the program's folder or the --home it was started with (an exact path compare missed it on some PCs).
    ? execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='syncthing.exe'" | Where-Object { ($_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${dir.toLowerCase().replace(/'/g, "''")}')) -or ($_.CommandLine -and $_.CommandLine.ToLower().Contains('${home.toLowerCase().replace(/'/g, "''")}')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 20e3 }, () => ok())
    : execFile('pkill', ['-f', `${exe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} serve`], () => ok()))
  const launch = async exe => {
    key = crypto.randomBytes(18).toString('hex'); port = await freePort()
    const p = proc = spawn(exe, ['serve', `--home=${home}`, `--gui-address=127.0.0.1:${port}`, `--gui-apikey=${key}`, '--no-browser', '--no-upgrade', '--no-restart'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, STNODEFAULTFOLDER: '1' } })
    let out = ''; const keep = d => { out = (out + d).slice(-2000) }; p.stdout.on('data', keep); p.stderr.on('data', keep)
    p.on('exit', () => { if (proc === p) proc = null, ready = null })
    for (let i = 0; ; i++) {
      if (proc !== p) throw Object.assign(new Error(`Syncthing stopped while starting${out.trim() ? `: ${out.trim().split('\n').pop().slice(0, 200)}` : ''}`), { early: true })
      if (await api('GET', 'system/ping').then(() => true, () => false)) break
      if (i > 120) throw new Error('Syncthing did not start')
      await new Promise(r => setTimeout(r, 250))
    }
    p.stdout.removeAllListeners('data').resume(); p.stderr.removeAllListeners('data').resume() // keep draining, stop keeping
  }
  // Starts Syncthing once (downloads it the first time); later calls wait for the same start.
  const start = () => ready ||= (async () => {
    const exe = await binary()
    fs.mkdirSync(home, { recursive: true })
    // Up to 3 tries: the lock of a stopped copy can take a moment to be released.
    for (let i = 0; ; i++) {
      const e = await launch(exe).then(() => null, e => e)
      if (!e) break
      if (!e.early || i === 2) throw /acquire lock/i.test(e.message) ? new Error('Another Syncthing is using Mod Manager\'s Syncthing folder and could not be stopped. Restart the PC, or end syncthing.exe in Task Manager, then try again.') : e
      await killStale(exe); await new Promise(r => setTimeout(r, 2000 * (i + 1)))
    }
    // No usage-report question, no browser, no self-update (the app pins the version), no crash reports.
    // No router port forwarding (natEnabled): Syncthing's own UPnP forwards stayed on the router after it stopped. Friends still
    // connect through Syncthing's relays and discovery.
    await api('PATCH', 'config/options', { urAccepted: -1, startBrowser: false, autoUpgradeIntervalH: 0, crashReportingEnabled: false, natEnabled: false })
    myID = (await api('GET', 'system/status')).myID
    return myID
  })().catch(e => { ready = null; throw e })

  return {
    DEVICE,
    running: () => !!proc,
    id: start,
    // Share folder `id` (the same id on every member's PC) at `folder` with these devices ([{ id, name }]); devices are added too.
    async share(id, label, folder, devices) {
      await start()
      devices = devices.filter(d => DEVICE.test(d.id) && d.id !== myID)
      const devTpl = await api('GET', 'config/defaults/device')
      for (const d of devices) await api('PUT', `config/devices/${d.id}`, { ...devTpl, deviceID: d.id, name: d.name })
      const have = await api('GET', `config/folders/${encodeURIComponent(id)}`).catch(() => null)
      const ids = new Set([myID, ...devices.map(d => d.id), ...(have?.devices || []).map(d => d.deviceID)])
      fs.mkdirSync(folder, { recursive: true })
      await api('PUT', `config/folders/${encodeURIComponent(id)}`, { ...(have || await api('GET', 'config/defaults/folder')), id, label, path: folder, type: 'sendreceive',
        devices: [...ids].map(deviceID => ({ ...(have?.devices || []).find(x => x.deviceID === deviceID), deviceID })) })
    },
    // State of a shared folder: this PC's copy (state, bytes still needed) and each other device (connected, % it has).
    async status(id) {
      await start()
      const [f, st, conns] = await Promise.all([api('GET', `config/folders/${encodeURIComponent(id)}`), api('GET', `db/status?folder=${encodeURIComponent(id)}`), api('GET', 'system/connections')])
      const names = Object.fromEntries((await api('GET', 'config/devices')).map(d => [d.deviceID, d.name]))
      const peers = await Promise.all(f.devices.filter(d => d.deviceID !== myID).map(async d => ({ id: d.deviceID, name: names[d.deviceID] || d.deviceID.slice(0, 7),
        connected: !!conns.connections?.[d.deviceID]?.connected, completion: (await api('GET', `db/completion?folder=${encodeURIComponent(id)}&device=${d.deviceID}`).catch(() => null))?.completion ?? 0 })))
      return { state: st.state, needBytes: st.needBytes, globalBytes: st.globalBytes, peers }
    },
    unshare: id => proc ? api('DELETE', `config/folders/${encodeURIComponent(id)}`) : Promise.resolve(),
    scan: id => start().then(() => api('POST', `db/scan?folder=${encodeURIComponent(id)}`)),
    // Wait until this PC has everything the connected devices have (or nobody is connected to get it from).
    async waitSynced(id, log, timeoutMs = 10 * 60e3, prog = () => {}) {
      await api('POST', `db/scan?folder=${encodeURIComponent(id)}`).catch(() => {})
      for (const end = Date.now() + timeoutMs, startAt = Date.now(), said = new Set(); ;) {
        const s = await this.status(id), on = s.peers.filter(p => p.connected)
        if (!on.length && Date.now() - startAt > 15e3) return { offline: true } // give the connections a moment to come up
        if (on.length && s.state === 'idle' && !s.needBytes) return { offline: false }
        if (Date.now() > end) throw new Error('Syncthing is still downloading the world; try again in a moment')
        const pct = Math.floor((1 - s.needBytes / (s.globalBytes || 1)) * 100) // one console line per new percent, not one every 2 s
        if (s.needBytes) prog(`Getting the world from ${on.map(p => p.name).join(', ') || 'friends'}`, pct)
        if (s.needBytes && !said.has(pct)) said.add(pct), log?.(`Getting the newest world from ${on.map(p => p.name).join(', ') || 'friends'}… ${pct}%`)
        await new Promise(r => setTimeout(r, 2000))
      }
    },
    stop: () => { if (proc) kill(proc), proc = null; ready = null },
  }
}
module.exports.untar = untar
module.exports.DEVICE = DEVICE
