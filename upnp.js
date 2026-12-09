// UPnP port forwarding: asks the home router (Internet Gateway Device) to forward ports to this PC, so friends join the
// router's public IP directly. Skipped: NAT-PMP/PCP (older Apple routers), IPv6 pinholes, a UPnP library.
const dgram = require('dgram'), http = require('http')
const SERVICES = ['WANIPConnection:2', 'WANIPConnection:1', 'WANPPPConnection:1'].map(s => `urn:schemas-upnp-org:service:${s}`)

// Addresses of description XMLs of routers that answered an SSDP M-SEARCH: the search goes out on every network adapter
// (Windows otherwise picks one, often a VPN / VirtualBox / Hyper-V / WSL adapter), twice, for IGD v1 and v2. An answer
// for a gateway type ends the search at once; other answers (upnp:rootdevice: TVs, printers too) are tried at the end.
const TARGETS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:device:InternetGatewayDevice:1', ...SERVICES, 'upnp:rootdevice']
function discover(ms = 4000) {
  return new Promise((ok, no) => {
    const found = new Set(), socks = [], timers = []
    let over = false // the router answers each search: only the first gateway answer counts
    const done = (e, v) => { if (over) return; over = true; timers.forEach(clearTimeout); socks.forEach(s => { try { s.close() } catch {} }); e ? no(e) : ok(v) }
    const msg = st => Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`)
    const addrs = [undefined, ...Object.values(require('os').networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address)]
    for (const addr of addrs) {
      const sock = dgram.createSocket('udp4'); socks.push(sock)
      sock.on('message', m => {
        const t = String(m), loc = t.match(/^location:\s*(\S+)/im)?.[1], st = t.match(/^st:\s*(\S+)/im)?.[1] || ''
        if (!loc) return
        if (!st || /InternetGatewayDevice|WAN(IP|PPP)Connection/i.test(st)) done(null, [loc, ...[...found].filter(l => l !== loc)])
        else found.add(loc)
      })
      sock.on('error', () => {}) // one adapter failing (no multicast route) must not end the search
      sock.bind(0, addr, () => {
        const send = () => { if (!over) for (const st of TARGETS) sock.send(msg(st), 1900, '239.255.255.250', () => {}) }
        send(); timers.push(setTimeout(send, 1000))
      })
    }
    timers.push(setTimeout(() => found.size ? done(null, [...found]) : done(new Error('No router answered. Check that UPnP is on in the router, turn off any VPN, and allow Mod Manager in Windows Firewall when asked. A second router or mesh system can also block it. Or use playit.gg.')), ms))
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

const LEASE = 3600, RENEW = 30 * 60e3 // forwards expire an hour after the app stops renewing them (crash, power cut)
const fs = require('fs')
const readJournal = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return [] } }
const writeJournal = (f, list) => { try { list.length ? fs.writeFileSync(f, JSON.stringify(list)) : fs.rmSync(f, { force: true }) } catch {} }

// Forwards each { port, protocol } to this PC. Resolves { ip, close() }; close() removes the forwards again.
// journal: file listing forwards that never expire (routers without timed leases), removed by cleanup() after a crash.
async function router() {
  for (const loc of await discover()) {
    const desc = await request(loc).catch(() => null), svc = desc && service(desc.data, loc)
    if (svc) return { desc, svc }
  }
  throw new Error('Your router has UPnP but no port forwarding service')
}
async function map(ports, description = 'Mod Manager', { journal } = {}) {
  const { desc, svc } = await router()
  const ip = (await soap(svc, 'GetExternalIPAddress')).match(/<NewExternalIPAddress>([^<]*)/)?.[1]
  if (!ip) throw new Error('The router did not say its public IP address')
  if (privateIp(ip)) throw new Error(`Your router's internet address (${ip}) is shared by your provider or behind another router, so forwarding can't work. Use playit.gg instead.`)
  let lease = LEASE
  const add = p => soap(svc, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: p.port, NewProtocol: p.protocol, NewInternalPort: p.port, NewInternalClient: desc.local,
    NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: lease })
  const done = []
  const del = async () => {
    clearInterval(timer)
    await Promise.all(done.map(p => soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: p.port, NewProtocol: p.protocol }).catch(() => {})))
    if (journal) writeJournal(journal, readJournal(journal).filter(j => !done.some(p => j.port === p.port && j.protocol === p.protocol)))
  }
  let timer
  try {
    for (const p of ports) {
      // 725 OnlyPermanentLeasesSupported: such routers keep the forward until it's removed (journal covers crashes).
      await add(p).catch(e => { if (!/725/.test(e.message)) throw e; lease = 0; return add(p) })
      done.push(p)
      if (!lease && journal) writeJournal(journal, [...readJournal(journal).filter(j => j.port !== p.port || j.protocol !== p.protocol), { ...p, url: svc.url, type: svc.type }])
      // The router's own word that the forward points here (this PC can't test its public address itself on many routers).
      const got = await soap(svc, 'GetSpecificPortMappingEntry', { NewRemoteHost: '', NewExternalPort: p.port, NewProtocol: p.protocol }).catch(() => '')
      const to = got.match(/<NewInternalClient>([^<]*)/)?.[1]
      if (to && to !== desc.local) throw new Error(`The router forwards port ${p.port} to ${to}, not this PC`)
    }
  } catch (e) { await del(); throw e }
  if (lease) timer = setInterval(() => done.forEach(p => add(p).catch(() => {})), RENEW)
  return { ip, local: desc.local, permanent: !lease, close: del }
}

// Forwards left behind by a crash on a router without timed leases.
async function cleanup(journal) {
  const list = readJournal(journal)
  if (!list.length) return 0
  let n = 0
  for (const j of list) if (await soap(j, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: j.port, NewProtocol: j.protocol }).then(() => true, () => false)) n++
  writeJournal(journal, [])
  return n
}

// Forwards to this PC whose description matches re (e.g. ones Syncthing made on its own). Returns how many were removed.
async function removeMatching(re) {
  const { desc, svc } = await router(), gone = []
  for (let i = 0; i < 500; i++) { // the router's list, entry by entry, until it says there are no more
    const e = await soap(svc, 'GetGenericPortMappingEntry', { NewPortMappingIndex: i }).catch(() => null); if (!e) break
    const v = k => e.match(new RegExp(`<${k}>([^<]*)`))?.[1]
    if (re.test(v('NewPortMappingDescription') || '') && v('NewInternalClient') === desc.local) gone.push({ port: v('NewExternalPort'), protocol: v('NewProtocol') })
  }
  for (const g of gone) await soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: g.port, NewProtocol: g.protocol }).catch(() => {})
  return gone.length
}

module.exports = { map, cleanup, removeMatching, service, privateIp }
