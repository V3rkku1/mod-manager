// A Modrinth pack that asks for CurseForge-only mods by link (like Homestead's FTB Quests screen): they are found,
// and one downloaded on the CurseForge site (adopted as that CurseForge file) no longer counts as missing. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync, strToU8: u } = require('fflate')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfn')), core = require('../core')(path.join(tmp, 'profiles'), { emit: () => {} })
global.fetch = async () => new Response('{}', { status: 404 })
;(async () => {
  const f = path.join(tmp, 'Tiny.mrpack')
  fs.writeFileSync(f, zipSync({ 'modrinth.index.json': u(JSON.stringify({ formatVersion: 1, game: 'minecraft', versionId: '1', name: 'Tiny', files: [], dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' } })),
    'overrides/config/fancymenu/title_screen_noftb.txt': u('url = https://www.curseforge.com/minecraft/mc-mods/ftb-quests-fabric/download/6431736\nurl = https://www.curseforge.com/minecraft/mc-mods/ftb-library-fabric/download/6164052\nhttps://docs.fancymenu.net'),
    'overrides/README.md': u('[again](https://www.curseforge.com/minecraft/mc-mods/ftb-quests-fabric/download/6431736) [page](https://www.curseforge.com/minecraft/mc-mods/jei)') }))
  const { profile: p } = await core.importInstance(f)
  assert.deepStrictEqual(core.cfNeeds(p.id), [{ slug: 'ftb-quests-fabric', file: '6431736' }, { slug: 'ftb-library-fabric', file: '6164052' }])
  const jar = path.join(tmp, 'ftb-quests-fabric-2001.4.13.jar'); fs.writeFileSync(jar, 'q')
  await core.addLocal(p.id, [jar]); await core.cfAdopt(p.id, jar, '438496', '6431736')
  assert.deepStrictEqual(core.cfNeeds(p.id).map(n => n.slug), ['ftb-library-fabric'], 'downloaded one is done')
  const m = core.getProfile(p.id).mods.find(m => m.id === '438496'); assert.equal(m.src, 'curseforge'); assert.equal(m.cdn, 'mods/ftb-quests-fabric-2001.4.13.jar')
  await assert.rejects(core.cfNeedsInstall(p.id), /No CurseForge API key/)
  console.log('cf needs ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
