// Server pack: a modpack's own server zip (one top folder, Fabric launcher jar) is unpacked and started with our Java;
// re-import keeps server.properties and the world, drops the old mods folder. Live (downloads Fabric + Java). Run: npm run test:server
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { zipSync, strToU8 } = require('fflate')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spk')), core = require('../core')(path.join(tmp, 'profiles'), { emit: () => {} })
const wait = async (fn, s = 300) => { for (let i = 0; i < s; i++) { if (await fn()) return true; await new Promise(r => setTimeout(r, 1000)) } return false }
;(async () => {
  const p = await core.createProfile({ name: 'Pack', type: 'modrinth', mc: { version: '1.21.1', loader: 'fabric' } })
  await core.setServerKind(p.id, 'pack')
  await assert.rejects(core.serverStart(p.id, { eula: true, kind: 'pack', port: 25677 }), /Choose the server pack zip/)
  const launcher = Buffer.from(await (await fetch('https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.16.10/1.0.1/server/jar')).arrayBuffer())
  const zip = f => { const z = path.join(tmp, 'Homestead-Server.zip'); fs.writeFileSync(z, zipSync(Object.fromEntries(Object.entries(f).map(([k, v]) => [`Homestead Server/${k}`, typeof v === 'string' ? strToU8(v) : v])))); return z }
  const sv = await core.importServerPack(p.id, zip({ 'fabric-server-launch.jar': launcher, 'mods/old.txt': 'x', 'server.properties': 'motd=Pack\n', 'startserver.sh': 'java -jar x' }))
  const sdir = path.join(tmp, 'profiles', p.id, 'server-pack')
  assert.equal(sv.pack, 'Homestead-Server.zip'); assert(fs.existsSync(path.join(sdir, 'mods', 'old.txt')), 'top folder stripped')
  await core.serverStart(p.id, { eula: true, kind: 'pack', port: 25677 })
  assert(await wait(async () => (await core.serverStatus(p.id)).online), 'pack server online: ' + (await core.serverStatus(p.id)).log.slice(-8).join('\n'))
  await core.serverStop(p.id); assert(await wait(async () => !(await core.serverStatus(p.id)).running, 60), 'stopped')
  fs.writeFileSync(path.join(sdir, 'server.properties'), 'motd=Mine\n')
  await core.importServerPack(p.id, zip({ 'fabric-server-launch.jar': launcher, 'mods/new.txt': 'x', 'server.properties': 'motd=Pack\n' }))
  assert(!fs.existsSync(path.join(sdir, 'mods', 'old.txt')) && fs.existsSync(path.join(sdir, 'mods', 'new.txt')), 'old mods gone')
  assert(fs.readFileSync(path.join(sdir, 'server.properties'), 'utf8').includes('motd=Mine'), 'your server.properties kept')
  assert(fs.existsSync(path.join(sdir, 'world')), 'world kept')
  const gone = await core.deleteServer(p.id)
  assert(!gone.server && !fs.existsSync(sdir), 'delete server: files and settings gone')
  console.log('server pack ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
