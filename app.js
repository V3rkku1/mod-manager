// Vanilla DOM renderer. Skipped: framework, router, state library; native <dialog> for modals, SVG sprite for icons.
const $ = s => document.querySelector(s)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : n ?? ''
const ic = (name, cls = 'i') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`
const SRC = { thunderstore: 'Thunderstore', modrinth: 'Modrinth', curseforge: 'CurseForge', nexus: 'Nexus Mods', gamebanana: 'GameBanana', workshop: 'Steam Workshop', steam: 'Steam Workshop', modio: 'mod.io', terraria: 'tModLoader', github: 'Marketplace' }
const TERRARIA = { name: 'Terraria', icon: 'https://cdn.cloudflare.steamstatic.com/steam/apps/1281930/header.jpg', banner: 'https://cdn.cloudflare.steamstatic.com/steam/apps/1281930/header.jpg' }
const PICK_TYPES = ['modpack', 'thunderstore', 'curseforge', 'nexus', 'gamebanana', 'steam', 'modio']
let profiles = [], cur = null, tab = 'browse', page = 1, timer, updates = {}, picked = null
const gameCache = {}
if (window.platform === 'darwin') document.body.classList.add('mac')

// action = { label, fn } adds a button (e.g. Undo) to the toast.
const toast = (msg, err, action) => {
  const t = document.createElement('div')
  t.className = 'toast' + (err ? ' err' : '')
  t.innerHTML = ic(err ? 'alert' : 'check') + `<span>${esc(msg)}</span>`
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = () => { t.remove(); action.fn() }; t.append(b) }
  // A popover, re-shown on each toast: the top layer puts it above an open dialog (errors in Settings were hidden behind it).
  const box = $('#toasts'); box.append(t); try { box.hidePopover(); box.showPopover() } catch {}
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200) }, err ? 8000 : action ? 7000 : 3500)
}
const run = async fn => {
  try { return await fn() } catch (e) { const m = e.message.replace(/^Error invoking remote method '\w+': (Error: )?/, ''); m === 'Stopped' ? toast('Cancelled') : toast(m, true) }
}
// Rail order chosen by dragging (Settings.profileOrder); new profiles go last.
let profileOrder = []
const sortProfiles = () => { const r = id => { const i = profileOrder.indexOf(id); return i < 0 ? 1e9 : i }; profiles.sort((a, b) => r(a.id) - r(b.id)) }
const setProfile = p => { profiles = profiles.map(x => x.id === p.id ? p : x); if (cur?.id === p.id) cur = p }
const defSrc = p => ({ modrinth: 'modrinth', terraria: 'workshop', steam: 'workshop' })[p.type] || p.type
const curSrc = () => cur.type === 'modrinth' ? $('#src').value : defSrc(cur)
const srcOf = m => m.src || defSrc(cur)
const warn = p => p?.warn?.forEach(w => toast(w, true))

// Last profile + tab (per-device convenience, so localStorage is fine).
const remember = () => { try { if (cur) localStorage.setItem('mm.last', JSON.stringify({ id: cur.id, tab })) } catch {} }
async function refresh(id, list = api.listProfiles()) {
  profiles = await list; sortProfiles()
  if (id === undefined && !cur && remembering) { try { const l = JSON.parse(localStorage.getItem('mm.last')); if (profiles.some(p => p.id === l.id)) id = l.id, tab = l.tab || tab } catch {} }
  cur = profiles.find(p => p.id === (id ?? cur?.id)) || profiles[0] || null
  render()
}

// Minecraft profiles without a picture: a 16×16 block texture (own pixel art, drawn here) picked and varied by the profile id,
// so each one looks different. Skipped: shipping texture files. Cached: drawn once per profile.
const STONE = ['#7f7f7f', '#888', '#747474', '#6b6b6b'], DIRT = ['#8a6142', '#7a5538', '#966a48', '#644630']
const ORE = { diamond: ['#5ee8e0', '#2bb8b0'], gold: ['#fcee4b', '#d9a628'], redstone: ['#ff2a1a', '#a80d05'], emerald: ['#41f384', '#16a34a'], lapis: ['#3456d6', '#1d3a9e'], iron: ['#e3c0aa', '#a67f63'] }
const BLOCKS = {
  grass: (x, y, r, e) => y < e[x] ? r(['#6aa83c', '#5d9b32', '#78b84a']) : r(DIRT),
  dirt: (x, y, r) => r(DIRT),
  stone: (x, y, r) => r(STONE),
  sand: (x, y, r) => r(['#e0d39a', '#d6c88c', '#e8dca8']),
  planks: (x, y, r) => y % 4 === 3 || x === ((y >> 2) * 7 + 3) % 16 ? '#6b4f2c' : r(['#b38a52', '#a57e49', '#bd955c']),
  log: (x, y, r) => x % 4 === 1 ? '#3e2d18' : r(['#6b5030', '#5e4528', '#735733']),
  bricks: (x, y, r) => y % 4 === 3 || (x + (y >> 2) % 2 * 4) % 8 === 7 ? '#b7aa9c' : r(['#9a4a3a', '#8a3f31', '#a85543']),
  leaves: (x, y, r) => r(['#3f8f2a', '#2f7420', '#4ea336', '#255f19']),
  obsidian: (x, y, r) => r(['#1b1029', '#2a1a40', '#140b1f', '#3b2856']),
  snow: (x, y, r) => r(['#f4fbfb', '#e6f0f2', '#fff']),
  netherrack: (x, y, r) => r(['#7a2b2b', '#6a2222', '#8c3535', '#5a1c1c']),
  ...Object.fromEntries(Object.keys(ORE).map(k => [k, (x, y, r, e, ore) => ore.has(y * 16 + x) ? r(ORE[k]) : r(STONE)])),
}
const blockCache = new Map(), BKINDS = Object.keys(BLOCKS)
const idHash = id => {
  let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  h = Math.imul(h ^ h >>> 16, 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35); return (h ^ h >>> 16) >>> 0 // ids made the same second differ only at the end
}
// Block per profile, in creation order: taken blocks are skipped, so profiles share one only once every block is used.
function kindOf(id) {
  const used = new Set()
  for (const pid of profiles.filter(p => p.type === 'modrinth' && !p.icon).map(p => p.id).sort()) {
    if (used.size === BKINDS.length) used.clear()
    let k = idHash(pid) % BKINDS.length; while (used.has(k)) k = (k + 1) % BKINDS.length
    used.add(k); if (pid === id) return k
  }
  return idHash(id) % BKINDS.length
}
function blocky(id) {
  if (blockCache.has(id)) return blockCache.get(id)
  let t = idHash(id) // mulberry32: same id, same texture
  const rnd = () => { t = t + 0x6d2b79f5 | 0; let z = Math.imul(t ^ t >>> 15, 1 | t); z ^= z + Math.imul(z ^ z >>> 7, 61 | z); return ((z ^ z >>> 14) >>> 0) / 4294967296 }
  const r = a => a[rnd() * a.length | 0], kind = BLOCKS[BKINDS[kindOf(id)]]
  const edge = Array.from({ length: 16 }, () => 3 + (rnd() * 3 | 0)), ore = new Set()
  for (let i = 0; i < 5; i++) { const ox = 1 + rnd() * 11 | 0, oy = 1 + rnd() * 11 | 0; for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2], [2, 2], [0, 0], [2, 0]]) rnd() < .75 && ore.add((oy + dy) * 16 + ox + dx) }
  const c = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }), g = c.getContext('2d')
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) g.fillStyle = kind(x, y, r, edge, ore), g.fillRect(x, y, 1, 1)
  const html = `<img class="block" src="${c.toDataURL()}" alt="">`
  blockCache.set(id, html); return html
}
const avatar = p => p.icon ? `<img src="${esc(p.icon)}" alt="">` : p.type === 'modrinth' ? blocky(p.id) : esc(p.name.slice(0, 2).toUpperCase())
const hours = s => s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 60)}m`
const ago = t => { const m = (Date.now() - t) / 60e3; return m < 60 ? 'just now' : m < 1440 ? `${Math.round(m / 60)}h ago` : m < 2 * 1440 ? 'yesterday' : `${Math.round(m / 1440)}d ago` }
const meta = p => (p.type === 'modrinth' ? `Minecraft ${p.mc.version} · ${p.mc.loader}` : `${p.gameName || p.game} · ${SRC[p.type]}`) + (p.playtime ? ` · ${hours(p.playtime)} played` : '') + (p.lastPlayed ? ` · last ${ago(p.lastPlayed)}` : '')
const TITLES = { heroes: ['Heroes', 'user'], browse: ['Browse', 'compass'], installed: ['Installed', 'package'], share: ['Share', 'share'], collections: ['Collections', 'package'], configs: ['Configs', 'wrench'], worlds: ['Worlds', 'globe'], logs: ['Logs', 'terminal'], server: ['Server', 'server'], options: ['Options', 'sliders'] }
const SITE = 'https://v3rkku1.github.io/mod-manager/', LINK = SITE + 'j#'
let srvState = {} // running servers: { pid: { online, players } }
// Live-share gist id (32 hex) as F + 22 base64url characters; older ids use the long form.
const followLink = h => /^[0-9a-f]{32}$/.test(h) ? LINK + 'F' + btoa(String.fromCharCode(...h.match(/../g).map(x => parseInt(x, 16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : SITE + 'join.html#follow/' + h
let selected = new Set()
let setupLeft = 0, running = new Set(), status = {}, filterCache = {}, chips = new Set(), chipSingle = false, pages = 1, remembering = true

// Profile / tab switches render straight away (a page-wide View Transition used to add ~300 ms to each).
function render() {
  renderRail()
  $('#app').classList.toggle('empty', !cur)
  if (!cur) return
  renderMain()
}
// Rail only: background checks call this so an open form or console isn't rebuilt.
// The rail is rebuilt on every render: a badge pops only when its number changed, not on each tab switch.
const shownBadge = {}
const rbadge = (key, n) => { const pop = shownBadge[key] !== n; shownBadge[key] = n; return n ? `<i class="rbadge${pop ? ' pop' : ''}">${n}</i>` : '' }
// Hosted game servers, made with + → Servers; each one gets its own icon on the rail.
// To add a kind: an entry here, its page (like the FiveM one below) and its main-process module (like fivem.js).
const SERVER_KINDS = [
  { id: 'fivem', name: 'FiveM', desc: 'GTA 5 multiplayer: roleplay, racing, drifting. Windows', icon: 'server',
    create: name => api.fivemCreate(name), list: () => api.fivemList(), open: id => openFivem(id) },
  { id: 'acevo', name: 'Assetto Corsa EVO', desc: 'Racing server: practice or race weekends. Needs the game on Steam. Windows', icon: 'server',
    create: name => api.acevoCreate(name), list: () => api.acevoList(), open: id => openFivem(id, 'acevo') },
]
let hosted = [] // every kind's servers: { kind, id, name, running, created }
const setHosted = (kind, list) => { hosted = [...hosted.filter(h => h.kind !== kind), ...list.map(o => ({ ...o, kind }))].sort((a, b) => a.created - b.created); renderRail() }
const loadHosted = () => Promise.all(SERVER_KINDS.map(k => k.list().then(l => setHosted(k.id, l), () => {})))
$('#srvKinds').innerHTML = SERVER_KINDS.map((k, i) => `<label class="kindcard"><input type="radio" name="srvkind" value="${k.id}" ${i ? '' : 'checked'}><b>${ic(k.icon)} ${k.name}</b><small>${k.desc}</small></label>`).join('')

// Hosted server page (a server's rail icon), shared by the kinds: the server runs in the main process; this page shows and
// controls it. fvKind picks the main-process API (api.fivemX / api.acevoX) and the tabs.
let fvSel = null, fvTab = 'console', fvTimer, fvKind = 'fivem'
const K = n => api[fvKind + n], FV_TABS = { fivem: ['console', 'players', 'resources', 'config', 'settings'], acevo: ['console', 'settings'] }
const fivemOpen = () => $('#app').classList.contains('fivem')
function openFivem(id, kind = 'fivem') { closeFriends(); fvSel = id; fvKind = kind; if (!FV_TABS[kind].includes(fvTab)) fvTab = 'console'; $('#app').classList.add('fivem'); siteClose(); renderRail(); fvDraw() }
function closeFivem() { if (fivemOpen()) $('#app').classList.remove('fivem'), clearInterval(fvTimer), renderRail() }
// The app-wide "public address" way (Settings → Accounts), also offered on each server's Settings tab; saved on change.
const fvTunnel = async () => { const t = (await api.playitStatus()).tunnel
  return `<label class="setrow"><div><b>Public address via</b><small>Router (UPnP): your router opens the ports, friends join your own IP. Needs UPnP on in the router and your own public IP. For all servers</small></div>
    <select id="fvTunnel"><option value="upnp" ${t === 'upnp' ? 'selected' : ''}>Router (UPnP)</option><option value="auto" ${t !== 'upnp' ? 'selected' : ''}>playit.gg tunnel</option></select></label>` }
const fvHint = (icon, text) => `<div class="hint">${ic(icon)}<p>${text}</p></div>`
async function fvDraw() {
  const kind = fvKind, list = await K('List')()
  setHosted(kind, list)
  if (kind !== fvKind) return // switched server kind meanwhile
  if (!fivemOpen()) return
  if (!list.some(o => o.id === fvSel)) return closeFivem(), render() // deleted
  clearInterval(fvTimer)
  const s = await K('Status')(fvSel)
  $('#fvSideName').textContent = s.name
  $('#fvSideMeta').textContent = fvKind === 'acevo' ? `AC EVO · port ${s.port}` : `FiveM${s.game === 'enhanced' ? ' Enhanced' : ''} · ${s.txadmin ? 'txAdmin' : `port ${s.port}`}`
  $('#fvName').textContent = s.name
  $('#fvState').textContent = s.running ? s.ready ? 'Online' : 'Starting…' : 'Offline'
  $('#fvState').className = 'tag ' + (s.running ? s.ready ? 'ok' : 'upd' : '')
  $('#fvStart').innerHTML = s.running ? `${ic('x')} Stop` : `${ic('play')} Start`
  $('#fvStart').className = 'big ' + (s.running ? 'danger' : 'play')
  $('#fvRestart').disabled = !s.running
  $('#fvShare').disabled = !s.running || !!s.address
  $('#fvPanel').hidden = !s.txadmin; $('#fvPanel').disabled = !s.ready
  document.querySelectorAll('#fvTabs [data-fvtab]').forEach(b => (b.classList.toggle('on', b.dataset.fvtab === fvTab), b.hidden = !FV_TABS[fvKind].includes(b.dataset.fvtab)))
  $('#fvTabName').textContent = $('#fvTabs .on').textContent.trim()
  ;({ console: fvConsole, players: fvPlayers, resources: fvResources, config: fvConfig, settings: fvKind === 'acevo' ? aceSettings : fvSettings })[fvTab](s)
}
// Console lines come in bursts (hundreds a second while a server starts): appended once per frame, not per line. Adding to
// textContent per line re-laid out the whole log every time and froze the window.
let fvLogQ = []
const fvLogAdd = line => {
  if (fvLogQ.push(line) > 1) return
  requestAnimationFrame(() => {
    const v = $('#fvLog'), lines = fvLogQ; fvLogQ = []
    if (!v) return
    const stick = v.scrollTop + v.clientHeight >= v.scrollHeight - 30
    v.append(lines.join('\n') + '\n')
    if (v.childNodes.length > 400) v.textContent = v.textContent.split('\n').slice(-2001).join('\n') // keep the last 2000 lines
    if (stick) v.scrollTop = v.scrollHeight
  })
}
function fvConsole(s) {
  $('#fvBody').innerHTML = (s.address ? `<div class="banner"><div><b>${fvKind === 'acevo' ? 'Public address' : 'Friends join with F8 → <code>connect'} ${esc(s.address)}${fvKind === 'acevo' ? '' : '</code>'}</b>${fvKind === 'acevo' ? '<p>Friends find the server in the in-game server list.</p>' : ''}</div><button type="button" class="grow0" data-fvcopy="${esc(s.address)}">${ic('copy')} Copy</button></div>` : '')
    + (fvKind === 'acevo' && !s.installed ? `<div class="banner warn">${ic('alert')}<div><b>Install the AC EVO dedicated server</b><p>It's free with the game: Steam → Library → Tools → Assetto Corsa EVO Dedicated Server. Or pick its folder in Settings.</p></div><button type="button" class="grow0" id="aceInstall">Install in Steam</button></div>` : '')
    + (fvKind === 'fivem' && !s.txadmin && !s.hasLicense ? `<div class="banner warn">${ic('alert')}<div><b>Add your license key first</b><p>It's free: portal.cfx.re → Server keys. Paste it in Settings.</p></div><button type="button" class="grow0" data-fvtab="settings">Settings</button></div>` : '')
 + `<pre id="fvLog" class="console"></pre><div class="row" ${fvKind === 'fivem' ? '' : 'hidden'}><input id="fvCmd" placeholder="${s.running ? 'Console command, e.g. restart chat' : 'Start the server to send commands'}" autocomplete="off" ${s.running ? '' : 'disabled'}></div>`
  fvLogQ = []; $('#fvLog').textContent = s.log.join('\n') + '\n'; $('#fvLog').scrollTop = 1e9
}
async function fvPlayers(s) {
  if (!s.running) return $('#fvBody').innerHTML = fvHint('user', 'Start the server to see who is playing.')
  if (s.txadmin) return $('#fvBody').innerHTML = fvHint('user', 'This server is managed in txAdmin: players are there.')
  const draw = async () => {
    const ps = await api.fivemPlayers(fvSel).catch(() => [])
    if (fvTab !== 'players' || !fivemOpen()) return
    $('#fvBody').innerHTML = `<p class="muted small">${ps.length} of ${s.maxPlayers} players</p>` + (ps.map(p => `<div class="mod"><div class="noicon">${esc([...p.name || '?'][0])}</div>
      <div class="body"><div class="top"><b>${esc(p.name)}</b><span class="tag">ID ${p.id}</span><small>${p.ping} ms</small></div><p>${esc(p.ids.join(' · '))}</p></div>
      <div class="actions"><button type="button" class="danger" data-kick="${p.id}" data-name="${esc(p.name)}">${ic('x')} Kick</button></div></div>`).join('') || fvHint('user', 'Nobody is playing right now.'))
  }
  await draw(); fvTimer = setInterval(draw, 5000)
}
async function fvResources(s) {
  const rs = await api.fivemResources(fvSel)
  $('#fvBody').innerHTML = `<div class="row fvtools"><div class="search">${ic('search')}<input id="fvResQ" type="search" placeholder="Filter ${rs.length} resources" autocomplete="off"></div>
    <button type="button" class="grow0" id="fvAddRes" ${s.txadmin ? 'disabled' : ''}>${ic('plus')} Add resource (.zip)</button></div>`
    + (s.txadmin ? fvHint('package', 'This server is managed in txAdmin: resources are there.')
      : rs.length ? `<div class="setcard">${rs.map(r => `<label class="setrow" data-res-row="${esc(r.name.toLowerCase())}"><div><b>${esc(r.name)}</b><small>${esc(r.category.replace(/[[\]]/g, '') || 'resources')}</small></div>
        <span class="row grow0">${s.ready && r.on ? `<button type="button" class="icon" data-resrestart="${esc(r.name)}" title="Restart this resource">${ic('refresh')}</button>` : ''}<input type="checkbox" class="switch" data-res="${esc(r.name)}" ${r.on ? 'checked' : ''}></span></label>`).join('')}</div>`
      : fvHint('package', 'The standard resources (chat, spawn, map manager…) download on the first start. Add your own with Add resource.'))
}
// Config: every .cfg in the server folder as text. server.cfg is the app's own unless "Edit server.cfg yourself" is on.
let fvCfgFile = 'custom.cfg'
async function fvConfig(s) {
  if (s.txadmin) return $('#fvBody').innerHTML = fvHint('file', 'This server is managed in txAdmin: edit server.cfg there (CFG Editor).')
  const files = await api.fivemConfigs(fvSel)
  if (!files.some(f => f.name === fvCfgFile)) fvCfgFile = 'custom.cfg'
  const f = files.find(f => f.name === fvCfgFile), text = await api.fivemConfigRead(fvSel, fvCfgFile)
  $('#fvBody').innerHTML = `<div class="row fvtools"><select id="fvCfgFile" class="grow0">${files.map(x => `<option ${x.name === fvCfgFile ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><span></span>
      ${f.locked ? `<button type="button" class="grow0" id="fvCfgManual">${ic('pencil')} Edit server.cfg yourself</button>` : `${s.running ? `<button type="button" class="grow0" id="fvCfgRestart" title="Save, then restart the server so the change applies">${ic('refresh')} Save &amp; restart</button>` : ''}<button type="button" class="primary grow0" id="fvCfgSave">${ic('check')} Save</button>`}</div>
    <p class="muted small">${f.locked ? 'Written by Mod Manager from Settings on every start (keys hidden here). Put your own lines in custom.cfg, or edit it yourself.'
      : fvCfgFile === 'server.cfg' ? 'You edit this file: Settings (port, players, license…) no longer change it. Turn it off in Settings to go back.'
      : fvCfgFile === 'resources.cfg' ? 'Resources started on boot, in this order. Never rewritten: the Resources tab only adds or removes a resource\'s line.'
      : fvCfgFile === 'custom.cfg' ? 'Run at the end of server.cfg: your own convars, ensure lines, permissions (add_ace, add_principal).' : 'A config file in the server folder.'}${s.running ? ' Changes apply on the next restart.' : ''}</p>
    <textarea id="fvCfgText" spellcheck="false" rows="26" ${f.locked ? 'readonly' : ''}>${esc(text)}</textarea>`
}
// AC EVO settings: tracks and cars come from the installed server program's own lists.
async function aceSettings(s) {
  const c = await api.acevoCatalog(fvSel), row = (t, d, x) => `<label class="setrow"><div><b>${t}</b>${d ? `<small>${d}</small>` : ''}</div>${x}</label>`
  const sw = (n, on) => `<input type="checkbox" class="switch" name="${n}" ${on ? 'checked' : ''}>`, num = (n, lo, hi) => `<input name="${n}" type="number" class="num" min="${lo}" max="${hi}" value="${s[n]}">`
  const sel = (n, opts) => `<select name="${n}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(s[n]) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`
  const tracks = (s.mode === 'race' ? c.race : c.practice).map(e => [`${e.track}|${e.layout}|${e.event_name}`, `${e.track} ${e.layout} · ${(e.track_length / 1000).toFixed(2)} km · ${e.max_pit_slot || '?'} pits`])
  const want = new Set(s.cars), on = car => want.size ? want.has(car.name) : car.is_selected
  const human = v => v.toLowerCase().replace(/_/g, ' ').replace(/^./, x => x.toUpperCase())
  $('#fvBody').innerHTML = `<form id="fvForm" class="srvopts"><fieldset ${s.running ? 'disabled' : ''}>
    ${s.running ? '<p class="muted small">Stop the server to change its settings.</p>' : ''}
    <h4>Server</h4><div class="setcard">
      ${row('Name', 'Shown in Mod Manager', `<input name="name" value="${esc(s.name)}" maxlength="40">`)}
      ${row('Server name', 'Shown in the in-game server list', `<input name="hostname" value="${esc(s.hostname)}" maxlength="80">`)}
      ${row('Password', 'Empty: anyone can join', `<input name="password" value="${esc(s.password)}" maxlength="40" autocomplete="off">`)}
      ${row('Admin password', 'Log in as admin while driving. Stored encrypted', `<input name="adminPassword" type="password" placeholder="${s.hasAdmin ? 'Saved: type to replace' : 'Optional'}" autocomplete="off">`)}
      ${row('Ranked', 'Counts for driver ratings', sw('ranked', s.ranked))}
      ${row('Car setups allowed', 'Off: everyone drives the default setup', sw('tuning', s.tuning))}
      ${row('Max players', 'Capped by the track\'s pit boxes', num('maxPlayers', 1, 64))}
      ${row('Port', 'TCP and UDP. Each server needs its own', num('port', 1024, 65535))}
      ${row('HTTP port', 'For the server list', num('httpPort', 1024, 65535))}
      ${row('Public address on start', 'Opens the ports every time the server starts', sw('autoPublic', s.autoPublic))}
      ${await fvTunnel()}
      ${row('Server program', c.found ? esc(c.dir) : 'Not found: install it in Steam, or pick its folder', `<button type="button" class="grow0" id="acePickDir">${ic('folder')} Pick folder</button>`)}
    </div>
    <h4>Event</h4><div class="setcard">
      ${row('Mode', 'Race weekend: practice, qualifying, warmup and race', sel('mode', [['practice', 'Practice'], ['race', 'Race weekend']]))}
      ${row('Track', c.found ? 'Save after changing Mode to see its tracks' : 'Install the server program to see tracks', sel('track', [['', 'Pick a track'], ...tracks]))}
      ${row('Weather', '', sel('weather', ['CLEAR', 'SCATTERED_CLOUDS', 'BROKEN_CLOUDS', 'OVERCAST', 'DRIZZLE', 'RAIN', 'HEAVY_RAIN', 'DAMP'].map(w => [w, human(w)])))}
      ${row('Changing weather', '', sw('dynamicWeather', s.dynamicWeather))}
      ${row('Track grip at start', '', sel('grip', [['GREEN', 'Green'], ['FAST', 'Fast'], ['OPTIMUM', 'Optimum']]))}
      ${row('Start time', 'Hour of the day', num('hour', 0, 23))}
      ${row('Time speed', '', sel('timeSpeed', [1, 2, 4, 8, 16, 32, 64, 128].map(x => [x, `${x}×`])))}
      ${row('Repeat the event', 'Starts over when it ends', sw('cycle', s.cycle))}
      ${row('Restart after a crash', 'At most 3 times in 10 minutes', sw('autoRestart', s.autoRestart))}
    </div>
    <h4>Sessions (minutes)</h4><div class="setcard">
      ${row('Practice', s.mode === 'race' ? '0 = none' : '', num('practiceMin', 0, 600))}
      ${s.mode === 'race' ? `${row('Qualifying', '0 = none', num('qualifyMin', 0, 120))}${row('Warmup', '0 = none', num('warmupMin', 0, 30))}
        ${row('Race', '', num('raceMin', 1, 600))}${row('Race by laps', '0 = race by time above', num('raceLaps', 0, 200))}` : ''}
    </div>
    <h4>Cars</h4>${c.cars.length ? `<div class="row"><button type="button" class="grow0" data-acecars="all">All</button><button type="button" class="grow0" data-acecars="none">None</button></div>
      <div class="setcard">${c.cars.map(car => `<label class="setrow"><div><b>${esc(car.display_name || car.name)}</b></div><input type="checkbox" class="switch" name="car" value="${esc(car.name)}" ${on(car) ? 'checked' : ''}></label>`).join('')}</div>`
      : '<p class="muted small">Install the server program to pick cars.</p>'}
    <div class="row fvsave"><button type="submit" class="primary grow0">${ic('check')} Save</button><span></span><button type="button" class="danger grow0" id="fvDelete">${ic('trash')} Delete server</button></div>
  </fieldset></form>`
  $('#fvForm').onsubmit = async e => {
    e.preventDefault()
    const f = e.target.elements, v = {}
    for (const k of ['name', 'hostname', 'password', 'maxPlayers', 'port', 'httpPort', 'mode', 'track', 'weather', 'grip', 'hour', 'timeSpeed', 'practiceMin', 'qualifyMin', 'warmupMin', 'raceMin', 'raceLaps']) if (f[k]) v[k] = f[k].value
    for (const k of ['ranked', 'tuning', 'autoPublic', 'dynamicWeather', 'cycle', 'autoRestart']) v[k] = f[k].checked
    if (f.adminPassword.value) v.adminPassword = f.adminPassword.value
    if (c.cars.length) v.cars = [...e.target.querySelectorAll('[name=car]:checked')].map(x => x.value)
    if (await run(() => api.acevoUpdate(fvSel, v))) toast('Saved'), fvDraw()
  }
}
async function fvSettings(s) {
  const builds = await api.fivemBuilds(s.game), row = (t, d, c) => `<label class="setrow"><div><b>${t}</b>${d ? `<small>${d}</small>` : ''}</div>${c}</label>`
  const sw = (n, on) => `<input type="checkbox" class="switch" name="${n}" ${on ? 'checked' : ''}>`
  $('#fvBody').innerHTML = `<form id="fvForm" class="srvopts"><fieldset ${s.running ? 'disabled' : ''}>
    ${s.running ? '<p class="muted small">Stop the server to change its settings.</p>' : ''}
    <h4>Server</h4><div class="setcard">
      ${row('Name', 'Shown in Mod Manager', `<input name="name" value="${esc(s.name)}" maxlength="40">`)}
      ${row('Server name', 'Shown in the FiveM server list', `<input name="hostname" value="${esc(s.hostname)}" maxlength="120">`)}
      ${row('Description', '', `<input name="desc" value="${esc(s.desc)}" maxlength="200">`)}
      ${row('Tags', 'Comma separated, e.g. roleplay, drift', `<input name="tags" value="${esc(s.tags)}" maxlength="200">`)}
      ${row('Steam Web API key', `Lets players use Steam identifiers (many frameworks need it). Free at <a data-href="https://steamcommunity.com/dev/apikey">steamcommunity.com</a>. Stored encrypted`, `<input name="steamKey" type="password" placeholder="${s.hasSteamKey ? 'Saved: type to replace' : 'Optional'}" autocomplete="off">`)}
      ${row('License key', `Free at <a data-href="https://portal.cfx.re/servers/registration-keys">portal.cfx.re</a>. Stored encrypted on this PC`, `<input name="license" type="password" placeholder="${s.hasLicense ? 'Saved: type to replace' : 'cfxk_…'}" autocomplete="off">`)}
    </div>
    <h4>Players and network</h4><div class="setcard">
      ${row('Max players', 'Up to 48 without OneSync, 2048 with it', `<input name="maxPlayers" type="number" class="num" min="1" max="2048" value="${s.maxPlayers}">`)}
      ${row('Port', 'TCP and UDP. Each server needs its own', `<input name="port" type="number" class="num" min="1024" max="65535" value="${s.port}">`)}
      ${row('OneSync', 'Server-side game state: needed for more than 48 players and most frameworks', sw('onesync', s.onesync))}
      ${row('Hide player IPs', 'Players can\'t see each other\'s IP addresses', sw('hideIps', s.hideIps))}
      ${row('Allow ScriptHook mods', 'Players may join with single-player ScriptHook mods (cheating risk)', sw('scriptHook', s.scriptHook))}
      ${row('Hide from the server list', 'Friends still join with connect &lt;address&gt;', sw('private', s.private))}
      ${row('Public address on start', 'Gets the public address every time the server starts, no button press', sw('autoPublic', s.autoPublic))}
      ${await fvTunnel()}
    </div>
    <h4>Game</h4><div class="setcard">
      ${row('Template', s.fresh ? 'What the server starts with, like txAdmin. Qbox: roleplay framework with jobs, inventory, phone (turns on MySQL, first start takes a few minutes). Custom: any txAdmin recipe link' : 'Set up on the first start. Make a new server for another template', `<select name="template" ${s.fresh ? '' : 'disabled'}>${[['default', 'Default (CFX)'], ['qbox', 'Qbox'], ['custom', 'Custom recipe']].map(([v, t]) => `<option value="${v}" ${v === (s.template || 'default') ? 'selected' : ''}>${t}</option>`).join('')}</select>`)}
      ${s.template === 'custom' || s.fresh ? row('Recipe link', 'For Custom: a txAdmin recipe .yaml, e.g. raw.githubusercontent.com/…/recipe.yaml', `<input name="recipeUrl" value="${esc(s.recipeUrl || '')}" placeholder="https://…yaml" ${s.fresh ? '' : 'disabled'}>`) : ''}
      ${row('GTA 5 version', 'Players need the same one. Enhanced: FiveM for GTA V Enhanced, always OneSync', `<select name="game">${[['legacy', 'Legacy'], ['enhanced', 'Enhanced']].map(([v, t]) => `<option value="${v}" ${v === (s.game || 'legacy') ? 'selected' : ''}>${t}</option>`).join('')}</select>`)}
      ${row('Game build', s.game === 'enhanced' ? 'Enhanced always runs the newest build; Base game turns off all DLC' : 'Newer builds unlock newer GTA DLC cars and maps; players download it on join', `<select name="gameBuild">${builds.map(b => `<option value="${b}" ${b === s.gameBuild ? 'selected' : ''}>${b === '1' && s.game === 'enhanced' ? 'Base game (no DLC)' : b || 'Default'}</option>`).join('')}</select>`)}
      ${row('Edit server.cfg yourself', 'Off: Mod Manager writes server.cfg from these settings on every start. On: you edit it in Config and these settings stop changing it', sw('manualCfg', s.manualCfg))}
      ${row('Restart after a crash', 'At most 3 times in 10 minutes', sw('autoRestart', s.autoRestart))}
      ${row('Manage with txAdmin', 'FiveM\'s web panel with recipes (QBCore, ESX), bans and admins. Settings and resources here are then not used', sw('txadmin', s.txadmin))}
    </div>
    <h4>Database</h4><div class="setcard">
      ${row('MySQL database', 'Needed by ESX, QBCore and most frameworks. Downloads MariaDB (MySQL-compatible, about 90 MB) and oxmysql, and starts with the server. Only this PC can reach it', sw('db', s.db))}
    </div>
    <div class="row fvsave"><button type="submit" class="primary grow0">${ic('check')} Save</button><span></span><button type="button" class="danger grow0" id="fvDelete">${ic('trash')} Delete server</button></div>
  </fieldset>
    ${s.db && s.dbPort ? `<div class="setcard">${row('Database login', `127.0.0.1:${s.dbPort} · user root · database fivem. For txAdmin's setup or a database tool like HeidiSQL`, `<button type="button" class="grow0" data-fvdb>${ic('copy')} Copy login</button>`)}</div>` : ''}
  </form>`
  $('#fvForm').onsubmit = async e => {
    e.preventDefault()
    const f = e.target.elements, v = { game: f.game.value, gameBuild: f.gameBuild.value }
    for (const k of ['name', 'hostname', 'desc', 'tags', 'maxPlayers', 'port']) v[k] = f[k].value
    for (const k of ['onesync', 'private', 'autoRestart', 'autoPublic', 'txadmin', 'db', 'hideIps', 'scriptHook', 'manualCfg']) v[k] = f[k].checked
    if (f.license.value.trim()) v.license = f.license.value
    if (f.steamKey.value.trim()) v.steamKey = f.steamKey.value
    if (s.fresh) v.template = f.template.value, v.recipeUrl = f.recipeUrl.value.trim()
    if (await run(() => api.fivemUpdate(fvSel, v))) toast('Saved'), fvDraw()
  }
}
$('#fvStart').onclick = async () => { $('#fvStart').disabled = true; const on = $('#fvStart').classList.contains('danger'); await run(() => on ? K('Stop')(fvSel) : K('Start')(fvSel)); $('#fvStart').disabled = false; fvDraw() }
$('#fvRestart').onclick = () => run(() => K('Restart')(fvSel))
$('#fvShare').onclick = async () => { $('#fvShare').disabled = true; await run(() => K('Share')(fvSel)); fvTab = 'console'; fvDraw() }
$('#fvPanel').onclick = () => api.fivemPanel()
$('#fvFolder').onclick = () => fvSel && K('Folder')(fvSel)
$('#fivemPage').addEventListener('click', async e => {
  const t = e.target.closest('button, input.switch'); if (!t) return
  if (t.dataset.fvtab) return fvTab = t.dataset.fvtab, fvDraw()
  if ('fvdb' in t.dataset) { e.preventDefault(); const d = await run(() => api.fivemDbInfo(fvSel)); if (d) navigator.clipboard.writeText(`Host: ${d.host}\nPort: ${d.port}\nUser: ${d.user}\nPassword: ${d.password}\nDatabase: ${d.database}`).then(() => toast('Database login copied')); return }
  if (t.dataset.fvcopy) return navigator.clipboard.writeText(t.dataset.fvcopy).then(() => toast('Copied — send it to your friends'))
  if (t.dataset.kick) { const r = await ask(`Kick ${t.dataset.name}? Reason:`, 'Kicked by the host'); if (r !== null) api.fivemKick(fvSel, t.dataset.kick, r), toast(`${t.dataset.name} kicked`) }
  if (t.dataset.resrestart) return e.preventDefault(), api.fivemRestartResource(fvSel, t.dataset.resrestart), toast(`Restarting ${t.dataset.resrestart}`)
  if (t.dataset.res) return run(() => api.fivemSetResource(fvSel, t.dataset.res, t.checked))
  if (t.id === 'fvCfgRestart') { if (await run(() => api.fivemConfigSave(fvSel, fvCfgFile, $('#fvCfgText').value)) && await run(() => api.fivemRestart(fvSel))) toast('Saved, restarting'); return }
  if (t.id === 'fvCfgSave') { if (await run(() => api.fivemConfigSave(fvSel, fvCfgFile, $('#fvCfgText').value))) toast(`${fvCfgFile} saved`); return }
  if (t.id === 'fvCfgManual') { if (await run(() => api.fivemUpdate(fvSel, { manualCfg: true }))) toast('server.cfg is yours to edit now'), fvDraw(); return }
  if (t.id === 'fvAddRes') { const f = await api.openFile(['zip', '7z', 'rar']); if (!f) return; const added = await run(() => api.fivemAddResource(fvSel, f)); if (added) toast(`Added ${added.join(', ')}`), fvDraw() }
  if (t.id === 'aceInstall') return api.acevoInstall()
  if (t.id === 'acePickDir') { const d = await api.pickFolder(); if (d && await run(() => api.acevoUpdate(fvSel, { serverDir: d }))) toast('Server folder set'), fvDraw(); return }
  if (t.dataset.acecars !== undefined) { document.querySelectorAll('#fvBody [name=car]').forEach(c => c.checked = t.dataset.acecars === 'all'); return }
  if (t.id === 'fvDelete') {
    if (!await sure(`Delete "${$('#fvName').textContent}"?\n\n${fvKind === 'acevo' ? 'Its settings are deleted for good (the server program stays in Steam).' : 'Its resources, settings, MySQL database and txAdmin data are deleted for good.'}`)) return
    if (await run(() => K('Remove')(fvSel))) fvSel = null, toast('Server deleted'), fvDraw()
  }
})
$('#fivemPage').addEventListener('input', e => {
  if (e.target.id === 'fvTunnel') return run(() => api.saveSettings({ tunnel: e.target.value })).then(r => r && toast(e.target.value === 'upnp' ? 'Public address: your router (UPnP)' : 'Public address: playit.gg'))
  if (e.target.id === 'fvCfgFile') return fvCfgFile = e.target.value, fvDraw()
  if (e.target.id === 'fvResQ') { const q = e.target.value.toLowerCase(); document.querySelectorAll('[data-res-row]').forEach(r => r.hidden = !r.dataset.resRow.includes(q)) }
})
$('#fivemPage').addEventListener('keydown', e => { if (e.target.id === 'fvCfgText' && (e.ctrlKey || e.metaKey) && e.key === 's') return e.preventDefault(), $('#fvCfgSave')?.click(); if (e.target.id === 'fvCmd' && e.key === 'Enter' && e.target.value.trim()) api.fivemCmd(fvSel, e.target.value), e.target.value = '' })
function renderRail() {
  if (railDrag) return
  const groups = [...new Set(profiles.map(p => p.group || ''))].sort()
  $('#rail').innerHTML = `<button class="pfp friends ${$('#app').classList.contains('friends') ? 'on' : ''}" id="friendsBtn" data-tip="Friends">${ic('user')}${rbadge('friends', social.invites.length + (social.requests?.length || 0))}</button><div class="sep"></div>`
    + groups.map(g => (g ? `<div class="sep"></div><div class="rail-group" title="${esc(g)}">${esc(g)}</div>` : '')
    + profiles.filter(p => (p.group || '') === g).map(p => `<button class="pfp ${p.id === cur?.id ? 'on' : ''} ${running.has(p.id) ? 'playing' : ''} ${p.shared ? 'shared' : ''} ${srvState[p.id]?.online ? 'srvon' : ''}" data-id="${p.id}" data-tip="${esc(p.name)}${p.shared ? ' · shared group' : ''}${srvState[p.id] ? ` · server ${srvState[p.id].online ? `online (${srvState[p.id].players.length} playing)` : 'starting'}` : ''}">${avatar(p)}${rbadge(p.id, Object.keys(updates[p.id] || {}).length)}</button>`).join('')).join('')
    + (profiles.length ? '<div class="sep"></div>' : '')
    + hosted.map(h => `<button class="pfp hosted ${h.running ? 'srvon' : ''} ${fivemOpen() && h.kind === fvKind && h.id === fvSel ? 'on' : ''}" data-srv="${h.kind}:${h.id}"
        data-tip="${esc(h.name)} · ${SERVER_KINDS.find(k => k.id === h.kind)?.name} server${h.running ? h.ready ? ' · online' : ' · starting' : ''}">${esc((h.name.trim().split(/\s+/).length > 1 ? h.name.trim().split(/\s+/).map(w => [...w][0]).join('') : h.name).slice(0, 2).toUpperCase())}</button>`).join('')
    + (hosted.length ? '<div class="sep"></div>' : '')
    + `<button class="pfp add" id="add" data-tip="New profile or server">${ic('plus')}</button>`
    + `<button class="pfp gear" id="settings" data-tip="${setupLeft ? 'Finish setup' : 'Settings'}">${ic('gear')}${rbadge('setup', setupLeft)}</button>`
}
function renderMain() {
  siteClose() // switching tab, profile or source leaves the embedded site
  $('#steamImport').style.display = ['steam', 'terraria'].includes(cur.type) ? '' : 'none'
  const mc = cur.type === 'modrinth'
  document.body.classList.toggle('mc', mc)
  document.body.classList.toggle('steamgame', cur.type === 'steam') // Steam keeps the mods: no target folder, no Deploy
  document.body.classList.toggle('deadlock', isDeadlock(cur))
  document.body.classList.toggle('hascfg', ['modrinth', 'thunderstore', 'terraria'].includes(cur.type)) // games whose config folder the app knows
  document.body.classList.toggle('mc-banner', mc && !cur.banner)
  document.body.classList.toggle('mr', mc && curSrc() === 'modrinth' && !['following'].includes($('#kind').value))
  $('#kind option[value=following]').hidden = curSrc() !== 'modrinth'
  if (tab === 'heroes' && !isDeadlock(cur)) tab = 'browse'
  if (!mc && !['browse', 'installed', 'heroes', 'share', 'options', ...(cur.type === 'steam' ? ['collections'] : []), ...(document.body.classList.contains('hascfg') ? ['configs'] : [])].includes(tab)) tab = 'browse'
  playButton()
  $('#banner').style.backgroundImage = cur.banner ? `url("${encodeURI(cur.banner)}")` : ''
  $('#pname').textContent = cur.name
  $('#pmeta').textContent = meta(cur)
  $('#target').textContent = cur.target || 'Not set'
  $('#target').title = cur.target || ''
  $('#target').classList.toggle('unset', !cur.target)
  const hz = cur.mc?.loader === 'horizon' // Horizon loads no Java mods: Browse offers resource packs and shaders
  $('#kind option[value=mod]').hidden = hz
  $('#kind option[value=modpack]').hidden = hz || curSrc() === 'curseforge'
  if ($('#kind option:checked').hidden) $('#kind').value = hz ? 'resourcepack' : 'mod'
  for (const s of ['#kind', '#env', '#sort']) $(s).style.display = curSrc() === 'github' ? 'none' : '' // marketplace: one short list, no filters
  $('#wsBrowse').hidden = !SITE_OF[curSrc()]
  $('#wsBrowse').lastChild.textContent = ` Browse ${{ steam: 'Workshop', curseforge: 'CurseForge', modrinth: 'Modrinth' }[SITE_OF[curSrc()]] || ''}`
  $('#q').placeholder = `Search ${SRC[curSrc()]}`
  updateBadges()
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab))
  $('main').className = tab
  $('#title').textContent = TITLES[tab][0]
  $('main .hd use').setAttribute('href', '#i-' + TITLES[tab][1])
  // Old rows go first: restarting the entrance animation forces a layout, and laying out 1500 old rows cost ~150 ms.
  const list = $('#list'); list.replaceChildren(); list.classList.remove('enter'); void list.offsetWidth; list.classList.add('enter')
  // Tabs that load something show the same placeholder rows until it arrives (a sync tab replaces it before any paint).
  if (!['browse', 'installed'].includes(tab)) list.innerHTML = '<div class="skel"></div>'.repeat(4)
  ;({ heroes: showHeroes, browse: search, installed: showInstalled, share: showShare, collections: showCollections, configs: showConfigs, worlds: showWorlds, logs: showLogs, server: showServer, options: showOptions })[tab]()
  remember()

}

function updateBadges() {
  srvBadge()
  const n = Object.keys(updates[cur.id] || {}).length
  $('#count').textContent = n || cur.mods.length || ''
  $('#count').classList.toggle('upd', !!n)
  $('#updAll').hidden = !n
  $('#updAll').lastChild.textContent = ` Update all (${n})`
}

// { depId: [names of mods that need it] } in one pass (per-row filtering was O(n²) on big packs).
const neededBy = () => { const o = {}; for (const x of cur.mods) for (const d of x.deps || []) (o[d] ||= []).push(x.name); return o }
const installedBtn = `<span class="a">${ic('check')} Installed</span><span class="b">${ic('trash')} Remove</span>`
// Deadlock Browse is a grid of large screenshots (thumb); other lists keep the small icon.
const card = (m, src, installed) => `<div class="mod" data-id="${esc(m.id)}" data-src="${src}">
  ${m.icon ? `<img src="${esc(m.thumb && isDeadlock(cur) ? m.thumb : m.icon)}" alt="" loading="lazy" decoding="async">` : `<div class="noicon">${esc([...m.title || '?'][0])}</div>`}
  <div class="body"><div class="top"><b>${esc(m.title)}</b>${m.author ? `<small>by ${esc(m.author)}</small>` : ''}
  ${m.downloads != null ? `<small>${ic('download', 'i sm')} ${fmt(m.downloads)}</small>` : ''}${m.likes ? `<small class="stat">${ic('heart', 'i sm')} ${fmt(m.likes)}</small>` : ''}${m.views ? `<small class="stat">${ic('eye', 'i sm')} ${fmt(m.views)}</small>` : ''}${m.date ? `<small class="stat" title="Last updated">${ago(m.date * 1000)}</small>` : ''}${(m.tags || []).slice(0, 3).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div><p>${esc(m.desc)}</p></div>
  <div class="actions">
    <button class="icon fav ${isFav(src, m.id) ? 'on' : ''}" data-act="fav" title="Favorite">${ic('star')}</button>
    <button class="icon" data-act="link" title="Open mod page">${ic('external')}</button>
    <button class="act ${installed ? 'done' : ''}" data-act="toggle">${installed ? installedBtn : `${ic('download')} Install`}</button>
  </div></div>`

// Steam games: Steam's download state per subscribed mod (see steamState in core.js), refreshed while Installed is open.
const steamStates = {}
const mb = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.max(0.1, n / 1e6).toFixed(1) + ' MB'
const steamTag = m => { const s = steamStates[cur.id]?.[m.id]; if (!s) return ''
  return s.state === 'ready' ? `<span class="tag" title="Downloaded by Steam">${ic('check', 'i sm')} Ready${m.size ? ` · ${mb(m.size)}` : ''}</span>`
    : s.state === 'downloading' ? `<span class="tag upd">Steam downloading${s.total ? ` ${Math.min(99, Math.round(s.got / s.total * 100))}%` : ''} · ${mb(s.got)}</span>`
    : '<span class="tag upd" title="Steam has not started this download yet. Keep Steam open; some games download only when started.">Waiting for Steam</span>' }
let steamPoll
async function steamWatch() {
  clearTimeout(steamPoll); const id = cur.id; if (cur.type !== 'steam') return
  const s = await api.steamState(id).catch(() => null); if (!s || cur?.id !== id || tab !== 'installed') return
  const changed = JSON.stringify(s) !== JSON.stringify(steamStates[id]); steamStates[id] = s
  if (changed) showInstalled(true)
  if (Object.values(s).some(x => x.state !== 'ready')) steamPoll = setTimeout(steamWatch, 3000)
}
const row = (m, needs) => {
  const up = updates[cur.id]?.[m.id], src = srcOf(m)
  const parents = needs[m.id] || []
  return `<div class="mod ${m.disabled ? 'off' : ''} ${selected.has(m.id) ? 'sel' : ''}" ${instSort === 'order' ? 'draggable="true"' : ''} data-id="${esc(m.id)}" data-src="${src}">
  <input type="checkbox" class="pick" data-act="select" ${selected.has(m.id) ? 'checked' : ''} title="Select">
  ${m.icon ? `<img src="${esc(m.icon)}" alt="" loading="lazy" decoding="async">` : `<div class="noicon">${esc([...m.name || '?'][0])}</div>`}
  <div class="body"><div class="top"><b>${esc(m.name)}</b><span class="tag">${esc(m.version)}</span>
  ${src === 'local' ? '<span class="tag">Local file</span>' : cur.type === 'modrinth' ? `<span class="tag src ${src}">${SRC[src]}</span>` : ''}${m.pack ? '<span class="tag pack">Modpack</span>' : ''}
  ${up ? `<span class="tag upd">→ ${esc(up.version ?? up)}</span>` : ''}${steamTag(m)}${m.pinned ? `<span class="tag">${ic('key', 'i sm')} Pinned</span>` : ''}${((by) => by && social.me && by !== social.me ? `<span class="tag" title="Last changed by ${esc(by)}">${ic('user', 'i sm')} ${esc(by)}</span>` : '')(cur.shared?.state?.mods?.[m.id]?.by)}</div>
  <p>${m.note ? `📝 ${esc(m.note)} · ` : ''}${parents.length ? `<span data-why>Needed by ${esc(parents.join(', '))}</span> · ` : m.deps?.length ? `Uses ${m.deps.length} dependenc${m.deps.length === 1 ? 'y' : 'ies'} · ` : ''}${m.steam ? (m.size ? gb(m.size) : 'Steam Workshop') : `${m.files.length} file${m.files.length === 1 ? '' : 's'}`}</p></div>
  <div class="actions">
    ${up ? `<button class="icon" data-act="changes" title="What's new">${ic('file')}</button><button class="upd" data-act="update">${ic('up')} Update</button>` : ''}
    ${m.pack ? `<button class="icon" data-act="split" title="Show the mods in this pack separately">${ic('package')}</button>` : ''}
    ${m.pack && src !== 'local' ? `<button class="icon" data-act="unlink" title="Unlink from modpack (stop pack updates)">${ic('x')}</button>` : ''}
    ${src === 'local' ? '' : `<button class="icon" data-act="link" title="Open mod page">${ic('external')}</button>`}
    <button class="icon ${m.pinned ? 'on' : ''}" data-act="pin" title="${m.pinned ? 'Unpin (allow updates)' : 'Pin this version (skip updates)'}">${ic('key')}</button>
    <button class="icon" data-act="note" title="Note">${ic('pencil')}</button>
    <button class="icon" data-act="remove" title="Remove">${ic('trash')}</button>
    <input type="checkbox" class="switch" data-act="enable" title="Enabled" ${m.disabled ? '' : 'checked'}>
  </div></div>`
}

// Deadlock (GameBanana): the Heroes tab. Every hero with your mods for them; a hero opens those mods and a link to find more.
const isDeadlock = p => p?.type === 'gamebanana' && String(p.game) === '20948'
let heroSel = null
async function showHeroes() {
  const id = cur.id
  const [f, p] = await Promise.all([api.filters(id, 'gamebanana').catch(() => ({})), run(() => api.modCats(id))])
  if (cur?.id !== id || tab !== 'heroes') return
  if (p) setProfile(p)
  const heroes = f.categories || [], of = h => cur.mods.filter(m => m.cat?.id === h.id), h = heroes.find(x => x.id === heroSel)
  if (!h) {
    heroSel = null
    const other = cur.mods.filter(m => !heroes.some(x => x.id === m.cat?.id)).length
    $('#list').innerHTML = (heroes.length ? `<div class="hgrid">${heroes.map(x => { const ms = of(x), on = ms.find(m => !m.disabled)
      return `<button class="htile ${ms.length ? 'has' : ''}" data-hero="${esc(x.id)}">${x.icon ? `<img src="${esc(x.icon)}" alt="">` : ''}<b>${esc(x.name)}</b>
        <small>${on ? esc(on.name) : ms.length ? 'All off' : 'No mods'}</small>${ms.length ? `<em>${ms.length}</em>` : ''}</button>` }).join('')}</div>
      ${other ? `<p class="muted small center">${other} other mod${other > 1 ? 's' : ''} (HUD, maps, sounds…) are in Installed.</p>` : ''}`
      : `<div class="hint">${ic('alert')}Couldn't load the heroes from GameBanana.</div>`)
    return
  }
  const ms = of(h)
  $('#list').innerHTML = `<div class="hhead"><button class="icon" data-hero="" title="All heroes">${ic('x')}</button>${h.icon ? `<img src="${esc(h.icon)}" alt="">` : ''}<h3>${esc(h.name)}</h3>
    <span class="muted small">${ms.length ? 'One skin at a time: turning one on turns the others off.' : 'No mods for this hero yet.'}</span>
    <button class="primary" data-herofind="${esc(h.id)}">${ic('search')} Find ${esc(h.name)} mods</button></div>` + ms.map(m => row(m, neededBy())).join('')
}
$('#list').addEventListener('click', e => {
  const b = e.target.closest('[data-hero]'); if (b) return heroSel = b.dataset.hero || null, showHeroes()
  const f = e.target.closest('[data-herofind]'); if (f) { chips.clear(); chips.add(f.dataset.herofind); $('#section').value = ''; $('#q').value = ''; tab = 'browse'; render() }
})

// Search results are cached for 3 minutes and the next page is prefetched, so paging and tab switches are instant.
const searchCache = new Map()
const searchArgs = (pg = page) => [cur.id, curSrc(), $('#q').value, pg, { kind: $('#kind').value, sort: $('#sort').value, categories: [...chips], section: $('#section').value, env: $('#env').value }]
// Results older than 3 min are still shown at once (no wait when switching back to Browse) while fresh ones load quietly
// for next time.
function cachedSearch(args) {
  const key = JSON.stringify(args), hit = searchCache.get(key)
  if (hit && (!hit.ok || hit.refreshing || Date.now() - hit.t < 180e3)) return hit.p // fresh, loading, or being refreshed
  const e = { t: Date.now(), p: api.search(...args) }
  e.p.then(() => { e.ok = true; searchCache.set(key, e) }, () => { if (hit) hit.refreshing = false; else if (searchCache.get(key) === e) searchCache.delete(key) })
  if (hit) return hit.refreshing = true, hit.p // stale: the old results now, the new ones replace them when they arrive
  searchCache.set(key, e)
  if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value)
  return e.p
}
// Which site view a Browse source opens (the real website inside the app).
const SITE_OF = { workshop: 'steam', curseforge: 'curseforge', modrinth: 'modrinth' }
async function search(keepPage) {
  const id = cur.id, src = curSrc()
  // CurseForge without an API key: its website instead (downloads there are added to the profile).
  if (src === 'curseforge' && !favMode && !(await api.getSettings()).curseforgeKey) {
    $('#list').innerHTML = `<div class="hint">${ic('search')}<p>CurseForge search needs an API key, so the website opened instead.</p>
      <div class="row"><button class="primary grow0" id="cfSite">${ic('compass')} Browse CurseForge</button><button class="grow0" data-key>${ic('key')} Add API key</button></div></div>`
    if (!$('#site').classList.contains('on')) openSite('curseforge')
    return
  }
  if (!keepPage) page = 1
  const args = searchArgs(), key = JSON.stringify(args)
  if (!searchCache.has(key)) $('#list').innerHTML = '<div class="skel"></div>'.repeat(6)
  loadFilters()
  const res = favMode ? { pages: 1, items: favList() } : await run(() => cachedSearch(args))
  if (cur?.id !== id || tab !== 'browse' || JSON.stringify(searchArgs()) !== key) return
  if (res && page < res.pages) (window.requestIdleCallback || setTimeout)(() => cachedSearch(searchArgs(page + 1)).catch(() => {}))
  if (!res) return $('#list').innerHTML = `<div class="hint">${ic('alert')}Couldn't load mods.</div>`
  const have = new Set(cur.mods.map(m => m.id))
  pages = Math.max(1, res.pages || 1)
  $('#list').innerHTML = (res.items.map(m => card(m, src, have.has(m.id))).join('') || `<div class="hint">${ic('search')}No mods found.</div>`) + pager()
  $('#list').scrollTop = 0
}
// Page numbers: first, last, and two around the current page.
function pager() {
  if (pages < 2) return ''
  const nums = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b)
  const btn = (n, label = n, cls = '') => `<button data-page="${n}" class="${cls}" ${n < 1 || n > pages ? 'disabled' : ''}>${label}</button>`
  return `<nav class="pager">${btn(page - 1, '‹')}${nums.map((n, i) => (n - (nums[i - 1] || n) > 1 ? '<span>…</span>' : '') + btn(n, n, n === page ? 'on' : '')).join('')}${btn(page + 1, '›')}
    <input id="jump" type="number" min="1" max="${pages}" placeholder="Page" title="Jump to page (1–${pages})"></nav>`
}
async function loadFilters() {
  const src = curSrc(), kind = $('#kind').value, key = `${cur.id}:${src}:${kind}`
  const f = filterCache[key] ??= await api.filters(cur.id, src, kind).catch(() => ({}))
  if (curSrc() !== src) return
  chipSingle = !!f.single
  $('#chips').innerHTML = (f.categories || []).map(c => `<button class="chip ${chips.has(c.id) ? 'on' : ''}" data-chip="${esc(c.id)}">${c.icon ? `<img src="${esc(c.icon)}" alt="">` : ''}${esc(c.name.replace(/-/g, ' '))}</button>`).join('')
  if ((f.categories || []).length > 12) $('#chips').insertAdjacentHTML('beforeend', `<button class="chip more" data-more>${$('#chips').classList.contains('open') ? 'Less' : 'More…'}</button>`)
  $('#chips').hidden = !f.categories?.length
  const sec = $('#section'), v = sec.value
  sec.innerHTML = '<option value="">All sections</option>' + (f.sections || []).map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')
  sec.value = v; sec.hidden = !f.sections?.length
}

// Steam games: the Installed list follows your Steam subscriptions (checked when opened, at most every 30 s).
const steamSynced = {}
function steamRefresh() {
  const id = cur.id; if (cur.type !== 'steam' || Date.now() - (steamSynced[id] || 0) < 30e3) return
  steamSynced[id] = Date.now()
  api.steamSync(id).then(r => { if (!r || !(r.added.length || r.removed.length)) return; setProfile(r.profile); if (cur?.id === id && tab === 'installed') showInstalled() }, () => {})
}
function showInstalled(fromWatch) {
  steamRefresh(); if (!fromWatch) steamWatch()
  if (instFor !== cur.id) instFind = '', instShow = 'all', instFor = cur.id
  allOffLabel()
  const needs = neededBy()
  const ids = new Set(cur.mods.map(m => m.id)); selected = new Set([...selected].filter(id => ids.has(id)))
  const mods = sortedMods()
  const bar = cur.mods.length > 3 ? `<div class="ifilter"><input type="checkbox" class="pick" id="selAll" title="Select all shown"><div class="search">${ic('search')}<input id="ifind" type="search" placeholder="Filter ${cur.mods.length} mods" value="${esc(instFind)}" autocomplete="off"></div>
    <select id="ishow">${[['all', 'All'], ['on', 'Enabled'], ['off', 'Disabled'], ['upd', 'Has update']].map(([v, l]) => `<option value="${v}" ${instShow === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <select id="isort" title="Sort (only the view; drag mods in Load order to change which one wins)">${[['order', 'Load order'], ['name', 'Name'], ['new', 'Newest first'], ['upd', 'Updates first'], ['off', 'Disabled last']].map(([v, l]) => `<option value="${v}" ${instSort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''
  // Big lists: one screenful first, the rest right after the first paint (1500 rows took ~350 ms before anything showed).
  const FIRST = 60, token = instToken = {}
  $('#list').innerHTML = '<div id="banners"></div>' + bar + '<div id="bulk"></div>' + (mods.slice(0, FIRST).map(m => row(m, needs)).join('')
    || `<div class="hint">${ic('package')}<b>No mods yet</b><span>Find some in Browse.</span></div>`)
  if (mods.length > FIRST) requestAnimationFrame(() => setTimeout(() => {
    if (instToken !== token || tab !== 'installed') return
    $('#list').insertAdjacentHTML('beforeend', mods.slice(FIRST).map(m => row(m, needs)).join('')); filterInstalled()
  }))
  drawBulk()
  filterInstalled()
  banners()
  if (!favMode) (window.requestIdleCallback || setTimeout)(() => cur && tab === 'installed' && cachedSearch(searchArgs(1)).catch(() => {})) // Browse is ready when you switch
}
// Bulk bar redrawn alone: ticking a checkbox no longer rebuilds every row.
function drawBulk() {
  $('#bulk').innerHTML = selected.size ? `<div class="bulk"><b>${selected.size} selected</b><button data-bulk="update">${ic('up')} Update</button><button data-bulk="enable">${ic('check')} Enable</button>
    <button data-bulk="disable">${ic('x')} Disable</button><button data-bulk="remove" class="danger">${ic('trash')} Remove</button><button data-bulk="none" class="icon">Clear</button></div>` : ''
  syncSelAll()
}
// Installed list filter: by name and enabled / disabled / has update. Kept while switching tabs.
let instFind = '', instShow = 'all', instSort = 'order', instFor, lastPick, instToken
function filterInstalled() {
  const q = instFind.toLowerCase(), upd = updates[cur.id] || {}, byId = new Map(cur.mods.map(m => [m.id, m]))
  for (const el of document.querySelectorAll('#list .mod')) {
    const m = byId.get(el.dataset.id); if (!m) continue
    el.hidden = !(m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
      || (instShow === 'on' && m.disabled) || (instShow === 'off' && !m.disabled) || (instShow === 'upd' && !upd[m.id])
  }
  syncSelAll()
}
// Redraw one Installed row instead of the whole list.
// Why a dependency is installed: every chain from a mod you picked down to it. Worked out on hover (it walks the whole list).
const whyChains = id => {
  const by = {}; for (const x of cur.mods) for (const d of x.deps || []) (by[d] ||= []).push(x)
  const roots = (id, seen) => (by[id] || []).filter(x => !seen.has(x.id)).flatMap(x => { seen.add(x.id); const up = x.auto ? roots(x.id, seen) : []; return up.length ? up.map(c => [...c, x.name]) : [[x.name]] })
  const name = cur.mods.find(m => m.id === id)?.name || id
  return roots(id, new Set([id])).map(c => [...c, name].join(' → ')).join('\n')
}
$('#list').addEventListener('mouseover', e => { const s = e.target.closest('[data-why]'); if (s && !s.title) s.title = whyChains(s.closest('.mod').dataset.id) })
const patchRow = id => { const el = document.querySelector(`#list .mod[data-id="${CSS.escape(id)}"]`), m = cur.mods.find(m => m.id === id); if (el && m) el.outerHTML = row(m, neededBy()) }
// Select all shown / Shift-click a range (in the order shown, filters respected).
const shownRows = () => [...document.querySelectorAll('#list .mod:not([hidden])')]
const setPicked = (r, on) => { r.classList.toggle('sel', on); r.querySelector('.pick').checked = on; on ? selected.add(r.dataset.id) : selected.delete(r.dataset.id) }
const syncSelAll = () => { const a = $('#selAll'); if (!a) return; const v = shownRows(), n = v.filter(r => selected.has(r.dataset.id)).length; a.checked = !!v.length && n === v.length; a.indeterminate = n > 0 && n < v.length }
function pickMod(box, shift) {
  const rows = shownRows(), el = box.closest('.mod'), a = rows.findIndex(r => r.dataset.id === lastPick), b = rows.indexOf(el)
  for (const r of shift && a >= 0 ? rows.slice(Math.min(a, b), Math.max(a, b) + 1) : [el]) setPicked(r, box.checked)
  lastPick = el.dataset.id; drawBulk()
}
$('#list').addEventListener('input', e => { if (e.target.id === 'ifind') instFind = e.target.value, filterInstalled() })
// Installed view order (only the view: Load order is the real order).
function sortedMods() {
  const upd = updates[cur.id] || {}, SORTS = { name: (a, b) => a.name.localeCompare(b.name), new: (a, b) => (b.added || 0) - (a.added || 0), upd: (a, b) => !!upd[b.id] - !!upd[a.id], off: (a, b) => !!a.disabled - !!b.disabled }
  return SORTS[instSort] ? [...cur.mods].sort(SORTS[instSort]) : cur.mods
}
// Changing the sort moves the rows already on screen instead of building them all again.
function resortInstalled() {
  const rows = new Map([...document.querySelectorAll('#list .mod')].map(r => [r.dataset.id, r])), frag = document.createDocumentFragment()
  for (const m of sortedMods()) { const r = rows.get(m.id); if (!r) return showInstalled(); instSort === 'order' ? r.setAttribute('draggable', 'true') : r.removeAttribute('draggable'); frag.append(r) }
  $('#list').append(frag)
}
$('#list').addEventListener('change', e => { if (e.target.id === 'ishow') instShow = e.target.value, filterInstalled(); if (e.target.id === 'isort') instSort = e.target.value, resortInstalled() })
const diffText = d => [d.add.length && `+${d.add.length} new`, d.change.length && `${d.change.length} changed (${esc(d.change.slice(0, 3).join(', '))}${d.change.length > 3 ? '…' : ''})`,
  d.remove.length && `-${d.remove.length} removed (${esc(d.remove.slice(0, 3).join(', '))}${d.remove.length > 3 ? '…' : ''})`].filter(Boolean).join(' · ')
// Crash finder box above the installed list (see bisect in core.js).
function bisectBox() {
  const b = cur.bisect, d = cur.bisectDone, name = id => cur.mods.find(m => m.id === id)?.name || id
  if (b) return `<div class="banner warn">${ic('alert')}<div><b>Crash finder · round ${b.round} of about ${b.rounds}</b>
    <p>${b.off.length} mod${b.off.length === 1 ? '' : 's'} switched off for this test. Press Play, then tell me what happened. A crash is noticed by itself.</p></div>
    ${cur.type === 'modrinth' && autoFind?.pid !== cur.id ? '<button type="button" class="primary" data-bis="auto" title="Plays each round by itself: reaching the main menu counts as worked, a crash as crashed">Run automatically</button>' : ''}<button type="button" data-bis="crash">It crashed</button><button type="button" class="primary" data-bis="ok">It worked</button><button type="button" data-bis="stop">Stop</button></div>`
  if (d?.found) return `<div class="banner">${ic('check')}<div><b>Found it: ${esc(name(d.found))} causes the crash</b><p>It's switched off now; everything else is back on.</p></div>
    <button type="button" class="primary" data-bis="keep">Keep it off</button><button type="button" data-bis="stop">Put everything back</button></div>`
  if (d?.maybe) return `<div class="banner warn">${ic('alert')}<div><b>It's one of these: ${esc(d.maybe.map(name).join(', '))}</b><p>They only work together, so they can't be tested one by one. Everything is back on.</p></div>
    <button type="button" data-bis="keep">OK</button></div>`
  if (d) return `<div class="banner warn">${ic('alert')}<div><b>No single mod found</b><p>The crash may need two mods together, or not come from a mod. Everything is back on.</p></div><button type="button" data-bis="keep">OK</button></div>`
  return ''
}
// Automatic crash finder (Minecraft started by this app): each round plays by itself. Reaching the main menu means it
// worked (the game is closed again), a crash means it crashed. Closing the game yourself stops the automatic run.
let autoFind = null // { pid, worked }
const MENU = /Sound engine started|Created: \d+x\d+x\d+ minecraft:textures\/atlas\/blocks\.png-atlas/
const autoNext = pid => profiles.find(p => p.id === pid)?.bisect ? startGame(pid) : (autoFind = null)
async function bisectAnswer(pid, crashed) {
  const p = await run(() => api.bisectResult(pid, crashed)); if (!p) return
  setProfile(p); if (cur?.id === pid && tab === 'installed') showInstalled()
  toast(p.bisect ? `${crashed ? 'Crashed' : 'Worked'}: round ${p.bisect.round} is ready, press Play` : p.bisectDone?.found ? `Found it: ${p.mods.find(m => m.id === p.bisectDone.found)?.name}` : 'Crash finder done')
}
$('#list').addEventListener('click', async e => {
  const t = tab === 'installed' && e.target.closest('[data-bis]'); if (!t) return
  const id = cur.id, a = t.dataset.bis
  if (a === 'crash' || a === 'ok') return bisectAnswer(id, a === 'crash')
  if (a === 'auto') { autoFind = { pid: id }; showInstalled(); return running.has(id) ? toast('Close the game; the next round starts by itself') : startGame(id) }
  if (a === 'stop') autoFind = null
  const p = await run(() => a === 'keep' ? api.bisectDismiss(id) : api.bisectStop(id))
  if (p) setProfile(p), showInstalled(), a === 'stop' && toast('Everything is back as before')
})
// Ignore a problem (or all shown), or show the ignored ones again. Stored per profile.
$('#list').addEventListener('click', async e => {
  const t = tab === 'installed' && e.target.closest('#banners [data-ign], #banners [data-ignall], #banners [data-unign]'); if (!t) return
  const all = await api.conflicts(cur.id).catch(() => []), now = all.filter(x => x.ignored).map(x => x.key)
  const ignored = t.hasAttribute('data-unign') ? [] : t.hasAttribute('data-ignall') ? all.map(x => x.key) : [...now, t.dataset.ign]
  const p = await run(() => api.updateProfile(cur.id, { ignored })); if (p) setProfile(p), banners()
})
// Conflicts + "friend updated the pack" banners above the installed list.
async function banners() {
  const id = cur.id, [all, f, pu, need] = await Promise.all([api.conflicts(id).catch(() => []), cur.follow ? api.checkFollow(id).catch(() => null) : null, cur.modpack ? api.modpackUpdate(id).catch(() => null) : null,
    cur.type === 'modrinth' ? api.cfNeeds(id).catch(() => []) : []])
  if (cur?.id !== id || tab !== 'installed') return
  const c = all.filter(x => !x.ignored), hidden = all.length - c.length
  const unhide = hidden ? `<small class="muted">${hidden} ignored <button class="linkish" data-unign>Show</button></small>` : ''
  const d = f?.diff, n = d ? d.add.length + d.change.length + d.remove.length : 0
  $('#banners').innerHTML = bisectBox() + (need.length ? `<div class="banner warn">${ic('download')}<div><b>${need.length} mod${need.length > 1 ? 's' : ''} this modpack can't include</b>
      <p>${esc(need.map(n => cfName(n.slug)).join(', '))}: CurseForge only, so the pack asks you to download ${need.length > 1 ? 'them' : 'it'}. Mod Manager gets ${need.length > 1 ? 'them' : 'it'} for you.</p></div>
      <button class="primary" id="cfNeedGet">${ic('download')} Get ${need.length > 1 ? 'them' : 'it'}</button></div>` : '') + (c.length && !cur.bisect ? `<div class="banner warn">${ic('alert')}<div><b>${c.length} problem${c.length > 1 ? 's' : ''}</b> <button class="primary sm" id="fixAll">${ic('wrench')} Fix everything</button> <button class="linkish" data-ignall>Ignore all</button>${c.map((x, i) => `${i === 4 ? `<details><summary>${c.length - 4} more</summary>` : ''}<p>${x.type === 'file' ? `${esc(x.mods.join(' + '))} both write <code>${esc(x.file)}</code> — <b>${esc(x.winner)}</b> wins ${x.ids.slice(0, -1).map((id, i) => `<button class="linkish" data-win="${esc(id)}" data-after="${esc(x.ids.at(-1))}">Use ${esc(x.mods[i])}</button>`).join(' ')}` : x.type === 'missing' ? `${esc(x.mods.join(', '))} need${x.mods.length > 1 ? '' : 's'} <b>${esc(x.depName)}</b> ${x.disabled ? `(switched off) <button class="linkish" data-depon="${esc(x.dep)}">Turn on</button>` : `<button class="linkish" data-depadd="${esc(x.dep)}">Install it</button>`}`
      : x.type === 'duplicate' ? `${esc(x.files.join(' and '))} look like the same mod twice — switch one off`
      : x.type === 'broken' ? `<b>${esc(x.mods[0])}</b>: <code>${esc(x.file)}</code> is ${x.missing ? 'missing' : 'damaged'}${x.local ? ' — add the file again' : ''}`
      : x.type === 'bundled' ? `<b>${esc(x.mods[0])}</b> already contains ${esc(x.mods.slice(1).join(', '))} — switch those off`
      : `${esc(x.mods.join(' and '))} are incompatible${x.pair ? ` <button class="linkish" data-fixinc="${esc(x.pair.join('|'))}" title="Install the newest ${esc(x.mods[0])} that works with ${esc(x.mods[1])}">Fix</button>` : ''}`} <button class="linkish muted" data-ign="${esc(x.key)}">Ignore</button></p>`).join('')}${c.length > 4 ? '</details>' : ''}${c.some(x => x.type === 'file') ? '<small class="muted">Lower in the list wins. Change order with these buttons, then Deploy.</small>' : ''}${unhide}</div></div>` : unhide ? `<p class="ignored">${unhide}</p>` : '')
    + (n ? `<div class="banner${f.changed ? '' : ' warn'}">${ic('refresh')}<div><b>${f.changed ? `${esc(f.owner || 'Your friend')} updated this pack` : `You changed ${esc(f.owner || 'your friend')}'s pack`}</b>
      <p>${diffText(d)}</p>${f.changed ? '' : '<p>Only the owner can change the shared list. Sync puts it back, or unfollow to keep your changes.</p>'}</div>
      ${f.changed ? '' : '<button id="unfollow">Unfollow</button>'}<button class="primary" id="syncFollow">Sync now</button></div>` : '')
    + (pu ? `<div class="banner${pu.mc !== pu.mcNow ? ' warn' : ''}">${ic('up')}<div><b>Modpack update: ${esc(cur.modpack.version)} → ${esc(pu.version)}</b>
      <p>${pu.mc !== pu.mcNow ? `Moves to <b>Minecraft ${esc(pu.mc)}</b> (now ${esc(pu.mcNow)}). Your worlds are backed up first; open them only in the new version. ` : ''}Your own mods and the ones you switched off stay. A History snapshot is taken first.</p>
      ${pu.changelog ? `<details><summary>What's new</summary><pre class="changes">${esc(pu.changelog)}</pre></details>` : ''}</div><button class="primary" id="packUpd" data-vid="${esc(pu.vid)}">${ic('up')} Update modpack</button></div>` : '')
}

async function checkUpdates(quiet) {
  const id = cur.id, b = $('#checkUpd')
  b.disabled = true
  const res = await run(() => api.checkUpdates(id))
  b.disabled = false
  if (!res) return
  updates[id] = res
  if (cur?.id !== id) return
  updateBadges()
  if (tab === 'installed') showInstalled()
  if (!quiet) toast(Object.keys(res).length ? `${Object.keys(res).length} update(s) available` : 'Everything is up to date')
}

// Rail: Discord-style tooltips + navigation
// A clicked icon's tooltip stays hidden until the mouse moves to another icon (it would cover the opened page's title;
// the rail redraws under the mouse after a click, which fires mouseover again).
let tipOff = null
$('#rail').onmouseover = e => {
  const b = e.target.closest('[data-tip]'), tip = $('#tip')
  if (!b || b.dataset.tip === tipOff) return tip.hidden = true
  tipOff = null
  const r = b.getBoundingClientRect()
  tip.textContent = b.dataset.tip; tip.hidden = false
  tip.style.left = r.right + 14 + 'px'; tip.style.top = r.top + r.height / 2 + 'px'
}
$('#rail').onmouseleave = () => $('#tip').hidden = true
// Reset only on a real move off the rail: redrawing the page after the click fires a mouseleave too.
document.addEventListener('mousemove', e => { if (tipOff && !e.target.closest?.('#rail')) tipOff = null }, { passive: true })
$('#rail').onclick = e => {
  const b = e.target.closest('button'); if (!b) return
  $('#tip').hidden = true; tipOff = b.dataset.tip
  if (b.id === 'add') return openNew()
  if ($('#settingsDlg').open) { $('#settingsDlg').close(); if (b.id === 'settings') return } // any rail button leaves Settings; its own button toggles it
  if (b.id === 'friendsBtn') return closeFivem(), friendsOpen() ? closeFriends() : openFriends()
  if (b.dataset.srv) { const [k, id] = b.dataset.srv.split(':'); return SERVER_KINDS.find(x => x.id === k)?.open(id) }
  closeFriends(); closeFivem()
  if (b.id === 'settings') return openSettings(setupLeft ? 'setup' : 'general')
  cur = profiles.find(p => p.id === b.dataset.id); tab = 'browse'; $('#q').value = ''; chips.clear(); $('#section').value = ''; render() // no page-wide view transition: it added ~300 ms to every switch
}
$('#tabs').onclick = e => {
  const b = e.target.closest('[data-tab]'); if (!b) return
  if (b.dataset.tab === tab) return
  tab = b.dataset.tab; render()
  if (tab === 'installed' && !updates[cur.id] && cur.mods.length) checkUpdates(true)
}
$('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => search(), 300) }
$('#sort').onchange = $('#section').onchange = $('#env').onchange = () => search()
$('#kind').onchange = () => { chips.clear(); render() }
$('#chips').onclick = e => {
  if (e.target.closest('[data-more]')) { $('#chips').classList.toggle('open'); e.target.textContent = $('#chips').classList.contains('open') ? 'Less' : 'More…'; return }
  const c = e.target.closest('[data-chip]')?.dataset.chip; if (!c) return; chips.has(c) ? chips.delete(c) : (chipSingle && chips.clear(), chips.add(c)); search() }
$('#allOff').onclick = () => run(async () => {
  const off = cur.mods.some(m => !m.disabled)
  setProfile(await api.setAllDisabled(cur.id, off)); showInstalled(); allOffLabel()
  toast(off ? 'All mods disabled — Deploy/Play now runs the game without mods' : 'All mods enabled')
})
const allOffLabel = () => { const off = cur.mods.length && cur.mods.every(m => m.disabled); $('#allOff').lastChild.textContent = off ? ' Enable all' : ' Disable all' }
$('#src').onchange = () => { chips.clear(); render() }
$('#list').addEventListener('keydown', e => { if (e.target.id === 'jump' && e.key === 'Enter') { const n = Math.min(pages, Math.max(1, +e.target.value || 1)); page = n; search(true) } })
$('#checkUpd').onclick = () => checkUpdates()
// Update all: first the changelog of every update in one dialog, then update on confirm.
$('#updAll').onclick = async () => {
  const id = cur.id, ids = Object.keys(updates[id] || {})
  $('#chgTitle').textContent = `${ids.length} update${ids.length === 1 ? '' : 's'}`
  $('#chgBody').innerHTML = '<div class="skel"></div>'; $('#chgDlg').showModal()
  const clean = c => !c ? '<p class="muted">No changelog for this version.</p>' : DOMPurify.sanitize(c.html || marked.parse(c), { FORBID_ATTR: ['style'], FORBID_TAGS: ['style', 'form', 'input', 'button'] })
  const logs = await Promise.all(ids.map(mid => { const m = cur.mods.find(x => x.id === mid), u = updates[id][mid]; return api.changelog(id, srcOf(m), mid, u.vid).catch(() => null) }))
  if (cur?.id !== id || !$('#chgDlg').open) return
  $('#chgBody').innerHTML = ids.map((mid, i) => { const m = cur.mods.find(x => x.id === mid), u = updates[id][mid]
    return `<section class="chg"><h3>${esc(m.name)} <span class="muted small">${esc(m.version)} → ${esc(u.version ?? u)}</span></h3>${clean(logs[i])}</section>` }).join('')
    + `<menu><button type="button" data-close-chg>Cancel</button><button type="button" class="primary" data-upd-all>Update all ${ids.length}</button></menu>`
}
$('#chgDlg').addEventListener('click', e => {
  if (e.target.closest('[data-close-chg]')) $('#chgDlg').close()
  if (e.target.closest('[data-upd-all]')) { $('#chgDlg').close(); updateAll() }
})
async function updateAll() {
  const id = cur.id, ids = Object.keys(updates[id] || {}), b = $('#updAll')
  b.disabled = true
  await api.snapshot(id, `Before updating ${ids.length} mod${ids.length === 1 ? "" : "s"}`).catch(() => {})
  b.lastChild.textContent = ` Updating ${ids.length}…`
  const r = await run(() => api.updateMany(id, ids))
  b.disabled = false
  if (!r) return
  setProfile(r.profile); warn({ ...r.profile, warn: r.warn })
  for (const mod of ids) if (!r.failedIds.includes(mod)) delete updates[id][mod]
  if (cur?.id === id) render()
  r.failed.length ? toast(`${r.failed.length} update${r.failed.length === 1 ? '' : 's'} failed (old version kept): ${r.failed.join('; ')}`, true) : toast('Updates finished — deploy to apply them')
}

async function doInstall(src, modId, vid) {
  const p = await fm(await run(() => api.install(cur.id, src, modId, vid)))
  if (p) setProfile(p), warn(p)
  return p
}

$('#list').onclick = async e => {
  if (e.target.dataset.act === 'select') return pickMod(e.target, e.shiftKey)
  if (e.target.id === 'selAll') return shownRows().forEach(r => setPicked(r, e.target.checked)), drawBulk()
  const pg = e.target.closest('[data-page]'); if (pg) return page = +pg.dataset.page, search(true)
  const bk = e.target.closest('[data-bulk]')?.dataset.bulk
  if (bk) return bulkAction(bk)
  const dp = e.target.closest('[data-depon], [data-depadd]')
  if (dp) { dp.disabled = true; const p = await run(() => dp.dataset.depon ? api.setDisabled(cur.id, dp.dataset.depon, false) : api.install(cur.id, 'modrinth', dp.dataset.depadd)); if (p) setProfile(p.profile || p), showInstalled(); return }
  if (e.target.closest('#fixAll')) return openFix()
  const fx = e.target.closest('[data-fixinc]')
  if (fx) { fx.disabled = true; const r = await run(() => api.resolveConflict(cur.id, ...fx.dataset.fixinc.split('|'))); if (r) setProfile(r.profile), showInstalled(), toast(r.text); else fx.disabled = false; return }
  const w = e.target.closest('[data-win]'); if (w) { const p = await run(() => api.moveMod(cur.id, w.dataset.win, w.dataset.after)); if (p) setProfile(p), showInstalled(), toast('Order changed — Deploy to apply'); return }
  if (e.target.id === 'unfollow') return await sure('Stop following? The pack stays, with your changes, and no longer gets your friend\'s updates.') && run(async () => { setProfile(await api.unfollow(cur.id)); render(); toast('Unfollowed — this pack is yours now') })
  if (e.target.id === 'cfNeedGet') return cfNeedGet(e.target)
  if (e.target.id === 'packUpd') return run(async () => { e.target.disabled = true; e.target.textContent = 'Updating…'; const p = await api.updateModpack(cur.id, e.target.dataset.vid); setProfile(p); render(); toast(packMsg(p.packUpdate)) }).finally(() => e.target.disabled = false)
  if (e.target.id === 'syncFollow') return run(async () => { e.target.disabled = true; const r = await api.sync(cur.id, `gist:${cur.follow.gist}`, { remove: true }); setProfile(r.profile); render(); toast(r.failed.length ? `Synced, ${r.failed.length} failed` : 'Synced with your friend', !!r.failed.length) })
  const el = e.target.closest('.mod'); if (!el || tab === 'server') return
  const modId = el.dataset.id, src = el.dataset.src
  if (e.target.closest('.body')) return src !== 'local' && openDetails(src, modId)
  const b = e.target.closest('[data-act]')
  if (!b || b.dataset.act === 'enable' || b.dataset.act === 'select') return
  const id = cur.id, act = b.dataset.act
  // Pin and note: the row changes at once (only that row is redrawn), and goes back if saving fails.
  if (act === 'pin' || act === 'note') {
    const m = cur.mods.find(m => m.id === modId), patch = act === 'pin' ? { pinned: !m.pinned } : { note: await ask('Note for ' + m.name, m.note || '') }
    if (patch.note === null) return
    const was = { ...m }; Object.assign(m, patch); patchRow(modId)
    const p = await run(() => api.updateMod(id, modId, patch))
    if (p) setProfile(p); else cur.mods[cur.mods.indexOf(m)] = was, patchRow(modId)
    return
  }
  if (act === 'link') return api.openExternal(await api.pageUrl(id, src, modId))
  if (act === 'fav') { toggleFav(src, el, modId); b.classList.toggle('on', isFav(src, modId)); if (favMode) search(); return }
  if (act === 'changes') { const m = cur.mods.find(m => m.id === modId), up = updates[id]?.[modId]; return showChanges(src, modId, m.name, up.vid, up.version) }
  if (act === 'split') { b.disabled = true; const p = await run(() => api.splitPack(id, modId)); if (p) setProfile(p), showInstalled(); return }
  if (act === 'unlink') { const p = await run(() => api.unlinkPack(id, modId)); if (p) setProfile(p), showInstalled(); return }
  const remove = act === 'remove' || (act === 'toggle' && b.classList.contains('done'))
  const was = remove && cur.mods.find(m => m.id === modId)
  const html = b.innerHTML
  b.disabled = true; el.classList.add('busy')
  b.innerHTML = `${ic('refresh', 'i spin')} ${act === 'update' ? 'Updating' : remove ? 'Removing' : 'Installing'}…`
  const p = act === 'update' ? await fm(await run(() => api.update(id, modId))) : remove ? await run(() => api.uninstall(id, modId)) : await doInstall(src, modId)
  el.classList.remove('busy')
  if (!p) return b.disabled = false, b.innerHTML = html
  if (act === 'update') delete updates[id]?.[modId], warn(p)
  if (was && was.src !== 'local') toast(`Removed ${was.name}`, false, { label: 'Undo', fn: async () => { const q = await doInstall(srcOf(was), was.id, was.vid ?? was.version); if (q && cur?.id === id) render() } })
  setProfile(p)
  if (cur?.id !== id) return
  updateBadges()
  if (tab === 'installed') return showInstalled(), remove && askOrphans()
  if (tab === 'heroes') return showHeroes()
  b.disabled = false
  b.classList.toggle('done', !remove)
  b.innerHTML = remove ? `${ic('download')} Install` : installedBtn
  if (!remove) toast(`Installed ${el.querySelector('b').textContent}`)
}
$('#list').onchange = async e => {
  if (e.target.dataset.act === 'select') return
  if (e.target.dataset.act !== 'enable') return
  // Shown at once; put back if saving fails.
  const el = e.target.closest('.mod'), on = e.target.checked; el.classList.toggle('off', !on)
  const p = await run(() => api.setDisabled(cur.id, el.dataset.id, !on))
  if (!p) return el.classList.toggle('off', on), e.target.checked = !on
  setProfile(p)
  // Deadlock turns a hero's other skins off: show that on the rows already drawn.
  for (const r of document.querySelectorAll('#list .mod[data-id]')) { const sw = r.querySelector('[data-act=enable]'), m = p.mods.find(m => m.id === r.dataset.id); if (sw && m) sw.checked = !m.disabled, r.classList.toggle('off', !!m.disabled) }
  if (tab === 'heroes' && !heroSel) showHeroes()
}

// Mod details
const bbcode = s => s
  .replace(/\[url\](.*?)\[\/url\]/gi, '<a href="$1">$1</a>').replace(/\[url=([^\]]+)\]/gi, '<a href="$1">').replace(/\[\/url\]/gi, '</a>')
  .replace(/\[img[^\]]*\](.*?)\[\/img\]/gi, '<img src="$1">')
  .replace(/\[(\/?)(b|i|u|s)\]/gi, '<$1$2>')
  .replace(/\[size=(\d)\]/gi, '<span class="sz$1">').replace(/\[\/size\]/gi, '</span>')
  .replace(/\[\/?(color|font)[^\]]*\]/gi, '')
  .replace(/\[center\]/gi, '<div class="center">').replace(/\[\/center\]/gi, '</div>')
  .replace(/\[quote[^\]]*\]/gi, '<blockquote>').replace(/\[\/quote\]/gi, '</blockquote>')
  .replace(/\[code\]/gi, '<pre><code>').replace(/\[\/code\]/gi, '</code></pre>')
  .replace(/\[(\/?)h([1-3])\]/gi, '<$1h$2>').replace(/\[(\/?)strike\]/gi, '<$1s>').replace(/\[\/?noparse\]/gi, '').replace(/\[hr\]\[\/hr\]|\[hr\]/gi, '<hr>')
  .replace(/\[olist\]/gi, '<ol>').replace(/\[\/olist\]/gi, '</ol>')
  .replace(/\[list=1\]/gi, '<ol>').replace(/\[list\]/gi, '<ul>').replace(/\[\/list\]/gi, '</ul>')
  .replace(/\[\*\]/g, '<li>').replace(/\[\/\*\]/g, '</li>')
  .replace(/\[spoiler\]/gi, '<details><summary>Spoiler</summary>').replace(/\[\/spoiler\]/gi, '</details>')
  .replace(/\[(youtube|line)\][^[]*(\[\/youtube\])?/gi, '<hr>')
// Upgrade http media to https (CSP only allows https images).
DOMPurify.addHook('afterSanitizeAttributes', n => n.getAttribute?.('src')?.startsWith('http://') && n.setAttribute('src', 'https://' + n.getAttribute('src').slice(7)))
const toHtml = d => DOMPurify.sanitize(d.format === 'md' ? marked.parse(d.body || '') : d.format === 'bbcode' ? bbcode(d.body || '') : d.body || '',
  { FORBID_ATTR: ['style'], FORBID_TAGS: ['style', 'form', 'input', 'button'] })

let detail = null
// Details start loading when the pointer rests on a mod (150 ms), so the click opens them at once. Kept 3 minutes.
const detailCache = new Map()
const getDetails = (src, id) => {
  const k = `${cur.id}|${src}|${id}`, hit = detailCache.get(k)
  if (hit && Date.now() - hit.at < 180e3) return hit.p
  const p = api.details(cur.id, src, id); detailCache.set(k, { at: Date.now(), p }); p.catch(() => detailCache.delete(k))
  if (detailCache.size > 100) detailCache.delete(detailCache.keys().next().value)
  return p
}
let hoverT
$('#list').addEventListener('pointerover', e => {
  const el = e.target.closest('.mod'); clearTimeout(hoverT)
  if (el && (tab === 'browse' || tab === 'installed') && el.dataset.src !== 'local') hoverT = setTimeout(() => getDetails(el.dataset.src, el.dataset.id).catch(() => {}), 150)
})
async function openDetails(src, modId) {
  const dlg = $('#detailDlg')
  $('#detail').innerHTML = '<div class="dbody"><div class="skel"></div><div class="skel"></div></div>'
  dlg.showModal()
  const d = await run(() => getDetails(src, modId))
  if (!d) return dlg.close()
  detail = { ...d, src, id: modId }
  renderDetails('desc')
}
function renderDetails(pane) {
  const d = detail, inst = cur.mods.find(m => m.id === d.id)
  $('#detail').innerHTML = `<div class="dhead">
    ${d.icon ? `<img src="${esc(d.icon)}" alt="">` : '<div class="noicon"></div>'}
    <div><h2>${esc(d.title)}</h2><p>${d.author ? `by ${esc(d.author)} · ` : ''}${esc(d.summary)}</p></div>
    <div class="actions"><button class="icon" data-href="${esc(d.url)}" title="Open in browser">${ic('external')}</button>
    ${inst && d.src === 'nexus' ? `<button data-endorse ${inst.endorsed ? 'disabled' : ''}>${ic('check')} ${inst.endorsed ? 'Endorsed' : 'Endorse'}</button>` : ''}
    ${inst ? `<button class="act done" data-ver="remove">${installedBtn}</button>` : `<button class="act" data-ver="">${ic('download')} Install latest</button>`}</div></div>
    <div class="dtabs"><button data-pane="desc" class="${pane === 'desc' ? 'on' : ''}">Description</button>
    <button data-pane="vers" class="${pane === 'vers' ? 'on' : ''}">Versions (${d.versions.length})</button></div>
    <div class="dbody">${pane === 'desc'
      ? (d.gallery.length ? `<div class="gallery">${d.gallery.map(g => `<img src="${esc(g)}" alt="" loading="lazy">`).join('')}</div>` : '') + `<div class="desc">${toHtml(d)}</div>`
      : (inst && ['modrinth', 'curseforge'].includes(d.src) ? `<label class="row chan">Updates <select id="detChan">${[['', 'Newest of any kind'], ['beta', 'Releases and betas'], ['release', 'Releases only']].map(([v, l]) => `<option value="${v}" ${(inst.channel || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : '')
      + `<div class="vers">${d.versions.map(v => `<div class="ver"><div><b>${esc(v.name)}</b><small>${v.date ? new Date(v.date).toLocaleDateString() : ''}${v.tag ? ' · ' + esc(v.tag) : ''}${v.downloads != null ? ` · ${fmt(v.downloads)} downloads` : ''}</small></div>
        ${inst && String(inst.vid ?? inst.version) === String(v.vid) ? `<span class="tag">Installed</span>` : `<button data-ver="${esc(v.vid)}">${ic('download')} Install</button>`}<button class="icon" data-chg="${esc(v.vid)}" data-chgname="${esc(v.name)}" title="What changed">${ic('file')}</button></div>`).join('') || '<p class="muted">No versions for this game version / loader.</p>'}</div>`}</div>`
}
$('#detail').onchange = async e => {
  if (e.target.id !== 'detChan') return
  const p = await run(() => api.updateMod(cur.id, detail.id, { channel: e.target.value }))
  if (p) setProfile(p), delete updates[cur.id], toast('Update channel saved')
}
$('#detail').onclick = async e => {
  const chg = e.target.closest('[data-chg]'); if (chg) return showChanges(detail.src, detail.id, detail.title, chg.dataset.chg, chg.dataset.chgname)
  const t = e.target.closest('[data-pane]'); if (t) return renderDetails(t.dataset.pane)
  if (e.target.closest('[data-endorse]')) { const p = await run(() => api.endorse(cur.id, detail.id)); if (p) setProfile(p), toast('Endorsed — thanks the author'), renderDetails($('.dtabs .on').dataset.pane); return }
  if (e.target.matches('.gallery img')) {
    const z = document.createElement('div'); z.id = 'zoom'; z.innerHTML = `<img src="${esc(e.target.src)}" alt="">`
    z.onclick = () => z.remove(); return $('#detailDlg').append(z)
  }
  const b = e.target.closest('[data-ver]'); if (!b) return
  const { src, id } = detail, pane = $('.dtabs .on').dataset.pane
  b.disabled = true; b.innerHTML = `${ic('refresh', 'i spin')} Working…`
  const p = b.dataset.ver === 'remove' ? await run(() => api.uninstall(cur.id, id)) : await doInstall(src, id, b.dataset.ver || null)
  if (p) setProfile(p), toast(b.dataset.ver === 'remove' ? 'Removed' : `Installed ${detail.title}`), render()
  renderDetails(pane)
}

// External links anywhere (descriptions, settings help) open in the browser.
document.addEventListener('click', e => {
  const a = e.target.closest('a[href], [data-href]'); if (!a) return
  e.preventDefault()
  const href = a.dataset.href || a.getAttribute('href')
  if (/^https:\/\//.test(href)) api.openExternal(href)
})

// Sidebar actions
$('#rename').onclick = () => {
  const n = $('#pname'); n.contentEditable = true; n.focus()
  getSelection().selectAllChildren(n)
}
$('#pname').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(), e.target.blur(); if (e.key === 'Escape') e.target.textContent = cur.name, e.target.blur() }
$('#pname').onblur = async e => {
  e.target.contentEditable = false
  const name = e.target.textContent.trim()
  if (!name || name === cur.name) return e.target.textContent = cur.name
  const p = await run(() => api.updateProfile(cur.id, { name })); if (p) setProfile(p), render()
}
$('#pick').onclick = async () => {
  const dir = await api.pickFolder()
  if (dir) await run(async () => { setProfile(await api.updateProfile(cur.id, { target: dir })); render() })
}
$('#find').onclick = () => run(async () => { const p = await api.findGame(cur.id); setProfile(p); render(); toast(`Found ${p.target}`) })
$('#open').onclick = () => api.openProfileFolder(cur.id, 'files')
const deploy = async () => {
  if (!cur.target && cur.type !== 'steam') throw new Error('Set the target folder first (target icon next to TARGET FOLDER)')
  const p = await api.deploy(cur.id); setProfile(p); return p
}
$('#deploy').onclick = () => run(async () => { const p = await deploy(); toast(`Deployed ${p.deployed.length} files`) })
$('#play').onclick = () => run(async () => {
  const id = cur.id
  if (cur.type === 'steam') { await deploy(); await api.launch(id); return toast('Starting through Steam with your subscribed mods') }
  if (cur.type !== 'modrinth') { await deploy(); await api.launch(id); return toast('Mods deployed — starting game') }
  if (running.has(id) || status[id]) return api.stop(id)
  await startGame(id)
})
// A small question dialog (native <dialog>): resolves with the chosen button's key, or null when closed.
function choose(title, lines, buttons) {
  const d = document.createElement('dialog'); d.className = 'ask'
  d.innerHTML = `<h3>${esc(title)}</h3><ul>${lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul><menu>${buttons.map(([k, l, cls]) => `<button type="button" data-k="${k}" class="${cls || ''}">${esc(l)}</button>`).join('')}</menu>`
  document.body.append(d); d.showModal()
  return new Promise(ok => {
    d.onclick = e => { const b = e.target.closest('[data-k]'); if (b) d.returnValue = b.dataset.k, d.close() }
    d.onclose = () => { ok(d.returnValue || null); d.remove() }
  })
}
// Starts Minecraft for profile `id`, optionally straight into a world or server ({ world } / { server }).
async function startGame(id, quick = {}) {
  const p = profiles.find(x => x.id === id)
  // Followed pack: the friend's latest mod list is synced first (no question), so everyone joins with the same mods.
  // Sync keeps a History snapshot, so it can be undone in Installed.
  const f = p.follow && await api.checkFollow(id).catch(() => null)
  if (f?.changed) {
    status[id] = 'Syncing…'; playButton()
    try {
      const r = await run(() => api.sync(id, `gist:${p.follow.gist}`, { remove: true }))
      if (r) setProfile(r.profile), toast(`Synced ${f.owner || 'your friend'}'s update: ${diffText(f.diff).replace(/&#\d+;/g, '')} (undo in Installed → History)`)
    } finally { delete status[id]; playButton() }
  }
  // Shared group: get everyone's latest changes first so all members play with the same mods.
  if (p.shared) { status[id] = 'Syncing group…'; playButton(); try { groupResult(await run(() => api.groupSync(id, true))) } finally { delete status[id]; playButton() } }
  // Missing required mods, incompatible pairs or a mod twice usually crash the game: ask first.
  const bad = p.bisect ? [] : (await api.conflicts(id).catch(() => [])).filter(x => x.type !== 'file' && !x.ignored) // crash finder: mods are off on purpose
  if (bad.length) {
    const lines = bad.slice(0, 5).map(x => x.type === 'missing' ? `${x.mods.join(', ')} need ${x.depName}${x.disabled ? ' (switched off)' : ''}`
      : x.type === 'duplicate' ? `Same mod twice: ${x.files.join(' and ')}` : x.type === 'broken' ? `${x.mods[0]}: ${x.file} is ${x.missing ? 'missing' : 'damaged'}` : x.type === 'bundled' ? `${x.mods[0]} already contains ${x.mods.slice(1).join(', ')}` : `${x.mods.join(' and ')} are incompatible`)
    const c = await choose('This profile may crash', lines, [['fix', 'Fix everything'], ['once', 'Play anyway'], ['never', "Play, don't warn again", 'primary']])
    if (c === 'never') { const q = await api.updateProfile(id, { ignored: [...new Set([...(p.ignored || []), ...bad.map(x => x.key)])] }).catch(() => null); if (q) setProfile(q) }
    if (c === 'fix' || !c) { tab = 'installed'; render(); if (c === 'fix') openFix(); return }
  }
  if (p.backupWorlds) {
    status[id] = 'Backing up worlds…'; playButton()
    const r = await api.backupWorlds(id).catch(e => ({ done: [], failed: [e.message] }))
    if (r.done.length) toast(`Backed up ${r.done.join(', ')}`)
    if (r.failed.length && !await sure(`World backup failed: ${r.failed.join('; ')}\n\nPlay anyway?`)) { delete status[id]; return playButton() }
  }
  status[id] = 'Preparing…'; playButton()
  try {
    // Your own launcher (Settings → Minecraft) when no Microsoft account is linked; otherwise the app starts the game.
    if ((await api.getSettings()).launcher === 'custom' && !(await api.accounts()).length) return await api.playCustom(id, quick)
    await api.play(id, quick); running.add(id)
  } finally { if (!running.has(id)) delete status[id]; playButton() }
}
$('#del').onclick = async () => await sure(`Delete profile "${cur.name}" and its downloaded mods?\nFiles already deployed stay in the target folder.`)
  && run(async () => { await api.deleteProfile(cur.id); cur = null; await refresh() })
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close())

// Share tab: shared group + codes / links / file. The sidebar Share button opens it.
$('#share').onclick = () => { tab = 'share'; render() }
const shareBox = (id, label, hint, value, extra = '') => `<label class="sbox"><span><b>${label}</b> <span class="muted small">${hint}</span></span>
  <div class="codebox"><input id="${id}" readonly value="${esc(value)}" placeholder="${extra ? 'Press the button to create' : ''}">${extra}<button type="button" class="primary" data-copy="${id}" ${value ? '' : 'hidden'}>${ic('copy')} Copy</button></div></label>`
async function showShare() {
  const id = cur.id, code = await run(() => api.exportCode(id)) || ''
  if (cur?.id !== id || tab !== 'share') return
  // One link: the live (auto-updating) link when on, else the plain invite link. Followed pack: pass on the owner's link.
  const gid = cur.follow?.gist || cur.publish, link = gid ? followLink(gid) : code && LINK + code
  $('#list').innerHTML = `<div class="sharetab">
    <section class="card"><div class="chead">${ic('share')}<div><h3>Share ${esc(cur.name)}</h3><p class="muted small">Friends click the link and get the same ${cur.mods.length} mod${cur.mods.length === 1 ? '' : 's'}. No account needed.</p></div></div>
      <div class="bigshare"><input id="shareLink" readonly value="${esc(link)}"><button type="button" class="primary big" data-copy="shareLink">${ic('copy')} Copy link</button></div>
      ${cur.follow ? `<p class="muted small">This pack follows ${esc(cur.follow.owner || 'a friend')}: only they can change it. Friends you send the link follow them too.</p>`
        : `<label class="check"><input type="checkbox" class="switch" id="liveToggle" ${cur.publish ? 'checked' : ''}> <span title="Press Send update when your changes are ready; friends get them when they next press Play. Needs a GitHub token.">Keep friends up to date</span></label>
          ${cur.publish ? '<div id="sendBox"></div>' : ''}`}</section>
    ${cur.type === 'steam' ? `<section class="card"><div class="chead">${ic('package')}<div><h3>Steam collection</h3><p class="muted small">For friends without Mod Manager: they subscribe in Steam.</p></div></div>
      <div class="row"><button type="button" class="grow0" id="toColl">${ic('package')} Make or fill a collection</button></div></section>` : ''}
    <section class="card" id="gcard"><div class="skel"></div></section>
    <details class="card more"><summary>More ways to share</summary>
      ${shareBox('code', 'Mod list code', 'short text code to paste in + → Import', code)}
      ${cur.type === 'thunderstore' ? shareBox('r2code', 'Code with configs', 'uploads your configs to Thunderstore, also works in r2modman', '', `<button type="button" id="makeR2">${ic('up')} Create</button>`) : ''}
      <div class="row"><button type="button" class="grow0" id="saveFile">${ic('file')} Save as file (mods + configs)</button>
        ${cur.publishUser ? `<button type="button" class="linkish grow0" data-href="${esc(SITE + '#u/' + cur.publishUser)}">Your public page</button>` : ''}</div></details></div>`
  groupCard(); sendBox()
}
// ---- Collections tab (Steam games): your real Steam Workshop collections ----
const collLink = id => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`
async function showCollections() {
  const id = cur.id
  $('#list').innerHTML = '<div class="skel"></div>'
  const list = await api.steamCollections(id).catch(e => (toast(e.message, true), []))
  if (cur?.id !== id || tab !== 'collections') return
  if (list === null) return $('#list').innerHTML = `<div class="card"><p>Sign in with Steam to make and edit Workshop collections.</p><div class="row"><button type="button" class="primary grow0" data-c="signin">${ic('user')} Settings → Accounts</button></div></div>`
  $('#list').innerHTML = `<div class="card"><div class="row mid"><button type="button" class="primary grow0" data-c="new" title="Opens Steam's form: name it, save, then press Close. Set it to Public so friends can see it.">${ic('plus')} New collection</button>
      <span class="muted small">Paste a friend's collection link anywhere to install it.</span></div></div>`
    + (list.length ? list.map(c => `<div class="card coll" data-coll="${esc(c.id)}"><div class="row mid"><b class="grow">${esc(c.title)}</b>
        <button type="button" class="grow0" data-c="items">${ic('package')} Mods</button><button type="button" class="grow0 icon" data-c="copy" title="Copy link for friends">${ic('copy')}</button>
        <button type="button" class="grow0 icon" data-c="page" title="Name, picture, visibility (on Steam)">${ic('pencil')}</button></div><div class="citems"></div></div>`).join('')
      : '<p class="muted">No collections for this game yet.</p>')
}
// Mods panel: the collection's items plus your installed mods; ticking one adds it to the collection on Steam, unticking removes it.
async function collItems(card, reload) {
  const box = card.querySelector('.citems'); if (box.innerHTML && !reload) return box.innerHTML = ''
  box.innerHTML = '<div class="skel"></div>'
  const items = await run(() => api.steamCollectionItems(cur.id, card.dataset.coll)); if (!items) return box.innerHTML = ''
  const inIt = new Set(items.map(m => m.id)), mine = new Set(cur.mods.map(m => m.id)), rest = cur.mods.filter(m => m.src !== 'local' && !inIt.has(m.id)), missing = items.filter(m => !mine.has(m.id)).length
  const row = (m, on) => `<label class="check"><input type="checkbox" class="switch" data-cm="${esc(m.id)}" ${on ? 'checked' : ''}>${m.icon ? `<img src="${esc(m.icon)}" alt="">` : '<span class="noicon"></span>'} ${esc(m.name)}${mine.has(m.id) ? '' : ' <span class="tag">not installed</span>'}</label>`
  box.innerHTML = `<div class="row">${rest.length ? `<button type="button" class="grow0 primary" data-c="fill">${ic('plus')} Add my ${rest.length} mod${rest.length === 1 ? '' : 's'}</button>` : ''}
      ${missing ? `<button type="button" class="grow0" data-c="install">${ic('download')} Install ${missing} missing</button>` : ''}
      ${rest.length || items.some(m => !mine.has(m.id)) ? `<button type="button" class="grow0" data-c="exact" title="Adds your mods and takes out the ones you don't have">${ic('refresh')} Match my mods</button>` : `<span class="muted small">${ic('check', 'i sm')} Same mods as this profile</span>`}</div>`
    + items.map(m => row(m, true)).join('') + rest.map(m => row(m, false)).join('')
}
$('#list').addEventListener('click', async e => {
  const t = tab === 'collections' && e.target.closest('[data-c]'); if (!t) return
  const card = t.closest('[data-coll]'), cid = card?.dataset.coll
  if (t.dataset.c === 'signin') return openSettings('accounts')
  if (t.dataset.c === 'new') return openSite('steam', `https://steamcommunity.com/sharedfiles/editcollection/?appid=${cur.game}`)
  if (t.dataset.c === 'page') return openSite('steam', collLink(cid))
  if (t.dataset.c === 'copy') return navigator.clipboard.writeText(collLink(cid)).then(() => toast('Copied. Friends paste it in Mod Manager and press Install all.'))
  if (t.dataset.c === 'items') return collItems(card)
  if (t.dataset.c === 'exact' && !await sure('Make this collection exactly this profile\'s mods? Items you don\'t have are taken out of it.')) return
  if (['fill', 'exact'].includes(t.dataset.c)) {
    t.disabled = true
    const r = await run(() => api.steamCollectionFill(cur.id, cid, t.dataset.c === 'exact'))
    if (r) toast(`${r.added} added${r.removed ? `, ${r.removed} taken out` : ''}${r.failed.length ? ` · ${r.failed.length} failed: ${r.failed[0]}` : ''}`, !!r.failed.length)
    return collItems(card, true)
  }
  if (t.dataset.c === 'install') {
    t.disabled = true
    const r = await run(() => api.steamCollectionInstall(cur.id, cid))
    if (r) setProfile(r.profile), toast(r.failed.length ? `${r.failed.length} failed: ${r.failed[0]}` : 'Subscribed: Steam downloads them', !!r.failed.length)
    return collItems(card, true)
  }
})
$('#list').addEventListener('change', async e => {
  const c = tab === 'collections' && e.target.dataset.cm; if (!c) return
  const cid = e.target.closest('[data-coll]').dataset.coll, on = e.target.checked; e.target.disabled = true
  const ok = await run(() => api.steamCollectionSet(cur.id, cid, c, on).then(() => true)); e.target.disabled = false
  if (!ok) e.target.checked = !on
})
// Live share: are there changes friends don't have yet? Shows the Send update button.
async function sendBox() {
  const id = cur.id; if (!cur.publish || cur.follow) return
  const pending = await api.sharePending(id).catch(() => false)
  if (cur?.id !== id || !$('#sendBox')) return
  $('#sendBox').innerHTML = pending ? `<div class="banner warn">${ic('up')}<div><b>Friends don't have your latest changes yet</b><p>Test them, then send. Friends get them when they next press Play.</p></div><button type="button" class="primary" id="sendUpd">${ic('up')} Send update</button></div>`
    : `<p class="muted small">${ic('check', 'i sm')} Friends have your latest mods.</p>`
}
$('#list').addEventListener('change', async e => {
  if (e.target.id !== 'liveToggle') return
  e.target.disabled = true
  const p = await run(() => e.target.checked ? api.publish(cur.id) : api.unpublish(cur.id))
  if (p) setProfile(p), toast(e.target.checked ? 'Link now updates your friends. Copy it again and send it.' : 'Friends keep the pack but get no more updates')
  showShare()
})
// Paste a friend's link or code anywhere (outside text boxes) to import it.
document.addEventListener('paste', e => {
  if (e.target.closest?.('input, textarea, [contenteditable=true]') || document.querySelector('dialog[open]')) return
  const text = e.clipboardData.getData('text').trim()
  // A Steam Workshop link (a friend's collection) in a Steam game profile: open it here, where Install all is.
  if (cur?.type === 'steam' && /^https:\/\/steamcommunity\.com\/(sharedfiles|workshop)\/filedetails\/\?id=\d+/.test(text)) return e.preventDefault(), openSite('steam', text)
  if (!/^(MM[12G]|gist:)|^[FG][\w-]{22}$|\/j#[\w-]|[#/](import|follow)\/\S|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(text)) return
  e.preventDefault(); openNew('import'); $('#newForm').elements.code.value = text; importPreview()
})
$('#list').addEventListener('click', async e => {
  const t = tab === 'share' && e.target.closest('button'); if (!t) return
  const id = cur.id
  if (t.id === 'toColl') return tab = 'collections', render()
  if (t.dataset.copy) return navigator.clipboard.writeText($('#' + t.dataset.copy).value).then(() => toast('Copied — paste it to your friends'))
  if (t.id === 'sendUpd') { t.disabled = true; t.lastChild.textContent = ' Sending…'; const p = await run(() => api.publish(id)); if (p) setProfile(p), toast('Sent: your friends get a Sync button'); return showShare() }
  if (t.id === 'makeR2') { t.disabled = true; const key = await run(() => api.exportR2(id)); t.disabled = false; if (key) $('#r2code').value = key, t.hidden = true, $('[data-copy=r2code]').hidden = false; return }
  if (t.id === 'saveFile') { const file = await api.saveFile(`${cur.name.replace(/[^\w -]/g, '')}.mmpack`); if (!file) return; const n = await run(() => api.exportFile(id, file)); if (n != null) toast(`Saved with ${n} config file${n === 1 ? '' : 's'}`); return }
  if (t.id === 'gCreate') { t.disabled = true; const r = await run(() => api.groupCreate(id)); if (r) groupResult(r), toast('Shared group made. Invite friends below.'); return groupCard() }
  if (t.id === 'gCheck' || t.id === 'gResync') {
    if (t.id === 'gResync' && !await sure('Download every mod of this group again? Takes a while for big packs.')) return
    t.disabled = true; t.lastChild.textContent = t.id === 'gCheck' ? ' Checking…' : ' Downloading…'
    const r = await run(() => t.id === 'gCheck' ? api.groupCheck(id) : api.groupResync(id)); t.disabled = false
    if (!r) return groupCard()
    groupResult(r, true); await groupCard(); return showDiff(r.diff)
  }
  if (t.id === 'gSync') { t.disabled = true; t.lastChild.textContent = ' Syncing…'; const r = await run(() => api.groupSync(id)); if (r) groupResult(r), r.changes.length || toast('Already up to date'); return groupCard() }
  if (t.id === 'gLeave' && await sure('Leave this group? The profile stays here with its mods; it just stops syncing.')) { const r = await run(() => api.groupLeave(id)); if (r) setProfile(r.profile), renderRail(), toast('Left the group'); return groupCard() }
  if (t.dataset.gkick && await sure(`Remove ${t.dataset.gkick} from the group? Their copy stops syncing.`)) { const r = await run(() => api.groupKick(id, t.dataset.gkick)); if (r) groupResult(r); return groupCard() }
  if (t.dataset.ginvite) { t.disabled = true; t.textContent = 'Inviting…'; const r = await run(() => api.groupInvite(id, t.dataset.ginvite)); if (r) groupResult(r), toast(`Invited ${t.dataset.ginvite}. They see it under Friends within a minute.`); return groupCard() }
  if (t.id === 'gFriends') return ftab = 'add', openFriends()
  if (t.id === 'gSettings') return openSettings('accounts')
})

// Settings save themselves (on each change and on closing), so Esc / X never throws changes away.
const LOOK = { theme: 'midnight', accent: '#5865f2', density: 'comfy', scale: 100, motion: true, descs: true }
let look = { ...LOOK }, setDirty = false, setSaved = false, setT
function applyLook(l) {
  const r = document.documentElement
  Object.assign(r.dataset, { theme: l.theme, density: l.density, motion: l.motion ? 'on' : 'off', descs: l.descs ? 'on' : 'off' })
  r.style.setProperty('--accent', l.accent)
  document.body.style.zoom = l.scale / 100
  const cs = getComputedStyle(r); api.titlebar?.(cs.getPropertyValue('--rail').trim(), cs.getPropertyValue('--muted').trim()).catch?.(() => {})
}
const lookFrom = f => ({ theme: f.elements.theme.value || 'midnight', accent: f.elements.accent.value || $('#accentPick').value, density: f.elements.density.value || 'comfy',
  scale: +f.elements.scale.value || 100, motion: f.elements.motion.checked, descs: f.elements.descs.checked })
async function openSettings(section = 'general') {
  const s = await api.getSettings(), f = $('#settingsForm'), el = f.elements
  el.curseforgeKey.value = s.curseforgeKey || ''; el.modioKey.value = s.modioKey || ''; el.nexusKey.value = s.nexusKey || ''; el.nxmHandler.checked = !!s.nxmHandler
  el.msClientId.value = s.msClientId || ''; el.launcher.value = s.launcher === 'custom' ? 'custom' : 'app'; el.customCmd.value = s.customCmd || ''; el.autoStart.checked = !!s.autoStart; el.updateMode.value = s.updateMode || (s.autoUpdate === false ? 'manual' : 'auto'); el.hardlink.checked = s.deployMode === 'hardlink'; el.rememberLast.checked = s.rememberLast !== false; el.syncOptions.checked = s.syncOptions !== false
  el.showGrp.forEach(c => c.checked = !(s.hideGrp || []).includes(c.value))
  el.githubToken.value = s.githubToken || ''; el.modrinthToken.value = s.modrinthToken || ''; el.maxMem.value = s.launch?.maxMem || ''
  el.theme.value = look.theme; el.density.value = look.density; el.scale.value = look.scale; el.motion.checked = look.motion; el.descs.checked = look.descs
  el.accent.value = look.accent; $('#accentPick').value = look.accent; $('#scaleOut').textContent = look.scale + '%'
  $('#login').hidden = true; showAccounts(); showPlayit(); showSteam(); showGithub(); setDirty = setSaved = false
  setSection(section); $('#settingsDlg').show(); if (section === 'setup') showSetup() // a page over the content, not a pop-up: the rail stays usable
}
// Settings > App > Disk space: what uses space across all profiles, with cleanup buttons.
async function showDiskAll() {
  const el = $('#diskAll'); el.innerHTML = '<span class="muted small">Measuring…</span>'
  const d = await api.diskOverview().catch(() => null); if (!d) return el.innerHTML = '<span class="muted small">Could not measure.</span>'
  const max = Math.max(1, ...d.profiles.map(p => p.size)), leftover = d.profiles.reduce((n, p) => n + p.leftover, 0), cache = d.caches.reduce((n, c) => n + c.size, 0)
  el.innerHTML = `<p class="small">Mod Manager uses <b>${gb(d.total)}</b> on this PC.${d.store.size ? ` Shared mod files are stored once (${gb(d.store.size)}) even when several profiles use them.` : ''}</p>
    <div class="diskbars">${d.profiles.map(p => `<div class="dbar"><span>${esc(p.name)}</span><small>${gb(p.size)}</small><div class="bar"><i data-w="${p.size / max * 100}"></i></div></div>`).join('') || '<p class="muted small">No profiles yet.</p>'}</div>
    ${d.minecraft ? `<p class="muted small">Minecraft game files: ${gb(d.minecraft)} (shared by all Minecraft profiles).</p>` : ''}
    <div class="row">
      <button type="button" class="grow0" data-clean="leftovers" ${leftover ? '' : 'disabled'}>${ic('trash')} Leftovers ${leftover ? gb(leftover) : '0'}</button>
      <button type="button" class="grow0" data-clean="store" ${d.store.unused ? '' : 'disabled'}>${ic('trash')} Unused shared files ${d.store.unused ? gb(d.store.unused) : '0'}</button>
      <button type="button" class="grow0" data-clean="caches" ${cache ? '' : 'disabled'} title="${esc(d.caches.filter(c => c.size).map(c => `${c.label}: ${gb(c.size)}`).join('\n'))}">${ic('trash')} Caches ${cache ? gb(cache) : '0'}</button></div>`
  el.querySelectorAll('[data-w]').forEach(i => i.style.width = i.dataset.w + '%') // CSP blocks inline style attributes
}
$('#diskAll').onclick = async e => {
  const b = e.target.closest('[data-clean]'); if (!b) return
  b.disabled = true; const n = await run(() => api.diskClean(b.dataset.clean))
  if (n != null) toast(`Freed ${gb(n)}`); showDiskAll()
}
const setSection = sec => {
  document.querySelectorAll('.setnav [data-sec]').forEach(b => b.classList.toggle('on', b.dataset.sec === sec))
  document.querySelectorAll('.setbody section').forEach(x => x.hidden = x.dataset.sec !== sec)
  if (sec === 'storage') showDiskAll()
}
$('.setnav').onclick = e => { const b = e.target.closest('[data-sec]'); if (b) setSection(b.dataset.sec), b.dataset.sec === 'setup' && showSetup() }
// Account buttons and cleanup act on their own; every other field is a saved setting.
const LIVE = '#accts, #steamBox, #ghBox, #pitBox, #login, #diskAll, #setupList'
$('#settingsForm').addEventListener('change', e => { if (!e.target.closest(LIVE)) setDirty = true, clearTimeout(setT), setT = setTimeout(saveSettingsNow, 300) })
$('#settingsForm').addEventListener('input', e => {
  if (!e.target.closest(LIVE)) setDirty = true // typed text saves when the field loses focus, or on closing
  if (e.target.id === 'accentPick') $('#settingsForm').elements.accent.forEach(r => r.checked = false)
  if (e.target.closest('[data-sec=appearance]')) { const l = lookFrom($('#settingsForm')); $('#scaleOut').textContent = l.scale + '%'; applyLook(l) }
})
// Not modal any more, so Esc is ours to handle (a dialog opened on top handles its own Esc first).
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#settingsDlg').open && !document.querySelector('dialog[open]:modal')) $('#settingsDlg').close() })
$('#settingsDlg').addEventListener('close', async () => { await saveSettingsNow(); applyLook(look); if (setSaved) toast('Settings saved') })
$('#settingsForm').onsubmit = e => { e.preventDefault(); saveSettingsNow() } // Enter in a text field
async function saveSettingsNow() {
  clearTimeout(setT); if (!setDirty) return
  setDirty = false
  const f = $('#settingsForm'), el = f.elements, l = lookFrom(f)
  if (await run(() => api.saveSettings({ curseforgeKey: el.curseforgeKey.value.trim(), modioKey: el.modioKey.value.trim(), nexusKey: el.nexusKey.value.trim(), nxmHandler: el.nxmHandler.checked,
    msClientId: el.msClientId.value.trim(), launcher: el.launcher.value, customCmd: el.customCmd.value.trim(), autoStart: el.autoStart.checked, updateMode: el.updateMode.value, deployMode: el.hardlink.checked ? 'hardlink' : 'copy', rememberLast: el.rememberLast.checked, syncOptions: el.syncOptions.checked,
    githubToken: el.githubToken.value.trim(), modrinthToken: el.modrinthToken.value.trim(), hideGrp: [...el.showGrp].filter(c => !c.checked).map(c => c.value), launch: { maxMem: el.maxMem.value }, ...l }))) {
    look = l; setSaved = true; Object.keys(gameCache).forEach(k => delete gameCache[k]); searchCache.clear()
  }
}

// New profile dialog
const newType = () => $('#newForm').elements.type.value
async function showGames() {
  const t = newType(), text = $('#gameQ').value.trim()
  if (!PICK_TYPES.includes(t)) return
  $('#gameQ').placeholder = t === 'modpack' ? 'Search Modrinth modpacks' : 'Search games'
  const local = t === 'thunderstore' || t === 'curseforge'
  let list = local ? gameCache[t] : null
  if (!list) {
    $('#games').innerHTML = t === 'gamebanana' && text.length < 2 ? '<p class="muted">Type a game name to search GameBanana</p>' : '<p class="muted">Loading games…</p>'
    if (t === 'gamebanana' && text.length < 2) return
    const mpf = { version: $('#mpVer').value, loader: $('#mpLoader').value }
    list = await run(() => t === 'modpack' ? api.modpacks(text, mpf) : api.games(t, local ? '' : text))
    if (newType() !== t || (!local && $('#gameQ').value.trim() !== text) || (t === 'modpack' && (mpf.version !== $('#mpVer').value || mpf.loader !== $('#mpLoader').value))) return // a newer search is running
    if (!list) return $('#games').innerHTML = `<p class="muted">${t === 'curseforge' ? 'Add your CurseForge API key in Settings first.' : t === 'modio' ? 'Add your mod.io API key in Settings → Mod sites first.' : 'Could not load games.'}</p>`
    if (local) gameCache[t] = list
  }
  if (local) list = list.filter(g => g.name.toLowerCase().includes(text.toLowerCase()))
  $('#games').innerHTML = list.map(g => t === 'modpack'
    ? `<button type="button" class="game pack ${g.id === picked?.id ? 'on' : ''}" data-id="${esc(g.id)}" title="${esc(g.desc)}"><img src="${esc(g.icon || '')}" alt="" loading="lazy"><div><b>${esc(g.name)}</b><small>${esc([g.loaders.join(', '), g.mc, `${fmt(g.downloads)} downloads`].filter(Boolean).join(' · '))}</small></div></button>`
    : `<button type="button" class="game ${g.wide ? 'wide' : ''} ${g.id === picked?.id ? 'on' : ''}" data-id="${esc(g.id)}"><img src="${esc(g.cover || g.icon)}" alt="" loading="lazy"><span>${esc(g.name)}</span></button>`
  ).join('') || `<p class="muted">${t === 'steam' && !text ? 'Type a game name to search Steam' : 'No games found'}</p>`
  $('#games').list = list
}
let gameTimer
$('#gameQ').oninput = () => { clearTimeout(gameTimer); gameTimer = setTimeout(showGames, newType() === 'thunderstore' || newType() === 'curseforge' ? 0 : 350) }
// Custom Minecraft: the name it gets when left empty.
// Horizon follows one Minecraft version; Play moves the profile to the build's own when it changes.
const HORIZON_MC = '26.3'
const namePh = () => { const f = $('#newForm').elements; f.name.placeholder = newType() === 'server' ? `My ${SERVER_KINDS.find(k => k.id === f.srvkind.value)?.name} server` : newType() !== 'modrinth' ? 'My modpack' : f.loader.value === 'horizon' ? 'Horizon' : `Minecraft ${f.version.value}` }
$('#newForm').addEventListener('change', namePh)
const grpOf = t => t === 'modpack' || t === 'modrinth' ? 'g-mc' : t === 'import' ? 'g-import' : t === 'server' ? 'g-srv' : 'g-games'
$('#newForm').onchange = e => { if (e.target.name === 'grp') $(`.subseg [data-g=${e.target.value}] input`).checked = true
  const src = e.target.name === 'type' || e.target.name === 'grp'
  if (src || e.target.matches('#mpVer, #mpLoader')) picked = null, packVers(), src && ($('#gameQ').value = ''), showGames()
  namePh() } // after the group switch picked its type
$('#games').onclick = e => {
  const b = e.target.closest('.game'); if (!b) return
  picked = $('#games').list.find(g => g.id === b.dataset.id)
  document.querySelectorAll('.game').forEach(g => g.classList.toggle('on', g === b))
  if (newType() === 'modpack') packVers(picked.id)
}
// Pack versions of the picked modpack; newest release (matching the filters) preselected.
async function packVers(id) {
  const sel = $('#packVer'); sel.disabled = true; $('#packVerL').classList.toggle('off', !id) // shown once a pack is picked
  sel.innerHTML = `<option value="">${id ? 'Loading versions…' : 'Pick a modpack'}</option>`; if (!id) return
  const vs = await run(() => api.modpackVersions(id)); if (picked?.id !== id || !vs) return
  const want = v => (!$('#mpVer').value || v.mc === $('#mpVer').value) && (!$('#mpLoader').value || v.loader === $('#mpLoader').value)
  const def = vs.find(v => v.type === 'release' && want(v)) || vs.find(want) || vs[0]
  sel.innerHTML = vs.map(v => `<option value="${esc(v.vid)}" ${v === def ? 'selected' : ''}>${esc(v.name)} · Minecraft ${esc(v.mc)} · ${esc(v.loader)}${v.type !== 'release' ? ` (${esc(v.type)})` : ''}</option>`).join('')
  sel.disabled = false
}
async function openNew(mode = 'thunderstore') {
  $('#newForm').reset(); picked = null; $('#impPreview').hidden = true; packVers()
  // Settings → General: kinds the user hid. A hidden default falls to the first kind still shown (Import is never hidden).
  const hide = (await api.getSettings()).hideGrp || []
  document.querySelectorAll('#newForm [name=grp]').forEach(r => r.closest('label').hidden = hide.includes(r.value))
  if (hide.includes(grpOf(mode))) mode = ['g-games', 'g-mc', 'g-srv'].filter(g => !hide.includes(g)).map(g => $(`.subseg [data-g=${g}] input`).value)[0] || 'import'
  $(`[name=type][value=${mode}]`).checked = true; $(`[name=grp][value=${grpOf(mode)}]`).checked = true
  $('#newDlg').showModal(); showGames()
  if (!$('#vers').options.length) await loadVersions()
  namePh()
}
$('#start').onclick = () => openNew()
$('#startImport').onclick = () => openNew('import')

// Starter mod sets (Modrinth slugs) for new Minecraft profiles; mods with no build for that version are skipped.
const TEMPLATES = {
  perf: { fabric: ['sodium', 'lithium', 'ferrite-core', 'entityculling', 'immediatelyfast', 'modernfix'], quilt: ['sodium', 'lithium', 'ferrite-core', 'entityculling', 'modernfix'],
    forge: ['embeddium', 'ferrite-core', 'entityculling', 'modernfix'], neoforge: ['embeddium', 'ferrite-core', 'entityculling', 'modernfix'] },
  plus: { all: ['appleskin', 'jade', 'mouse-tweaks', 'xaeros-minimap'], fabric: ['modmenu'], quilt: ['modmenu'] },
}
async function addTemplate(pid, t, loader) {
  const slugs = [...(TEMPLATES.perf[loader] || []), ...(t === 'plus' ? [...TEMPLATES.plus.all, ...(TEMPLATES.plus[loader] || [])] : [])]
  let ok = 0
  for (const [i, s] of slugs.entries()) {
    toast(`Adding starter mods ${i + 1}/${slugs.length}…`)
    const p = await api.install(pid, 'modrinth', s).catch(() => null)
    if (p) ok++, setProfile(p.profile || p)
  }
  if (cur?.id === pid) render()
  toast(`Added ${ok} starter mods${ok < slugs.length ? ` (${slugs.length - ok} have no build for this version)` : ''}`)
}
async function created(res) {
  $('#newDlg').close(); tab = res.profile ? 'installed' : 'browse'; $('#q').value = ''
  if (res.failed?.length) toast(`Imported, but ${res.failed.length} failed: ${res.failed.join('; ')}`, true)
  else if (res.downloading) toast('Downloading the modpack: its progress is on the Play button')
  else if (res.profile) toast(`Imported ${res.profile.mods.length} mods${res.profile.extra?.length ? ` + ${res.profile.extra.length} configs` : ''}`)
  const p = res.profile || res
  await refresh(p.id)
  if (!p.target && window.platform === 'win32') {
    const f = await api.findGame(p.id).catch(() => null)
    if (f) setProfile(f), render(), toast(`Found game folder: ${f.target}`)
  }
}
async function importWith(btn, fn) {
  const html = btn.innerHTML; btn.disabled = true; btn.textContent = 'Importing…'
  const res = await run(fn)
  btn.disabled = false; btn.innerHTML = html
  if (res) created(res)
}
// Buttons are looked up directly: e.currentTarget is null after an await.
$('#importFile').onclick = async () => {
  const file = await api.openFile(['mmpack', 'mrpack']); if (!file) return
  const name = $('#newForm').elements.name.value.trim()
  importWith($('#importFile'), () => /\.mrpack$/i.test(file) ? api.importInstance(file, name) : api.importFile(file, name))
}
$('#importFolder').onclick = async () => {
  const dir = await api.pickFolder(); if (dir) importWith($('#importFolder'), () => api.importInstance(dir, $('#newForm').elements.name.value.trim()))
}
$('#newForm').onsubmit = async e => {
  e.preventDefault()
  const f = Object.fromEntries(new FormData(e.target)), btn = $('#createBtn'), name = f.name.trim()
  if (f.type === 'server') { // hosted server: made by its kind, then its page opens on Settings (license key, ports…)
    const k = SERVER_KINDS.find(k => k.id === f.srvkind); btn.disabled = true
    const o = await run(() => k.create(name || `My ${k.name} server`)); btn.disabled = false
    if (o) $('#newDlg').close(), await loadHosted(), fvTab = 'settings', k.open(o.id)
    return
  }
  if (PICK_TYPES.includes(f.type) && !picked) return toast(f.type === 'modpack' ? 'Pick a modpack first' : 'Pick a game first', true)
  if (f.type === 'import' && !f.code.trim()) return toast('Paste a share code first', true)
  btn.disabled = true; btn.textContent = f.type === 'import' || f.type === 'modpack' ? 'Installing mods…' : 'Creating…'
  const into = f.type === 'import' && $('#impInto')?.value
  const res = await run(() => into ? api.sync(into, f.code, { remove: !!$('#impRemove')?.checked })
    : f.type === 'import' && /[#/]follow\/\w/.test(f.code) ? api.follow(f.code.match(/[#/]follow\/(\w+)/)[1], name)
    : f.type === 'import' ? api.importCode(f.code, name, cur?.type === 'thunderstore' ? cur.game : null)
    : f.type === 'modpack' ? api.installModpack(picked.id, name, f.packVer)
    : f.type === 'terraria' ? api.createProfile({ name: name || 'Terraria', type: 'terraria', game: 'terraria', gameName: 'Terraria', icon: TERRARIA.icon, banner: TERRARIA.banner })
    : f.type === 'modrinth' && f.loader === 'horizon' ? api.createProfile({ name: name || 'Horizon', type: 'modrinth', mc: { version: HORIZON_MC, loader: 'horizon' } })
    : f.type === 'modrinth' ? api.createProfile({ name: name || `Minecraft ${f.version}`, type: 'modrinth', mc: { version: f.version, loader: f.loader } })
    : api.createProfile({ name: name || picked.name, type: f.type, game: picked.id, gameId: picked.gameId, gameName: picked.name,
      icon: picked.icon || picked.cover, banner: picked.banner || picked.cover }))
  btn.disabled = false; btn.textContent = 'Create'
  if (res) created(res)
  if (res && f.type === 'modrinth' && f.template && !['vanilla', 'horizon'].includes(f.loader)) addTemplate(res.id, f.template, f.loader)
}

// App self-update: one pill in the title bar (Update · 45% · Restart) opens a card with the version, what's new,
// progress and the next step. Uses the native popover (no library); main.js sends available / percent / ready / error.
const upd = {}
const notesText = html => new DOMParser().parseFromString((html || '').replace(/<li[^>]*>/gi, '• ').replace(/<\/(p|h\d|li|ul|ol|div)>|<br\s*\/?>/gi, '\n'), 'text/html')
  .body.textContent.replace(/\n{3,}/g, '\n\n').trim() // DOMParser only parses: nothing in the notes runs
function renderUpd() {
  const b = $('#updBar'), pop = $('#updPop'), pct = upd.pct ?? 0
  b.hidden = !upd.v && !upd.error
  b.className = upd.ready ? 'ready' : upd.error ? 'err' : ''
  b.querySelector('span').textContent = upd.ready ? 'Restart to update' : upd.error ? 'Update failed' : upd.downloading ? `Updating · ${pct}%` : 'Update available'
  pop.innerHTML = `<div class="updhead">${ic(upd.error ? 'alert' : 'up')}<div><b>${upd.error ? 'The update could not download' : `Mod Manager ${esc(upd.v || '')}`}</b>
      <small class="muted">${upd.error ? esc(upd.error) : upd.ready ? 'Ready. Restarting takes a few seconds.' : upd.downloading ? 'Downloading in the background. Keep using the app.' : 'A new version is out.'}</small></div></div>
    ${upd.downloading && !upd.ready && !upd.error ? `<progress max="100" value="${pct}"></progress>` : ''}
    ${upd.notes ? `<h4>What's new</h4><div class="updnotes">${esc(upd.notes)}</div>` : ''}
    <div class="row end"><button type="button" popovertarget="updPop" popovertargetaction="hide">Later</button>
      ${upd.ready ? `<button type="button" class="primary" id="updGo">${ic('refresh')} Restart now</button>`
        : upd.error ? `<button type="button" class="primary" id="updRetry">${ic('refresh')} Try again</button>`
        : upd.downloading ? '' : `<button type="button" class="primary" id="updGet">${ic('download')} Download</button>`}</div>`
}
$('#updPop').onclick = e => {
  const t = e.target.closest('button'); if (!t) return
  if (t.id === 'updGo') api.installUpdate()
  if (t.id === 'updGet') api.downloadUpdate().catch(() => {}), Object.assign(upd, { downloading: true, pct: 0 }), renderUpd()
  if (t.id === 'updRetry') delete upd.error, renderUpd(), api.checkUpdate().catch(() => {})
}
window.onUpdateReady?.((v, notes) => {
  Object.assign(upd, { v, ready: true, notes: notesText(notes) || upd.notes }); delete upd.error; renderUpd() // no popup: the title bar pill says it, and quitting installs it
})
const appUpdateProgress = d => {
  if (upd.ready) return
  if (d.error) upd.error = d.error
  else if (d.available) Object.assign(upd, { v: d.available, notes: notesText(d.notes), downloading: !!d.downloading, pct: 0 }), delete upd.error
  else Object.assign(upd, { downloading: true, pct: d.percent }), delete upd.error
  renderUpd()
}
// After an update: say so once.
api.appVersion?.().then(v => {
  let last; try { last = localStorage.lastVersion; localStorage.lastVersion = v } catch {}
  if (last && last !== v) toast(`Updated to ${v}`)
  $('#appVer').textContent = `Version ${v}`
}).catch(() => {})
$('#checkUpd2').onclick = () => run(async () => {
  const r = await api.checkUpdate()
  toast(r.dev ? 'Updates work in the installed app only' : r.latest && r.latest !== r.current ? `Update ${r.latest} found — see Update at the top` : `You have the latest version (${r.current})`)
})
// Nexus "Mod Manager Download" links
window.onNxm?.(link => run(async () => {
  toast('Downloading from Nexus Mods…')
  const p = await fm(await api.handleNxm(link, cur?.id))
  warn(p); await refresh(p.id); toast(`Installed from Nexus: ${p.mods.at(-1)?.name}`)
}))

// ---- Minecraft launcher UI ----
function playButton() {
  const b = $('#play'), id = cur?.id
  if (!b || !cur) return
  const st = status[id], isRun = running.has(id)
  b.classList.toggle('stop', isRun)
  // Preparing: progress fill + "Cancel" on hover/click; running: Stop.
  const m = st?.match(/(\d+)\/(\d+)/), pct = m ? Math.round(m[1] / m[2] * 100) : null
  b.disabled = false; b.classList.toggle('prep', !!st && !isRun)
  b.style.setProperty('--pct', pct == null ? '0%' : pct + '%')
  b.title = isRun ? 'Stop the game (Ctrl+P)' : st ? 'Cancel' : 'Deploy and start the game (Ctrl+P)'
  b.innerHTML = isRun ? `${ic('stop')} Stop` : st ? `${ic('refresh', 'i spin')} <span id="pplay">${esc(st)}${pct == null ? '' : ` · ${pct}%`}</span><span class="cancel">${ic('x')} Cancel</span>` : `${ic('play')} Play`
}
window.onEvent?.((e, d) => {
  if (e === 'fivem' || e === 'acevo') return d.line ? e === fvKind && d.id === fvSel && fvLogAdd(d.line)
    : e === fvKind ? fvDraw() : SERVER_KINDS.find(k => k.id === e).list().then(l => setHosted(e, l))
  if (e === 'status') {
    if (d.text === null) {
      running.delete(d.pid); delete status[d.pid]
      if (autoFind?.pid === d.pid) {
        const worked = autoFind.worked; autoFind.worked = false; delete started[d.pid]
        if (worked || d.exit) bisectAnswer(d.pid, !worked).then(() => autoNext(d.pid))
        else autoFind = null, toast('Automatic crash finder paused: press It worked / It crashed, or Run automatically again')
      } else if (d.exit) crashHelp(d.pid, d.exit)
      else if (started[d.pid]) crashCheck(d.pid, started[d.pid]) // own launcher command: no exit code, look for a fresh crash report
      delete started[d.pid]
      api.getProfile(d.pid).then(p => { setProfile(p); if (cur?.id === d.pid) $('#pmeta').textContent = meta(cur) }).catch(() => {}) // only the one that stopped
    } else if (d.text === 'Running') running.add(d.pid), delete status[d.pid], started[d.pid] ||= Date.now()
    else status[d.pid] = d.text
    if (cur?.id === d.pid) playButton()
    document.querySelector(`#rail [data-id="${d.pid}"]`)?.classList.toggle('playing', running.has(d.pid))
  }
  if (e === 'dl') dlUpdate(d)
  if (e === 'loginstep') $('#loginStep').textContent = d
  if (e === 'syncprog') {
    const had = syncProg[d.pid]; d.text ? syncProg[d.pid] = { text: d.text, pct: d.pct } : delete syncProg[d.pid]
    if (cur?.id === d.pid && tab === 'server' && srvTab === 'sync') { const b = $('#syncBar'); b && d.text ? b.outerHTML = syncBar(d.pid) : !!had !== !!d.text && showServer() }
  }
  if (e === 'group' && d.changes.length) api.getProfile(d.pid).then(p => { if (p) groupResult({ profile: p, changes: d.changes }, true) }).catch(() => {})
  if (e === 'toast') toast(d.text, d.error, d.updates && cur?.id === d.pid && { label: 'Check updates', fn: async () => { tab = 'installed'; await render(); checkUpdates() } })
  if (e === 'steamLogin' && $('#steamDlg').open) { steamDlgClose(); toast('Connected to Steam') }
  if (e === 'profileGone') refresh(cur?.id === d.id ? null : cur?.id) // a modpack download that failed or was cancelled
  if (e === 'profile') { setProfile(d); if (cur?.id === d.id && cfQueue) cfNext(); else if (cur?.id === d.id && tab === 'installed') render() } // the Workshop window's button shows progress
  if (e === 'appUpdate') appUpdateProgress(d)
  if (e === 'sstatus') loadServers()
  if (e === 'sstats' && cur?.id === d.pid && tab === 'server' && $('#sstats')) $('#sstats').innerHTML = statsHtml(d.stats, +$('#sstats').dataset.max)
  if ((e === 'slog' || e === 'sstatus') && cur?.id === d.pid && tab === 'server') e === 'slog' ? appendTo($('#slog'), d.line) : srvTab !== 'settings' && showServer()
  if (e === 'log' && autoFind?.pid === d.pid && !autoFind.worked && MENU.test(d.line)) autoFind.worked = true, api.stop(d.pid)
  if (e === 'log' && cur?.id === d.pid && tab === 'logs' && $('#logsel')?.value === 'live') appendLog(d.line)
})

const logClass = l => /ERROR|Exception|FATAL/.test(l) ? 'e' : /WARN/.test(l) ? 'w' : ''
// Log lines arrive in bursts: added once per frame (one layout), not one layout per line, which froze the window.
const logQ = new Map()
function logBatch(v, line) {
  const q = logQ.get(v); if (q) return q.push(line)
  logQ.set(v, [line])
  requestAnimationFrame(() => {
    const lines = logQ.get(v); logQ.delete(v)
    if (!v.isConnected) return
    const stick = v.scrollTop + v.clientHeight >= v.scrollHeight - 30, f = document.createDocumentFragment()
    for (const l of lines.slice(-5000)) { const d = document.createElement('div'); d.textContent = l; d.className = logClass(l); f.append(d) }
    v.append(f)
    for (let n = v.childElementCount - 5000; n > 0; n--) v.firstChild.remove()
    if (stick) v.scrollTop = v.scrollHeight
  })
}
const appendLog = line => { const v = $('#logview'); if (v) logBatch(v, line) }
// Startup time (recorded when the game closes, see recordStartup in core.js); a clearly slower start names the mods added since the fastest one.
function startupCard() {
  const s = cur.startup || []
  if (!s.length) return '<div class="card"><p class="muted small">Startup time shows here after you play once (measured from the game log).</p></div>'
  const last = s.at(-1), best = s.slice(0, -1).reduce((b, x) => !b || x.secs < b.secs ? x : b, null)
  let slow = ''
  if (best && last.secs >= best.secs * 1.2 && last.secs - best.secs >= 5) {
    const was = new Set(best.mods), added = last.mods.filter(id => !was.has(id)).map(id => cur.mods.find(m => m.id === id)?.name || id)
    slow = `<p class="small">${last.secs - best.secs} s slower than your fastest start (${best.secs} s).${added.length ? ` Added since then: <b>${esc(added.slice(0, 8).join(', '))}</b>${added.length > 8 ? ` and ${added.length - 8} more` : ''}.` : ''}</p>`
  }
  return `<div class="card"><b>Startup time: ${last.secs} s</b> <span class="muted small">to the main menu · last starts: ${s.slice(-8).map(x => x.secs + ' s').join(', ')}</span>${slow}</div>`
}
// ---- Fix everything: every repair the app can do, as a checklist ----
async function openFix() {
  const id = cur.id, steps = await run(() => api.fixPlan(id)); if (!steps) return
  if (!steps.length) return toast('Nothing here can be fixed automatically: the problems left need a choice from you')
  $('#fixList').innerHTML = steps.map(s => `<label class="setrow fixrow"><div><b>${esc(s.text)}</b><small>${esc(s.why)}</small></div>
    ${s.kind === 'none' ? '<span class="tag warn">You</span>' : `<input type="checkbox" class="switch" data-fix="${esc(s.key)}" checked>`}</label>`).join('')
  const n = () => { const k = $('#fixList').querySelectorAll('[data-fix]:checked').length; $('#fixGo').textContent = `Fix ${k} problem${k === 1 ? '' : 's'}`; $('#fixGo').disabled = !k }
  $('#fixList').onchange = n; n(); $('#fixDlg').showModal()
}
$('#fixGo').onclick = async () => {
  const id = cur.id, keys = [...$('#fixList').querySelectorAll('[data-fix]:checked')].map(c => c.dataset.fix), b = $('#fixGo')
  b.disabled = true; b.innerHTML = `${ic('refresh', 'i spin')} Fixing…`
  await api.snapshot(id, 'Before Fix everything').catch(() => {})
  const r = await run(() => api.fixApply(id, keys)); $('#fixDlg').close()
  if (!r) return
  setProfile(r.profile); if (cur?.id === id && tab === 'installed') showInstalled()
  toast(`Fixed ${r.done.length} problem${r.done.length === 1 ? '' : 's'}${r.failed.length ? `, ${r.failed.length} failed` : ''}`, !!r.failed.length)
  r.failed.forEach(f => toast(f, true))
}

// ---- Configs: mod settings as forms (or text), search across every config ----
// cfgWhere 'server': the same editor in Server > Configs, on a server pack's own config folder.
let cfgFile = null, cfgQ = '', cfgData = null, cfgWhere = ''
const cfgOn = () => cfgWhere ? tab === 'server' && srvTab === 'configs' : tab === 'configs'
async function showConfigs(where = '') {
  if (where !== cfgWhere) cfgWhere = where, cfgQ = '', cfgFile = null
  const id = cur.id, files = await api.configs(id, where).catch(() => []), host = where ? $('#spane') : $('#list')
  if (cur.id !== id || !cfgOn() || !host) return
  if (!files.length) return host.innerHTML = `<div class="hint">${ic('wrench')}<b>No config files yet</b><span>${where ? 'Mods write their configs the first time the server starts. Start it once, then come back.' : 'Mods write their configs the first time the game starts with them. Play once, then come back.'}</span></div>`
  if (!files.some(f => f.rel === cfgFile)) cfgFile = files[0].rel, cfgData = null
  host.innerHTML = `<div class="cfg"><aside class="cfgside"><div class="search">${ic('search')}<input id="cfgQ" type="search" placeholder="Search all settings" value="${esc(cfgQ)}" autocomplete="off"></div>
      <div id="cfgFiles" class="cfgfiles"></div></aside><section id="cfgPane" class="cfgpane"><div class="skel"></div></section></div>`
  $('#cfgFiles').dataset.files = JSON.stringify(files)
  cfgQ ? cfgSearch() : drawCfgFiles(files)
  openCfg(cfgFile)
}
const drawCfgFiles = files => { $('#cfgFiles').innerHTML = files.map(f => { const i = f.rel.lastIndexOf('/'); return `<button type="button" class="cfgf ${f.rel === cfgFile ? 'on' : ''}" data-cfg="${esc(f.rel)}" title="${esc(f.rel)}">
  <span>${esc(f.rel.slice(i + 1))}${i > 0 ? `<small>${esc(f.rel.slice(0, i))}</small>` : ''}</span>${f.edited ? '<i class="dot on" title="You changed this file"></i>' : ''}</button>` }).join('') }
let cfgSearchT
async function cfgSearch() {
  const id = cur.id, q = cfgQ.trim()
  if (!q) return drawCfgFiles(JSON.parse($('#cfgFiles').dataset.files))
  const hits = await api.configSearch(id, q, cfgWhere).catch(() => [])
  if (cur.id !== id || !cfgOn() || cfgQ.trim() !== q) return
  $('#cfgFiles').innerHTML = hits.map(h => `<button type="button" class="cfgf" data-cfg="${esc(h.rel)}" ${h.id ? `data-fid="${esc(h.id)}"` : ''}><span>${esc(h.key)}<small>${esc(h.rel)}${h.section ? ' · ' + esc(h.section) : ''}${h.line ? ' · line ' + h.line : ''}</small></span></button>`).join('')
    || '<p class="muted small">Nothing found.</p>'
}
async function openCfg(rel, focusId) {
  const id = cur.id, d = await run(() => api.configRead(id, rel, cfgWhere)); if (!d || cur.id !== id || !cfgOn()) return
  cfgFile = rel; cfgData = d
  document.querySelectorAll('.cfgf').forEach(b => b.classList.toggle('on', b.dataset.cfg === rel && !b.dataset.fid))
  const control = f => {
    const a = `data-fid="${esc(f.id)}"`
    if (f.type === 'bool') return `<input type="checkbox" class="switch" ${a} ${/^true$/i.test(f.value) ? 'checked' : ''}>`
    if (f.type === 'enum') return `<select ${a}>${[...new Set([...f.options, f.value])].map(o => `<option ${o === f.value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
    if (f.type === 'num') return `<input type="number" class="num" ${a} value="${esc(f.value)}" ${f.min != null ? `min="${f.min}" max="${f.max}"` : ''} step="any">`
    return `<input class="cfgtext" ${a} value="${esc(f.value)}">`
  }
  const row = f => {
    const changed = f.orig !== undefined && f.orig !== f.value, notDef = f.def != null && f.def !== '' && f.def !== f.value
    return `<div class="setrow ${changed ? 'changed' : ''}" data-row="${esc(f.id)}"><div><b>${esc(f.key)}</b>${f.desc ? `<small>${esc(f.desc)}</small>` : ''}
      ${changed ? `<small class="was">Changed by you, was <code>${esc(f.orig)}</code> <button type="button" class="linkish" data-undo="${esc(f.id)}" data-v="${esc(f.orig)}">Undo</button></small>`
        : notDef ? `<small class="was">Default <code>${esc(f.def)}</code> <button type="button" class="linkish" data-undo="${esc(f.id)}" data-v="${esc(f.def)}">Reset</button></small>` : ''}</div>${control(f)}</div>`
  }
  const groups = {}; for (const f of d.fields) (groups[f.section] ||= []).push(f)
  const warn = cfgWhere ? '<p class="muted small">Changes apply the next time the server starts.</p>' : running.has(id) ? '<div class="banner warn">' + ic('alert') + '<div><b>The game is running</b><p>Some games rewrite their configs when they close. Change settings while it is closed.</p></div></div>' : ''
  $('#cfgPane').innerHTML = `<div class="cfghead"><b>${esc(rel)}</b><small class="muted">${d.fields.length ? `${d.fields.length} settings` : 'Edited as text'}</small></div>${warn}
    ${d.fields.length ? Object.entries(groups).map(([s, fs]) => `${s ? `<h4>${esc(s)}</h4>` : ''}<div class="setcard">${fs.map(row).join('')}</div>`).join('')
      : `<textarea id="cfgText" spellcheck="false">${esc(d.text)}</textarea>`}
    <div class="savebar" id="cfgBar" hidden><span>Unsaved changes</span><button type="button" class="linkish" id="cfgDiscard">Discard</button><button type="button" class="primary" id="cfgSave">Save</button></div>`
  if (focusId) { const r = $(`#cfgPane [data-row="${CSS.escape(focusId)}"]`); if (r) r.scrollIntoView({ block: 'center' }), r.classList.add('flash') }
}
const cfgVal = el => el.type === 'checkbox' ? String(el.checked) : el.value
$('#list').addEventListener('input', e => {
  if (!cfgOn()) return
  if (e.target.id === 'cfgQ') { cfgQ = e.target.value; clearTimeout(cfgSearchT); cfgSearchT = setTimeout(cfgSearch, 250); return }
  if (e.target.closest('#cfgPane') && (e.target.dataset.fid || e.target.id === 'cfgText')) $('#cfgBar').hidden = false
})
$('#list').addEventListener('change', e => { if (cfgOn() && e.target.closest('#cfgPane') && e.target.dataset.fid) $('#cfgBar').hidden = false })
$('#list').addEventListener('click', async e => {
  if (!cfgOn()) return
  const f = e.target.closest('[data-cfg]'); if (f) return openCfg(f.dataset.cfg, f.dataset.fid)
  const u = e.target.closest('[data-undo]')
  if (u) { const el = $(`#cfgPane [data-fid="${CSS.escape(u.dataset.undo)}"]`); if (el.type === 'checkbox') el.checked = /^true$/i.test(u.dataset.v); else el.value = u.dataset.v; $('#cfgBar').hidden = false; return }
  if (e.target.id === 'cfgDiscard') return openCfg(cfgFile)
  if (e.target.id === 'cfgSave') {
    const id = cur.id, changes = {}
    for (const el of document.querySelectorAll('#cfgPane [data-fid]')) { const was = cfgData.fields.find(x => x.id === el.dataset.fid); if (was && cfgVal(el) !== (was.type === 'bool' ? String(/^true$/i.test(was.value)) : was.value)) changes[el.dataset.fid] = cfgVal(el) }
    const d = await run(() => api.configSave(id, cfgFile, $('#cfgText') ? { text: $('#cfgText').value } : { changes }, cfgWhere))
    if (d) toast('Config saved'), openCfg(cfgFile), $('.cfgf.on .dot') || api.configs(id, cfgWhere).then(fs => { $('#cfgFiles').dataset.files = JSON.stringify(fs); if (!cfgQ) drawCfgFiles(fs) })
  }
})

async function showLogs() {
  const files = await run(() => api.logFiles(cur.id)) || []
  $('#list').innerHTML = startupCard() + `<div class="logbar"><select id="logsel"><option value="live">Live game output</option>${files.map(f => `<option value="${esc(f.rel)}">${esc(f.rel)} — ${new Date(f.time).toLocaleString()}</option>`).join('')}</select>
    <button id="logcopy">${ic('copy')} Copy</button><button id="logshare">${ic('share')} Share</button><button id="logdir">${ic('folder')} Folder</button></div><div id="logview"></div>`
  const load = async () => {
    const v = $('#logview'); v.textContent = ''
    const sel = $('#logsel').value
    const lines = sel === 'live' ? await api.getLog(cur.id) : (await run(() => api.readLog(cur.id, sel)) || '').split(/\r?\n/)
    v.innerHTML = lines.map(l => `<div class="${logClass(l)}">${esc(l)}</div>`).join('') || '<div>No output yet. Press Play.</div>'
    v.scrollTop = v.scrollHeight
  }
  $('#logsel').onchange = load
  $('#logcopy').onclick = () => navigator.clipboard.writeText($('#logview').innerText).then(() => toast('Log copied'))
  $('#logdir').onclick = () => api.openProfileFolder(cur.id, 'logs')
  $('#logshare').onclick = async () => {
    if (!await sure('Upload the game log to mclo.gs (public link)? Logs can contain your username and paths.')) return
    const url = await run(() => api.shareLog(cur.id, 'game')); if (url) navigator.clipboard.writeText(url), toast(`Log link copied: ${url}`)
  }
  load()
}

async function showWorlds() {
  const id = cur.id, w = await run(() => api.worlds(id)), bk = await api.worldBackups(id).catch(() => [])
  if (cur.id !== id || tab !== 'worlds') return
  if (!w) return $('#list').innerHTML = `<div class="hint">${ic('alert')}Couldn't read the worlds.</div>`
  $('#list').innerHTML = `<div class="section"><h4>SINGLEPLAYER</h4><div class="wgrid">${w.worlds.map(x => `<div class="world">
      ${x.icon ? `<img src="${x.icon}" alt="">` : '<div class="noicon"></div>'}<div><b>${esc(x.name)}</b><small>${new Date(x.modified).toLocaleDateString()}</small></div>
      <button class="icon" data-wbackup="${esc(x.name)}" title="Back up this world">${ic('download')}</button><button class="icon" data-wserver="${esc(x.name)}" title="Use this world on my server">${ic('server')}</button><button data-world="${esc(x.name)}" title="Play this world">${ic('play')}</button></div>`).join('') || '<p class="muted">No worlds yet.</p>'}</div>
    <label class="check"><input type="checkbox" class="switch" id="autoBackup" ${cur.backupWorlds ? 'checked' : ''}> <span title="Changed worlds are copied before every Play; the newest 10 per world are kept">Back up worlds before Play</span></label></div>
    ${bk.length ? `<div class="section"><h4>WORLD BACKUPS</h4>${bk.slice(0, 30).map(b => `<div class="acct"><b>${esc(b.world)}</b><span class="muted small">${new Date(b.time).toLocaleString()} · ${gb(b.size)}</span>
      <button data-wrestore="${esc(b.file)}">Restore</button></div>`).join('')}</div>` : ''}
    <div class="section"><h4>SERVERS</h4><div class="wgrid">${w.servers.map(x => `<div class="world"><div class="noicon"></div><div><b>${esc(x.name)}</b><small>${esc(x.ip)}</small></div>
      <button data-server="${esc(x.ip)}" title="Join">${ic('play')}</button><button class="icon" data-rmserver="${esc(x.ip)}" title="Remove">${ic('trash')}</button></div>`).join('') || '<p class="muted">No servers saved.</p>'}</div>
    <details class="more"><summary>Add server</summary><div class="row addsrv"><input name="sip" placeholder="Server address, e.g. play.example.com" maxlength="120"><input name="sname" placeholder="Name (optional)" maxlength="40"><button id="addServer">${ic('plus')} Add</button></div></details></div>
    <button id="savesdir">${ic('folder')} Open saves folder</button>`
  // Screenshots load after the rest: thumbnails take a moment.
  const shots = await api.screenshots(id).catch(() => [])
  if (cur.id !== id || tab !== 'worlds' || !shots.length) return
  $('#list .section').insertAdjacentHTML('afterend', `<div class="section"><h4>SCREENSHOTS</h4><div class="shots">${shots.map(s => `<button type="button" class="shot" data-shot="${esc(s.name)}" title="${esc(s.name)} · ${new Date(s.time).toLocaleString()}"><img src="${s.thumb}" alt=""></button>`).join('')}</div>
    <button id="shotdir">${ic('folder')} Open screenshots folder</button></div>`)
}

// Singleplayer world → server: friends keep their items, the host's own come along too (needs the host's account or name).
async function worldToServer(id, name) {
  const accts = await api.accounts().catch(() => []), acct = accts.find(a => a.active) || accts[0]
  let player = null
  if (!acct) { player = await ask('Your Minecraft name (so your own items come along)', ''); if (player === null) return }
  if (!await sure(`Use "${name}" as this profile's server world?\n\nYour singleplayer copy stays as it is. If the server already has a world, it is backed up first (Server → Backups).`)) return
  const r = await run(() => api.worldToServer(id, name, { player: player || undefined })); if (!r) return
  toast(`"${name}" is now the server world${r.host ? `, with ${r.host}'s items` : ''}${r.backup ? '. The old one is in Backups' : ''}`)
  if (r.warn) toast(r.warn, true)
  if (cur?.id === id) tab = 'server', srvTab = 'console', render()
}

// Options save as you change them (no Save button). Rare launch settings sit under Advanced.
const SIZES = { '': 'Default (854 × 480)', '1280x720': '1280 × 720', '1600x900': '1600 × 900', '1920x1080': '1920 × 1080', full: 'Fullscreen' }
const vanillaBtn = `<button type="button" id="playVanilla" title="Takes this profile's files out of the game folder and starts the game. Deploy or Play brings the mods back.">${ic('play')} Play without mods</button>`
async function showOptions() {
  const o = cur.launch || {}
  if (cur.type !== 'modrinth') return $('#list').innerHTML = `<form class="opts" id="optsForm">
    <label>LAUNCH OPTIONS <span class="muted small">(Steam, used by Play)</span><input name="args" value="${esc(o.args || '')}" placeholder="-windowed -nosplash"></label>
    ${cur.type === 'steam' ? '' : `<label class="check"><input type="checkbox" id="autoDep" class="switch" ${cur.autoDeploy ?? isDeadlock(cur) ? 'checked' : ''}> Deploy automatically after every change <span class="muted small">(so starting the game from Steam has your mods too)</span></label>`}
    <div class="row">${vanillaBtn}</div></form>` + await gameExtras() + diskBox, showDisk()
  const [javas, ram] = await Promise.all([api.javaList().catch(() => []), api.serverStatus(cur.id).then(s => s.ram, () => 8192)])
  const size = o.fullscreen ? 'full' : o.width ? `${o.width}x${o.height || 480}` : '', sizes = { ...SIZES, ...(size in SIZES ? {} : { [size]: size.replace('x', ' × ') }) }
  const custom = o.java && !javas.some(j => j.path === o.java), adv = ['minMem', 'jvmArgs', 'env', 'preLaunch', 'wrapper', 'postExit'].some(k => o[k])
  $('#list').innerHTML = `<form class="opts" id="optsForm">
    <label>MEMORY <span id="memOut" class="muted">${memText(+o.maxMem)}</span><input name="maxMem" type="range" min="0" max="${Math.max(2048, Math.floor(ram * 0.75 / 512) * 512)}" step="512" value="${+o.maxMem || 0}"></label>
    <div class="row"><label>WINDOW<select name="size">${Object.entries(sizes).map(([k, l]) => `<option value="${k}" ${k === size ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>JAVA <select id="javaPick"><option value="">Automatic (recommended)</option>${javas.map(j => `<option value="${esc(j.path)}" ${o.java === j.path ? 'selected' : ''} title="${esc(j.path)}">${esc(j.label)}</option>`).join('')}<option value="custom" ${custom ? 'selected' : ''}>Custom path…</option></select>
      <input name="java" value="${esc(o.java || '')}" placeholder="Path to java / javaw.exe" ${custom ? '' : 'hidden'}></label></div>
    <details class="more" ${adv ? 'open' : ''}><summary>Advanced</summary>
      <label>MIN MEMORY (MB)<input name="minMem" type="number" min="256" step="256" value="${o.minMem || ''}" placeholder="512"></label>
      <label>JVM ARGUMENTS<input name="jvmArgs" value="${esc(o.jvmArgs || '')}" placeholder="-XX:+UseG1GC"></label>
      <label>ENVIRONMENT VARIABLES <span class="muted small">(KEY=value per line)</span><textarea name="env" rows="2">${esc(o.env || '')}</textarea></label>
      <label>WRAPPER COMMAND<input name="wrapper" value="${esc(o.wrapper || '')}" placeholder="e.g. gamemoderun"></label>
      <div class="row"><label>BEFORE LAUNCH<input name="preLaunch" value="${esc(o.preLaunch || '')}"></label><label>AFTER EXIT<input name="postExit" value="${esc(o.postExit || '')}"></label></div>
    </details>
    <div class="row">${vanillaBtn}<button type="button" id="optRepair">${ic('wrench')} Repair</button><button type="button" id="optExport">${ic('file')} Export .mrpack</button>
      <button type="button" id="optDup">${ic('copy')} Duplicate</button><button type="button" id="optDir">${ic('folder')} Open folder</button></div>
    <p class="muted small">${esc(cur.mc.loader)} ${esc(cur.mc.loaderVersion || '(latest on first launch)')} · ${esc(cur.target)}</p></form>` + diskBox
  showDisk()
}
const memText = mb => mb ? `${(mb / 1024).toFixed(1)} GB` : 'Auto (by how many mods are on)'
const diskBox = `<div class="opts"><h4 class="muted">DISK SPACE</h4><div class="row" id="disk"><span class="muted small">Measuring…</span></div></div>`
async function showDisk() {
  const id = cur.id, d = await api.diskUsage(id).catch(() => null), el = $('#disk')
  if (!d || !el || cur.id !== id) return
  el.innerHTML = `<span class="small">This profile uses <b>${gb(d.total)}</b> (downloaded mods ${gb(d.mods)}).${d.orphans.length ? ` <b>${gb(d.orphanSize)}</b> is left over from removed or failed installs.` : ' Nothing to clean up.'}</span>
    ${d.orphans.length ? `<button type="button" id="diskClean" class="grow0">${ic('trash')} Clean up</button>` : ''}`
}

$('#list').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return
  const id = cur.id
  if (t.dataset.world || t.dataset.server) {
    if (running.has(id) || status[id]) return toast('Already running', true)
    return run(() => startGame(id, t.dataset.world ? { world: t.dataset.world } : { server: t.dataset.server }))
  }
  if (t.dataset.wbackup) { t.disabled = true; if (await run(() => api.worldBackup(id, t.dataset.wbackup))) toast(`${t.dataset.wbackup} backed up`); return showWorlds() }
  if (t.dataset.wrestore && await sure('Restore this backup? The world as it is now is kept, renamed "(before restore …)".')) { const w = await run(() => api.worldRestore(id, t.dataset.wrestore)); if (w) toast(`${w} restored`), showWorlds(); return }
  if (t.dataset.rmserver) { const w = await run(() => api.removeServer(id, t.dataset.rmserver)); if (w) showWorlds(); return }
  if (t.id === 'addServer') {
    const f = t.closest('.section'), name = f.querySelector('[name=sname]').value.trim(), ip = f.querySelector('[name=sip]').value.trim()
    if (!ip) return toast('Type the server address', true)
    if (await run(() => api.addServer(id, name || ip, ip))) showWorlds(), toast('Server saved — it also shows in Minecraft\'s Multiplayer list')
    return
  }
  if (t.id === 'savesdir') api.openProfileFolder(id, 'saves')
  if (t.dataset.wserver) return worldToServer(id, t.dataset.wserver)
  if (t.id === 'shotdir') api.openProfileFolder(id, 'screenshots')
  if (t.dataset.shot) api.openScreenshot(id, t.dataset.shot)
  if (t.id === 'optRepair') { t.disabled = true; await run(() => api.repair(id)) && toast('Game files repaired'); t.disabled = false }
  if (t.id === 'optExport') { const f = await api.saveFile(`${cur.name.replace(/[^\w -]/g, '')}.mrpack`, 'mrpack'); if (f) { const n = await run(() => api.exportMrpack(id, f)); if (n != null) toast(`Exported (${n} Modrinth downloads, rest bundled)`) } }
  if (t.id === 'optDup') { const p = await run(() => api.duplicate(id)); if (p) await refresh(p.id), toast('Duplicated') }
  if (t.id === 'optDir') api.openProfileFolder(id)
  if (t.id === 'playVanilla') run(async () => {
    if (cur.type !== 'modrinth') { await api.launch(id, { vanilla: true }); return toast('Starting the game without mods') }
    status[id] = 'Preparing…'; playButton()
    try { await api.play(id, {}, { vanilla: true }); running.add(id) } finally { if (!running.has(id)) delete status[id]; playButton() }
  })
  if (t.id === 'srvStart') serverStart(t)
  if (t.id === 'srvStop') api.serverStop(id)
  if (t.id === 'srvShare') { t.disabled = true; const a = await run(() => api.serverShare(id)); t.disabled = false; if (a) { const sp = profiles.find(p => p.id === id); if (sp) sp.server = { ...sp.server, autoPublic: true }; showServer() } }
  if (t.id === 'srvInvite') { const c = await run(() => api.inviteCode(id)); if (c) navigator.clipboard.writeText(LINK + c).then(() => toast('Invite link copied — friends get the mods and the server in their list')) }
  if (t.dataset.copyText) navigator.clipboard.writeText(t.dataset.copyText).then(() => toast('Copied'))
})
const saveOptions = async form => {
  const { size, ...f } = Object.fromEntries(new FormData(form))
  if (size !== undefined) { const [w, h] = size.split('x'); Object.assign(f, size === 'full' ? { fullscreen: true } : { width: w, height: h }) }
  if ($('#javaPick') && $('#javaPick').value !== 'custom') f.java = $('#javaPick').value
  const p = await run(() => api.updateProfile(cur.id, { launch: f })); if (p) setProfile(p), toast('Saved')
}
$('#list').addEventListener('submit', e => { if (e.target.id === 'optsForm') e.preventDefault(), saveOptions(e.target) })
$('#list').addEventListener('change', async e => {
  if (e.target.id === 'autoDep') { const p = await run(() => api.updateProfile(cur.id, { autoDeploy: e.target.checked })); if (p) setProfile(p), toast(e.target.checked ? 'Mods deploy by themselves after each change' : 'Press Deploy or Play to update the game folder'); return }
  const f = e.target.closest('#optsForm'); if (f && !(e.target.id === 'javaPick' && e.target.value === 'custom')) saveOptions(f) })
$('#list').addEventListener('input', e => { if (e.target.name === 'maxMem' && e.target.closest('#optsForm')) $('#memOut').textContent = memText(+e.target.value) })


// Local files: button + drag and drop
const addPaths = paths => paths.length && run(async () => { let p; for (const f of paths) p = await fm(await api.addLocal(cur.id, [f])), warn(p); setProfile(p); tab = 'installed'; render(); toast(paths.some(f => /\.mrpack$/i.test(f)) ? packMsg(p.packUpdate) : `Added ${paths.length} file(s)`) })
const packMsg = u => `${u.name} ${u.version || ''}: ${[[u.added, 'new'], [u.updated, 'updated'], [u.removed, 'removed']].map(([l, w]) => `${l.length} ${w}`).join(', ')}, ${u.kept} unchanged`
  + (u.newer.length ? ` · kept your newer ${u.newer.join(', ')}` : '') + (u.updated.length ? ` · ${u.updated.slice(0, 3).join('; ')}${u.updated.length > 3 ? '…' : ''}` : '')
// Paste a list: Modrinth / Thunderstore links become IDs; anything else is tried as an ID, then as a search (top result).
$('#pasteList').onclick = () => { $('#pasteText').value = ''; $('#pasteDlg').showModal() }
const lineId = l => l.match(/modrinth\.com\/\w+\/([\w.-]+)/)?.[1] || (([, ns, n]) => ns && `${ns}-${n}`)(l.match(/thunderstore\.io\/c\/[\w-]+\/p\/([\w.-]+)\/([\w.-]+)/) || [])
$('#pasteForm').onsubmit = async e => {
  e.preventDefault(); $('#pasteDlg').close()
  const id = cur.id, src = defSrc(cur), b = $('#pasteList'), label = b.lastChild.textContent, failed = []
  const lines = [...new Set($('#pasteText').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean))].slice(0, 200)
  b.disabled = true
  for (const [i, l] of lines.entries()) {
    b.lastChild.textContent = ` Installing ${i + 1}/${lines.length}…`
    let p = await api.install(id, src, lineId(l) || l).catch(() => null)
    if (!p) { const hit = (await api.search(id, src, l, 1, { kind: 'mod', categories: [] }).catch(() => null))?.items?.[0]; if (hit) p = await api.install(id, src, hit.id).catch(() => null) }
    p = await fm(p)
    if (p) setProfile(p), warn(p); else failed.push(l)
  }
  b.disabled = false; b.lastChild.textContent = label
  if (cur?.id === id) tab = 'installed', render()
  toast(failed.length ? `Installed ${lines.length - failed.length} of ${lines.length}. Not found: ${failed.join(', ')}` : `Installed ${lines.length} mod${lines.length === 1 ? '' : 's'}`, !!failed.length)
}
$('#addFiles').onclick = () => $('#fileInput').click()
$('#steamImport').onclick = async () => {
  const b = $('#steamImport'), label = b.lastChild.textContent; b.disabled = true; b.lastChild.textContent = ' Importing…'
  const r = await run(() => api.importSteam(cur.id)); b.disabled = false; b.lastChild.textContent = label
  if (!r) return
  setProfile(r.profile); render()
  toast(!r.added.length && !r.failed.length ? 'No new Steam Workshop mods: subscribe in Steam first, or they are already here'
    : `Imported ${r.added.length} mod${r.added.length === 1 ? '' : 's'} from Steam${r.failed.length ? `, ${r.failed.length} failed: ${r.failed[0]}` : ''}. Unsubscribe in Steam if the game loads them twice.`, !!r.failed.length)
}
$('#fileInput').onchange = e => { addPaths([...e.target.files].map(filePath)); e.target.value = '' }
// The overlay hides once dragover stops (it fires every few ms while a drag is over the window): counting
// dragenter/dragleave got stuck when the page re-rendered under the cursor mid-drag.
let dragHide
const dropOff = () => { clearTimeout(dragHide); $('#drop').hidden = true }
document.addEventListener('dragover', e => { e.preventDefault()
  if (cur && e.dataTransfer.types.includes('Files')) $('#drop').hidden = false, clearTimeout(dragHide), dragHide = setTimeout(dropOff, 300) })
document.addEventListener('dragleave', e => { if (!e.relatedTarget) dropOff() }) // left the window
document.addEventListener('drop', e => { e.preventDefault(); dropOff(); const paths = [...e.dataTransfer.files].map(filePath)
  // No profile open: a dropped .mrpack becomes a new instance.
  if (cur) addPaths(paths); else for (const f of paths.filter(f => /\.mrpack$/i.test(f))) run(() => api.importInstance(f, '')).then(r => r && created(r)) })

// Drag and drop reordering: installed mods (load order: lower wins) and profiles on the rail (Discord-style; dropping next to a grouped profile joins its group).
// The slot nearest the pointer (anywhere over the list / rail, gaps and the top included): [element, after?]
const nearest = (sel, y) => { const all = [...document.querySelectorAll(sel)]; const i = all.findIndex(el => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2 }); return i < 0 ? [all.at(-1), true] : [all[i], false] }
const dropMark = ([el, after]) => { dropClear(true); el?.classList.add(after ? 'dropa' : 'dropb') }
const dropClear = keepDrag => document.querySelectorAll(keepDrag ? '.dropa, .dropb' : '.dropa, .dropb, .dragging').forEach(x => x.classList.remove('dropa', 'dropb', ...(keepDrag ? [] : ['dragging'])))
let modDrag, railDrag
$('#list').addEventListener('dragstart', e => { const el = tab === 'installed' && e.target.closest?.('.mod[draggable=true]'); if (el) modDrag = el.dataset.id, e.dataTransfer.effectAllowed = 'move', el.classList.add('dragging') })
$('#list').addEventListener('dragover', e => { if (modDrag) e.preventDefault(), dropMark(nearest('#list .mod:not([hidden])', e.clientY)) })
$('#list').addEventListener('drop', async e => {
  const id = modDrag, [el, after] = id ? nearest('#list .mod:not([hidden])', e.clientY) : []; if (!el) return
  e.preventDefault(); e.stopPropagation(); modDrag = null; dropClear()
  if (el.dataset.id === id) return
  const ids = cur.mods.map(m => m.id).filter(x => x !== id), i = ids.indexOf(el.dataset.id)
  const p = await run(() => api.moveMod(cur.id, id, after ? el.dataset.id : i > 0 ? ids[i - 1] : null))
  if (p) setProfile(p), showInstalled(), toast('Order changed — lower in the list wins. Deploy to apply')
})
// Profiles on the rail are reordered with plain pointer events: the browser's drag and drop did not work there on Windows.
let railPress
$('#rail').addEventListener('pointerdown', e => { const b = e.button === 0 && e.target.closest('[data-id]'); if (b) railPress = { id: b.dataset.id, y: e.clientY } })
document.addEventListener('pointermove', e => {
  if (!railPress) return
  if (!railDrag) { if (Math.abs(e.clientY - railPress.y) < 6) return; railDrag = railPress.id; $('#tip').hidden = true; $(`#rail [data-id="${railDrag}"]`)?.classList.add('dragging') }
  dropMark(nearest('#rail [data-id]', e.clientY))
})
document.addEventListener('pointerup', async e => {
  const pressed = railPress; railPress = null
  if (!pressed || !railDrag) return
  const id = railDrag, [b, after] = nearest('#rail [data-id]', e.clientY); railDrag = null; dropClear()
  if (!b || b.dataset.id === id) return renderRail()
  const moved = profiles.find(p => p.id === id), target = profiles.find(p => p.id === b.dataset.id), list = profiles.filter(p => p !== moved)
  list.splice(list.indexOf(target) + after, 0, moved); profiles = list; profileOrder = list.map(p => p.id)
  if ((moved.group || '') !== (target.group || '')) { const p = await run(() => api.updateProfile(id, { group: target.group || '' })); if (p) setProfile(p) }
  renderRail(); api.saveSettings({ profileOrder }).catch(() => {})
})
document.addEventListener('dragend', () => { modDrag = railDrag = null; dropClear() })

// Rail context menu
let ctxId = null
$('#rail').oncontextmenu = e => {
  const b = e.target.closest('[data-id]'); if (!b) return
  e.preventDefault(); ctxId = b.dataset.id
  const m = $('#ctx'); m.hidden = false; m.style.left = e.clientX + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 220) + 'px'
}
document.addEventListener('click', e => { if (!e.target.closest('#ctx')) $('#ctx').hidden = true })
// value null: a yes/no question without the text field (sure() below), resolves true / false.
const ask = (title, value = '') => new Promise(res => {
  const d = $('#askDlg'), yn = value === null; $('#askTitle').textContent = title; $('#askTitle').classList.toggle('q', yn); $('#askInput').hidden = yn; $('#askInput').value = value ?? ''
  $('#askForm').onsubmit = e => { e.preventDefault(); d.close(); res(yn || $('#askInput').value) }
  d.onclose = () => res(yn ? false : null); d.showModal(); yn ? $('#askForm .primary').focus() : $('#askInput').select()
})
// In-app replacement for confirm(), which blocks the whole window and looks like a system pop-up.
const sure = msg => ask(msg, null)
$('#copyDebug').onclick = async () => {
  const p = cur && `\n\nProfile: ${cur.type}${cur.game ? ' · ' + cur.game : ''}${cur.mc ? ` · Minecraft ${cur.mc.version} ${cur.mc.loader}` : ''} · ${cur.mods?.length ?? 0} mods`
  await navigator.clipboard.writeText(await api.debugInfo() + (p || '')); toast('Debug info copied. Paths in it can show your Windows user name.')
}
$('#ctx').onclick = async e => {
  const a = e.target.closest('[data-ctx]')?.dataset.ctx; if (!a) return
  $('#ctx').hidden = true
  const p = profiles.find(p => p.id === ctxId); if (!p) return
  if (a === 'duplicate') { const d = await run(() => api.duplicate(p.id)); if (d) refresh(d.id) }
  if (a === 'icon') { $('#iconInput').dataset.id = p.id; $('#iconInput').click() }
  if (a === 'group') { const g = await ask('Group name (empty = none)', p.group || ''); if (g !== null) { await run(() => api.updateProfile(p.id, { group: g.trim() })); refresh() } }
  if (a === 'folder') api.openProfileFolder(p.id, p.type === 'modrinth' ? '' : 'files')
  if (a === 'delete' && await sure(`Delete profile "${p.name}"?`)) { await run(() => api.deleteProfile(p.id)); if (cur?.id === p.id) cur = null; refresh() }
}
$('#iconInput').onchange = async e => {
  const file = e.target.files[0], id = e.target.dataset.id; e.target.value = ''
  if (!file) return
  const img = await createImageBitmap(file), c = document.createElement('canvas'); c.width = c.height = 128
  const s = Math.max(128 / img.width, 128 / img.height)
  c.getContext('2d').drawImage(img, (128 - img.width * s) / 2, (128 - img.height * s) / 2, img.width * s, img.height * s)
  const p = await run(() => api.updateProfile(id, { icon: c.toDataURL('image/png') })); if (p) setProfile(p), render()
}

// Accounts
async function showAccounts() {
  const list = await api.accounts()
  $('#accts').innerHTML = list.map(a => `<div class="acct ${a.active ? 'on' : ''}"><img src="https://mc-heads.net/avatar/${esc(a.uuid)}/32" alt=""><b>${esc(a.name)}</b>
    <button type="button" data-skin="${esc(a.uuid)}" data-name="${esc(a.name)}">Skin & cape</button>
    ${a.active ? '<span class="tag">Active</span>' : `<button type="button" data-use="${esc(a.uuid)}">Use</button>`}
    <button type="button" class="icon" data-rm="${esc(a.uuid)}" title="Remove">${ic('trash')}</button></div>`).join('') || '<p class="muted small">No accounts yet.</p>'
}
$('#accts').onclick = async e => {
  const u = e.target.closest('[data-use]')?.dataset.use, r = e.target.closest('[data-rm]')?.dataset.rm
  const sk = e.target.closest('[data-skin]'); if (sk) return openSkin(sk.dataset.skin, sk.dataset.name)
  if (u) await api.setActiveAccount(u)
  if (r && await sure('Remove this account?')) await api.removeAccount(r)
  showAccounts()
}
// Skin & cape of one account (changes it on Minecraft's side, for every launcher).
// Skin editor: paint the 64×64 skin texture (pencil, eraser, picker, fill, undo) with a front-view preview.
// Plain <canvas>; no paint library. Save PNG works without an account; Use as my skin needs a Microsoft account.
const skCv = $('#skCv'), skCx = skCv.getContext('2d', { willReadFrequently: true })
let skTool = 'pen', skUndo = [], skDown = false, skUuid = null
// Body parts as boxes: texture corner u, v; size w × h × d; place x, y on a 16 × 32 front view; o = outer-layer texture corner.
const skBoxes = slim => { const a = slim ? 3 : 4; return [
  { u: 0, v: 0, w: 8, h: 8, d: 8, x: 4, y: 0, o: [32, 0], inf: 1.125 }, { u: 16, v: 16, w: 8, h: 12, d: 4, x: 4, y: 8, o: [16, 32] },
  { u: 40, v: 16, w: a, h: 12, d: 4, x: 4 - a, y: 8, o: [40, 32] }, { u: 32, v: 48, w: a, h: 12, d: 4, x: 12, y: 8, o: [48, 48] },
  { u: 0, v: 16, w: 4, h: 12, d: 4, x: 4, y: 20, o: [0, 32] }, { u: 16, v: 48, w: 4, h: 12, d: 4, x: 8, y: 20, o: [0, 48] }] }
const skFaces = (u, v, w, h, d) => ({ top: [u + d, v, w, d], bottom: [u + d + w, v, w, d], right: [u, v + d, d, h], front: [u + d, v + d, w, h], left: [u + d + w, v + d, d, h], back: [u + 2 * d + w, v + d, w, h] })
// 3D view: CSS 3D boxes whose faces show parts of the texture (no WebGL / three.js). Drag to turn it.
const SK = 7
let skRot = [-12, 30]
function sk3dBuild() {
  const model = $('#sk3d .skmodel'); model.replaceChildren()
  for (const b of skBoxes($('#skVar').value === 'slim')) for (const [u, v, inf] of [[b.u, b.v, 1], [...b.o, b.inf || 1.07]]) {
    const box = document.createElement('div'), { w, h, d } = b, f = skFaces(u, v, w, h, d)
    box.className = 'skbox'; Object.assign(box.style, { left: b.x * SK + 'px', top: b.y * SK + 'px', width: w * SK + 'px', height: h * SK + 'px', transform: `scale3d(${inf}, ${inf}, ${inf})` })
    for (const [k, tf, fw, fh, l, t] of [['front', `translateZ(${d * SK / 2}px)`, w, h, 0, 0], ['back', `rotateY(180deg) translateZ(${d * SK / 2}px)`, w, h, 0, 0],
      ['right', `rotateY(-90deg) translateZ(${w * SK / 2}px)`, d, h, (w - d) / 2, 0], ['left', `rotateY(90deg) translateZ(${w * SK / 2}px)`, d, h, (w - d) / 2, 0],
      ['top', `rotateX(90deg) translateZ(${h * SK / 2}px)`, w, d, 0, (h - d) / 2], ['bottom', `rotateX(-90deg) translateZ(${h * SK / 2}px)`, w, d, 0, (h - d) / 2]]) {
      const el = document.createElement('i'), [tx, ty] = f[k]
      Object.assign(el.style, { width: fw * SK + 'px', height: fh * SK + 'px', left: l * SK + 'px', top: t * SK + 'px', transform: tf, backgroundPosition: `${-tx * SK}px ${-ty * SK}px` })
      box.append(el)
    }
    model.append(box)
  }
  skTurn()
}
const skTurn = () => $('#sk3d .skmodel').style.transform = `rotateX(${skRot[0]}deg) rotateY(${skRot[1]}deg)`
function skPreview() { $('#sk3d').style.setProperty('--skin', `url(${skCv.toDataURL()})`) }
{ let drag = null; const v = $('#sk3d')
  v.onpointerdown = e => { drag = [e.clientX, e.clientY]; v.setPointerCapture(e.pointerId) }
  v.onpointermove = e => { if (!drag) return; skRot = [Math.max(-60, Math.min(60, skRot[0] - (e.clientY - drag[1]) / 2)), skRot[1] + (e.clientX - drag[0]) / 2]; drag = [e.clientX, e.clientY]; skTurn() }
  v.onpointerup = () => drag = null }
// Picture to skin: fitted onto the 16 × 32 front view; sides, top, bottom and back take the front's edge pixels; outer layer cleared.
async function skFromImage(src) {
  const img = new Image(); img.src = src; await img.decode()
  const t = document.createElement('canvas'), c = t.getContext('2d'); t.width = 16; t.height = 32
  const k = Math.max(16 / img.width, 32 / img.height), w = img.width * k, h = img.height * k; c.drawImage(img, (16 - w) / 2, (32 - h) / 2, w, h)
  skSnap(); skCx.clearRect(0, 0, 64, 64)
  for (const b of skBoxes($('#skVar').value === 'slim')) {
    const f = skFaces(b.u, b.v, b.w, b.h, b.d), [fx, fy] = f.front
    skCx.drawImage(t, b.x, b.y, b.w, b.h, fx, fy, b.w, b.h)
    skCx.drawImage(skCv, fx, fy, b.w, b.h, ...f.back)
    skCx.drawImage(skCv, fx, fy, 1, b.h, ...f.right); skCx.drawImage(skCv, fx + b.w - 1, fy, 1, b.h, ...f.left)
    skCx.drawImage(skCv, fx, fy, b.w, 1, ...f.top); skCx.drawImage(skCv, fx, fy + b.h - 1, b.w, 1, ...f.bottom)
  }
  skPreview()
}
const skSnap = () => { skUndo.push(skCx.getImageData(0, 0, 64, 64)); if (skUndo.length > 50) skUndo.shift() }
async function skLoad(src) {
  const img = new Image(); img.src = src; await img.decode()
  skCx.clearRect(0, 0, 64, 64); skCx.drawImage(img, 0, 0)
  // Old 64×32 skins: the left arm and leg reuse the right ones.
  if (img.height === 32) skCx.drawImage(skCv, 40, 16, 16, 16, 32, 48, 16, 16), skCx.drawImage(skCv, 0, 16, 16, 16, 16, 48, 16, 16)
  skUndo = []; skPreview()
}
async function openSkinEditor(uuid, url, variant) {
  skUuid = uuid || null; $('#skUse').hidden = !skUuid; $('#skWear').hidden = !!skUuid; $('#skVar').value = variant || 'classic'
  skCx.clearRect(0, 0, 64, 64); skUndo = []; sk3dBuild(); skPreview()
  $('#skinEdDlg').showModal()
  if (url) { const d = await run(() => api.skinPng(url)); if (d) await skLoad(d) }
}
const skAt = e => { const r = skCv.getBoundingClientRect(); return [Math.floor((e.clientX - r.left) / r.width * 64), Math.floor((e.clientY - r.top) / r.height * 64)] }
const hex = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')
// Every face of every body part in the texture ([x, y, w, h]): fill stays inside the face you click.
// Boxes [u, v, width, height, depth]: head, hat, body, jacket, arms + sleeves, legs + pants (right then left).
const SK_FACES = [[0, 0, 8, 8, 8], [32, 0, 8, 8, 8], [16, 16, 8, 12, 4], [16, 32, 8, 12, 4], [40, 16, 4, 12, 4], [40, 32, 4, 12, 4], [32, 48, 4, 12, 4], [48, 48, 4, 12, 4],
  [0, 16, 4, 12, 4], [0, 32, 4, 12, 4], [16, 48, 4, 12, 4], [0, 48, 4, 12, 4]].flatMap(([u, v, w, h, d]) =>
  [[u + d, v, w, d], [u + d + w, v, w, d], [u, v + d, d, h], [u + d, v + d, w, h], [u + d + w, v + d, d, h], [u + 2 * d + w, v + d, w, h]])
// Faint outline of every face behind the drawing (fronts a bit stronger), so an empty sheet shows where each part goes.
{ const g = $('#skGuide').getContext('2d'); g.lineWidth = 2
  SK_FACES.forEach(([x, y, w, h], i) => { g.strokeStyle = i % 6 === 3 ? '#ffffff55' : '#ffffff22'; g.strokeRect(x * 8 + 1, y * 8 + 1, w * 8 - 2, h * 8 - 2) }) }
function skFill(x, y) {
  const [fx, fy, fw, fh] = SK_FACES.find(([fx, fy, fw, fh]) => x >= fx && y >= fy && x < fx + fw && y < fy + fh) || [0, 0, 64, 64]
  const d = skCx.getImageData(0, 0, 64, 64), p = d.data, at = (x, y) => (y * 64 + x) * 4, from = p.slice(at(x, y), at(x, y) + 4).join()
  const c = $('#skColor').value, to = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)).concat(255)
  if (from === to.join()) return
  for (const stack = [[x, y]]; stack.length;) {
    const [i, j] = stack.pop(); if (i < fx || j < fy || i >= fx + fw || j >= fy + fh || p.slice(at(i, j), at(i, j) + 4).join() !== from) continue
    p.set(to, at(i, j)); stack.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1])
  }
  skCx.putImageData(d, 0, 0)
}
function skPaint(e) {
  const [x, y] = skAt(e); if (x < 0 || y < 0 || x > 63 || y > 63) return
  if (skTool === 'pick') { const [r, g, b, a] = skCx.getImageData(x, y, 1, 1).data; if (a) $('#skColor').value = hex(r, g, b); return }
  if (skTool === 'fill') skFill(x, y)
  else if (skTool === 'erase') skCx.clearRect(x, y, 1, 1)
  else skCx.fillStyle = $('#skColor').value, skCx.fillRect(x, y, 1, 1)
  skPreview()
}
skCv.onpointerdown = e => { skDown = true; skCv.setPointerCapture(e.pointerId); if (skTool !== 'pick') skSnap(); skPaint(e) }
skCv.onpointermove = e => { if (skDown && (skTool === 'pen' || skTool === 'erase')) skPaint(e) }
skCv.onpointerup = () => skDown = false
const skUndoNow = () => { const d = skUndo.pop(); if (d) skCx.putImageData(d, 0, 0), skPreview() }
$('#skinEdDlg').onclick = async e => {
  const t = e.target.closest('button'); if (!t) return
  if (t.dataset.skt) { skTool = t.dataset.skt; document.querySelectorAll('[data-skt]').forEach(b => b.classList.toggle('on', b === t)) }
  if (t.id === 'skUndo') skUndoNow()
  if (t.id === 'skOpen') $('#skFile').click()
  if (t.id === 'skImgBtn') $('#skImg').click()
  if (t.id === 'skFetch') { const n = $('#skName').value.trim(); if (!n) return $('#skName').focus()
    t.disabled = true; const r = await run(() => api.skinByName(n)); t.disabled = false
    if (r) skSnap(), await skLoad(r.png), $('#skVar').value = r.variant, sk3dBuild(), skPreview(), toast(`Loaded ${n}'s skin`) }
  if (t.id === 'skSave') { const a = document.createElement('a'); a.href = skCv.toDataURL('image/png'); a.download = 'skin.png'; a.click() }
  if (t.id === 'skUse') {
    t.disabled = true
    const s = await run(() => api.skinSet(skUuid, { png: skCv.toDataURL('image/png').split(',')[1] }, $('#skVar').value)); t.disabled = false
    if (s) toast('Skin changed'), showAccounts(), $('#skinDlg').open && drawSkin(s)
  }
}
$('#skinEdDlg').onchange = e => {
  if (e.target.id === 'skVar') sk3dBuild()
  const f = ['skFile', 'skImg'].includes(e.target.id) && e.target.files[0]; if (!f) return
  const img = e.target.id === 'skImg', r = new FileReader()
  r.onload = () => (img ? skFromImage(r.result) : (skSnap(), skLoad(r.result))).catch(() => toast('Not an image', true)); r.readAsDataURL(f); e.target.value = ''
}
$('#skinEdDlg').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') return e.preventDefault(), skUndoNow()
  if (e.key === 'Enter' && e.target.id === 'skName') return e.preventDefault(), $('#skFetch').click()
  const k = { b: 'pen', e: 'erase', i: 'pick', g: 'fill' }[e.key.toLowerCase()]
  if (k && e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') $(`[data-skt="${k}"]`).click()
})
let skinFor
async function openSkin(uuid, name) {
  skinFor = uuid; $('#skinTitle').textContent = `${name}: skin & cape`; $('#skinBody').innerHTML = '<div class="skel"></div>'; $('#skinDlg').showModal()
  drawSkin(await run(() => api.skinGet(uuid)))
}
function drawSkin(s) {
  if (!s) return $('#skinDlg').close()
  $('#skinBody').innerHTML = `<div class="skinrow">${s.skin ? `<img class="skin" src="${esc(s.skin)}" alt="Skin">` : '<div class="skin"></div>'}
    <div><label>MODEL<select id="skinVar"><option value="classic">Classic (wide arms)</option><option value="slim" ${s.variant === 'slim' ? 'selected' : ''}>Slim (thin arms)</option></select></label>
      <div class="row"><button type="button" class="primary" id="skinPick">${ic('download')} Upload skin (PNG)</button><button type="button" id="skinEdit">${ic('pencil')} Edit</button><input type="file" id="skinFile" accept="image/png" hidden><button type="button" id="skinReset">Reset</button></div></div></div>
    <h4>CAPE</h4><div class="capes"><button type="button" data-cape="" class="${s.capes.some(c => c.active) ? '' : 'on'}">None</button>${s.capes.map(c => `<button type="button" data-cape="${esc(c.id)}" class="${c.active ? 'on' : ''}"><img src="${esc(c.url)}" alt="">${esc(c.name)}</button>`).join('')}</div>
    ${s.capes.length ? '' : '<p class="muted small">This account has no capes.</p>'}`
}
$('#skinBody').onchange = async e => {
  const f = e.target.id === 'skinFile' && e.target.files[0]
  if (e.target.id === 'skinVar' || f) { const s = await run(() => api.skinSet(skinFor, f ? filePath(f) : null, $('#skinVar').value)); if (s) drawSkin(s), toast('Skin changed'), showAccounts() }
}
$('#skinBody').onclick = async e => {
  if (e.target.closest('#skinPick')) return $('#skinFile').click()
  if (e.target.closest('#skinEdit')) return openSkinEditor(skinFor, $('#skinBody img.skin')?.src, $('#skinVar').value)
  const c = e.target.closest('[data-cape]')
  if (c || e.target.id === 'skinReset') { if (!c && !await sure('Go back to the default skin?')) return; const s = await run(() => c ? api.capeSet(skinFor, c.dataset.cape) : api.skinReset(skinFor)); if (s) drawSkin(s), toast(c ? 'Cape changed' : 'Skin reset') }
}
// One Sign in: phone (QR + code) and this PC (sign-in window) are both offered; whichever finishes first is used.
$('#addAcct').onclick = () => run(async () => {
  const f = $('#settingsForm'), b = $('#addAcct')
  if (f.msClientId.value.trim()) await api.saveSettings({ msClientId: f.msClientId.value.trim() })
  const c = await api.loginStart()
  $('#login').hidden = false; $('#loginBtns').hidden = true; $('#loginQr').src = c.qr; $('#loginCode').textContent = c.code; $('#loginUrl').textContent = c.url; $('#loginUrl').dataset.href = c.link
  $('#loginStep').textContent = 'Waiting for you to sign in…'
  let done = null
  const finish = a => { done = a; toast(`Signed in as ${a.name}`); showAccounts() }
  $('#loginPc').onclick = async () => {
    try { const a = await api.loginWindow(); api.loginCancel(); finish(a) }
    catch (e) { if (!/Stopped/.test(e.message)) toast(e.message.replace(/^Error invoking remote method '\w+': (Error: )?/, ''), true) }
  }
  try { finish(await api.loginFinish()) } catch (e) { if (!done) throw e } finally { $('#login').hidden = true; $('#loginBtns').hidden = false }
})
$('#loginCancel').onclick = () => api.loginCancel()
$('#skEdOpen').onclick = async () => { const a = (await api.accounts().catch(() => [])).find(a => a.active); openSkinEditor(a?.uuid, a?.skin) }
$('[data-copy-login]').onclick = () => navigator.clipboard.writeText($('#loginCode').textContent).then(() => toast('Code copied'))

// Minecraft versions (+ snapshots)
async function loadVersions() {
  $('#vers').innerHTML = ((await run(() => api.mcVersions($('#snapshots').checked))) || []).map(v => `<option>${esc(v)}</option>`).join('')
  $('#mpVer').innerHTML = '<option value="">Any version</option>' + $('#vers').innerHTML
}
$('#snapshots').onchange = loadVersions

api.running?.().then(r => { running = new Set(r); playButton() })

// Settings > Accounts > GitHub: Sign in (device flow: copy the code, approve on github.com, the token arrives by itself), Sign out.
async function showGithub() {
  const s = await api.githubStatus().catch(() => ({ signedIn: false }))
  $('#settingsForm').elements.githubToken.value = (await api.getSettings()).githubToken || '' // Save must not put an old token back
  $('#ghBox').innerHTML = s.signedIn
    ? `<div class="steamacct">${s.login ? `<img src="${avatarOf(s.login)}" alt="">` : ''}<div><b>${esc(s.login || 'GitHub')}</b><p class="muted small">${s.login ? 'Connected' : "Connected, but GitHub didn't answer (check the token)"}</p></div><button type="button" id="ghOut">Sign out</button></div>`
    : s.app ? `<button type="button" class="primary" id="ghIn">${ic('user')} Sign in with GitHub</button>` : '<p class="muted small">Paste a token under Advanced.</p>'
}
$('#ghBox').onclick = async e => {
  if (e.target.closest('#ghOut') && await sure('Sign out of GitHub in Mod Manager? Friends and groups stop syncing.')) { await api.githubLogout(); return showGithub() }
  if (!e.target.closest('#ghIn')) return
  const d = await run(() => api.githubLogin()); if (!d) return
  navigator.clipboard.writeText(d.code).catch(() => {}); api.openExternal(d.url)
  $('#ghBox').innerHTML = `<p>Enter this code on <a data-href="${esc(d.url)}">${esc(d.url.replace(/^https:\/\//, ''))}</a> (it's copied, the page is open):</p>
    <div class="codebox"><input readonly value="${esc(d.code)}"><button type="button" class="primary" data-ghcopy="${esc(d.code)}">${ic('copy')} Copy</button></div><p class="muted small">Waiting for you to approve…</p>`
  const me = await run(() => api.githubLoginFinish())
  if (me) toast(`Signed in to GitHub as ${me}`), loadFriends()
  showGithub()
}
$('#ghBox').addEventListener('click', e => { const c = e.target.closest('[data-ghcopy]')?.dataset.ghcopy; if (c) navigator.clipboard.writeText(c).then(() => toast('Copied')) })
// ---- playit.gg account ----
// Settings > Accounts > Steam: who is signed in, Sign in (Steam's login page in a dialog), Sign out.
async function showSteam() {
  const s = await api.steamStatus().catch(() => ({ signedIn: false }))
  $('#steamBox').innerHTML = s.signedIn
    ? `<div class="steamacct">${s.avatar ? `<img src="${esc(s.avatar)}" alt="">` : ''}<div><b>${esc(s.name)}</b><p class="muted small">Connected</p></div><button type="button" id="steamOut">Sign out</button></div>`
    : `<button type="button" class="primary" id="steamIn">Sign in with Steam</button>`
}
$('#steamBox').onclick = async e => {
  if (e.target.closest('#steamOut') && await sure('Sign out of Steam in Mod Manager?')) { await run(() => api.steamLogout()); return showSteam() }
  if (!e.target.closest('#steamIn')) return
  const part = await run(() => api.siteOpen(null, 'steamlogin')); if (!part) return
  const v = document.createElement('webview'); v.setAttribute('partition', part); v.src = 'about:blank'
  $('#steamHost').replaceChildren(v); $('#steamDlg').showModal()
}
const steamDlgClose = () => { $('#steamDlg').close(); $('#steamHost').replaceChildren(); showSteam() }
$('#steamDlgClose').onclick = steamDlgClose
async function showPlayit() {
  const st = await api.playitStatus()
  const way = st.tunnel === 'upnp' || st.tunnel === 'bore' ? st.tunnel : 'auto'
  $('#pitBox').innerHTML = (st.linked
    ? `<div class="acct on"><span class="dot on"></span><b>playit.gg linked</b>
        <button type="button" class="danger" id="pitUnlink">Unlink</button></div>`
    : `<button type="button" id="pitLink" class="primary">${ic('globe')} Link playit.gg account (free)</button><div id="pitWait" class="muted small"></div>`)
    + `<label class="setrow"><div><b>Public address for servers</b><small>What "Get public address" uses for Minecraft, FiveM and AC EVO servers</small></div>
      <select id="tunnelPick"><option value="auto" ${way === 'auto' ? 'selected' : ''}>${st.linked ? 'playit.gg (recommended)' : 'Automatic: playit.gg once linked, else bore.pub'}</option>
      <option value="upnp" ${way === 'upnp' ? 'selected' : ''}>Router (UPnP)</option><option value="bore" ${way === 'bore' ? 'selected' : ''}>bore.pub (Java only, no account)</option></select></label>
      ${way === 'upnp' ? '<p class="muted small">Your router forwards the server\'s port to this PC and friends join your own IP: fastest, no middleman. Needs UPnP turned on in the router and a public IP of your own (not shared by your provider). The port closes again when the server stops.</p>' : ''}`
}
$('#pitBox').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return
  if (t.id === 'pitUnlink' && await sure('Unlink playit.gg? Servers fall back to bore.pub.')) { await run(() => api.playitUnlink()); return showPlayit() }
  if (t.id === 'pitCancel') return showPlayit() // the wait ends by itself (10 min); a late approval still links
  if (t.id === 'pitLink') run(async () => {
    t.disabled = true
    const c = await api.playitLinkStart()
    $('#pitWait').innerHTML = `Approve Mod Manager on the playit.gg page that opened (<a data-href="${esc(c.url)}">${esc(c.url)}</a>). Waiting… <button type="button" class="linkish" id="pitCancel">Cancel</button>`
    api.openExternal(c.url)
    try { await api.playitLinkFinish(c.code); toast('playit.gg linked') } finally { showPlayit() }
  })
})
$('#pitBox').addEventListener('change', async e => { if (e.target.id === 'tunnelPick') await run(() => api.saveSettings({ tunnel: e.target.value })), showPlayit() })

