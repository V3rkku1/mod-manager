// Mod manager core: profiles on disk + per-site sources. Skipped: database, cache layer, download queue.
const fs = require('fs'), fsp = fs.promises, path = require('path'), os = require('os'), zlib = require('zlib')
const { spawn, execFile, execFileSync } = require('child_process')
const net = require('net')
const { zipSync, unzipSync, strToU8, strFromU8, Zip, ZipDeflate } = require('fflate')
const { finished } = require('stream/promises')
const { json, get, q, inside, write, remove, walk, pool } = require('./lib')
const MC = require('./mc'), auth = require('./auth'), tunnel = require('./tunnel'), upnp = require('./upnp'), lib = require('./lib')
const crypto = require('crypto')
const Social = require('./social')

const TS = 'https://thunderstore.io', MR = 'https://api.modrinth.com/v2'
// GitHub OAuth App (device flow) for "Sign in with GitHub": its public Client ID, no secret. Empty = manual token only.
const GH_CLIENT_ID = process.env.MM_GITHUB_CLIENT_ID || 'Ov23liNhveRh6UJlNsFE'
// Which sites each profile type can install from; first is the default.
const SOURCES = { steam: ['workshop'], modio: ['modio'], thunderstore: ['thunderstore'], modrinth: ['modrinth', 'curseforge', 'github'], curseforge: ['curseforge'], nexus: ['nexus'], gamebanana: ['gamebanana'], terraria: ['workshop'] }
const ID = { thunderstore: /^[\w.-]+-\w+$/, modrinth: /^\w+$/, curseforge: /^\d+$/, nexus: /^\d+$/, gamebanana: /^\d+$/, workshop: /^\d+$/, modio: /^\d+$/, github: /^[\w.+-]+$/ }
const GAME = { steam: /^\d+$/, modio: /^\d+$/, thunderstore: /^[\w-]+$/, curseforge: /^\d+$/, nexus: /^\w+$/, gamebanana: /^\d+$/, terraria: /^terraria$/ }
const VER = /^[\w.+-]+$/
// Shared codes and files carry configs only: a .dll/.exe in one would run inside the game.
const { CF_FILE } = require('./sources/curseforge')
const CFG = /\.(cfg|json5?|txt|ya?ml|toml|ini|xml|properties|conf|snbt)$/i
const CONFIG_DIR = { thunderstore: 'BepInEx/config', modrinth: 'config', terraria: 'ModConfigs' }
// tModLoader keeps mods in Documents (or OneDrive Documents) on Windows.
const tmlDir = () => [path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'OneDrive', 'Documents')]
  .map(d => path.join(d, 'My Games', 'Terraria', 'tModLoader')).find(d => fs.existsSync(d))
// Write to a temp file then rename, so a crash never leaves half-written JSON.
// Minecraft "server list ping" through an address: proves friends can reach the server, not only that a tunnel is up.
// "host" alone uses the SRV record (playit.gg addresses), like the game does.
async function pingMc(address, timeout = 8000) {
  let [host, port] = address.split(/:(?=\d+$)/)
  if (!port) try { const [r] = await require('dns').promises.resolveSrv(`_minecraft._tcp.${host}`); host = r.name; port = r.port } catch { port = 25565 }
  const varint = n => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x) } while (n); return Buffer.from(b) }
  const packet = (...parts) => { const d = Buffer.concat(parts); return Buffer.concat([varint(d.length), d]) }
  const port16 = Buffer.alloc(2); port16.writeUInt16BE(+port)
  const t = Date.now()
  return new Promise((ok, fail) => {
    const c = net.connect(+port, host), chunks = []
    c.setTimeout(timeout, () => { c.destroy(); fail(new Error('no answer within 8 s')) })
    c.on('error', e => fail(new Error(e.code === 'ECONNREFUSED' ? 'connection refused' : e.message)))
    c.on('close', () => fail(new Error(chunks.length ? 'answered, but not like a Minecraft server' : 'closed the connection without answering')))
    c.on('connect', () => c.write(Buffer.concat([packet(varint(0), varint(47), varint(Buffer.byteLength(host)), Buffer.from(host), port16, varint(1)), packet(varint(0))])))
    c.on('data', d => {
      chunks.push(d); const b = Buffer.concat(chunks); let i = 0
      const rv = () => { let n = 0, s = 0, x; do { if (i >= b.length) throw 0; x = b[i++]; n |= (x & 0x7f) << s; s += 7 } while (x & 0x80); return n }
      try {
        const len = rv(); if (b.length < i + len) return // more to come
        rv(); const sl = rv(), j = JSON.parse(b.toString('utf8', i, i + sl))
        c.destroy(); ok({ ms: Date.now() - t, online: j.players?.online ?? 0, max: j.players?.max, version: j.version?.name })
      } catch (e) { if (e !== 0) c.destroy(), fail(new Error('answered, but not like a Minecraft server')) }
    })
  })
}
// Same size and modification time (or the same hard link): treated as the same file, so it isn't copied again.
const sameFile = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return x.size === y.size && (x.ino === y.ino || x.mtimeMs === y.mtimeMs) } catch { return false } }
const writeAtomic = (file, text) => { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file) }
const cfgedit = require('./cfgedit')
// A zip/jar without its end record was cut off mid-download (or damaged on disk). Cached per file version (size + time).
const zipSeen = new Map()
const zipOkCached = file => {
  let st; try { st = fs.statSync(file) } catch { return false }
  const k = `${file}|${st.size}|${st.mtimeMs}|${st.ino}`; if (!zipSeen.has(k)) zipSeen.set(k, zipOk(file))
  return zipSeen.get(k)
}
const zipOk = file => {
  try {
    const fd = fs.openSync(file, 'r')
    try { const size = fs.fstatSync(fd).size, n = Math.min(size, 65557), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); return b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) >= 0 } finally { fs.closeSync(fd) }
  } catch { return false }
}
// CPU seconds used so far + memory (bytes) of a process, for the server graphs.
// shortcut: tasklist gives CPU time in whole seconds, so with 10 s samples CPU % is ±10% of one core; use PDH counters if that matters.
function procSample(pid) {
  if (process.platform === 'win32') return new Promise(res => execFile('tasklist', ['/v', '/fo', 'csv', '/nh', '/fi', `PID eq ${pid}`], { windowsHide: true }, (e, out) => {
    const c = String(out).match(/"[^"]*"/g)?.map(x => x.slice(1, -1)); if (e || !c || c.length < 8) return res(null)
    // CPU time is h:mm:ss, but the separator follows the Windows locale (Finnish: 0.00.12), so split on any non-digit.
    res({ cpu: c[7].split(/\D+/).filter(Boolean).reduce((t, x) => t * 60 + +x, 0), mem: parseInt(c[4].replace(/\D/g, ''), 10) * 1024 })
  }))
  try {
    const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '), rss = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)
    return Promise.resolve({ cpu: (+st[11] + +st[12]) / 100, mem: +rss[1] * 1024 })
  } catch { return Promise.resolve(null) }
}
// TPS from the answer to the server's tps command: Paper "tps", Forge "forge tps", NeoForge "neoforge tps", vanilla 1.20.3+ "tick query".
const TPS_LINE = /TPS from last|Mean tick time|Mean TPS|\bTPS \(|Target tick rate|Average time per tick|Percentiles: P50|The game is (running|sprinting|frozen)/
const tpsOf = l => {
  let m
  if ((m = l.match(/TPS from last[^:]*:\s*\D*([\d.]+)/))) return Math.min(20, +m[1])
  if ((m = l.match(/Overall.*?Mean TPS: ([\d.]+)|Overall: ([\d.]+) TPS/))) return Math.min(20, +(m[1] || m[2]))
  if ((m = l.match(/Average time per tick: ([\d.]+) ?ms/))) return Math.min(20, 1000 / Math.max(+m[1], 0.001))
  return null
}
const verGe = (v, w) => { const a = v.split('.').map(Number), b = w.split('.').map(Number); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return true }
const url = s => typeof s === 'string' && (s.startsWith('https://') || (/^data:image\/(png|jpeg|webp);base64,/.test(s) && s.length < 400e3)) ? s : undefined
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')

const minecraftDir = () => process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), '.minecraft')
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/minecraft')
  : path.join(os.homedir(), '.minecraft')

// Prism Launcher / MultiMC install: { exe, args, data, cfg } or null. `custom` (the executable) overrides detection.
// shortcut: MultiMC is treated as portable (data next to the exe) except the Linux package; forks work through a custom path.
function findLauncher(kind, custom) {
  const h = os.homedir(), env = process.env, win = process.platform === 'win32', mac = process.platform === 'darwin', ok = f => f && fs.existsSync(f)
  if (kind === 'multimc') {
    const exe = [custom, ...(win ? [] : mac ? ['/Applications/MultiMC.app/Contents/MacOS/MultiMC'] : ['/usr/bin/multimc', '/opt/multimc/run.sh'])].find(ok)
    return exe && { exe, args: [], cfg: 'multimc.cfg', data: exe === '/usr/bin/multimc' ? path.join(h, '.local/share/multimc') : path.dirname(exe) }
  }
  const native = win ? path.join(env.APPDATA || h, 'PrismLauncher') : mac ? path.join(h, 'Library/Application Support/PrismLauncher') : path.join(h, '.local/share/PrismLauncher')
  const exe = [custom, ...(win
    ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs/PrismLauncher/prismlauncher.exe'), env.ProgramFiles && path.join(env.ProgramFiles, 'PrismLauncher/prismlauncher.exe'), path.join(h, 'scoop/apps/prismlauncher/current/prismlauncher.exe')]
    : mac ? ['/Applications/Prism Launcher.app/Contents/MacOS/prismlauncher', path.join(h, 'Applications/Prism Launcher.app/Contents/MacOS/prismlauncher')]
    : ['/usr/bin/prismlauncher', '/usr/local/bin/prismlauncher', path.join(h, '.local/bin/prismlauncher')])].find(ok)
  if (exe) return { exe, args: [], cfg: 'prismlauncher.cfg', data: fs.existsSync(path.join(path.dirname(exe), 'portable.txt')) ? path.dirname(exe) : native }
  const flat = path.join(h, '.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher')
  if (process.platform === 'linux' && fs.existsSync(flat)) return { exe: 'flatpak', args: ['run', 'org.prismlauncher.PrismLauncher'], cfg: 'prismlauncher.cfg', data: flat }
  return null
}

