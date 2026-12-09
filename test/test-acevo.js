// AC EVO servers: settings validation, launch payloads from the server's own catalogs. Run: node test/test-acevo.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib')
const A = require('../acevo'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acevo')), srv = path.join(dir, 'steam', 'steamapps', 'common', 'ACE Server')
fs.mkdirSync(srv, { recursive: true })
const ace = A(dir, { steamLibs: () => [path.join(dir, 'steam')], encrypt: s => 'enc:' + s, decrypt: s => s.replace(/^enc:/, '') })
const decode = b64 => { const b = Buffer.from(b64, 'base64'); const j = zlib.inflateSync(b.subarray(4)); assert.strictEqual(b.readUInt32BE(0), j.length); return JSON.parse(j) }
;(async () => {
  const a = ace.create('Nords'), b = ace.create('Second')
  assert.deepStrictEqual([a.port, a.httpPort, b.port, b.httpPort], [9700, 8080, 9800, 8081]) // each server its own ports
  assert.strictEqual(ace.status(a.id).installed, false)
  fs.writeFileSync(path.join(srv, 'AssettoCorsaEVOServer.exe'), '')
  fs.writeFileSync(path.join(srv, 'cars.json'), JSON.stringify({ cars: [{ name: 'bmw_m4', is_selected: true }, { name: 'ferrari_296', is_selected: false }] }))
  fs.writeFileSync(path.join(srv, 'events_practice.json'), JSON.stringify({ events: [{ track: 'Nurburgring', layout: 'GP', event_name: 'ev1', track_length: 5148, max_pit_slot: 10 }] }))
  fs.writeFileSync(path.join(srv, 'events_race_weekend.json'), JSON.stringify({ events: [{ track: 'Imola', layout: 'GP', event_name: 'ev2', track_length: 4909, max_pit_slot: 30 }] }))
  const c = ace.catalog(a.id); assert.strictEqual(c.dir, srv); assert.strictEqual(c.cars.length, 2)

  let o = ace.update(a.id, { maxPlayers: 99, adminPassword: 'boss', weather: 'nope', timeSpeed: 3, track: 'Nurburgring|GP|ev1', hostname: 'x\ny' })
  assert.strictEqual(o.maxPlayers, 64); assert.strictEqual(o.weather, 'CLEAR'); assert.strictEqual(o.timeSpeed, 1); assert.strictEqual(o.hostname, 'xy')
  assert.strictEqual(o.adminPassword, undefined); assert.strictEqual(o.hasAdmin, true)
  assert.throws(() => ace.update(a.id, { cars: [] }), /at least one car/)
  assert.throws(() => ace.update(a.id, { httpPort: 9700 }), /must differ/)
  assert.throws(() => ace.update(a.id, { serverDir: dir }), /No AssettoCorsaEVOServer\.exe/)

  // Practice: default cars from cars.json, players capped by pit boxes, durations in seconds.
  let [server, season] = A.docs(ace.status(a.id), 'boss', ace.catalog(a.id))
  assert.deepStrictEqual(server.allowed_cars_list_full, [{ car_name: 'bmw_m4', ballast: 0, restrictor: 0 }])
  assert.strictEqual(server.max_players, 10); assert.strictEqual(server.admin_password, 'boss'); assert.strictEqual(server.server_udp_listener_port, 9700)
  assert.strictEqual(season.game_type, 'GameModeType_PRACTICE'); assert.strictEqual(season.game_config.practice_duration, 3600)
  assert.deepStrictEqual(season.event, { track: 'Nurburgring', layout: 'GP', event_name: 'ev1', track_length: '5148' })
  assert.deepStrictEqual(decode(A.payload(season)), season)

  // Race weekend by laps, no warmup; a track from the other catalog is refused.
  ace.update(a.id, { mode: 'race', cars: ['ferrari_296'], raceLaps: 12, warmupMin: 0 })
  assert.throws(() => A.docs(ace.status(a.id), '', ace.catalog(a.id)), /Pick a track/)
  ace.update(a.id, { track: 'Imola|GP|ev2' })
  ;[server, season] = A.docs(ace.status(a.id), '', ace.catalog(a.id))
  assert.strictEqual(season.game_type, 'GameModeType_RACE_WEEKEND'); assert.strictEqual(season.game_config.race_duration, 12)
  assert.strictEqual(season.game_config.race_duration_type, 'GameModeSelectionDuration_LAPS'); assert.strictEqual(season.game_config.warmup_duration, undefined)
  assert.strictEqual(season.game_config.qualify_duration, 600); assert.deepStrictEqual(server.allowed_cars_list_full.map(c => c.car_name), ['ferrari_296'])

  if (process.platform !== 'win32') await assert.rejects(ace.start(a.id), /Windows only/)
  await assert.rejects(ace.share(a.id), /Start the server first/)
  assert(ace.remove(b.id)); assert.deepStrictEqual(ace.list().map(x => x.id), [a.id])
  console.log('acevo ok')
})().catch(e => { console.error(e); process.exit(1) })