// ---- Changelogs ----
async function showChanges(src, id, name, vid, version) {
  $('#chgTitle').textContent = `${name} ${version || ''}`
  $('#chgBody').innerHTML = '<div class="skel"></div>'
  $('#chgDlg').showModal()
  const c = await api.changelog(cur.id, src, id, vid).catch(() => null)
  $('#chgBody').innerHTML = !c ? '<p class="muted">No changelog for this version. Open the mod page for details.</p>'
    : DOMPurify.sanitize(c.html || marked.parse(c), { FORBID_ATTR: ['style'], FORBID_TAGS: ['style', 'form', 'input', 'button'] })
}

// ---- History (snapshots) ----
async function showHistory() {
  const list = await api.snapshots(cur.id)
  $('#histList').innerHTML = list.map(s => `<div class="acct"><b>${esc(s.reason)}</b><span class="muted small">${s.count} mods · ${new Date(s.time).toLocaleString()}</span>
    <button data-snap="${s.id}">Restore</button></div>`).join('') || '<p class="muted center">No snapshots yet.</p>'
}
$('#history').onclick = () => { showHistory(); $('#histDlg').showModal() }
$('#snapNow').onclick = async () => { if (await run(() => api.snapshot(cur.id, 'Manual'))) toast('Snapshot saved'); showHistory() }
$('#histList').onclick = async e => {
  const id = e.target.closest('[data-snap]')?.dataset.snap
  if (!id || !await sure('Roll the mod list back to this snapshot? A snapshot of the current list is saved first.')) return
  e.target.disabled = true; e.target.textContent = 'Restoring…'
  const r = await run(() => api.restoreSnapshot(cur.id, id))
  if (r) { setProfile(r.profile); toast(r.failed.length ? `Restored, ${r.failed.length} failed` : 'Mod list restored', !!r.failed.length); render() }
  showHistory()
}

