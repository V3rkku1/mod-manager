// Horizon (Minecraft rewritten in Rust, github.com/horizon-rust/horizon) through its Launch API (docs/api/launch-guide.md):
// download the signed Nightly build, prepare its resources from the player's own game files, start horizon-client.
// Skipped: Horizon's own mods (.hmod), .hpack modpacks and native mods; resource packs and shader packs work as files.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { spawn, execFileSync } = require('child_process')
const { unzipSync } = require('fflate')
const { json, bytes, write, walk } = require('./lib')

// Horizon's own mirror first (playhorizon.dev/releases: GitHub isn't serving its downloads), then the GitHub release.
const MIRROR = 'https://dl.playhorizon.dev/nightly/', API = 'https://api.github.com/repos/horizon-rust/horizon/releases/tags/nightly'
// Horizon's release key (crates/horizon-release-sign/release-keys.txt): a build no key here signed is refused.
const KEYS = ['MU4oiIQcCxkZvbwSjjXs7SySCuM6ywRQ3nGaJYZG0gw=']
const ARCHIVE = { 'win32-x64': 'horizon-windows-x64.zip', 'win32-arm64': 'horizon-windows-arm64.zip', 'linux-x64': 'horizon-linux-x86_64.tar.gz',
  'darwin-arm64': 'horizon-macos-arm64.zip', 'darwin-x64': 'horizon-macos-x64.zip' }
const exe = n => n + (process.platform === 'win32' ? '.exe' : '')
const sha256 = d => crypto.createHash('sha256').update(d).digest('hex')

// Ed25519 over "horizon release <tag>\n" + SHA256SUMS; any line of the .sig, any key.
function signed(sums, sig, tag, keys) {
  const msg = Buffer.concat([Buffer.from(`horizon release ${tag}\n`), Buffer.from(sums)])
  return keys.some(k => sig.split(/\r?\n/).filter(Boolean).some(s => {
    try { return crypto.verify(null, msg, { key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(k, 'base64')]), format: 'der', type: 'spki' }, Buffer.from(s.trim(), 'base64')) } catch { return false }
  }))
}

// Runs a Horizon tool; resolves { code, out, err }. onLine gets each stdout line.
const run = (file, args, { onLine, input } = {}) => new Promise((res, rej) => {
  const c = spawn(file, args, { cwd: path.dirname(file) }); let out = '', err = '', buf = ''
  c.stdout.on('data', d => { out += d; buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); lines.forEach(l => onLine?.(l)) })
  c.stderr.on('data', d => { err += d })
  c.on('error', rej); c.on('exit', code => res({ code, out, err }))
  if (input != null) c.stdin.end(input)
})

