// Horizon: signed build download, prepare once, launch with the session on stdin (never in args). Offline: fake build of shell scripts.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process')
if (process.platform === 'win32') return console.log('horizon skipped (fake build is shell scripts)')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hz')), src = path.join(tmp, 'src'), name = 'horizon-linux-x86_64.tar.gz'
fs.mkdirSync(path.join(src, 'bin'), { recursive: true })
const script = (n, body) => fs.writeFileSync(path.join(src, 'bin', n), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
script('horizon-prepare', `case "$1" in
  --launch-api) echo '{"launch_api":"0.1.1","minecraft":"26.3","java_major":25}';;
  --check) [ -f "$3/ok" ] || exit 1;;
  --prepare) out=$(echo "$@" | sed 's/.*--output \\([^ ]*\\).*/\\1/'); echo '{"fraction":0.5}'; mkdir -p "$out"; echo "$@" > "$out/args"; touch "$out/ok";;
esac`)
script('horizon-client', 'cat > "$PWD/session.json"; echo "$@" > "$PWD/args.txt"; echo started')
execFileSync('tar', ['-czf', path.join(tmp, name), '-C', src, 'bin'])
const archive = fs.readFileSync(path.join(tmp, name)), sums = `${crypto.createHash('sha256').update(archive).digest('hex')}  ${name}\n`
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'), key = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')
const sign = tag => crypto.sign(null, Buffer.from(`horizon release ${tag}\n${sums}`), privateKey).toString('base64')
let sig = sign('nightly'), downloads = 0, mirrorDown = false
global.fetch = async url => {
  url = String(url)
  if (url.startsWith('https://dl.playhorizon.dev/') && mirrorDown) throw new TypeError('offline')
  if (url.includes('/releases/tags/nightly')) return Response.json({ assets: [name, 'SHA256SUMS', 'SHA256SUMS.sig'].map(n => ({ name: n, browser_download_url: `https://dl/${n}` })) })
  if (url.endsWith('/SHA256SUMS')) return new Response(sums)
  if (url.endsWith('.sig')) return new Response(`junk\n${sig}\n`)
  if (url.endsWith(name)) return downloads++, new Response(archive)
  throw new Error(`unexpected ${url}`)
}
const hz = require('../horizon')(path.join(tmp, 'horizon'), { keys: [key], platform: 'linux-x64' })
;(async () => {
  sig = sign('nightly-2026-01-01') // signed for another tag: refused
  await assert.rejects(hz.build(), /not signed/)
  sig = sign('nightly')
  const b = await hz.build()
  assert(fs.existsSync(b.client) && fs.existsSync(b.prepare))
  assert.equal((await hz.build()).dir, b.dir); assert.equal(downloads, 1, 'same build not downloaded again')
  mirrorDown = true; assert.equal((await hz.build()).dir, b.dir, 'GitHub when the mirror is down'); mirrorDown = false
  assert.equal((await hz.needs(b)).minecraft, '26.3')
  const files = { versionJson: 'v.json', clientJar: 'c.jar', libraries: 'libs', assets: 'assets', javaHome: 'java', serverJar: 's.jar' }, seen = []
  const res = await hz.prepare(b, files, t => seen.push(t))
  assert(seen.includes('Preparing Horizon 50%'), 'progress shown')
  assert(fs.readFileSync(path.join(res, 'args'), 'utf8').includes('--server-jar s.jar'))
  fs.rmSync(path.join(res, 'args')); await hz.prepare(b, files); assert(!fs.existsSync(path.join(res, 'args')), 'check passes: not prepared again')
  const game = path.join(tmp, 'game'), account = { name: 'Alex', uuid: 'u1', token: 'SECRET-TOKEN', xuid: 'x' }
  const code = await new Promise(r => hz.launch(b, res, { gameDir: game, account, opts: { width: 800, height: 600 }, quickPlay: { world: 'W' }, onExit: r }))
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(game, 'session.json'))), { name: 'Alex', uuid: 'u1', access_token: 'SECRET-TOKEN', user_type: 'msa', xuid: 'x' })
  const args = fs.readFileSync(path.join(game, 'args.txt'), 'utf8')
  assert(!args.includes('SECRET') && args.includes('--session-stdin') && args.includes('--width 800') && args.includes('--quickPlaySingleplayer W'), args)
  console.log('horizon ok')
})().catch(e => { console.error(e); process.exit(1) })
