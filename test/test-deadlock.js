// Deadlock: Deploy numbers addon VPKs (lowest in the list gets pak01), adds citadel/addons to gameinfo.gi once (backup kept), no false file conflicts.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync, strToU8 } = require('fflate')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl')), core = require('../core')(path.join(tmp, 'profiles'), { emit: () => {} })
const addons = path.join(tmp, 'Deadlock', 'game', 'citadel', 'addons'), gi = path.join(addons, '..', 'gameinfo.gi')
fs.mkdirSync(addons, { recursive: true })
const GI = '"GameInfo"\r\n{\r\n\tFileSystem\r\n\t{\r\n\t\tSearchPaths\r\n\t\t{\r\n\t\t\tGame_UILanguage\t\tcitadel_*LANGUAGE*\r\n\t\t\tGame\t\t\t\tcitadel\r\n\t\t\tGame\t\t\t\tcore\r\n\t\t}\r\n\t}\r\n}\r\n'
fs.writeFileSync(gi, GI)
const mod = (n, files) => { const f = path.join(tmp, `${n}.zip`); fs.writeFileSync(f, zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))); return f }
const read = f => fs.readFileSync(path.join(addons, f), 'utf8')
;(async () => {
  let p = await core.createProfile({ name: 'Deadlock', type: 'gamebanana', game: '20948', gameName: 'Deadlock' })
  p = await core.updateProfile(p.id, { target: addons })
  p = await core.addLocal(p.id, [mod('A', { 'pak01_dir.vpk': 'A' }), mod('B', { 'game/citadel/addons/pak01_dir.vpk': 'B', 'readme.txt': 'x' })])
  assert.deepEqual((await core.conflicts(p.id)).filter(c => c.type === 'file'), [], 'same pak name is not a conflict')
  await core.deploy(p.id)
  assert.equal(read('pak01_dir.vpk'), 'B', 'last in the list wins (pak01)'); assert.equal(read('pak02_dir.vpk'), 'A')
  assert(!fs.existsSync(path.join(addons, 'readme.txt')), 'only VPKs deployed')
  const g = fs.readFileSync(gi, 'utf8')
  // stock file has no Mod/Write: without them the first Game path (addons) would become the game's own folder
  assert(g.includes('LANGUAGE*\r\n\t\t\tMod\t\t\t\tcitadel\r\n\t\t\tWrite\t\t\t\tcitadel\r\n\t\t\tGame\t\t\t\tcitadel/addons\r\n\t\t\tGame\t\t\t\tcitadel\r\n'), g)
  assert.equal(fs.readFileSync(gi + '.mm-backup', 'utf8'), GI, 'original kept')
  await core.deploy(p.id); assert.equal(fs.readFileSync(gi, 'utf8'), g, 'added once')
  fs.writeFileSync(gi, GI.replace('\t\t{\r\n', '\t\t{\r\n\t\t\tGame\t\t\t\tcitadel/addons\r\n')) // old app version: first line
  await core.deploy(p.id); assert.equal(fs.readFileSync(gi, 'utf8'), g, 'moved, Mod/Write added')
  p = await core.setDisabled(p.id, p.mods.find(m => m.name === 'B').id, true)
  await core.deploy(p.id)
  assert.equal(read('pak01_dir.vpk'), 'A'); assert(!fs.existsSync(path.join(addons, 'pak02_dir.vpk')), 'stale pak removed')
  // Deploy automatically (default on for Deadlock): turning B back on reaches the game folder without Deploy.
  p = await core.setDisabled(p.id, p.mods.find(m => m.name === 'B').id, false)
  await new Promise(r => setTimeout(r, 2500))
  assert(fs.existsSync(path.join(addons, 'pak02_dir.vpk')), 'deployed by itself after a change')
  // One skin per hero: turning a skin on turns that hero's other skins off; other heroes and HUD mods stay as they are.
  const pf = path.join(tmp, 'profiles', p.id, 'profile.json'), j = JSON.parse(fs.readFileSync(pf))
  const skin = (id, cat) => ({ id, name: id, version: '1', src: 'gamebanana', files: [], cat })
  const abrams = { id: '33306', name: 'Abrams', sup: 'Skins' }
  j.mods = [skin('s1', abrams), skin('s2', abrams), skin('s3', { id: '33311', name: 'Haze', sup: 'Skins' }), skin('hud', { id: '31713', name: 'HUD' }), skin('hud2', { id: '31713', name: 'HUD' })]
  fs.writeFileSync(pf, JSON.stringify(j))
  const on = q => q.mods.filter(m => !m.disabled).map(m => m.id).join()
  let q = await core.setDisabled(p.id, 's2', false)
  assert.equal(on(q), 's2,s3,hud,hud2', 'other Abrams skin off, rest untouched')
  q = await core.setDisabled(p.id, 's1', false)
  assert.equal(on(q), 's1,s3,hud,hud2', 'switching skins')
  // GameBanana Sounds keep a "sound-" id, so their page links and downloads go to the Sound section.
  const gb = require('../sources/gamebanana')({ files: () => tmp })
  assert.equal(gb.url({}, 'sound-94284'), 'https://gamebanana.com/sounds/94284')
  assert.equal(gb.url({}, '657388'), 'https://gamebanana.com/mods/657388')
  console.log('deadlock ok')
})().catch(e => { console.error(e); process.exit(1) })