module.exports = (base, { keys = KEYS, platform = `${process.platform}-${process.arch}` } = {}) => {
  const current = path.join(base, 'current.json')
  const read = () => { try { return JSON.parse(fs.readFileSync(current, 'utf8')) } catch { return null } }

  // Newest Nightly, verified; the installed build when it is the same or GitHub can't be reached.
  async function build(status) {
    const have = read(), name = ARCHIVE[platform]
    if (!name) throw new Error('Horizon has no build for this computer (Windows, macOS 12+ or Linux x86-64 only)')
    let asset, sums, sig
    for (const src of [async () => n => MIRROR + n, async () => { const rel = await json(API); return n => rel.assets?.find(a => a.name === n)?.browser_download_url }]) {
      try { asset = await src(); [sums, sig] = (await Promise.all([bytes(asset('SHA256SUMS')), bytes(asset('SHA256SUMS.sig'))])).map(d => Buffer.from(d).toString()); break } catch { asset = null }
    }
    if (!asset) { if (have) return have; throw new Error("Could not reach Horizon's downloads (playhorizon.dev or GitHub)") }
    if (!signed(sums, sig, 'nightly', keys)) throw new Error('Horizon download is not signed by the Horizon team: refused')
    const want = sums.split(/\r?\n/).map(l => l.match(/^([0-9a-f]{64})\s+\*?(.+)$/)).find(m => m?.[2].trim() === name)?.[1]
    if (!want) throw new Error('Horizon checksums list no build for this computer')
    if (have?.sha === want && fs.existsSync(have.client)) return have
    status?.('Downloading Horizon…')
    const data = await bytes(asset(name))
    if (sha256(data) !== want) throw new Error('Horizon download damaged (checksum mismatch): try again')
    const dir = path.join(base, want.slice(0, 12))
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
    // shortcut: unzips in memory (builds are a few hundred MB at most), stream it if builds grow much bigger.
    if (name.endsWith('.zip')) for (const [f, d] of Object.entries(unzipSync(data))) { if (!f.endsWith('/')) write(dir, f, d) }
    else { const f = path.join(dir, name); fs.writeFileSync(f, data); execFileSync('tar', ['-xzf', name], { cwd: dir }); fs.rmSync(f) }
    const find = n => walk(dir).map(f => path.join(dir, f)).find(f => path.basename(f) === exe(n))
    const b = { sha: want, dir, client: find('horizon-client'), prepare: find('horizon-prepare') }
    if (!b.client || !b.prepare) throw new Error('Horizon download is missing horizon-client or horizon-prepare')
    if (process.platform !== 'win32') for (const f of [b.client, b.prepare]) fs.chmodSync(f, 0o755)
    // The previous build is kept until this one has started once (launch-guide.md, "Updating").
    b.prev = have?.dir
    fs.writeFileSync(current, JSON.stringify(b))
    return b
  }

  // What the build needs: { minecraft, java_major } from horizon-prepare --launch-api (line 0.1.x).
  async function needs(b) {
    const r = await run(b.prepare, ['--launch-api']), j = r.code === 0 && JSON.parse(r.out)
    if (!j || !/^0\.1\./.test(j.launch_api)) throw new Error('This Horizon build needs a newer Mod Manager')
    return j
  }

  // Resources from the player's game files (files: { versionJson, clientJar, libraries, assets, javaHome, serverJar }).
  async function prepare(b, files, status) {
    const out = path.join(b.dir, 'prepared')
    if ((await run(b.prepare, ['--check', '--output', out])).code === 0) return out
    status?.('Preparing Horizon (first time takes a few minutes)…')
    let last = ''
    const r = await run(b.prepare, ['--prepare', '--server-jar', files.serverJar, '--version-json', files.versionJson, '--client-jar', files.clientJar,
      '--libraries-dir', files.libraries, '--assets-dir', files.assets, '--java-home', files.javaHome, '--output', out, '--complete', '--progress', 'json'], {
      onLine: l => { try { const m = JSON.parse(l); if (m.error) last = m.error; else if (m.fraction != null) status?.(`Preparing Horizon ${Math.round(m.fraction * 100)}%`); else if (m.message) status?.(m.message) } catch {} } })
    if (r.code !== 0) throw new Error(`Horizon prepare failed: ${last || r.err.trim().split('\n').pop() || `exit ${r.code}`}`)
    return out
  }

  // Starts the game; the session goes in on stdin, never on the command line. Returns the child process.
  function launch(b, resources, { gameDir, account, opts = {}, quickPlay = {}, onLog, onExit }) {
    fs.mkdirSync(gameDir, { recursive: true })
    const args = ['--resources', resources, '--game-dir', gameDir, '--home', gameDir, '--session-stdin',
      ...(opts.width && opts.height ? ['--width', String(opts.width), '--height', String(opts.height)] : []), ...(opts.fullscreen ? ['--fullscreen'] : []),
      ...(quickPlay.world ? ['--quickPlaySingleplayer', quickPlay.world] : quickPlay.server ? ['--quickPlayMultiplayer', quickPlay.server] : [])]
    const child = spawn(b.client, args, { cwd: gameDir })
    child.stdin.end(JSON.stringify({ name: account.name, uuid: account.uuid, access_token: account.token, user_type: 'msa', ...(account.xuid ? { xuid: account.xuid } : {}) }))
    const log = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => onLog?.(l))
    child.stdout.on('data', log); child.stderr.on('data', log)
    child.on('error', e => onLog?.(`Failed to start Horizon: ${e.message}`))
    child.on('exit', code => {
      // Started fine once: the build before it can go.
      const cur = read(); if (code !== 2 && cur?.prev && cur.prev !== cur.dir) fs.rmSync(cur.prev, { recursive: true, force: true }), delete cur.prev, fs.writeFileSync(current, JSON.stringify(cur))
      onExit?.(code)
    })
    return child
  }

  return { build, needs, prepare, launch }
}
module.exports.signed = signed
