// "Friends can join" check: a Minecraft status ping gets the server's answer, split across packets too; other servers fail. Offline.
const assert = require('assert'), net = require('net'), { pingMc } = require('../core')
const varint = n => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x) } while (n); return Buffer.from(b) }
const listen = onData => new Promise(r => { const s = net.createServer(c => c.once('data', d => onData(c, d))).listen(0, '127.0.0.1', () => r(s)) })
;(async () => {
  const json = Buffer.from(JSON.stringify({ version: { name: '1.21.1' }, players: { online: 2, max: 20 }, description: 'x'.repeat(300) }))
  const body = Buffer.concat([varint(0), varint(json.length), json]), reply = Buffer.concat([varint(body.length), body])
  const mc = await listen((c, d) => { assert.equal(d[1], 0, 'handshake packet'); c.write(reply.subarray(0, 10)); setTimeout(() => c.end(reply.subarray(10)), 20) })
  const r = await pingMc(`127.0.0.1:${mc.address().port}`)
  assert.deepEqual([r.online, r.max, r.version], [2, 20, '1.21.1'])
  const http = await listen(c => c.end('HTTP/1.1 400 Bad Request\r\n\r\n'))
  await assert.rejects(pingMc(`127.0.0.1:${http.address().port}`), /not like a Minecraft server/)
  const port = http.address().port; mc.close(); http.close(); await new Promise(r => http.on('close', r))
  await assert.rejects(pingMc(`127.0.0.1:${port}`), /refused/)
  console.log('ping ok'); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