// ---- Favorites (per device; stored with the card so the list shows offline) ----
let favMode = false
const favKey = src => `${src}:${src === 'modrinth' || src === 'curseforge' && cur.type === 'modrinth' ? 'mc' : cur.game || cur.type}`
let favCache
const favs = () => { try { return favCache ||= JSON.parse(localStorage.getItem('mm.favs')) || {} } catch { return {} } }
const isFav = (src, id) => !!favs()[favKey(src)]?.[id]
function toggleFav(src, el, id) {
  const all = favs(), k = favKey(src), bucket = all[k] ||= {}
  if (bucket[id]) delete bucket[id]
  else bucket[id] = { id, title: el.querySelector('b').textContent, author: el.querySelector('small')?.textContent.replace(/^by /, ''), desc: el.querySelector('p')?.textContent, icon: el.querySelector('img')?.src }
  try { localStorage.setItem('mm.favs', JSON.stringify(all)) } catch {}
}
const favList = () => Object.values(favs()[favKey(curSrc())] || {}).filter(m => !$('#q').value || m.title.toLowerCase().includes($('#q').value.toLowerCase()))
// A pack's CurseForge-only mods: installed directly with an API key; otherwise each file's download page opens in the
// built-in CurseForge browser, the download is caught and kept as that CurseForge mod (so a group shares it), then the next.
const cfName = slug => slug.replace(/-(fabric|forge|neoforge|quilt)$/, '').split('-').map(w => w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)).join(' ')
let cfQueue = null, cfLast = ''
async function cfNeedGet(btn) {
  btn.disabled = true
  const r = await api.cfNeedsInstall(cur.id).catch(e => e)
  if (!(r instanceof Error)) { setProfile(r.profile); r.failed.forEach(f => toast(f, true)); r.failed.length || toast('All CurseForge mods added'); return render() }
  if (!/No CurseForge API key/.test(r.message)) { btn.disabled = false; return toast(r.message, true) }
  cfQueue = cur.id; cfNext(true)
}
async function cfNext(first) {
  const id = cfQueue, need = await api.cfNeeds(id).catch(() => [])
  if (cur?.id !== id) return cfQueue = null
  if (!need.length) { cfQueue = null; siteClose(); toast('All CurseForge mods added'); return render() }
  const url = `https://www.curseforge.com/minecraft/mc-mods/${need[0].slug}/download/${need[0].file}`, v = $('#site webview')
  if (!first && url === cfLast) return // another change to the profile while this download runs
  cfLast = url
  if (first || !v) await openSite('curseforge', url); else v.loadURL(url)
  toast(`${cfName(need[0].slug)}: the download starts by itself (${need.length} left)`)
}
// The site opens in the Browse area as a <webview>; main.js turns its buttons into installs for this profile.
$('#wsBrowse').onclick = () => openSite(SITE_OF[curSrc()])
$('#list').addEventListener('click', e => { if (e.target.closest('#cfSite')) openSite('curseforge'); else if (e.target.closest('[data-key]')) openSettings('sites') })
// start: a Steam page to open instead of the Workshop home (Collections tab).
async function openSite(kind, start) {
  const part = await run(() => api.siteOpen(cur.id, kind, start)); if (!part) return
  siteClose()
  const v = document.createElement('webview'), url = e => $('#siteUrl').textContent = e.url
  v.setAttribute('partition', part); v.src = 'about:blank'
  v.addEventListener('did-navigate', url); v.addEventListener('did-navigate-in-page', url)
  $('#site').append(v); $('#site').classList.add('on'); $('#list').style.display = 'none'
}
function siteClose() { $('#site webview')?.remove(); $('#site').classList.remove('on'); $('#list').style.display = '' }
$('#siteClose').onclick = () => { cfQueue = null; siteClose(); if (tab === 'collections') showCollections() } // a collection made on Steam shows up
$('#siteBack').onclick = () => $('#site webview')?.canGoBack() && $('#site webview').goBack()
$('#siteFwd').onclick = () => $('#site webview')?.canGoForward() && $('#site webview').goForward()
$('#siteReload').onclick = () => $('#site webview')?.reload()
$('#favs').onclick = () => { favMode = !favMode; $('#favs').classList.toggle('on', favMode); search() }

