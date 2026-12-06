// UPnP port forwarding: asks the home router (Internet Gateway Device) to forward ports to this PC, so friends join the
// router's public IP directly. Skipped: NAT-PMP/PCP (older Apple routers), IPv6 pinholes, a UPnP library.
const dgram = require('dgram'), http = require('http')
const SERVICES = ['WANIPConnection:2', 'WANIPConnection:1', 'WANPPPConnection:1'].map(s => `urn:schemas-upnp-org:service:${s}`)

// Router's address of its description XML, from an SSDP M-SEARCH answer.
function discover(ms = 3000) {
  return new Promise((ok, no) => {
    let over = false // the router answers each search: only the first answer counts
    const sock = dgram.createSocket('udp4'), done = (e, v) => { if (over) return; over = true; clearTimeout(t); sock.close(); e ? no(e) : ok(v) }
    const t = setTimeout(() => done(new Error('No router answered. Turn on UPnP in your router settings, or use playit.gg.')), ms)
    sock.on('message', m => { const loc = String(m).match(/^location:\s*(\S+)/im)?.[1]; if (loc) done(null, loc) })
    sock.on('error', done)
    sock.bind(() => {
      const msg = st => Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`)
      for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', ...SERVICES]) sock.send(msg(st), 1900, '239.255.255.250')
    })
  })
}

// One HTTP request to the router; also returns which local address reached it (the PC's LAN IP on that network).
function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((ok, no) => {
    const req = http.request(url, { method, headers, timeout: 5000 }, res => {
      let data = ''; res.on('data', d => data += d)
      res.on('end', () => ok({ status: res.statusCode, data, local: req.socket.localAddress?.replace(/^::ffff:/, '') }))
    })
    req.on('timeout', () => req.destroy(new Error('The router did not answer')))
    req.on('error', no); req.end(body)
  })
}

// The router's port-mapping service (its control URL) from the description XML.
function service(xml, base) {
  for (const type of SERVICES) {
    const block = xml.split('<service>').find(b => b.includes(`<serviceType>${type}</serviceType>`))
    const ctl = block?.match(/<controlURL>\s*([^<\s]+)\s*<\/controlURL>/)?.[1]
    if (ctl) return { type, url: new URL(ctl, base).href }
  }
  return null
}

const esc = s => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])
async function soap(svc, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${
    Object.entries(args).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`
  const r = await request(svc.url, { method: 'POST', body, headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${svc.type}#${action}"` } })
  if (r.status !== 200) {
    const code = r.data.match(/<errorCode>(\d+)/)?.[1], desc = r.data.match(/<errorDescription>([^<]*)/)?.[1]
    throw new Error(`The router refused (${action}${code ? ` ${code}` : ''}${desc ? `: ${desc}` : ''})${code === '718' ? ': the port is already forwarded to another PC' : ''}`)
  }
  return r.data
}

// Shared or private public IP (CGNAT, double router): forwarding on this router doesn't reach the internet.
const privateIp = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|0\.)/.test(ip)

// Forwards each { port, protocol } to this PC. Resolves { ip, close() }; close() removes the forwards again.
async function map(ports, description = 'Mod Manager') {
  const loc = await discover()
  const desc = await request(loc), svc = service(desc.data, loc)
  if (!svc) throw new Error('Your router has UPnP but no port forwarding service')
  const ip = (await soap(svc, 'GetExternalIPAddress')).match(/<NewExternalIPAddress>([^<]*)/)?.[1]
  if (!ip) throw new Error('The router did not say its public IP address')
  if (privateIp(ip)) throw new Error(`Your router's internet address (${ip}) is shared by your provider or behind another router, so forwarding can't work. Use playit.gg instead.`)
  const done = []
  const del = () => Promise.all(done.map(p => soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: p.port, NewProtocol: p.protocol }).catch(() => {})))
  try {
    for (const p of ports) {
      await soap(svc, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: p.port, NewProtocol: p.protocol, NewInternalPort: p.port, NewInternalClient: desc.local,
        NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: 0 }) // 0 = until removed: many routers refuse timed leases
      done.push(p)
    }
  } catch (e) { await del(); throw e }
  return { ip, close: del }
}

module.exports = { map, service, privateIp }
