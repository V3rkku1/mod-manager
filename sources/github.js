// Marketplace: the mods built by github.com/V3rkku1/minecraft-mods. Every push there makes a release with all its jars:
// each jar is one mod, a newer build of a jar is an update, a new jar shows up as a new mod. A build may hold only the jars that
// changed, so the marketplace is the newest jar of each mod across all releases. Skipped: other repos, a manifest file.
const { unzipSync, strFromU8 } = require('fflate')
const { json, bytes, write } = require('../lib')
const REPO = 'V3rkku1/minecraft-mods', API = `https://api.github.com/repos/${REPO}`, RAW = `https://raw.githubusercontent.com/${REPO}/HEAD/`
const modId = name => name.replace(/(-\d[\w.+]*)?\.jar$/i, '') // luckytoken-1.0.0.jar -> luckytoken
const jars = r => r.assets.filter(a => /\.jar$/i.test(a.name) && !/-(sources|dev)\.jar$/i.test(a.name))

module.exports = ({ files, settings }) => {
  // A private repo needs the GitHub token from Settings (with read access to it); a public one works without.
  const auth = () => settings().githubToken ? { authorization: `Bearer ${settings().githubToken}` } : {}
  const gh = u => json(u, { accept: 'application/vnd.github+json', ...auth() }).catch(e => {
    throw e.status === 404 || e.status === 403 ? new Error('Marketplace not reachable: make the repo public, or add a GitHub token with access to it in Settings') : e
  })
  const dl = a => bytes(a.url, { accept: 'application/octet-stream', ...auth() }) // asset API URL: works for private repos too
  // GitHub allows 60 requests an hour without a token: the release list is reused for a minute (new builds show up fast).
  let cache, at = 0
  const releases = async () => {
    if (Date.now() - at < 60e3) return cache
    const all = []
    // shortcut: newest 500 releases only, older mods drop out of the marketplace; page further if that ever bites.
    for (let page = 1; page <= 5; page++) { const r = await gh(`${API}/releases?per_page=100&page=${page}`); all.push(...r); if (r.length < 100) break }
    return cache = all.filter(r => !r.draft), at = Date.now(), cache
  }
  // Newest first: every build of one mod.
  const builds = async id => (await releases()).flatMap(r => jars(r).filter(a => modId(a.name) === id).map(a => ({ r, a })))
  // Name, description, icon and Minecraft version come from the jar's fabric.mod.json (jars are small; cached per build).
  const info = {}
  const meta = a => info[a.id] ??= dl(a).then(d => {
    const z = unzipSync(d), j = JSON.parse(strFromU8(z['fabric.mod.json'] || new Uint8Array()) || '{}'), icon = typeof j.icon === 'string' && z[j.icon]
    return { ...j, iconUrl: icon && icon.length < 300e3 ? `data:image/png;base64,${Buffer.from(icon).toString('base64')}` : undefined }
  }).catch(() => ({}))
  // "~1.20.1" / ">=1.20" -> fits when the profile's version starts with that major.minor.
  const fits = (p, j) => {
    const want = [j.depends?.minecraft].flat().filter(Boolean)[0]
    return !want || want === '*' || p.mc.version.startsWith(String(want).replace(/^[^\d]*/, '').split('.').slice(0, 2).join('.'))
  }
  // Builds of `id` that fit the profile. A mod made for another Minecraft version (profile switched from 1.20.1, or a group or
  // share code from a 1.20.1 friend) gets its port: the jar with the same fabric.mod.json id that fits (hyrule-gear -> hyrule-gear-1.21).
  // No fitting build: none, so nothing installs a jar that would crash the game.
  const buildsFor = async (p, id) => {
    const all = await builds(id), j = all[0] ? await meta(all[0].a) : {}
    if (!j.id || fits(p, j)) return all
    for (const r of await releases()) for (const a of jars(r)) { const m = await meta(a); if (m.id === j.id && fits(p, m)) return builds(modId(a.name)) }
    return []
  }
  const card = (id, j, r) => ({ id, title: j.name || id, author: [j.authors].flat()[0]?.name || [j.authors].flat()[0] || 'V3rkku1', desc: j.description || r.name, icon: j.iconUrl })

  return {
    search: async (p, text) => {
      if (!['fabric', 'quilt'].includes(p.mc.loader)) return { pages: 1, items: [] } // all marketplace mods are Fabric mods
      const newest = {}
      for (const r of await releases()) for (const a of jars(r)) newest[modId(a.name)] ??= { r, a }
      // A renamed jar (fatpeapol -> fat-peapol-origins-addon) keeps its fabric.mod.json id: list only its newest name.
      const items = [], seen = new Set()
      for (const [id, { r, a }] of Object.entries(newest).sort(([, x], [, y]) => Date.parse(y.r.created_at) - Date.parse(x.r.created_at))) {
        const j = await meta(a)
        // No fabric.mod.json (e.g. an -api jar): not a mod.
        if (j.id && fits(p, j) && !seen.has(j.id)) seen.add(j.id), items.push(card(id, j, r))
      }
      return { pages: 1, items: items.filter(m => !text || `${m.title} ${m.desc}`.toLowerCase().includes(text.toLowerCase())) }
    },

    async install(p, id, vid) {
      // Old builds get deleted when a newer one exists, so a pinned build (from a group or share code) that is gone falls back to the newest.
      const all = await buildsFor(p, id), b = (vid && all.find(b => String(b.a.id) === String(vid))) || all[0]
      if (!b) throw new Error(`${id} is not in the marketplace for Minecraft ${p.mc.version}`)
      const rel = `mods/${b.a.name}`, j = await meta(b.a)
      write(files(p), rel, await dl(b.a))
      const needsApi = j.depends?.['fabric-api'] && !p.mods.some(m => m.id === 'P7dR8mSH')
      return { mod: { ...card(id, j, b.r), name: j.name || id, version: b.r.tag_name, vid: String(b.a.id), icon: j.iconUrl, files: [rel] }, deps: [],
        ...(needsApi ? { warn: `${j.name || id} needs Fabric API: install it from Modrinth` } : {}) }
    },

    latest: async (p, m) => { const b = (await buildsFor(p, m.id))[0]; return b && { version: b.r.tag_name, vid: String(b.a.id) } },

    async details(p, id) {
      const all = await buildsFor(p, id), j = all[0] ? await meta(all[0].a) : {}
      const readme = await gh(`${API}/readme`).then(r => Buffer.from(r.content, 'base64').toString('utf8'), () => '')
      return {
        title: j.name || id, author: 'V3rkku1', icon: j.iconUrl, summary: j.description || '', format: 'md', gallery: [], website: `https://github.com/${REPO}`,
        body: readme.replace(/\]\((?!https?:|#|\.\.\/)([^)]+)\)/g, `](${RAW}$1)`), // README images use repo-relative paths
        versions: all.map(({ r, a }) => ({ vid: String(a.id), name: `${r.tag_name} — ${r.name}`, date: r.published_at, downloads: a.download_count })),
      }
    },

    changelog: async (p, id, vid) => (await buildsFor(p, id)).find(b => String(b.a.id) === String(vid))?.r.body || null,
    url: () => `https://github.com/${REPO}`,
  }
}
