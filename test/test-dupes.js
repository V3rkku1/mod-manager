// Duplicate detection by the mod ID inside jars: renamed copies, Forge modId, "all in one" jars; a single bundled library is fine. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const { zipSync, strToU8 } = require('fflate')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'du')), core = require('../core')(path.join(tmp, 'p'), { emit: () => {} })
const fab = (id, nested = []) => zipSync({ 'fabric.mod.json': strToU8(JSON.stringify({ id, jars: nested.map((_, i) => ({ file: `META-INF/jars/n${i}.jar` })) })), ...Object.fromEntries(nested.map((n, i) => [`META-INF/jars/n${i}.jar`, fab(n)])) })
const jar = (name, data) => (fs.writeFileSync(path.join(tmp, name), data), path.join(tmp, name))
;(async () => {
  const p = await core.createProfile({ name: 'x', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  await core.addLocal(p.id, [jar('guns-1.0.jar', fab('firearms')), jar('my-copy.jar', fab('firearms')), jar('lucky.jar', fab('luckytoken')),
    jar('all-in-one.jar', fab('mymods_all', ['firearms', 'luckytoken'])), jar('appleskin.jar', fab('appleskin', ['cloth-config'])), jar('cloth.jar', fab('cloth-config')),
    jar('forge-a.jar', zipSync({ 'META-INF/mods.toml': strToU8('[[mods]]\nmodId="jei"\n[[dependencies.jei]]\nmodId="forge"\n') })), jar('jei-renamed.jar', zipSync({ 'META-INF/mods.toml': strToU8('[[mods]]\nmodId="jei"\n') }))])
  const c = (await core.conflicts(p.id)).map(x => `${x.type}: ${x.mods.join(' + ')}`).sort()
  assert.deepEqual(c, ['bundled: all-in-one.jar + guns-1.0.jar + lucky.jar', 'duplicate: forge-a.jar + jei-renamed.jar', 'duplicate: guns-1.0.jar + my-copy.jar'], c.join('\n'))
  console.log('dupes ok')
})().catch(e => { console.error(e); process.exit(1) })
