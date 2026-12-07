// Time to first screen with 20 profiles of 300 mods each, in the real app (Electron; uses xvfb-run on Linux without a display).
// Fails above 4 s, so a change that slows startup down shows up. Run: npm run test:ui
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process')
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'ui')), root = path.join(cfg, 'mod-manager', 'profiles'), core = require('../core')(root, { emit: () => {} })
;(async () => {
  for (let i = 0; i < +(process.env.N ?? 20); i++) {
    const p = await core.createProfile({ name: `P${i}`, type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } }), f = path.join(root, p.id, 'profile.json')
    const j = JSON.parse(fs.readFileSync(f)); j.mods = Array.from({ length: 300 }, (_, k) => ({ id: `m${k}`, name: `Mod ${k}`, version: '1.0', src: 'modrinth', files: [`mods/m${k}.jar`] }))
    fs.writeFileSync(f, JSON.stringify(j))
  }
  const electron = require('electron'), env = { ...process.env, MM_STARTUP_TEST: '1', XDG_CONFIG_HOME: cfg, APPDATA: cfg, ELECTRON_ENABLE_LOGGING: '' }
  const args = [path.join(__dirname, '..'), '--no-sandbox'], xvfb = process.platform === 'linux' && !process.env.DISPLAY
  const r = spawnSync(xvfb ? 'xvfb-run' : electron, xvfb ? ['-a', electron, ...args] : args, { env, encoding: 'utf8', timeout: 60e3 })
  const ms = +(r.stdout.match(/MM_FIRST_SCREEN (\d+)/) || [])[1]
  assert(ms, 'app did not report its first screen: ' + (r.stderr || '').slice(-500))
  console.log(`first screen ${ms} ms (${process.env.N ?? 20} profiles × 300 mods)`)
  assert(ms < 4000, 'startup got slow')
})().catch(e => { console.error(e); process.exit(1) })