// Running Minecraft (java) started by another launcher with --gameDir <dir>: its pid, or null.
function gamePid(dir) {
  const norm = t => process.platform === 'win32' ? t.replace(/\//g, '\\').toLowerCase() : t
  const args = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name like 'java%'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`]]
    : ['ps', ['-eo', 'pid=,args=']]
  return new Promise(ok => execFile(...args, { windowsHide: true, timeout: 15e3 }, (err, out) => {
    const line = !err && out.split('\n').map(norm).find(l => /java/i.test(l) && /--gamedir/i.test(l) && l.includes(norm(dir)))
    ok(line ? +line.trim().split(/\s+/)[0] : null)
  }))
}
const killTree = pid => process.platform === 'win32' ? spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }) : process.kill(pid)

// Steam libraries -> installed games, from libraryfolders.vdf + appmanifest_*.acf (Windows only).
let libsCache, libsAt = 0
function steamLibs() {
  if (process.platform !== 'win32') return []
  if (Date.now() - libsAt < 60e3) return libsCache // asked for every Workshop item; registry lookups are slow
  libsAt = Date.now(); return libsCache = findSteamLibs()
}
function findSteamLibs() {
  // Steam's folder: the registry (per user, then the machine-wide install key), else the usual install folders.
  const reg = (key, v) => { try { return execFileSync('reg', ['query', key, '/v', v]).toString().match(new RegExp(`${v}\\s+REG_SZ\\s+(.+)`))[1].trim() } catch {} }
  const root = [reg('HKCU\\Software\\Valve\\Steam', 'SteamPath'), reg('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'].find(d => d && fs.existsSync(path.join(d, 'steamapps'))) || 'C:\\Program Files (x86)\\Steam'
  let vdf = ''
  try { vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8') } catch {}
  return [...new Set([root, ...[...vdf.matchAll(/"path"\s+"(.+?)"/g)].map(m => m[1].replace(/\\\\/g, '\\'))].map(l => path.normalize(l)))]
}
function steamGames() {
  return steamLibs().flatMap(lib => {
    const dir = path.join(lib, 'steamapps')
    try {
      return fs.readdirSync(dir).filter(f => /^appmanifest_\d+\.acf$/.test(f)).map(f => {
        const acf = fs.readFileSync(path.join(dir, f), 'utf8'), v = k => acf.match(new RegExp(`"${k}"\\s+"(.+?)"`))?.[1]
        return { appid: v('appid'), name: v('name'), buildid: v('buildid'), dir: path.join(dir, 'common', v('installdir') || '') }
      })
    } catch { return [] }
  })
}

// emit(event, data) pushes launcher progress/logs to the UI; encrypt/decrypt protect stored login tokens.
// Epic Games Store manifests (Windows).
function epicGames() {
  const d = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests'
  try {
    return fs.readdirSync(d).filter(f => f.endsWith('.item')).flatMap(f => {
      try { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return j.InstallLocation ? [{ name: j.DisplayName, dir: j.InstallLocation, epic: j.AppName, store: 'Epic' }] : [] } catch { return [] }
    })
  } catch { return [] }
}
// GOG Galaxy / offline installers register games here (Windows).
function gogGames() {
  if (process.platform !== 'win32') return []
  try {
    const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', '/s']).toString()
    return out.split(/\r?\n\r?\n/).flatMap(b => {
      const v = k => b.match(new RegExp(`^\\s+${k}\\s+REG_SZ\\s+(.+)$`, 'm'))?.[1]?.trim()
      return v('path') && v('gameName') ? [{ name: v('gameName'), dir: v('path'), exe: v('exe'), store: 'GOG' }] : []
    })
  } catch { return [] }
}
// The Steam game whose folder holds target (the target is often a subfolder such as Data/ or BepInEx/plugins).
const gameAt = (target, games = steamGames()) => { const t = path.resolve(target).toLowerCase() + path.sep
  return games.find(g => g.buildid && t.startsWith(path.resolve(g.dir).toLowerCase() + path.sep)) }
const allGames = () => [...steamGames().map(g => ({ ...g, store: 'Steam' })), ...epicGames(), ...gogGames()]

// Where mods go inside the game folder, and which plugins.txt (Bethesda) a game uses. Keyed by Nexus domain; names for other sites.
const PRESETS = [
  { domain: 'skyrimspecialedition', name: 'skyrimspecialedition', sub: 'Data', plugins: 'Skyrim Special Edition', star: true },
  { domain: 'skyrim', name: 'skyrim', sub: 'Data', plugins: 'Skyrim' },
  { domain: 'fallout4', name: 'fallout4', sub: 'Data', plugins: 'Fallout4', star: true },
  { domain: 'newvegas', name: 'falloutnewvegas', sub: 'Data', plugins: 'FalloutNV' },
  { domain: 'fallout3', name: 'fallout3', sub: 'Data', plugins: 'Fallout3' },
  { domain: 'oblivion', name: 'oblivion', sub: 'Data', plugins: 'Oblivion' },
  { domain: 'starfield', name: 'starfield', sub: 'Data', plugins: 'Starfield', star: true },
  { domain: 'stardewvalley', name: 'stardewvalley', sub: 'Mods' },
  { domain: 'witcher3', name: 'thewitcher3wildhunt', sub: 'Mods' },
  { domain: 'cyberpunk2077', name: 'cyberpunk2077', sub: '' },
  { domain: 'mountandblade2bannerlord', name: 'mountbladeiibannerlord', sub: 'Modules' },
  { domain: 'valheim', name: 'valheim', sub: '' },
  // Deadlock loads addon VPKs named pak01_dir.vpk … pak99_dir.vpk: Deploy numbers them (vpk), gameinfo.gi gets the addons path.
  { domain: 'deadlock', name: 'deadlock', sub: 'game/citadel/addons', vpk: true },
]
// Deadlock reads citadel/addons only when gameinfo.gi lists it; a Steam update puts the file back, so every Deploy checks.
// The game's own copy is kept once as gameinfo.gi.mm-backup.
function deadlockGameinfo(addons) {
  const f = path.join(addons, '..', 'gameinfo.gi'); let s
  try { s = fs.readFileSync(f, 'utf8') } catch { return false }
  if (/^[ \t]*"?Game"?[ \t]+"?citadel\/addons"?/m.test(s)) return true
  const nl = s.includes('\r\n') ? '\r\n' : '\n', t = s.replace(/(SearchPaths\s*\{[ \t]*\r?\n)/, `$1\t\t\tGame\t\t\t\tcitadel/addons${nl}`)
  if (t === s) return false
  if (!fs.existsSync(f + '.mm-backup')) fs.copyFileSync(f, f + '.mm-backup')
  fs.writeFileSync(f, t)
  return true
}
// Minecraft version + loader a .mrpack index asks for.
const packMc = index => {
  const d = index.dependencies || {}
  const loader = d['fabric-loader'] ? 'fabric' : d['quilt-loader'] ? 'quilt' : d.neoforge ? 'neoforge' : d.forge ? 'forge' : 'vanilla'
  return { version: d.minecraft, loader, loaderVersion: d[{ fabric: 'fabric-loader', quilt: 'quilt-loader' }[loader] || loader] }
}
// Mod IDs a jar declares (Fabric/Quilt id + provides, Forge/NeoForge modId) and those of the jars nested in it (jar-in-jar).
// Only the few metadata entries are unpacked; cached per file size + time.
const META = /^(fabric\.mod\.json|quilt\.mod\.json|META-INF\/(neoforge\.)?mods\.toml|META-INF\/jars\/[^/]+\.jar)$/
const idCache = new Map()
// Only the zip's central directory and the wanted entries are read from disk (big jars like Create are 30+ MB). Zip64 too.
function zipEntries(file, want) {
  const fd = fs.openSync(file, 'r'), read = (len, pos) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b }
  try {
    const size = fs.fstatSync(fd).size, tailAt = Math.max(0, size - 65557), tail = read(size - tailAt, tailAt), out = {}
    const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])); if (e < 0) return out
    let cdLen = tail.readUInt32LE(e + 12), cdAt = tail.readUInt32LE(e + 16)
    if (e >= 20 && tail.readUInt32LE(e - 20) === 0x07064b50) { // zip64 end-of-central-directory locator
      const z = read(56, Number(tail.readBigUInt64LE(e - 12)))
      if (z.readUInt32LE(0) === 0x06064b50) cdLen = Number(z.readBigUInt64LE(40)), cdAt = Number(z.readBigUInt64LE(48))
    }
    const cd = read(cdLen, cdAt)
    for (let i = 0; i + 46 <= cd.length && cd.readUInt32LE(i) === 0x02014b50;) {
      const nl = cd.readUInt16LE(i + 28), xl = cd.readUInt16LE(i + 30), name = cd.toString('utf8', i + 46, i + 46 + nl)
      if (want(name)) {
        let usize = cd.readUInt32LE(i + 24), csize = cd.readUInt32LE(i + 20), off = cd.readUInt32LE(i + 42)
        // Zip64 extra field (id 1): 8-byte values for the fields set to 0xFFFFFFFF, in this order.
        for (let x = i + 46 + nl; x + 4 <= i + 46 + nl + xl; x += 4 + cd.readUInt16LE(x + 2)) if (cd.readUInt16LE(x) === 1) {
          let y = x + 4
          if (usize === 0xffffffff) usize = Number(cd.readBigUInt64LE(y)), y += 8
          if (csize === 0xffffffff) csize = Number(cd.readBigUInt64LE(y)), y += 8
          if (off === 0xffffffff) off = Number(cd.readBigUInt64LE(y))
        }
        const lh = read(30, off), data = read(csize, off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28))
        out[name] = cd.readUInt16LE(i + 10) === 8 ? zlib.inflateRawSync(data) : data
      }
      i += 46 + nl + xl + cd.readUInt16LE(i + 32)
    }
    return out
  } finally { fs.closeSync(fd) }
}
function modIds(z, deep = true) {
  const ids = new Set(), nested = new Set(), depends = new Set(), txt = n => z[n] && strFromU8(z[n])
  try { const j = JSON.parse(txt('fabric.mod.json') || 'null'); if (j?.id) ids.add(j.id); for (const x of j?.provides || []) ids.add(typeof x === 'string' ? x : x.id); for (const d of Object.keys(j?.depends || {})) depends.add(d) } catch {}
  try { const q = JSON.parse(txt('quilt.mod.json') || 'null')?.quilt_loader; if (q?.id) ids.add(q.id); for (const d of q?.depends || []) depends.add(typeof d === 'string' ? d : d.id) } catch {}
  // Forge/NeoForge: [[dependencies.x]] blocks that are mandatory / required.
  for (const n of ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']) for (const b of (txt(n) || '').split(/\[\[dependencies[^\]]*\]\]/).slice(1))
    if (/mandatory\s*=\s*true|type\s*=\s*"required"/.test(b)) { const m = b.match(/modId\s*=\s*"([^"]+)"/); if (m) depends.add(m[1]) }
  // [[dependencies]] tables also say modId: only the [[mods]] part counts.
  for (const n of ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']) for (const m of (txt(n) || '').split(/\[\[dependencies/)[0].matchAll(/^\s*modId\s*=\s*"([^"]+)"/gm)) ids.add(m[1])
  if (deep) for (const n of Object.keys(z).filter(n => n.startsWith('META-INF/jars/'))) try { for (const id of modIds(unzipSync(z[n], { filter: f => META.test(f.name) }), false).ids) nested.add(id) } catch {}
  return { ids: [...ids], nested: [...nested], depends: [...depends] }
}
const jarIds = file => {
  const st = fs.statSync(file), key = `${file}|${st.size}|${st.mtimeMs}`
  if (!idCache.has(key)) { let r = { ids: [], nested: [], depends: [] }; try { r = modIds(zipEntries(file, n => META.test(n))) } catch {}; idCache.set(key, r) }
  return idCache.get(key)
}
const startupSecs = log => {
  const mf = log.match(/Game took ([\d.]+) seconds to start/); if (mf) return Math.round(+mf[1])
  const t = l => { const m = l?.match(/^\[(\d\d):(\d\d):(\d\d)/); return m && m[1] * 3600 + m[2] * 60 + +m[3] }
  const lines = log.split('\n'), a = t(lines.find(l => t(l) != null)), b = t(lines.find(l => /Sound engine started/.test(l)))
  return a == null || b == null ? null : (b - a + 86400) % 86400
}
// Minecraft memory when you didn't set one: by how many mods are on, never more than half the PC's RAM (min 2 GB).
const autoMem = p => {
  const n = (p.mods || []).filter(m => !m.disabled).length, want = n <= 20 ? 3072 : n <= 80 ? 4096 : n <= 160 ? 6144 : 8192
  // memBoost: added after the game ran out of memory (see play), above the half-of-RAM default but within memFor's cap.
  return Math.max(2048, Math.min(want, Math.floor(os.totalmem() / 1048576 / 2 / 512) * 512)) + (p.memBoost || 0)
}
// The official Minecraft launcher's default Java flags (G1 garbage collector tuned for the game): fewer lag spikes.
const GC_FLAGS = '-XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 -XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M'
const presetOf = p => PRESETS.find(x => (p.type === 'nexus' && x.domain === p.game) || x.name === norm(p.gameName))

module.exports = (root, { emit = () => {}, encrypt = s => s, decrypt = s => s, steamWeb = { call: async () => { throw new Error('Steam sign-in works in the app only') } } } = {}) => {
  fs.mkdirSync(root, { recursive: true })
  const mcl = MC(path.join(root, '..', 'minecraft'))
  const horizon = require('./horizon')(path.join(root, '..', 'horizon'))
  const settingsFile = path.join(root, '..', 'settings.json')
  // Yours, else the app's default, else automatic; never above 75% of the PC's RAM (more starves Windows, and Prism warns
  // about memory on every launch when the setting nears the PC's total, e.g. 7 GB on an 8 GB PC).
  const memCap = () => Math.max(1024, Math.floor(os.totalmem() / 1048576 * 0.75 / 512) * 512)
  const memFor = p => Math.min(+p.launch?.maxMem || +settings().launch?.maxMem || autoMem(p), memCap())
  // Out of memory with automatic memory: the next Play gets 2 GB more (once per crash, up to the cap). Your own setting is kept.
  const memAfterOom = pid => serial(id => {
    const p = load(id), was = memFor(p)
    if (+p.launch?.maxMem || +settings().launch?.maxMem) return emit('toast', { error: true, text: `${p.name} ran out of memory (${was} MB). Raise Memory in Options.` })
    if (was >= memCap()) return emit('toast', { error: true, text: `${p.name} ran out of memory and already uses the most this PC can give (${was} MB). Close other programs or turn off big mods.` })
    p.memBoost = (p.memBoost || 0) + 2048; save(p)
    emit('toast', { text: `${p.name} ran out of memory: the next Play gives it ${memFor(p)} MB instead of ${was} MB.` })
  })(pid)
  const trash = path.join(root, '..', 'trash')
  fs.promises.rm(trash, { recursive: true, force: true }).catch(() => {}) // leftovers of a delete the app was closed during
  const settings = () => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')) } catch { return {} } }
  const dir = id => inside(root, id)
  // Per-mod staging (like Vortex): each mod installed since this version lives in files/<stage>/, so two mods can ship the same file.
  // Older mods (no m.stage) and shared configs live directly in files/.
  const files = p => path.join(dir(p.id), 'files', p.__stage || '')
  const mbase = (p, m) => path.join(dir(p.id), 'files', m?.stage || '')
  const mf = (p, m, rel) => inside(mbase(p, m), rel)
  // Game files a mod overwrote are kept in originals/ and put back when that mod file leaves the game folder.
  const origOf = (p, f) => inside(path.join(dir(p.id), 'originals'), f)
  const move = (a, b) => { fs.mkdirSync(path.dirname(b), { recursive: true }); try { fs.renameSync(a, b) } catch { fs.copyFileSync(a, b); fs.rmSync(a) } } // other drive
  const undeploy = (p, f) => { remove(p.target, f); const o = origOf(p, f); if (fs.existsSync(o)) move(o, inside(p.target, f)) }
  const stageKey = (src, id) => `${src}-${id}`.replace(/[^\w.-]/g, '_').slice(0, 120)
  // Parsed profiles stay in memory; a file changed since (time, size or inode: writeAtomic makes a new file) is read again.
  // Callers change what they get, so each gets its own copy.
  const loaded = new Map()
  const load = id => {
    const f = path.join(dir(id), 'profile.json'), st = fs.statSync(f), key = `${st.mtimeMs}|${st.size}|${st.ino}`
    let c = loaded.get(f)
    if (c?.key !== key) {
      const p = JSON.parse(fs.readFileSync(f, 'utf8'))
      for (const m of p.mods || []) m.name ||= m.title || m.id // Marketplace mods before 0.21.2 were saved without a name
      loaded.set(f, c = { key, p })
    }
    return structuredClone(c.p)
  }
  const save = p => {
    for (const m of p.mods || []) m.added ||= Date.now() // Installed tab "Newest first"
    writeAtomic(path.join(dir(p.id), 'profile.json'), JSON.stringify(p, null, 1))
    // Live share: changes reach friends only when the owner presses Send update, and friends only when they press Sync.
    // Shared group: push my mod changes to the group (debounced); syncs themselves don't re-trigger.
    if (p.shared && !inGroupSync[p.id] && modsKey(p) !== p.shared.key) {
      clearTimeout(groupT[p.id]); groupT[p.id] = setTimeout(() => groupSync(p.id).then(r => r && emit('group', { pid: p.id, changes: r.changes, failed: r.failed }), () => {}), 4000)
    }
    return p
  }
  const groupT = {}, inGroupSync = {}
  const social = Social(() => settings().githubToken, () => setSettingsRaw({ githubToken: '' }))
  const shareRev = p => crypto.createHash('sha1').update(JSON.stringify(shareData(p))).digest('hex')
  // Shared storage: each mod file (jar/zip in mods, resourcepacks, shaderpacks; .gma, .tmod) is kept once in store/<sha1>
  // and hard-linked into every profile that has it, so a pack installed twice takes no extra disk, and Modrinth downloads
  // of a file already in the store are skipped. Mod files are never edited in place, so sharing them is safe.
  const store = path.join(root, '..', 'store'), SHARE = /(^(mods|resourcepacks|shaderpacks)\/[^/]+\.(jar|zip)$)|\.(gma|tmod)$/i
  const shareMod = (p, m) => {
    if (m.stored) return
    for (const f of m.files) if (SHARE.test(f)) try {
      const full = mf(p, m, f), h = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex'), s = path.join(store, h)
      fs.mkdirSync(store, { recursive: true })
      // A store copy damaged on disk (it shares the file with every profile) is replaced by this good one.
      if (fs.existsSync(s) && (fs.statSync(s).size !== fs.statSync(full).size || (/\.(jar|zip)$/i.test(f) && !zipOk(s)))) fs.rmSync(s)
      if (!fs.existsSync(s)) fs.linkSync(full, s)
      else if (fs.statSync(s).ino !== fs.statSync(full).ino) { const tmp = full + '.mmtmp'; fs.linkSync(s, tmp); fs.renameSync(tmp, full) }
    } catch {} // other drive or no hard links: the file just stays a normal copy
    m.stored = true
  }
  // Puts a stored file at base/rel instead of downloading it; false if the store doesn't have it.
  const fromStore = (base, rel, sha1) => {
    const s = /^[0-9a-f]{40}$/.test(sha1 || '') && path.join(store, sha1)
    if (!s || !fs.existsSync(s)) return false
    if (/\.(jar|zip)$/i.test(rel) && !zipOk(s)) { fs.rmSync(s, { force: true }); return false } // a damaged stored copy is downloaded again
    const to = inside(base, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.rmSync(to, { force: true })
    try { fs.linkSync(s, to) } catch { fs.copyFileSync(s, to) }
    return true
  }
  const ctx = { files, settings, dataDir: path.join(root, '..'), steamLibs, steamGames, fromStore, steamWeb }
  const S = Object.fromEntries(Object.keys(ID).map(k => [k, require(`./sources/${k}`)(ctx)]))
  const srcOf = (p, m) => m.src || SOURCES[p.type][0]
  const vidOf = m => m.vid ?? m.version

  const create = ({ name, type, game, gameId, gameName, mc, icon, banner }) => {
    if (mc) mc = { version: mc.version, loader: mc.loader, ...(VER.test(mc.loaderVersion || '') ? { loaderVersion: mc.loaderVersion } : {}) }
    if (!SOURCES[type]) throw new Error('Unknown profile type')
    if (type === 'modrinth' ? !(mc && VER.test(mc.version) && /^\w+$/.test(mc.loader)) : !GAME[type].test(game || '') || (type === 'nexus' && !/^\d+$/.test(gameId)))
      throw new Error('Pick a game first')
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    fs.mkdirSync(dir(id), { recursive: true })
    return save({ id, name: String(name || 'Profile').slice(0, 40), type, game, gameId: gameId && String(gameId), gameName: gameName && String(gameName).slice(0, 80),
      mc: type === 'modrinth' ? mc : undefined, icon: url(icon), banner: url(banner),
      target: type === 'modrinth' ? path.join(dir(id), 'minecraft') : type === 'terraria' ? tmlDir() || '' : '', mods: [], extra: [], deployed: [] })
  }

  // After unpacking a generic archive into files/<stage>: start a FOMOD installer (returns true) or strip a leading Data/ (or Mods/) folder.
  function postInstall(p, src, id, mod, stage) {
    const sdir = path.join(dir(p.id), 'files', stage), sub = presetOf(p)?.sub
    const xml = mod.files.find(f => /(^|\/)fomod\/moduleconfig\.xml$/i.test(f))
    if (xml) {
      const pend = path.join(dir(p.id), 'files', `.fomod-${stage}`)
      fs.rmSync(pend, { recursive: true, force: true }); fs.renameSync(sdir, pend)
      p.pendingFomod = { src, id, mod, stage, root: xml.replace(/fomod\/moduleconfig\.xml$/i, '') }
      save(p)
      return true
    }
    if (sub && mod.files.length && mod.files.every(f => f.toLowerCase().startsWith(sub.toLowerCase() + '/'))) {
      const tmp = sdir + '.tmp'; fs.renameSync(sdir, tmp); fs.renameSync(path.join(tmp, mod.files[0].slice(0, sub.length)), sdir); fs.rmSync(tmp, { recursive: true, force: true })
      mod.files = mod.files.map(f => f.slice(sub.length + 1))
    }
    return false
  }
  // Installs a mod (+ required deps) into profile p in place. Returns warnings.
  const installing = new WeakMap()
  // New mods into one profile object, 6 downloads at a time (joining a group or importing a big list was one by one).
  const installMany = async (p, items, ok = () => {}, bad = () => {}) => {
    await pool(items, 6, x => installMod(p, x.src, x.id, x.v, false, x.extra).then(() => ok(x), e => bad(x, e)))
  }
  async function installMod(p, src, id, vid, deps = true, nxm, auto) {
    if (!SOURCES[p.type].includes(src)) throw new Error(`${src} mods can't go in this profile`)
    // Several installs can run at once on one p (installMany): each source gets its own copy with its stage, and a mod
    // another install is already fetching (a shared dependency) is skipped.
    const busy = installing.get(p) || installing.set(p, new Set()).get(p)
    if (p.mods.some(m => m.id === id) || busy.has(id)) return []
    busy.add(id)
    const stage = stageKey(src, id)
    fs.rmSync(path.join(dir(p.id), 'files', stage), { recursive: true, force: true })
    let r
    try { r = await S[src].install({ ...p, __stage: stage }, id, vid, nxm) } finally { busy.delete(id) }
    if (['nexus', 'curseforge', 'gamebanana'].includes(src) && p.type !== 'modrinth' && postInstall(p, src, id, r.mod, stage)) return [{ fomod: stage }]
    p.mods.push({ ...r.mod, src, stage, ...(r.deps.length ? { deps: r.deps.map(d => d.id) } : {}), ...(r.incompat?.length ? { incompat: r.incompat } : {}), ...(auto ? { auto: true } : {}) }); shareMod(p, p.mods.at(-1)); save(p)
    const warns = r.warn ? [r.warn] : []
    if (deps) for (const d of r.deps) warns.push(...await installMod(p, src, d.id, d.vid, true, undefined, true).catch(e => [`Dependency ${d.id}: ${e.message}`]))
    return warns
  }
  // Splits a modpack entry into one entry per mod (Modrinth files identified by hash, so they can be toggled and updated);
  // configs and other override files stay in the pack entry, which becomes a local "configs" entry.
  async function splitPack(p, m) {
    const sha = f => crypto.createHash('sha1').update(fs.readFileSync(mf(p, m, f))).digest('hex')
    const byHash = Object.fromEntries(m.files.filter(f => S.modrinth.PACK_FILE.test(f)).map(f => [sha(f), f]))
    const vers = Object.keys(byHash).length ? await json(`${MR}/version_files`, { 'content-type': 'application/json' },
      { method: 'POST', body: JSON.stringify({ hashes: Object.keys(byHash), algorithm: 'sha1' }) }).catch(() => ({})) : {}
    const ids = [...new Set(Object.values(vers).map(v => v.project_id))]
    // 100 ids per request: big packs would otherwise hit URL length limits and every mod would fall back to "local".
    const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100))
    const projs = Object.fromEntries((await Promise.all(chunks.map(c => json(`${MR}/projects?ids=${q(JSON.stringify(c))}`).catch(() => [])))).flat().map(x => [x.id, x]))
    for (const [h, rel] of Object.entries(byHash)) {
      const v = vers[h], pr = v && projs[v.project_id], base = path.basename(rel)
      const nm = pr ? { id: pr.id, src: 'modrinth', name: pr.title, version: v.version_number, vid: v.id, icon: pr.icon_url }
        : { id: `local:${base}`, src: 'local', name: base.replace(/\.(jar|zip)$/i, ''), version: 'local' }
      // Same mod already installed (another version): the pack's copy replaces it, two jars of one mod crash the game.
      for (const old of p.mods.filter(x => x.id === nm.id)) rmMod(p, old)
      p.mods = p.mods.filter(x => x.id !== nm.id)
      const stage = stageKey(nm.src, nm.id), sdir = path.join(dir(p.id), 'files', stage), to = inside(sdir, rel)
      fs.rmSync(sdir, { recursive: true, force: true }); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(mf(p, m, rel), to)
      p.mods.push({ ...nm, files: [rel], stage, fromPack: true, ...(m.clientOnly?.includes(rel) ? { clientOnly: [rel] } : {}), ...(m.disabled ? { disabled: true } : {}) })
      m.files = m.files.filter(f => f !== rel)
    }
    p.mods = p.mods.filter(x => x !== m)
    if (m.files.length) p.mods.push({ ...m, id: `local:${m.name} configs`, src: 'local', name: `${m.name} configs`, vid: undefined, icon: undefined, fromPack: true })
    return p
  }
  // Mods a pack can't include (CurseForge-only, e.g. FTB Quests) but links for manual download from its own files
  // (title screen layouts, readmes): curseforge.com/minecraft/mc-mods/<slug>/download/<fileId>.
  const CF_NEED = /curseforge\.com\/minecraft\/mc-mods\/([\w-]+)\/download\/(\d+)/g
  const scanNeeds = p => {
    const out = new Map()
    for (const m of p.mods.filter(m => m.fromPack)) for (const f of m.files) {
      if (!/\.(txt|json5?|toml|md|snbt|cfg|ya?ml)$/i.test(f)) continue
      let t; try { const full = mf(p, m, f); if (fs.statSync(full).size > 1e6) continue; t = fs.readFileSync(full, 'utf8') } catch { continue }
      for (const [, slug, file] of t.matchAll(CF_NEED)) if (!out.has(slug)) out.set(slug, file)
    }
    return [...out].map(([slug, file]) => ({ slug, file }))
  }
  // Install / update the profile to Modrinth modpack version v (also how a group member gets the pack a friend has).
  async function setPack(pid, id, v) {
    const p = load(pid), f = packFile(v)
    if (v.project_id && v.project_id !== id) throw new Error('That version is from another project')
    if (p.mods.length) await snapshot(pid, `Before ${p.modpack ? 'updating' : 'installing'} the modpack ${v.version_number}`)
    // Another Minecraft version can change worlds for good: back them up first.
    if (v.game_versions[0] !== p.mc.version) await backupAllWorlds(pid)
    const np = await applyPack(load(pid), unzipSync(await lib.bytes(f.url)), f.filename)
    return save({ ...np, modpack: packRef(id, v) })
  }
  // Modrinth modpack versions. Channel: a pack installed as a release only gets releases, a beta gets betas too.
  const PACK_LOADERS = ['fabric', 'quilt', 'forge', 'neoforge'], PACK_RANK = { release: 1, beta: 2, alpha: 3 }
  const packRef = (id, v) => ({ id, vid: v.id, version: v.version_number, type: v.version_type, date: v.date_published })
  const packLatest = async (id, type) => {
    const vs = await json(`${MR}/project/${q(id)}/version`), v = vs.find(v => PACK_RANK[v.version_type] <= PACK_RANK[type || 'release']) || (!type && vs[0])
    if (!v && !type) throw new Error('This modpack has no versions')
    return v
  }
  const packFile = v => v.files.find(f => f.primary) || v.files[0]
  // A newer version than the installed one (by date: a re-ordered or deleted version never offers a downgrade), with what changes.
  async function packNewer(p) {
    const m = p.modpack, v = m && await packLatest(m.id, m.type || 'release')
    if (!v || v.id === m.vid || (m.date && Date.parse(v.date_published) <= Date.parse(m.date))) return null
    return { version: v.version_number, vid: v.id, mc: v.game_versions[0], mcNow: p.mc.version, changelog: (v.changelog || '').slice(0, 4000) }
  }
  // New instance from an unpacked .mrpack. A failed download must not leave a half-made, empty instance behind.
  async function packInstance(zip, file, name) {
    const index = JSON.parse(strFromU8(zip['modrinth.index.json'] || strToU8('{}')))
    const p = create({ name: name || index.name, type: 'modrinth', mc: packMc(index) })
    try { return { profile: save(await applyPack(p, zip, file)), failed: [] } } catch (e) { fs.rmSync(dir(p.id), { recursive: true, force: true }); throw e }
  }
  // Installs a .mrpack into p, or updates the pack p already has (a friend's newer .mrpack):
  // mod files p already has (same sha1) are kept and not downloaded again; mods from the earlier pack that this one dropped are removed.
  async function applyPack(p, zip, file) {
    const index = JSON.parse(strFromU8(zip['modrinth.index.json'] || strToU8('{}'))), mc = packMc(index)
    const sha = d => crypto.createHash('sha1').update(d).digest('hex'), have = new Map()
    for (const m of p.mods) for (const f of m.files) if (S.modrinth.PACK_FILE.test(f)) try { have.set(sha(fs.readFileSync(mf(p, m, f))), m) } catch {}
    const want = new Set([...(index.files || []).map(f => f.hashes?.sha1),
      ...Object.entries(zip).filter(([n]) => S.modrinth.PACK_FILE.test(n.replace(/^(client-)?overrides\//, ''))).map(([, d]) => sha(d))])
    const skip = new Set([...have.keys()].filter(h => want.has(h))), keep = new Set([...skip].map(h => have.get(h)))
    // Same Modrinth project, other version: keep yours if it is newer than the pack's (by publish date), else the pack's replaces it.
    const byId = new Map(p.mods.filter(m => m.vid).map(m => [m.id, m])), newer = []
    const pairs = (index.files || []).filter(f => !skip.has(f.hashes?.sha1)).map(f => {
      const [, pid, vid] = f.downloads?.map(u => u.match(/^https:\/\/cdn\.modrinth\.com\/data\/(\w{8})\/versions\/(\w{8})\//)).find(Boolean) || []
      const m = byId.get(pid)
      return m && m.vid !== vid && { f, m, vid }
    }).filter(Boolean)
    if (pairs.length) {
      const ids = [...new Set(pairs.flatMap(x => [x.vid, x.m.vid]))], date = {}
      for (let i = 0; i < ids.length; i += 100)
        for (const v of await json(`${MR}/versions?ids=${q(JSON.stringify(ids.slice(i, i + 100)))}`).catch(() => [])) date[v.id] = Date.parse(v.date_published)
      for (const { f, m, vid } of pairs) if (date[m.vid] > date[vid]) skip.add(f.hashes.sha1), keep.add(m), newer.push(m.name)
    }
    const before = new Map(p.mods.map(m => [m.id, m]))
    // Unique stage: the old pack's configs entry may still use the stage of a same-named file.
    const stage = `${stageKey('local', file)}-${Date.now().toString(36)}`; p.__stage = stage
    let r
    try { r = await S.modrinth.installPackData(p, zip, { id: `local:${file}`, name: index.name || file.replace(/\.mrpack$/i, ''), version: index.versionId || 'local' }, skip) }
    catch (e) { fs.rmSync(path.join(dir(p.id), 'files', stage), { recursive: true, force: true }); throw e }
    finally { delete p.__stage }
    // Only after the new files are in: drop what the earlier pack brought and this one doesn't (incl. its old configs).
    for (const m of p.mods.filter(m => m.fromPack && !keep.has(m))) rmMod(p, m)
    p.mods = p.mods.filter(m => !m.fromPack || keep.has(m)); keep.forEach(m => m.fromPack = true)
    if (VER.test(mc.version || '')) p.mc = { version: mc.version, loader: mc.loader, ...(VER.test(mc.loaderVersion || '') ? { loaderVersion: mc.loaderVersion } : {}) }
    p.mods.push({ ...r.mod, src: 'local', stage })
    await splitPack(p, p.mods.at(-1))
    for (const m of p.mods) shareMod(p, m)
    p.cfNeeds = scanNeeds(p)
    for (const m of p.mods) if (before.get(m.id)?.disabled) m.disabled = true // mods you turned off stay off after an update
    // Modrinth modpack profiles: the pack's mods come pinned, so only pack updates move them; one you unpinned stays unpinned.
    for (const m of p.mods) if (before.has(m.id) ? before.get(m.id).pinned : p.modpack && m.fromPack && !/ configs$/.test(m.id)) m.pinned = true
    // What changed, for the toast: shown once, then stays as the profile's last pack update.
    const mods = p.mods.filter(m => !/ configs$/.test(m.id)), now = new Set(p.mods.map(m => m.id))
    p.packUpdate = { name: index.name, version: index.versionId, kept: keep.size - newer.length, newer,
      added: mods.filter(m => !before.has(m.id)).map(m => m.name),
      updated: mods.filter(m => before.has(m.id) && before.get(m.id).version !== m.version).map(m => `${m.name} ${before.get(m.id).version} → ${m.version}`),
      removed: [...before.values()].filter(m => !now.has(m.id) && !/ configs$/.test(m.id)).map(m => m.name) }
    return p
  }
  const rmMod = (p, m) => m.stage ? fs.rmSync(mbase(p, m), { recursive: true, force: true }) : m.files.forEach(f => remove(files(p), f))
  const uninstall = async (pid, id) => {
    const p = load(pid), m = p.mods.find(m => m.id === id)
    if (m?.subscribed) await steamWeb.call('unsubscribe', +p.game, id) // Steam game: removing = unsubscribing
    if (m) rmMod(p, m)
    p.mods = p.mods.filter(m => m.id !== id)
    return save(p)
  }
  // Install (or switch to) a version; returns the profile with transient warnings.
  // Adds the FOMOD config (+ referenced images as data URLs) to an install result so the window can show the installer.
  const fomodOut = p => {
    const pf = p.pendingFomod
    p.warn = (p.warn || []).filter(w => !w?.fomod)
    if (!pf) return p
    const base = path.join(dir(p.id), 'files', `.fomod-${pf.stage}`)
    const raw = fs.readFileSync(inside(base, pf.root + pf.mod.files.find(f => /(^|\/)fomod\/moduleconfig\.xml$/i.test(f)).slice(pf.root.length)))
    const xml = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw[0] === 0xfe && raw[1] === 0xff ? Buffer.from(raw).swap16().toString('utf16le') : raw.toString('utf8')
    const images = {}
    for (const m of xml.matchAll(/<image\s+path="([^"]+)"/gi)) {
      const rel = pf.root + m[1].replace(/\\/g, '/'), f = pf.mod.files.find(x => x.toLowerCase() === rel.toLowerCase())
      if (f && fs.statSync(inside(base, f)).size < 600e3) images[m[1]] = `data:image/${/\.png$/i.test(f) ? 'png' : 'jpeg'};base64,` + fs.readFileSync(inside(base, f)).toString('base64')
    }
    return { ...p, fomod: { stage: pf.stage, name: pf.mod.name, xml: xml.replace(/^\uFEFF/, ''), images } }
  }
  // Local jar made for another loader or Minecraft version: Modrinth knows the jar by sha1 (loaders + game versions);
  // otherwise its metadata only tells the loader.
  async function jarCompat(p, full, data, name) {
    const { loader, version } = p.mc, fits = l => l.includes(loader) || (loader === 'quilt' && l.includes('fabric'))
    if (loader === 'vanilla') return `${name}: vanilla profiles don't load mods. Make a Fabric, Forge or NeoForge profile.`
    if (loader === 'horizon') return `${name}: Horizon doesn't load Java mods (only resource packs and shaders).`
    const v = await json(`${MR}/version_file/${crypto.createHash('sha1').update(data).digest('hex')}?algorithm=sha1`).catch(() => null)
    if (v?.loaders && v.game_versions) return fits(v.loaders) && v.game_versions.includes(version) ? null
      : `${name} is made for ${v.loaders.join('/')} ${v.game_versions.slice(-3).join(', ')}, not ${loader} ${version}. It may crash the game.`
    const z = zipEntries(full, n => /^(fabric\.mod\.json|quilt\.mod\.json|META-INF\/(neoforge\.)?mods\.toml)$/.test(n))
    const l = [...(z['fabric.mod.json'] ? ['fabric'] : []), ...(z['quilt.mod.json'] ? ['quilt'] : []), ...(z['META-INF/mods.toml'] ? ['forge', 'neoforge'] : []), ...(z['META-INF/neoforge.mods.toml'] ? ['neoforge'] : [])]
    return l.length && !fits(l) ? `${name} is a ${l[0]} mod, but this profile uses ${loader}. It won't load.` : null
  }
  // Kept on a mod across updates. channel: its update channel, so Update picks the newest version of that channel.
  const KEEP = ['disabled', 'pinned', 'note', 'auto', 'channel']
  const chanVid = async (p, m) => m.channel ? (await S[srcOf(p, m)].latest(p, m))?.vid ?? null : null
  // Replacing a mod keeps the old files aside until the new version is in, so a failed download never loses the mod.
  const install = async (pid, src, id, vid, nxm, deps = true) => {
    const old = load(pid).mods.find(m => m.id === id)
    if (!old) { const p = load(pid), warn = await installMod(p, src, id, vid, deps, nxm); return fomodOut({ ...p, warn }) }
    const p0 = load(pid), stash = path.join(dir(pid), '.stash'), moved = []
    fs.rmSync(stash, { recursive: true, force: true })
    for (const f of old.files) {
      const from = mf(p0, old, f)
      if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(inside(stash, f)), { recursive: true }); fs.renameSync(from, inside(stash, f)); moved.push(f) }
    }
    save({ ...p0, mods: p0.mods.filter(m => m.id !== id) })
    try {
      const p = load(pid), warn = await installMod(p, src, id, vid, deps, nxm)
      const m = p.mods.find(m => m.id === id)
      if (m) for (const k of KEEP) if (old[k] !== undefined) m[k] = old[k]
      if (p.pendingFomod) {
        const keep = path.join(dir(pid), 'files', `.old-${p.pendingFomod.stage}`)
        fs.rmSync(keep, { recursive: true, force: true }); if (fs.existsSync(stash)) fs.renameSync(stash, keep)
        p.pendingFomod.old = old; p.pendingFomod.moved = moved
      }
      save(p)
      if (!old.stage && !p.pendingFomod) for (const f of moved) if (!m?.files.includes(f)) remove(files(p), f) // tidy empty folders left by the old version
      return fomodOut({ ...p, warn })
    } catch (e) {
      const p = load(pid)
      for (const f of moved) { fs.mkdirSync(path.dirname(mf(p, old, f)), { recursive: true }); fs.renameSync(inside(stash, f), mf(p, old, f)) }
      save({ ...p, mods: [...p.mods.filter(m => m.id !== id), old] })
      throw e
    } finally { fs.rmSync(stash, { recursive: true, force: true }) }
  }

  // Update several mods at once: downloads run in parallel (6 at a time), each mod keeps its place in the list, and a failed
  // one gets its old version back. Nexus (FOMOD installers ask questions) updates one at a time.
  const updateMany = async (pid, ids) => {
    const p0 = load(pid), olds = p0.mods.filter(m => ids.includes(m.id)), failed = [], warn = [], failedIds = []
    if (p0.type === 'nexus') {
      for (const o of olds) await install(pid, srcOf(load(pid), o), o.id, await chanVid(load(pid), o)).then(r => warn.push(...r.warn || []), e => (failed.push(`${o.name}: ${e.message}`), failedIds.push(o.id)))
      return { profile: load(pid), failed, failedIds, warn }
    }
    const stash = path.join(dir(pid), '.stash-many'), moved = {}, key = o => stageKey('u', o.id)
    fs.rmSync(stash, { recursive: true, force: true })
    for (const o of olds) moved[o.id] = o.files.filter(f => fs.existsSync(mf(p0, o, f))).map(f => (move(mf(p0, o, f), inside(stash, `${key(o)}/${f}`)), f))
    const p = save({ ...p0, mods: p0.mods.filter(m => !ids.includes(m.id)) })
    await pool(olds, 6, o => chanVid(p, o).then(vid => installMod(p, srcOf(p0, o), o.id, vid)).then(w => warn.push(...w), e => {
      failed.push(`${o.name}: ${e.message}`); failedIds.push(o.id)
      for (const f of moved[o.id]) move(inside(stash, `${key(o)}/${f}`), mf(p, o, f))
      p.mods.push(o)
    }))
    const order = new Map(p0.mods.map((m, i) => [m.id, i]))
    for (const o of olds) {
      const m = p.mods.find(m => m.id === o.id); if (!m || m === o) continue
      for (const k of KEEP) if (o[k] !== undefined) m[k] = o[k]
      if (!o.stage) for (const f of moved[o.id]) if (!m.files.includes(f)) try { remove(files(p), f) } catch {} // tidy folders left by an old unstaged version
    }
    p.mods.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9)) // new dependencies go last
    fs.rmSync(stash, { recursive: true, force: true })
    return { profile: save(p), failed, failedIds, warn }
  }

  const configs = p => {
    const rel = CONFIG_DIR[p.type]
    return rel && p.target ? Object.fromEntries(walk(path.join(p.target, rel)).map(f => [`${rel}/${f}`, fs.readFileSync(path.join(p.target, rel, f))])) : {}
  }
  // Pictures only as https links: an uploaded icon (data: URL) would make the code thousands of characters long.
  const web = s => /^https:\/\//.test(s || '') ? s : undefined
  const shareData = p => ({ n: p.name, t: p.type, g: p.game, gi: p.gameId, gn: p.gameName, mc: p.mc, i: web(p.icon), b: web(p.banner),
    m: p.mods.filter(m => m.src !== 'local').map(m => srcOf(p, m) === SOURCES[p.type][0] ? [m.id, vidOf(m)] : [m.id, vidOf(m), srcOf(p, m)]),
    // Version locks: only when there are some, so codes and live-share revisions of unpinned profiles stay the same.
    ...(p.mods.some(m => m.pinned && m.src !== 'local') ? { pn: p.mods.filter(m => m.pinned && m.src !== 'local').map(m => m.id) } : {}) })
  // The owner's pinned mods arrive pinned (share codes, links, live share). Untrusted: only ids that are in the shared list.
  const applyPins = (p, d) => { const ids = new Set(d.m.map(([id]) => id)), pn = new Set(Array.isArray(d.pn) ? d.pn.filter(id => ids.has(id)) : []); for (const m of p.mods) if (pn.has(m.id)) m.pinned = true; return p }

  // Validates untrusted share data, creates the profile, installs pinned versions and writes shared configs.
  async function importData(d, name, cfg = {}) {
    if (!validData(d)) throw new Error('Invalid share code')
    const p = create({ name: name || d.n, type: d.t, game: d.g, gameId: d.gi, gameName: d.gn, mc: d.mc && { version: d.mc.version, loader: d.mc.loader }, icon: d.i, banner: d.b })
    const failed = []
    await installMany(p, d.m.map(([id, v, src = SOURCES[d.t][0]]) => ({ id, v, src })), undefined, (x, e) => failed.push(`${x.id}: ${e.message}`))
    for (const [rel, data] of Object.entries(cfg)) if (CFG.test(rel)) write(files(p), rel, data), p.extra.push(rel)
    if (d.s && p.type === 'modrinth' && /^[\w.-]+(:\d+)?$/.test(d.s)) addServer(p, d.s)
    save(applyPins(p, d))
    return { profile: p, failed }
  }

  // r2modman-compatible profile codes (hosted by Thunderstore, includes configs).
  const r2Yaml = p => `profileName: ${JSON.stringify(p.name)}\ngame: ${p.game}\nmods:\n` + p.mods.filter(m => m.src !== 'local').map(m => {
    const [major = 0, minor = 0, patch = 0] = vidOf(m).split('.').map(Number)
    return `  - name: ${m.id}\n    version:\n      major: ${major}\n      minor: ${minor}\n      patch: ${patch}\n    enabled: ${!m.disabled}\n`
  }).join('')
  async function importR2(key, name, game) {
    const { d, cfg } = await fetchR2(key, game)
    return importData(d, name, cfg)
  }
  async function fetchR2(key, game) {
    const text = await (await get(`${TS}/api/experimental/legacyprofile/get/${q(key)}/`)).text()
    const zip = unzipSync(Buffer.from(text.replace(/^#r2modman\s*/, ''), 'base64'))
    const yaml = strFromU8(zip['export.r2x'] || new Uint8Array())
    const g = yaml.match(/^game:\s*([\w-]+)/m)?.[1] || game
    if (!g) throw new Error('This r2modman code has no game: select a Thunderstore profile of that game first, then import')
    const mods = [...yaml.matchAll(/- name: (\S+)\s+version:\s+major: (\d+)\s+minor: (\d+)\s+patch: (\d+)/g)].map(m => [m[1], `${m[2]}.${m[3]}.${m[4]}`])
    const cfg = Object.fromEntries(Object.entries(zip).filter(([f]) => f !== 'export.r2x' && !f.endsWith('/')))
    const n = yaml.match(/^profileName:\s*(.+)$/m)?.[1]?.replace(/^"|"$/g, '')
    return { d: { n, t: 'thunderstore', g, m: mods }, cfg }
  }

  const setSettingsRaw = patch => { const s = { ...settings(), ...patch }; writeAtomic(settingsFile, JSON.stringify(s, null, 1)); return s }
  const cleanLaunch = o => Object.fromEntries(Object.entries({
    maxMem: +o.maxMem || undefined, minMem: +o.minMem || undefined, width: +o.width || undefined, height: +o.height || undefined, fullscreen: !!o.fullscreen || undefined,
    java: o.java, args: o.args, jvmArgs: o.jvmArgs, env: o.env, preLaunch: o.preLaunch, wrapper: o.wrapper, postExit: o.postExit,
  }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 2000) : v]))

  // Accounts: refresh tokens are encrypted with the OS keychain (Electron safeStorage) via encrypt/decrypt.
  const accountsFile = path.join(root, '..', 'accounts.json')
  const readAccounts = () => { try { return JSON.parse(fs.readFileSync(accountsFile, 'utf8')).map(a => ({ ...a, refresh: decrypt(a.refresh), token: decrypt(a.token) })) } catch { return [] } }
  const writeAccounts = list => fs.writeFileSync(accountsFile, JSON.stringify(list.map(a => ({ ...a, refresh: encrypt(a.refresh), token: encrypt(a.token) }))))
  const clientId = () => settings().msClientId || (() => { throw new Error('Add your Microsoft (Azure) client ID in Settings first') })()
  let pending = null
  const running = {}, logs = {}
  async function activeAccount(uuid = settings().activeAccount) {
    const list = readAccounts(), a = list.find(a => a.uuid === uuid) || list[0]
    if (!a) throw new Error('Add a Microsoft account in Settings to play')
    if (a.expires > Date.now() + 5 * 60e3) return a
    const ms = await auth.refresh(clientId(), a.refresh), mc = await auth.minecraft(ms.access_token)
    const fresh = { ...a, ...mc, refresh: ms.refresh_token || a.refresh }
    writeAccounts(list.map(x => x.uuid === a.uuid ? fresh : x))
    return fresh
  }
  // Skin + capes of one account (Minecraft services API). A change is followed by a fresh read of the profile.
  async function skinApi(uuid, method, sub, body) {
    const a = await activeAccount(uuid); if (a.uuid !== uuid) throw new Error('Account not found')
    const call = async (m = 'GET', s = '', b) => {
      const form = b instanceof FormData, r = await fetch(`https://api.minecraftservices.com/minecraft/profile${s}`, { method: m,
        headers: { authorization: `Bearer ${a.token}`, ...(b && !form ? { 'content-type': 'application/json' } : {}) }, body: form ? b : b && JSON.stringify(b) })
      if (!r.ok) throw new Error(r.status === 429 ? 'Too many skin changes. Wait a minute.' : r.status === 400 ? 'Minecraft refused this skin (64×64 or 64×32 PNG only)' : `Minecraft services answered ${r.status}`)
      return m === 'GET' ? r.json() : null
    }
    if (method) await call(method, sub, body)
    const prof = await call(), https = u => u?.replace(/^http:/, 'https:'), on = prof.skins?.find(s => s.state === 'ACTIVE')
    writeAccounts(readAccounts().map(x => x.uuid === uuid ? { ...x, skin: https(on?.url) } : x))
    return { skin: https(on?.url), variant: on?.variant?.toLowerCase() || 'classic', capes: (prof.capes || []).map(c => ({ id: c.id, name: c.alias, url: https(c.url), active: c.state === 'ACTIVE' })) }
  }
  // The singleplayer host's account: a signed-in Microsoft account (by name, else the active one), else looked up on Mojang.
  const hostAccount = async name => {
    const list = readAccounts(), a = name ? list.find(x => x.name.toLowerCase() === String(name).toLowerCase()) : list.find(x => x.uuid === settings().activeAccount) || list[0]
    if (a) return { uuid: a.uuid, name: a.name }
    if (!name || !/^\w{3,16}$/.test(name)) throw new Error('no Minecraft name given')
    const r = await json(`https://api.mojang.com/users/profiles/minecraft/${q(name)}`).catch(() => null)
    if (!/^[0-9a-f]{32}$/.test(r?.id || '')) throw new Error(`no Minecraft account named ${name}`)
    return { uuid: r.id, name: r.name }
  }
  const servers = {}
  const pit = require('./playit')(path.join(root, '..'))
  const st = require('./syncthing')(path.join(root, '..'), { kill: p => killTree(p.pid) })
  const playitSecret = () => { const v = settings().playitSecret; try { return v ? decrypt(v) : null } catch { return null } }
  // UPnP forwards that never expire (some routers) are listed here, so a crash's leftovers are removed on the next start.
  const upnpJournal = path.join(root, '..', 'upnp.json'), forward = (ports, name) => upnp.map(ports, `Mod Manager: ${name}`, { journal: upnpJournal })
  setTimeout(() => upnp.cleanup(upnpJournal).catch(() => {}), 5000).unref()
  const fivem = require('./fivem')(path.join(root, '..'), { emit, pit, playitSecret, encrypt, decrypt, forward: () => settings().tunnel === 'upnp' && forward })
  lib.progress.hook = d => emit('dl', d)
  const diff = (p, d) => {
    const have = Object.fromEntries(p.mods.filter(m => m.src !== 'local').map(m => [m.id, vidOf(m)])), want = Object.fromEntries(d.m.map(([id, v]) => [id, v]))
    return {
      add: d.m.filter(([id]) => !(id in have)).map(([id]) => id),
      change: d.m.filter(([id, v]) => id in have && have[id] !== v).map(([id]) => p.mods.find(m => m.id === id).name),
      remove: p.mods.filter(m => m.src !== 'local' && !(m.id in want)).map(m => m.name),
    }
  }
  // Share code: "MM2" + base64url(brotli(JSON)); "MM1" (deflate) from older versions still imports.
  const encodeCode = d => 'MM2' + zlib.brotliCompressSync(JSON.stringify(d), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).toString('base64url')
  const decodeCode = c => { try { const b = Buffer.from(c.slice(3), 'base64url'); return JSON.parse(c.startsWith('MM2') ? zlib.brotliDecompressSync(b) : zlib.inflateRawSync(b)) } catch { throw new Error('Invalid share code') } }
  const shortLinks = {}
  // Gist ids in links: 32 hex characters as 22 base64url ones, after G (short share link) or F (live share to follow).
  const hexId = s => /^[FG][\w-]{22}$/.test(s) ? Buffer.from(s.slice(1), 'base64url').toString('hex') : s
  const linkId = (kind, hex) => /^[0-9a-f]{32}$/.test(hex) ? kind + Buffer.from(hex, 'hex').toString('base64url') : null
  const validData = d => SOURCES[d?.t] && Array.isArray(d.m) && d.m.every(([id, v, src = SOURCES[d.t][0]] = []) => SOURCES[d.t].includes(src) && ID[src].test(id) && VER.test(v))
  // Share code (MM1…), r2modman key, or gist:<id> -> validated share data.
  async function parseShare(input) {
    // Links work too: https://…/join.html#import/<code>, modmanager://import/<code>, …#follow/<gist id>
    input = decodeURIComponent(String(input).trim()).replace(/^\S*?[#/]import\/(?=\S)/, '').replace(/^\S*?[#/]follow\/(\w+)\S*$/, 'gist:$1').replace(/^\S*?\/j#(?=\S)/, '')
    if (/^F[\w-]{22}$/.test(input)) input = 'gist:' + hexId(input)
    let d, cfg = {}, rev, owner
    if (input.startsWith('gist:')) {
      const g = await json(`https://api.github.com/gists/${q(input.slice(5))}`, { accept: 'application/vnd.github+json' })
      const f = g.files?.['modmanager.json']
      if (!f) throw new Error('Not a Mod Manager live share')
      const text = f.truncated ? await (await get(f.raw_url)).text() : f.content
      d = JSON.parse(text); rev = crypto.createHash('sha1').update(text).digest('hex'); owner = g.owner?.login
    } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input)) {
      const r = await fetchR2(input); d = r.d; cfg = r.cfg
    } else {
      if (/^G[\w-]{22}$|^MMG[0-9a-f]{20,40}$/.test(input)) { // short link: the code is kept in a gist
        const g = await json(`https://api.github.com/gists/${input[0] === 'G' ? hexId(input) : input.slice(3)}`, { accept: 'application/vnd.github+json' }), f = Object.values(g.files || {}).find(f => /^mm-share-/.test(f.filename))
        if (!f) throw new Error('This short link no longer exists')
        try { input = String(JSON.parse(f.truncated ? await (await get(f.raw_url)).text() : f.content)) } catch { throw new Error('Invalid share code') }
      }
      d = decodeCode(input)
    }
    if (!validData(d)) throw new Error('Invalid share code')
    return { d, cfg, rev, owner }
  }
  const worldBackups = pid => {
    const d = path.join(dir(pid), 'world-backups')
    return (fs.existsSync(d) ? fs.readdirSync(d) : []).map(f => f.match(/^(.+)--(\d+)\.zip$/)).filter(Boolean)
      .map(([file, world, t]) => ({ file, world, time: +t, size: fs.statSync(path.join(d, file)).size })).sort((a, b) => b.time - a.time)
  }
  // shortcut: zips in memory (fine for normal worlds up to a few hundred MB), switch to a streaming zip if huge worlds show up.
  // Zips [name in zip, file on disk] pairs straight to disk in small chunks (a multi-GB world never sits in memory), as .part
  // until complete: a failed or interrupted backup is deleted and never looks like a good one. Checks free space first.
  async function zipToFile(to, list) {
    await fsp.mkdir(path.dirname(to), { recursive: true })
    const need = list.reduce((n, [, f]) => n + fs.statSync(f).size, 0), st = await fsp.statfs(path.dirname(to)).catch(() => null)
    if (st && st.bavail * st.bsize < need + 200e6) throw new Error(`Not enough disk space for the backup (needs about ${Math.ceil(need / 1e6)} MB)`)
    const out = fs.createWriteStream(to + '.part')
    try {
      let fail
      const zip = new Zip((e, chunk, final) => { if (e) fail = e; else { out.write(chunk); if (final) out.end() } })
      const drain = () => out.writableNeedDrain && new Promise(r => out.once('drain', r))
      for (const [name, full] of list) {
        const e = new ZipDeflate(name, { level: 1 }); zip.add(e)
        for await (const c of fs.createReadStream(full, { highWaterMark: 1 << 20 })) { e.push(c); if (fail) throw fail; await drain() }
        e.push(new Uint8Array(0), true); if (fail) throw fail; await drain()
      }
      zip.end(); await finished(out)
      await fsp.rename(to + '.part', to)
    } catch (e) { out.destroy(); await fsp.rm(to + '.part', { force: true }); throw e }
  }
  // Every world changed since its last backup.
  async function backupAllWorlds(pid) {
    const p = load(pid), saves = p.target && path.join(p.target, 'saves'), done = [], failed = []
    for (const w of saves && fs.existsSync(saves) ? fs.readdirSync(saves, { withFileTypes: true }).filter(d => d.isDirectory()) : [])
      await worldBackup(pid, w.name, true).then(ok => ok && done.push(w.name), e => failed.push(`${w.name}: ${e.message}`)) // one bad world doesn't stop the rest
    return { done, failed }
  }
  async function worldBackup(pid, name, onlyChanged) {
    const p = load(pid), saves = path.join(p.target || '', 'saves')
    if (!fs.existsSync(saves) || !fs.readdirSync(saves).includes(name)) throw new Error('No such world')
    const src = path.join(saves, name), d = path.join(dir(pid), 'world-backups'), mine = worldBackups(pid).filter(b => b.world === name)
    const files = walk(src).filter(f => f !== 'session.lock')
    if (onlyChanged && mine[0] && files.every(f => fs.statSync(path.join(src, f)).mtimeMs <= mine[0].time)) return false
    await zipToFile(path.join(d, `${name}--${Date.now()}.zip`), files.map(f => [f, path.join(src, f)]))
    for (const old of mine.slice(9)) fs.rmSync(path.join(d, old.file), { force: true }) // only once the new one is complete
    return true
  }
  // Minecraft startup time from the game's own log: first line to the main menu (ModernFix's "Game took N seconds"
  // when present, else "Sound engine started", which Minecraft logs as the menu opens). Last 20 starts kept with the mods
  // that were on, so a slower start can point at the mods added since.
  const recordStartup = (q, start) => {
    const f = q.type === 'modrinth' && q.target && path.join(q.target, 'logs', 'latest.log')
    if (!f || !fs.existsSync(f) || fs.statSync(f).mtimeMs < start) return // no log from this session
    const secs = startupSecs(fs.readFileSync(f, 'utf8')); if (!secs) return
    q.startup = [...(q.startup || []).slice(-19), { at: Date.now(), secs, mods: q.mods.filter(m => !m.disabled).map(m => m.id) }]
  }
  const addPlaytime = (pid, start) => serial(id => { const q = load(id); q.playtime = (q.playtime || 0) + Math.round((Date.now() - start) / 1000); q.lastPlayed = Date.now(); try { recordStartup(q, start) } catch {}; save(q); try { pushOptions(q) } catch {} })(pid).catch(() => {})
  // Game started by the official launcher: spot it by its --gameDir (for 15 min after Play), then track it so Play shows Stop.
  const watching = {}, depNames = {}
  async function watchGame(pid, dir) {
    const token = watching[pid] = {}
    for (const end = Date.now() + 15 * 60e3; Date.now() < end && watching[pid] === token && !running[pid]; await new Promise(r => setTimeout(r, 4000))) {
      const gp = await gamePid(dir)
      if (!gp || running[pid]) continue
      const me = running[pid] = { ext: gp, child: { kill: () => killTree(gp) } }
      emit('status', { pid, text: 'Running' })
      const start = Date.now()
      while (running[pid] === me && await gamePid(dir) === gp) await new Promise(r => setTimeout(r, 4000))
      if (running[pid] === me) delete running[pid]
      addPlaytime(pid, start)
      emit('status', { pid, text: null })
      break
    }
    if (watching[pid] === token) delete watching[pid]
  }
  // Live share via a public GitHub Gist (listed on the owner's site page): needs a token with "gist" scope; friends only read,
  // so only the owner can change what followers get.
  async function publishGist(pid) {
    const p = load(pid), token = settings().githubToken
    if (p.follow) throw new Error(`Only ${p.follow.owner || 'the owner'} can update this pack. Unfollow it to share your own version.`)
    if (!token) throw new Error('Add a GitHub token (gist scope) in Settings to live-share')
    const body = JSON.stringify({ description: `Mod Manager: ${p.name}`, public: true, files: { 'modmanager.json': { content: JSON.stringify(shareData(p)) } } })
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }
    const r = p.publish
      ? await json(`https://api.github.com/gists/${q(p.publish)}`, headers, { method: 'PATCH', body }).catch(e => e.status === 404 ? null : Promise.reject(e))
      : null
    const g = r || await json('https://api.github.com/gists', headers, { method: 'POST', body })
    const cur = load(pid) // re-read: mods may have changed while uploading
    return save({ ...cur, publish: g.id, publishUser: g.owner?.login || p.publishUser, publishRev: shareRev(p) })
  }
  // ---- Shared groups: one profile kept the same for every member; anyone can add, remove, update or switch off any mod. ----
  // Each member writes the whole group state to their own public gist; apps merge every member's copy (last change per mod wins).
  const groupHead = p => ({ v: 1, n: p.name, t: p.type, g: p.game, gi: p.gameId, gn: p.gameName, mc: p.mc && { version: p.mc.version, loader: p.mc.loader },
    i: p.icon?.startsWith('https://') ? p.icon : undefined, b: p.banner?.startsWith('https://') ? p.banner : undefined })
  // f: a CurseForge file's folder + name, so members without a CurseForge API key can download it (see sources/curseforge.js).
  // mp: the Modrinth modpack itself. Its jars that aren't on Modrinth (and its configs) are local here and can't be sent
  // one by one, so friends install the same pack version and get them from it.
  const localMods = p => ({ ...(p.modpack ? { [p.modpack.id]: { src: 'modrinth', v: p.modpack.vid, off: false, mp: true, n: `${String(p.name).slice(0, 60)} (modpack)` } } : {}),
    ...Object.fromEntries(p.mods.filter(m => m.src !== 'local').map(m => [m.id, { src: srcOf(p, m), v: vidOf(m), off: !!m.disabled, ...(m.pinned ? { pin: true } : {}), n: String(m.name).slice(0, 80),
    ...(srcOf(p, m) === 'curseforge' && CF_FILE.test(m.cdn || (p.type === 'modrinth' && m.files.length === 1 ? m.files[0] : '')) ? { f: m.cdn || m.files[0] } : {}) }])) })
  const modsKey = p => JSON.stringify(localMods(p))
  // A friend's gist is untrusted: keep only valid entries, and only for the same game (and Minecraft version + loader).
  const cleanGroup = (s, p) => s && s.t === p.type && (s.g || '') === (p.game || '') && (p.type !== 'modrinth' || (s.mc?.version === p.mc.version && s.mc?.loader === p.mc.loader)) ? {
    members: Object.fromEntries(Object.entries(s.members || {}).filter(([u, m]) => Social.USER.test(u) && typeof m?.t === 'number')
      .map(([u, m]) => [u, { t: m.t, by: String(m.by || '').slice(0, 39), ...(m.del ? { del: true } : {}) }])),
    mods: Object.fromEntries(Object.entries(s.mods || {}).filter(([id, e]) => typeof e?.t === 'number' && SOURCES[p.type].includes(e.src) && ID[e.src].test(id) && VER.test(e.v))
      .map(([id, e]) => [id, { src: e.src, v: e.v, t: e.t, by: String(e.by || '').slice(0, 39), n: String(e.n || id).slice(0, 80), ...(e.off ? { off: true } : {}), ...(e.pin ? { pin: true } : {}), ...(e.del ? { del: true } : {}), ...(e.mp ? { mp: true } : {}),
        ...(e.src === 'curseforge' && CF_FILE.test(String(e.f || '')) ? { f: e.f } : {}) }])),
  } : null
  // Local jars (added as files, or downloaded on a site) never reach the group, so friends miss them and Minecraft refuses
  // to join ("mismatch"). The ones Modrinth knows (same SHA1) become normal Modrinth mods that sync like any other.
  async function identifyLocal(pid) {
    const p = load(pid), loc = p.mods.filter(m => m.src === 'local' && !m.pack && m.files.length === 1 && /^mods\/[^/]+\.jar$/i.test(m.files[0]))
    if (!loc.length) return
    const byHash = {}
    for (const m of loc) try { byHash[crypto.createHash('sha1').update(fs.readFileSync(mf(p, m, m.files[0]))).digest('hex')] = m } catch {}
    const vers = await json(`${MR}/version_files`, { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ hashes: Object.keys(byHash), algorithm: 'sha1' }) }).catch(() => ({}))
    const ids = [...new Set(Object.values(vers).map(v => v.project_id))].filter(id => !p.mods.some(m => m.id === id))
    if (!ids.length) return
    const proj = Object.fromEntries((await json(`${MR}/projects?ids=${q(JSON.stringify(ids))}`).catch(() => [])).map(x => [x.id, x]))
    let n = 0
    for (const [h, v] of Object.entries(vers)) {
      const m = byHash[h], pr = proj[v.project_id]
      if (!pr || p.mods.some(x => x.id === pr.id)) continue
      Object.assign(m, { id: pr.id, src: 'modrinth', name: pr.title, version: v.version_number, vid: v.id, icon: pr.icon_url }); n++
    }
    if (n) save(p)
  }
  // Group state vs this profile: what is missing here, what only this PC has (friends can't get it), other versions.
  const groupDiff = p => {
    const g = p.shared?.state?.mods || {}, mine = new Map(p.mods.map(m => [m.id, m])), failed = new Set(p.shared?.failed || [])
    return {
      missing: Object.entries(g).filter(([id, e]) => !e.del && (e.mp ? p.modpack?.vid !== e.v : !mine.has(id))).map(([id, e]) => ({ id, name: e.n || id, failed: failed.has(id) })),
      version: Object.entries(g).filter(([id, e]) => !e.del && !e.mp && mine.has(id) && vidOf(mine.get(id)) !== e.v).map(([id, e]) => ({ id, name: mine.get(id).name })),
      onlyHere: p.mods.filter(m => m.src === 'local' ? !(p.modpack && m.fromPack) : !g[m.id] || g[m.id].del).map(m => ({ id: m.id, name: m.name, local: m.src === 'local' })),
    }
  }
  // edit.members: invites / kicks / leaving, as member entries. Returns { profile, changes: [{ by, text }], failed, left }.
  // Play, the 30 s tick, Sync now and the save debounce each queued a full sync behind the profile's other jobs, so Play
  // waited for one sync and then ran another. A call while one is still waiting in the queue joins it instead.
  const groupNext = {}
  const groupSync = (pid, step) => {
    if (groupNext[pid]) return step && groupNext[pid].steps.push(step), groupNext[pid].p
    const steps = step ? [step] : []
    const p = serial(id => (delete groupNext[pid], groupSyncRaw(id, {}, t => steps.forEach(f => f(t)))))(pid)
    groupNext[pid] = { p, steps }
    return p
  }
  async function groupSyncRaw(pid, edit = {}, step = () => {}) {
    if (!load(pid).shared) return null
    inGroupSync[pid] = true
    try {
      await identifyLocal(pid).catch(() => {})
      let p = load(pid)
      const g = p.shared, me = await social.me(), now = Date.now(), last = g.state?.mods || {}, mods = { ...last }, skip = new Set(g.failed || [])
      // My own changes since the last sync become timestamped entries (mods that failed to install here are not removals).
      let cur = localMods(p)
      const mine = []
      for (const [id, e] of Object.entries(cur)) {
        const l = last[id]; if (l && !l.del && l.v === e.v && l.src === e.src && !!l.off === e.off && !!l.pin === !!e.pin) continue
        mods[id] = { ...e, t: now, by: me }
        mine.push({ by: me, text: !l || l.del ? `added ${e.n}` : l.v !== e.v ? `updated ${e.n}` : !!l.off !== e.off ? `switched ${e.off ? 'off' : 'on'} ${e.n}` : `${e.pin ? 'pinned' : 'unpinned'} ${e.n}` })
      }
      for (const [id, l] of Object.entries(last)) if (!l.del && !cur[id] && !skip.has(id)) mods[id] = { src: l.src, v: l.v, n: l.n, t: now, by: me, del: true }, mine.push({ by: me, text: `removed ${l.n || id}` })
      if (!g.state) mine.splice(0, mine.length, { by: me, text: 'made the group' }) // not one line per existing mod
      const members = Social.lww(g.state?.members, edit.members)
      if (!members[me]) members[me] = { t: now, by: me }
      const others = Object.keys(members).filter(u => !members[u].del && u.toLowerCase() !== me.toLowerCase())
      step('Checking the group…')
      const got = await Promise.all(others.map(u => social.group(u, g.id).then(s => cleanGroup(s, p), () => null)))
      const remote = got.filter(Boolean), joined = others.filter((u, i) => got[i])
      const merged = { members: Social.lww(members, ...remote.map(r => r.members)), mods: Social.lww(mods, ...remote.map(r => r.mods)) }
      // Apply the merged list here.
      let snapped = false
      const changes = [], failed = [], failedIds = [], fresh = [], name = id => load(pid).mods.find(m => m.id === id)?.name || merged.mods[id]?.n || id
      // Members who joined, left or were invited / removed since the last sync.
      if (g.state) for (const [u, e] of Object.entries(merged.members)) { const was = g.state.members?.[u]; if (!was || !!was.del !== !!e.del) changes.push({ by: e.by || u, text: e.del ? (e.by === u ? 'left the group' : `removed ${u}`) : e.by === u ? 'joined' : `invited ${u}` }) }
      if (g.state) for (const u of joined) if (!(g.joined || []).includes(u)) changes.push({ by: u, text: 'joined' }) // their first copy of the group showed up
      // The modpack first: it brings most mods, the loop below only adds what the group changed on top.
      const mp = Object.entries(merged.mods).find(([, e]) => e.mp && !e.del)
      if (mp && cur[mp[0]]?.v !== mp[1].v) {
        step('Installing the group modpack…')
        await setPack(pid, mp[0], await json(`${MR}/version/${q(mp[1].v)}`)).then(() => changes.push({ by: mp[1].by, text: `installed modpack version ${load(pid).modpack.version}` }),
          err => (failed.push(`modpack: ${err.message}`), failedIds.push(mp[0])))
        cur = localMods(load(pid))
      }
      const todo = Object.entries(merged.mods).filter(([id, e]) => !e.mp && (e.del ? cur[id] : cur[id]?.v !== e.v)).length
      let done = 0
      const tick = () => step(`Syncing group ${++done}/${todo}`)
      for (const [id, e] of Object.entries(merged.mods)) {
        const have = cur[id]
        if (e.mp) continue
        if (e.del) {
          if (!have) continue
          if (!snapped) snapped = true, snapshot(pid, 'Before group sync') // History can bring back what friends removed
          await uninstall(pid, id).then(() => changes.push({ by: e.by, text: `removed ${name(id)}` }), err => (failed.push(`${id}: ${err.message}`), failedIds.push(id)))
          tick(); continue
        }
        if (have && have.v === e.v) continue
        const extra = e.f ? { file: e.f, name: e.n } : undefined
        if (!have) { fresh.push({ id, v: e.v, src: e.src, by: e.by, extra }); continue }
        await install(pid, e.src, id, e.v, extra, false).then(() => changes.push({ by: e.by, text: `updated ${name(id)}` }),
          err => (failed.push(`${id}: ${err.message}`), failedIds.push(id)))
        tick()
      }
      await installMany(load(pid), fresh, x => (tick(), changes.push({ by: x.by, text: `added ${name(x.id)}` })), (x, err) => (tick(), failed.push(`${x.id}: ${err.message}`), failedIds.push(x.id)))
      p = load(pid)
      for (const m of p.mods) { const e = merged.mods[m.id]; if (e && !e.del && !!m.disabled !== !!e.off) m.disabled = e.off || undefined, changes.push({ by: e.by, text: `switched ${e.off ? 'off' : 'on'} ${m.name}` }) }
      // Version locks too: a mod pinned by anyone in the group is pinned for everyone, so nobody's Update all moves it.
      for (const m of p.mods) { const e = merged.mods[m.id]; if (e && !e.del && !!m.pinned !== !!e.pin) m.pinned = e.pin || undefined, changes.push({ by: e.by, text: `${e.pin ? 'pinned' : 'unpinned'} ${m.name}` }) }
      const state = { ...groupHead(p), id: g.id, ...merged }, rev = crypto.createHash('sha1').update(JSON.stringify(state)).digest('hex')
      if (rev !== g.rev) await social.setGroup(g.id, state)
      const log = [...mine, ...changes].map(c => ({ ...c, t: now })).concat(g.log || []).slice(0, 60) // activity feed (this PC only)
      p.shared = { id: g.id, state: merged, rev, failed: failedIds, key: modsKey(p), synced: now, joined, log }
      const left = !!merged.members[me]?.del
      if (left) delete p.shared // left the group, or a member removed me: the profile stays as a normal one
      return { profile: save(p), changes: changes.filter(c => c.by.toLowerCase() !== me.toLowerCase()), failed, left }
    } finally { delete inGroupSync[pid] }
  }
  const presenceCache = {}
  let inboxCache = null
  let ghDevice = null, presenceKey = '', presenceAt = 0
  const member = async (u, del) => ({ [u]: { t: Date.now(), by: await social.me(), ...(del ? { del: true } : {}) } })
  async function presenceTick() {
    const s = settings()
    if (!s.githubToken) return false
    // Status off: still keep an (empty) status gist, it is the mailbox for friend requests and invites.
    // st: built-in Syncthing device id (group members add each other with it); wv: newest world version I saved per group
    // (a friend waits for it instead of starting an older copy that Syncthing hasn't replaced yet).
    const hs = hosting(), stId = { ...s.syncthingId ? { st: s.syncthingId } : {}, ...s.worldVersions ? { wv: s.worldVersions } : {}, ...Object.keys(hs).length ? { hs } : {} }
    if (s.presence === false) { const k = 'off' + JSON.stringify(stId); if (!await social.hasMailbox() || presenceKey !== k) await social.setPresence({ v: 1, ...stId }), presenceKey = k; return false }
    const week = Date.now() - 7 * 86400e3, d = { v: 1, playing: Object.keys(running).map(id => { try { return load(id).name } catch { return null } }).filter(Boolean),
      friends: s.friends || [], invites: (s.sentInvites || []).filter(i => i.t > week), ...stId }, key = JSON.stringify(d)
    // The app ticks every 30 s; the status gist is rewritten only when it changed or every 2 minutes (online = seen in the last 6).
    if (key !== presenceKey || Date.now() - presenceAt > 110e3) await social.setPresence({ ...d, t: Date.now() }), presenceKey = key, presenceAt = Date.now()
    return true
  }
  async function syncData(pid, d, drop, cfg = {}) {
    let p = load(pid)
    if (p.type !== d.t || (d.g && p.game !== d.g)) throw new Error('That code is for a different game')
    const failed = [], want = new Set(d.m.map(([id]) => id))
    if (drop) for (const m of p.mods.filter(m => m.src !== 'local' && !want.has(m.id))) await uninstall(pid, m.id)
    const fresh = []
    for (const [id, v, src = SOURCES[d.t][0]] of d.m) {
      const m = load(pid).mods.find(m => m.id === id)
      if (!m) { fresh.push({ id, v, src }); continue }
      if (vidOf(m) === v) continue
      await install(pid, src, id, v, undefined, false).catch(e => failed.push(`${id}: ${e.message}`))
    }
    await installMany(load(pid), fresh, undefined, (x, e) => failed.push(`${x.id}: ${e.message}`))
    p = load(pid)
    for (const [rel, data] of Object.entries(cfg)) if (CFG.test(rel)) write(files(p), rel, data), p.extra.push(rel)
    return { profile: save(applyPins(p, d)), failed }
  }
  // servers.dat entry so friends see the invited server in Worlds / the game list.
  const addServer = (p, address) => {
    const f = path.join(p.target, 'servers.dat'), list = MC.readServers(f).filter(s => s.ip !== address)
    fs.mkdirSync(p.target, { recursive: true }); MC.writeServers(f, [{ name: `${p.name} (friend)`, ip: address }, ...list])
  }
  // Profile snapshots: the mod list (exact versions) + flags. Rollback re-downloads those versions, so snapshots stay tiny.
  const snapDir = pid => path.join(dir(pid), 'snapshots')
  function snapshot(pid, reason = 'Manual') {
    const p = load(pid)
    if (!p.mods.length) return null
    const id = `${Date.now()}`
    write(snapDir(pid), `${id}.json`, JSON.stringify({ time: Date.now(), reason: String(reason).slice(0, 80), data: shareData(p),
      flags: Object.fromEntries(p.mods.map(m => [m.id, { disabled: m.disabled, pinned: m.pinned, note: m.note }])) }))
    const all = fs.readdirSync(snapDir(pid)).filter(f => f.endsWith('.json')).sort()
    for (const f of all.slice(0, -25)) fs.rmSync(path.join(snapDir(pid), f), { force: true })
    return id
  }
  const isShaderPack = async data => { try { return Object.keys(unzipSync(data)).some(f => f.startsWith('shaders/')) } catch { return false } }

  const pluginsTxt = pre => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), pre.plugins, 'Plugins.txt')
  // Same Minecraft settings (options.txt: keybinds, mouse, video, sound) in every Minecraft profile, like the Modrinth app:
  // the last game to close saves its copy, the next one to start gets it. The first copy comes from the normal .minecraft.
  // A profile keeps its own "version" line and keys the shared copy lacks (keybinds of mods only it has).
  const sharedOpts = path.join(root, '..', 'minecraft-options.txt')
  const syncOpts = p => p.type === 'modrinth' && p.target && settings().syncOptions !== false
  const optLines = f => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(l => l.includes(':')).map(l => [l.slice(0, l.indexOf(':')), l])
  const pullOptions = p => {
    const src = [sharedOpts, path.join(minecraftDir(), 'options.txt')].find(f => fs.existsSync(f)), file = path.join(p.target, 'options.txt')
    if (!syncOpts(p) || !src) return
    if (!fs.existsSync(file)) return fs.mkdirSync(p.target, { recursive: true }), fs.copyFileSync(src, file)
    const mine = new Map(optLines(file))
    for (const [k, l] of optLines(src)) if (k !== 'version') mine.set(k, l)
    writeAtomic(file, [...mine.values()].join('\n') + '\n')
  }
  const pushOptions = p => { const f = p.target && path.join(p.target, 'options.txt'); if (syncOpts(p) && fs.existsSync(f)) fs.copyFileSync(f, sharedOpts) }
  // Steam games: the mod list is your Steam subscriptions. Deploy (also before Play) subscribes the mods that are on and
  // unsubscribes the ones switched off; Steam downloads them. Files that older versions copied into the game are taken back.
  const steamDeploy = async pid => {
    const p = load(pid), app = +p.game
    if (p.target) for (const f of p.deployed || []) try { undeploy(p, f) } catch {}
    p.deployed = []
    for (const m of p.mods.filter(m => m.src !== 'local')) {
      const want = !m.disabled
      if (want !== !!m.subscribed) { await steamWeb.call(want ? 'subscribe' : 'unsubscribe', app, m.id); m.subscribed = want || undefined; m.steam = true }
      if (m.files.length) rmMod(p, m), m.files = [], delete m.stage // a copy from before: Steam has it now
    }
    return save(p)
  }
  // Steam game + signed in: the profile follows the account's subscriptions (new ones added, ones dropped in Steam removed).
  // null when not signed in.
  const steamSync = async pid => {
    const p = load(pid)
    if (p.type !== 'steam') return null
    const ids = await steamWeb.subscriptions?.(+p.game).catch(() => null)
    if (!ids) return null
    const subs = new Set(ids), have = new Set(p.mods.map(m => m.id))
    const added = await S.workshop.entries(p, ids.filter(id => !have.has(id)))
    let removed = p.mods.filter(m => m.subscribed && !subs.has(m.id) && Date.now() - (m.added || 0) > 120e3) // Steam's list can lag a fresh subscribe
    // Most of the list gone at once is a Steam hiccup (error page, sign-in expired), not you unsubscribing: keep them.
    // In a shared group a wrong removal would also reach every friend.
    const subscribed = p.mods.filter(m => m.subscribed).length
    if (removed.length > 3 && removed.length > subscribed / 2) removed = []
    if (removed.length) snapshot(pid, 'Before following Steam subscriptions')
    p.mods = [...p.mods.filter(m => !removed.includes(m)), ...added.map(m => ({ ...m, src: 'workshop', subscribed: true }))]
    for (const m of p.mods) if (subs.has(m.id) && !m.disabled) m.subscribed = true, m.steam = true
    if (added.length || removed.length) save(p)
    return { profile: load(pid), added: added.map(m => m.name), removed: removed.map(m => m.name) }
  }
  // Async file work: a big pack's deploy no longer freezes every other request to the main process.
  const deployRaw = async (id, { vanilla } = {}) => {
    const p = load(id)
    if (!p.target) throw new Error('Set the target folder first')
    try { pullOptions(p) } catch {} // never block Play over settings
    const on = vanilla ? [] : p.mods.filter(m => !m.disabled)
    // Later mods in the list win file conflicts; shared configs (extra) win over everything.
    const src = new Map(), pre = presetOf(p)
    if (pre?.vpk) {
      // One pakNN_dir.vpk per mod file; the game prefers lower numbers, so the mod lowest in the list (the winner) gets pak01.
      // shortcut: multi-part VPKs (pak01_000.vpk chunks) are skipped, add them if such addons show up.
      const vpks = on.flatMap(m => m.files.filter(f => /\.vpk$/i.test(f) && !/_\d{3}\.vpk$/i.test(f)).map(f => mf(p, m, f))).reverse()
      if (vpks.length > 99) emit('toast', { pid: p.id, error: true, text: `Deadlock loads at most 99 addons: the ${vpks.length - 99} highest in the list are left out` })
      vpks.slice(0, 99).forEach((from, i) => src.set(`pak${String(i + 1).padStart(2, '0')}_dir.vpk`, from))
      if (vpks.length && !deadlockGameinfo(p.target)) emit('toast', { pid: p.id, error: true, text: 'Could not add the addons folder to Deadlock\'s gameinfo.gi: set the target folder to Deadlock\\game\\citadel\\addons' })
    } else for (const m of on) for (const f of m.files) src.set(f, mf(p, m, f))
    if (!vanilla) for (const f of p.extra || []) src.set(f, inside(path.join(dir(p.id), 'files'), f))
    for (const f of p.deployed || []) if (!src.has(f)) undeploy(p, f)
    // Which staged file each target came from last time: a different winner is always copied.
    const before = Object.fromEntries((p.deployed || []).map((f, i) => [f, p.deployedFrom?.[i]]))
    const wasMine = new Set(p.deployed || [])
    p.deployed = [...src.keys()]; p.deployedFrom = [...src.values()]
    const link = settings().deployMode === 'hardlink'
    // Incremental: a file already deployed with the same size + mtime (or the same hard link) is left alone, so Play on a big pack is fast.
    await pool([...src], 8, async ([f, from]) => { // 8 files at once: many small files copy much faster than one by one
      const to = inside(p.target, f)
      if (before[f] === from && sameFile(from, to)) return
      if (!wasMine.has(f) && fs.existsSync(to) && !fs.existsSync(origOf(p, f))) move(to, origOf(p, f))
      await fsp.mkdir(path.dirname(to), { recursive: true })
      await fsp.rm(to, { force: true }) // never write through an old hard link into the staged copy
      if (link) { try { return await fsp.link(from, to) } catch {} } // different drive: fall back to copying
      await fsp.copyFile(from, to)
      const st = await fsp.stat(from); await fsp.utimes(to, st.atimeMs / 1000, st.mtimeMs / 1000)
    })
    // Bethesda games read the plugin load order from %LOCALAPPDATA%/<game>/Plugins.txt.
    if (pre?.plugins && process.platform === 'win32') {
      const names = on.flatMap(m => m.files.filter(f => !f.includes('/') && /\.(esm|esl|esp)$/i.test(f)))
      const order = p.loadOrder || [], rank = n => { const i = order.indexOf(n); return i < 0 ? 1e6 : i }, master = n => /\.(esm|esl)$/i.test(n)
      names.sort((a, b) => (master(b) - master(a)) || rank(a) - rank(b))
      const off = new Set(p.pluginsOff || [])
      const lines = names.map(n => pre.star ? `${off.has(n) ? '' : '*'}${n}` : off.has(n) ? null : n).filter(Boolean)
      try { fs.mkdirSync(path.dirname(pluginsTxt(pre)), { recursive: true }); fs.writeFileSync(pluginsTxt(pre), '# Written by Mod Manager\r\n' + lines.join('\r\n') + '\r\n') } catch {}
    }
    // tModLoader loads only mods listed in Mods/enabled.json.
    if (p.type === 'terraria') write(p.target, 'Mods/enabled.json', JSON.stringify(on.flatMap(m => m.files).filter(f => f.endsWith('.tmod')).map(f => path.basename(f, '.tmod'))))
    // Steam updated the game since the last deploy: mods made for the old build are the usual cause of a crash right after.
    const g = !vanilla && on.length && gameAt(p.target)
    if (g) { if (p.gameBuild && p.gameBuild !== g.buildid) emit('toast', { pid: p.id, updates: true, text: `${g.name} was updated by Steam since you last played. If it crashes, update your mods or turn off the ones not updated yet.` }); p.gameBuild = g.buildid }
    p.extra = [] // shared configs apply once; afterwards the game's own files win
    return save(p)
  }

  // Which mod files a "this profile" server gets: every enabled jar (and a pack's config folders) except client-only projects
  // (Modrinth says server_side unsupported, looked up by SHA1, so packs, CurseForge and local jars count too) and the ones
  // switched off in Server → Mods (p.serverOff). A client-only one can be forced on (p.serverForce).
  // Jar SHA1s, their Modrinth projects and each project's server_side, kept on disk: a repeat server start makes no requests.
  const planFile = path.join(root, '..', 'server-mod-cache.json'), planCache = (() => { try { return JSON.parse(fs.readFileSync(planFile, 'utf8')) } catch { return {} } })()
  const sha1Of = new Map(Object.entries(planCache.sha || {})), sideOf = new Map(Object.entries(planCache.side || {})), projOf = new Map(Object.entries(planCache.proj || {}))
  async function serverPlan(p) {
    const off = new Set(p.serverOff || []), force = new Set(p.serverForce || []), rows = [], files = []
    for (const m of p.mods) for (const f of m.files) {
      if (/^mods\/.+\.jar$/i.test(f)) rows.push({ key: m.pack ? `${m.id}|${f}` : m.id, name: m.pack ? path.basename(f, '.jar') : m.name, pack: m.pack ? m.name : undefined, icon: m.pack ? undefined : m.icon, file: f, full: mf(p, m, f), disabled: !!m.disabled, client: !!m.clientOnly?.includes(f) })
      else if (m.pack && !m.disabled && /^(config|defaultconfigs|kubejs|scripts|datapacks)\//.test(f)) files.push([f, mf(p, m, f)])
    }
    const sha = r => { try { const st = fs.statSync(r.full), k = `${r.full}|${st.size}|${st.mtimeMs}`; if (!sha1Of.has(k)) sha1Of.set(k, crypto.createHash('sha1').update(fs.readFileSync(r.full)).digest('hex')); return sha1Of.get(k) } catch { return null } }
    const hash = Object.fromEntries(rows.map(r => [sha(r), r]).filter(([h]) => h)), ask = Object.keys(hash).filter(h => !projOf.has(h))
    // '' = not on Modrinth (CurseForge or own jar); a failed request caches nothing, so it is asked again next start.
    if (ask.length) {
      const r = await json(`${MR}/version_files`, { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ hashes: ask, algorithm: 'sha1' }) }).catch(() => null)
      if (r) for (const h of ask) projOf.set(h, r[h]?.project_id || '')
    }
    const found = Object.fromEntries(Object.keys(hash).filter(h => projOf.get(h)).map(h => [h, { project_id: projOf.get(h) }]))
    const ids = [...new Set(Object.values(found).map(v => v.project_id))].filter(id => !sideOf.has(id))
    for (let i = 0; i < ids.length; i += 100) for (const x of await json(`${MR}/projects?ids=${q(ids.slice(i, i + 100))}`).catch(() => [])) sideOf.set(x.id, x.server_side)
    for (const [h, v] of Object.entries(found)) if (sideOf.get(v.project_id) === 'unsupported') hash[h].client = true
    if (ask.length || ids.length) try { writeAtomic(planFile, JSON.stringify({ sha: Object.fromEntries([...sha1Of].slice(-20000)), proj: Object.fromEntries(projOf), side: Object.fromEntries(sideOf) })) } catch {}
    for (const r of rows) {
      r.off = off.has(r.key); r.forced = r.client && force.has(r.key)
      r.on = !r.disabled && !r.off && (!r.client || r.forced)
      if (r.on) files.push([r.file, r.full])
    }
    return { rows, files, have: new Set([...Object.values(found).map(v => v.project_id), ...p.mods.filter(m => !m.disabled).map(m => m.id)]) }
  }

  // ---- Minecraft server internals ----
  const PROPS = ['motd', 'gamemode', 'force-gamemode', 'difficulty', 'pvp', 'max-players', 'view-distance', 'simulation-distance', 'allow-flight', 'spawn-protection',
    'level-seed', 'level-name', 'hardcore', 'white-list', 'enforce-whitelist', 'allow-nether', 'spawn-monsters', 'enable-command-block', 'online-mode', 'server-port',
    'resource-pack', 'resource-pack-sha1', 'require-resource-pack', 'resource-pack-prompt', 'server-name', 'allow-cheats', 'allow-list']
  const readProps = file => { try { return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#') && l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) } catch { return {} } }
  const writeProps = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Object.entries(obj).map(([k, v]) => `${k}=${v}`).join('\n') + '\n') }
  const lastLogs = {}, crashes = {}, lastIssues = {}
  const GEYSER = { fabric: ['geyser', 'floodgate'], neoforge: ['geyser', 'floodgate'], paper: ['geyser', 'floodgate'], purpur: ['geyser', 'floodgate'] }
  const PLUGIN_LOADERS = ['paper', 'purpur', 'spigot', 'bukkit']
  const kindOf = p => p.server?.kind || 'profile'
  const sdirOf = (pid, kind = kindOf(load(pid))) => path.join(dir(pid), kind === 'bedrock' ? 'server-bedrock' : kind === 'pack' ? 'server-pack' : 'server')
  const worldDirs = (pid, kind) => {
    const level = readProps(path.join(sdirOf(pid, kind), 'server.properties'))['level-name'] || (kind === 'bedrock' ? 'Bedrock level' : 'world')
    return kind === 'bedrock' ? [`worlds/${level}`] : [level, `${level}_nether`, `${level}_the_end`]
  }
  // World sync also carries a server pack's mods and configs, so whoever hosts runs the same ones.
  const syncDirs = (pid, kind) => [...worldDirs(pid, kind), ...(kind === 'pack' ? ['mods', 'config'] : [])]
  const portFree = port => new Promise(ok => { const t = net.createServer().once('error', () => ok(false)).once('listening', () => t.close(() => ok(true))).listen(port) })

  async function backupWorld(pid) {
    const kind = kindOf(load(pid)), sdir = sdirOf(pid, kind), s = servers[pid], dirs = worldDirs(pid, kind)
    if (!fs.existsSync(path.join(sdir, dirs[0]))) throw new Error('No world yet: start the server once')
    const [off, on] = kind === 'bedrock' ? ['save hold\n', 'save resume\n'] : ['save-off\nsave-all flush\n', 'save-on\n']
    if (s?.online) { s.child.stdin.write(off); await new Promise(r => setTimeout(r, 3000)) }
    try {
      const name = `${path.basename(dirs[0]).replace(/[^\w.-]/g, '_')}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.zip`
      await zipToFile(inside(path.join(dir(pid), 'server-backups'), name), dirs.flatMap(d => walk(path.join(sdir, d)).filter(f => !f.endsWith('session.lock')).map(f => [`${d}/${f}`, path.join(sdir, d, f)])))
      return name
    } finally { if (s?.online) s.child.stdin.write(on) }
  }

  // Reads the server log and explains common startup failures.
  function analyzeServer(lines) {
    const t = lines.join('\n'), out = []
    if (/FAILED TO BIND TO PORT|Address already in use|Port \d+ may already be in use/i.test(t)) out.push('The port is already used by another program (maybe another server). Change the port in Settings.')
    if (/You need to agree to the EULA/i.test(t)) out.push('The Minecraft EULA was not accepted.')
    for (const m of t.matchAll(/Mod '([^']+)' \([\w-]+\) [^ ]+ requires (?:any version|version [^ ]+) of (?:mod )?'?([^',\n]+?)'?(?:,| which is missing)/g)) out.push(`${m[1]} needs "${m[2]}", which is missing. Install it in Browse.`)
    for (const m of t.matchAll(/Mod ([\w-]+) requires ([\w-]+) [^\n]*/g)) out.push(`${m[1]} needs ${m[2]}.`)
    if (/Missing or unsupported mandatory dependencies/i.test(t)) out.push('A mod is missing a required dependency (see the log lines above "Missing or unsupported mandatory dependencies").')
    if (/Incompatible mods? found|Incompatible mod set/i.test(t)) out.push('Some mods are incompatible with each other. Check the conflict lines in the log.')
    if (/has been compiled by a more recent version of the Java Runtime|UnsupportedClassVersionError/i.test(t)) out.push('A mod needs a newer Java than this Minecraft version uses.')
    if (/environment type SERVER|Attempted to load class .* for invalid dist DEDICATED_SERVER|client-only/i.test(t)) out.push('A client-only mod was loaded on the server. Disable it for the server (or remove it).')
    if (/OutOfMemoryError|Java heap space/i.test(t)) out.push('The server ran out of memory. Give it more RAM in Settings.')
    return [...new Set(out)]
  }

  // Bedrock Dedicated Server: official download links API; keeps worlds and config files on update.
  async function prepareBedrock(sdir, log) {
    const key = process.platform === 'win32' ? 'serverBedrockWindows' : 'serverBedrockLinux'
    const url = (await json('https://net-secondary.web.minecraft-services.net/api/v1.0/download/links')).result.links.find(l => l.downloadType === key)?.downloadUrl
    if (!url) throw new Error('No Bedrock server for this OS')
    const exe = path.join(sdir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server'), verFile = path.join(sdir, '.version')
    if (!fs.existsSync(exe) || (fs.existsSync(verFile) && fs.readFileSync(verFile, 'utf8') !== url)) {
      log(`Downloading ${path.basename(url)}…`)
      const keep = new Set(['server.properties', 'permissions.json', 'allowlist.json'])
      for (const [f, d] of Object.entries(unzipSync(await lib.bytes(url)))) if (!f.endsWith('/') && !(keep.has(f) && fs.existsSync(path.join(sdir, f))) && !f.startsWith('worlds/')) write(sdir, f, d)
      if (process.platform !== 'win32') fs.chmodSync(exe, 0o755)
      fs.writeFileSync(verFile, url)
    }
    return { java: exe, args: [], env: process.platform === 'win32' ? {} : { LD_LIBRARY_PATH: '.' } }
  }

  // Plugins (Paper/Purpur) from Modrinth or Hangar, stored in server/plugins and tracked in profile.server.plugins.
  async function pluginFile(p, src, id) {
    if (src === 'modrinth') {
      const v = (await json(`${MR}/project/${q(id)}/version?loaders=${q(PLUGIN_LOADERS)}&game_versions=${q([p.mc.version])}`))[0]
      if (!v) throw new Error('No plugin build for this Minecraft version')
      const proj = await json(`${MR}/project/${q(id)}`), f = v.files.find(f => f.primary) || v.files[0]
      return { name: proj.title, version: v.version_number, url: f.url, file: path.basename(f.filename), icon: proj.icon_url }
    }
    const [owner, slug] = id.split('/')
    const base = `https://hangar.papermc.io/api/v1/projects/${q(slug)}/versions?platform=PAPER&limit=1`
    // Some plugins (e.g. Floodgate) don't tag Minecraft versions; fall back to their newest build.
    const r = (await json(`${base}&platformVersion=${q(p.mc.version)}`)).result?.length ? await json(`${base}&platformVersion=${q(p.mc.version)}`) : await json(base)
    const v = r.result?.[0], d = v?.downloads?.PAPER
    if (!d) throw new Error('No Hangar build for this Minecraft version')
    if (!d.downloadUrl) throw new Error(`This plugin is hosted elsewhere: ${d.externalUrl}`)
    return { name: slug, version: v.name, url: d.downloadUrl, file: d.fileInfo?.name || `${slug}-${v.name}.jar`, icon: `https://hangar.papermc.io/api/internal/projects/project/${q(owner)}/${q(slug)}/icon` }
  }

  // Server options as stored on the profile (from the Settings form or Start).
  const srvOpts = o => Object.fromEntries(Object.entries({
    kind: ['profile', 'paper', 'purpur', 'bedrock'].includes(o.kind) ? o.kind : undefined, maxMem: +o.maxMem >= 512 ? Math.round(+o.maxMem) : undefined,
    port: +o.port >= 1024 && +o.port <= 65535 ? +o.port : undefined, online: 'online' in o ? !!o.online : undefined, geyser: 'geyser' in o ? !!o.geyser : undefined,
    autoRestart: 'autoRestart' in o ? !!o.autoRestart : undefined, autoPublic: 'autoPublic' in o ? !!o.autoPublic : undefined, backupOnStop: 'backupOnStop' in o ? !!o.backupOnStop : undefined,
    backupEvery: 'backupEvery' in o ? +o.backupEvery || 0 : undefined, restartEvery: 'restartEvery' in o ? +o.restartEvery || 0 : undefined,
    onStart: 'onStart' in o ? String(o.onStart).slice(0, 2000) : undefined, onStop: 'onStop' in o ? String(o.onStop).slice(0, 2000) : undefined, eula: o.eula ? true : undefined,
  }).filter(([, v]) => v !== undefined))
  async function startServer(pid, opts = {}) {
    const { eula, maxMem = 2048, port, online = true, geyser = false, autoRestart = false, autoPublic = false, backupOnStop = false, kind = 'profile',
      backupEvery = 0, restartEvery = 0, onStart = '', onStop = '' } = opts
    if (!eula) throw new Error('Accept the Minecraft EULA first')
    if (servers[pid]) throw new Error('Server already running')
    let p = load(pid)
    if (p.type !== 'modrinth') throw new Error('Servers are for Minecraft profiles')
    const sport = +port || (kind === 'bedrock' ? 19132 : 25565)
    p = save({ ...p, server: { ...p.server, ...srvOpts({ ...opts, kind, port: sport }), eula: true } })
    if (kind !== 'bedrock' && !await portFree(sport)) throw new Error(`Port ${sport} is used by another program. Pick another port in Settings.`)
    const sdir = sdirOf(pid, kind), s = servers[pid] = { log: [], online: false, players: new Set(), timers: [] }
    const log = line => { s.log.push(line); if (s.log.length > 3000) s.log.shift(); emit('slog', { pid, line }) }
    const status = () => emit('sstatus', { pid })
    delete lastIssues[pid]
    const t0 = Date.now()
    status() // the window switches to "Starting…" and the console now, not after the files are ready (first start downloads Java)
    try {
      await syncPull(pid, log, pullProg(pid))
      log('Preparing server files…')
      let plan
      if (kind === 'bedrock') plan = await prepareBedrock(sdir, log)
      else if (kind === 'pack' && !p.server?.pack) throw new Error('Choose the server pack zip first (Server → Settings)')
      else plan = await mcl.prepareServer({ mc: p.mc.version, loader: kind !== 'profile' ? kind : p.mc.loader === 'horizon' ? 'vanilla' : p.mc.loader, loaderVersion: kind === 'profile' ? p.mc.loaderVersion : null, dir: sdir, log })
      const loader = kind === 'profile' ? p.mc.loader : kind
      if (kind === 'profile') {
        const plan = await serverPlan(p)
        // Only changed jars are copied; jars no longer wanted are removed (Geyser's own jars stay while crossplay is on).
        const want = new Set(plan.files.map(([f]) => f))
        for (const f of walk(path.join(sdir, 'mods'))) if (!want.has(`mods/${f}`) && !(geyser && /^(geyser|floodgate)/i.test(path.basename(f))) && !/^chunky/i.test(path.basename(f))) fs.rmSync(path.join(sdir, 'mods', f), { force: true })
        await pool(plan.files, 8, async ([f, from]) => { const to = inside(sdir, f); if (sameFile(from, to)) return
          await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.copyFile(from, to); const st = await fsp.stat(from); await fsp.utimes(to, st.atimeMs / 1000, st.mtimeMs / 1000) })
        const skipped = plan.rows.filter(r => !r.on && !r.disabled)
        if (skipped.length) log(`Not loading ${skipped.length} mod${skipped.length === 1 ? '' : 's'} on the server (client-only or switched off in Server → Mods)`)
        s.have = plan.have
      }
      if (geyser && (kind === 'paper' || kind === 'purpur')) {
        // Paper/Purpur: official GeyserMC downloads (Floodgate for Paper is not on Modrinth).
        for (const proj of ['geyser', 'floodgate']) if (!fs.existsSync(path.join(sdir, 'plugins', `${proj}-spigot.jar`)))
          write(sdir, `plugins/${proj}-spigot.jar`, await lib.bytes(`https://download.geysermc.org/v2/projects/${proj}/versions/latest/builds/latest/downloads/spigot`))
        s.bedrock = `${lanIp()}:19132`
      } else if (geyser && kind !== 'bedrock') {
        if (!GEYSER[loader]) throw new Error('Bedrock crossplay (Geyser) needs Fabric, NeoForge, Paper or Purpur')
        const folder = kind === 'profile' ? 'mods' : 'plugins', loaders = kind === 'profile' ? [loader] : PLUGIN_LOADERS
        const have = s.have || new Set(), todo = [...GEYSER[loader]]
        while (todo.length) {
          const slug = todo.shift()
          const v = (await json(`${MR}/project/${slug}/version?loaders=${q(loaders)}&game_versions=${q([p.mc.version])}`))[0]
          if (!v) throw new Error(`${slug} has no build for ${loader} ${p.mc.version}`)
          if (have.has(v.project_id)) continue
          have.add(v.project_id)
          const f = v.files.find(f => f.primary) || v.files[0]
          if (!fs.existsSync(path.join(sdir, folder, path.basename(f.filename)))) write(sdir, `${folder}/${path.basename(f.filename)}`, await lib.bytes(f.url))
          todo.push(...v.dependencies.filter(d => d.dependency_type === 'required' && d.project_id && !have.has(d.project_id)).map(d => d.project_id))
        }
        s.bedrock = `${lanIp()}:19132`
      }
      if (kind === 'bedrock') s.bedrock = `${lanIp()}:${sport}`
      if (kind !== 'bedrock') fs.writeFileSync(path.join(sdir, 'eula.txt'), 'eula=true\n')
      const propsFile = path.join(sdir, 'server.properties'), props = readProps(propsFile)
      writeProps(propsFile, kind === 'bedrock'
        ? { 'server-name': p.name.replace(/[\r\n;]/g, ''), 'max-players': 10, ...props, 'server-port': sport, 'online-mode': !!online }
        : { motd: p.name.replace(/[\r\n]/g, ''), 'max-players': 10, ...props, 'server-port': sport, 'online-mode': !!online })
      // Same G1 flags as the game; -Xms = -Xmx so the heap isn't regrown in steps while a big pack loads.
      const args = kind === 'bedrock' ? [] : [`-Xms${+maxMem}M`, `-Xmx${+maxMem}M`, ...GC_FLAGS.split(' '), '-XX:+ParallelRefProcEnabled', '-XX:+DisableExplicitGC', '-Dlog4j2.formatMsgNoLookups=true', ...plan.args]
      log(`Server files ready in ${((Date.now() - t0) / 1000).toFixed(1)} s, starting Minecraft…`)
      const child = s.child = spawn(plan.java, args, { cwd: sdir, env: { ...process.env, ...plan.env } })
      const run = text => String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(c => child.stdin.write(c + '\n'))
      // Player history (first / last seen, joins, play time) in the server folder; play time counts on leave and on stop.
      const histFile = path.join(sdir, 'mm-players.json')
      s.hist = readJson(histFile) || {}; s.joined = {}
      const seen = (n, on) => {
        const h = s.hist[n] ||= { first: Date.now(), secs: 0, joins: 0 }; h.last = Date.now()
        if (on) h.joins++, s.joined[n] = Date.now()
        else if (s.joined[n]) h.secs += Math.round((Date.now() - s.joined[n]) / 1000), delete s.joined[n]
        try { writeAtomic(histFile, JSON.stringify(s.hist)) } catch {}
      }
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
        // Answers to the stats probe below stay out of the console.
        if (s.probeAt && Date.now() - s.probeAt < 3000 && TPS_LINE.test(l)) { const t = tpsOf(l); if (t != null) s.tps = +t.toFixed(1); return }
        log(l)
        if (!s.online && /Done \(|Server started\./.test(l)) {
          s.online = true; s.since = Date.now(); status(); run(onStart)
          if (autoPublic) M.serverShare(pid).then(a => log(`Public address: ${a}`), e => log(`Public address failed: ${e.message}`))
          // Scheduler: periodic backups / restarts.
          if (+backupEvery) s.timers.push(setInterval(() => backupWorld(pid).then(n => log(`Scheduled backup: ${n}`)).catch(e => log(`Backup failed: ${e.message}`)), backupEvery * 3600e3))
          if (+restartEvery) s.timers.push(setInterval(() => { run(onStop); s.restart = true; s.stopping = true; run('stop') }, restartEvery * 3600e3))
        }
        const j = l.match(/: (\w{1,16}) joined the game|Player connected: ([^,]+),/), left = l.match(/: (\w{1,16}) left the game|Player disconnected: ([^,]+),/)
        if (j) s.players.add(j[1] || j[2]), seen(j[1] || j[2], true), status()
        if (left) s.players.delete(left[1] || left[2]), seen(left[1] || left[2], false), status()
      })
      child.stdout.on('data', out); child.stderr.on('data', out)
      child.on('error', e => log(`Could not start: ${e.message}`))
      child.on('exit', async code => {
        s.timers.forEach(clearInterval); s.tunnel?.close(); log(`Server stopped (code ${code})`)
        for (const n of Object.keys(s.joined)) seen(n, false)
        if (s.playit && !Object.values(servers).some(x => x !== s && x.playit)) pit.stopAgent()
        lastLogs[pid] = s.log
        if (!s.stopping) lastIssues[pid] = analyzeServer(s.log)
        const o = load(pid).server || {}
        // Still listed as running while the world uploads and backs up: quitting the app waits for it.
        s.online = false; s.saving = true; status()
        try {
          if (syncDirOf(load(pid))) { await syncPush(pid, log).catch(e => log(`World sync failed: ${e.message}`)); if (!s.restart) releaseLock(pid) }
          if (o.backupOnStop) await backupWorld(pid).then(n => log(`Backup saved: ${n}`)).catch(e => log(`Backup failed: ${e.message}`))
        } finally { delete servers[pid] }
        if (stFolder(load(pid))) presenceTick().catch(() => {})
        status()
        // Auto-restart after a crash, or after Restart. At most 3 crash restarts within 10 minutes, so a broken mod doesn't loop forever.
        const recent = (crashes[pid] = [...(crashes[pid] || []), Date.now()].filter(t => Date.now() - t < 600e3))
        if (!s.restart && !s.stopping && o.autoRestart && recent.length > 3) return log('Crashed 3 times in a row — not restarting. Check the console.')
        if (s.restart || (o.autoRestart && !s.stopping)) {
          log(s.restart ? 'Restarting…' : 'Server crashed — restarting in 5 seconds…')
          setTimeout(() => startServer(pid, { ...o, eula: true }).catch(e => emit('slog', { pid, line: `Restart failed: ${e.message}` })), s.restart ? 500 : 5000)
        }
      })
      s.stopCmds = onStop
      // Graphs: memory, CPU and TPS every 10 seconds, the last 10 minutes kept.
      const tpsCmd = kind === 'paper' || kind === 'purpur' ? 'tps' : kind === 'bedrock' ? null
        : loader === 'forge' ? 'forge tps' : loader === 'neoforge' ? 'neoforge tps' : verGe(p.mc.version, '1.20.3') ? 'tick query' : null
      s.stats = []
      s.timers.push(setInterval(async () => {
        if (!s.online) return
        if (tpsCmd) s.probeAt = Date.now(), child.stdin.write(tpsCmd + '\n')
        const r = await procSample(child.pid), t = Date.now()
        if (r && s.lastSample) {
          s.stats.push({ t, mem: Math.round(r.mem / 1048576), cpu: Math.round(Math.max(0, (r.cpu - s.lastSample.cpu) / ((t - s.lastSample.t) / 1000)) / os.cpus().length * 100), tps: tpsCmd ? s.tps ?? null : null })
          if (s.stats.length > 60) s.stats.shift()
          emit('sstats', { pid, stats: s.stats })
        }
        if (r) s.lastSample = { t, cpu: r.cpu }
      }, 10e3))
      // Heartbeat keeps the host lock fresh; periodic upload protects against a crash losing the shared world.
      if (syncDirOf(p)) {
        s.timers.push(setInterval(() => beat(pid, { address: s.address || null }, log), 30e3))
        s.timers.push(setInterval(() => syncPush(pid, log).catch(e => log(`World sync failed: ${e.message}`)), 30 * 60e3))
      }
      s.lan = `${lanIp()}:${sport}`
      if (stFolder(p)) presenceTick().catch(() => {}) // friends see "hosting" without waiting for the next tick
      status()
      return true
    } catch (e) { lastLogs[pid] = s.log; lastIssues[pid] = analyzeServer(s.log); delete servers[pid]; if (!/hosting this world/.test(e.message)) releaseLock(pid); status(); throw e }
  }
  // ---- World sync: a shared cloud folder (Google Drive / OneDrive / Dropbox) holds world.zip + meta.json + lock.json ----
  // shortcut: relies on the cloud app to sync files; a lock older than 3 minutes counts as abandoned (host crashed or went offline).
  const SYNC_FILES = ['server.properties', 'ops.json', 'whitelist.json', 'banned-players.json', 'banned-ips.json', 'allowlist.json', 'permissions.json', 'server-icon.png']
  const LOCK_STALE = 180e3
  const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
  const syncDirOf = p => p.server?.syncDir && fs.existsSync(p.server.syncDir) ? p.server.syncDir : null
  // MM_SYNC_NAME lets tests run two "friends" on one machine.
  const me = () => { if (process.env.MM_SYNC_NAME) return process.env.MM_SYNC_NAME; const a = readAccounts().find(a => a.uuid === settings().activeAccount); return (a?.name || os.userInfo().username || 'host') + '@' + os.hostname() }
  const lockInfo = dir => {
    const l = readJson(path.join(dir, 'lock.json'))
    return l && Date.now() - l.heartbeat < LOCK_STALE ? { ...l, mine: l.host === me() } : null
  }
  const writeLock = (dir, extra = {}) => fs.writeFileSync(path.join(dir, 'lock.json'), JSON.stringify({ host: me(), since: Date.now(), heartbeat: Date.now(), ...readJson(path.join(dir, 'lock.json')), ...extra, ...(extra.host ? {} : { host: me() }) }))

  // ---- Built-in Syncthing (World sync → Sync with my group) ----
  // The folder id is the same on every member's PC (mm-<group id>); each member's device id comes from their status gist.
  const stFolder = p => p.server?.syncthing ? `mm-${p.server.syncthing}` : null
  // hs in my status gist: { group id: time } for each world I host now, refreshed every 2 minutes (no address: the gist is public).
  const HOST_STALE = 6 * 60e3
  const hosting = () => Object.fromEntries(Object.keys(servers).map(id => { try { return load(id).server?.syncthing } catch { return null } }).filter(Boolean).map(g => [g, Math.floor(Date.now() / 120e3) * 120e3]))
  const groupDevices = async p => {
    const mine = String(await social.me()).toLowerCase()
    const users = Object.entries(p.shared?.state?.members || {}).filter(([u, m]) => !m.del && u.toLowerCase() !== mine).map(([u]) => u)
    const ps = await Promise.all(users.map(u => social.presence(u).catch(() => null)))
    const gid = p.server?.syncthing, newest = users.map((u, i) => ({ by: u, v: +ps[i]?.wv?.[gid] || 0 })).reduce((a, b) => b.v > a.v ? b : a, { v: 0 })
    const host = users.find((u, i) => Date.now() - (+ps[i]?.hs?.[gid] || 0) < HOST_STALE)
    return { host, devices: users.map((u, i) => ({ id: ps[i]?.st, name: u })).filter(d => st.DEVICE.test(d.id || '')), waiting: users.filter((u, i) => !st.DEVICE.test(ps[i]?.st || '')), newest }
  }
  const stShare = async pid => {
    const p = load(pid), g = await groupDevices(p)
    await st.share(stFolder(p), `${p.name} (world)`, p.server.syncDir, g.devices)
    return g
  }
  // Keep the shared worlds syncing while the app runs (friends can get your latest world), from a few seconds after start.
  setTimeout(() => { for (const id of fs.readdirSync(root)) try { if (stFolder(load(id))) stShare(id).catch(() => {}) } catch {} }, 5000).unref()

  // Download the newest shared world if it is newer than ours (keeping a backup of ours first), then take the host lock.
  // Download progress for the Sync tab's bar: (text, percent or null for "busy"); text null hides it.
  const pullProg = pid => (text, pct = null) => emit('syncprog', { pid, text, pct })
  async function syncPull(pid, log, prog = () => {}) {
    try { return await syncPullRaw(pid, log, prog) } finally { prog(null) }
  }
  async function syncPullRaw(pid, log, prog) {
    let p = load(pid)
    if (stFolder(p)) {
      const g = await stShare(pid).catch(e => (log(`Syncthing: ${e.message}`), null))
      if (g?.waiting.length) log(`Not in the shared world yet: ${g.waiting.join(', ')} (they need to turn on Sync with my group once)`)
      // A friend's status gist says they host it: lock.json may not have reached this PC through Syncthing yet.
      if (g?.host) throw new Error(`${g.host} is hosting this world right now. Join them instead.`)
      const want = g?.newest, have = () => readJson(path.join(p.server.syncDir, 'meta.json'))?.version || 0
      prog('Looking for friends online…')
      if ((await st.waitSynced(stFolder(p), log, undefined, prog).catch(e => (log(`Syncthing: ${e.message}`), { offline: true }))).offline) log('No friend is online in Syncthing right now: using the newest world this PC has.')
      // A friend saved a newer world than the one here: wait for it (Syncthing can take a moment to even announce it).
      if (want?.v > have()) {
        log(`Waiting for ${want.by}'s newest world (v${want.v}, up to 5 minutes)…`); prog(`Waiting for ${want.by}'s newest world…`)
        for (const end = Date.now() + 5 * 60e3, t0 = Date.now(); want.v > have() && Date.now() < end;) {
          await new Promise(r => setTimeout(r, 3000))
          if ((Date.now() - t0) % 30e3 < 3000) log(`Still waiting for ${want.by}'s world… ${Math.ceil((end - Date.now()) / 60e3)} min left`)
        }
        if (want.v > have()) throw new Error(`${want.by} saved a newer world (v${want.v}) that hasn't reached this PC. ${want.by} needs Mod Manager open so Syncthing can send it; then start again.`)
      }
      p = load(pid)
    }
    const dir = syncDirOf(p)
    if (!dir) return
    const lock = lockInfo(dir)
    if (lock && !lock.mine) throw new Error(`${lock.host.split('@')[0]} is hosting this world right now${lock.address ? ` at ${lock.address}` : ''}. Join them instead.`)
    const meta = readJson(path.join(dir, 'meta.json')), mine = p.server?.syncVersion || 0
    if (meta && meta.version > mine) {
      const kind = kindOf(p), sdir = sdirOf(pid, kind), zipFile = path.join(dir, 'world.zip'), man = meta.format === 2 && readJson(path.join(dir, 'world.json'))
      if (man && !Object.values(man.files || {}).every(h => /^[0-9a-f]{40}$/.test(h))) throw new Error('The shared world list is damaged')
      const missing = man ? man.version !== meta.version ? 1 : Object.values(man.files).filter(h => !fs.existsSync(path.join(dir, 'objects', h))).length : +!fs.existsSync(zipFile)
      if (missing) throw new Error('The shared folder is still syncing (some world files are missing) — wait for your cloud app to finish, then start again')
      if (meta.pack && p.server?.pack && meta.pack !== p.server.pack) log(`Note: ${String(meta.by).split('@')[0]} used server pack ${meta.pack}, you have ${p.server.pack}. Choose the same zip if the server fails to start.`)
      prog('Backing up your copy…')
      if (fs.existsSync(path.join(sdir, worldDirs(pid, kind)[0]))) await backupWorld(pid).then(n => log(`Backed up your old copy: ${n}`))
      log(`Downloading shared world v${meta.version} (saved by ${String(meta.by).split('@')[0]} ${new Date(meta.savedAt).toLocaleString()})…`)
      // The new world is built next to the old one and swapped in at the end: a crash or full disk midway keeps the old world.
      const world = worldDirs(pid, kind), dirs = syncDirs(pid, kind), top = rel => dirs.find(d => rel.startsWith(d + '/'))
      const dest = rel => { const t = top(rel); return inside(sdir, t ? `${t}.mm-new/${rel.slice(t.length + 1)}` : rel) }
      for (const d of dirs) fs.rmSync(inside(sdir, `${d}.mm-new`), { recursive: true, force: true })
      if (man) {
        let reused = 0, i = 0
        const all = Object.entries(man.files)
        for (const [rel, h] of all) {
          if (i++ % 50 === 0) prog('Copying the world', Math.round(i / all.length * 100)), await new Promise(r => setImmediate(r)) // lets the bar paint
          const to = dest(rel), here = inside(sdir, rel), same = fs.existsSync(here) && fileSha(here) === h
          if (same && to === here) continue
          fs.mkdirSync(path.dirname(to), { recursive: true }); reused += same
          // Unchanged file: a hard link (instant, no extra disk) into the new world; the old folder is only renamed away after.
          if (same) try { fs.linkSync(here, to); continue } catch {}
          fs.copyFileSync(same ? here : path.join(dir, 'objects', h), to)
        }
        log(`${Object.keys(man.files).length - reused} changed files from the shared folder, ${reused} already here`)
      } else for (const [f, data] of Object.entries(unzipSync(fs.readFileSync(zipFile)))) if (!f.endsWith('/')) write(path.dirname(dest(f)), path.basename(f), data)
      for (const d of dirs) {
        const cur = inside(sdir, d), fresh = `${cur}.mm-new`, old = `${cur}.mm-old`
        if (!world.includes(d) && !fs.existsSync(fresh)) continue // mods/config not in the upload (older app): keep ours
        fs.rmSync(old, { recursive: true, force: true })
        if (fs.existsSync(cur)) fs.renameSync(cur, old)
        if (fs.existsSync(fresh)) fs.renameSync(fresh, cur)
        fs.rmSync(old, { recursive: true, force: true })
      }
      save({ ...load(pid), server: { ...load(pid).server, syncVersion: meta.version } })
    } else log(meta ? `Shared world is up to date (v${meta.version})` : 'Shared folder is empty — your world will be uploaded when the server stops')
    writeLock(dir, { host: me(), since: Date.now(), heartbeat: Date.now(), address: null })
  }

  // Upload the world (atomic: temp file + rename) and bump the version.
  async function syncPush(pid, log) {
    const p = load(pid), dir = syncDirOf(p)
    if (!dir) return
    const kind = kindOf(p), sdir = sdirOf(pid, kind), s = servers[pid]
    if (!fs.existsSync(path.join(sdir, worldDirs(pid, kind)[0]))) return
    const lock = lockInfo(dir)
    if (lock && !lock.mine) throw new Error(`Not uploading: ${lock.host.split('@')[0]} is hosting now`)
    if (s?.online) { s.child.stdin.write(kind === 'bedrock' ? 'save hold\n' : 'save-off\nsave-all flush\n'); await new Promise(r => setTimeout(r, 3000)) }
    try {
      // Files are stored once by content (objects/<sha1>), so the cloud app uploads only the region files that changed.
      const files = {}, objs = path.join(dir, 'objects'), prev = readJson(path.join(dir, 'world.json'))
      const add = (rel, full) => {
        const h = files[rel] = fileSha(full), o = path.join(objs, h)
        if (!fs.existsSync(o)) fs.mkdirSync(objs, { recursive: true }), fs.copyFileSync(full, o + '.tmp'), fs.renameSync(o + '.tmp', o)
      }
      for (const d of syncDirs(pid, kind)) for (const f of walk(path.join(sdir, d))) if (!f.endsWith('session.lock')) add(`${d}/${f}`, path.join(sdir, d, f))
      for (const f of SYNC_FILES) if (fs.existsSync(path.join(sdir, f))) add(f, path.join(sdir, f))
      const version = Math.max(p.server?.syncVersion || 0, readJson(path.join(dir, 'meta.json'))?.version || 0) + 1
      writeAtomic(path.join(dir, 'world.json'), JSON.stringify({ version, files }))
      fs.rmSync(path.join(dir, 'world.zip'), { force: true }) // an older app must not load a stale zip under the new version number
      writeAtomic(path.join(dir, 'meta.json'), JSON.stringify({ version, format: 2, savedAt: Date.now(), by: me(), mc: p.mc.version, kind, pack: p.server?.pack }))
      // Objects the previous version used stay one round, in case a friend's cloud app has only the older world.json yet.
      const keep = new Set([...Object.values(files), ...Object.values(prev?.files || {})])
      // Only our own object names: a cloud or Syncthing app's temporary files there are still being written.
      for (const o of fs.readdirSync(objs)) if (/^[0-9a-f]{40}(\.tmp)?$/.test(o) && !keep.has(o)) fs.rmSync(path.join(objs, o), { force: true })
      if (stFolder(p)) {
        st.scan(stFolder(p)).catch(() => {}) // send it now, not after Syncthing's next look at the folder
        pushedAt[stFolder(p)] = Date.now()
        setSettingsRaw({ worldVersions: { ...settings().worldVersions, [p.server.syncthing]: version } }); presenceTick().catch(() => {})
      }
      save({ ...load(pid), server: { ...load(pid).server, syncVersion: version } })
      log?.(`World uploaded to the shared folder (v${version})`)
      return version
    } finally { if (s?.online) s.child.stdin.write(kind === 'bedrock' ? 'save resume\n' : 'save-on\n') }
  }
  // SHA1 of a world file; unchanged files (same size + time) aren't read again on the next upload.
  const shaCache = new Map()
  const fileSha = f => { const st = fs.statSync(f), k = `${f}|${st.size}|${st.mtimeMs}`
    if (!shaCache.has(k)) { if (shaCache.size > 50000) shaCache.clear(); shaCache.set(k, crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')) }
    return shaCache.get(k) }
  // Keep our host lock fresh, but never take it over: two friends who started within the cloud/Syncthing delay both
  // hold a lock (Syncthing keeps the other as lock.sync-conflict-*.json). Then each is told; only the lock owner uploads.
  const beat = (pid, extra, log) => {
    const dir = syncDirOf(load(pid)); if (!dir) return
    try {
      const other = fs.readdirSync(dir).filter(f => /^lock(\.sync-conflict.*)?\.json$/.test(f)).map(f => readJson(path.join(dir, f)))
        .find(l => l?.host && l.host !== me() && Date.now() - l.heartbeat < LOCK_STALE)
      if (!other || lockInfo(dir)?.mine) writeLock(dir, { heartbeat: Date.now(), ...extra }) // the lock.json owner keeps it
      if (!other) return
      const s = servers[pid]
      if (s && !s.dupWarned) s.dupWarned = true, log(`WARNING: ${other.host.split('@')[0]} is hosting this world at the same time${other.address ? ` (${other.address})` : ''}. Only one copy of the world can be kept: ${lockInfo(dir)?.mine ? 'yours (you started first). Ask them to stop and join you.' : 'theirs. Stop your server and join them: yours will not be uploaded.'}`), emit('toast', { text: `${other.host.split('@')[0]} is hosting this world at the same time. See the server console.`, error: true })
    } catch {}
  }
  const pushedAt = {} // Syncthing folder -> when this PC last saved a world into it
  // Every 15 s while Syncthing runs: tell the host which friends have the new world, and a friend when it fully arrived.
  const told = {}
  setInterval(async () => {
    if (!st.running()) return
    for (const id of fs.readdirSync(root)) try {
      const p = load(id), f = stFolder(p), dir = syncDirOf(p); if (!f || !dir) continue
      const meta = readJson(path.join(dir, 'meta.json')), man = readJson(path.join(dir, 'world.json')), t = told[f] ||= { got: new Set() }
      if (!meta || man?.version !== meta.version || !Object.values(man.files || {}).every(h => fs.existsSync(path.join(dir, 'objects', h)))) continue
      const lock = lockInfo(dir)
      if (meta.by !== me() && meta.version > (p.server?.syncVersion || 0) && t.v !== meta.version && !(lock && !lock.mine)) // not while they still host
        t.v = meta.version, emit('toast', { text: `${String(meta.by).split('@')[0]}'s newest ${p.name} world (v${meta.version}) is here. You can host now.` })
      // Completion reads 100% for a moment before a friend even hears of the new version: trust it after 60 s.
      if (meta.by !== me() || servers[id] || Date.now() - (pushedAt[f] || 0) < 60e3 || Date.now() - meta.savedAt > 6 * 3600e3) continue
      if (t.pushed !== meta.version) t.pushed = meta.version, t.got.clear()
      for (const peer of (await st.status(f)).peers) if (peer.connected && peer.completion >= 100 && !t.got.has(peer.name))
        t.got.add(peer.name), emit('toast', { text: `${peer.name} has your newest ${p.name} world (v${meta.version})` })
    } catch {}
  }, 15e3).unref()
  const releaseLock = pid => { const dir = syncDirOf(load(pid)); if (dir && lockInfo(dir)?.mine) fs.rmSync(path.join(dir, 'lock.json'), { force: true }) }

  const lanIp = () => Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address || 'localhost'

  // Profile size and leftover staging folders (failed installs, cancelled installers) that no mod uses.
  const diskUsage = async pid => {
    const p = load(pid), base = path.join(dir(pid), 'files'), used = new Set(p.mods.map(m => m.stage).filter(Boolean))
    if (p.pendingFomod) used.add(`.fomod-${p.pendingFomod.stage}`)
    const du = async d => { let n = 0; for (const f of await fs.promises.readdir(d, { recursive: true, withFileTypes: true }).catch(() => [])) if (f.isFile()) n += (await fs.promises.stat(path.join(f.parentPath ?? f.path, f.name)).catch(() => ({ size: 0 }))).size; return n }
    const orphans = fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory() && !used.has(d.name) && /^(\.fomod-|(thunderstore|modrinth|curseforge|nexus|gamebanana|workshop|modio|local)-)/.test(d.name)).map(d => d.name) : []
    const sizes = await Promise.all(orphans.map(o => du(path.join(base, o))))
    return { total: await du(dir(pid)), mods: await du(base), orphans, orphanSize: sizes.reduce((a, b) => a + b, 0) }
  }
  // Settings > App > Disk space: every profile, the shared mod store and the download caches. A file hard-linked into
  // several places (shared storage) is counted once in "total".
  const data = path.join(root, '..'), CACHES = [['workshop', 'Workshop downloads (Terraria)'], ['workshop-gmod', "Old Garry's Mod copies"], ['trash', 'Deleted profiles still being removed']]
  const duAll = async (d, seen) => { let n = 0; for (const f of await fs.promises.readdir(d, { recursive: true, withFileTypes: true }).catch(() => [])) if (f.isFile()) { const s = await fs.promises.stat(path.join(f.parentPath ?? f.path, f.name)).catch(() => null); if (s && !seen?.has(s.ino)) seen?.add(s.ino), n += s.size } return n }
  const diskOverview = async () => {
    const seen = new Set(), ids = fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'profile.json')))
    const profiles = await Promise.all(ids.map(async id => { try { const p = load(id), u = await diskUsage(id); return { id, name: p.name, size: u.total, leftover: u.orphanSize } } catch { return null } }))
    const store = path.join(data, 'store'), names = fs.existsSync(store) ? fs.readdirSync(store) : []
    const unused = names.reduce((n, f) => { try { const s = fs.statSync(path.join(store, f)); return s.nlink === 1 ? n + s.size : n } catch { return n } }, 0)
    const caches = await Promise.all(CACHES.map(async ([key, label]) => ({ key, label, size: await duAll(path.join(data, key)) })))
    return { profiles: profiles.filter(Boolean).sort((a, b) => b.size - a.size), store: { size: await duAll(store), unused }, caches,
      minecraft: await duAll(path.join(data, 'minecraft')), total: await duAll(data, seen) }
  }
  // what: 'caches' | 'store' (shared files no profile uses) | 'leftovers' (failed / removed installs in every profile). Returns bytes freed.
  const diskClean = async what => {
    const before = await duAll(data, new Set())
    if (what === 'caches') for (const [key] of CACHES) await fs.promises.rm(path.join(data, key), { recursive: true, force: true })
    if (what === 'store') { const store = path.join(data, 'store'); for (const f of fs.existsSync(store) ? fs.readdirSync(store) : []) try { if (fs.statSync(path.join(store, f)).nlink === 1) fs.rmSync(path.join(store, f)) } catch {} }
    if (what === 'leftovers') for (const id of fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'profile.json')))) {
      const { orphans } = await diskUsage(id); for (const o of orphans) fs.rmSync(inside(path.join(dir(id), 'files'), o), { recursive: true, force: true })
    }
    return Math.max(0, before - await duAll(data, new Set()))
  }
  // Once per app start (after a minute): leftovers of failed installs, shared files no profile uses and deleted profiles,
  // each only when untouched for a week, so an install that is running or an undo is never hit.
  const autoClean = async (now = Date.now()) => {
    const old = f => { try { return now - fs.statSync(f).mtimeMs > 7 * 86400e3 } catch { return false } }
    const before = await duAll(data, new Set())
    for (const id of fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'profile.json')))) {
      const { orphans } = await diskUsage(id).catch(() => ({ orphans: [] }))
      for (const o of orphans) { const f = inside(path.join(dir(id), 'files'), o); if (old(f)) await fsp.rm(f, { recursive: true, force: true }) }
    }
    const store = path.join(data, 'store')
    for (const f of fs.existsSync(store) ? fs.readdirSync(store) : []) try { const st = fs.statSync(path.join(store, f)); if (st.nlink === 1 && now - st.mtimeMs > 7 * 86400e3) fs.rmSync(path.join(store, f)) } catch {}
    await fsp.rm(trash, { recursive: true, force: true })
    const freed = Math.max(0, before - await duAll(data, new Set()))
    if (freed > 50e6) emit('toast', { text: `Cleaned up ${(freed / 1e9).toFixed(1)} GB of leftovers (Settings → App → Disk space)` })
    return freed
  }
  setTimeout(() => autoClean().catch(() => {}), 60e3).unref()
  // ---- Crash finder: halves the suspects each round (any launcher: you press Play and say whether it crashed). ----
  // A mod switched off takes the mods that need it along (from the jars' metadata and recorded dependencies), so a round
  // never fails on a "missing mod" error. Assumes one mod causes the crash.
  const needsOf = p => {
    const provider = {}, wants = {}
    for (const m of p.mods) for (const f of m.files) if (p.type === 'modrinth' && /^mods\/[^/]+\.jar$/i.test(f)) {
      const r = jarIds(mf(p, m, f)); for (const id of r.ids) provider[id] ||= m.id; (wants[m.id] ||= new Set()); for (const d of r.depends) wants[m.id].add(d)
    }
    return id => new Set([...(p.mods.find(m => m.id === id)?.deps || []), ...[...wants[id] || []].map(d => provider[d] || d)].filter(x => x !== id))
  }
  // H plus every mod in `pool` that (indirectly) needs something in it.
  const withDependents = (p, H, pool) => {
    const needs = needsOf(p), out = new Set(H)
    for (let grew = true; grew;) { grew = false; for (const id of pool) if (!out.has(id) && [...needs(id)].some(d => out.has(d))) out.add(id), grew = true }
    return out
  }
  const bisectApply = p => {
    // The first or last half of the suspects, else one suspect: whichever, with the mods that need it, leaves a suspect on.
    const b = p.bisect, k = Math.ceil(b.sus.length / 2)
    const off = [b.sus.slice(0, k), b.sus.slice(k), ...b.sus.map(id => [id])].map(h => withDependents(p, h, b.orig))
      .find(o => b.sus.some(id => !o.has(id))) || withDependents(p, b.sus.slice(0, k), b.orig)
    b.off = [...off]; b.round++
    for (const m of p.mods) if (b.orig.includes(m.id)) m.disabled = off.has(m.id) || undefined
  }
  const bisectEnd = (p, found) => {
    for (const m of p.mods) if (p.bisect.orig.includes(m.id)) m.disabled = m.id === found || undefined
    p.bisectDone = { found: found || null, at: Date.now() }; delete p.bisect
  }
  const bisect = {
    start: pid => {
      const p = load(pid)
      if (p.type === 'steam') throw new Error('Not for Steam games: switching mods off there unsubscribes them')
      const orig = p.mods.filter(m => !m.disabled && !/ configs$/.test(m.id)).map(m => m.id) // a pack's configs entry is no mod
      if (orig.length < 2) throw new Error('Needs at least 2 mods switched on')
      snapshot(pid, 'Before the crash finder')
      // Mods that need others first: a half then rarely drags its libraries' other users along.
      const needs = needsOf(p), sus = [...orig].sort((a, b) => needs(b).size - needs(a).size)
      p.bisect = { orig, sus, round: 0, rounds: Math.ceil(Math.log2(orig.length)) }; delete p.bisectDone
      bisectApply(p); return save(p)
    },
    // crashed: did the game crash with this round's mods switched off?
    result: (pid, crashed) => {
      const p = load(pid), b = p.bisect; if (!b) throw new Error('The crash finder is not running')
      const off = new Set(b.off), before = b.sus.length
      b.sus = crashed ? b.sus.filter(id => !off.has(id)) : b.sus.filter(id => off.has(id))
      // Narrowed to one mod: found. Not narrowed (a mod and what it needs always go off together): stop and name them all.
      if (b.sus.length <= 1 || b.sus.length === before) { const left = b.sus; bisectEnd(p, left.length === 1 ? left[0] : null); if (left.length > 1) p.bisectDone.maybe = left }
      else bisectApply(p)
      return save(p)
    },
    // Stop, or after a result "put everything back": the found mod goes back on too.
    dismiss: pid => { const p = load(pid); delete p.bisectDone; return save(p) }, // keep the found mod off
    stop: pid => {
      const p = load(pid), found = p.bisectDone?.found
      if (p.bisect) bisectEnd(p, null)
      for (const m of p.mods) if (m.id === found) delete m.disabled
      delete p.bisectDone; return save(p)
    },
  }
  // One write at a time per profile (profile.json is read-modify-written), so a long download in one profile doesn't hold up
  // the others. Calls not about one profile (settings, imports) wait for every queue, and every queue waits for them.
  let global = Promise.resolve()
  const queues = {}
  const serial = fn => (...a) => {
    const k = typeof a[0] === 'string' && /^[\w.-]+$/.test(a[0]) && fs.existsSync(path.join(root, a[0], 'profile.json')) && a[0]
    const r = (k ? Promise.all([global, queues[k]]) : Promise.all([global, ...Object.values(queues)])).then(() => fn(...a)), done = r.catch(() => {})
    if (k) queues[k] = done
    else global = done
    return r
  }
  const serialDeploy = (id, o) => serial(deployRaw)(id, o)
  const parallel = ['groupSync', 'listProfiles', 'getProfile', 'syncthingStop', 'syncthingState', 'games', 'modpacks', 'modpackVersions', 'modpackUpdate', 'cfNeeds', 'mcVersions', 'search', 'checkUpdates', 'details', 'getSettings', 'setSettings', 'launch', 'exportCode', 'exportR2', 'exportFile',
    'preview', 'checkFollow', 'analyzeCrash', 'javaList', 'configs', 'configRead', 'configSearch', 'fixPlan', 'conflicts', 'orphans', 'serverStatus', 'serversState', 'serverDir', 'serverMods', 'packMods', 'serverCmd', 'serverStop', 'serverStart', 'serverShare', 'inviteCode', 'serverRestart', 'serversRunning', 'fivemList', 'fivemCreate', 'fivemUpdate', 'fivemRemove', 'fivemStatus', 'fivemStart', 'fivemStop', 'fivemRestart', 'fivemCmd', 'fivemPlayers', 'fivemKick', 'fivemResources', 'fivemSetResource', 'fivemRestartResource', 'fivemAddResource', 'fivemShare', 'fivemBuilds', 'fivemDbInfo',
    'serverProps', 'serverPlayers', 'playerAction', 'backups', 'backup', 'pluginSearch', 'shareLog', 'diagnostics', 'sha1Url', 'playitStatus', 'playitLinkStart', 'playitLinkFinish', 'syncStatus', 'snapshots', 'changelog', 'setupStatus', 'playOfficial', 'playPrism', 'watchGame', 'playCustom', 'loadOrder', 'collections', 'collectionMods', 'endorse', 'runTool', 'diskUsage', 'friends', 'presenceTick',
    'githubStatus', 'githubLogin', 'githubLoginFinish', 'githubLogout', 'accounts', 'loginStart', 'loginFinish', 'filters', 'running', 'getLog', 'stop', 'play', 'repair', 'worlds', 'logFiles', 'readLog', 'exportMrpack', 'sharePending', 'steamCollections', 'steamCollectionItems', 'steamState', 'diskOverview']

  // ---- Config editor: the game folder's config files as forms. The original of a file is kept in the profile (config-orig/)
  // before the app's first edit, so "changed" and Undo work even for settings without a written default.
  // where = 'server': the server pack's own config folder (only that server type owns its files; others get the profile's).
  const cfgRoot = (p, where) => {
    if (where === 'server') { if (kindOf(p) !== 'pack') throw new Error('Server configs are edited here for server packs only'); return path.join(sdirOf(p.id, 'pack'), 'config') }
    const rel = CONFIG_DIR[p.type]; if (!rel || !p.target) throw new Error('This game has no config folder in Mod Manager'); return path.join(p.target, rel)
  }
  const cfgOrig = (p, rel, where) => inside(path.join(dir(p.id), where === 'server' ? 'config-orig-server' : 'config-orig'), rel)
  const CFG_EDIT = /\.(toml|cfg|properties|conf|ini|json5?|txt|ya?ml|snbt)$/i
  const cfgRead = (p, rel, where) => {
    if (!CFG_EDIT.test(rel)) throw new Error('Not a config file')
    const text = fs.readFileSync(inside(cfgRoot(p, where), rel), 'utf8'), { format, fields } = cfgedit.parse(text, rel), o = cfgOrig(p, rel, where)
    const was = fs.existsSync(o) && new Map(cfgedit.parse(fs.readFileSync(o, 'utf8'), rel).fields.map(x => [x.section + '\0' + x.key, x.value]))
    return { rel, format, text: fields.length ? undefined : text, fields: fields.map(x => ({ ...x, orig: was ? was.get(x.section + '\0' + x.key) : undefined })) }
  }

  const M = {
    // A damaged profile.json is skipped instead of breaking the whole list.
    getProfile: id => load(id),
    listProfiles: () => fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'profile.json'))).flatMap(d => { try { return [load(d)] } catch { return [] } }),
    createProfile: create,
    updateProfile: (id, patch) => {
      const p = load(id)
      if (patch.name) p.name = String(patch.name).slice(0, 40)
      if (patch.target) p.target = String(patch.target)
      if ('icon' in patch) p.icon = url(patch.icon)
      if ('group' in patch) p.group = String(patch.group || '').slice(0, 30) || undefined
      if ('backupWorlds' in patch) p.backupWorlds = !!patch.backupWorlds
      if ('ignored' in patch) p.ignored = [].concat(patch.ignored || []).map(String).slice(0, 200)
      if (patch.launch) p.launch = cleanLaunch(patch.launch)
      return save(p)
    },
    deleteProfile: id => {
      if (servers[id] || running[id]) throw new Error('Stop the game and server of this profile first')
      // Mods it put into a game folder outside the profile (e.g. garrysmod/addons) go too, or the game keeps loading them.
      try { const p = load(id); if (p.target && !path.resolve(p.target).startsWith(dir(id))) for (const f of p.deployed || []) try { undeploy(p, f) } catch {} } catch {}
      // Big profiles (Garry's Mod Workshop items) take long to delete: move the folder aside (instant), delete it in the background.
      const t = path.join(trash, `${id}-${Date.now()}`)
      try { fs.mkdirSync(trash, { recursive: true }); fs.renameSync(dir(id), t) } catch { return fs.rmSync(dir(id), { recursive: true, force: true }) }
      fs.promises.rm(t, { recursive: true, force: true }).catch(() => {})
    },
    // Secrets that only the main process needs are not sent to the window.
    getSettings: () => { const { playitSecret: _, ...s } = settings(); return s },
    setSettings: async patch => {
      // Appearance values are validated; the rest are plain strings/booleans.
      const LOOK = { theme: v => ['midnight', 'amoled', 'dark', 'light', 'nebula'].includes(v), accent: v => /^#[0-9a-f]{6}$/i.test(v), density: v => ['comfy', 'compact'].includes(v),
        scale: v => v >= 80 && v <= 130, motion: v => typeof v === 'boolean', descs: v => typeof v === 'boolean', rememberLast: v => typeof v === 'boolean', syncOptions: v => typeof v === 'boolean' }
      for (const [k, ok] of Object.entries(LOOK)) if (k in patch && !ok(patch[k])) delete patch[k]
      if ('launcher' in patch && !['official', 'prism', 'multimc', 'custom'].includes(patch.launcher)) delete patch.launcher
      if ('updateMode' in patch && !['auto', 'ask', 'manual'].includes(patch.updateMode)) delete patch.updateMode
      if ('tunnel' in patch && !['auto', 'upnp', 'bore'].includes(patch.tunnel)) delete patch.tunnel
      if ('profileOrder' in patch && !(Array.isArray(patch.profileOrder) && patch.profileOrder.length < 1000 && patch.profileOrder.every(x => typeof x === 'string' && /^\w+$/.test(x)))) delete patch.profileOrder
      if ('presence' in patch) patch.presence = !!patch.presence
      const pick = ['presence', 'profileOrder', 'modioKey', 'curseforgeKey', 'nexusKey', 'nxmHandler', 'modrinthToken', 'msClientId', 'githubToken', 'prismPath', 'launcher', 'customCmd', 'autoStart', 'autoUpdate', 'updateMode', 'tunnel', 'deployMode', ...Object.keys(LOOK)].filter(k => k in patch)
      return setSettingsRaw({ ...Object.fromEntries(pick.map(k => [k, patch[k]])), ...(patch.launch ? { launch: cleanLaunch(patch.launch) } : {}) })
    },

    // One click: the portable Windows Prism Launcher from its GitHub releases, unpacked into the app's data folder; Play then uses it.
    // Skipped: MultiMC (Prism is its maintained successor). Signing in to Microsoft happens in Prism on its first start.
    // Mods you subscribed to in the normal Steam client (already downloaded by Steam): added to the profile without downloading again.
    steamSync: pid => steamSync(pid),
    bisectStart: pid => bisect.start(pid), bisectResult: (pid, crashed) => bisect.result(pid, !!crashed), bisectStop: pid => bisect.stop(pid), bisectDismiss: pid => bisect.dismiss(pid),
    diskOverview: () => diskOverview(),
    diskClean: what => diskClean(what),
    autoClean: () => autoClean(),
    // Steam games: where each subscribed mod is in Steam's own download: ready (in Steam's Workshop folder, or for Garry's Mod
    // in its addon cache), downloading (Steam's download folder, with bytes so far), or waiting for Steam to start it.
    steamState: pid => {
      const p = load(pid), out = {}
      if (p.type !== 'steam') return out
      const app = String(p.game), libs = steamLibs(), gm = app === '4000' && steamGames().find(g => g.appid === '4000')
      const size = d => walk(d).reduce((n, f) => { try { return n + fs.statSync(path.join(d, f)).size } catch { return n } }, 0)
      for (const m of p.mods.filter(m => m.subscribed)) {
        const ready = libs.some(l => { const d = path.join(l, 'steamapps', 'workshop', 'content', app, m.id); return fs.existsSync(d) && fs.readdirSync(d).length })
          || (gm && fs.existsSync(path.join(gm.dir, 'garrysmod', 'cache', 'workshop', `${m.id}.gma`)))
        const dl = !ready && libs.map(l => path.join(l, 'steamapps', 'workshop', 'downloads', app, m.id)).find(d => fs.existsSync(d))
        out[m.id] = ready ? { state: 'ready' } : dl ? { state: 'downloading', got: size(dl), total: m.size || 0 } : { state: 'waiting' }
      }
      return out
    },
    // Collections tab (Steam games): your Workshop collections, their items, ticking an item in or out.
    steamCollections: async pid => { const p = load(pid); if (p.type !== 'steam') throw new Error('Collections are for Steam game profiles'); return steamWeb.collections?.(+p.game) ?? null },
    steamCollectionItems: async (pid, cid) => {
      const p = load(pid), ids = await steamWeb.collectionItems(cid), mine = new Map(p.mods.map(m => [m.id, m]))
      const other = new Map((await S.workshop.entries(p, ids.filter(id => !mine.has(id))).catch(() => [])).map(m => [m.id, m]))
      return ids.map(id => { const m = mine.get(id) || other.get(id) || { id, name: `Item ${id}` }; return { id, name: m.name, icon: m.icon } })
    },
    steamCollectionSet: (pid, cid, mid, on) => steamWeb.collectionSet(cid, mid, !!on),
    // Puts every Workshop mod of this profile into the collection (and with exact, takes out the ones the profile doesn't have).
    steamCollectionFill: async (pid, cid, exact) => {
      const p = load(pid), have = new Set(await steamWeb.collectionItems(cid)), mine = p.mods.filter(m => m.src !== 'local').map(m => m.id), out = { added: 0, removed: 0, failed: [] }
      const todo = [...mine.filter(id => !have.has(id)).map(id => [id, true]), ...(exact ? [...have].filter(id => !mine.includes(id)).map(id => [id, false]) : [])]
      for (const [id, on] of todo) await steamWeb.collectionSet(cid, id, on).then(() => out[on ? 'added' : 'removed']++, e => out.failed.push(`${id}: ${e.message}`))
      return out
    },
    // Subscribes this profile to every item of a collection it doesn't have yet (any public collection, e.g. a friend's).
    steamCollectionInstall: async (pid, cid) => {
      const ids = await steamWeb.collectionItems(cid), failed = []
      for (const id of ids) if (!load(pid).mods.some(m => m.id === id)) await install(pid, 'workshop', id, undefined, undefined, false).catch(e => failed.push(`${id}: ${e.message}`))
      return { profile: load(pid), failed }
    },
    importSteam: async pid => {
      const p = load(pid)
      const synced = await steamSync(pid) // signed in: the account's real subscription list
      if (synced) return synced
      if (!['steam', 'terraria'].includes(p.type)) throw new Error('Import from Steam is for Steam game profiles')
      const app = p.type === 'terraria' ? 1281930 : +p.game, have = new Set(p.mods.map(m => m.id))
      const gm = app === 4000 && steamGames().find(g => g.appid === '4000'), cache = gm && path.join(gm.dir, 'garrysmod', 'cache', 'workshop') // GMod's own downloads
      const ids = [...new Set([...steamLibs().flatMap(l => { const d = path.join(l, 'steamapps', 'workshop', 'content', String(app)); return fs.existsSync(d) ? fs.readdirSync(d) : [] }),
        ...(cache && fs.existsSync(cache) ? fs.readdirSync(cache).map(f => f.match(/^(\d+)\.gma$/)?.[1]).filter(Boolean) : [])])].filter(id => /^\d+$/.test(id) && !have.has(id))
      const added = [], failed = []
      // Steam games: already subscribed, so just list them. Terraria: copy the .tmod from Steam's folder.
      if (p.type === 'steam') {
        for (const id of ids) try { const m = await S.workshop.entry(p, id); p.mods.push({ ...m, src: 'workshop', subscribed: true }); added.push(m.name) } catch (e) { failed.push(`${id}: ${e.message}`) }
        save(p)
      } else for (const id of ids) try { const r = await install(pid, 'workshop', id); added.push(r.mods.find(m => m.id === id)?.name || id) } catch (e) { failed.push(`${id}: ${e.message}`) }
      return { profile: load(pid), added, failed }
    },
    setupPrism: async () => {
      if (process.platform !== 'win32') throw new Error('One-click setup is for Windows. Install Prism Launcher from prismlauncher.org, it is found automatically.')
      const r = await json('https://api.github.com/repos/PrismLauncher/PrismLauncher/releases/latest')
      const a = r.assets.find(a => /Windows-MSVC-Portable-[\d.]+\.zip$/i.test(a.name)) || r.assets.find(a => /Windows.*Portable.*\.zip$/i.test(a.name) && !/arm64/i.test(a.name))
      if (!a) throw new Error(`No Windows download in Prism Launcher ${r.tag_name}`)
      const dir = path.join(root, '..', 'prism')
      for (const [rel, d] of Object.entries(await lib.extract(a.name, await lib.bytes(a.browser_download_url)))) write(dir, rel, d)
      const exe = walk(dir).find(f => /(^|\/)prismlauncher\.exe$/i.test(f))
      if (!exe) throw new Error('prismlauncher.exe missing from the download')
      const home = path.join(dir, path.dirname(exe)), cfg = path.join(home, 'prismlauncher.cfg')
      fs.writeFileSync(path.join(home, 'portable.txt'), '') // keeps Prism's data next to it, where Play looks for it
      // Fewer first-start questions: English, and Prism fetches the right Java for each Minecraft version by itself.
      if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, '[General]\nConfigVersion=1.2\nLanguage=en_US\nAutomaticJavaSwitch=true\nAutomaticJavaDownload=true\n')
      setSettingsRaw({ launcher: 'prism', prismPath: path.join(dir, exe) })
      return { version: r.tag_name, exe: path.join(dir, exe) }
    },
    games: (type, text) => S[SOURCES[type][0]].games(text),
    search: (pid, src, text = '', page = 1, opts = {}) => S[src].search(load(pid), text, page, opts),
    details: async (pid, src, id) => { const p = load(pid); return { ...await S[src].details(p, id), url: await S[src].url(p, id) } },
    pageUrl: (pid, src, id) => S[src].url(load(pid), id),

    install,
    uninstall,
    setAllDisabled: (pid, disabled) => {
      const p = load(pid)
      p.mods.forEach(m => m.disabled = !!disabled || undefined)
      return save(p)
    },
    setDisabled: (pid, id, disabled) => {
      const p = load(pid), m = p.mods.find(m => m.id === id)
      if (m) m.disabled = !!disabled
      return save(p)
    },
    // Returns { [modId]: newVersion } for mods with a newer compatible release.
    checkUpdates: async pid => {
      const p = load(pid)
      // Modrinth mods: one batched request by file hash instead of one request per mod (big packs hit the rate limit).
      const batch = {}
      if (p.type === 'modrinth' && p.mc.loader !== 'vanilla') {
        const hashOf = {}
        for (const m of p.mods) if (srcOf(p, m) === 'modrinth' && !m.pinned && !m.channel && !m.pack && m.files.length === 1 && m.files[0].startsWith('mods/')) // channel: the batch can't filter by release type
          try { hashOf[fileSha(mf(p, m, m.files[0]))] = m.id } catch {} // unchanged jars aren't read again
        if (Object.keys(hashOf).length) {
          const r = await json(`${MR}/version_files/update`, { 'content-type': 'application/json' },
            { method: 'POST', body: JSON.stringify({ hashes: Object.keys(hashOf), algorithm: 'sha1', loaders: [p.mc.loader], game_versions: [p.mc.version] }) }).catch(() => null)
          // A mod with no hit (file changed, other project) falls back to the per-mod check below.
          for (const [h, v] of Object.entries(r || {})) if (v.project_id === hashOf[h]) batch[hashOf[h]] = { version: v.version_number, vid: v.id }
        }
      }
      const latest = await Promise.all(p.mods.map(m => m.src === 'local' || m.pinned ? null : batch[m.id] || S[srcOf(p, m)].latest(p, m).catch(() => null)))
      return Object.fromEntries(p.mods.map((m, i) => [m.id, latest[i]]).filter(([m, v], i) => v && v.vid !== vidOf(p.mods[i])).map(([id, v]) => [id, { version: v.version, vid: String(v.vid) }]))
    },
    updateMany,
    update: async (pid, id) => {
      const was = load(pid).mods.find(m => m.id === id)
      if (!was) throw new Error('Mod not installed')
      return install(pid, srcOf(load(pid), was), id, await chanVid(load(pid), was))
    },

    // Copy enabled mods + shared configs into the target folder; removes what the previous deploy put there first.
    deploy: async (id, o) => load(id).type === 'steam' && !o?.vanilla ? steamDeploy(id) : deployRaw(id, o),

    findGame: id => {
      const p = load(id)
      let found = p.type === 'modrinth' ? fs.existsSync(minecraftDir()) && minecraftDir() : p.type === 'terraria' ? tmlDir() : p.type === 'steam' ? steamGames().find(g => g.appid === p.game)?.dir : null
      if (!found && p.type === 'terraria') throw new Error('tModLoader folder not found — start tModLoader once, or pick Documents/My Games/Terraria/tModLoader')
      if (!found) {
        const games = allGames(), n = norm(p.gameName || p.game)
        found = (games.find(g => norm(g.name) === n) || games.find(g => norm(g.name).includes(n) || n.includes(norm(g.name))))?.dir
      }
      const sub = !['modrinth', 'terraria'].includes(p.type) && presetOf(p)?.sub // e.g. Garry's Mod: garrysmod/addons
      if (found && sub) found = path.join(found, sub)
      if (!found) throw new Error(process.platform === 'win32' ? 'Game not found in Steam, Epic or GOG — pick the folder manually' : 'Auto-find works on Windows only')
      return save({ ...p, target: found })
    },
    launch: async (id, { vanilla } = {}) => {
      if (vanilla) await serialDeploy(id, { vanilla: true })
      const p = load(id), args = (p.launch?.args || '').trim()
      if (process.platform !== 'win32') throw new Error('Launch works on Windows only')
      const run = (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref()
      if (p.type === 'modrinth') {
        const exe = ['ProgramFiles(x86)', 'ProgramFiles'].map(k => process.env[k] && path.join(process.env[k], 'Minecraft Launcher', 'MinecraftLauncher.exe')).find(f => f && fs.existsSync(f))
        return exe ? run(exe, []) : run('explorer.exe', ['shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft'])
      }
      const steamRun = appid => run('explorer.exe', [args ? `steam://run/${appid}//${args}/` : `steam://rungameid/${appid}`])
      if (p.type === 'terraria') return steamRun(1281930)
      if (p.type === 'steam') return steamRun(p.game)
      const t = path.normalize(p.target || '').toLowerCase()
      const g = t && allGames().find(g => (t + path.sep).startsWith(path.normalize(g.dir).toLowerCase() + path.sep))
      if (!g) throw new Error('Game not found in Steam, Epic or GOG — start it yourself')
      if (g.epic) return run('explorer.exe', [`com.epicgames.launcher://apps/${encodeURIComponent(g.epic)}?action=launch&silent=true`])
      if (g.store === 'GOG') return g.exe ? run(g.exe, (args || '').split(/\s+/).filter(Boolean)) : run('explorer.exe', [g.dir])
      steamRun(g.appid)
    },

    // FOMOD: copy the chosen files ({ source, destination, folder }) from the unpacked archive into the mod's own folder.
    fomodFinish: (pid, stage, picks) => {
      const p = load(pid), pf = p.pendingFomod
      if (!pf || pf.stage !== stage) throw new Error('No installer waiting')
      const pend = path.join(dir(p.id), 'files', `.fomod-${stage}`), out = path.join(dir(p.id), 'files', stage), sub = presetOf(p)?.sub, files = new Set()
      fs.rmSync(out, { recursive: true, force: true })
      const norm1 = x => String(x || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const strip = d => sub && d.toLowerCase().startsWith(sub.toLowerCase() + '/') ? d.slice(sub.length + 1) : sub && d.toLowerCase() === sub.toLowerCase() ? '' : d
      const lookup = rel => pf.mod.files.filter(f => f.toLowerCase() === (pf.root + rel).toLowerCase() || f.toLowerCase().startsWith((pf.root + rel).toLowerCase() + '/'))
      for (const pk of picks) {
        const srcRel = norm1(pk.source), dest = strip(norm1(pk.destination ?? (pk.folder ? '' : srcRel)))
        for (const f of lookup(srcRel)) {
          const inner = f.slice((pf.root + srcRel).length).replace(/^\//, '')
          const to = pk.folder ? (dest ? `${dest}/${inner}` : inner) : (dest || path.basename(f))
          if (!to) continue
          write(out, to, fs.readFileSync(inside(pend, f))); files.add(to)
        }
      }
      fs.rmSync(pend, { recursive: true, force: true }); fs.rmSync(path.join(dir(p.id), 'files', `.old-${stage}`), { recursive: true, force: true })
      const mod = { ...pf.mod, src: pf.src, stage, files: [...files], fomod: picks.length }
      for (const k of ['disabled', 'pinned', 'note']) if (pf.old?.[k] !== undefined) mod[k] = pf.old[k]
      return save({ ...p, pendingFomod: undefined, mods: [...p.mods.filter(m => m.id !== pf.id), mod] })
    },
    fomodCancel: pid => {
      const p = load(pid), pf = p.pendingFomod
      if (!pf) return p
      fs.rmSync(path.join(dir(p.id), 'files', `.fomod-${pf.stage}`), { recursive: true, force: true })
      const keep = path.join(dir(p.id), 'files', `.old-${pf.stage}`)
      if (pf.old) for (const f of pf.moved || []) { const to = mf(p, pf.old, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(inside(keep, f), to) }
      fs.rmSync(keep, { recursive: true, force: true })
      return save({ ...p, pendingFomod: undefined, mods: pf.old ? [...p.mods.filter(m => m.id !== pf.id), pf.old] : p.mods })
    },

    // Bethesda load order: plugins (.esm/.esl/.esp) from enabled mods; written to plugins.txt on deploy.
    loadOrder: pid => {
      const p = load(pid), pre = presetOf(p)
      if (!pre?.plugins) return null
      const have = p.mods.filter(m => !m.disabled).flatMap(m => m.files.filter(f => !f.includes('/') && /\.(esm|esl|esp)$/i.test(f)).map(f => ({ name: f, mod: m.name })))
      const order = p.loadOrder || [], rank = n => { const i = order.indexOf(n); return i < 0 ? 1e6 : i }
      const master = n => /\.(esm|esl)$/i.test(n)
      have.sort((a, b) => (master(b.name) - master(a.name)) || rank(a.name) - rank(b.name))
      return { plugins: have.map(x => ({ ...x, on: !(p.pluginsOff || []).includes(x.name), master: master(x.name) })), file: pluginsTxt(pre) }
    },
    setLoadOrder: (pid, order, off) => {
      const p = load(pid)
      return save({ ...p, loadOrder: order.map(String).slice(0, 5000), pluginsOff: (off || []).map(String) })
    },

    // Custom tools (xEdit, LOOT, SKSE loader, …) per profile.
    setTools: (pid, tools) => save({ ...load(pid), tools: (tools || []).slice(0, 20).map(t => ({ name: String(t.name).slice(0, 40), exe: String(t.exe), args: String(t.args || '').slice(0, 500) })) }),
    runTool: (pid, i) => {
      const t = load(pid).tools?.[i]
      if (!t || !fs.existsSync(t.exe)) throw new Error('Tool not found — check its path')
      spawn(t.exe, t.args.split(/\s+/).filter(Boolean), { cwd: path.dirname(t.exe), detached: true, stdio: 'ignore' }).unref()
      return true
    },

    // Nexus Collections: browse + list the files of the latest revision (installing goes through the normal Nexus install).
    collections: async (pid, text = '', page = 1) => {
      const p = load(pid)
      if (p.type !== 'nexus') throw new Error('Collections are for Nexus Mods profiles')
      const f = { gameDomain: [{ value: p.game, op: 'EQUALS' }], adultContent: [{ value: false, op: 'EQUALS' }], ...(text ? { name: [{ value: text, op: 'WILDCARD' }] } : {}) }
      const r = await json('https://api.nexusmods.com/v2/graphql', { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({
        query: 'query($f:CollectionsSearchFilter,$o:Int){collectionsV2(count:20,offset:$o,filter:$f,sort:[{endorsements:{direction:DESC}}]){totalCount nodes{name slug summary tileImage{url} endorsements totalDownloads latestPublishedRevision{modCount}}}}',
        variables: { f, o: (page - 1) * 20 } }) })
      if (r.errors) throw new Error(r.errors[0].message)
      return { pages: Math.ceil(r.data.collectionsV2.totalCount / 20), items: r.data.collectionsV2.nodes }
    },
    collectionMods: async slug => {
      if (!/^\w+$/.test(slug)) throw new Error('Bad collection')
      const r = await json('https://api.nexusmods.com/v2/graphql', { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({
        query: 'query($s:String!){collection(slug:$s,viewAdultContent:false){name latestPublishedRevision{revisionNumber modFiles{optional fileId file{modId name version mod{name}}}}}}', variables: { s: slug } }) })
      if (r.errors) throw new Error(r.errors[0].message)
      const c = r.data.collection
      return { name: c.name, revision: c.latestPublishedRevision.revisionNumber, mods: c.latestPublishedRevision.modFiles.map(m => ({ modId: String(m.file.modId), fileId: String(m.fileId), name: m.file.mod?.name || m.file.name, version: m.file.version, optional: m.optional })) }
    },
    endorse: async (pid, id) => {
      const p = load(pid), m = p.mods.find(m => m.id === id), key = settings().nexusKey
      if (p.type !== 'nexus' || !key) throw new Error('Needs a Nexus profile and your Nexus API key')
      await json(`https://api.nexusmods.com/v1/games/${q(p.game)}/mods/${q(id)}/endorse.json`, { apikey: key, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ version: m?.version || '' }) })
      return save({ ...p, mods: p.mods.map(x => x.id === id ? { ...x, endorsed: true } : x) })
    },

    // ---- Mod management extras ----
    // Move a mod so it loads after (wins over) another; order in the list = conflict priority.
    moveMod: (pid, id, afterId) => {
      const p = load(pid), m = p.mods.find(m => m.id === id)
      if (!m) throw new Error('Mod not installed')
      const rest = p.mods.filter(x => x.id !== id), i = rest.findIndex(x => x.id === afterId)
      rest.splice(afterId === null ? 0 : i < 0 ? rest.length : i + 1, 0, m) // null = move to the top
      return save({ ...p, mods: rest })
    },
    diskUsage,
    // ---- Friends (GitHub usernames; status from each friend's public presence gist) ----
    // Friends' status is re-read at most once a minute (fresh: every time, for the 2-minute background tick), so adding a
    // friend or opening the list only fetches what is new.
    friends: async fresh => {
      const s = settings(), me = await social.me(), list = s.friends || [], now = Date.now(), lc = x => String(x).toLowerCase()
      const ps = await Promise.all(list.map(u => { const c = presenceCache[lc(u)]
        return !fresh && c && now - c.at < 60e3 ? c.v : social.presence(u).then(v => (presenceCache[lc(u)] = { at: Date.now(), v }).v, () => null) }))
      const box = !fresh && inboxCache && now - inboxCache.at < 60e3 ? inboxCache.v : (inboxCache = { at: now, v: await social.inbox().catch(() => []) }).v
      const known = new Set(list.map(lc)), ign = new Set([...(s.ignoredRequests || []), ...(s.ignoredInvites || [])].map(lc))
      const mine = new Set(fs.readdirSync(root).flatMap(d => { try { return [load(d).shared?.id] } catch { return [] } }).filter(Boolean))
      return { me, presence: s.presence !== false,
        friends: list.map((u, i) => { const x = ps[i] || {}, t = typeof x.t === 'number' ? x.t : 0
          // A closed or crashed app leaves its last "playing" in the gist: only trust it while the friend is online.
          const online = now - t < 6 * 60e3
          return { login: u, online, seen: t || null, playing: online ? [].concat(x.playing || []).map(String).slice(0, 3).join(', ').slice(0, 80) : '',
            mutual: [].concat(x.friends || []).some(f => lc(f) === lc(me)) } }),
        // Someone added me (a request in my mailbox) and I haven't added them yet.
        requests: [...new Set(box.filter(b => b.type === 'friend' && !known.has(lc(b.from)) && !ign.has(lc(b.from))).map(b => b.from))],
        invites: [...new Map([...ps.flatMap((x, i) => [].concat(x?.invites || []).filter(v => lc(v?.to) === lc(me)).map(v => ({ from: list[i], group: v.group, name: v.name }))),
          ...box.filter(b => b.type === 'invite').map(b => ({ from: b.from, group: b.group, name: b.name }))]
          .filter(v => /^[0-9a-f]{12}$/.test(v.group) && !mine.has(v.group) && !ign.has(v.group)).map(v => [v.group, { ...v, name: String(v.name || 'Group').slice(0, 40) }])).values()] }
    },
    // Sign in with GitHub (device flow): githubLogin gives a code to enter on github.com/login/device,
    // githubLoginFinish waits until it is approved and saves the token (gist access: friends, groups, short links).
    githubStatus: async () => settings().githubToken ? { signedIn: true, login: await social.me().catch(() => null), app: !!GH_CLIENT_ID } : { signedIn: false, app: !!GH_CLIENT_ID },
    githubLogin: async () => {
      if (!GH_CLIENT_ID) throw new Error('Sign in with GitHub is not set up in this version: paste a token under Advanced instead')
      const r = await json('https://github.com/login/device/code', { accept: 'application/json', 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ client_id: GH_CLIENT_ID, scope: 'gist' }) })
      ghDevice = { code: r.device_code, every: (r.interval || 5) * 1000, until: Date.now() + (r.expires_in || 900) * 1000 }
      return { code: r.user_code, url: r.verification_uri }
    },
    githubLoginFinish: async () => {
      const d = ghDevice; if (!d) throw new Error('Press Sign in with GitHub first')
      while (Date.now() < d.until && ghDevice === d) {
        await new Promise(r => setTimeout(r, d.every))
        const r = await json('https://github.com/login/oauth/access_token', { accept: 'application/json', 'content-type': 'application/json' },
          { method: 'POST', body: JSON.stringify({ client_id: GH_CLIENT_ID, device_code: d.code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) }).catch(() => ({}))
        if (r.access_token) { ghDevice = null; setSettingsRaw({ githubToken: r.access_token }); presenceTick().catch(() => {}); return social.me() }
        if (r.error === 'slow_down') d.every += 5000
        else if (r.error === 'access_denied') throw new Error('Sign-in was cancelled on GitHub')
        else if (r.error === 'expired_token') break
      }
      if (ghDevice !== d) return null // a newer sign-in started
      throw new Error('The code expired: press Sign in with GitHub again')
    },
    githubLogout: () => { ghDevice = null; setSettingsRaw({ githubToken: '' }); return true },
    friendAdd: async name => {
      const u = (await social.user(String(name).trim().replace(/^@/, ''))).login, list = settings().friends || []
      if (!list.some(x => x.toLowerCase() === u.toLowerCase())) setSettingsRaw({ friends: [...list, u].slice(0, 200) }), presenceTick().catch(() => {})
      // The request lands in their mailbox, so they see it without typing my name.
      social.notify(u, { type: 'friend' }).catch(e => emit('toast', { text: e.message, error: true }))
      return u
    },
    friendRemove: name => { setSettingsRaw({ friends: (settings().friends || []).filter(x => x !== name) }); presenceTick().catch(() => {}) },
    presenceTick,
    ignoreInvite: gid => { setSettingsRaw({ ignoredInvites: [...(settings().ignoredInvites || []), String(gid)].slice(-100) }) },
    ignoreRequest: login => { setSettingsRaw({ ignoredRequests: [...(settings().ignoredRequests || []), String(login)].slice(-200) }); inboxCache = null },
    // ---- Shared groups ----
    groupCreate: async pid => {
      const p = load(pid)
      if (p.follow) throw new Error('Unfollow this pack first: a followed pack can only be changed by its owner')
      if (!p.shared) save({ ...p, shared: { id: crypto.randomBytes(6).toString('hex'), key: modsKey(p) } })
      return groupSyncRaw(pid)
    },
    groupSync: (pid, show) => groupSync(pid, show && (text => emit('status', { pid, text }))),
    // The invite (in my status gist) and the group change go out at the same time.
    groupInvite: async (pid, user) => {
      if (!Social.USER.test(user)) throw new Error('Unknown user')
      const p = load(pid), s = settings()
      if (!p.shared) throw new Error('Make this profile a shared group first')
      setSettingsRaw({ sentInvites: [...(s.sentInvites || []).filter(i => !(i.to === user && i.group === p.shared.id)), { to: user, group: p.shared.id, name: p.name, t: Date.now() }].slice(-50) })
      const [r] = await Promise.all([groupSyncRaw(pid, { members: await member(user) }), presenceTick().catch(() => {}),
        social.notify(user, { type: 'invite', group: p.shared.id, name: p.name }).catch(() => {})]) // reaches them even if they haven't added me
      return r
    },
    // Check: sync, then list what still differs from the group (mods only on this PC, missing ones, other versions).
    groupCheck: async pid => { const r = await groupSyncRaw(pid); return { ...r, diff: groupDiff(r.profile) } },
    // Re-sync: download every group mod again (broken or half-downloaded files), then sync. Mods that fail stay in the group.
    groupResync: async pid => {
      await groupSyncRaw(pid)
      inGroupSync[pid] = true // the files are gone for a moment: that must not count as removing them from the group
      const failedIds = []
      try {
        const p = load(pid), want = Object.entries(p.shared.state.mods).filter(([, e]) => !e.del && !e.mp)
        // The fresh copies keep each mod's switches (pin, off, note, from the modpack): otherwise the next sync would send
        // "unpinned" / "switched on" for every mod to the whole group.
        const flags = Object.fromEntries(p.mods.map(m => [m.id, { disabled: m.disabled, pinned: m.pinned, note: m.note, fromPack: m.fromPack }]))
        for (const m of p.mods.filter(m => want.some(([id]) => id === m.id))) rmMod(p, m)
        p.mods = p.mods.filter(m => !want.some(([id]) => id === m.id)); save(p)
        await installMany(p, want.map(([id, e]) => ({ id, v: e.v, src: e.src, extra: e.f ? { file: e.f, name: e.n } : undefined })), undefined, x => failedIds.push(x.id))
        for (const m of p.mods) if (flags[m.id]) for (const [k, v] of Object.entries(flags[m.id])) v === undefined ? delete m[k] : m[k] = v
        p.shared.failed = [...new Set([...(p.shared.failed || []), ...failedIds])]; save(p)
      } finally { delete inGroupSync[pid] }
      const r = await groupSyncRaw(pid)
      return { ...r, diff: groupDiff(r.profile) }
    },
    groupKick: async (pid, user) => groupSyncRaw(pid, { members: await member(user, true) }),
    groupLeave: async pid => groupSyncRaw(pid, { members: await member(await social.me(), true) }),
    groupJoin: async (from, gid, name) => {
      if (!Social.USER.test(from) || !/^[0-9a-f]{12}$/.test(gid)) throw new Error('Invalid invite')
      const raw = await social.group(from, gid)
      if (!raw) throw new Error(`${from} hasn't shared this group yet. Try again in a minute.`)
      const p = create({ name: name || raw.n, type: raw.t, game: raw.g, gameId: raw.gi, gameName: raw.gn, mc: raw.mc, icon: raw.i, banner: raw.b })
      const c = cleanGroup(raw, p)
      save({ ...p, shared: { id: gid, state: { members: c.members, mods: {} }, key: modsKey(p) } })
      return groupSyncRaw(p.id)
    },
    cleanup: async pid => {
      const { orphans } = await diskUsage(pid)
      for (const o of orphans) fs.rmSync(inside(path.join(dir(pid), 'files'), o), { recursive: true, force: true })
      // Stored files no profile links to any more (only the store's own link left).
      for (const f of fs.existsSync(store) ? fs.readdirSync(store) : []) try { if (fs.statSync(path.join(store, f)).nlink === 1) fs.rmSync(path.join(store, f)) } catch {}
      return orphans.length
    },
    // Remove everything this profile put into the game folder (like Vortex "Purge").
    purge: id => {
      const p = load(id)
      for (const f of p.deployed || []) undeploy(p, f)
      return save({ ...p, deployed: [] })
    },
    updateMod: (pid, id, patch) => {
      const p = load(pid), m = p.mods.find(m => m.id === id)
      if (m && 'pinned' in patch) m.pinned = !!patch.pinned || undefined
      if (m && 'note' in patch) m.note = String(patch.note || '').slice(0, 300) || undefined
      if (m && 'channel' in patch) m.channel = ['release', 'beta'].includes(patch.channel) ? patch.channel : undefined
      return save(p)
    },
    // Dependencies installed automatically that nothing needs any more.
    orphans: pid => {
      const p = load(pid), needed = new Set(p.mods.flatMap(m => m.deps || []))
      return p.mods.filter(m => m.auto && !needed.has(m.id)).map(m => ({ id: m.id, name: m.name }))
    },
    // Same file written by two enabled mods, or Modrinth "incompatible" pairs. Deadlock VPKs aren't: Deploy renumbers them.
    conflicts: async pid => {
      const p = load(pid), on = p.mods.filter(m => !m.disabled), owner = {}, out = []
      for (const m of on) for (const f of m.files) (owner[f] ||= []).push(m)
      for (const [file, ms] of Object.entries(owner)) if (ms.length > 1 && !/\/config\//i.test(`/${file}`) && !(presetOf(p)?.vpk && /\.vpk$/i.test(file))) out.push({ type: 'file', file, mods: ms.map(m => m.name), ids: ms.map(m => m.id), winner: ms.at(-1).name })
      for (const m of on) for (const bad of m.incompat || []) { const o = on.find(x => x.id === bad); if (o) out.push({ type: 'incompatible', mods: [m.name, o.name], pair: srcOf(p, m) === 'modrinth' && !m.pack ? [m.id, o.id] : undefined }) }
      // Required mods that are missing or switched off (deps recorded at install).
      const missing = [...new Set(on.flatMap(m => (m.deps || []).filter(d => !on.some(x => x.id === d))))]
      const unknown = missing.filter(d => !depNames[d] && !p.mods.some(x => x.id === d) && ID.modrinth.test(d))
      if (unknown.length) for (const x of await json(`${MR}/projects?ids=${q(JSON.stringify(unknown))}`).catch(() => [])) depNames[x.id] = x.title
      for (const d of missing) {
        const off = p.mods.find(x => x.id === d)
        out.push({ type: 'missing', dep: d, depName: off?.name || depNames[d] || d, disabled: !!off, mods: on.filter(m => m.deps?.includes(d)).map(m => m.name) })
      }
      // Same mod twice (e.g. a modpack's copy and a separately installed one): jar names equal once the version is cut off.
      const key = f => path.basename(f).toLowerCase().replace(/\.jar$/, '').split(/[-_+ ]/).filter((t, i, a) => !a.slice(0, i + 1).some(x => /^(v?\d|mc\d)/.test(x))).join('-')
      const jars = {}
      for (const m of on) for (const f of m.files) if (/^mods\/[^/]+\.jar$/i.test(f) && key(f)) (jars[key(f)] ||= []).push({ m, f })
      // Same mod ID inside two jars catches renamed copies too (Fabric refuses to start with both).
      if (p.type === 'modrinth') for (const m of on) for (const f of m.files) if (/^mods\/[^/]+\.jar$/i.test(f)) for (const id of jarIds(mf(p, m, f)).ids) (jars[`id:${id}`] ||= []).push({ m, f })
      const seen = new Set()
      for (const list of Object.values(jars)) {
        const files = [...new Set(list.map(x => x.f))].sort()
        if (files.length < 2 || seen.has(files.join('|'))) continue
        seen.add(files.join('|')); const one = files.map(f => list.find(x => x.f === f))
        out.push({ type: 'duplicate', mods: one.map(x => x.m.name), ids: one.map(x => x.m.id), files: files.map(f => path.basename(f)) })
      }
      // "All in one" jars: 2+ mods packed inside one jar that are also installed on their own. (One bundled library, like
      // Cloth Config inside AppleSkin, is normal: the game picks one copy.)
      if (p.type === 'modrinth') {
        const top = {}
        for (const m of on) for (const f of m.files) if (/^mods\/[^/]+\.jar$/i.test(f)) for (const id of jarIds(mf(p, m, f)).ids) top[id] ||= m
        for (const m of on) for (const f of m.files) if (/^mods\/[^/]+\.jar$/i.test(f)) {
          const inner = [...new Set(jarIds(mf(p, m, f)).nested.map(id => top[id]).filter(x => x && x !== m))]
          if (inner.length > 1) out.push({ type: 'bundled', mods: [m.name, ...inner.map(x => x.name)], ids: [m.id, ...inner.map(x => x.id)] })
        }
      }
      // Damaged or missing mod files (download cut off, antivirus, deleted by hand).
      for (const m of on.filter(m => !m.steam)) {
        const f = m.files.find(f => { const full = mf(p, m, f); return !fs.existsSync(full) || (/\.(jar|zip)$/i.test(f) && !zipOkCached(full)) })
        if (f) out.push({ type: 'broken', mods: [m.name], ids: [m.id], file: path.basename(f), missing: !fs.existsSync(mf(p, m, f)), local: m.src === 'local' })
      }
      // Problems you chose to ignore (Ignore button) are flagged, so the banner and Play skip them but can show them again.
      const ign = new Set(p.ignored || [])
      for (const x of out) x.key = `${x.type}:${[x.file, x.dep, ...(x.files || []), ...(x.ids || x.mods)].filter(Boolean).join('|')}`, x.ignored = ign.has(x.key) || undefined
      return out
    },

    // Fix everything: every problem the app can repair, as steps; fixApply runs the ones you keep ticked.
    // Duplicates keep the modpack's copy, else the one installed last (the one you picked on purpose).
    fixPlan: async pid => {
      const p = load(pid), steps = [], seen = new Set(), name = id => p.mods.find(m => m.id === id)?.name || id
      const add = s => { const key = `${s.kind}:${s.id || s.pair.join('|')}`; if (!seen.has(key)) seen.add(key), steps.push({ ...s, key }) }
      for (const x of (await M.conflicts(pid)).filter(x => !x.ignored)) {
        if (x.type === 'missing' && x.disabled) add({ kind: 'enable', id: x.dep, text: `Turn on ${x.depName}`, why: `Needed by ${x.mods.join(', ')}` })
        else if (x.type === 'missing' && p.type === 'modrinth' && ID.modrinth.test(x.dep)) add({ kind: 'install', id: x.dep, text: `Install ${x.depName}`, why: `Needed by ${x.mods.join(', ')}` })
        else if (x.type === 'incompatible' && x.pair) add({ kind: 'resolve', pair: x.pair, text: `Install a ${x.mods[0]} version that works with ${x.mods[1]}`, why: `${x.mods.join(' and ')} are incompatible` })
        else if (x.type === 'duplicate') {
          const ms = [...new Set(x.ids)].map(id => p.mods.find(m => m.id === id)).filter(Boolean); if (ms.length < 2) continue
          const keep = ms.find(m => m.pack) || ms.reduce((a, b) => (b.added || 0) >= (a.added || 0) ? b : a)
          for (const m of ms) if (m !== keep && !m.pack) add({ kind: 'disable', id: m.id, text: `Switch off ${m.name}`, why: `Same mod as ${keep.name} (${x.files.join(' and ')})` })
        } else if (x.type === 'bundled') for (const id of x.ids.slice(1)) add({ kind: 'disable', id, text: `Switch off ${name(id)}`, why: `${x.mods[0]} already contains it` })
        else if (x.type === 'broken') add(x.local ? { kind: 'none', id: x.ids[0], text: `Add ${x.mods[0]} again (drag the file in)`, why: `${x.file} is ${x.missing ? 'missing' : 'damaged'}` }
          : { kind: 'reinstall', id: x.ids[0], text: `Download ${x.mods[0]} again`, why: `${x.file} is ${x.missing ? 'missing' : 'damaged'}` })
      }
      return steps
    },
    fixApply: async (pid, keys = []) => {
      const done = [], failed = []
      for (const s of (await M.fixPlan(pid)).filter(s => keys.includes(s.key) && s.kind !== 'none')) {
        try {
          if (s.kind === 'enable' || s.kind === 'disable') M.setDisabled(pid, s.id, s.kind === 'disable')
          else if (s.kind === 'install') await install(pid, 'modrinth', s.id)
          else if (s.kind === 'resolve') await M.resolveConflict(pid, ...s.pair)
          else { const p = load(pid), m = p.mods.find(m => m.id === s.id); await install(pid, srcOf(p, m), m.id, vidOf(m)) }
          done.push(s.text)
        } catch (e) { failed.push(`${s.text}: ${e.message}`) }
      }
      return { profile: load(pid), done, failed }
    },

    configs: (pid, where) => {
      const p = load(pid); let d; try { d = cfgRoot(p, where) } catch { return [] }
      return walk(d).filter(f => CFG_EDIT.test(f)).map(f => { const st = fs.statSync(path.join(d, f)); return { rel: f, size: st.size, mtime: st.mtimeMs, edited: fs.existsSync(cfgOrig(p, f, where)) } })
        .filter(x => x.size < 2e6).sort((a, b) => a.rel.localeCompare(b.rel))
    },
    configRead: (pid, rel, where) => cfgRead(load(pid), String(rel), where),
    // changes: { [field id]: value } for a form, or text: the whole file (files that aren't forms).
    configSave: (pid, rel, { changes, text } = {}, where) => {
      const p = load(pid); rel = String(rel); if (!CFG_EDIT.test(rel)) throw new Error('Not a config file')
      const f = inside(cfgRoot(p, where), rel), now = fs.readFileSync(f, 'utf8'), o = cfgOrig(p, rel, where)
      const next = text != null ? String(text) : cfgedit.apply(now, rel, changes || {})
      if (next.length > 2e6) throw new Error('File too big')
      if (!fs.existsSync(o)) fs.mkdirSync(path.dirname(o), { recursive: true }), fs.writeFileSync(o, now)
      writeAtomic(f, next)
      return cfgRead(p, rel, where)
    },
    // Search every config: setting names, sections, descriptions, file names (plain-text files: their lines).
    configSearch: (pid, q, where) => {
      const p = load(pid), needle = String(q).toLowerCase().trim(), out = []
      if (!needle) return out
      for (const { rel } of M.configs(pid, where)) {
        let r; try { r = cfgRead(p, rel, where) } catch { continue }
        for (const x of r.fields) if (`${rel} ${x.section} ${x.key} ${x.desc}`.toLowerCase().includes(needle)) out.push({ rel, id: x.id, key: x.key, section: x.section, value: x.value })
        if (r.text) r.text.split('\n').forEach((l, i) => l.toLowerCase().includes(needle) && out.push({ rel, line: i + 1, key: l.trim().slice(0, 80) }))
        if (out.length >= 200) break
      }
      return out.slice(0, 200)
    },

    // Incompatible pair (a says b is incompatible): install the newest version of a for this game version + loader that
    // doesn't say so, and pin it so Update all doesn't bring the conflict back.
    resolveConflict: async (pid, a, b) => {
      const p = load(pid), m = p.mods.find(m => m.id === a), o = p.mods.find(m => m.id === b)
      if (!m || !o || !ID.modrinth.test(a)) throw new Error('Mod not installed')
      const loaders = p.mc.loader === 'vanilla' ? '' : `loaders=${q([p.mc.loader])}&`
      const v = (await json(`${MR}/project/${q(a)}/version?${loaders}game_versions=${q([p.mc.version])}`))
        .find(v => v.id !== m.vid && !v.dependencies.some(d => d.dependency_type === 'incompatible' && d.project_id === b))
      if (!v) throw new Error(`No version of ${m.name} for ${p.mc.loader} ${p.mc.version} works with ${o.name}. Switch one of them off.`)
      await install(pid, 'modrinth', a, v.id)
      const q2 = load(pid); q2.mods.find(x => x.id === a).pinned = true
      return { profile: save(q2), text: `${m.name} ${v.version_number} works with ${o.name} (pinned)` }
    },

    // Preview what a share code / followed profile would change. With pid: diff against that profile.
    preview: async (input, pid) => {
      const { d } = await parseShare(input), p = pid && load(pid)
      return { name: d.n, type: d.t, game: d.g, gameName: d.gn, mc: d.mc, count: d.m.length, diff: p ? diff(p, d) : null }
    },
    sync: async (pid, input, { remove: drop } = {}) => {
      const { d, cfg, rev, owner } = await parseShare(input)
      snapshot(pid, 'Before syncing with a friend')
      const r = await syncData(pid, d, drop, cfg)
      if (rev && r.profile.follow && `gist:${r.profile.follow.gist}` === String(input).trim()) r.profile = save({ ...r.profile, follow: { ...r.profile.follow, rev, owner: owner || r.profile.follow.owner } })
      return r
    },

    publish: pid => publishGist(pid),
    // Live share: mods changed since friends last got an update.
    sharePending: pid => { const p = load(pid); return !!(p.publish && p.publishRev && shareRev(p) !== p.publishRev) },
    // Stop live share: friends keep the pack but get no more updates (the old gist stays as it is).
    unpublish: pid => { const p = load(pid); delete p.publish; delete p.publishRev; return save(p) },
    // Followers keep their own changes: stop following, the profile becomes a normal one.
    unfollow: pid => { const p = load(pid); delete p.follow; return save(p) },
    follow: async (gist, name) => {
      gist = hexId(gist)
      const { d, rev, owner } = await parseShare(`gist:${gist}`)
      const res = await importData(d, name)
      res.profile = save({ ...load(res.profile.id), follow: { gist, rev, owner } })
      return res
    },
    checkFollow: async pid => {
      const p = load(pid)
      if (!p.follow) return null
      const { d, rev, owner } = await parseShare(`gist:${p.follow.gist}`)
      return { changed: rev !== p.follow.rev, diff: diff(p, d), owner: owner || p.follow.owner }
    },

    // Reads the newest crash report / log and points at installed mods it mentions.
    analyzeCrash: pid => {
      const p = load(pid), dirs = ['crash-reports', 'logs'].map(d => path.join(p.target || '', d))
      const file = dirs.flatMap(d => fs.existsSync(d) ? fs.readdirSync(d).filter(f => /\.(txt|log)$/.test(f)).map(f => path.join(d, f)) : [])
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
      if (!file) return { suspects: [] }
      const text = fs.readFileSync(file, 'utf8')
      const words = new Set([
        ...[...text.matchAll(/Suspected Mods?:([^\n]+)/gi)].flatMap(m => [...m[1].matchAll(/\(([\w-]+)\)/g)].map(x => x[1])),
        ...[...text.matchAll(/(?:Mod ID|modid|from mod)[: ']+([\w-]+)/gi)].map(m => m[1]),
        ...[...text.matchAll(/([\w.+-]+\.jar)/g)].map(m => m[1]),
      ].map(norm).filter(w => w.length > 2 && !['minecraft', 'fabricloader', 'java', 'forge', 'neoforge', 'mixinextras', 'fabricapi'].includes(w)))
      const suspects = p.mods.filter(m => !m.disabled && [...words].some(w => m.files.some(f => norm(path.basename(f)).includes(w)) || norm(m.name) === w))
      const lines = text.split('\n'), i = lines.findIndex(l => /Description:|Exception|Error:/.test(l))
      return { file: path.relative(p.target, file), time: fs.statSync(file).mtimeMs, crash: path.basename(path.dirname(file)) === 'crash-reports',
        suspects: suspects.map(m => ({ id: m.id, name: m.name })), snippet: lines.slice(Math.max(0, i), i + 8).join('\n') }
    },

    // Installed Java runtimes (managed ones + common install folders).
    javaList: () => {
      const exe = process.platform === 'win32' ? 'javaw.exe' : 'java'
      const roots = [path.join(root, '..', 'minecraft', 'runtime'),
        ...(process.platform === 'win32' ? ['ProgramFiles', 'ProgramFiles(x86)'].flatMap(k => process.env[k] ? ['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'BellSoft', 'Amazon Corretto'].map(v => path.join(process.env[k], v)) : []) : ['/usr/lib/jvm'])]
      const found = roots.flatMap(r => { try { return fs.readdirSync(r).map(d => path.join(r, d, 'bin', exe)) } catch { return [] } })
      if (process.env.JAVA_HOME) found.push(path.join(process.env.JAVA_HOME, 'bin', exe))
      return [...new Set(found)].filter(f => fs.existsSync(f)).map(f => ({ path: f, label: path.basename(path.dirname(path.dirname(f))) }))
    },

    // ---- Minecraft server (local, optional public address through bore.pub) ----
    serverStatus: pid => {
      const s = servers[pid], p = load(pid), icon = path.join(sdirOf(pid), 'server-icon.png')
      return { running: !!s, online: !!s?.online, saving: !!s?.saving, address: s?.address, lan: s?.lan, bedrock: s?.bedrock, bedrockPublic: s?.bedrockPublic, voice: s?.voice, playit: !!playitSecret() && settings().tunnel !== 'bore', players: s ? [...s.players] : [],
        since: s?.since, stats: s?.stats || [], log: s?.log || lastLogs[pid] || [], issues: s ? [] : lastIssues[pid] || [], opts: p.server || {}, kind: kindOf(p),
        icon: fs.existsSync(icon) ? 'data:image/png;base64,' + fs.readFileSync(icon).toString('base64') : null, ram: Math.round(os.totalmem() / 1048576) }
    },
    serverCmd: (pid, cmd) => { servers[pid]?.child?.stdin.write(String(cmd).replace(/\n/g, ' ') + '\n'); return true },
    serverStop: pid => {
      if (String(pid).startsWith('fivem:')) return fivem.stop(pid.slice(6)) // so tray and quit stop FiveM like the Minecraft servers
      const s = servers[pid]; if (!s || s.saving) return true
      s.stopping = true
      if (!s.child) throw new Error('The server is still preparing — wait a moment')
      String(s.stopCmds || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(c => s.child.stdin.write(c + '\n'))
      s.child.stdin.write('stop\n'); return true
    },
    serversRunning: () => [...Object.keys(servers), ...fivem.running().map(id => 'fivem:' + id)],
    ...Object.fromEntries(Object.entries(fivem).filter(([k]) => !['running', 'dir'].includes(k)).map(([k, f]) => ['fivem' + k[0].toUpperCase() + k.slice(1), f])),
    fivemDir: fivem.dir,
    // Quitting: 'sending' while a connected friend is still getting your newest world, 'unsent' when nobody has it and nobody
    // is online to get it, else null.
    syncthingState: async () => {
      if (!st.running()) return null
      const ids = fs.readdirSync(root).map(id => { try { return stFolder(load(id)) } catch { return null } }).filter(Boolean)
      let out = null
      for (const id of ids) {
        const s = await st.status(id).catch(() => null); if (!s?.peers.length) continue
        // Just saved: friends may not even know about the new version yet (their completion still reads 100%).
        if (Date.now() - (pushedAt[id] || 0) < 60e3) { if (s.peers.some(p => p.connected)) return 'sending'; out = 'unsent'; continue }
        if (s.peers.some(p => p.connected && p.completion < 100)) return 'sending'
        if (!s.peers.some(p => p.completion >= 100) && !s.peers.some(p => p.connected)) out = 'unsent'
      }
      return out
    },
    syncthingStop: () => st.stop(),
    // Every running server: online yet, who is on (the rail and Server tab turn green; joins show a notice).
    serversState: () => Object.fromEntries(Object.entries(servers).map(([id, s]) => [id, { online: !!s.online, players: [...(s.players || [])] }])),
    // Server → Mods tab: every mod jar and whether the server loads it; on/off here changes the server only (next start).
    serverMods: async pid => (await serverPlan(load(pid))).rows.map(({ full, ...r }) => r),
    setServerMod: (pid, key, on, client) => {
      const p = load(pid), k = String(key), drop = l => (l || []).filter(x => x !== k)
      p.serverOff = on ? drop(p.serverOff) : [...drop(p.serverOff), k]
      p.serverForce = on && client ? [...drop(p.serverForce), k] : drop(p.serverForce)
      return save(p)
    },
    serverDir: pid => { const d = sdirOf(pid); fs.mkdirSync(d, { recursive: true }); return d },
    serverStart: (pid, opts = {}) => startServer(pid, opts),
    serverRestart: async pid => {
      const s = servers[pid]; if (!s?.child) throw new Error('Server is not running')
      s.restart = true; s.stopping = true; s.child.stdin.write('stop\n'); return true
    },
    // Server files + world of every type go; p.server resets so the setup screen shows again. Backups (server-backups) stay.
    deleteServer: pid => {
      if (servers[pid]) throw new Error('Stop the server first')
      for (const k of ['profile', 'bedrock', 'pack']) fs.rmSync(sdirOf(pid, k), { recursive: true, force: true })
      const { server, ...p } = load(pid); releaseLock(pid); return save(p)
    },
    // A modpack's server pack zip (e.g. from the pack's website): unpacked into its own server folder. The world and
    // server.properties stay on re-import; the old mods folder goes, so mods the new version dropped don't linger.
    // shortcut: unzips in memory (packs are a few hundred MB), stream it if packs get much bigger.
    importServerPack: (pid, file) => {
      if (servers[pid]) throw new Error('Stop the server first')
      const files = Object.entries(unzipSync(fs.readFileSync(file))).filter(([f]) => !f.endsWith('/'))
      if (!files.length) throw new Error('That zip is empty')
      // Many packs wrap everything in one top folder.
      const top = files[0][0].split('/')[0] + '/', strip = files.every(([f]) => f.startsWith(top)) ? top.length : 0
      const sdir = sdirOf(pid, 'pack'), keep = ['server.properties']
      fs.rmSync(path.join(sdir, 'mods'), { recursive: true, force: true })
      for (const [f, d] of files) { const rel = f.slice(strip); if (rel && !(keep.includes(rel) && fs.existsSync(path.join(sdir, rel)))) write(sdir, rel, d) }
      const p = load(pid); return save({ ...p, server: { ...p.server, pack: path.basename(file) } }).server
    },
    // Server pack mods: the jars in its mods folder. Off = renamed to .jar.disabled (what the loaders skip).
    packMods: pid => {
      const d = path.join(sdirOf(pid, 'pack'), 'mods')
      return (fs.existsSync(d) ? fs.readdirSync(d) : []).filter(f => /\.jar(\.disabled)?$/i.test(f))
        .map(f => ({ file: f, name: f.replace(/\.jar(\.disabled)?$/i, ''), on: !/\.disabled$/i.test(f), size: fs.statSync(path.join(d, f)).size })).sort((a, b) => a.name.localeCompare(b.name))
    },
    packModSet: (pid, file, on) => {
      if (servers[pid]) throw new Error('Stop the server first')
      const d = path.join(sdirOf(pid, 'pack'), 'mods'), from = inside(d, String(file)), base = String(file).replace(/\.disabled$/i, '')
      if (!/\.jar$/i.test(base) || !fs.existsSync(from)) throw new Error('Mod not found')
      fs.renameSync(from, inside(d, on ? base : base + '.disabled')); return true
    },
    packModRemove: (pid, file) => {
      if (servers[pid]) throw new Error('Stop the server first')
      const f = inside(path.join(sdirOf(pid, 'pack'), 'mods'), String(file))
      if (!/\.jar(\.disabled)?$/i.test(f)) throw new Error('Not a mod'); fs.rmSync(f, { force: true }); return true
    },
    // From your computer (a .jar), or from Modrinth for the profile's Minecraft version and loader (server packs are made
    // for the same pack the profile plays). Client-only mods are refused: the server would crash or skip them.
    packModAdd: async (pid, { file, project } = {}) => {
      if (servers[pid]) throw new Error('Stop the server first')
      const p = load(pid), d = path.join(sdirOf(pid, 'pack'), 'mods')
      if (file) {
        if (!/\.jar$/i.test(file)) throw new Error('Pick a .jar file')
        fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(file, inside(d, path.basename(file))); return path.basename(file)
      }
      if (!/^\w+$/.test(project)) throw new Error('Bad mod id')
      const proj = await json(`${MR}/project/${q(project)}`)
      if (proj.server_side === 'unsupported') throw new Error(`${proj.title} is client-only: it doesn't run on a server`)
      const v = (await json(`${MR}/project/${q(project)}/version?loaders=${q([p.mc.loader])}&game_versions=${q([p.mc.version])}`))[0]
      if (!v) throw new Error(`${proj.title} has no version for ${p.mc.loader} ${p.mc.version}`)
      const f = v.files.find(f => f.primary) || v.files[0], data = await lib.bytes(f.url)
      if (crypto.createHash('sha512').update(data).digest('hex') !== f.hashes.sha512) throw new Error('The download is damaged (checksum mismatch). Try again.')
      write(d, path.basename(f.filename), data); return proj.title
    },
    setServerOpts: (pid, o = {}) => { const p = load(pid); return save({ ...p, server: { ...p.server, ...srvOpts(o) } }).server },
    setServerKind: (pid, kind) => {
      if (!['profile', 'paper', 'purpur', 'bedrock', 'pack'].includes(kind)) throw new Error('Unknown server type')
      if (servers[pid]) throw new Error('Stop the server first')
      const p = load(pid); return save({ ...p, server: { ...p.server, kind, port: kind === 'bedrock' ? 19132 : (p.server?.port === 19132 ? 25565 : p.server?.port) } }).server
    },

    // server.properties editor (whitelisted keys only).
    serverProps: pid => readProps(path.join(sdirOf(pid), 'server.properties')),
    setServerProps: (pid, patch) => {
      const file = path.join(sdirOf(pid), 'server.properties'), cur = readProps(file)
      for (const [k, v] of Object.entries(patch)) if (PROPS.includes(k)) cur[k] = String(v).replace(/[\r\n]/g, ' ').slice(0, 400)
      writeProps(file, cur)
      return cur
    },
    setServerIcon: (pid, dataUrl) => {
      const m = String(dataUrl).match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/)
      if (!m || m[1].length > 200e3) throw new Error('Icon must be a PNG')
      write(sdirOf(pid), 'server-icon.png', Buffer.from(m[1], 'base64')); return true
    },
    // SHA1 for a resource pack URL (server.properties resource-pack-sha1).
    sha1Url: async u => {
      if (!/^https:\/\//.test(u)) throw new Error('Resource pack URL must be https')
      return crypto.createHash('sha1').update(await lib.bytes(u)).digest('hex')
    },

    // Players: online (from log), known (usercache), ops / whitelist / bans (server json files); actions go through the console.
    serverPlayers: pid => {
      const kind = kindOf(load(pid)), sdir = sdirOf(pid, kind)
      const names = f => { try { return JSON.parse(fs.readFileSync(path.join(sdir, f), 'utf8')).map(x => x.name).filter(Boolean) } catch { return [] } }
      // Play time includes the current session of players online now.
      const s = servers[pid], live = s?.joined || {}
      const history = Object.fromEntries(Object.entries(s?.hist || readJson(path.join(sdir, 'mm-players.json')) || {})
        .map(([n, h]) => [n, { ...h, secs: h.secs + (live[n] ? Math.round((Date.now() - live[n]) / 1000) : 0) }]))
      return kind === 'bedrock'
        ? { online: [...(s?.players || [])], ops: [], whitelist: names('allowlist.json'), banned: [], known: [], bedrock: true, history }
        : { online: [...(s?.players || [])], ops: names('ops.json'), whitelist: names('whitelist.json'), banned: names('banned-players.json'), known: names('usercache.json'), history }
    },
    // World pregeneration with Chunky (added to this server only, not the profile): fewer lag spikes while players explore.
    // Returns 'started', or 'installed' / 'restart' when Chunky was just added or the server isn't up.
    serverPregen: async (pid, radius) => {
      const p = load(pid), kind = kindOf(p), sdir = sdirOf(pid, kind), s = servers[pid], r = Math.round(+radius)
      if (!(r >= 100 && r <= 100000)) throw new Error('Radius: 100 to 100000 blocks')
      const loader = kind === 'profile' ? p.mc.loader : kind
      if (kind === 'bedrock' || loader === 'vanilla') throw new Error('Pregeneration needs a Fabric, Quilt, Forge, NeoForge, Paper or Purpur server')
      const folder = kind === 'profile' ? 'mods' : 'plugins'
      let have = false; try { have = fs.readdirSync(path.join(sdir, folder)).some(f => /^chunky.*\.jar$/i.test(f)) } catch {}
      if (!have) {
        const loaders = kind === 'profile' ? [loader === 'quilt' ? 'fabric' : loader] : PLUGIN_LOADERS
        const v = (await json(`${MR}/project/chunky/version?loaders=${q(loaders)}&game_versions=${q([p.mc.version])}`))[0]
        if (!v) throw new Error(`Chunky has no build for ${loader} ${p.mc.version}`)
        const f = v.files.find(f => f.primary) || v.files[0]
        write(sdir, `${folder}/${path.basename(f.filename)}`, await lib.bytes(f.url))
        return s ? 'restart' : 'installed'
      }
      if (!s?.online) return 'installed'
      for (const c of [`chunky radius ${r}`, 'chunky start', 'chunky confirm']) s.child.stdin.write(c + '\n')
      return 'started'
    },
    playerAction: (pid, action, name) => {
      const bedrock = kindOf(load(pid)) === 'bedrock'
      const cmd = { op: 'op', deop: 'deop', kick: 'kick', ban: !bedrock && 'ban', pardon: !bedrock && 'pardon', allow: bedrock ? 'allowlist add' : 'whitelist add', disallow: bedrock ? 'allowlist remove' : 'whitelist remove' }[action]
      if (!cmd || !/^[A-Za-z0-9_ ]{1,16}$/.test(name)) throw new Error('Invalid player action')
      if (!servers[pid]) throw new Error('Start the server to manage players')
      servers[pid].child.stdin.write(`${cmd} ${bedrock && /\s/.test(name) ? `"${name}"` : name}\n`)
      if (!bedrock && (action === 'allow' || action === 'disallow')) servers[pid].child.stdin.write('whitelist reload\n')
      return true
    },
    // Deletes a player's inventory/position, stats and advancements (server must be stopped).
    resetPlayer: (pid, name) => {
      if (servers[pid]) throw new Error('Stop the server first')
      const sdir = sdirOf(pid), level = readProps(path.join(sdir, 'server.properties'))['level-name'] || 'world'
      let cache = []; try { cache = JSON.parse(fs.readFileSync(path.join(sdir, 'usercache.json'), 'utf8')) } catch {}
      const uuid = cache.find(c => c.name === name)?.uuid
      if (!uuid || !/^[\w-]{32,36}$/.test(uuid)) throw new Error(`${name} has never joined`)
      for (const f of [`playerdata/${uuid}.dat`, `playerdata/${uuid}.dat_old`, `stats/${uuid}.json`, `advancements/${uuid}.json`]) fs.rmSync(inside(path.join(sdir, level), f), { force: true })
      return true
    },

    // World backups (zip of the world folders), restore while stopped.
    backups: pid => {
      const b = path.join(dir(pid), 'server-backups')
      return fs.existsSync(b) ? fs.readdirSync(b).filter(f => f.endsWith('.zip')).map(f => ({ name: f, size: fs.statSync(path.join(b, f)).size, time: fs.statSync(path.join(b, f)).mtimeMs })).sort((a, b) => b.time - a.time) : []
    },
    backup: pid => backupWorld(pid),
    restoreBackup: (pid, name) => {
      if (servers[pid]) throw new Error('Stop the server before restoring')
      if (!/^[\w.-]+\.zip$/.test(name)) throw new Error('Bad backup name')
      const kind = kindOf(load(pid)), sdir = sdirOf(pid, kind)
      const zip = unzipSync(fs.readFileSync(inside(path.join(dir(pid), 'server-backups'), name)))
      for (const d of worldDirs(pid, kind)) fs.rmSync(inside(sdir, d), { recursive: true, force: true })
      for (const [f, data] of Object.entries(zip)) if (!f.endsWith('/')) write(sdir, f, data)
      return true
    },
    deleteBackup: (pid, name) => {
      if (!/^[\w.-]+\.zip$/.test(name)) throw new Error('Bad backup name')
      fs.rmSync(inside(path.join(dir(pid), 'server-backups'), name), { force: true }); return true
    },

    // Plugins for Paper / Purpur servers (Modrinth + Hangar).
    pluginSearch: async (pid, src, text = '', page = 1) => {
      const p = load(pid)
      if (src === 'hangar') {
        const r = await json(`https://hangar.papermc.io/api/v1/projects?q=${q(text)}&platform=PAPER&version=${q(p.mc.version)}&sort=-downloads&limit=20&offset=${(page - 1) * 20}`)
        return { pages: Math.ceil(r.pagination.count / 20), items: r.result.map(x => ({ id: `${x.namespace.owner}/${x.namespace.slug}`, title: x.name, author: x.namespace.owner, desc: x.description, icon: x.avatarUrl, downloads: x.stats.downloads })) }
      }
      // src 'mods': mods for a server pack (its loader, server-side ones only).
      const facets = src === 'mods' ? [['project_type:mod'], [`categories:${p.mc.loader}`], [`versions:${p.mc.version}`], ['server_side:required', 'server_side:optional']]
        : [['project_type:plugin'], PLUGIN_LOADERS.map(l => `categories:${l}`), [`versions:${p.mc.version}`]]
      const r = await json(`${MR}/search?query=${q(text)}&facets=${q(facets)}&index=${text ? 'relevance' : 'downloads'}&limit=20&offset=${(page - 1) * 20}`)
      return { pages: Math.ceil(r.total_hits / 20), items: r.hits.map(m => ({ id: m.project_id, title: m.title, author: m.author, desc: m.description, icon: m.icon_url, downloads: m.downloads })) }
    },
    pluginInstall: async (pid, src, id) => {
      if (!['modrinth', 'hangar'].includes(src) || !(src === 'hangar' ? /^[\w.-]+\/[\w.-]+$/ : /^\w+$/).test(id)) throw new Error('Bad plugin id')
      const p = load(pid), f = await pluginFile(p, src, id), sdir = sdirOf(pid)
      const list = (p.server?.plugins || []).filter(x => x.id !== id)
      for (const old of (p.server?.plugins || []).filter(x => x.id === id)) fs.rmSync(inside(sdir, `plugins/${old.file}`), { force: true })
      const file = path.basename(f.file).replace(/[^\w.+-]/g, '_')
      write(sdir, `plugins/${file}`, await lib.bytes(f.url))
      return save({ ...p, server: { ...p.server, plugins: [...list, { id, src, name: f.name, version: f.version, file, icon: f.icon }] } }).server.plugins
    },
    pluginRemove: (pid, id) => {
      const p = load(pid), x = (p.server?.plugins || []).find(x => x.id === id)
      if (x) fs.rmSync(inside(sdirOf(pid), `plugins/${x.file}`), { force: true })
      return save({ ...p, server: { ...p.server, plugins: (p.server?.plugins || []).filter(x => x.id !== id) } }).server.plugins
    },

    // Upload a log to mclo.gs (public paste site for Minecraft logs) and return the link.
    shareLog: async (pid, which = 'server') => {
      const p = load(pid)
      const text = which === 'server' ? (servers[pid]?.log || lastLogs[pid] || []).join('\n')
        : (() => { try { return fs.readFileSync(path.join(p.target, 'logs', 'latest.log'), 'utf8') } catch { return (logs[pid] || []).join('\n') } })()
      if (!text.trim()) throw new Error('No log yet')
      const r = await json('https://api.mclo.gs/1/log', {}, { method: 'POST', body: new URLSearchParams({ content: text.slice(-2e6) }) })
      if (!r.success) throw new Error(r.error || 'Upload failed')
      return r.url
    },

    // Updates the mod loader to the newest version (and Fabric API if installed).
    updateLoader: async pid => {
      if (servers[pid] || running[pid]) throw new Error('Stop the game and server first')
      const p = load(pid)
      if (p.mc.loader === 'vanilla') throw new Error('Vanilla has no loader')
      const to = await mcl.latestLoader(p.mc.version, p.mc.loader), from = p.mc.loaderVersion
      save({ ...p, mc: { ...p.mc, loaderVersion: to } })
      if (p.mods.some(m => m.id === 'P7dR8mSH')) await install(pid, 'modrinth', 'P7dR8mSH', null).catch(() => {})
      return { from, to }
    },

    // Connectivity / setup checks for the server panel.
    diagnostics: async pid => {
      const p = load(pid), port = p.server?.port || 25565, check = async (name, fn) => { try { return { name, ok: true, detail: await fn() } } catch (e) { return { name, ok: false, detail: e.message } } }
      const tcp = (host, port) => new Promise((ok, fail) => { const c = net.connect(port, host, () => { c.destroy(); ok('reachable') }); c.setTimeout(5000, () => { c.destroy(); fail(new Error('timeout')) }); c.on('error', fail) })
      return Promise.all([
        check('Internet / Modrinth', async () => (await json(`${MR}/tag/loader`)).length && 'ok'),
        check('Mojang downloads', async () => (await mcl.versions()).length && 'ok'),
        check('Tunnel service (bore.pub)', () => tcp('bore.pub', 7835)),
        check('playit.gg', async () => { const t = Date.now(); await pit.ping(); return `${playitSecret() ? 'linked' : 'not linked'} · API ${Date.now() - t} ms` }),
        check(`Port ${port} free`, async () => servers[pid] ? 'used by this server' : (await portFree(port)) ? 'free' : Promise.reject(new Error('used by another program'))),
        ...(servers[pid]?.address && kindOf(p) !== 'bedrock' ? [check(`Friends can join (${servers[pid].address})`, async () => { const r = await pingMc(servers[pid].address); return `answered in ${r.ms} ms · ${r.online}/${r.max ?? '?'} players` })] : []),
        check('Memory', async () => `${Math.round(os.totalmem() / 1073741824)} GB total, ${Math.round(os.freemem() / 1073741824)} GB free`),
      ])
    },
    // Public address for friends outside your network.
    // Public address: playit.gg when linked (Java + Bedrock/UDP + voice chat), otherwise bore.pub (Java TCP only).
    serverShare: async pid => {
      const s = servers[pid]
      if (!s) throw new Error('Start the server first')
      if (s.address) return s.address
      const port = +s.lan.split(':')[1], kind = kindOf(load(pid)), secret = playitSecret()
      const log = line => { s.log.push(line); emit('slog', { pid, line }) }
      if (settings().tunnel === 'upnp') {
        // Router port forwarding: the same ports on the router's public IP. s.tunnel.close() removes them when the server stops.
        log('Asking your router to forward the port (UPnP)…')
        const sdir = sdirOf(pid, kind), voice = ['mods', 'plugins'].some(d => fs.existsSync(path.join(sdir, d)) && fs.readdirSync(path.join(sdir, d)).some(f => /voicechat/i.test(f)))
        s.tunnel = await forward([{ port, protocol: kind === 'bedrock' ? 'UDP' : 'TCP' }, ...kind !== 'bedrock' && s.bedrock ? [{ port: 19132, protocol: 'UDP' }] : [],
          ...voice ? [{ port: 24454, protocol: 'UDP' }] : []], load(pid).name)
        s.address = `${s.tunnel.ip}:${port}`
        if (kind !== 'bedrock' && s.bedrock) s.bedrockPublic = `${s.tunnel.ip}:19132`
        if (voice) s.voice = `${s.tunnel.ip}:24454`
        s.upnp = true
        log(`Your router confirmed port ${port} is forwarded to this PC (${s.tunnel.local}). If friends still can't join, allow Java (or the server) through Windows Firewall.`)
      } else if (secret && settings().tunnel !== 'bore') {
        log('Opening playit.gg tunnel…')
        await pit.startAgent(secret, log)
        s.playit = true
        s.address = await pit.tunnel(secret, { name: `mm-${pid}`, localPort: port, kind: kind === 'bedrock' ? 'bedrock' : 'java' })
        if (kind !== 'bedrock' && s.bedrock) s.bedrockPublic = await pit.tunnel(secret, { name: `mm-${pid}-bedrock`, localPort: 19132, kind: 'bedrock' }).catch(e => (log(e.message), null))
        // Simple Voice Chat uses UDP 24454 next to the server.
        const sdir = sdirOf(pid, kind)
        if (['mods', 'plugins'].some(d => fs.existsSync(path.join(sdir, d)) && fs.readdirSync(path.join(sdir, d)).some(f => /voicechat/i.test(f))))
          s.voice = await pit.tunnel(secret, { name: `mm-${pid}-voice`, localPort: 24454, kind: 'udp' }).catch(e => (log(e.message), null))
        // Tell Simple Voice Chat which public address to hand to players (read at server start).
        if (s.voice) for (const f of ['config/voicechat/voicechat-server.properties', 'plugins/voicechat/voicechat-server.properties']) {
          const file = path.join(sdir, f)
          if (!fs.existsSync(file)) continue
          const t = fs.readFileSync(file, 'utf8'), line = `voice_host=${s.voice}`
          if (!t.includes(line)) { fs.writeFileSync(file, /^voice_host=.*$/m.test(t) ? t.replace(/^voice_host=.*$/m, line) : t + `\n${line}\n`); log('Voice chat address saved — restart the server once so players get it') }
        }
      } else {
        if (kind === 'bedrock') throw new Error('Bedrock needs UDP: link a free playit.gg account in Settings → Accounts')
        s.tunnel = await tunnel.open(port, { onError: () => { s.address = null; emit('sstatus', { pid }) } })
        s.address = `${s.tunnel.host}:${s.tunnel.port}`
      }
      beat(pid, { address: s.address }, line => emit('slog', { pid, line }))
      // Pressed once = wanted every time: later starts and restarts open it by themselves (Settings switch turns it off).
      { const p = load(pid); if (!p.server?.autoPublic) save({ ...p, server: { ...p.server, autoPublic: true } }) }
      emit('sstatus', { pid })
      // Check from outside, the way a friend's game connects (in the background; a fresh tunnel can need a few seconds).
      if (kind !== 'bedrock') setTimeout(() => s.address && pingMc(s.address).then(r => log(`Friends can join ${s.address} ✓ (answered in ${r.ms} ms, ${r.online}/${r.max ?? '?'} players)`),
        // UPnP: the router already confirmed the forward, and many routers can't connect to their own public IP, so no warning then.
        e => s.upnp || log(`Warning: ${s.address} did not answer from the internet (${e.message}). Check Server → Diagnostics in a minute.`)), 5000)
      return s.address
    },
    // Snapshots / rollback
    snapshot: (pid, reason) => snapshot(pid, reason),
    snapshots: pid => {
      const d = snapDir(pid)
      return fs.existsSync(d) ? fs.readdirSync(d).filter(f => /^\d+\.json$/.test(f)).sort().reverse().flatMap(f => {
        try { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [{ id: f.slice(0, -5), time: j.time, reason: j.reason, count: j.data.m.length }] } catch { return [] }
      }) : []
    },
    restoreSnapshot: async (pid, id) => {
      if (!/^\d+$/.test(id)) throw new Error('Bad snapshot')
      const j = JSON.parse(fs.readFileSync(path.join(snapDir(pid), `${id}.json`), 'utf8'))
      if (!validData(j.data)) throw new Error('Snapshot is damaged')
      snapshot(pid, 'Before rollback')
      const r = await syncData(pid, j.data, true)
      const p = load(pid)
      for (const m of p.mods) Object.assign(m, Object.fromEntries(Object.entries(j.flags?.[m.id] || {}).filter(([, v]) => v !== undefined)))
      return { ...r, profile: save(p) }
    },
    // Release notes for one version (fetched when the user opens them).
    changelog: async (pid, src, id, vid) => S[src].changelog ? S[src].changelog(load(pid), id, vid) : null,

    // Play without the app's own Microsoft login: hand the instance to the official Minecraft Launcher.
    // Copies the prepared version (loader) + its libraries into .minecraft and adds a launcher profile pointing at this instance.
    // Saved servers (servers.dat in the game folder, so Minecraft's Multiplayer list shows them too).
    addServer: (pid, name, ip) => {
      if (!/^[\w.-]+(:\d{1,5})?$/.test(ip)) throw new Error('That is not a server address')
      const p = load(pid), f = path.join(p.target, 'servers.dat')
      fs.mkdirSync(p.target, { recursive: true }); MC.writeServers(f, [...MC.readServers(f).filter(s => s.ip !== ip), { name: String(name).slice(0, 40), ip }])
      return true
    },
    removeServer: (pid, ip) => { const f = path.join(load(pid).target, 'servers.dat'); MC.writeServers(f, MC.readServers(f).filter(s => s.ip !== ip)); return true },
    // The official launcher can't be told to join a server or open a world: a server goes first in the game's server list instead.
    playOfficial: async (pid, quick = {}) => {
      let p = load(pid)
      if (p.type !== 'modrinth') throw new Error('Only Minecraft profiles')
      if (running[pid]) throw new Error('Already running')
      const status = text => emit('status', { pid, text }), me = running[pid] = { preparing: true }
      status('Preparing…')
      try {
        const plan = await mcl.prepare({ mc: p.mc.version, loader: p.mc.loader, loaderVersion: p.mc.loaderVersion, progress: status, cancelled: () => me.stopped })
        if (me.stopped) throw new Error('Stopped')
        p = await serialDeploy(pid)
        if (quick.server && /^[\w.-]+(:\d{1,5})?$/.test(quick.server)) addServer(p, quick.server)
        if (plan.loaderVersion && plan.loaderVersion !== p.mc.loaderVersion) p = save({ ...p, mc: { ...p.mc, loaderVersion: plan.loaderVersion } })
        const mcd = minecraftDir(), base = path.join(root, '..', 'minecraft')
        for (let id = plan.id; id;) {
          const from = path.join(base, 'versions', id)
          fs.cpSync(from, path.join(mcd, 'versions', id), { recursive: true, force: false, errorOnExist: false })
          id = JSON.parse(fs.readFileSync(path.join(from, `${id}.json`), 'utf8')).inheritsFrom
        }
        const libs = path.join(base, 'libraries')
        for (const f of plan.classpath) if (f.startsWith(libs + path.sep)) {
          const to = path.join(mcd, 'libraries', path.relative(libs, f))
          if (!fs.existsSync(to) && fs.existsSync(f)) fs.mkdirSync(path.dirname(to), { recursive: true }), fs.copyFileSync(f, to)
        }
        const lpFile = path.join(mcd, 'launcher_profiles.json')
        let lp = {}; try { lp = JSON.parse(fs.readFileSync(lpFile, 'utf8')) } catch {}
        const mem = memFor(p)
        lp.profiles = { ...lp.profiles, [`mm-${pid}`]: { ...lp.profiles?.[`mm-${pid}`], name: p.name, type: 'custom', icon: 'Grass', lastVersionId: plan.id, gameDir: p.target,
          javaArgs: `-Xmx${mem}M ${GC_FLAGS} -Dlog4j2.formatMsgNoLookups=true`, created: lp.profiles?.[`mm-${pid}`]?.created || new Date().toISOString(), lastUsed: new Date().toISOString() } }
        fs.mkdirSync(mcd, { recursive: true }); writeAtomic(lpFile, JSON.stringify(lp, null, 2))
        let launched = false
        if (process.platform === 'win32') {
          const run = (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref()
          const exe = ['ProgramFiles(x86)', 'ProgramFiles'].map(k => process.env[k] && path.join(process.env[k], 'Minecraft Launcher', 'MinecraftLauncher.exe')).find(f => f && fs.existsSync(f))
          exe ? run(exe, []) : run('explorer.exe', ['shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft'])
          launched = true
        }
        setImmediate(() => watchGame(pid, p.target)) // after `running` is released; also catches a game started from the launcher by hand
        return { profile: p.name, version: plan.id, launched }
      } finally { if (running[pid] === me) delete running[pid]; emit('status', { pid, text: null }) }
    },
    // Setup checklist: what still needs doing for every feature to work.
    setupStatus: async () => {
      const s = settings()
      return { launcher: s.launcher || 'official', launcherFound: s.launcher === 'custom' ? !!s.customCmd?.trim() : !!findLauncher(s.launcher, s.prismPath), msLogin: readAccounts().length > 0, msClientId: !!s.msClientId, playit: !!playitSecret(),
        curseforge: !!s.curseforgeKey, nexus: !!s.nexusKey, github: !!s.githubToken, minecraftLauncher: fs.existsSync(path.join(minecraftDir(), 'launcher_profiles.json')) }
    },

    // World sync API
    // full: also ask Syncthing (only the World sync tab shows it; it can take seconds, or start Syncthing first).
    syncStatus: async (pid, full) => {
      const p = load(pid), dir = syncDirOf(p), id = full && stFolder(p)
      const host = id && !servers[pid] && !(dir && lockInfo(dir)) && (await groupDevices(p).catch(() => null))?.host
      return { dir: p.server?.syncDir || null, missing: !!p.server?.syncDir && !dir, meta: dir && readJson(path.join(dir, 'meta.json')), lock: dir && lockInfo(dir) || (host ? { host, mine: false } : null), local: p.server?.syncVersion || 0, me: me(),
        syncthing: id ? await st.status(id).catch(e => ({ error: e.message })) : null, shared: !!p.shared }
    },
    // World sync through the built-in Syncthing with everyone in this profile's shared group (no cloud folder needed).
    syncWithGroup: async pid => {
      if (servers[pid]) throw new Error('Stop the server first')
      const p = load(pid)
      if (!p.shared) throw new Error('Make this profile a shared group first: Share tab → Play this pack together')
      const myId = await st.id()
      if (settings().syncthingId !== myId) setSettingsRaw({ syncthingId: myId })
      presenceKey = ''; await presenceTick().catch(() => {}) // publish the device id for the others
      if (p.server?.syncthing && p.server.syncthing !== p.shared.id) await st.unshare(stFolder(p)).catch(() => {})
      save({ ...p, server: { ...p.server, syncDir: path.join(dir(pid), 'world-sync'), syncthing: p.shared.id, syncVersion: 0 } })
      return stShare(pid)
    },
    setSyncDir: (pid, d) => {
      if (servers[pid]) throw new Error('Stop the server first')
      if (d && !(path.isAbsolute(d) && fs.statSync(d).isDirectory())) throw new Error('Pick a folder')
      const p = load(pid)
      if (stFolder(p)) st.unshare(stFolder(p)).catch(() => {}) // leaving built-in sync: stop sharing that folder
      // Joining an existing shared world: pull on next start (version 0 locally).
      return save({ ...p, server: { ...p.server, syncDir: d || undefined, syncthing: undefined, syncVersion: d && readJson(path.join(d, 'meta.json')) ? 0 : p.server?.syncVersion } }).server
    },
    syncNow: pid => syncPush(pid, line => emit('slog', { pid, line })),
    syncPull: pid => { if (servers[pid]) throw new Error('Stop the server first'); return syncPull(pid, line => emit('slog', { pid, line }), pullProg(pid)).then(() => (releaseLock(pid), true)) },
    playitStatus: () => ({ linked: !!playitSecret(), tunnel: settings().tunnel || 'auto' }),
    playitLinkStart: () => pit.claimStart(),
    playitLinkFinish: async code => { setSettingsRaw({ playitSecret: encrypt(await pit.claimFinish(code)) }); return true },
    playitUnlink: () => { pit.stopAgent(); setSettingsRaw({ playitSecret: undefined }); return true },
    // Invite: share code + server address; friends' import adds it to their server list.
    inviteCode: pid => {
      const s = servers[pid]
      if (!s?.address) throw new Error('Share the server online first')
      return encodeCode({ ...shareData(load(pid)), s: s.address })
    },

    // ---- Minecraft launcher ----
    accounts: () => readAccounts().map(({ uuid, name, skin }) => ({ uuid, name, skin, active: uuid === settings().activeAccount })),
    loginStart: async () => {
      const cid = clientId()
      pending = await auth.deviceCode(cid)
      return { code: pending.user_code, url: pending.verification_uri, message: pending.message }
    },
    loginFinish: async () => {
      if (!pending) throw new Error('Start the login first')
      const cid = clientId(), ms = await auth.waitForToken(cid, pending)
      pending = null
      const mc = await auth.minecraft(ms.access_token)
      const list = readAccounts().filter(a => a.uuid !== mc.uuid)
      writeAccounts([...list, { ...mc, refresh: ms.refresh_token }])
      setSettingsRaw({ activeAccount: mc.uuid })
      return { uuid: mc.uuid, name: mc.name }
    },
    setActiveAccount: uuid => (setSettingsRaw({ activeAccount: uuid }), true),
    skinGet: uuid => skinApi(String(uuid)),
    // file: a PNG on this PC (64×64 or 64×32), or none to change only the model (classic / slim) of the current skin.
    skinSet: async (uuid, file, variant) => {
      variant = variant === 'slim' ? 'slim' : 'classic'
      if (!file) { const cur = await skinApi(String(uuid)); if (!cur.skin) throw new Error('Pick a skin file first'); return skinApi(String(uuid), 'POST', '/skins', { variant, url: cur.skin }) }
      const d = file?.png ? Buffer.from(String(file.png), 'base64') : fs.readFileSync(String(file)) // { png: base64 } from the skin editor
      if (d.length > 1e6 || d.readUInt32BE(0) !== 0x89504e47 || d.readUInt32BE(16) !== 64 || ![32, 64].includes(d.readUInt32BE(20))) throw new Error('A skin is a 64×64 (or 64×32) PNG file')
      const fd = new FormData(); fd.append('variant', variant); fd.append('file', new Blob([d], { type: 'image/png' }), 'skin.png')
      return skinApi(String(uuid), 'POST', '/skins', fd)
    },
    // The account's current skin as a data URL, for the skin editor (a canvas can't read pixels of an image from another site).
    skinPng: async url => {
      if (!/^https:\/\/textures\.minecraft\.net\/texture\/[0-9a-f]+$/.test(String(url))) throw new Error('Not a Minecraft skin')
      const r = await fetch(url); if (!r.ok) throw new Error(`Could not load the skin (HTTP ${r.status})`)
      return 'data:image/png;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64')
    },
    // Player name of the account signed in to Prism Launcher / MultiMC (their accounts.json), so the skin editor can load that skin.
    // Only the name is read, never a token.
    launcherPlayer: () => {
      const s = settings(), pr = ['prism', 'multimc'].includes(s.launcher) && findLauncher(s.launcher, s.prismPath)
      const list = pr && readJson(path.join(pr.data, 'accounts.json'))?.accounts
      if (!Array.isArray(list)) return null
      return (list.find(a => a.active) || list[0])?.profile?.name || null
    },
    // Any player's skin by name (Mojang's public profile API), for the skin editor.
    skinByName: async name => {
      if (!/^\w{1,16}$/.test(String(name))) throw new Error('Not a Minecraft name')
      const p = await fetch(`https://api.mojang.com/users/profiles/minecraft/${name}`)
      if (p.status === 404 || p.status === 204) throw new Error(`No player called ${name}`)
      if (!p.ok) throw new Error(`Could not look up ${name} (HTTP ${p.status})`)
      const { id } = await p.json(), prof = await (await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`)).json()
      const tex = JSON.parse(Buffer.from(prof.properties?.find(x => x.name === 'textures')?.value || '', 'base64').toString() || '{}').textures?.SKIN
      if (!tex?.url) throw new Error(`${name} uses the default skin`)
      return { png: await M.skinPng(tex.url.replace(/^http:/, 'https:')), variant: tex.metadata?.model === 'slim' ? 'slim' : 'classic' }
    },
    skinReset: uuid => skinApi(String(uuid), 'DELETE', '/skins/active'),
    capeSet: (uuid, id) => id ? skinApi(String(uuid), 'PUT', '/capes/active', { capeId: String(id) }) : skinApi(String(uuid), 'DELETE', '/capes/active'),
    removeAccount: uuid => (writeAccounts(readAccounts().filter(a => a.uuid !== uuid)), true),

    mcVersions: async all => (await mcl.versions()).filter(v => all || v.type === 'release').map(v => v.id),
    filters: async (pid, src, kind) => S[src].filters ? S[src].filters(load(pid), kind) : {},
    running: () => Object.keys(running),
    getLog: pid => logs[pid] || [],
    stop: pid => {
      const r = running[pid]; if (!r) return true
      r.stopped = true
      // Prism starts the game as its child: kill the whole tree on Windows.
      if (r.prism && r.child) process.platform === 'win32' ? spawn('taskkill', ['/pid', String(r.child.pid), '/T', '/F']) : process.kill(-r.child.pid)
      else r.child?.kill()
      return true
    },

    // Play through Prism Launcher or MultiMC (settings.launcher) with no launcher window: it does the Microsoft login, Java and game files.
    // The instance's game folder is a link to this profile's folder, so mods, worlds and configs stay shared.
    watchGame: pid => watchGame(pid, load(pid).target),
    // Your own launcher: settings.customCmd with {gameDir} {version} {loader} {loaderVersion} {name} {memory} {server} {world} filled in.
    // If the command returns quickly (it handed off to the game), the game is tracked by its --gameDir like with the official launcher.
    playCustom: async (pid, quick = {}) => {
      const cmd = settings().customCmd?.trim()
      if (!cmd) throw new Error('Set your launcher command in Settings → Accounts')
      if (running[pid]) throw new Error('Already running')
      const me = running[pid] = { preparing: true }
      try {
        emit('status', { pid, text: 'Preparing…' })
        const p = await serialDeploy(pid)
        if (me.stopped) throw new Error('Stopped')
        const vars = { gameDir: p.target, version: p.mc.version, loader: p.mc.loader, loaderVersion: p.mc.loaderVersion || '', name: p.name,
          memory: String(memFor(p)), server: quick.server || '', world: quick.world || '' }
        const [exe, ...args] = cmd.match(/"[^"]*"|\S+/g).map(a => a.replace(/^"|"$/g, '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m))
        const child = me.child = spawn(exe, args, { cwd: p.target, stdio: 'ignore', windowsHide: false })
        delete me.preparing
        const start = Date.now()
        emit('status', { pid, text: 'Running' })
        child.on('error', e => { if (running[pid] === me) delete running[pid]; emit('status', { pid, text: null }); emit('toast', { text: `Launcher failed: ${e.message}`, error: true }) })
        child.on('exit', code => {
          if (running[pid] === me) delete running[pid]
          const handedOff = Date.now() - start < 15e3 && !me.stopped
          if (!handedOff) addPlaytime(pid, start)
          emit('status', { pid, text: null, exit: me.stopped || handedOff ? 0 : code })
          if (handedOff) watchGame(pid, p.target)
        })
        return true
      } catch (e) { if (running[pid] === me) delete running[pid]; emit('status', { pid, text: null }); throw e }
    },
    playPrism: async (pid, quick = {}) => {
      const s = settings(), pr = findLauncher(s.launcher, s.prismPath)
      if (!pr) throw new Error(`${s.launcher === 'multimc' ? 'MultiMC' : 'Prism Launcher'} not found. Set its path in Settings → Accounts.`)
      if (running[pid]) throw new Error('Already running')
      let p = load(pid)
      if (p.type !== 'modrinth') throw new Error('Only Minecraft profiles')
      const me = running[pid] = { preparing: true, prism: true }
      try {
        emit('status', { pid, text: 'Preparing…' })
        p = await serialDeploy(pid)
        const lv = p.mc.loader === 'vanilla' ? null : p.mc.loaderVersion || await mcl.latestLoader(p.mc.version, p.mc.loader)
        const cfgFile = path.join(pr.data, pr.cfg)
        const instRoot = path.resolve(pr.data, (fs.existsSync(cfgFile) && fs.readFileSync(cfgFile, 'utf8').match(/^InstanceDir=(.+)$/m)?.[1].trim()) || 'instances')
        const id = `mm-${pid}`.replace(/[^\w-]/g, ''), inst = path.join(instRoot, id), game = path.join(inst, 'minecraft')
        fs.mkdirSync(inst, { recursive: true }); fs.mkdirSync(p.target, { recursive: true })
        if (!fs.existsSync(game)) fs.symlinkSync(p.target, game, 'junction')
        const uid = { fabric: 'net.fabricmc.fabric-loader', quilt: 'org.quiltmc.quilt-loader', forge: 'net.minecraftforge', neoforge: 'net.neoforged' }[p.mc.loader]
        // The launcher adds the components these need (intermediary mappings, LWJGL) by itself.
        writeAtomic(path.join(inst, 'mmc-pack.json'), JSON.stringify({ formatVersion: 1, components: [{ uid: 'net.minecraft', version: p.mc.version, important: true },
          ...(uid && lv ? [{ uid, version: lv }] : [])] }, null, 1))
        const mem = memFor(p)
        writeAtomic(path.join(inst, 'instance.cfg'), ['[General]', 'ConfigVersion=1.2', 'InstanceType=OneSix', `name=${p.name.replace(/[\r\n]/g, ' ')}`, 'iconKey=default',
          'OverrideConsole=true', 'ShowConsole=false', 'AutoCloseConsole=true', 'ShowConsoleOnError=true', 'OverrideMemory=true', `MaxMemAlloc=${+mem || 4096}`,
          `MinMemAlloc=${Math.min(+p.launch?.minMem || 512, +mem || 4096)}`, ''].join('\n')) // Prism's own minimum could be above ours: set both
        if (me.stopped) throw new Error('Stopped')
        const child = me.child = spawn(pr.exe, [...pr.args, '--launch', id, ...(quick.server ? ['--server', quick.server] : quick.world ? ['--world', quick.world] : [])], { stdio: 'ignore', detached: process.platform !== 'win32' }) // own process group so Stop ends the game too
        delete me.preparing
        emit('status', { pid, text: 'Running' })
        child.on('error', () => {})
        const start = Date.now()
        child.on('exit', code => { if (running[pid] === me) delete running[pid]; addPlaytime(pid, start); emit('status', { pid, text: null, exit: me.stopped ? 0 : code }) })
        return { prism: pr.exe }
      } catch (e) { if (running[pid] === me) delete running[pid]; emit('status', { pid, text: null }); throw e }
    },

    // Prepare (download game, loader, Java), deploy mods into the instance folder and start Minecraft.
    play: async (pid, quickPlay = {}, { vanilla } = {}) => {
      if (running[pid]) throw new Error('Already running')
      let p = load(pid)
      if (p.type !== 'modrinth') throw new Error('Only Minecraft profiles launch from here')
      const me = running[pid] = { preparing: true } // claims the profile now so a second Play click can't start a second game
      try {
      if (!readAccounts().length) throw new Error('Add a Microsoft account in Settings to play') // before any download
      const acctP = activeAccount(); acctP.catch(() => {}) // the token refresh runs while game files are checked
      const status = text => emit('status', { pid, text })
      const log = line => { (logs[pid] ||= []).push(line); if (logs[pid].length > 5000) logs[pid].shift(); emit('log', { pid, line }) }
      logs[pid] = []
      status('Preparing…')
      if (p.mc.loader === 'horizon') {
        const b = await horizon.build(status), need = await horizon.needs(b)
        if (p.mc.version !== need.minecraft) p.mc.version = need.minecraft, save(p) // a build follows one Minecraft version
        const [plan, deployed] = await Promise.all([mcl.prepare({ mc: need.minecraft, loader: 'vanilla', server: true, log, progress: status, cancelled: () => me.stopped }), serialDeploy(pid, { vanilla })])
        if (me.stopped) throw new Error('Stopped')
        const resources = await horizon.prepare(b, plan.files, status), acct = await acctP, start = Date.now()
        if (me.stopped) throw new Error('Stopped')
        const opts = { ...settings().launch, ...deployed.launch }
        me.child = horizon.launch(b, resources, { gameDir: deployed.target, account: acct, opts, quickPlay, onLog: log,
          onExit: code => { const stopped = running[pid]?.stopped; delete running[pid]; addPlaytime(pid, start); emit('status', { pid, text: null, exit: stopped ? 0 : code }) } })
        me.preparing = false
        if (me.stopped) me.child.kill()
        status('Running')
        return true
      }
      // Game files and mods are prepared at the same time; a failed prepare leaves only an up-to-date mods folder behind.
      const [plan, deployed] = await Promise.all([mcl.prepare({ mc: p.mc.version, loader: p.mc.loader, loaderVersion: p.mc.loaderVersion, log, progress: status, cancelled: () => me.stopped }),
        serialDeploy(pid, { vanilla })])
      if (me.stopped) throw new Error('Stopped')
      p = deployed
      const acct = await acctP
      if (plan.loaderVersion && plan.loaderVersion !== p.mc.loaderVersion) p.mc.loaderVersion = plan.loaderVersion, save(p)
      const opts = { ...settings().launch, ...p.launch, maxMem: memFor(p) }
      if (!/-XX:\+Use\w+GC/.test(opts.jvmArgs || '')) opts.jvmArgs = `${GC_FLAGS} ${opts.jvmArgs || ''}` // your own GC choice wins
      const start = Date.now()
      const child = mcl.launch(plan, { gameDir: p.target, account: acct, opts, quickPlay, onLog: log,
        onExit: code => {
          const stopped = running[pid]?.stopped
          delete running[pid]
          addPlaytime(pid, start)
          if (!stopped && code && (logs[pid] || []).some(l => /OutOfMemoryError|Java heap space/.test(l))) memAfterOom(pid).catch(() => {})
          emit('status', { pid, text: null, exit: stopped ? 0 : code })
        } })
      me.child = child; me.preparing = false
      if (me.stopped) child.kill()
      status('Running')
      return true
      } catch (e) { if (running[pid] === me && !me.child) delete running[pid], emit('status', { pid, text: null }); throw e }
    },
    repair: async pid => {
      const p = load(pid)
      await mcl.prepare({ mc: p.mc.version, loader: p.mc.loader === 'horizon' ? 'vanilla' : p.mc.loader, loaderVersion: p.mc.loaderVersion, force: true, progress: text => emit('status', { pid, text }) })
      emit('status', { pid, text: null })
      return true
    },

    worlds: pid => {
      const p = load(pid), saves = path.join(p.target || '', 'saves')
      const worlds = fs.existsSync(saves) ? fs.readdirSync(saves, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => {
        const w = path.join(saves, d.name), icon = path.join(w, 'icon.png')
        return { name: d.name, modified: fs.statSync(w).mtimeMs, icon: fs.existsSync(icon) ? 'data:image/png;base64,' + fs.readFileSync(icon).toString('base64') : null }
      }).sort((a, b) => b.modified - a.modified) : []
      return { worlds, servers: MC.readServers(path.join(p.target || '', 'servers.dat')) }
    },
    // World backups: zips in the profile's world-backups folder, the newest 10 per world kept.
    worldBackups: pid => worldBackups(pid),
    // Singleplayer world → this profile's server world (e.g. after playing together with e4mc / Open to LAN).
    // The server's current world is backed up first. A server ignores the host player kept in level.dat, so it becomes
    // playerdata/<host uuid>.dat: the host keeps inventory, position and XP like everyone else.
    worldToServer: async (pid, name, { player } = {}) => {
      const p = load(pid), kind = kindOf(p)
      if (kind === 'bedrock') throw new Error('This is a Java world: set the server type to This profile, Paper or Purpur first (Server → Settings)')
      if (servers[pid]) throw new Error('Stop the server first')
      if (running[pid]) throw new Error('Close the game first, so the world is fully saved')
      if (syncDirOf(p)) throw new Error('World sync is on for this server: turn it off first, or the shared world replaces this one when the server starts')
      const src = inside(path.join(p.target || '', 'saves'), String(name))
      if (!fs.existsSync(path.join(src, 'level.dat'))) throw new Error('World not found')
      const sdir = sdirOf(pid, kind), dirs = worldDirs(pid, kind), to = path.join(sdir, dirs[0])
      const backup = fs.existsSync(to) ? await backupWorld(pid) : null
      for (const d of dirs) fs.rmSync(path.join(sdir, d), { recursive: true, force: true })
      fs.mkdirSync(sdir, { recursive: true })
      await fsp.cp(src, to, { recursive: true, filter: f => path.basename(f) !== 'session.lock' })
      let host = null, warn = null
      try {
        const data = require('./nbt').playerFromLevel(fs.readFileSync(path.join(src, 'level.dat')))
        if (data) {
          host = await hostAccount(player)
          const file = path.join(to, 'playerdata', `${host.uuid.replace(/-/g, '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')}.dat`)
          fs.mkdirSync(path.dirname(file), { recursive: true })
          if (fs.existsSync(file)) fs.renameSync(file, file + '_old')
          fs.writeFileSync(file, data)
        }
      } catch (e) { host = null; warn = `Your own inventory stayed behind (${e.message}). Everyone else keeps theirs.` }
      return { backup, host: host?.name || null, warn }
    },
    worldBackup: (pid, name) => worldBackup(pid, name, false),
    // Before Play (profile option): every world changed since its last backup.
    backupWorlds: pid => backupAllWorlds(pid),
    worldRestore: (pid, file) => {
      const p = load(pid), b = worldBackups(pid).find(x => x.file === file)
      if (!b) throw new Error('Backup not found')
      const saves = path.join(p.target, 'saves'), to = inside(saves, b.world)
      if (fs.existsSync(to)) fs.renameSync(to, inside(saves, `${b.world} (before restore ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')})`)) // keep the current one
      for (const [rel, data] of Object.entries(unzipSync(fs.readFileSync(path.join(dir(pid), 'world-backups', file))))) if (!rel.endsWith('/')) write(to, rel, data)
      return b.world
    },
    logFiles: pid => {
      const p = load(pid)
      return ['logs', 'crash-reports'].flatMap(d => {
        const full = path.join(p.target || '', d)
        return fs.existsSync(full) ? fs.readdirSync(full).filter(f => /\.(log|log\.gz|txt)$/.test(f)).map(f => ({ rel: `${d}/${f}`, time: fs.statSync(path.join(full, f)).mtimeMs })) : []
      }).sort((a, b) => b.time - a.time)
    },
    readLog: (pid, rel) => {
      if (!/^(logs|crash-reports)\/[^/\\]+$/.test(rel)) throw new Error('Bad log path')
      return MC.readLog(inside(load(pid).target, rel))
    },

    // Add files from disk (drag and drop) as untracked "local" mods.
    // A file downloaded on the CurseForge site (its link names the mod and file): added, then kept as that CurseForge mod
    // instead of a plain file, so groups can share it.
    // The pack's CurseForge-only mods still missing here (scanned once for packs installed before this existed).
    cfNeeds: pid => {
      let p = load(pid)
      if (!p.cfNeeds) p = save({ ...p, cfNeeds: scanNeeds(p) })
      return p.cfNeeds.filter(n => !p.mods.some(m => m.vid === n.file))
    },
    // With a CurseForge API key: install them all here. Without one the window opens each download page instead.
    cfNeedsInstall: async pid => {
      if (!settings().curseforgeKey) throw Object.assign(new Error('No CurseForge API key'), { code: 'NOKEY' })
      const failed = []
      for (const n of M.cfNeeds(pid)) {
        const r = await S.curseforge.search(load(pid), n.slug.replace(/-/g, ' '), 1, { kind: 'mod' }).catch(() => null), hit = r?.items.find(i => i.slug === n.slug)
        if (!hit) { failed.push(`${n.slug}: not found on CurseForge`); continue }
        await install(pid, 'curseforge', hit.id, n.file, undefined, false).catch(e => failed.push(`${n.slug}: ${e.message}`))
      }
      return { profile: load(pid), failed }
    },
    cfAdopt: (pid, name, modId, fileId) => {
      const p = load(pid), m = p.mods.find(m => m.src === 'local' && m.stage === stageKey('local', path.basename(name)))
      if (!m || !/^\d+$/.test(modId) || !/^\d+$/.test(fileId) || p.mods.some(x => x.id === modId)) return p
      Object.assign(m, { id: modId, src: 'curseforge', vid: fileId, version: path.basename(name), ...(CF_FILE.test(m.files[0] || '') ? { cdn: m.files[0] } : {}) })
      return save(p)
    },
    addLocal: async (pid, paths) => {
      const p = load(pid), warn = []
      for (const file of paths) {
        const name = path.basename(file), data = fs.readFileSync(file), out = [], stage = stageKey('local', name)
        if (p.type === 'modrinth' && /\.mrpack$/i.test(name)) { await applyPack(p, unzipSync(data), name); continue }
        fs.rmSync(path.join(dir(p.id), 'files', stage), { recursive: true, force: true })
        p.__stage = stage
        let rel
        if (p.type === 'modrinth') {
          rel = /\.jar$/i.test(name) ? `mods/${name}` : (await isShaderPack(data)) ? `shaderpacks/${name}` : `resourcepacks/${name}`
          write(files(p), rel, data); out.push(rel)
          if (rel.startsWith('mods/')) { const w = await jarCompat(p, path.join(files(p), rel), data, name); if (w) warn.push(w) }
        } else if (p.type === 'terraria' && /\.tmod$/i.test(name)) {
          rel = `Mods/${name}`; write(files(p), rel, data); out.push(rel)
        } else if (p.type === 'thunderstore' && /\.dll$/i.test(name)) {
          rel = `BepInEx/plugins/${name}`; write(files(p), rel, data); out.push(rel)
        } else {
          for (const [r, d] of Object.entries(await require('./lib').extract(name, data))) write(files(p), r, d), out.push(r)
          delete p.__stage
          const mod = { id: `local:${name}`, name: name.replace(/\.(zip|7z|rar)$/i, ''), version: 'local', files: out }
          if (p.type !== 'modrinth' && postInstall(p, 'local', mod.id, mod, stage)) return fomodOut(load(p.id))
          p.mods = p.mods.filter(m => m.id !== mod.id); p.mods.push({ ...mod, src: 'local', stage }); continue
        }
        delete p.__stage
        p.mods = p.mods.filter(m => m.id !== `local:${name}`)
        p.mods.push({ id: `local:${name}`, src: 'local', name, version: 'local', files: out, stage })
      }
      for (const m of p.mods) shareMod(p, m)
      return { ...save(p), warn }
    },

    // Export as a Modrinth .mrpack: Modrinth mods as downloads, everything else (and configs) as overrides.
    exportMrpack: async (pid, dest) => {
      const p = load(pid)
      if (p.type !== 'modrinth') throw new Error('Only Minecraft profiles export as .mrpack')
      const zip = {}, list = []
      for (const m of p.mods.filter(m => !m.disabled)) {
        if (srcOf(p, m) === 'modrinth' && !m.pack && m.vid) {
          const f = (await json(`${MR}/version/${q(m.vid)}`)).files.find(f => f.primary) || {}
          if (f.url) { list.push({ path: m.files[0], hashes: f.hashes, downloads: [f.url], fileSize: f.size }); continue }
        }
        for (const rel of m.files) zip[`overrides/${rel}`] = fs.readFileSync(mf(p, m, rel))
      }
      for (const [rel, data] of Object.entries(configs(p))) zip[`overrides/${rel}`] = data
      const lv = p.mc.loaderVersion || await mcl.latestLoader(p.mc.version, p.mc.loader)
      const key = { fabric: 'fabric-loader', quilt: 'quilt-loader', forge: 'forge', neoforge: 'neoforge' }[p.mc.loader]
      zip['modrinth.index.json'] = strToU8(JSON.stringify({ formatVersion: 1, game: 'minecraft', versionId: '1.0.0', name: p.name, files: list,
        dependencies: { minecraft: p.mc.version, ...(key && lv ? { [key]: lv } : {}) } }, null, 1))
      fs.writeFileSync(dest, zipSync(zip))
      return list.length
    },

    // Modrinth modpacks for the new-profile dialog: any Minecraft version unless filtered, the pack decides.
    modpacks: async (text, { version, loader } = {}) => {
      const facets = [['project_type:modpack'], ...(version ? [[`versions:${version}`]] : []), ...(loader ? [[`categories:${loader}`]] : [])]
      return (await json(`${MR}/search?query=${q(text)}&facets=${q(facets)}&index=${text ? 'relevance' : 'downloads'}&limit=40`)).hits
        .map(m => ({ id: m.project_id, name: m.title, icon: m.icon_url, desc: m.description, downloads: m.downloads, mc: m.versions?.at(-1), loaders: m.categories.filter(c => PACK_LOADERS.includes(c)) }))
    },
    modpackVersions: async id => (await json(`${MR}/project/${q(id)}/version`)).map(v => ({ vid: v.id, name: v.version_number, type: v.version_type, mc: v.game_versions[0], loader: v.loaders[0], date: v.date_published })),
    // New instance from a Modrinth modpack (chosen version, else newest release); p.modpack remembers which pack and version, for pack updates.
    // The profile (with the pack's icon and banner) is made at once; the pack downloads in the background, shown on its
    // Play button (Cancel stops it). A failed or cancelled download removes the half-made profile.
    installModpack: async (id, name, vid) => {
      const [v, proj] = await Promise.all([vid ? json(`${MR}/version/${q(vid)}`) : packLatest(id), json(`${MR}/project/${q(id)}`).catch(() => ({}))])
      const f = packFile(v), banner = (proj.gallery || []).find(g => g.featured)?.url || proj.gallery?.[0]?.url
      const p = save({ ...create({ name: name || proj.title || 'Modpack', type: 'modrinth', mc: { version: v.game_versions[0], loader: v.loaders[0] } }),
        modpack: packRef(id, v), ...(proj.icon_url ? { icon: proj.icon_url } : {}), ...(banner ? { banner } : {}) })
      const me = running[p.id] = { preparing: true }, status = text => emit('status', { pid: p.id, text }) // Play waits; Cancel = stop
      status('Downloading modpack…')
      me.done = (async () => {
        try {
          const zip = unzipSync(await lib.bytes(f.url))
          if (me.stopped) throw new Error('Stopped')
          const np = await applyPack(Object.assign(load(p.id), { __status: status, __stopped: () => me.stopped }), zip, f.filename)
          delete np.__status; delete np.__stopped
          emit('profile', save(np)); emit('toast', { pid: p.id, text: `${np.name} is ready to play` })
        } catch (e) {
          fs.rmSync(dir(p.id), { recursive: true, force: true })
          emit('profileGone', { id: p.id }); emit('toast', { error: !me.stopped, text: me.stopped ? `Cancelled ${p.name}` : `${p.name}: ${e.message}` })
        } finally { delete running[p.id]; status(null) }
      })()
      return { profile: p, failed: [], downloading: true }
    },
    modpackUpdate: async pid => packNewer(load(pid)),
    // Same path as dropping a newer .mrpack: unchanged files kept, dropped mods removed, your own mods and switched-off ones stay.
    // vid: the version the banner showed (so a release published meanwhile isn't installed unseen).
    updateModpack: async (pid, vid) => {
      const p = load(pid); if (!p.modpack) throw new Error('Not a Modrinth modpack')
      return setPack(pid, p.modpack.id, vid ? await json(`${MR}/version/${q(vid)}`) : await packLatest(p.modpack.id, p.modpack.type))
    },
    // Import a .mrpack file or another launcher's instance folder (Prism/MultiMC, CurseForge, ATLauncher, GDLauncher).
    importInstance: async (src, name) => {
      if (/\.mrpack$/i.test(src)) return packInstance(unzipSync(fs.readFileSync(src)), path.basename(src), name)
      const has = f => fs.existsSync(path.join(src, f)), read = f => JSON.parse(fs.readFileSync(path.join(src, f), 'utf8'))
      let mc, loader = 'vanilla', lv, gameDir = src
      if (has('mmc-pack.json')) {
        const c = Object.fromEntries(read('mmc-pack.json').components.map(c => [c.uid, c.version]))
        mc = c['net.minecraft']
        ;[loader, lv] = c['net.fabricmc.fabric-loader'] ? ['fabric', c['net.fabricmc.fabric-loader']] : c['org.quiltmc.quilt-loader'] ? ['quilt', c['org.quiltmc.quilt-loader']]
          : c['net.neoforged'] ? ['neoforge', c['net.neoforged']] : c['net.minecraftforge'] ? ['forge', c['net.minecraftforge']] : ['vanilla']
        gameDir = ['.minecraft', 'minecraft'].map(d => path.join(src, d)).find(d => fs.existsSync(d)) || src
      } else if (has('minecraftinstance.json')) {
        const j = read('minecraftinstance.json'), m = (j.baseModLoader?.name || '').match(/^(\w+)-([\w.+-]+?)(?:-[\d.]+)?$/)
        mc = j.gameVersion; if (m) [loader, lv] = [m[1].toLowerCase(), m[2]]
      } else if (has('instance.json') && read('instance.json').launcher) {
        const j = read('instance.json'), t = j.launcher.loaderVersion
        mc = j.id || j.minecraftVersion; if (t) [loader, lv] = [t.type.toLowerCase(), t.version]
      } else if (has('config.json') && read('config.json').loader) {
        const l = read('config.json').loader
        mc = l.mcVersion; loader = (l.loaderType || 'vanilla').toLowerCase(); lv = l.loaderVersion
      } else throw new Error('Unknown instance folder (supported: Prism, MultiMC, CurseForge, ATLauncher, GDLauncher, .mrpack)')
      if (!VER.test(mc || '')) throw new Error('Could not read the Minecraft version')
      const p = create({ name: name || path.basename(src), type: 'modrinth', mc: { version: mc, loader, loaderVersion: lv } })
      const modsDir = path.join(gameDir, 'mods')
      for (const f of fs.existsSync(modsDir) ? fs.readdirSync(modsDir).filter(f => /\.jar(\.disabled)?$/i.test(f)) : []) {
        const n = f.replace(/\.disabled$/i, ''), rel = `mods/${n}`, stage = stageKey('local', n)
        write(path.join(dir(p.id), 'files', stage), rel, fs.readFileSync(path.join(modsDir, f)))
        p.mods.push({ id: `local:${n}`, src: 'local', name: n, version: 'local', files: [rel], stage, disabled: f.endsWith('.disabled') || undefined })
      }
      for (const e of fs.readdirSync(gameDir)) if (!['mods', 'logs', 'crash-reports', '.fabric', '.cache'].includes(e))
        fs.cpSync(path.join(gameDir, e), path.join(p.target, e), { recursive: true })
      return { profile: save(p), failed: [] }
    },

    duplicate: id => {
      const p = load(id), nid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      fs.cpSync(dir(id), dir(nid), { recursive: true })
      const target = p.target?.startsWith(dir(id)) ? dir(nid) + p.target.slice(dir(id).length) : p.target
      return save({ ...p, id: nid, name: `${p.name} (copy)`.slice(0, 40), target, deployed: target === p.target ? [] : p.deployed, playtime: 0 })
    },
    splitPack: async (pid, id) => {
      const p = load(pid), m = p.mods.find(m => m.id === id && m.pack)
      return m ? save(await splitPack(p, m)) : p
    },
    unlinkPack: (pid, id) => {
      const p = load(pid), m = p.mods.find(m => m.id === id && m.pack)
      if (m) Object.assign(m, { id: `local:${m.name}`, src: 'local', pack: undefined, vid: undefined })
      return save(p)
    },

    // Pinned versions so friends get exactly the same set.
    // With a GitHub token the code goes into a gist (one per profile, updated when the mods change) and the link is just its id.
    exportCode: async id => {
      const code = encodeCode(shareData(load(id)))
      if (!settings().githubToken) return code
      if (shortLinks[id]?.code === code) return shortLinks[id].link
      return social.share(id, code).then(g => (shortLinks[id] = { code, link: linkId('G', g) || 'MMG' + g }).link, () => code) // offline / bad token: the long code
    },
    // Thunderstore-hosted r2modman code with configs; works in r2modman too.
    exportR2: async id => {
      const p = load(id)
      if (p.type !== 'thunderstore') throw new Error('Config codes are for Thunderstore games; use "Save file" instead')
      const zip = zipSync({ 'export.r2x': strToU8(r2Yaml(p)), ...configs(p) })
      const r = await json(`${TS}/api/experimental/legacyprofile/create/`, { 'content-type': 'application/octet-stream' },
        { method: 'POST', body: '#r2modman\n' + Buffer.from(zip).toString('base64') })
      return r.key
    },
    // .mmpack file: mod list + configs from the target folder.
    exportFile: (id, dest) => {
      const p = load(id)
      fs.writeFileSync(dest, zipSync({ 'mm.json': strToU8(JSON.stringify(shareData(p))),
        ...Object.fromEntries(Object.entries(configs(p)).map(([k, v]) => [`configs/${k}`, v])) }))
      return Object.keys(configs(p)).length
    },
    importFile: async (file, name) => {
      let zip, d
      try { zip = unzipSync(fs.readFileSync(file)); d = JSON.parse(strFromU8(zip['mm.json'])) } catch { throw new Error('Not a mod manager file') }
      const cfg = Object.fromEntries(Object.entries(zip).filter(([f]) => f.startsWith('configs/') && !f.endsWith('/')).map(([f, v]) => [f.slice(8), v]))
      return importData(d, name, cfg)
    },
    importCode: async (code, name, game) => {
      code = code.trim()
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code)) return importR2(code, name, game)
      return importData((await parseShare(code)).d, name)
    },

    // nxm://<game>/mods/<id>/files/<fileId>?key=..&expires=.. from Nexus "Mod Manager Download".
    handleNxm: async (link, preferId) => {
      const u = new URL(link), m = u.pathname.match(/^\/mods\/(\d+)\/files\/(\d+)/)
      if (u.protocol !== 'nxm:' || !m) throw new Error('Unsupported Nexus link')
      const all = fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'profile.json'))).map(load)
        .filter(p => p.type === 'nexus' && p.game === u.hostname)
      const p = all.find(p => p.id === preferId) || all[0]
      if (!p) throw new Error(`Make a Nexus profile for "${u.hostname}" first`)
      return install(p.id, 'nexus', m[1], m[2], { key: u.searchParams.get('key'), expires: u.searchParams.get('expires') })
    },
  }
  return Object.fromEntries(Object.entries(M).map(([k, fn]) => [k, parallel.includes(k) ? fn : serial(fn)]))
}
module.exports.startupSecs = startupSecs
module.exports.gameAt = gameAt
module.exports.pingMc = pingMc
module.exports.autoMem = autoMem
module.exports.tpsOf = tpsOf
module.exports.procSample = procSample
module.exports.verGe = verGe
