// Share links: MM2 (brotli) is shorter than MM1 and imports; MM1 still imports; with a GitHub token the link is a short gist id. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib')
const gists = {}
global.fetch = async (url, init = {}) => {
  const res = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (/\/user$/.test(url)) return res({ login: 'me' })
  if (/\/users\/me\/gists/.test(url)) return res(Object.values(gists))
  const m = String(url).match(/\/gists(?:\/(\w+))?$/)
  if (m && init.method) { const id = m[1] || (Object.keys(gists).length + 'abcdef0123456789abcdef0123456789').slice(0, 32), b = JSON.parse(init.body); gists[id] = { id, files: Object.fromEntries(Object.entries(b.files).map(([f, v]) => [f, { filename: f, content: v.content }])) }; return res(gists[id]) }
  if (m) return gists[m[1]] ? res(gists[m[1]]) : res({}, 404)
  throw new Error('offline: ' + url)
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sh')), core = require('../core')(path.join(root, 'profiles'))
const rnd = () => Math.random().toString(36).slice(2, 10).padEnd(8, 'x')
;(async () => {
  const p = await core.createProfile({ name: 'Big', type: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' }, icon: 'data:image/png;base64,' + 'A'.repeat(20000) })
  const f = path.join(root, 'profiles', p.id, 'profile.json'), j = JSON.parse(fs.readFileSync(f))
  j.mods = Array.from({ length: 80 }, (_, i) => ({ id: rnd(), name: `Mod ${i}`, version: '1.0.' + i, vid: rnd(), files: [] })); fs.writeFileSync(f, JSON.stringify(j))
  const code = await core.exportCode(p.id), d = JSON.parse(zlib.brotliDecompressSync(Buffer.from(code.slice(3), 'base64url')))
  const old = 'MM1' + zlib.deflateRawSync(JSON.stringify(d)).toString('base64url')
  assert(code.startsWith('MM2') && code.length < old.length, `MM2 ${code.length} vs MM1 ${old.length}`)
  assert.equal(d.i, undefined, 'uploaded icon not in the code')
  assert.equal((await core.preview(code)).count, 80, 'MM2 imports')
  assert.equal((await core.preview(old)).count, 80, 'MM1 still imports')
  assert.equal((await core.preview('https://v3rkku1.github.io/mod-manager/join.html#import/' + code)).count, 80, 'full link imports')
  await assert.rejects(core.preview('MM2garbage'), /Invalid share code/)
  // GitHub token: short link backed by a gist, same gist reused, updated when mods change.
  await core.setSettings({ githubToken: 'tok' })
  const short = await core.exportCode(p.id)
  assert(/^G[\w-]{22}$/.test(short), short)
  assert.equal((await core.preview('https://v3rkku1.github.io/mod-manager/j#' + short)).count, 80, 'j# link imports')
  assert.equal(await core.exportCode(p.id), short, 'same link while mods unchanged')
  assert.equal((await core.preview(short)).count, 80, 'short link imports')
  j.mods.pop(); fs.writeFileSync(f, JSON.stringify(j))
  assert.equal(await core.exportCode(p.id), short, 'mods changed: same link, new content')
  assert.equal((await core.preview(short)).count, 79)
  // Live share link: F + gist id in base64url.
  const hex = 'f00dfeedbeefcafe0123456789abcdef'; gists[hex] = { id: hex, owner: { login: 'me' }, files: { 'modmanager.json': { filename: 'modmanager.json', content: JSON.stringify(d) } } }
  assert.equal((await core.preview('https://v3rkku1.github.io/mod-manager/j#F' + Buffer.from(hex, 'hex').toString('base64url'))).count, 80, 'F link follows the live share')
  console.log(`share ok (80 mods: MM1 ${old.length}, MM2 ${code.length}, short ${short.length} chars)`)
})().catch(e => { console.error(e); process.exit(1) })
