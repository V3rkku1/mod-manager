// UPnP port forwarding against a fake router (SSDP + description XML + SOAP). Run: node test/test-upnp.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), dgram = require('dgram'), upnp = require('../upnp')
assert(upnp.privateIp('100.72.1.5') && upnp.privateIp('192.168.1.2') && !upnp.privateIp('84.12.3.4') && !upnp.privateIp('100.128.0.1'))
const calls = [], router = { permanentOnly: false, forwardsTo: null, list: [] }
const tag = (b, t) => b.match(new RegExp(`<${t}>([^<]*)`))?.[1]
const srv = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/tv.xml') return res.end('<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType></device></root>')
  if (req.method === 'GET') return res.end(`<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></root>`)
  let b = ''; req.on('data', d => b += d); req.on('end', () => {
    const action = req.headers.soapaction.split('#')[1].replace('"', '')
    calls.push({ action, port: tag(b, 'NewExternalPort'), proto: tag(b, 'NewProtocol'), client: tag(b, 'NewInternalClient'), lease: tag(b, 'NewLeaseDuration') })
    const fail = (code, d) => { res.statusCode = 500; res.end(`<errorCode>${code}</errorCode><errorDescription>${d}</errorDescription>`) }
    if (action === 'AddPortMapping' && tag(b, 'NewExternalPort') === '9999') return fail(718, 'ConflictInMappingEntry')
    if (action === 'AddPortMapping' && router.permanentOnly && tag(b, 'NewLeaseDuration') !== '0') return fail(725, 'OnlyPermanentLeasesSupported')
    res.end(action === 'GetExternalIPAddress' ? '<NewExternalIPAddress>84.12.3.4</NewExternalIPAddress>'
      : action === 'GetGenericPortMappingEntry' ? (router.list[+tag(b, 'NewPortMappingIndex')] ? `<NewExternalPort>${router.list[+tag(b, 'NewPortMappingIndex')][0]}</NewExternalPort><NewProtocol>UDP</NewProtocol><NewInternalClient>${router.list[+tag(b, 'NewPortMappingIndex')][2]}</NewInternalClient><NewPortMappingDescription>${router.list[+tag(b, 'NewPortMappingIndex')][1]}</NewPortMappingDescription>` : fail(713, 'SpecifiedArrayIndexInvalid'))
      : action === 'GetSpecificPortMappingEntry' ? `<NewInternalClient>${router.forwardsTo || '127.0.0.1'}</NewInternalClient>` : '<ok/>')
  })
}).listen(0, '127.0.0.1', async () => {
  // Fake SSDP: every search gets an answer at once (no multicast in CI containers). Several answers must not break discovery.
  const send = dgram.Socket.prototype.send
  dgram.Socket.prototype.send = function () { setImmediate(() => this.emit('message', Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${srv.address().port}/desc.xml\r\n\r\n`))) }
  const adds = () => calls.filter(c => c.action === 'AddPortMapping').map(c => [c.port, c.proto, c.client, c.lease])
  const dels = () => calls.filter(c => c.action === 'DeletePortMapping').map(c => c.port + c.proto)
  try {
    // Timed lease (renewed while running), removed on close.
    const m = await upnp.map([{ port: 25565, protocol: 'TCP' }, { port: 24454, protocol: 'UDP' }], 'test')
    assert.strictEqual(m.ip, '84.12.3.4'); assert.strictEqual(m.permanent, false)
    assert.deepStrictEqual(adds(), [['25565', 'TCP', '127.0.0.1', '3600'], ['24454', 'UDP', '127.0.0.1', '3600']])
    await m.close(); assert.deepStrictEqual(dels(), ['25565TCP', '24454UDP'])

    // Syncthing's own forwards to this PC are removed; another PC's and other apps' stay.
    calls.length = 0; router.list = [[22000, 'syncthing-22000', '127.0.0.1'], [3074, 'Xbox', '127.0.0.1'], [22001, 'syncthing', '192.168.1.9']]
    assert.strictEqual(await upnp.removeMatching(/^syncthing/i), 1); assert.deepStrictEqual(dels(), ['22000UDP']); router.list = []

    // A refused port undoes the ones already made.
    calls.length = 0
    await assert.rejects(upnp.map([{ port: 30120, protocol: 'TCP' }, { port: 9999, protocol: 'UDP' }]), /another PC/)
    assert.deepStrictEqual(dels(), ['30120TCP'])

    // The router forwards the port somewhere else: error, nothing left behind.
    calls.length = 0; router.forwardsTo = '192.168.1.50'
    await assert.rejects(upnp.map([{ port: 30120, protocol: 'TCP' }]), /192\.168\.1\.50, not this PC/)
    assert.deepStrictEqual(dels(), ['30120TCP']); router.forwardsTo = null

    // Permanent-only router: falls back to lease 0 and journals it; cleanup() after a "crash" removes it.
    calls.length = 0; router.permanentOnly = true
    const journal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upnp')), 'upnp.json')
    const p = await upnp.map([{ port: 30120, protocol: 'TCP' }, { port: 30120, protocol: 'UDP' }], 'test', { journal })
    assert.strictEqual(p.permanent, true); assert.deepStrictEqual(adds().filter(a => a[3] === '0').map(a => a[1]), ['TCP', 'UDP'])
    assert.strictEqual(JSON.parse(fs.readFileSync(journal)).length, 2)
    calls.length = 0
    assert.strictEqual(await upnp.cleanup(journal), 2); assert.deepStrictEqual(dels(), ['30120TCP', '30120UDP']); assert(!fs.existsSync(journal))
    const p2 = await upnp.map([{ port: 30121, protocol: 'TCP' }], 'test', { journal }); await p2.close(); assert(!fs.existsSync(journal)) // a clean close empties it
    // Real networks: a TV answers first (upnp:rootdevice), the router answers only its own IGD v2 search.
    const loc = f => `http://127.0.0.1:${srv.address().port}/${f}`, reply = (sock, st, f) => setImmediate(() => sock.emit('message', Buffer.from(`HTTP/1.1 200 OK\r\nST: ${st}\r\nLOCATION: ${loc(f)}\r\n\r\n`)))
    const searched = new Set()
    dgram.Socket.prototype.send = function (m) {
      const st = String(m).match(/\nST: (\S+)/)[1]; searched.add(st)
      if (st === 'upnp:rootdevice') reply(this, st, 'tv.xml')
      if (st.endsWith('InternetGatewayDevice:2')) reply(this, st, 'desc.xml')
    }
    router.permanentOnly = false
    const v2 = await upnp.map([{ port: 25566, protocol: 'TCP' }]); assert.strictEqual(v2.ip, '84.12.3.4'); await v2.close()
    assert(searched.has('urn:schemas-upnp-org:device:InternetGatewayDevice:2'), 'IGD v2 searched')
    // Only root-device answers (router included): every answer is tried at the end, the TV is skipped.
    dgram.Socket.prototype.send = function (m) { if (/upnp:rootdevice/.test(String(m))) reply(this, 'upnp:rootdevice', 'tv.xml'), reply(this, 'upnp:rootdevice', 'desc.xml') }
    const rd = await upnp.map([{ port: 25567, protocol: 'TCP' }]); assert.strictEqual(rd.ip, '84.12.3.4'); await rd.close()
    // Nobody answers: the usual message.
    dgram.Socket.prototype.send = function () {}
    await assert.rejects(upnp.map([{ port: 25568, protocol: 'TCP' }]), /No router answered/)
    console.log('upnp ok')
  } finally { dgram.Socket.prototype.send = send; srv.close() }
})
