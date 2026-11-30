// Steam Workshop: Terraria (tModLoader, app 1281930) and any other Steam game (profile type "steam", game = app id).
// Browse: the Workshop page's embedded JSON. Download: the Steam client's own Workshop folder if you subscribed there,
// else Valve's steamcmd with an anonymous login (Windows only); games that block anonymous downloads open the item in Steam.
const fs = require('fs'), path = require('path')
const { spawn } = require('child_process')
const { get, bytes, q, write, walk, extract, progress } = require('../lib')
const TML = 1281930, GMOD = 4000, appOf = p => p.type === 'terraria' ? TML : +p.game
const TAGS = ['New Content', 'Quality of Life', 'Utilities', 'Library', 'Gameplay Tweaks', 'Visual Tweaks', 'Audio Tweaks', 'Player Character', 'Custom World Gen', 'Translation']
const SORT = { popular: 'totaluniquesubscribers', updated: 'lastupdated', newest: 'mostrecent', rated: 'toprated' }
// Values in the page are JSON-escaped twice.
const un = s => JSON.parse(`"${JSON.parse(`"${s}"`).replace(/\\?"/g, '\\"')}"`)
const ITEM = /\{\\"publishedfileid\\":\\"(\d+)\\",\\"creator\\":\\"\d+\\",\\"consumer_appid\\":\d+,.*?\\"preview_url\\":\\"(.*?)\\",\\"title\\":\\"(.*?)\\",\\"short_description\\":\\"(.*?)\\",\\"workshop_accepted.*?\\"time_updated\\":(\d+)/g

// Garry's Mod loads garrysmod/addons/<name>.gma; old items arrive as *_legacy.bin, an LZMA-packed .gma.
async function gma(dir) {
  const f = walk(dir).find(f => /\.(gma|bin)$/i.test(f))
  if (!f) return null
  const data = fs.readFileSync(path.join(dir, f))
  if (/\.gma$/i.test(f)) return data
  const sz = await require('7z-wasm')({ print: () => {}, printErr: () => {} })
  sz.FS.writeFile('/a.lzma', data); sz.FS.mkdir('/o'); sz.callMain(['x', '/a.lzma', '-o/o', '-y'])
  const out = sz.FS.readdir('/o').filter(n => n !== '.' && n !== '..')[0]
  return out && sz.FS.readFile(`/o/${out}`)
}
module.exports = Object.assign(({ files, dataDir, steamLibs, steamGames }) => {
  const details = async (p, id) => {
    const r = await get('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {}, { method: 'POST', body: new URLSearchParams({ itemcount: '1', 'publishedfileids[0]': id }) })
    const d = (await r.json()).response.publishedfiledetails[0]
    if (d.result !== 1 || d.consumer_app_id !== appOf(p)) throw new Error('Workshop item not found')
    return d
  }
  // "Required items" listed on the item's Workshop page.
  const required = async id => {
    const html = await (await get(`https://steamcommunity.com/sharedfiles/filedetails/?id=${q(id)}`)).text()
    const block = html.split('id="RequiredItems"')[1]?.split('</div>\n\t\t\t</div>')[0] || ''
    return [...new Set([...block.matchAll(/filedetails\/\?id=(\d+)/g)].map(m => m[1]))].filter(x => x !== String(id))
  }

  async function steamcmd() {
    if (process.platform !== 'win32') throw new Error('Workshop downloads need Windows (steamcmd)')
    const dir = path.join(dataDir, 'steamcmd'), exe = path.join(dir, 'steamcmd.exe')
    if (!fs.existsSync(exe)) for (const [f, d] of Object.entries(await extract('steamcmd.zip', await bytes('https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip')))) write(dir, f, d)
    return exe
  }
  const download = (exe, app, id, d) => new Promise((ok, fail) => {
    const out = path.join(dataDir, 'workshop')
    const p = spawn(exe, ['+force_install_dir', out, '+login', 'anonymous', '+workshop_download_item', String(app), String(id), '+quit'])
    let log = ''
    p.stdout.on('data', d => log += d); p.stderr.on('data', d => log += d)
    // steamcmd prints no percentage: the Downloads panel follows its folders growing toward the item's size.
    const dirs = ['downloads', 'content'].map(k => path.join(out, 'steamapps', 'workshop', k, String(app), String(id))), start = Date.now(), key = `ws-${id}`
    const size = () => dirs.reduce((n, dir) => n + walk(dir).reduce((m, f) => { try { return m + fs.statSync(path.join(dir, f)).size } catch { return m } }, 0), 0)
    const show = done => { const got = done ? 0 : size(); progress.hook?.({ id: key, name: d?.title || `Workshop item ${id}`, got, total: +d?.file_size || 0, speed: got / ((Date.now() - start) / 1000 || 1), done }) }
    show(); const t = setInterval(() => show(), 700)
    p.on('error', e => { clearInterval(t); show(true); fail(e) })
    p.on('exit', () => {
      clearInterval(t); show(true)
      const dir = path.join(out, 'steamapps', 'workshop', 'content', String(app), String(id))
      if (/Success\. Downloaded item/.test(log) && fs.existsSync(dir)) ok(dir)
      else fail(new Error(`steamcmd could not download ${id}: ${log.trim().split('\n').at(-1)}`))
    })
  })
  // Newest tModLoader version folder wins; a .tmod at the root is the fallback.
  const pickTmod = dir => {
    const list = walk(dir).filter(f => f.endsWith('.tmod'))
    const ver = f => f.includes('/') ? f.split('/')[0].split('.').map(n => n.padStart(6, '0')).join('.') : ''
    return list.sort((a, b) => ver(b).localeCompare(ver(a)))[0]
  }

  // Already downloaded by the Steam client (you pressed Subscribe): no steamcmd needed, works for games that need ownership.
  // Garry's Mod also downloads subscribed addons itself, to garrysmod/cache/workshop/<id>.gma: copied into a folder of its own.
  const gmodCache = id => {
    const g = steamGames().find(g => g.appid === String(GMOD)), f = g && path.join(g.dir, 'garrysmod', 'cache', 'workshop', `${id}.gma`)
    if (!f || !fs.existsSync(f)) return null
    const d = path.join(dataDir, 'workshop-gmod', String(id)); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true })
    fs.copyFileSync(f, path.join(d, `${id}.gma`)); return d
  }
  const subscribed = (app, id) => steamLibs().map(l => path.join(l, 'steamapps', 'workshop', 'content', String(app), String(id))).find(d => fs.existsSync(d) && walk(d).length)
    || (app === GMOD ? gmodCache(id) : null)
  async function fetchItem(p, id, d) {
    const app = appOf(p), local = subscribed(app, id)
    if (local) return local
    try { return await download(await steamcmd(), app, id, d) } catch (e) {
      if (p.type === 'terraria') throw e
      throw Object.assign(new Error(`Steam won't hand out this item anonymously. Press Subscribe on the page that opened in Steam, wait for the download, then press Install again.`), { open: `steam://url/CommunityFilePage/${id}` })
    }
  }

  return {
    // Installed Steam games first (no typing needed), store search when typing.
    games: async text => text
      ? (await (await get(`https://store.steampowered.com/api/storesearch/?term=${q(text)}&l=english&cc=US`)).json()).items.map(g => ({ id: String(g.id), name: g.name }))
        .map(g => ({ ...g, cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.id}/header.jpg`, banner: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.id}/header.jpg`, wide: true }))
      : steamGames().filter(g => g.appid && !/^(Steamworks|Proton|Steam Linux)/.test(g.name)).map(g => ({ id: g.appid, name: g.name, cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg`,
        banner: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg`, wide: true })),

    filters: async p => ({ categories: p.type === 'terraria' ? TAGS.map(t => ({ id: t, name: t })) : [] }),

    search: async (p, text, page, { sort, categories = [] }) => {
      const tags = categories.filter(t => p.type === 'terraria' && TAGS.includes(t)).map(t => `&requiredtags%5B%5D=${q(t)}`).join('')
      const html = await (await get(`https://steamcommunity.com/workshop/browse/?appid=${appOf(p)}&searchtext=${q(text)}&browsesort=${text ? 'textsearch' : SORT[sort] || SORT.popular}&section=readytouseitems&days=-1&p=${page}${tags}`)).text()
      const items = [...html.matchAll(ITEM)].map(m => ({ id: m[1], icon: un(m[2]), title: un(m[3]), desc: un(m[4]), author: '' }))
      return { pages: Math.min(+html.match(/\\"total_pages\\":(\d+)/)?.[1] || 1, 1000), items }
    },

    async install(p, id) {
      const [d, deps] = await Promise.all([details(p, id), required(id).catch(() => [])])
      const dir = await fetchItem(p, id, d), ver = { version: new Date(d.time_updated * 1000).toLocaleDateString('en-CA'), vid: String(d.time_updated) }
      if (appOf(p) === GMOD) {
        const data = await gma(dir)
        if (!data || new TextDecoder().decode(data.subarray(0, 4)) !== 'GMAD') throw new Error(`${d.title}: no Garry's Mod addon (.gma) in the download`)
        write(files(p), `${id}.gma`, data)
        return { mod: { id: String(id), name: d.title, ...ver, icon: d.preview_url, files: [`${id}.gma`] }, deps: deps.map(id => ({ id })) }
      }
      // Other games: the whole item goes into its own folder (<id>/...) inside the target (the game's mods folder).
      if (p.type !== 'terraria') {
        const out = walk(dir).map(f => (write(files(p), `${id}/${f}`, fs.readFileSync(path.join(dir, f))), `${id}/${f}`))
        return { mod: { id: String(id), name: d.title, ...ver, icon: d.preview_url, files: out }, deps: deps.map(id => ({ id })) }
      }
      const tmod = pickTmod(dir)
      if (!tmod) throw new Error(`${d.title}: no .tmod file in the download`)
      const rel = `Mods/${path.basename(tmod)}`
      write(files(p), rel, fs.readFileSync(path.join(dir, tmod)))
      return {
        mod: { id: String(id), name: d.title, version: new Date(d.time_updated * 1000).toLocaleDateString('en-CA'), vid: String(d.time_updated), icon: d.preview_url, files: [rel] },
        deps: deps.map(id => ({ id })),
      }
    },

    latest: async (p, m) => { const d = await details(p, m.id); return { version: new Date(d.time_updated * 1000).toLocaleDateString('en-CA'), vid: String(d.time_updated) } },

    async details(p, id) {
      const d = await details(p, id)
      return {
        title: d.title, author: '', icon: d.preview_url, summary: `${d.subscriptions?.toLocaleString?.() ?? 0} subscribers`, body: d.description.replace(/\n/g, '<br>'), format: 'bbcode',
        gallery: [d.preview_url].filter(Boolean), website: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`,
        versions: [{ vid: String(d.time_updated), name: 'Latest', date: new Date(d.time_updated * 1000).toISOString() }],
      }
    },

    url: (p, id) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`,
  }
}, { gma })