// ---- Background update check: badges on the profile rail. Updates waiting get no desktop notification (badges and banners show them). ----
async function backgroundUpdates() {
  const auto = []
  // followed packs get versions from the owner
  // Three profiles at a time: all at once (dozens of instances) flooded the mod sites and the app with requests.
  const todo = profiles.filter(p => p.mods.some(m => m.src !== 'local') && !p.follow)
  await Promise.all([0, 1, 2].map(async () => { for (let p; (p = todo.shift());) await (async p => {
    const r = await api.checkUpdates(p.id).catch(() => null)
    // Marketplace mods (your own repo) update by themselves; other sources only get a badge.
    for (const id of Object.keys(r || {})) {
      const m = p.mods.find(m => m.id === id)
      if (m?.src === 'github' && await api.update(p.id, id).then(setProfile, () => false) !== false) delete r[id], auto.push(m.name)
    }
    if (r) updates[p.id] = r
  })(p) }))
  if (auto.length) try { new Notification('Mod Manager', { body: `Marketplace updated: ${[...new Set(auto)].join(', ')}`, silent: true }) } catch {}
  const friends = (await Promise.all(profiles.filter(p => p.follow).map(async p => (await api.checkFollow(p.id).catch(() => null))?.changed && p.name))).filter(Boolean)
  if (friends.length) try { new Notification('Mod Manager', { body: `Your friend updated ${friends.join(', ')}. It syncs by itself when you press Play.`, silent: true }) } catch {}
  // Rail + badges only: a full render() wiped unsaved Options / server forms and typed text.
  renderRail(); if (cur) updateBadges()
}
setTimeout(() => backgroundUpdates(), 8000)
// Back at the app after an hour or more (left in the background): check again, so the badges are fresh.
let lastBg = Date.now()
window.addEventListener('focus', () => { if (Date.now() - lastBg > 3600e3) lastBg = Date.now(), backgroundUpdates() })
setInterval(() => { lastBg = Date.now(); backgroundUpdates() }, 6 * 3600e3)

