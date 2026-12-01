// Game files a mod overwrites come back when the mod is turned off or purged; drive-root targets are allowed. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync } = require('fflate'), { inside } = require('./lib')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'og')), core = require('./core')(path.join(tmp, 'profiles'), { emit: () => {} })
;(async () => {
  assert.equal(inside(path.parse(tmp).root, 'a/b'), path.join(path.parse(tmp).root, 'a', 'b'))
  assert.throws(() => inside(tmp, '../x')); assert.throws(() => inside(tmp, '')); assert(inside(tmp, '..x'))
  const game = path.join(tmp, 'game'), tex = path.join(game, 'Data', 'tex.dds')
  fs.mkdirSync(path.dirname(tex), { recursive: true }); fs.writeFileSync(tex, 'ORIGINAL')
  const zip = path.join(tmp, 'mod.zip'); fs.writeFileSync(zip, zipSync({ 'Data/tex.dds': Buffer.from('MODDED'), 'Data/new.esp': Buffer.from('x') }))
  const p = await core.createProfile({ name: 'G', type: 'gamebanana', game: '1' })
  await core.updateProfile(p.id, { target: game })
  const m = (await core.addLocal(p.id, [zip])).mods[0]
  await core.deploy(p.id); assert.equal(fs.readFileSync(tex, 'utf8'), 'MODDED')
  await core.deploy(p.id); assert.equal(fs.readFileSync(tex, 'utf8'), 'MODDED') // redeploy keeps the saved original
  await core.setDisabled(p.id, m.id, true); await core.deploy(p.id)
  assert.equal(fs.readFileSync(tex, 'utf8'), 'ORIGINAL'); assert(!fs.existsSync(path.join(game, 'Data', 'new.esp')))
  await core.setDisabled(p.id, m.id, false); await core.deploy(p.id); await core.purge(p.id)
  assert.equal(fs.readFileSync(tex, 'utf8'), 'ORIGINAL')
  console.log('originals ok')
})().catch(e => { console.error(e); process.exit(1) })
