const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Tray, Menu, nativeImage, screen, session, net } = require('electron')
const path = require('path')

let win, tray, quitting, sent = false, sendThenQuit = async () => { sent = true; app.quit() } // replaced once the window exists
// electron-updater takes ~75 ms to load: loaded on first use (3 s after start), not before the window opens.
let au
const updater = () => {
  if (au) return au
  au = require('electron-updater').autoUpdater
  const notes = i => [].concat(i.releaseNotes || []).map(n => n.note ?? n).join('\n') // GitHub release body (HTML)
  au.on('download-progress', p => win?.webContents.send('event', 'appUpdate', { percent: Math.round(p.percent) }))
  au.on('update-downloaded', i => win?.webContents.send('updateReady', i.version, notes(i)))
  au.on('update-available', i => win?.webContents.send('event', 'appUpdate', { available: i.version, notes: notes(i), downloading: au.autoDownload }))
  au.on('error', e => win?.webContents.send('event', 'appUpdate', { error: String(e?.message || e).split('\n')[0].slice(0, 200) }))
  return au
}
// Crashes go to errors.log in the app's data folder (Settings → General → Copy debug info includes it).
const logErr = (what, e) => { try { require('fs').appendFileSync(path.join(app.getPath('userData'), 'errors.log'), `${new Date().toISOString()} ${what}: ${e?.stack || e}\n`) } catch {} }
process.on('uncaughtException', e => logErr('crash', e))
process.on('unhandledRejection', e => logErr('unhandled', e))
const nxmArg = argv => argv.find(a => a.startsWith('nxm://'))
const linkArg = argv => argv.find(a => a.startsWith('modmanager://'))
if (!app.requestSingleInstanceLock()) app.quit()
// Nexus "Mod Manager Download" opens nxm:// links; Windows starts a 2nd instance with the link as an argument.
app.on('second-instance', (_, argv) => {
  if (win) win.isMinimized() && win.restore(), win.focus()
  const link = nxmArg(argv); if (link) win?.webContents.send('nxm', link)
  const mm = linkArg(argv); if (mm) win?.webContents.send('link', mm)
})

