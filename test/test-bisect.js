// Crash finder: halves the suspects each round; mods that need a switched-off mod go off with it. Offline (simulated game).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
const { zipSync, strToU8 } = require('fflate')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bi')), core = require('../core')(path.join(tmp, 'p'), { emit: () => {} })
const jar = (id, depends = []) => { const f = path.join(tmp, `${id}.jar`); fs.writeFileSync(f, zipSync({ 'fabric.mod.json': strToU8(JSON.stringify({ id, depends: Object.fromEntries(depends.map(d => [d, '*'])) })) })); return f }
// Runs the finder against a game that crashes when `bad` is on, or (missing dependency) when an on mod needs an off one.
async function find(pid, bad) {
  let p = await core.bisectStart(pid), rounds = 0
  while (p.bisect) {
    const on = new Set(p.mods.filter(m => !m.disabled).map(m => m.name.replace('.jar', '')))
    const broken = [...on].some(n => (deps[n] || []).some(d => !on.has(d)))
    assert(!broken, `round ${rounds + 1} switched off a mod another one needs`)
    p = await core.bisectResult(pid, on.has(bad)); rounds++
  }
  return { p, rounds }
}
const deps = { create: ['flywheel'], addon1: ['create'], addon2: ['create'], jei: [], sodium: [], iris: ['sodium'], modmenu: [], lithium: [], flywheel: [], appleskin: [], jade: [], xaero: [] }
;(async () => {
  const p0 = await core.createProfile({ name: 'x', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } })
  await core.addLocal(p0.id, Object.entries(deps).map(([id, d]) => jar(id, d)))
  for (const bad of Object.keys(deps)) {
    const { p, rounds } = await find(p0.id, bad)
    const name = id => p.mods.find(m => m.id === id)?.name.replace('.jar', '')
    if (p.bisectDone.found) assert.equal(name(p.bisectDone.found), bad, `culprit ${bad}`)
    else assert(p.bisectDone.maybe.map(name).includes(bad), `culprit ${bad} among the named ones`)
    assert(rounds <= 6, `${bad}: ${rounds} rounds`)
    if (process.env.DEBUG) console.log(bad, rounds, p.bisectDone.found ? 'found ' + name(p.bisectDone.found) : 'maybe ' + p.bisectDone.maybe.map(name), '| off:', p.mods.filter(m => m.disabled).map(m => m.name.replace('.jar', '')))
    assert.deepEqual(p.mods.filter(m => m.disabled).map(m => m.name.replace('.jar', '')), [bad].filter(() => p.bisectDone.found), 'all back on except the culprit')
    await core.bisectStop(p0.id) // clears the result, switches everything back on
  }
  assert(!(await core.listProfiles())[0].mods.some(m => m.disabled))
  console.log('bisect ok')
})().catch(e => { console.error(e); process.exit(1) })