// ---- Setup checklist ----
async function showSetup() {
  $('#setupList').innerHTML = '<div class="skel"></div>'
  const s = await api.setupStatus()
  const items = [
    { ok: s.msLogin || s.custom, need: true, title: 'Play Minecraft', why: 'Sign in with the Microsoft account that owns Minecraft: Play then starts the game from this app.',
      steps: ['Accounts → Sign in with Microsoft', 'Sign in on the page that opens'], go: 'accounts', goLabel: 'Sign in' },
    { ok: s.playit, title: 'Stable server address + Bedrock/voice chat (optional)', why: 'Link a free playit.gg account. Without it servers use bore.pub (Java only).', steps: ['Press Link, approve in the browser'], go: 'accounts', goLabel: 'Link playit.gg' },
    { ok: s.curseforge, title: 'CurseForge mods (optional)', why: 'Free API key from CurseForge.', steps: ['Create a key at console.curseforge.com', 'Paste it in Mod sites'], btn: ['Get a key', 'https://console.curseforge.com/'], go: 'sites' },
    { ok: s.nexus, title: 'Nexus Mods downloads (optional)', why: 'Your personal Nexus API key.', steps: ['Nexus → Account → API access → copy key', 'Paste it in Mod sites'], btn: ['Open Nexus', 'https://www.nexusmods.com/users/myaccount?tab=api'], go: 'sites' },
    { ok: s.github, title: 'Live share for friends (optional)', why: 'A GitHub token with only "gist" access lets friends follow your mod list.', steps: ['Create the token', 'Paste it in Mod sites'], btn: ['Create token', 'https://github.com/settings/tokens/new?scopes=gist&description=Mod%20Manager'], go: 'sites' },
  ]
  const left = setupLeft = items.filter(i => i.need && !i.ok).length; render()
  $('#setupLeft').textContent = left || ''
  $('#setupList').innerHTML = items.map(i => `<div class="setup ${i.ok ? 'done' : i.need ? 'todo' : ''}">
    <span class="sdot">${i.ok ? ic('check') : i.ok === null ? ic('alert') : ''}</span>
    <div><b>${esc(i.title)}</b>${i.need && !i.ok ? ' <span class="tag upd">Needed</span>' : ''}<p class="muted small">${esc(i.why)}</p>
      ${i.ok ? '' : `<ol>${i.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>`}</div>
    ${i.ok ? '' : `<div class="sbtns">${i.btn ? `<button type="button" class="primary" data-href="${esc(i.btn[1])}">${esc(i.btn[0])}</button>` : ''}${i.run ? `<button type="button" class="primary" data-run="${i.run[1]}">${esc(i.run[0])}</button>` : ''}${i.go ? `<button type="button" data-go="${i.go}">${esc(i.goLabel || 'Go there')}</button>` : ''}</div>`}</div>`).join('')
}
$('#setupList').onclick = e => { const g = e.target.closest('[data-go]')?.dataset.go; if (g) setSection(g), g === 'accounts' && (showPlayit(), showSteam()) }
$('#setupRecheck').onclick = showSetup
$('#startSetup').onclick = () => openSettings('setup')

// ---- Keyboard shortcuts + quick switcher ----
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]:not(#quickDlg)')) return
  const k = e.key.toLowerCase()
  if (k === 'k') e.preventDefault(), openQuick()
  if (k === ',') e.preventDefault(), openSettings()
  if (!cur) return
  if (k === 'p' && !$('#play').disabled) { e.preventDefault(); $('#play').click() }
  if (k === 'f') { e.preventDefault(); if (tab !== 'browse') tab = 'browse', render(); $('#q').focus(); $('#q').select() }
  const tabsShown = [...document.querySelectorAll('#tabs [data-tab]')].filter(b => b.offsetParent)
  if (/^[1-9]$/.test(k) && tabsShown[k - 1]) e.preventDefault(), tabsShown[k - 1].click()
})
let quickSel = 0
function openQuick() { $('#quickQ').value = ''; quickSel = 0; drawQuick(); $('#quickDlg').showModal(); $('#quickQ').focus() }
const quickItems = () => profiles.filter(p => (p.name + ' ' + meta(p)).toLowerCase().includes($('#quickQ').value.toLowerCase()))
function drawQuick() {
  const list = quickItems(); quickSel = Math.min(quickSel, Math.max(0, list.length - 1))
  $('#quickList').innerHTML = list.map((p, i) => `<button class="${i === quickSel ? 'on' : ''}" data-qid="${p.id}"><span class="pfp">${avatar(p)}</span><b>${esc(p.name)}</b><small>${esc(meta(p))}</small></button>`).join('') || '<p class="muted">No profiles</p>'
}
const quickGo = id => { $('#quickDlg').close(); cur = profiles.find(p => p.id === id); tab = 'browse'; chips.clear(); render() }
$('#quickQ').oninput = () => { quickSel = 0; drawQuick() }
$('#quickQ').onkeydown = e => {
  const n = quickItems().length
  if (e.key === 'ArrowDown') e.preventDefault(), quickSel = (quickSel + 1) % Math.max(n, 1), drawQuick()
  if (e.key === 'ArrowUp') e.preventDefault(), quickSel = (quickSel - 1 + n) % Math.max(n, 1), drawQuick()
  if (e.key === 'Enter' && n) quickGo(quickItems()[quickSel].id)
}
$('#quickList').onclick = e => { const b = e.target.closest('[data-qid]'); if (b) quickGo(b.dataset.qid) }
$('#quickDlg').onclick = e => { if (e.target.id === 'quickDlg') $('#quickDlg').close() }