app.whenReady().then(() => {
  // Node's fetch ignores the system proxy and Windows certificates (antivirus HTTPS scanning): "TypeError: fetch failed".
  // Chromium's works there but is about half as fast for many files, so it takes over only once Node's fails.
  const nodeFetch = fetch; let viaChromium = false
  globalThis.fetch = async (url, init) => {
    if (!viaChromium) try { return await nodeFetch(url, init) } catch (e) { if (!(e instanceof TypeError) || init?.signal?.aborted) throw e; viaChromium = true }
    return net.fetch(url, init)
  }
  const secure = safeStorage.isEncryptionAvailable()
  const core = require('./core')(path.join(app.getPath('userData'), 'profiles'), {
    emit: (event, data) => win?.webContents.send('event', event, data),
    encrypt: s => s && secure ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s,
    decrypt: s => s?.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s,
    // Subscribe / unsubscribe on the Steam account signed in inside Browse Workshop (its cookies); Steam then downloads.
    steamWeb: {
      async call(op, appid, id) {
        const ses = session.fromPartition('persist:steam'), cookie = async n => (await ses.cookies.get({ url: 'https://steamcommunity.com', name: n }))[0]?.value
        const sid = await cookie('sessionid')
        if (!sid || !await cookie('steamLoginSecure')) throw new Error('Sign in to Steam once: Settings → Accounts → Sign in with Steam. Then Install subscribes on your account and Steam downloads the mod.')
        const r = await ses.fetch(`https://steamcommunity.com/sharedfiles/${op}`, { method: 'POST', body: new URLSearchParams({ id: String(id), appid: String(appid), sessionid: sid }).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', origin: 'https://steamcommunity.com', referer: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}` } })
        const j = await r.json().catch(() => ({}))
        if (j.success !== 1) throw new Error(`Steam didn't ${op} (code ${j.success ?? r.status}). Sign in again in Settings → Accounts if it keeps happening.`)
      },
      // Your Workshop collections for a game: [{ id, title }] from your "Collections" pages; null when not signed in.
      async collections(appid) {
        const ses = session.fromPartition('persist:steam'), c = (await ses.cookies.get({ url: 'https://steamcommunity.com', name: 'steamLoginSecure' }))[0]
        const me = c && decodeURIComponent(c.value).split('||')[0]
        if (!/^\d{17}$/.test(me || '')) return null
        const out = new Map()
        for (let page = 1; page <= 20; page++) {
          const html = await ses.fetch(`https://steamcommunity.com/profiles/${me}/myworkshopfiles/?section=collections&appid=${+appid}&numperpage=30&p=${page}`).then(r => r.text())
          const before = out.size
          for (const m of html.matchAll(/filedetails\/\?id=(\d+)[^>]*>\s*<div class="workshopItemTitle[^"]*">([^<]*)</g)) out.set(m[1], m[2].trim())
          if (out.size === before) break
        }
        const un = t => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
        return [...out].map(([id, title]) => ({ id, title: un(title) || id }))
      },
      // Item ids in a collection, read from its page (works for hidden collections you own).
      async collectionItems(id) {
        const html = await session.fromPartition('persist:steam').fetch(`https://steamcommunity.com/sharedfiles/filedetails/?id=${+id}`).then(r => r.text())
        return [...new Set([...html.matchAll(/id="sharedfile_(\d+)"/g)].map(m => m[1]))]
      },
      // Add / remove an item in your collection (what Steam's "Add to Collection" box does).
      async collectionSet(id, child, on) {
        const ses = session.fromPartition('persist:steam'), sid = (await ses.cookies.get({ url: 'https://steamcommunity.com', name: 'sessionid' }))[0]?.value
        if (!sid) throw new Error('Sign in to Steam first: Settings → Accounts')
        const r = await ses.fetch(`https://steamcommunity.com/sharedfiles/${on ? 'addchild' : 'removechild'}`, { method: 'POST',
          body: new URLSearchParams({ id: String(id), childid: String(child), sessionid: sid }).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', origin: 'https://steamcommunity.com', referer: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}` } })
        const j = await r.json().catch(() => ({}))
        if (j.success !== 1) throw new Error(`Steam didn't ${on ? 'add it to' : 'remove it from'} the collection (code ${j.success ?? r.status})`)
      },
      // The signed-in account's subscriptions for a game (its "Subscribed items" pages, 30 per page); null when not signed in.
      async subscriptions(appid) {
        const ses = session.fromPartition('persist:steam'), c = (await ses.cookies.get({ url: 'https://steamcommunity.com', name: 'steamLoginSecure' }))[0]
        const me = c && decodeURIComponent(c.value).split('||')[0]
        if (!/^\d{17}$/.test(me || '')) return null
        const ids = new Set()
        for (let page = 1; page <= 100; page++) {
          const r = await ses.fetch(`https://steamcommunity.com/profiles/${me}/myworkshopfiles/?appid=${+appid}&browsefilter=mysubscriptions&numperpage=30&p=${page}`)
          if (!r.ok) return null
          const html = await r.text()
          // An expired sign-in gets a logged-out page with no subscriptions on it: that's "don't know", never "none".
          if (html.match(/g_steamID\s*=\s*"(\d+)"/)?.[1] !== me) return null
          const fresh = [...html.matchAll(/id="Subscription(\d+)"|UnsubscribeItem\(\s*'(\d+)'/g)].map(m => m[1] || m[2]).filter(id => !ids.has(id))
          if (!fresh.length) break
          fresh.forEach(id => ids.add(id))
        }
        return [...ids]
      },
    },
  })
  const updateMode = () => { const s = core.getSettings(); return s.updateMode || (s.autoUpdate === false ? 'manual' : 'auto') }
  const nxmProtocol = on => app.isPackaged && (on ? app.setAsDefaultProtocolClient('nxm') : app.removeAsDefaultProtocolClient('nxm'))
  nxmProtocol(!!core.getSettings().nxmHandler)
  // Share links: modmanager://import/<code> and modmanager://follow/<gist id>
  if (app.isPackaged) app.setAsDefaultProtocolClient('modmanager')
  global.mmCore = core
  // Freeze report: when the main process stalls over 1 s, stalls.log in the app's data folder gets the time and the calls
  // that were running, so a freeze can be traced to its cause.
  const busy = new Map(); let tick = Date.now(), callN = 0
  setInterval(() => { const late = Date.now() - tick - 250; tick = Date.now()
    if (late > 1000) require('fs').appendFile(path.join(app.getPath('userData'), 'stalls.log'), `${new Date().toISOString()} stalled ${late} ms during: ${[...busy.values()].join(', ') || 'nothing from the window'}\n`, () => {}) }, 250).unref()
  for (const [k, fn] of Object.entries(core)) ipcMain.handle(k, async (_, ...a) => {
    const n = ++callN; busy.set(n, k)
    try { return await fn(...a) } catch (e) { if (e.open) shell.openExternal(e.open); throw e } finally { busy.delete(n) }
  })
  const loginItem = on => app.isPackaged && app.setLoginItemSettings({ openAtLogin: !!on })
  if (core.getSettings().autoStart) loginItem(true) // re-register: the exe was renamed in 0.21.1
  ipcMain.handle('saveSettings', async (_, s) => { const r = await core.setSettings(s); nxmProtocol(!!r.nxmHandler); loginItem(r.autoStart); return r })
  // Built-in Steam Workshop browser: the real Workshop site (Steam's search, tags, collections, login) with an Install button on item pages.
  // Steam pages are untrusted: sandboxed, no preload; the button talks back only through the URL hash.
  const SITES = {}
  SITES.steam = async (wc, pid, start) => {
    const p = (await core.listProfiles()).find(p => p.id === pid)
    if (!p || !['steam', 'terraria'].includes(p.type)) throw new Error('Steam Workshop browsing is for Steam game profiles')
    // Steam's own Subscribe buttons (mod page, "Subscribe to all", the + on collection items) become Install buttons:
    // their onclick (which asks for a Steam login) is removed and a click sets #mm-install-<id|all>, which this view watches.
    const page = have => `(() => {
      if (window.mmSet) return // Steam can fire the load event twice: one copy per page
      const have = new Set(${JSON.stringify(have)}), btns = {}, TXT = { idle: 'Install', busy: 'Installing…', done: 'Installed ✓', fail: 'Retry install' }
      const take = (el, key) => {
        el.removeAttribute('onclick'); el.removeAttribute('href'); (btns[key] ||= []).push(el) // a mod can be on the page twice
        el.addEventListener('click', e => { e.preventDefault(); e.stopImmediatePropagation(); if (!['busy', 'done'].includes(el.dataset.mm)) location.hash = 'mm-install-' + key }, true)
      }
      const main = document.getElementById('SubscribeItemBtn'), id = main?.getAttribute('onclick')?.match(/'(\\d+)'/)?.[1]
      if (id) take(main, id)
      const all = document.querySelector('a[onclick*="SubscribeCollection("]'); if (all) take(all, 'all')
      for (const el of document.querySelectorAll('a[id^=SubscribeItemBtn]')) if (/^\\d+$/.test(el.id.slice(16))) take(el, el.id.slice(16))
      const mmSet = window.mmSet = (key, s, text) => {
        for (const el of btns[key] || []) {
          el.dataset.mm = s; el.title = text || TXT[s]; el.classList.toggle('toggled', s === 'done')
          const t = el.querySelector('.subscribeText') || (el.classList.contains('mm-add') && el); if (t) t.textContent = text || TXT[s]
        }
      }
      // List pages (Workshop home, browse, search): an Install button on every mod thumbnail, also on cards loaded later.
      // Class names there are generated, so cards are found by their link + picture.
      const grid = () => {
        if (/filedetails/.test(location.pathname)) return
        for (const a of document.querySelectorAll('a[href*="filedetails/?id="]')) {
          const id = a.href.match(/[?&]id=(\\d+)/)?.[1], box = a.parentElement
          if (!id || !a.querySelector('img') || box.querySelector('.mm-add')) continue
          const b = document.createElement('button'); b.className = 'mm-add'
          b.style.cssText = 'position:absolute;right:6px;bottom:6px;z-index:5;padding:5px 12px;font:600 12px sans-serif;background:#5865f2;color:#fff;border:0;border-radius:6px;cursor:pointer;box-shadow:0 2px 8px #0008'
          if (getComputedStyle(box).position === 'static') box.style.position = 'relative'
          box.append(b); take(b, id); mmSet(id, have.has(id) ? 'done' : 'idle')
        }
      }
      let queued; new MutationObserver(() => queued ||= requestAnimationFrame(() => { queued = 0; grid() })).observe(document.body, { childList: true, subtree: true }); grid()
      for (const t of document.querySelectorAll('span')) if (t.textContent.trim() === 'Subscribe to download') t.textContent = 'Install with Mod Manager'
      const ids = Object.keys(btns).filter(k => k !== 'all' && k !== id), left = ids.filter(k => !have.has(k)).length
      for (const k in btns) k === 'all' ? mmSet(k, left ? 'idle' : 'done', left ? 'Install all ' + left : 'All installed ✓') : mmSet(k, have.has(k) ? 'done' : 'idle')
    })()`
    const js = code => wc.executeJavaScript(code).catch(() => {})
    const set = (key, s, text) => js(`window.mmSet?.(${JSON.stringify(key)}, ${JSON.stringify(s)}, ${JSON.stringify(text || '')})`)
    const members = () => wc.executeJavaScript(`[...document.querySelectorAll('.collectionItem[id^=sharedfile_]')].map(e => e.id.slice(11))`).catch(() => [])
    const have = async () => new Set((await core.listProfiles()).find(x => x.id === pid)?.mods.map(m => m.id))
    wc.on('did-finish-load', async () => js(page([...await have()])))
    wc.on('did-navigate-in-page', async (_, u) => {
      const key = u.match(/#mm-install-(\d+|all)$/)?.[1]; if (!key) return
      js("history.replaceState(null, '', location.pathname + location.search)") // the same button can fire again later
      const got = await have(), list = key === 'all' ? (await members()).filter(i => !got.has(i)) : [key], failed = []
      for (const [i, id] of list.entries()) {
        set(id, 'busy'); if (key === 'all') set('all', 'busy', `Installing ${i + 1}/${list.length}…`)
        try { win?.webContents.send('event', 'profile', await core.install(pid, 'workshop', id)); set(id, 'done') } catch (e) {
          failed.push(e.message); set(id, 'fail')
          if (e.open && list.length === 1) shell.openExternal(e.open)
        }
      }
      if (key === 'all') set('all', failed.length ? 'fail' : 'done', failed.length ? `${list.length - failed.length}/${list.length} installed, retry` : 'All installed ✓')
      if (failed.length) win?.webContents.send('event', 'toast', { text: list.length > 1 ? `${failed.length} of ${list.length} failed: ${failed[0]}` : failed[0], error: true })
    })
    // Stay on Steam. Links you click to other sites go through Steam's linkfilter page: those open in your browser. Any other
    // page Steam's own scripts head to (steamloopback.host and the like, made for the Steam client) is blocked instead of
    // opening an error page in your browser.
    const steam = u => /^https:\/\/([\w-]+\.)*(steamcommunity\.com|steampowered\.com|steamstatic\.com|steamusercontent\.com)\//.test(u) && !linkOut(u)
    const linkOut = u => { try { const x = new URL(u); return /(^|\.)steamcommunity\.com$/.test(x.hostname) && x.pathname.startsWith('/linkfilter') && (x.searchParams.get('u') || x.searchParams.get('url')) } catch {} }
    const away = u => { const out = linkOut(u); if (out && /^https?:\/\//.test(out)) return shell.openExternal(out)
      if (/^https?:/.test(u)) win?.webContents.send('event', 'toast', { text: `Blocked a page outside Steam (${new URL(u).hostname})` }) }
    wc.on('will-navigate', (e, u) => { if (!steam(u)) e.preventDefault(), away(u) })
    wc.setWindowOpenHandler(({ url }) => { steam(url) ? wc.loadURL(url) : away(url); return { action: 'deny' } })
    wc.loadURL(start || `https://steamcommunity.com/app/${p.type === 'terraria' ? 1281930 : +p.game}/workshop/`)
  }
  // Floating Install button on a site page (layout of the site is not relied on); a click sets #mm-install, which the view watches.
  const floatBtn = (wc, color) => text => wc.executeJavaScript(`{ let b = document.getElementById('mm-btn')
      if (!b) { b = document.createElement('button'); b.id = 'mm-btn'; b.onclick = () => { if (!b.disabled) location.hash = 'mm-install' }
        b.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:2147483647;padding:14px 22px;font:600 16px sans-serif;background:${color};color:#fff;border:0;border-radius:10px;cursor:pointer;box-shadow:0 4px 16px #0008'
        document.body.append(b) }
      b.hidden = !${JSON.stringify(text)}; b.textContent = ${JSON.stringify(text)}; b.disabled = !/^Install|^Retry/.test(b.textContent) }`).catch(() => {})
  // A file downloaded on the site goes into the profile as a local mod (no API key needed).
  const catchDownloads = (wc, pid, button) => {
    const onDownload = (_, item) => {
      const tmp = require('fs').mkdtempSync(path.join(app.getPath('temp'), 'mm-dl-')), file = path.join(tmp, path.basename(item.getFilename()))
      item.setSavePath(file)
      item.once('done', async (_, state) => {
        if (state !== 'completed') return
        // CurseForge's download link names the mod and file (…/mods/<id>/files/<fileId>/download): keep it as that mod, so groups share it.
        const cf = item.getURLChain().map(u => u.match(/curseforge\.com\/api\/v1\/mods\/(\d+)\/files\/(\d+)\/download/)).find(Boolean)
        try { let p = await core.addLocal(pid, [file]); if (cf) p = await core.cfAdopt(pid, file, cf[1], cf[2]); win?.webContents.send('event', 'profile', p); button(`Added ${item.getFilename()} ✓`) }
        catch (e) { win?.webContents.send('event', 'toast', { text: e.message, error: true }) }
        finally { require('fs').rm(tmp, { recursive: true, force: true }, () => {}) }
      })
    }
    const ses = wc.session
    ses.on('will-download', onDownload); wc.on('destroyed', () => ses.off('will-download', onDownload))
  }
  // Built-in CurseForge browser. Its layout is not relied on: the site's own Install button (a curseforge://install link)
  // and any Download are caught; mod pages also get a floating Install button (project looked up by the URL's slug).
  SITES.curseforge = async (wc, pid, start) => {
    const p = (await core.listProfiles()).find(p => p.id === pid)
    if (!p || !['modrinth', 'curseforge'].includes(p.type)) throw new Error('CurseForge browsing is for Minecraft and CurseForge profiles')
    const mc = p.type === 'modrinth', game = mc ? 'minecraft' : (await core.games('curseforge').catch(() => [])).find(g => g.id === p.game)?.slug
    const js = code => wc.executeJavaScript(code).catch(() => {}), button = floatBtn(wc, '#f16436')
    const KIND = { 'mc-mods': 'mod', 'texture-packs': 'resourcepack', shaders: 'shader' }
    // /<game>/<class>/<slug> -> CurseForge project (the search is already filtered to this profile's version and loader).
    const project = async u => {
      const m = u.match(/^https:\/\/www\.curseforge\.com\/([\w-]+)\/([\w-]+)\/([\w-]+)\/?(?:[?#]|$)/)
      if (!m || m[1] !== game || m[2] === 'search') return null
      const r = await core.search(pid, 'curseforge', m[3].replace(/-/g, ' '), 1, { kind: KIND[m[2]] || 'mod' }).catch(() => null)
      return r ? r.items.find(i => i.slug === m[3]) || false : null
    }
    const install = async (id, vid) => {
      const base = wc.getURL().match(/^https:\/\/www\.curseforge\.com\/[\w-]+\/[\w-]+\/[\w-]+/)?.[0]
      if (!core.getSettings().curseforgeKey) return base && vid ? wc.loadURL(`${base}/download/${vid}`) : button('Press Download on the file you want')
      button('Installing…')
      try { win?.webContents.send('event', 'profile', await core.install(pid, 'curseforge', String(id), vid && String(vid))); button('Installed ✓') } catch (e) {
        button('Retry install'); win?.webContents.send('event', 'toast', { text: e.message, error: true })
      }
    }
    wc.on('did-finish-load', async () => {
      const pr = await project(wc.getURL()); if (pr === null) return
      const have = (await core.listProfiles()).find(x => x.id === pid)?.mods.some(m => m.id === pr?.id)
      button(!pr ? `Not available for ${mc ? `${p.mc.loader} ${p.mc.version}` : p.name}` : have ? 'Installed ✓' : `Install in ${p.name}`)
    })
    wc.on('did-navigate-in-page', async (_, u) => {
      if (!u.endsWith('#mm-install')) return
      js("history.replaceState(null, '', location.pathname + location.search)")
      const pr = await project(u.replace(/#.*/, '')); if (pr) install(pr.id)
    })
    // The site's "Install" opens curseforge://install?addonId=..&fileId=.. (meant for the CurseForge app): install it here instead.
    const cfLink = u => { const q = /^curseforge:\/\/install\?/.test(u) && new URL(u).searchParams; if (q && /^\d+$/.test(q.get('addonId'))) install(q.get('addonId'), /^\d+$/.test(q.get('fileId')) ? q.get('fileId') : null); return !!q }
    const site = u => /^https:\/\/([\w-]+\.)*(curseforge\.com|forgecdn\.net|overwolf\.com|cloudflare\.com)\//.test(u)
    wc.on('will-navigate', (e, u) => { if (cfLink(u)) return e.preventDefault(); if (!site(u)) e.preventDefault(), /^https?:/.test(u) && shell.openExternal(u) })
    wc.on('will-frame-navigate', e => { if (cfLink(e.url)) e.preventDefault() })
    wc.setWindowOpenHandler(({ url }) => { if (!cfLink(url)) site(url) ? wc.loadURL(url) : /^https?:/.test(url) && shell.openExternal(url); return { action: 'deny' } })
    catchDownloads(wc, pid, button)
    wc.loadURL(start || `https://www.curseforge.com/${game || ''}`)
  }
  // Built-in Modrinth browser: the real site (its search, filters, pages); project pages get an Install button for this
  // profile (the slug in the URL is looked up), and files downloaded on the site are added as local mods.
  SITES.modrinth = async (wc, pid) => {
    const p = (await core.listProfiles()).find(p => p.id === pid)
    if (p?.type !== 'modrinth') throw new Error('Modrinth browsing is for Minecraft profiles')
    const button = floatBtn(wc, '#1bd96a'), ids = {}
    const project = async u => {
      const slug = u.match(/^https:\/\/modrinth\.com\/(?:mod|modpack|resourcepack|shader|datapack|plugin)\/([\w.-]+)/)?.[1]
      return slug && (ids[slug] ||= await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}`).then(r => r.ok ? r.json() : null, () => null))
    }
    const show = async () => {
      const u = wc.getURL(), pr = await project(u); if (wc.getURL() !== u) return
      if (!pr) return button('')
      const have = (await core.listProfiles()).find(x => x.id === pid)?.mods.some(m => m.id === pr.id)
      const fits = pr.game_versions?.includes(p.mc.version) && (pr.project_type !== 'mod' || pr.loaders?.includes(p.mc.loader) || pr.loaders?.includes('datapack'))
      button(have ? 'Installed ✓' : fits ? `Install in ${p.name}` : `Not available for ${p.mc.loader} ${p.mc.version}`)
    }
    // Modrinth is a single-page app: moving between pages changes the URL without a new load.
    wc.on('did-finish-load', show)
    wc.on('did-navigate-in-page', async (_, u) => {
      if (!u.endsWith('#mm-install')) return show()
      wc.executeJavaScript("history.replaceState(null, '', location.pathname + location.search)").catch(() => {})
      const pr = await project(u.replace(/#.*/, '')); if (!pr) return
      button('Installing…')
      try { win?.webContents.send('event', 'profile', await core.install(pid, 'modrinth', pr.id)); button('Installed ✓') } catch (e) {
        button('Retry install'); win?.webContents.send('event', 'toast', { text: e.message, error: true })
      }
    })
    const site = u => /^https:\/\/([\w-]+\.)*modrinth\.com\//.test(u)
    wc.on('will-navigate', (e, u) => { if (!site(u)) e.preventDefault(), /^https?:/.test(u) && shell.openExternal(u) })
    wc.setWindowOpenHandler(({ url }) => { site(url) ? wc.loadURL(url) : /^https?:/.test(url) && shell.openExternal(url); return { action: 'deny' } })
    catchDownloads(wc, pid, button)
    wc.loadURL(`https://modrinth.com/discover/mods?v=${encodeURIComponent(p.mc.version)}${p.mc.loader !== 'vanilla' ? `&g=categories:${encodeURIComponent(p.mc.loader)}` : ''}`) // pre-filtered to this profile
  }
  // The sites open inside the main window as a <webview> (see siteOpen in app.js): untrusted pages, so no preload, no node, sandboxed,
  // and only a webview the app just asked for (right partition) may attach.
  // Settings > Accounts > Sign in with Steam: Steam's own login page; once signed in (its cookie is set) the dialog closes.
  SITES.steamlogin = async wc => {
    const done = async () => { if ((await wc.session.cookies.get({ url: 'https://steamcommunity.com', name: 'steamLoginSecure' })).length) win?.webContents.send('event', 'steamLogin') }
    wc.on('did-navigate', done); wc.on('did-navigate-in-page', done)
    const steam = u => /^https:\/\/(steamcommunity\.com|store\.steampowered\.com|login\.steampowered\.com|help\.steampowered\.com)\//.test(u)
    wc.on('will-navigate', (e, u) => { if (!steam(u)) e.preventDefault() })
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' } })
    wc.loadURL('https://steamcommunity.com/login/home/?goto=')
  }
  const steamSes = () => session.fromPartition('persist:steam')
  // Who is signed in: the login cookie starts with the SteamID64; the name and picture come from the public profile.
  ipcMain.handle('steamStatus', async () => {
    const c = (await steamSes().cookies.get({ url: 'https://steamcommunity.com', name: 'steamLoginSecure' }))[0]
    const id = c && decodeURIComponent(c.value).split('||')[0]
    if (!/^\d{17}$/.test(id || '')) return { signedIn: false }
    const xml = await steamSes().fetch(`https://steamcommunity.com/profiles/${id}/?xml=1`).then(r => r.text()).catch(() => '')
    const tag = t => xml.match(new RegExp(`<${t}><!\\[CDATA\\[(.*?)\\]\\]></${t}>`))?.[1]
    return { signedIn: true, id, name: tag('steamID') || id, avatar: tag('avatarMedium') }
  })
  ipcMain.handle('steamLogout', () => steamSes().clearStorageData())
  const PART = { steam: 'persist:steam', steamlogin: 'persist:steam', curseforge: 'persist:curseforge', modrinth: 'persist:modrinth' }
  let pending
  // start: a Steam page to open instead of the Workshop home (Collections tab: create / edit a collection).
  ipcMain.handle('siteOpen', (_, pid, kind, start) => {
    if (!PART[kind]) throw new Error('Unknown site')
    pending = { pid, kind, start: kind === 'steam' && /^https:\/\/steamcommunity\.com\//.test(start || '') ? start
      : kind === 'curseforge' && /^https:\/\/www\.curseforge\.com\/minecraft\/mc-mods\/[\w-]+\/download\/\d+$/.test(start || '') ? start : null }
    return PART[kind]
  })
  ipcMain.handle('pickFolder', async () => (await dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths[0])
  const FILTERS = { mmpack: 'Mod Manager profile', mrpack: 'Modrinth modpack' }
  ipcMain.handle('saveFile', async (_, name, ext = 'mmpack') => (await dialog.showSaveDialog({ defaultPath: name, filters: [{ name: FILTERS[ext], extensions: [ext] }] })).filePath)
  ipcMain.handle('openFile', async (_, exts = ['mmpack']) => (await dialog.showOpenDialog({ filters: [{ name: 'Profile or modpack', extensions: exts }] })).filePaths[0])
  // Only these folders: openPath on any renderer-given path would run executables.
  ipcMain.handle('openProfileFolder', async (_, id, sub = '') => { const p = ['', 'files', 'logs', 'saves', 'screenshots', 'server', 'server-backups'].includes(sub) && (await core.listProfiles()).find(p => p.id === id)
    if (p && sub === 'server') return shell.openPath(core.serverDir(id))
    if (p && sub === 'server-backups') { const d = path.join(app.getPath('userData'), 'profiles', id, 'server-backups'); require('fs').mkdirSync(d, { recursive: true }); return shell.openPath(d) }
    return p && (sub === 'files' || p.target) && shell.openPath(path.join(sub === 'files' ? path.join(app.getPath('userData'), 'profiles', id, 'files') : p.target, sub === 'files' ? '' : sub)) })
  // Microsoft sign-in in its own window: the code comes back on the redirect, which never loads. Closing the window cancels.
  ipcMain.handle('loginWindow', async () => {
    const { url, redirect } = await core.loginUrl()
    const w = new BrowserWindow({ parent: win, modal: true, width: 500, height: 680, autoHideMenuBar: true, title: 'Sign in with Microsoft',
      webPreferences: { partition: `msauth${Date.now()}`, sandbox: true } }) // fresh in-memory session: the account picker always shows
    const code = await new Promise((ok, no) => {
      const hit = (e, u) => { if (!u.startsWith(redirect)) return; e.preventDefault(); const q = new URL(u).searchParams; q.get('code') ? ok(q.get('code')) : no(new Error(q.get('error_description')?.split('\r\n')[0] || 'Sign-in failed')); w.destroy() }
      w.webContents.on('will-redirect', hit); w.webContents.on('will-navigate', hit)
      w.webContents.setWindowOpenHandler(({ url }) => (/^https:\/\//.test(url) && shell.openExternal(url), { action: 'deny' }))
      w.on('closed', () => no(new Error('Stopped')))
      w.loadURL(url)
    })
    return core.loginWithCode(code)
  })
  ipcMain.handle('openExternal', (_, u) => /^https:\/\//.test(u) && shell.openExternal(u))
  ipcMain.handle('fivemPanel', () => shell.openExternal('http://localhost:40120')) // txAdmin is local http, which openExternal refuses
  ipcMain.handle('fivemFolder', async (_, id) => shell.openPath(core.fivemDir(id)))
  ipcMain.handle('acevoFolder', async (_, id) => shell.openPath(core.acevoDir(id)))
  ipcMain.handle('acevoInstall', () => shell.openExternal('steam://install/4564210')) // Steam's own install dialog for the server tool
  // Screenshots of a Minecraft profile: the newest 60 as small JPEG thumbnails (the page can't show file:// pictures).
  const shotDir = id => { try { const p = core.getProfile(id); return p.type === 'modrinth' && p.target && path.join(p.target, 'screenshots') } catch { return null } }
  ipcMain.handle('screenshots', async (_, id) => {
    const d = shotDir(id), fs = require('fs'); if (!d) return []
    const list = (await fs.promises.readdir(d).catch(() => [])).filter(f => /\.png$/i.test(f)).map(name => ({ name, time: fs.statSync(path.join(d, name)).mtimeMs })).sort((a, b) => b.time - a.time).slice(0, 60)
    for (const s of list) { // createThumbnailFromPath: Windows/macOS only
      const f = path.join(d, s.name), img = await (nativeImage.createThumbnailFromPath?.(f, { width: 320, height: 180 }) ?? Promise.reject()).catch(() => nativeImage.createFromPath(f).resize({ width: 320 }))
      s.thumb = 'data:image/jpeg;base64,' + img.toJPEG(75).toString('base64')
    }
    return list
  })
  ipcMain.handle('openScreenshot', (_, id, name) => { const d = shotDir(id); return d && /^[^\\/:]+\.png$/i.test(name) && shell.openPath(path.join(d, name)) })
  // Title bar buttons follow the app theme.
  ipcMain.handle('titlebar', (_, color, symbolColor) => /^#[0-9a-f]{3,6}$/i.test(color) && /^#[0-9a-f]{3,6}$/i.test(symbolColor) && process.platform !== 'darwin' && win?.setTitleBarOverlay({ color, symbolColor }))
  // Silent (no installer wizard) and start the app again afterwards.
  ipcMain.handle('installUpdate', () => updater().quitAndInstall(true, true))
  ipcMain.handle('appVersion', () => app.getVersion())
  // For bug reports: version, system, and the end of the error and freeze logs.
  ipcMain.handle('debugInfo', () => {
    const tail = f => { try { return require('fs').readFileSync(path.join(app.getPath('userData'), f), 'utf8').split('\n').slice(-31).join('\n').trim() || '(empty)' } catch { return '(none)' } }
    return `Mod Manager ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform} ${require('os').release()} ${process.arch} · ${Math.round(require('os').totalmem() / 1073741824)} GB RAM\n\nerrors.log:\n${tail('errors.log')}\n\nstalls.log:\n${tail('stalls.log')}`
  })
  ipcMain.handle('downloadUpdate', () => updater().downloadUpdate())
  // Settings > App > Check for updates. A found update downloads in the background and shows the bar when ready.
  ipcMain.handle('checkUpdate', async () => {
    if (!app.isPackaged) return { current: app.getVersion(), dev: true }
    updater().autoDownload = updateMode() === 'auto' // ask / manual: the bar offers Download
    const r = await updater().checkForUpdates()
    return { current: app.getVersion(), latest: r?.updateInfo?.version }
  })

  // Window size/position is remembered between runs.
  const boundsFile = path.join(app.getPath('userData'), 'window.json')
  let bounds = {}; try { bounds = JSON.parse(require('fs').readFileSync(boundsFile, 'utf8')) } catch {}
  // Monitor unplugged since last run: forget the position so the window isn't off-screen.
  if (bounds.x !== undefined && !screen.getAllDisplays().some(d => { const a = d.workArea; return bounds.x < a.x + a.width - 50 && bounds.x + bounds.width > a.x + 50 && bounds.y >= a.y - 10 && bounds.y < a.y + a.height - 50 })) delete bounds.x, delete bounds.y
  win = new BrowserWindow({
    width: 1280, height: 800, ...bounds, minWidth: 940, minHeight: 580, backgroundColor: '#0f1012', show: false,
    icon: path.join(__dirname, 'build/icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0f1012', symbolColor: '#b5bac1', height: 32 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false, webviewTag: true },
  })
  win.loadFile('index.html')
  // The app page holds window.api: never let it navigate away or open windows (a dropped or middle-clicked link would).
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    if (!pending || params.partition !== PART[pending.kind]) return e.preventDefault()
    delete prefs.preload; Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true }); params.src = 'about:blank'
  })
  win.webContents.on('did-attach-webview', (_, wc) => {
    const { pid, kind, start } = pending; pending = null
    SITES[kind](wc, pid, start).catch(e => win?.webContents.send('event', 'toast', { text: e.message, error: true }))
  })
  // The window's page crashed or was killed: log it and load it again instead of leaving a blank window.
  let reloads = 0
  win.webContents.on('render-process-gone', (_, d) => { logErr('window', d.reason); if (d.reason !== 'clean-exit' && reloads++ < 3) win.reload() })
  win.webContents.on('console-message', e => { if (e.level === 'error') logErr('page', `${e.message} (${e.sourceId}:${e.lineNumber})`) })
  win.once('ready-to-show', () => { if (bounds.max) win.maximize(); win.show() })
  // npm run test:ui: print how long the first screen took after the process started, then quit.
  if (process.env.MM_STARTUP_TEST) win.webContents.once('did-finish-load', async () => {
    await win.webContents.executeJavaScript(`new Promise(r => { const t = () => document.body.dataset.ready ? r() : setTimeout(t, 5); t() })`)
    console.log(`MM_FIRST_SCREEN ${Math.round(process.uptime() * 1000)}`); app.exit(0)
  })
  let bt
  const saveBounds = () => { clearTimeout(bt); bt = setTimeout(() => { try { require('fs').writeFileSync(boundsFile, JSON.stringify({ ...win.getNormalBounds(), max: win.isMaximized() })) } catch {} }, 500) }
  win.on('resize', saveBounds); win.on('move', saveBounds)
  // Servers keep running in the tray when the window is closed (like a host app).
  const toTray = tip => {
    win.hide()
    if (!tray) {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build/icon.png')).resize({ width: 16, height: 16 }))
      tray.on('click', () => win.show())
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Mod Manager', click: () => win.show() },
        { label: 'Stop servers and quit', click: () => app.quit() }, // before-quit stops them, uploads, waits for Syncthing
      ]))
    }
    tray.setToolTip(tip)
  }
  // Closing the window: servers keep running in the tray (like a host app). Built-in Syncthing: while a friend is still
  // getting your newest world, the app waits in the tray and quits by itself once it's sent.
  let closing = false
  win.on('close', e => {
    if (quitting) return
    e.preventDefault()
    if (core.serversRunning().length) return toTray('Mod Manager — server running')
    if (closing) return
    closing = true
    sendThenQuit().finally(() => closing = false)
  })
  // Built-in Syncthing: quit only once friends have the newest world (or nobody is online and you choose to quit).
  sendThenQuit = async () => {
    let s = await core.syncthingState().catch(() => null)
    if (s === 'unsent' && dialog.showMessageBoxSync(...win.isVisible() ? [win] : [], { type: 'warning', buttons: ['Keep running in the tray', 'Quit anyway'], defaultId: 0, cancelId: 0,
      message: 'Nobody has your newest world yet', detail: 'No friend is online in Syncthing to receive it. Mod Manager can wait in the tray and send it when a friend comes online.' }) === 0) s = 'sending'
    if (s !== 'sending') return sent = true, quitting = true, app.quit()
    toTray('Mod Manager — sending your world to friends')
    const t = setInterval(async () => {
      if (win.isVisible() || core.serversRunning().length) return
      if (!await core.syncthingState().catch(() => null)) clearInterval(t), sent = true, quitting = true, app.quit()
    }, 10e3)
  }
  win.webContents.once('did-finish-load', () => {
    const l = nxmArg(process.argv); if (l) win.webContents.send('nxm', l)
    const m = linkArg(process.argv); if (m) win.webContents.send('link', m)
  })

  // Checks GitHub Releases, downloads in background, installs on quit. Only the installed (NSIS) build can self-update.
  // Settings > App > Updates: auto (download in the background), ask (check, download on click), manual (only Check for updates).
  const check = () => { const m = updateMode(); if (m === 'manual') return; updater().autoDownload = m === 'auto'; updater().checkForUpdates().catch(() => {}) }
  if (app.isPackaged) setTimeout(() => { updater(); check(); setInterval(check, 3600e3) }, 3000) // not while the window opens
})
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => { quitting = true }) // an explicit Quit (menu, taskbar, Cmd+Q) closes the window for real
app.on('will-quit', () => global.mmCore?.syncthingStop()) // the built-in Syncthing runs only with the app
// Quitting with servers running (taskbar, tray): stop them cleanly so worlds are saved and uploaded (they stay listed
// until the upload is done), then wait until Syncthing has sent the world to a friend.
let stopping = false
app.on('before-quit', e => {
  const core = global.mmCore
  if (sent || stopping || !core) return
  e.preventDefault(); stopping = true; quitting = true
  core.serversRunning().forEach(id => { try { core.serverStop(id) } catch {} })
  const t = setInterval(() => { if (!core.serversRunning().length) clearInterval(t), stopping = false, sendThenQuit() }, 500)
  setTimeout(() => app.exit(0), 5 * 60e3) // a server that never stops must not keep the app forever
})
