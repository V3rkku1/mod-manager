// UPnP port forwarding against a fake router (SSDP + description XML + SOAP). Run: node test-upnp.js
const assert = require('assert'), http = require('http'), dgram = require('dgram'), upnp = require('./upnp')
assert(upnp.privateIp('100.72.1.5') && upnp.privateIp('192.168.1.2') && !upnp.privateIp('84.12.3.4') && !upnp.privateIp('100.128.0.1'))
const calls = []
const srv = http.createServer((req, res) => {
  if (req.method === 'GET') return res.end(`<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></root>`)
  let b = ''; req.on('data', d => b += d); req.on('end', () => {
    const action = req.headers.soapaction.split('#')[1].replace('"', ''); calls.push([req.url, action, b.match(/<NewExternalPort>(\d+)/)?.[1], b.match(/<NewProtocol>(\w+)/)?.[1], b.match(/<NewInternalClient>([^<]*)/)?.[1]])
    if (action === 'AddPortMapping' && b.includes('<NewExternalPort>9999<')) { res.statusCode = 500; return res.end('<errorCode>718</errorCode><errorDescription>ConflictInMappingEntry</errorDescription>') }
    res.end(action === 'GetExternalIPAddress' ? '<NewExternalIPAddress>84.12.3.4</NewExternalIPAddress>' : '<ok/>')
  })
}).listen(0, '127.0.0.1', async () => {
  // Fake SSDP: answer M-SEARCH sent to the multicast address by replacing the socket send (no multicast in CI containers).
  const send = dgram.Socket.prototype.send
  dgram.Socket.prototype.send = function (msg, port, host) { setImmediate(() => this.emit('message', Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${srv.address().port}/desc.xml\r\n\r\n`))) }
  try {
    const m = await upnp.map([{ port: 25565, protocol: 'TCP' }, { port: 24454, protocol: 'UDP' }], 'test')
    assert.strictEqual(m.ip, '84.12.3.4')
    assert.deepStrictEqual(calls.filter(c => c[1] === 'AddPortMapping'), [['/ctl/IPConn', 'AddPortMapping', '25565', 'TCP', '127.0.0.1'], ['/ctl/IPConn', 'AddPortMapping', '24454', 'UDP', '127.0.0.1']])
    await m.close()
    assert.strictEqual(calls.filter(c => c[1] === 'DeletePortMapping').length, 2)
    calls.length = 0 // a refused port undoes the ones already made
    await assert.rejects(upnp.map([{ port: 30120, protocol: 'TCP' }, { port: 9999, protocol: 'UDP' }]), /another PC/)
    assert.deepStrictEqual(calls.filter(c => c[1] === 'DeletePortMapping').map(c => c[2]), ['30120'])
    console.log('upnp ok')
  } finally { dgram.Socket.prototype.send = send; srv.close() }
})
