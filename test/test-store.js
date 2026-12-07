// Shared storage: a pack imported into two profiles downloads once, files share one copy (hard link); cleanup frees unused ones. Offline.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto')
const { zipSync, strToU8 } = require('fflate')
const sha = d => crypto.createHash('sha1').update(d).digest('hex'), jar = n => Buffer.from(zipSync({ [n]: [strToU8(`jar ${n} `.repeat(50)), { mtime: new Date(1e12) }] })) // real zips: damaged store copies are dropped
const got = []
global.fetch = async u => { u = String(u); if (/version_files|projects\?/.test(u)) return Response.json(u.includes('projects') ? [] : {}); const n = u.split('/').pop(); got.push(n); return new Response(jar(n)) }
const pack = names => zipSync({ 'modrinth.index.json': strToU8(JSON.stringify({ formatVersion: 1, game: 'minecraft', name: 'P', versionId: '1', dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.16.0' },
  files: names.map(n => ({ path: `mods/${n}`, hashes: { sha1: sha(jar(n)) }, downloads: [`https://cdn.modrinth.com/${n}`], fileSize: 1 })) })) })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st')), root = path.join(tmp, 'data', 'profiles'), core = require('../core')(root, { emit: () => {} })
const file = (p, m) => path.join(root, p.id, 'files', m.stage, m.files[0])
;(async () => {
  const f = path.join(tmp, 'p.mrpack'); fs.writeFileSync(f, pack(['a.jar', 'b.jar']))
  const { profile: p1 } = await core.importInstance(f, 'one')
  assert.deepEqual(got.sort(), ['a.jar', 'b.jar'])
  const { profile: p2 } = await core.importInstance(f, 'two')
  assert.deepEqual(got.sort(), ['a.jar', 'b.jar'], 'second profile: nothing downloaded again')
  const a1 = p1.mods.find(m => m.name === 'a'), a2 = p2.mods.find(m => m.name === 'a')
  assert.equal(fs.statSync(file(p1, a1)).ino, fs.statSync(file(p2, a2)).ino, 'one copy on disk')
  assert.equal(fs.readFileSync(file(p2, a2)).toString(), jar('a.jar').toString())
  await core.deleteProfile(p1.id); await core.deleteProfile(p2.id)
  const trash = path.join(tmp, 'data', 'trash') // deletes finish in the background
  for (let i = 0; i < 100 && fs.existsSync(trash) && fs.readdirSync(trash).length; i++) await new Promise(r => setTimeout(r, 50))
  await core.createProfile({ name: 'x', type: 'modrinth', mc: { version: '1.20.1', loader: 'fabric' } }).then(p => core.cleanup(p.id))
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'data', 'store')), [], 'unused stored files removed')
  console.log('store ok')
})().catch(e => { console.error(e); process.exit(1) })