const firstList = api.listProfiles() // start: profiles load while settings are read, not after
loadHosted()
api.getSettings().then(s => {
  look = { ...LOOK, ...Object.fromEntries(Object.keys(LOOK).filter(k => s[k] !== undefined).map(k => [k, s[k]])) }
  if (!('accent' in s) && s.theme === 'dark') look.theme = 'midnight' // old default -> new darker default
  applyLook(look); remembering = s.rememberLast !== false; profileOrder = s.profileOrder || []
}).finally(() => refresh(undefined, firstList).then(() => { document.body.dataset.ready = '1' // first screen is up (npm run test:ui waits for it)
   if (!$('#settingsDlg').open) api.setupStatus().then(s => { setupLeft = s.msLogin || s.custom ? 0 : 1; render() }).catch(() => {}) }))

// ---- Bulk actions, orphans, crash helper, download queue ----
async function bulkAction(kind) {
  const id = cur.id, ids = [...selected]
  if (kind === 'none') return document.querySelectorAll('#list .mod.sel').forEach(r => setPicked(r, false)), selected.clear(), drawBulk()
  if (kind === 'remove' && !await sure(`Remove ${ids.length} mods?`)) return
  if (kind === 'remove' || kind === 'update') await api.snapshot(id, `Before ${kind === "remove" ? "removing" : "updating"} ${ids.length} mod${ids.length === 1 ? "" : "s"}`).catch(() => {})
  for (const mid of ids) {
    const p = await run(() => kind === 'update' ? api.update(id, mid) : kind === 'remove' ? api.uninstall(id, mid) : api.setDisabled(id, mid, kind === 'disable'))
    if (p) setProfile(p)
  }
  selected.clear(); if (cur?.id === id) updateBadges(), showInstalled()
  if (kind === 'remove') askOrphans()
}
async function askOrphans() {
  const id = cur.id, o = await api.orphans(id).catch(() => [])
  if (!o.length || !await sure(`These dependencies are no longer needed:\n${o.map(m => '• ' + m.name).join('\n')}\n\nRemove them too?`)) return
  for (const m of o) { const p = await run(() => api.uninstall(id, m.id)); if (p) setProfile(p) }
  if (cur?.id === id) updateBadges(), showInstalled()
}

const started = {}
async function crashCheck(pid, since) {
  const r = await api.analyzeCrash(pid).catch(() => null)
  if (r?.crash && r.time >= since - 5000) crashHelp(pid, null, r)
}
async function crashHelp(pid, code, r) {
  const p = profiles.find(p => p.id === pid)
  if (p?.bisect) return bisectAnswer(pid, true) // crash finder running: this crash is the round's answer
  r ||= await api.analyzeCrash(pid).catch(() => ({ suspects: [] }))
  $('#crashBody').innerHTML = `<p class="muted center">${esc(p?.name)} ${code == null ? 'crashed (it wrote a crash report)' : `closed with exit code ${esc(code)}`}.</p>
    ${r.suspects.length ? `<h3>LIKELY CAUSE</h3>${r.suspects.map(m => `<div class="acct"><b>${esc(m.name)}</b><button class="primary" data-crash-off="${esc(m.id)}">Disable & retry</button></div>`).join('')}
      ${r.suspects.length > 1 ? `<button class="primary" data-crash-off="${esc(r.suspects.map(m => m.id).join('\n'))}">Disable all ${r.suspects.length} & retry</button>` : ''}`
      : '<p>No specific mod found. Check the log, or try "Play without mods" in Options.</p>'}
    ${r.snippet ? `<pre class="snip">${esc(r.snippet)}</pre>` : ''}
    ${p?.type !== 'steam' && p?.mods.filter(m => !m.disabled).length > 1 ? `<p class="small">Not sure which mod? The crash finder switches half of them off each round; you press Play and it finds the one (about ${Math.ceil(Math.log2(p.mods.filter(m => !m.disabled).length))} rounds).</p>` : ''}
    <menu><button data-crash-logs>Open logs</button>${p?.type !== 'steam' ? '<button data-crash-find>Find the crashing mod</button>' : ''}${p?.type === 'modrinth' ? '<button data-crash-find="auto">Find it automatically</button>' : ''}<button class="primary" data-close-crash>Close</button></menu>`
  $('#crashDlg').dataset.pid = pid; $('#crashDlg').showModal()
}
$('#crashDlg').addEventListener('click', async e => {
  const pid = $('#crashDlg').dataset.pid
  if (e.target.closest('[data-close-crash]')) return $('#crashDlg').close()
  const cf = e.target.closest('[data-crash-find]')
  if (cf) { $('#crashDlg').close(); const np = await run(() => api.bisectStart(pid)); if (!np) return; setProfile(np), cur = np, tab = 'installed'
    if (cf.dataset.crashFind === 'auto') return autoFind = { pid }, render(), toast('Crash finder: playing each round by itself'), startGame(pid)
    render(), toast('Crash finder started: press Play'); return }
  if (e.target.closest('[data-crash-logs]')) { $('#crashDlg').close(); cur = profiles.find(p => p.id === pid); tab = 'logs'; return render() }
  const off = e.target.closest('[data-crash-off]')?.dataset.crashOff
  if (!off) return
  $('#crashDlg').close()
  let p; for (const id of off.split('\n')) p = await run(() => api.setDisabled(pid, id, true)); if (!p) return
  setProfile(p); cur = p; render(); toast(`${off.includes('\n') ? 'Mods' : 'Mod'} disabled — starting again`)
  $('#play').click()
})

const dls = {}
function dlUpdate(d) {
  const q = $('#dlq')
  if (d.done) delete dls[d.id]; else dls[d.id] = d
  q.hidden = !Object.keys(dls).length
  q.innerHTML = `<b>${ic('download', 'i sm')} Downloads</b>` + Object.values(dls).map(x => `<div class="dl"><span>${esc(x.name)}</span>
    <small>${x.total ? Math.min(99, Math.round(x.got / x.total * 100)) + '%' : 'Downloading…'}${x.speed ? ` · ${(x.speed / 1e6).toFixed(1)} MB/s` : ''}</small><div class="bar ${x.total ? '' : 'busy'}"><i data-w="${x.total ? Math.min(100, x.got / x.total * 100) : 30}"></i></div></div>`).join('')
  q.querySelectorAll('[data-w]').forEach(i => i.style.width = i.dataset.w + '%') // CSP blocks inline style attributes
}

// ---- Minecraft server ----
const appendTo = (v, line) => v && logBatch(v, line)
const syncProg = {} // pid -> { text, pct } while a shared world downloads
const syncBar = pid => { const g = syncProg[pid]; return g ? `<div id="syncBar"><small>${esc(g.text)}${g.pct == null ? '' : ` · ${g.pct}%`}</small><progress max="100" ${g.pct == null ? '' : `value="${g.pct}"`}></progress></div>` : '' }
let plugTimer, srvSaveT, srvTab = 'console', plugSrc = 'modrinth', selPlayers = new Set(), pfilter = 'all', smodFilter = 'all', smodQ = ''
const filterSmods = () => document.querySelectorAll('.smods .prow').forEach(r => r.hidden = !!smodQ && !r.dataset.q.includes(smodQ.toLowerCase()))
$('#list').addEventListener('input', e => { if (e.target.id === 'smodQ') smodQ = e.target.value, filterSmods() })
$('#list').addEventListener('change', async e => {
  const k = tab === 'server' && e.target.dataset.smod; if (!k) return
  e.target.disabled = true
  const p = await run(() => api.setServerMod(cur.id, k, e.target.checked, !!e.target.dataset.client))
  if (p) setProfile(p); showServer()
})
// Server memory hint: how much is left for Windows (and the game, if you play on this PC too).
const memHint = (mb, ram) => { const left = (ram - mb) / 1024
  return mb > ram * 0.75 ? `<span class="warnc">Leaves only ${left.toFixed(1)} GB for Windows and the game. 2–4 GB is enough for most servers.</span>` : `Leaves ${left.toFixed(1)} GB for Windows${ram < 12e3 ? ' and the game' : ''}. 2–4 GB is enough for most servers, 6+ for big modpacks.` }
const KINDS = { profile: 'This profile (mods)', pack: 'Server pack (zip)', paper: 'Paper (plugins)', purpur: 'Purpur (plugins)', bedrock: 'Bedrock Dedicated Server' }
// The modpack's own server files (a zip from its website): pick it, the app unpacks and starts it.
const packRow = () => `<div class="setrow"><div><b>Server pack</b><small>${cur.server?.pack ? esc(cur.server.pack) : "The zip from the modpack's website (download it first)"}</small></div><button type="button" id="srvPack" class="${cur.server?.pack ? '' : 'primary'}">${ic('folder')} ${cur.server?.pack ? 'Replace…' : 'Choose zip…'}</button></div>`
// Minecraft § color codes -> spans (MOTD preview).
const MC_COLORS = '000000,0000AA,00AA00,00AAAA,AA0000,AA00AA,FFAA00,AAAAAA,555555,5555FF,55FF55,55FFFF,FF5555,FF55FF,FFFF55,FFFFFF'.split(',')
const motdHtml = s => { const br = t => esc(t).replace(/\\n/g, '<br>'); return String(s).split(/[§&]([0-9a-fk-or])/i).map((part, i, a) => i % 2 ? '' : i ? `<span class="c${a[i - 1].toLowerCase()}">${br(part)}</span>` : br(part)).join('') }
async function showServer() {
  const id = cur.id, [s, sy] = await Promise.all([api.serverStatus(id), api.syncStatus(id, srvTab === 'sync')])
  if (cur.id !== id || tab !== 'server') return
  const o = { maxMem: recMem(s.ram), port: s.kind === 'bedrock' ? 19132 : 25565, online: true, ...s.opts }, kind = s.kind
  const state = !s.running ? 'Stopped' : s.saving ? 'Saving world…' : s.online ? 'Online' : 'Starting…'
  const plugins = kind === 'paper' || kind === 'purpur'
  const modded = kind === 'pack' || (kind === 'profile' && !['vanilla', 'horizon'].includes(cur.mc.loader))
  const tabs = ['console', 'players', ...(modded ? ['mods'] : []), ...(kind === 'pack' ? ['configs'] : []), ...(plugins ? ['plugins'] : []), 'settings', 'sync', 'backups', 'help'].map(t => `<button data-stab="${t}" class="${srvTab === t ? 'on' : ''}">${t === 'sync' ? 'World sync' : t[0].toUpperCase() + t.slice(1)}</button>`).join('')
  if (srvTab === 'plugins' && !plugins) srvTab = 'console'
  if ((srvTab === 'mods' && !modded) || (srvTab === 'configs' && kind !== 'pack')) srvTab = 'console'
  const up = s.online && s.since ? Math.round((Date.now() - s.since) / 60e3) : 0, uptime = up >= 60 ? `${Math.floor(up / 60)} h ${up % 60} min` : `${up} min`
  $('#list').innerHTML = `<div class="srv">
    <div class="srvcard ${s.online ? 'on' : s.running ? 'mid' : ''}">
      <div class="sic">${s.icon ? `<img src="${s.icon}" alt="">` : ic('server')}</div>
      <div class="sinfo"><div class="stitle"><b>${esc(cur.name)}</b><span class="pill"><span class="dot ${s.online ? 'on' : s.running ? 'mid' : ''}"></span>${state}</span></div>
        <small class="muted">${esc(KINDS[kind])}${kind === 'profile' ? ` · ${esc(cur.mc.loader)} ${esc(cur.mc.version)}` : ''}${s.online ? ` · ${s.players.length} player${s.players.length === 1 ? '' : 's'} · up ${uptime}` : ''}</small></div>
      <button class="icon" data-srvdir="${kind === 'bedrock' ? 'server-bedrock' : kind === 'pack' ? 'server-pack' : 'server'}" title="Open server files">${ic('folder')}</button>
      ${s.running ? `<button id="srvRestart">${ic('refresh')} Restart</button><button id="srvStop" class="danger">${ic('stop')} Stop</button>` : `<button id="srvStart" class="primary">${ic('play')} Start server</button>`}</div>
    ${!s.running && sy.lock && !sy.lock.mine ? `<div class="banner">${ic('globe')}<div><b>${esc(sy.lock.host.split('@')[0])} is hosting this world now</b><p>${sy.lock.address ? `Address: <code>${esc(sy.lock.address)}</code>` : 'Waiting for their public address…'}</p></div>${sy.lock.address ? `<button class="primary" data-joinhost="${esc(sy.lock.address)}">${ic('play')} Join</button>` : ''}</div>` : ''}
    ${!s.running && sy.dir && sy.meta && !sy.lock ? `<div class="banner">${ic('refresh')}<div><b>Shared world v${sy.meta.version}</b><p>Last saved by ${esc(String(sy.meta.by).split('@')[0])} · ${new Date(sy.meta.savedAt).toLocaleString()}${sy.meta.version > sy.local ? ' · newer than yours, downloads when you start' : ''}</p></div></div>` : ''}
    ${!s.running && s.issues.length ? `<div class="banner warn">${ic('alert')}<div><b>The server stopped with problems</b>${s.issues.map(i => `<p>${esc(i)}</p>`).join('')}</div><button id="srvShareLog">${ic('share')} Share log</button></div>` : ''}
    ${s.running ? `<div class="addrs">
        ${[['LAN', s.lan], ...(kind === 'bedrock' && !s.playit && !s.address ? [] : [['Online', s.address]]), ...(s.bedrock && kind !== 'bedrock' ? [['Bedrock', s.bedrockPublic || s.bedrock]] : []), ...(s.voice ? [['Voice chat', s.voice]] : [])]
          .map(([l, v]) => v ? `<button type="button" class="addrchip" data-copy-text="${esc(v)}" title="Copy"><small>${l}</small><code>${esc(v)}</code>${ic('copy', 'i sm')}</button>` : '').join('')}
        ${!s.address && !(kind === 'bedrock' && !s.playit) ? `<button id="srvShare" ${s.online ? '' : 'disabled'}>${ic('globe')} Get public address</button>` : ''}
        ${s.address ? `<button id="srvInvite" class="primary">${ic('share')} Copy invite link</button>` : ''}</div>
      ${kind === 'bedrock' && !s.playit && !s.address ? `<p class="muted small">Bedrock online play: link playit.gg in Settings → Accounts, or forward UDP port ${esc(o.port)} on your router.</p>` : ''}
      ${s.voice ? '<p class="muted small">Voice chat: set the Voice chat address as voice_host in config/voicechat/voicechat-server.properties.</p>' : ''}` : ''}
    ${s.running ? `<div id="sstats" class="sstats" data-max="${+o.maxMem || 2048}">${statsHtml(s.stats, +o.maxMem || 2048)}</div>` : ''}
    <div class="dtabs stabs">${tabs}</div><div id="spane"></div></div>`
  const pane = $('#spane')
  // First time: one setup screen (type, memory, who can join, EULA) instead of tabs, so Start works on the first click.
  if (!o.eula && !s.running) {
    $('.stabs').hidden = true
    const kinds = { profile: [`Your mods`, `${cur.mods.filter(m => !m.disabled).length} mods · ${esc(cur.mc.loader)} ${esc(cur.mc.version)}`], pack: ['Server pack', "A modpack's own server zip"], paper: ['Paper', 'Plugins, fastest for plain Minecraft'], purpur: ['Purpur', 'Paper with more options'], bedrock: ['Bedrock', 'Phones, consoles, Windows edition'] }
    pane.innerHTML = `<form id="srvForm" class="srvopts srvsetup"><div class="hero"><h3>Host ${esc(cur.name)} for your friends</h3><p class="muted">Runs on this PC. After it starts, press <b>Get public address</b> and send it to friends: no router setup needed.</p></div>
      <h4>1 · What to run</h4><div class="kinds">${Object.entries(kinds).filter(([k]) => !['vanilla', 'horizon'].includes(cur.mc.loader) || k !== 'profile').map(([k, [t, d]]) => `<label class="kindcard"><input type="radio" name="kind" value="${k}" ${kind === k ? 'checked' : ''}><b>${t}</b><small>${d}</small></label>`).join('')}</div>
      <h4>2 · Settings</h4><div class="setcard">
        ${kind === 'pack' ? packRow() : ''}
        ${kind === 'bedrock' ? '' : `<div class="setrow"><div><b>Memory <span id="memOut" class="muted">${(o.maxMem / 1024).toFixed(1)} GB</span></b><small id="memHint">${memHint(o.maxMem, s.ram)}</small></div><input name="maxMem" type="range" min="1024" max="${Math.max(2048, s.ram - 1024)}" step="512" value="${+o.maxMem}" id="memRange" data-ram="${s.ram}"></div>`}
        <label class="setrow"><div><b>Only real Minecraft accounts</b><small>Recommended. Turn off only for offline / cracked players</small></div><input type="checkbox" class="switch" name="online" ${o.online ? 'checked' : ''}></label>
        ${kind === 'bedrock' ? '' : `<label class="setrow"><div><b>Bedrock players too</b><small>Friends on phones and consoles can join</small></div><input type="checkbox" class="switch" name="geyser" ${o.geyser ? 'checked' : ''}></label>`}
        <label class="setrow"><div><b>Restart after a crash</b></div><input type="checkbox" class="switch" name="autoRestart" ${o.autoRestart !== false ? 'checked' : ''}></label>
      </div>
      <h4>3 · Agree and start</h4><div class="setcard"><label class="setrow" id="eulaRow"><div><b>I agree to the Minecraft EULA</b><small>Mojang's rules for running a server. <a data-href="${kind === 'bedrock' ? 'https://minecraft.net/terms' : 'https://aka.ms/MinecraftEULA'}">Read it</a></small></div><input type="checkbox" class="switch" name="eula"></label></div>
      <button type="button" class="primary big" id="srvStart">${ic('play')} Start server</button>
      <p class="muted small">The first start downloads Java and the server files (a few minutes). More options: Settings tab after the first start.</p></form>`
    return
  }
  if (srvTab === 'console') {
    pane.innerHTML = `<div id="slog" class="console">${s.log.map(l => `<div class="${logClass(l)}">${esc(l)}</div>`).join('')}</div>
      <div class="row"><input id="scmd" placeholder="Server command, Enter to send (↑ ↓ for earlier ones)" ${s.running ? '' : 'disabled'}><button id="srvShareLog" class="grow0">${ic('share')} Share log</button></div>
      ${s.online ? `<div class="qcmd">${QUICK.filter(([, , b]) => kind !== 'bedrock' || b).map(([l, c]) => `<button type="button" data-qcmd="${esc(c)}">${l}</button>`).join('')}
        ${kind !== 'bedrock' ? '<button type="button" id="srvPregen" title="Generate the world around spawn now (Chunky), so exploring later doesn\'t lag">Pregenerate world</button>' : ''}</div>` : ''}`
    $('#slog').scrollTop = $('#slog').scrollHeight
  }
  if (srvTab === 'players') {
    const pl = await api.serverPlayers(id), dis = s.running ? '' : 'disabled', bed = pl.bedrock
    const has = (l, n) => (l || []).includes(n), names = [...new Set([...pl.online, ...(pl.ops || []), ...pl.whitelist, ...(pl.banned || []), ...(pl.known || [])])]
    const groups = { all: names, online: pl.online, op: pl.ops || [], allow: pl.whitelist, banned: pl.banned || [] }
    if (!groups[pfilter]) pfilter = 'all'
    const tag = (on, label, cls = '') => on ? `<span class="tag ${cls}">${label}</span>` : ''
    const act = (a, n, label, cls = '') => `<button type="button" data-pact="${a}" data-name="${esc(n)}" class="${cls}" ${dis}>${label}</button>`
    const row = n => `<div class="prow ${has(pl.online, n) ? 'on' : ''}"><input type="checkbox" data-psel="${esc(n)}" ${selPlayers.has(n) ? 'checked' : ''} title="Select">
      <img src="https://mc-heads.net/avatar/${esc(n)}/32" alt="" loading="lazy"><div class="pname"><b>${esc(n)}</b><span>${playedTag(pl.history?.[n], has(pl.online, n))}${tag(has(pl.online, n), 'Online', 'ok')}${tag(has(pl.ops, n), 'Operator')}${tag(has(pl.whitelist, n), bed ? 'Allowlist' : 'Whitelist')}${tag(has(pl.banned, n), 'Banned', 'bad')}</span></div>
      <div class="pacts">${has(pl.online, n) ? act('kick', n, 'Kick') : ''}${bed ? '' : has(pl.ops, n) ? act('deop', n, 'Remove op') : act('op', n, 'Make op')}
        ${has(pl.whitelist, n) ? act('disallow', n, bed ? 'Remove from allowlist' : 'Remove from whitelist') : act('allow', n, bed ? 'Allowlist' : 'Whitelist')}
        ${bed ? '' : has(pl.banned, n) ? act('pardon', n, 'Unban') : act('ban', n, 'Ban', 'danger')}
        ${bed || !has(pl.known, n) ? '' : `<button type="button" class="icon" data-preset="${esc(n)}" ${s.running ? 'disabled' : ''} title="Reset inventory, stats and advancements (server stopped)">${ic('trash')}</button>`}</div></div>`
    const labels = { all: 'Everyone', online: 'Online', op: 'Operators', allow: bed ? 'Allowlist' : 'Whitelist', banned: 'Banned' }
    pane.innerHTML = `${s.running ? '' : '<p class="muted small">Start the server to change players. Reset (trash icon) works while it is stopped.</p>'}
      <div class="row pbar"><div class="chips">${Object.entries(labels).filter(([k]) => !(bed && (k === 'banned' || k === 'op'))).map(([k, l]) => `<button type="button" class="chip ${pfilter === k ? 'on' : ''}" data-pfilter="${k}">${l} <em>${groups[k].length}</em></button>`).join('')}</div>
        <div class="row addp"><input id="plname" placeholder="Add player by name" maxlength="16"><button data-padd="allow" ${dis}>${bed ? 'Allowlist' : 'Whitelist'}</button>${bed ? '' : `<button data-padd="op" ${dis}>Make op</button>`}</div></div>
      ${selPlayers.size ? `<div class="bulk"><b>${selPlayers.size} selected</b><button data-pbulk="op" ${dis}>Op</button><button data-pbulk="allow" ${dis}>Whitelist</button><button data-pbulk="kick" ${dis}>Kick</button>
        ${bed ? '' : `<button data-pbulk="ban" ${dis}>Ban</button><button data-pbulk="reset" ${s.running ? 'disabled' : ''}>Reset data</button>`}<button data-pbulk="none" class="icon">Clear</button></div>` : ''}
      <div class="plist">${groups[pfilter].map(row).join('') || `<p class="muted small">${pfilter === 'online' ? 'Nobody online right now.' : 'Nobody here yet.'}</p>`}</div>`
  }
  // Mods the server loads: switch one off for the server only (e.g. one that errors on a dedicated server); the game keeps it.
  if (srvTab === 'configs') showConfigs('server')
  // Server pack: its own mods folder. Add a .jar or a server-side mod from Modrinth, switch off, remove.
  if (srvTab === 'mods' && kind === 'pack') {
    const rows = await api.packMods(id).catch(e => (toast(e.message, true), []))
    if (cur.id !== id || srvTab !== 'mods') return
    pane.innerHTML = `${s.running ? `<div class="banner">${ic('alert')}<div><b>Stop the server to change mods</b></div></div>` : ''}
      <div class="row pbar"><input id="smodQ" type="search" placeholder="Filter ${rows.length} mods" value="${esc(smodQ)}"><button id="pmJar" ${s.running ? 'disabled' : ''}>${ic('folder')} Add .jar…</button></div>
      <div class="plist smods">${rows.map(r => `<label class="prow" data-q="${esc(r.file.toLowerCase())}"><input type="checkbox" class="switch" data-pmod="${esc(r.file)}" ${r.on ? 'checked' : ''} ${s.running ? 'disabled' : ''}>
        <span class="noicon">${esc([...r.name][0] || '?')}</span><div class="pname"><b>${esc(r.name)}</b><span>${r.on ? '' : '<span class="tag bad">Off</span>'}</span></div><small class="muted">${(r.size / 1048576).toFixed(1)} MB</small>
        <button type="button" class="icon" data-pmrm="${esc(r.file)}" title="Remove" ${s.running ? 'disabled' : ''}>${ic('trash')}</button></label>`).join('') || '<p class="muted small">No mods folder yet. Choose the server pack in Settings.</p>'}</div>
      <h4>ADD FROM MODRINTH</h4><div class="search">${ic('search')}<input id="plugQ" type="search" placeholder="Search server mods for ${esc(cur.mc.loader)} ${esc(cur.mc.version)}"></div><div id="plugList"></div>`
    filterSmods(); pluginSearch()
  } else if (srvTab === 'mods') {
    pane.innerHTML = '<div class="skel"></div>'
    const rows = await api.serverMods(id).catch(e => (toast(e.message, true), []))
    if (cur.id !== id || srvTab !== 'mods') return
    const n = { all: rows.length, on: rows.filter(r => r.on).length, off: rows.filter(r => !r.on).length }
    if (!['all', 'on', 'off'].includes(smodFilter)) smodFilter = 'all'
    const why = r => r.disabled ? '<span class="tag">Off in profile</span>' : r.off ? '<span class="tag bad">Off on server</span>' : r.client && !r.forced ? '<span class="tag">Client-only, skipped</span>' : r.forced ? '<span class="tag warn">Client-only, forced on</span>' : ''
    const show = rows.filter(r => smodFilter === 'all' || (smodFilter === 'on') === r.on)
    pane.innerHTML = `${s.running ? `<div class="banner">${ic('refresh')}<div><b>Changes apply when the server restarts</b></div><button id="srvRestart">${ic('refresh')} Restart</button></div>` : ''}
      <div class="row pbar"><div class="chips">${[['all', 'All'], ['on', 'Loaded'], ['off', 'Not loaded']].map(([k, l]) => `<button type="button" class="chip ${smodFilter === k ? 'on' : ''}" data-smf="${k}">${l} <em>${n[k]}</em></button>`).join('')}</div>
        <input id="smodQ" type="search" placeholder="Filter mods" value="${esc(smodQ)}"></div>
      <div class="plist smods">${show.map(r => `<label class="prow" data-q="${esc((r.name + ' ' + (r.pack || '') + ' ' + r.file).toLowerCase())}"><input type="checkbox" class="switch" data-smod="${esc(r.key)}" data-client="${r.client ? 1 : ''}" ${r.on ? 'checked' : ''} ${r.disabled ? 'disabled title="Switched off in the profile (Installed tab)"' : ''}>
        ${r.icon ? `<img src="${esc(r.icon)}" alt="" loading="lazy">` : `<span class="noicon">${ic('package')}</span>`}<div class="pname"><b>${esc(r.name)}</b><span>${why(r)}${r.pack ? `<span class="tag">${esc(r.pack)}</span>` : ''}</span></div><small class="muted">${esc(r.file.slice(5))}</small></label>`).join('')
        || '<p class="muted small">No mods here.</p>'}</div>`
    filterSmods()
  }
  if (srvTab === 'plugins') {
    const installed = s.opts.plugins || []
    pane.innerHTML = `<div class="section"><h4>INSTALLED PLUGINS (${installed.length})</h4>${installed.map(x => `<div class="acct">${x.icon ? `<img src="${esc(x.icon)}" alt="">` : ''}<b>${esc(x.name)}</b><span class="tag">${esc(x.version)}</span><span class="muted small">${x.src === 'hangar' ? 'Hangar' : 'Modrinth'}</span>
        <button class="icon" data-prm="${esc(x.id)}" title="Remove">${ic('trash')}</button></div>`).join('') || '<p class="muted small">No plugins yet.</p>'}</div>
      <div class="row"><select id="plugSrc"><option value="modrinth" ${plugSrc === 'modrinth' ? 'selected' : ''}>Modrinth</option><option value="hangar" ${plugSrc === 'hangar' ? 'selected' : ''}>Hangar (PaperMC)</option></select>
        <div class="search grow2"><svg class="i"><use href="#i-search"/></svg><input id="plugQ" type="search" placeholder="Search plugins"></div></div>
      <div id="plugList"></div><p class="muted small">Plugin changes apply after a restart.</p>`
    pluginSearch()
  }
  if (srvTab === 'settings') {
    const pr = await api.serverProps(id), v = (k, d) => esc(pr[k] ?? d)
    const sel = (k, opts, d) => `<select name="${k}">${opts.map(x => `<option ${String(pr[k] ?? d) === x ? 'selected' : ''}>${x}</option>`).join('')}</select>`
    const row = (title, desc, control, col) => `<div class="setrow${col ? ' col' : ''}"><div><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</div>${control}</div>`
    const sw = (name, on) => `<input type="checkbox" class="switch" name="${name}" ${on ? 'checked' : ''}>`
    const tog = (k, title, desc, d) => `<label class="setrow"><div><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</div><input type="checkbox" class="switch" data-prop="${k}" ${String(pr[k] ?? d) === 'true' ? 'checked' : ''}></label>`
    const bedrock = kind === 'bedrock', ram = s.ram
    pane.innerHTML = `<form id="srvForm" class="srvopts">
        <h4>Startup</h4><div class="setcard">
          ${row('Server type', 'What runs: your mods, plugins, or Bedrock', `<select name="kind" id="srvKind" ${s.running ? 'disabled' : ''}>${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
          ${bedrock ? '' : row(`Memory <span id="memOut" class="muted">${(o.maxMem / 1024).toFixed(1)} GB</span>`, `<span id="memHint">${memHint(o.maxMem, ram)}</span>`, `<input name="maxMem" type="range" min="1024" max="${Math.max(2048, ram - 1024)}" step="512" value="${+o.maxMem}" id="memRange" data-ram="${ram}">`)}
          ${kind === 'pack' ? packRow() : ''}
          ${row('Port', 'Change it only if another program uses this one', `<input name="port" type="number" class="num" min="1024" max="65535" value="${+o.port}">`)}
          ${kind === 'profile' && !['vanilla', 'horizon'].includes(cur.mc.loader) ? row(`${esc(cur.mc.loader)} loader`, 'Newest loader for this Minecraft version', `<button type="button" id="srvLoader">${ic('up')} Update${cur.mods.some(m => m.id === 'P7dR8mSH') ? ' + Fabric API' : ''}</button>`) : ''}
        </div>
        <h4>Who can join</h4><div class="setcard">
          <label class="setrow"><div><b>Only real Minecraft accounts</b><small>Online mode: blocks cracked / offline accounts</small></div>${sw('online', o.online)}</label>
          ${bedrock ? '' : `<label class="setrow"><div><b>Bedrock players too</b><small>Phones, consoles and Windows edition join through Geyser + Floodgate</small></div>${sw('geyser', o.geyser)}</label>`}
        </div>
        <h4>Automatic</h4><div class="setcard">
          <label class="setrow"><div><b>Restart after a crash</b><small>At most 3 times in 10 minutes</small></div>${sw('autoRestart', o.autoRestart)}</label>
          <label class="setrow"><div><b>Public address on start</b><small>Gets the public address (playit.gg, router or bore) every time the server starts, no button press</small></div>${sw('autoPublic', o.autoPublic)}</label>
          <label class="setrow"><div><b>Back up when it stops</b><small>The world is saved to Backups every time</small></div>${sw('backupOnStop', o.backupOnStop)}</label>
          ${row('Back up every', '', `<select name="backupEvery">${[0, 1, 3, 6, 12, 24].map(h => `<option value="${h}" ${+o.backupEvery === h ? 'selected' : ''}>${h ? `${h} hour${h > 1 ? 's' : ''}` : 'Never'}</option>`).join('')}</select>`)}
          ${row('Restart every', 'Keeps big modpacks smooth', `<select name="restartEvery">${[0, 6, 12, 24].map(h => `<option value="${h}" ${+o.restartEvery === h ? 'selected' : ''}>${h ? `${h} hours` : 'Never'}</option>`).join('')}</select>`)}
          ${row('Commands on start', 'One per line, e.g. <code>say Server is up!</code>', `<textarea name="onStart" rows="2">${esc(o.onStart || '')}</textarea>`, true)}
          ${row('Commands on stop', '', `<textarea name="onStop" rows="2">${esc(o.onStop || '')}</textarea>`, true)}
        </div>
        <div class="setcard"><label class="setrow"><div><b>Minecraft EULA</b><small>I agree to the <a data-href="${bedrock ? 'https://minecraft.net/terms' : 'https://aka.ms/MinecraftEULA'}">Minecraft EULA</a>${bedrock ? ' and <a data-href="https://go.microsoft.com/fwlink/?LinkId=521839">Privacy Policy</a>' : ''}</small></div>${sw('eula', o.eula)}</label></div>
      </form>
      <form id="propsForm" class="srvopts">
        <h4>World & rules ${s.running ? '<span class="muted small">· applies after a restart</span>' : ''}</h4>
        <div class="setcard">
          ${bedrock ? row('Server name', '', `<input name="server-name" value="${v('server-name', cur.name)}">`) : `
          ${row('Message of the day', 'Shown in the server list. § or & color codes', `<input name="motd" id="motd" value="${v('motd', cur.name)}"><div class="motdprev" id="motdPrev">${motdHtml(pr.motd ?? cur.name)}</div>`, true)}
          ${row('Server icon', 'Any picture, made 64 × 64', `<button type="button" id="srvIconBtn">${s.icon ? `<img class="sicon" src="${s.icon}" alt="">` : ic('file')} Change</button>`)}`}
          ${row('Game mode', '', sel('gamemode', ['survival', 'creative', 'adventure', ...(bedrock ? [] : ['spectator'])], 'survival'))}
          ${row('Difficulty', '', sel('difficulty', ['peaceful', 'easy', 'normal', 'hard'], 'easy'))}
          ${row('Max players', '', `<input name="max-players" type="number" class="num" min="1" max="200" value="${v('max-players', 10)}">`)}
          ${row('View distance', 'Chunks; lower is faster', `<input name="view-distance" type="number" class="num" min="3" max="32" value="${v('view-distance', 10)}">`)}
          ${row('World seed', 'Only used when a new world is made', `<input name="level-seed" value="${v('level-seed', '')}" placeholder="Random">`)}
          ${bedrock ? '' : row('Spawn protection', 'Blocks around spawn only ops can change', `<input name="spawn-protection" type="number" class="num" min="0" value="${v('spawn-protection', 16)}">`)}
        </div>
        <div class="setcard">${bedrock ? tog('allow-cheats', 'Cheats', '', 'false') + tog('allow-list', 'Allowlist only', 'Only players on the allowlist can join', 'false') : `
          ${tog('pvp', 'PvP', 'Players can hurt each other', 'true')}${tog('white-list', 'Whitelist only', 'Only whitelisted players can join', 'false')}
          ${tog('force-gamemode', 'Force game mode', 'Everyone gets the game mode above when joining', 'false')}${tog('allow-flight', 'Allow flight', 'Needed by some mods (jetpacks, wings)', 'false')}
          ${tog('hardcore', 'Hardcore', 'One life', 'false')}${tog('allow-nether', 'Nether', '', 'true')}${tog('enable-command-block', 'Command blocks', '', 'false')}`}</div>
        ${bedrock ? '' : `<h4>Resource pack</h4><div class="setcard">
          ${row('Pack link', 'An https link players download (Modrinth, Dropbox…)', `<input name="resource-pack" id="rpUrl" value="${v('resource-pack', '')}">`, true)}
          ${row('SHA1', 'Lets players skip downloading it again', `<span class="row"><input name="resource-pack-sha1" id="rpSha" value="${v('resource-pack-sha1', '')}"><button type="button" id="rpHash" class="grow0">Calculate</button></span>`, true)}
          ${tog('require-resource-pack', 'Require the pack', 'Players who decline are kicked', 'false')}</div>`}
      </form>
      <div class="srvopts"><h4>Delete</h4><div class="setcard">${row('Delete server', "Removes the server files and its world. The game profile, your own worlds and server backups stay", `<button type="button" id="srvDelete" class="danger" ${s.running ? 'disabled' : ''}>${ic('trash')} Delete server</button>`)}</div></div>
      <input type="file" id="srvIconFile" accept="image/*" hidden>`
  }
  if (srvTab === 'sync') {
    const stc = sy.syncthing, pct = x => `${Math.floor(x)}%`
    pane.innerHTML = `<div class="section"><h4>SHARED WORLD FOLDER</h4>${kind === 'pack' ? '<p class="muted small">The server pack\'s mods and configs go with the world: whoever hosts next runs the same ones. Everyone picks the same server pack zip once.</p>' : ''}
      ${stc ? `<div class="acct">${ic('refresh')}<b>Built-in Syncthing with your group</b>${stc.error ? `<span class="tag upd">${esc(stc.error)}</span>` : `<span class="tag">${stc.needBytes ? `getting ${pct((1 - stc.needBytes / (stc.globalBytes || 1)) * 100)}` : 'up to date'}</span>`}
          <button id="syncGroup" ${s.running ? 'disabled' : ''} title="Add group members who turned it on since">${ic('refresh')} Update members</button><button class="icon" id="syncOff" ${s.running ? 'disabled' : ''} title="Stop syncing">${ic('x')}</button></div>
        ${(stc.peers || []).map(p => `<div class="acct"><img src="${avatarOf(p.name)}" alt="" class="av"><b>${esc(p.name)}</b><span class="muted small">${p.connected ? 'online' : 'offline'} · ${p.completion >= 100 ? 'has your latest world' : `has ${pct(p.completion)}`}</span></div>`).join('')
          || '<p class="muted small">No group member has turned on Sync with my group yet. They do it once in their Server → World sync.</p>'}
        ${(stc.peers || []).length && !(stc.peers || []).some(p => p.connected) ? `<p class="muted small">${ic('alert', 'i sm')} Nobody is online right now: friends get the world when you and one of them are online at the same time.</p>` : ''}`
      : sy.dir ? `<div class="acct">${ic('folder')}<b class="path">${esc(sy.dir)}</b>${sy.missing ? '<span class="tag upd">Not found</span>' : ''}<button id="syncPick" ${s.running ? 'disabled' : ''}>Change</button><button class="icon" id="syncOff" ${s.running ? 'disabled' : ''} title="Stop syncing">${ic('x')}</button></div>`
        : `<div class="row"><button id="syncGroup" class="primary grow0" ${s.running || !sy.shared ? 'disabled' : ''} title="${sy.shared ? 'Syncs the world straight between your group\'s PCs. Nothing to install.' : 'Make this pack a shared group first (Share tab)'}">${ic('user')} Sync with my group</button>
          <button id="syncPick" class="grow0" ${s.running ? 'disabled' : ''}>${ic('folder')} Use a cloud folder</button></div>
          ${sy.shared ? '' : '<p class="muted small">Sync with my group needs a shared group: Share tab → Play this pack together.</p>'}`}
      ${sy.dir && !sy.missing ? `<div class="addr">
        <div><small>SHARED VERSION</small><b>${sy.meta ? `v${sy.meta.version} · ${esc(String(sy.meta.by).split('@')[0])} · ${new Date(sy.meta.savedAt).toLocaleString()}` : 'Empty — your world uploads when the server stops'}</b></div>
        <div><small>YOUR COPY</small><b>v${sy.local}</b></div>
        <div><small>HOST</small><b>${sy.lock ? `${esc(sy.lock.host.split('@')[0])}${sy.lock.mine ? ' (you)' : ''}${sy.lock.address ? ` · ${esc(sy.lock.address)}` : ''}` : 'Nobody is hosting'}</b></div>
        <div class="row"><button id="syncUp" ${sy.lock && !sy.lock.mine ? 'disabled' : ''}>${ic('up')} Upload now</button><button id="syncDown" ${s.running || syncProg[id] || (sy.lock && !sy.lock.mine) ? 'disabled' : ''}>${ic('download')} Download latest</button></div>${syncBar(id)}</div>` : ''}</div>
      <div class="section"><h4>HOW IT WORKS</h4><ol class="steps">
        <li><b>Sync with my group</b>: everyone in the shared group presses it once. The world goes straight between your PCs (built-in Syncthing, encrypted); it moves only while two of you are online. Or <b>use a cloud folder</b>: a folder in Google Drive, OneDrive or Dropbox that you share with your friends, picked by everyone here.</li>
        <li>Whoever presses Start downloads the newest world, becomes the host, and the others see "is hosting now" with a Join button.</li>
        <li>When the host stops, the world is uploaded again (also every 30 minutes while running), so the next friend can host.</li></ol>
      <p class="muted small">Only one person can host at a time. Wait until the cloud app shows the folder as synced before starting. Your previous copy is kept in Backups whenever a newer world is downloaded.</p></div>`
  }
  if (srvTab === 'backups') {
    const list = await api.backups(id)
    pane.innerHTML = `<div class="row"><button id="bkNow" class="primary grow0">${ic('download')} Back up now</button><button type="button" class="grow0" data-srvdir="server-backups">${ic('folder')} Open backups folder</button></div>
      ${list.map(b => `<div class="acct"><b>${esc(b.name)}</b><span class="muted small">${(b.size / 1e6).toFixed(1)} MB · ${new Date(b.time).toLocaleString()}</span>
        <button data-restore="${esc(b.name)}" ${s.running ? 'disabled title="Stop the server first"' : ''}>Restore</button><button class="icon" data-delbk="${esc(b.name)}">${ic('trash')}</button></div>`).join('') || '<p class="muted small">No backups yet.</p>'}`
  }
  if (srvTab === 'help') {
    pane.innerHTML = '<p class="muted">Running checks…</p>'
    const d = await api.diagnostics(id)
    if (srvTab !== 'help') return
    pane.innerHTML = `<div class="section"><h4>DIAGNOSTICS</h4>${d.map(x => `<div class="acct"><span class="dot ${x.ok ? 'on' : ''}"></span><b>${esc(x.name)}</b><span class="muted small">${esc(x.detail)}</span></div>`).join('')}</div>
      <div class="section"><h4>TIPS</h4><p class="muted small">Friends can't join? Use "Get public address" and send them the address. A linked playit.gg account (Settings → Accounts) is the most reliable and also works for Bedrock and voice chat. Mod servers need every player to have the same mods: send the invite link.
      If the free tunnel is down, forward port ${esc(o.port)} (TCP${kind === 'bedrock' ? '/UDP' : ''}) on your router to this PC.</p></div>
      <button id="srvShareLog">${ic('share')} Share server log</button> <button id="srvDiag">${ic('refresh')} Run again</button>`
  }
}
async function pluginSearch() {
  const mods = srvTab === 'mods', id = cur.id, r = await run(() => api.pluginSearch(id, mods ? 'mods' : plugSrc, $('#plugQ')?.value || '', 1))
  if (!r || srvTab !== (mods ? 'mods' : 'plugins')) return
  const have = new Set((profiles.find(p => p.id === id)?.server?.plugins || []).map(x => x.id))
  $('#plugList').innerHTML = r.items.map(m => `<div class="mod" data-pid="${esc(m.id)}">${m.icon ? `<img src="${esc(m.icon)}" alt="" loading="lazy" decoding="async">` : `<div class="noicon">${esc([...m.title || '?'][0])}</div>`}
    <div class="body"><div class="top"><b>${esc(m.title)}</b><small>by ${esc(m.author)}</small><small>${ic('download', 'i sm')} ${fmt(m.downloads)}</small></div><p>${esc(m.desc)}</p></div>
    <div class="actions">${mods ? `<button class="act" data-pmadd="${esc(m.id)}">${ic('download')} Add</button>` : `<button class="act ${have.has(m.id) ? 'done' : ''}" data-pinst="${esc(m.id)}">${have.has(m.id) ? installedBtn : `${ic('download')} Install`}</button>`}</div></div>`).join('') || `<p class="muted">No ${mods ? 'mods' : 'plugins'} found.</p>`
}
// Memory for a new server: more mods, more memory; at most half the PC's RAM.
const recMem = ram => { const n = cur.mods.filter(m => !m.disabled).length, want = n <= 20 ? 2048 : n <= 80 ? 4096 : n <= 160 ? 6144 : 8192; return Math.max(1024, Math.min(want, Math.floor(ram / 2 / 512) * 512)) }
// Fields on the form win; anything the form doesn't show (first-run setup) keeps its saved value.
function serverOpts() {
  const f = $('#srvForm'), saved = profiles.find(p => p.id === cur.id)?.server || {}
  if (!f) return saved
  const el = n => f.elements[n], on = (n, d) => el(n) ? el(n).checked : saved[n] ?? d, val = (n, d) => el(n)?.value ?? saved[n] ?? d
  return { ...saved, kind: val('kind'), maxMem: val('maxMem', saved.maxMem), port: val('port'), online: on('online', true), geyser: on('geyser', false),
    autoRestart: on('autoRestart', false), autoPublic: on('autoPublic', false), backupOnStop: on('backupOnStop', false), eula: on('eula', false),
    backupEvery: val('backupEvery', 0), restartEvery: val('restartEvery', 0), onStart: val('onStart', ''), onStop: val('onStop', '') }
}
async function serverStart(btn) {
  const o = serverOpts(), st = await api.serverStatus(cur.id)
  o.kind ||= st.kind
  if (!o.eula) {
    const r = $('#eulaRow') || $('#srvForm [name=eula]')?.closest('.setrow')
    if (r) { r.scrollIntoView({ block: 'center' }); r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash') } else { srvTab = 'settings'; await showServer() }
    return toast('Tick "I agree to the Minecraft EULA" first', true)
  }
  // Asked once per memory setting (not on every start); the Settings slider shows the same hint live.
  const okKey = `ramOk:${cur.id}`, okd = (() => { try { return localStorage.getItem(okKey) } catch {} })()
  if (o.kind !== 'bedrock' && +o.maxMem > st.ram * 0.75 && okd !== String(o.maxMem)) {
    if (!await sure(`${(o.maxMem / 1024).toFixed(1)} GB is most of this PC's ${(st.ram / 1024).toFixed(0)} GB memory: Windows and the game get very little and everything can slow down. Start anyway? (Not asked again for this setting.)`)) return
    try { localStorage.setItem(okKey, String(o.maxMem)) } catch {}
  }
  btn.disabled = true; btn.innerHTML = `${ic('refresh', 'i spin')} Preparing…`
  srvTab = 'console'
  const ok = await run(() => api.serverStart(cur.id, o))
  if (ok) setProfile({ ...cur, server: { ...cur.server, ...o } })
  showServer()
}
$('#list').addEventListener('click', async e => {
  if (tab !== 'server') return
  const t = e.target.closest('button'); if (!t) return
  const id = cur.id
  if (t.dataset.stab) return srvTab = t.dataset.stab, showServer()
  if (t.id === 'srvRestart') return run(() => api.serverRestart(id))
  if (t.id === 'srvDiag') return showServer()
  if (t.id === 'srvShareLog') {
    if (!await sure('Upload the server log to mclo.gs (public link)? Logs can contain player names and IP addresses.')) return
    const url = await run(() => api.shareLog(id, 'server')); if (url) navigator.clipboard.writeText(url), toast(`Log link copied: ${url}`), api.openExternal(url); return
  }
  if (t.dataset.joinhost) return run(() => startGame(id, { server: t.dataset.joinhost }))
  if (t.id === 'syncGroup') { t.disabled = true; t.lastChild.textContent = ' Starting Syncthing…'
    const r = await run(() => api.syncWithGroup(id))
    if (r) toast(r.devices.length ? `Syncing with ${r.devices.map(d => d.name).join(', ')}` : 'On. Group members join when they press Sync with my group too')
    return showServer() }
  if (t.id === 'syncPick') { const d = await api.pickFolder(); if (d && await run(() => api.setSyncDir(id, d))) toast('World sync folder set'); return showServer() }
  if (t.id === 'syncOff' && await sure('Stop syncing this server\'s world? Files in the shared folder stay.')) { await run(() => api.setSyncDir(id, null)); return showServer() }
  if (t.id === 'syncUp') { t.disabled = true; const v = await run(() => api.syncNow(id)); if (v) toast(`Uploaded world v${v}`); return showServer() }
  if (t.id === 'syncDown') { t.disabled = true; if (await run(() => api.syncPull(id))) toast('Downloaded the latest shared world'); return showServer() }
  if (t.id === 'srvDelete') {
    if (!await sure(`Delete the server of "${cur.name}"?\n\nIts files and world are deleted for good. Server backups stay (Backups tab of a new server can restore them).`)) return
    const p = await run(() => api.deleteServer(cur.id)); if (p) setProfile(p), srvTab = 'console', toast('Server deleted')
    return showServer()
  }
  if (t.id === 'srvPack') {
    const file = await api.openFile(['zip']); if (!file) return
    t.disabled = true; toast('Unpacking the server pack…')
    const sv = await run(() => api.importServerPack(cur.id, file)); if (sv) setProfile({ ...cur, server: sv }), toast('Server pack ready')
    return showServer()
  }
  if (t.id === 'srvLoader') {
    if (!await sure('Update the mod loader to the newest version? Make a backup first if this world matters.')) return
    const r = await run(() => api.updateLoader(id)); if (r) toast(`Loader ${r.from || 'auto'} → ${r.to}`), refresh(); return
  }
  if (t.id === 'srvIconBtn') return $('#srvIconFile').click()
  if (t.id === 'rpHash') { t.disabled = true; const h = await run(() => api.sha1Url($('#rpUrl').value.trim())); t.disabled = false; if (h) $('#rpSha').value = h, saveProps($('#propsForm')); return }
  if (t.dataset.pfilter) return pfilter = t.dataset.pfilter, showServer()
  if (t.dataset.smf) return smodFilter = t.dataset.smf, showServer()
  if (t.dataset.pact) return run(async () => { await api.playerAction(id, t.dataset.pact, t.dataset.name); setTimeout(showServer, 800) })
  if (t.dataset.padd) { const n = $('#plname').value.trim(); if (n) run(async () => { await api.playerAction(id, t.dataset.padd, n); setTimeout(showServer, 800) }); return }
  if (t.dataset.preset && await sure(`Reset ${t.dataset.preset}'s inventory, position, stats and advancements?`)) { if (await run(() => api.resetPlayer(id, t.dataset.preset))) toast('Player data reset'); return }
  if (t.dataset.pbulk) {
    const a = t.dataset.pbulk, names = [...selPlayers]
    if (a === 'none') return selPlayers.clear(), showServer()
    if (a === 'reset' && !await sure(`Reset data for ${names.length} players?`)) return
    for (const n of names) await run(() => a === 'reset' ? api.resetPlayer(id, n) : api.playerAction(id, a, n))
    selPlayers.clear(); toast('Done'); return setTimeout(showServer, 800)
  }
  if (t.dataset.pinst) { t.disabled = true; t.innerHTML = `${ic('refresh', 'i spin')} Installing…`; const l = await run(() => api.pluginInstall(id, plugSrc, t.dataset.pinst)); if (l) setProfile({ ...cur, server: { ...cur.server, plugins: l } }), toast('Plugin installed — restart the server'); return showServer() }
  if (t.dataset.pmadd) { t.disabled = true; t.innerHTML = `${ic('refresh', 'i spin')} Adding…`; const n = await run(() => api.packModAdd(id, { project: t.dataset.pmadd })); if (n) toast(`${n} added`); return showServer() }
  if (t.dataset.pmrm) { e.preventDefault(); if (await sure(`Delete ${t.dataset.pmrm} from the server?`) && await run(() => api.packModRemove(id, t.dataset.pmrm))) toast('Mod removed'); return showServer() }
  if (t.id === 'pmJar') { const f = await api.openFile(['jar']); if (f && await run(() => api.packModAdd(id, { file: f }))) toast('Mod added'); return showServer() }
  if (t.dataset.prm) { const l = await run(() => api.pluginRemove(id, t.dataset.prm)); if (l) setProfile({ ...cur, server: { ...cur.server, plugins: l } }); return showServer() }
  if (t.id === 'bkNow') { t.disabled = true; const n = await run(() => api.backup(id)); if (n) toast(`Backup saved: ${n}`); return showServer() }
  if (t.dataset.restore && await sure(`Restore ${t.dataset.restore}? The current world is replaced.`)) { if (await run(() => api.restoreBackup(id, t.dataset.restore))) toast('World restored'); return showServer() }
  if (t.dataset.delbk && await sure(`Delete ${t.dataset.delbk}?`)) { await run(() => api.deleteBackup(id, t.dataset.delbk)); return showServer() }
})
$('#list').addEventListener('change', async e => {
  if (tab !== 'server') return
  if (e.target.dataset.pmod) { e.target.disabled = true; await run(() => api.packModSet(cur.id, e.target.dataset.pmod, e.target.checked)); return showServer() }
  if (e.target.dataset.psel) { e.target.checked ? selPlayers.add(e.target.dataset.psel) : selPlayers.delete(e.target.dataset.psel); return showServer() }
  if (e.target.id === 'srvKind' || (e.target.name === 'kind' && e.target.closest('.kinds'))) { const sv = await run(() => api.setServerKind(cur.id, e.target.value)); if (sv) setProfile({ ...cur, server: sv }); return showServer() }
  // Server settings save as you change them (before, they waited for Start and were lost on leaving the tab).
  if (e.target.closest('#srvForm') && e.target.name && e.target.name !== 'kind' && !e.target.closest('.srvsetup')) {
    clearTimeout(srvSaveT); srvSaveT = setTimeout(async () => { const sv = await run(() => api.setServerOpts(cur.id, serverOpts())); if (sv) setProfile({ ...cur, server: sv }) }, 300)
  }
  if (e.target.closest('#propsForm')) saveProps(e.target.closest('#propsForm'))
  if (e.target.id === 'plugSrc') { plugSrc = e.target.value; return pluginSearch() }
  if (e.target.id === 'srvIconFile') {
    const file = e.target.files[0]; if (!file) return
    const img = await createImageBitmap(file), c = document.createElement('canvas'); c.width = c.height = 64
    c.getContext('2d').drawImage(img, 0, 0, 64, 64)
    if (await run(() => api.setServerIcon(cur.id, c.toDataURL('image/png')))) toast('Server icon saved'), showServer()
  }
})
$('#list').addEventListener('input', e => {
  if (e.target.id === 'motd') $('#motdPrev').innerHTML = motdHtml(e.target.value)
  if (e.target.id === 'memRange') $('#memOut').textContent = (e.target.value / 1024).toFixed(1) + ' GB', $('#memHint').innerHTML = memHint(+e.target.value, +e.target.dataset.ram)
  if (e.target.id === 'plugQ') { clearTimeout(plugTimer); plugTimer = setTimeout(pluginSearch, 350) }
})
// World settings (server.properties) save as you change them, like the server settings above.
let propsT
const saveProps = form => { clearTimeout(propsT); propsT = setTimeout(() => {
  const f = Object.fromEntries(new FormData(form)), id = cur.id
  form.querySelectorAll('[data-prop]').forEach(c => f[c.dataset.prop] = c.checked)
  run(() => api.setServerProps(id, f))
}, 300) }
$('#list').addEventListener('submit', e => { if (e.target.id === 'propsForm') e.preventDefault(), saveProps(e.target) })
// Console: Enter sends, ↑ / ↓ walk through earlier commands (last 50 kept for this session).
const cmdHist = []; let cmdAt = 0
$('#list').addEventListener('keydown', e => {
  if (e.target.id !== 'scmd') return
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); cmdAt = Math.max(0, Math.min(cmdHist.length, cmdAt + (e.key === 'ArrowUp' ? -1 : 1))); e.target.value = cmdHist[cmdAt] || ''; return }
  if (e.key !== 'Enter' || !e.target.value.trim()) return
  const c = e.target.value.trim(); api.serverCmd(cur.id, c); e.target.value = ''
  if (cmdHist.at(-1) !== c) cmdHist.push(c); cmdHist.splice(0, cmdHist.length - 50); cmdAt = cmdHist.length
})
// Server graphs (memory, CPU, TPS): the last 10 minutes, one point every 10 seconds.
const spark = (vals, max) => vals.length > 1 ? `<svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline points="${vals.map((v, i) => `${(i / (vals.length - 1) * 100).toFixed(1)},${(23 - Math.min(v / max, 1) * 22).toFixed(1)}`).join(' ')}"/></svg>` : ''
function statsHtml(st, maxMem) {
  const l = st.at(-1); if (!l) return '<small class="muted">Memory, CPU and TPS graphs show up after 20 seconds online.</small>'
  const tps = st.map(x => x.tps).filter(x => x != null)
  return [['Memory', `${(l.mem / 1024).toFixed(1)} / ${(maxMem / 1024).toFixed(1)} GB`, st.map(x => x.mem), maxMem, l.mem > maxMem * 0.9],
    ['CPU', `${l.cpu}%`, st.map(x => x.cpu), 100, l.cpu > 90],
    ...(tps.length ? [['TPS', tps.at(-1).toFixed(1), tps, 20, tps.at(-1) < 15]] : [])]
    .map(([n, v, vals, max, bad]) => `<div class="stat ${bad ? 'bad' : ''}"><small>${n}</small><b>${v}</b>${spark(vals, max)}</div>`).join('')
}
// Players tab: play time and last seen (counted while Mod Manager runs the server).
const dur = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`
const playedTag = (h, online) => h ? `<span class="tag" title="First seen ${new Date(h.first).toLocaleDateString()} · ${h.joins} join${h.joins === 1 ? '' : 's'}">Played ${dur(h.secs)}${online ? '' : ` · seen ${ago(h.last)}`}</span>` : ''
const QUICK = [['Day', 'time set day', true], ['Night', 'time set night', true], ['Clear weather', 'weather clear', true], ['Save world', 'save-all'], ['Players', 'list', true]]
$('#list').addEventListener('click', e => {
  if (tab !== 'server') return
  const q = e.target.closest('[data-qcmd]')?.dataset.qcmd; if (q) return api.serverCmd(cur.id, q), toast(`Sent: ${q}`)
  const d = e.target.closest('[data-srvdir]')?.dataset.srvdir; if (d) api.openProfileFolder(cur.id, d)
  if (e.target.id === 'srvPregen') pregen()
})
async function pregen() {
  const r = await ask('Pregenerate: radius in blocks around spawn (2000 = a 4000 × 4000 area)', '2000'); if (r === null) return
  const res = await run(() => api.serverPregen(cur.id, r)); if (!res) return
  toast(res === 'started' ? 'Pregenerating: progress shows in the console. Send "chunky pause" to stop, "chunky continue" to go on.'
    : res === 'restart' ? 'Chunky added to the server: restart it, then press Pregenerate world again' : 'Chunky added: start the server, then press Pregenerate world again')
}
// Running servers: green Server tab + rail dot, and "joined" / "left" / "online" notices wherever you are in the app.
async function loadServers() {
  const was = srvState; srvState = await api.serversState().catch(() => ({}))
  for (const [pid, s] of Object.entries(srvState)) {
    const before = was[pid], name = profiles.find(p => p.id === pid)?.name || 'Server'
    if (!before) continue
    if (s.online && !before.online) toast(`${name}: server is online`)
    for (const u of s.players) if (!before.players.includes(u)) toast(`${u} joined ${name}`)
    for (const u of before.players) if (!s.players.includes(u)) toast(`${u} left ${name}`)
  }
  renderRail(); if (cur) srvBadge()
}
function srvBadge() {
  const s = srvState[cur.id], b = $('#tabs [data-tab=server]')
  b.classList.toggle('live', !!s?.online); b.classList.toggle('starting', !!s && !s.online)
  $('#srvLive').textContent = s?.online && s.players.length ? s.players.length : ''
  b.title = s ? (s.online ? `Server online${s.players.length ? `: ${s.players.join(', ')}` : ''}` : 'Server starting…') : ''
}
loadServers()
$('#list').addEventListener('change', async e => { if (e.target.id === 'autoBackup') { const p = await run(() => api.updateProfile(cur.id, { backupWorlds: e.target.checked })); if (p) setProfile(p) } })
$('#list').addEventListener('change', e => { if (e.target.id === 'javaPick') { const i = $('#optsForm [name=java]'); i.hidden = e.target.value !== 'custom'; if (!i.hidden) i.focus() } })

// ---- Import preview (diff against an existing profile) ----
let previewTimer
$('#newForm').elements.code.addEventListener('input', () => { clearTimeout(previewTimer); previewTimer = setTimeout(importPreview, 400) })
async function importPreview() {
  const code = $('#newForm').elements.code.value.trim(), box = $('#impPreview')
  if (!code) return box.hidden = true
  const pv = await api.preview(code).catch(() => null)
  if (!pv) return box.hidden = false, box.innerHTML = '<p class="muted small">Not a valid code yet…</p>'
  const same = profiles.filter(p => p.type === pv.type && (pv.type === 'modrinth' ? p.mc?.version === pv.mc?.version && p.mc?.loader === pv.mc?.loader : p.game === pv.game))
  box.hidden = false
  box.innerHTML = `<div class="banner"><div><b>${esc(pv.name || 'Shared profile')}</b><p>${pv.count} mods · ${esc(pv.type === 'modrinth' ? `Minecraft ${pv.mc?.version} ${pv.mc?.loader}` : pv.gameName || pv.game)}</p></div></div>
    ${same.length ? `<label>IMPORT INTO<select id="impInto"><option value="">A new profile</option>${same.map(p => `<option value="${p.id}">Sync into "${esc(p.name)}"</option>`).join('')}</select></label><div id="impDiff"></div>` : ''}`
  $('#impInto')?.addEventListener('change', showDiff)
}
async function showDiff() {
  const pid = $('#impInto').value, el = $('#impDiff')
  if (!pid) return el.innerHTML = ''
  const d = (await run(() => api.preview($('#newForm').elements.code.value.trim(), pid)))?.diff; if (!d) return
  const list = (t, a) => a.length ? `<p><b>${t} (${a.length})</b> ${a.slice(0, 8).map(esc).join(', ')}${a.length > 8 ? '…' : ''}</p>` : ''
  el.innerHTML = `<div class="diff">${list('+ New', d.add)}${list('~ Different version', d.change)}${list('- Not in their list', d.remove)}${!d.add.length && !d.change.length && !d.remove.length ? '<p>Already identical.</p>' : ''}</div>
    ${d.remove.length ? '<label class="check"><input type="checkbox" id="impRemove" class="switch"> Remove mods not in their list</label>' : ''}`
}

// ---- Share links: modmanager://import/<code>, modmanager://follow/<gist> ----
window.onLink?.(link => run(async () => {
  const [, kind, value] = link.match(/^modmanager:\/\/(import|follow)\/([^/?#]+)/) || []
  if (!value) throw new Error('Unknown link')
  toast(kind === 'follow' ? 'Following friend’s profile…' : 'Importing shared profile…')
  const res = kind === 'follow' ? await api.follow(decodeURIComponent(value)) : await api.importCode(decodeURIComponent(value))
  created(res)
}))

// ---- Vortex-style extras: FOMOD installer, load order, tools, purge, Nexus collections ----
// Install results that carry an installer open the wizard; returns the final profile (or the input if none).
const fm = async p => p?.fomod ? (await fomodWizard(p.id, p.fomod)) || p : p

// FOMOD wizard: steps, group types, Required/Recommended/NotUsable, condition flags, conditional installs, priorities.
// shortcut: fileDependency / gameDependency always count as met; check real files if an installer depends on them.
function fomodWizard(pid, f, auto) {
  const doc = new DOMParser().parseFromString(f.xml, 'text/xml').documentElement
  const kids = (el, n) => el ? [...el.children].filter(c => c.localName.toLowerCase() === n.toLowerCase()) : []
  const one = (el, n) => kids(el, n)[0], at = (el, a) => el?.getAttribute(a)
  const ord = (el, n) => { const l = kids(el, n), o = at(el, 'order') || 'Ascending'; return o === 'Explicit' ? l : l.sort((a, b) => (at(a, 'name') || '').localeCompare(at(b, 'name') || '') * (o === 'Descending' ? -1 : 1)) }
  let flags = {}
  const met = d => { if (!d) return true; const r = [...d.children].map(c => c.localName === 'flagDependency' ? (flags[at(c, 'flag')] || '') === (at(c, 'value') || '') : c.localName === 'dependencies' ? met(c) : true); return !r.length || (at(d, 'operator') === 'Or' ? r.some(Boolean) : r.every(Boolean)) }
  const typeOf = pl => { const td = one(pl, 'typeDescriptor'), t = one(td, 'type'); if (t) return at(t, 'name'); const dt = one(td, 'dependencyType'), hit = kids(one(dt, 'patterns'), 'pattern').find(p => met(one(p, 'dependencies'))); return at(hit ? one(hit, 'type') : one(dt, 'defaultType'), 'name') || 'Optional' }
  const steps = ord(one(doc, 'installSteps'), 'installStep').map(s => ({ el: s, groups: ord(one(s, 'optionalFileGroups'), 'group').map(g => ({ name: at(g, 'name'), type: at(g, 'type'), plugins: ord(one(g, 'plugins'), 'plugin') })) }))
  const sel = new Map(), path = []
  const flagsFrom = list => { flags = {}; for (const i of list) for (const g of steps[i].groups) for (const pl of sel.get(g) || []) for (const fl of kids(one(pl, 'conditionFlags'), 'flag')) flags[at(fl, 'name')] = fl.textContent }
  const nextStep = from => { flagsFrom(path); for (let i = from + 1; i < steps.length; i++) if (met(one(steps[i].el, 'visible'))) return i; return -1 }
  const defaults = g => {
    if (sel.has(g)) return
    const ok = g.plugins.filter(p => typeOf(p) !== 'NotUsable')
    let s = g.type === 'SelectAll' ? ok : ok.filter(p => ['Required', 'Recommended'].includes(typeOf(p)))
    if (g.type === 'SelectExactlyOne' && !s.length) s = ok.slice(0, 1)
    sel.set(g, new Set(/One$/.test(g.type) ? s.slice(0, 1) : s))
  }
  const enter = i => { path.push(i); flagsFrom(path.slice(0, -1)); steps[i].groups.forEach(defaults) }
  const filesOf = el => [...kids(el, 'file'), ...kids(el, 'folder')].map(x => ({ source: at(x, 'source'), destination: at(x, 'destination'), folder: x.localName === 'folder', pr: +at(x, 'priority') || 0 }))
  const finish = () => {
    flagsFrom(path)
    const picks = [...filesOf(one(doc, 'requiredInstallFiles')),
      ...path.flatMap(i => steps[i].groups.flatMap(g => [...sel.get(g)].flatMap(pl => filesOf(one(pl, 'files'))))),
      ...kids(one(one(doc, 'conditionalFileInstalls'), 'patterns'), 'pattern').filter(p => met(one(p, 'dependencies'))).flatMap(p => filesOf(one(p, 'files')))]
    return api.fomodFinish(pid, f.stage, picks.sort((a, b) => a.pr - b.pr)) // higher priority copied last = wins
  }
  if (auto || nextStep(-1) < 0) { for (let i = nextStep(-1); i >= 0; i = nextStep(i)) enter(i); return run(finish) }
  enter(nextStep(-1))
  const dlg = $('#fomodDlg'), body = $('#fmBody'), nextLabel = () => $('#fmNext').textContent = nextStep(path.at(-1)) < 0 ? 'Install' : 'Next'
  $('#fmTitle').textContent = `Install ${f.name}`
  return new Promise(res => {
    const show = () => {
      const s = steps[path.at(-1)]; flagsFrom(path.slice(0, -1))
      body.innerHTML = `<h3>${esc(at(s.el, 'name') || '')}</h3><div class="fm"><div>${s.groups.map((g, gi) => {
        const radio = /One$/.test(g.type)
        return `<fieldset><legend>${esc(g.name || '')}</legend>${g.type === 'SelectAtMostOne' ? `<label><input type="radio" name="g${gi}" value="-1" ${sel.get(g).size ? '' : 'checked'}> None</label>` : ''}${g.plugins.map((pl, pi) => {
          const t = typeOf(pl), lock = t === 'Required' || t === 'NotUsable' || g.type === 'SelectAll'
          return `<label data-g="${gi}" data-p="${pi}"><input type="${radio ? 'radio' : 'checkbox'}" name="g${gi}" value="${pi}" ${sel.get(g).has(pl) ? 'checked' : ''} ${lock ? 'disabled' : ''}> ${esc(at(pl, 'name') || '')}${t !== 'Optional' ? ` <small class="muted">${esc(t)}</small>` : ''}</label>`
        }).join('')}</fieldset>`
      }).join('')}</div><div id="fmInfo" class="muted">Point at an option to see what it does.</div></div>`
      $('#fmBack').disabled = path.length < 2
      nextLabel()
    }
    const close = async fn => { dlg.close(); res(await run(fn)) }
    body.onmouseover = e => {
      const l = e.target.closest('[data-p]'); if (!l) return
      const pl = steps[path.at(-1)].groups[l.dataset.g].plugins[l.dataset.p], img = f.images[at(one(pl, 'image'), 'path')]
      $('#fmInfo').innerHTML = (img ? `<img src="${img}" alt="">` : '') + `<p>${esc(one(pl, 'description')?.textContent.trim() || '')}</p>`
    }
    body.onchange = e => {
      const g = steps[path.at(-1)].groups[+e.target.name.slice(1)], pl = g.plugins[+e.target.value]
      if (e.target.type === 'radio') sel.set(g, new Set(pl ? [pl] : []))
      else e.target.checked ? sel.get(g).add(pl) : sel.get(g).delete(pl)
      nextLabel()
    }
    $('#fmBack').onclick = () => { path.pop(); show() }
    $('#fmNext').onclick = () => {
      const bad = steps[path.at(-1)].groups.find(g => (g.type === 'SelectAtLeastOne' && !sel.get(g).size) || (g.type === 'SelectExactlyOne' && sel.get(g).size !== 1))
      if (bad) return toast(`Pick an option in "${bad.name}"`, true)
      const n = nextStep(path.at(-1))
      n < 0 ? close(finish) : (enter(n), show())
    }
    $('#fmCancel').onclick = () => close(() => api.fomodCancel(pid))
    dlg.oncancel = e => { e.preventDefault(); $('#fmCancel').click() }
    show(); dlg.showModal()
  })
}

// Options tab extras for non-Minecraft games.
async function gameExtras() {
  const lo = await api.loadOrder(cur.id).catch(() => null), tools = cur.tools || []
  return `<div class="opts">
    <h4 class="muted">TOOLS <span class="small">(LOOT, xEdit, script extenders…)</span></h4>
    ${tools.map((t, i) => `<div class="lo"><b>${esc(t.name)}</b><small class="muted">${esc(t.exe)}</small><button data-tool="${i}">${ic('play')} Run</button><button class="icon" data-tooldel="${i}" title="Remove">${ic('trash')}</button></div>`).join('') || '<p class="muted small">No tools added.</p>'}
    <div class="row"><button type="button" id="toolAdd">${ic('plus')} Add tool</button></div>
    ${lo ? `<h4 class="muted">PLUGIN LOAD ORDER <span class="small">(written to plugins.txt on Deploy)</span></h4>
    <div id="loList">${lo.plugins.map((x, i) => `<div class="lo" data-plug="${esc(x.name)}"><input type="checkbox" class="switch" ${x.on ? 'checked' : ''}><b>${esc(x.name)}</b><small class="muted">${esc(x.mod)}</small>
      <button class="icon" data-lo="-1" title="Up" ${x.master ? 'disabled' : ''}>▲</button><button class="icon" data-lo="1" title="Down" ${x.master ? 'disabled' : ''}>▼</button></div>`).join('') || '<p class="muted small">No plugins in enabled mods.</p>'}</div>
    ${lo.plugins.length ? `<div class="row"><button type="button" class="primary" id="loSave">${ic('check')} Save load order</button></div>` : ''}<p class="muted small">Masters (.esm/.esl) always load first.</p>` : ''}
    <h4 class="muted">GAME FOLDER</h4>
    <div class="row"><button type="button" id="purge">${ic('trash')} Purge mods from game folder</button>${cur.type === 'nexus' ? `<button type="button" id="collOpen">${ic('package')} Browse collections</button>` : ''}</div>
    <p class="muted small">Purge removes every file this profile deployed. Your mods stay in the list; Deploy puts them back.</p></div>`
}
$('#list').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t || tab !== 'options') return
  const id = cur.id, save = async tools => { const p = await run(() => api.setTools(id, tools)); if (p) setProfile(p), showOptions() }
  if (t.dataset.tool) run(() => api.runTool(id, +t.dataset.tool))
  if (t.dataset.tooldel) save((cur.tools || []).filter((_, i) => i !== +t.dataset.tooldel))
  if (t.id === 'toolAdd') { const exe = await api.openFile(['exe', 'bat', 'cmd']); if (!exe) return; const name = await ask('Tool name', exe.split(/[\\/]/).pop().replace(/\.\w+$/, '')); if (name !== null) { const args = await ask('Arguments (optional)', ''); save([...(cur.tools || []), { name, exe, args: args || '' }]) } }
  if (t.dataset.lo) { const row = t.closest('.lo'), to = +t.dataset.lo < 0 ? row.previousElementSibling : row.nextElementSibling; if (to?.querySelector('[data-lo]:not([disabled])')) +t.dataset.lo < 0 ? to.before(row) : to.after(row) }
  if (t.id === 'loSave') { const rows = [...document.querySelectorAll('#loList .lo')]; const p = await run(() => api.setLoadOrder(id, rows.map(r => r.dataset.plug), rows.filter(r => !r.querySelector('input').checked).map(r => r.dataset.plug))); if (p) setProfile(p), toast('Load order saved — Deploy to apply') }
  if (t.id === 'diskClean') { t.disabled = true; const n = await run(() => api.cleanup(id)); if (n != null) toast(`Removed ${n} leftover folder${n === 1 ? '' : 's'}`); return showDisk() }
  if (t.id === 'purge') { const p = await run(() => api.purge(id)); if (p) setProfile(p), toast('Mods removed from the game folder') }
  if (t.id === 'collOpen') { $('#collQ').value = ''; $('#collDlg').showModal(); collSearch() }
})

// Nexus collections: browse, then install every file (Premium downloads directly; free accounts get each page opened).
async function collSearch() {
  $('#collBody').innerHTML = '<div class="skel"></div>'.repeat(4)
  const r = await run(() => api.collections(cur.id, $('#collQ').value.trim()))
  $('#collBody').innerHTML = r ? r.items.map(c => `<div class="coll">${c.tileImage?.url ? `<img src="${esc(c.tileImage.url)}" alt="" loading="lazy">` : '<div class="noicon"></div>'}
    <div><b>${esc(c.name)}</b><p class="muted small">${esc(c.summary || '')}</p><small class="muted">${c.latestPublishedRevision?.modCount || 0} mods · ${fmt(c.endorsements)} endorsements · ${fmt(c.totalDownloads)} downloads</small></div>
    <div class="actions"><button class="icon" data-href="https://next.nexusmods.com/${esc(cur.game)}/collections/${esc(c.slug)}" title="Open">${ic('external')}</button><button class="primary" data-coll="${esc(c.slug)}">${ic('download')} Install</button></div></div>`).join('') || '<p class="muted">No collections found.</p>' : ''
}
let collTimer
$('#collQ').oninput = () => { clearTimeout(collTimer); collTimer = setTimeout(collSearch, 400) }
$('#collBody').onclick = async e => {
  const b = e.target.closest('[data-coll]'); if (!b) return
  const c = await run(() => api.collectionMods(b.dataset.coll)); if (!c) return
  const req = c.mods.filter(m => !m.optional), id = cur.id
  if (!await sure(`Install ${req.length} required mods from "${c.name}"? Optional mods are skipped. Installers use their default options.`)) return
  $('#collDlg').close()
  let ok = 0, fail = []
  for (const [i, m] of req.entries()) {
    toast(`Collection: ${i + 1}/${req.length} ${m.name}`)
    try { let p = await api.install(id, 'nexus', m.modId, m.fileId); if (p.fomod) p = (await fomodWizard(id, p.fomod, true)) || p; setProfile(p); ok++ }
    catch (err) { fail.push(m); if (/Free Nexus|API key/i.test(err.message)) break }
  }
  render()
  if (fail.length) toast(`${ok} installed, ${req.length - ok} not. Free Nexus accounts must download each file on the website (Mod Manager Download button).`, true)
  else toast(`Installed ${ok} mods from ${c.name}`)
}

// Bytes for people (world backups).
const gb = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(0) + ' MB' : Math.ceil(n / 1e3) + ' KB'

// ---- Friends + shared groups (public GitHub gists, see social.js) ----
let social = { friends: [], invites: [] }, ftab = 'online'
const avatarOf = u => `https://github.com/${encodeURIComponent(u)}.png?size=64`
async function loadFriends(fresh) {
  social = await api.friends(fresh).catch(e => ({ friends: [], invites: [], error: e.message.replace(/^Error invoking remote method '\w+': (Error: )?/, '') }))
  renderRail(); if (friendsOpen()) drawFriends()
  if (cur && tab === 'share' && $('#gcard')) groupCard()
}
const friendsOpen = () => $('#app').classList.contains('friends')
function openFriends() { $('#app').classList.add('friends'); siteClose(); renderRail(); drawFriends(); loadFriends() }
function closeFriends() { if (friendsOpen()) $('#app').classList.remove('friends'), renderRail() }
const fstatus = f => !f.mutual ? 'Friend request sent' : f.playing ? `Playing ${f.playing}` : f.online ? 'Online' : f.seen ? `Last seen ${ago(f.seen)}` : 'Offline'
function drawFriends() {
  document.querySelectorAll('#ftabs [data-ftab]').forEach(b => b.classList.toggle('on', b.dataset.ftab === ftab))
  const s = social, groups = profiles.filter(p => p.shared), body = $('#friendsBody')
  const pending = s.friends.filter(f => !f.mutual), reqs = s.requests || [], pt = $('#ftabs [data-ftab=pending]'); pt.textContent = 'Pending'
  if (reqs.length + s.invites.length) pt.insertAdjacentHTML('beforeend', ` <i class="fcount">${reqs.length + s.invites.length}</i>`)
  // Active now (right column): friends playing something.
  const playing = s.friends.filter(f => f.mutual && f.online && f.playing)
  $('#friendsActive').innerHTML = `<h3>Active Now</h3>` + (playing.map(f => `<div class="card friend"><span class="av"><img src="${avatarOf(f.login)}" alt=""><i class="dot on"></i></span><div><b>${esc(f.login)}</b><small class="muted">${esc(f.playing)}</small></div></div>`).join('')
    || '<p class="muted small">Nobody is playing right now. When friends start a game, it shows here.</p>')
  if (s.error) return body.innerHTML = `<p class="muted">${esc(s.error)}</p><button class="primary" data-fgo>${ic('user')} Sign in with GitHub</button>`
  const inv = s.invites.map(i => `<div class="banner">${ic('user')}<div><b>${esc(i.from)} invited you to “${esc(i.name)}”</b><p>Everyone in a group can add, remove, update and switch off mods.</p></div>
    <button data-fignore="${esc(i.group)}">Ignore</button><button class="primary" data-fjoin="${esc(i.from)}" data-group="${esc(i.group)}" data-name="${esc(i.name)}">Join</button></div>`).join('')
  if (ftab === 'add') return body.innerHTML = `<h3>Add Friend</h3><p class="muted small">Add friends by their GitHub username.${s.me ? ` Yours is <b>${esc(s.me)}</b>.` : ''}</p>
    <form id="faddForm" class="row"><input id="faddName" placeholder="GitHub username" maxlength="39" autocomplete="off" autofocus><button class="primary grow0">Send Friend Request</button></form>
    <label class="check"><input type="checkbox" class="switch" id="fpresence" ${s.presence ? 'checked' : ''}> <span title="Kept in a public gist on your GitHub">Share my online status and what I'm playing</span></label>`
  const list = ftab === 'pending' ? pending : s.friends.filter(f => ftab === 'all' || (f.online && f.mutual))
  const row = f => `<div class="friend"><span class="av"><img src="${avatarOf(f.login)}" alt=""><i class="dot ${f.online && f.mutual ? 'on' : ''}"></i></span>
    <div><b>${esc(f.login)}</b><small class="muted">${esc(fstatus(f))}</small></div><div class="acts">
    ${groups.length ? `<select data-finvite="${esc(f.login)}" title="Invite to a shared group"><option value="">Invite to group…</option>${groups.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>` : ''}
    <button class="icon" data-fremove="${esc(f.login)}" title="${f.mutual ? 'Remove friend' : 'Cancel request'}">${ic('x')}</button></div></div>`
  const title = { online: 'ONLINE', all: 'ALL FRIENDS', pending: 'SENT' }[ftab]
  // Incoming friend requests (they added you): Accept adds them back.
  const incoming = ftab === 'pending' || ftab === 'online' ? reqs.map(u => `<div class="friend"><span class="av"><img src="${avatarOf(u)}" alt=""></span><div><b>${esc(u)}</b><small class="muted">Wants to be your friend</small></div>
    <div class="acts on"><button class="primary" data-faccept="${esc(u)}">Accept</button><button data-fdecline="${esc(u)}">Ignore</button></div></div>`).join('') : ''
  body.innerHTML = (ftab === 'pending' || ftab === 'online' ? inv : '') + (incoming ? `<h4 class="muted">FRIEND REQUESTS — ${reqs.length}</h4>${incoming}` : '')
    + `<h4 class="muted">${title} — ${list.length}</h4>` + (list.map(row).join('')
    || `<p class="muted center">${{ online: 'No friends online.', all: 'No friends yet.', pending: 'Nothing pending.' }[ftab]} ${ftab === 'pending' ? '' : '<button class="linkish" data-ftab="add">Add a friend</button>'}</p>`)
    + (groups.length || !s.friends.length ? '' : '<p class="muted small">To invite friends, open a profile → Share → Make shared group.</p>')
}
$('#ftabs').onclick = e => { const b = e.target.closest('[data-ftab]'); if (b) ftab = b.dataset.ftab, drawFriends() }
$('#friendsBody').addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return
  if (t.dataset.ftab) return ftab = t.dataset.ftab, drawFriends()
  if (t.hasAttribute('data-fgo')) return openSettings('accounts')
  if (t.dataset.fremove && await sure(`Remove ${t.dataset.fremove} from your friends?`)) { await run(() => api.friendRemove(t.dataset.fremove)); return loadFriends() }
  if (t.dataset.fignore) { await api.ignoreInvite(t.dataset.fignore); return loadFriends() }
  if (t.dataset.faccept) { t.disabled = true; if (await run(() => api.friendAdd(t.dataset.faccept))) toast(`You and ${t.dataset.faccept} are friends`); return loadFriends(true) }
  if (t.dataset.fdecline) { await api.ignoreRequest(t.dataset.fdecline); return loadFriends(true) }
  if (t.dataset.fjoin) {
    t.disabled = true; t.textContent = 'Joining…'
    const r = await run(() => api.groupJoin(t.dataset.fjoin, t.dataset.group, t.dataset.name))
    if (!r) return t.disabled = false, t.textContent = 'Join'
    closeFriends(); tab = 'installed'; await refresh(r.profile.id); groupResult(r, true); loadFriends()
    toast(`Joined ${r.profile.name}${r.failed.length ? `, ${r.failed.length} mod(s) couldn't install` : ''}`, !!r.failed.length)
  }
})
$('#friendsBody').addEventListener('submit', async e => {
  e.preventDefault(); const n = $('#faddName').value.trim(); if (!n) return
  const b = e.target.querySelector('button'); b.disabled = true
  const u = await run(() => api.friendAdd(n)); b.disabled = false; if (!u) return
  // Shown right away; their status fills in when it loads.
  if (!social.friends.some(f => f.login.toLowerCase() === u.toLowerCase())) social.friends.push({ login: u, online: false, mutual: false })
  toast(`Friend request sent to ${u}. They see it under Friends → Pending.`); ftab = 'pending'; drawFriends(); loadFriends()
})
$('#friendsBody').addEventListener('change', async e => {
  if (e.target.id === 'fpresence') return run(() => api.saveSettings({ presence: e.target.checked }))
  const u = e.target.dataset.finvite, pid = e.target.value; if (!u || !pid) return
  e.target.disabled = true
  const r = await run(() => api.groupInvite(pid, u)); if (r) groupResult(r), toast(`Invited ${u} to ${r.profile.name}`)
  e.target.value = ''; e.target.disabled = false
})
// Sync result: keep the profile, say what friends changed. quiet: no repeat of install failures (background syncs retry them).
function groupResult(r, quiet) {
  if (!r) return
  setProfile(r.profile); renderRail(); if (cur?.id === r.profile.id) updateBadges()
  r.changes?.slice(0, 4).forEach(c => toast(`${c.by} ${c.text} in ${r.profile.name}`))
  if (r.changes?.length > 4) toast(`…and ${r.changes.length - 4} more changes in ${r.profile.name}`)
  if (!quiet && r.failed?.length) toast(`${r.failed.length} group mod(s) couldn't install here: ${r.failed[0]}`, true)
  if (r.left) toast(`You're no longer in this group. "${r.profile.name}" stays here as a normal profile.`)
  if (r.changes?.length && cur?.id === r.profile.id && tab === 'installed') showInstalled()
  if (cur?.id === r.profile.id && tab === 'share') groupCard()
}
const since = t => { const sec = (Date.now() - t) / 1000; return sec < 60 ? 'just now' : sec < 3600 ? `${Math.floor(sec / 60)} min ago` : ago(t) }
// Check / Re-sync result: what still differs from the group, so nobody gets "mismatch" when joining.
function showDiff(d) {
  const el = $('#gcheck'); if (!el) return
  const n = d.missing.length + d.version.length + d.onlyHere.length
  const li = (list, f) => list.map(x => `<li>${esc(x.name)}${f ? f(x) : ''}</li>`).join('')
  el.innerHTML = !n ? `<div class="banner ok">${ic('check')}<div><b>Same mods as the group</b><p>Everyone who synced has exactly this list.</p></div></div>`
    : `<div class="banner warn">${ic('alert')}<div><b>${n} difference${n === 1 ? '' : 's'} with the group</b>
      ${d.missing.length ? `<p>Missing here:</p><ul>${li(d.missing, x => x.failed ? ' <span class="tag bad">download failed</span>' : '')}</ul>` : ''}
      ${d.version.length ? `<p>Other version here:</p><ul>${li(d.version)}</ul>` : ''}
      ${d.onlyHere.length ? `<p>Only on this PC (friends don't get ${d.onlyHere.length === 1 ? 'it' : 'them'}):</p><ul>${li(d.onlyHere, x => x.local ? ' <span class="tag">file not on Modrinth</span>' : '')}</ul>
        <p class="muted small">Remove ${d.onlyHere.length === 1 ? 'it' : 'them'}, or install the same mod from Modrinth or CurseForge so it can sync.</p>` : ''}
      ${d.missing.length || d.version.length ? '<p class="muted small">Re-sync downloads them again.</p>' : ''}</div></div>`
}
// Shared group card (Share tab): members with status, invite friends, activity feed.
async function groupCard() {
  const id = cur.id
  if (!social.me && !social.error) await loadFriends()
  const el = $('#gcard'); if (!el || cur?.id !== id || tab !== 'share') return
  const g = cur.shared, head = (title, sub, right = '') => `<div class="chead">${ic('user')}<div><h3>${title}</h3><p class="muted small">${sub}</p></div>${right}</div>`
  if (!g) return el.innerHTML = head('Play this pack together', "Make it a shared group: friends you invite can add, remove, update and switch off mods, and every member's game keeps the same mod list.")
    + (cur.follow ? `<p class="muted small">This pack follows ${esc(cur.follow.owner || 'a friend')}. Unfollow it first (Installed tab) to make it a group.</p>`
      : social.error ? `<p class="muted small">${esc(social.error)}</p><div class="row"><button type="button" class="grow0" id="gSettings">${ic('user')} Sign in with GitHub</button></div>`
      : `<div class="row"><button type="button" class="primary grow0" id="gCreate">${ic('plus')} Make shared group</button></div>`)
  const fr = Object.fromEntries(social.friends.map(f => [f.login.toLowerCase(), f])), lc = u => u.toLowerCase(), isMe = u => lc(u) === lc(social.me || '')
  const members = Object.entries(g.state?.members || {}).filter(([, m]) => !m.del).map(([u]) => u).sort((a, b) => isMe(b) - isMe(a))
  const joined = new Set((g.joined || []).map(lc)), on = u => isMe(u) || (joined.has(lc(u)) && fr[lc(u)]?.online)
  const status = u => { if (isMe(u)) return 'You'; if (!joined.has(lc(u))) return "Invited · hasn't joined yet"; const f = fr[lc(u)]; return !f ? 'Member' : f.playing ? `Playing ${f.playing}` : f.online ? 'Online' : f.seen ? `Last seen ${ago(f.seen)}` : 'Offline' }
  const person = (u, sub, dot, btn) => `<div class="friend"><span class="av"><img src="${avatarOf(u)}" alt="" loading="lazy"><i class="dot ${dot ? 'on' : ''}"></i></span><div><b>${esc(u)}</b><small class="muted">${esc(sub)}</small></div>${btn}</div>`
  const invitable = social.friends.filter(f => !members.some(m => lc(m) === lc(f.login)))
  el.innerHTML = head(`${esc(cur.name)} <span class="tag">Shared group</span>`, `${members.length} member${members.length === 1 ? '' : 's'} · anyone can add, remove, update and switch off mods · synced ${g.synced ? since(g.synced) : 'not yet'}`,
      `<div class="row grow0"><button type="button" class="grow0" id="gCheck" title="Sync, then show what differs from the group (why Minecraft says mismatch)">${ic('check')} Check</button>
        <button type="button" class="grow0" id="gResync" title="Download every group mod again">${ic('download')} Re-sync</button>
        <button type="button" class="grow0" id="gSync">${ic('refresh')} Sync now</button></div>`)
    + '<div id="gcheck"></div>'
    + (g.failed?.length ? `<div class="banner warn">${ic('alert')}<div><b>${g.failed.length} mod${g.failed.length === 1 ? '' : 's'} couldn't install on this PC</b><p>They stay in the group. Sync now tries again.</p></div></div>` : '')
    + `<div class="gcols"><div><h4 class="muted">MEMBERS — ${members.length}</h4>${members.map(u => person(u, status(u), on(u), isMe(u) ? '' : `<button type="button" class="icon" data-gkick="${esc(u)}" title="Remove from group">${ic('x')}</button>`)).join('')}
        <h4 class="muted">INVITE FRIENDS</h4>${invitable.map(f => person(f.login, f.mutual ? (f.online ? 'Online' : 'Offline') : "Hasn't added you back yet", f.online && f.mutual,
          `<button type="button" class="primary grow0" data-ginvite="${esc(f.login)}">Invite</button>`)).join('') || '<p class="muted small">All your friends are in this group.</p>'}
        <button type="button" class="linkish" id="gFriends">${ic('plus', 'i sm')} Add friends</button></div>
      <div><h4 class="muted">ACTIVITY</h4><div class="feed">${(g.log || []).slice(0, 30).map(l => `<div><img src="${avatarOf(l.by)}" alt="" loading="lazy"><span><b>${esc(isMe(l.by) ? 'You' : l.by)}</b> ${esc(l.text)}</span><small class="muted">${since(l.t)}</small></div>`).join('') || '<p class="muted small">Changes by anyone in the group show up here.</p>'}</div></div></div>
    <div class="row gfoot"><span class="muted small">Every Play syncs first. Changes reach the others within a minute.</span><button type="button" class="danger grow0" id="gLeave">Leave group</button></div>`
}
// Every 30 s: publish my status (when changed), sync shared groups, refresh friends + invites. Unchanged gists cost no rate limit.
async function socialTick() {
  const on = await api.presenceTick().catch(() => false)
  for (const p of profiles.filter(p => p.shared)) groupResult(await api.groupSync(p.id).catch(() => null), true)
  if (on) loadFriends(true)
}
setTimeout(socialTick, 6000); setInterval(socialTick, 30e3)

// Images fade in once loaded instead of popping in (and broken ones stay hidden).
document.addEventListener('load', e => e.target.tagName === 'IMG' && e.target.classList.add('ld'), true)
