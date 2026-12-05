const path = require('path')
const crypto = require('crypto')
const { json, bytes, q, write, progress } = require('../lib')
const { unzipSync } = require('fflate')
const MR = 'https://api.modrinth.com/v2'
const DIRS = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' }
// Loader names are shown elsewhere; keep only real categories on cards.
const LOADERS = new Set(['fabric', 'forge', 'neoforge', 'quilt', 'babric', 'liteloader', 'rift', 'modloader', 'minecraft', 'vanilla', 'iris', 'optifine', 'canvas', 'datapack', 'paper', 'spigot', 'bukkit', 'purpur', 'folia', 'sponge', 'velocity', 'bungeecord', 'waterfall'])
const SORT = { popular: 'downloads', updated: 'updated', newest: 'newest' }
// .mrpack spec only allows these download hosts.
const PACK_HOSTS = /^https:\/\/(cdn\.modrinth\.com|github\.com|raw\.githubusercontent\.com|gitlab\.com)\//

// Mod-like pack files that get their own entry when a pack is split.
const PACK_FILE = /^(mods|resourcepacks|shaderpacks)\/[^/]+\.(jar|zip)$/i

const filter = (p, type) => `game_versions=${q([p.mc.version])}` + ((type === 'mod' || type === 'modpack') && p.mc.loader !== 'vanilla' ? `&loaders=${q([p.mc.loader])}` : '')

module.exports = ({ files, settings, fromStore = () => false }) => {
  // Update channel (per mod): 'release' skips betas and alphas, 'beta' skips alphas; none = newest of any kind.
  const RANK = { release: 1, beta: 2, alpha: 3 }
  const latest = (p, id, type, ch) => json(`${MR}/project/${q(id)}/version?${filter(p, type)}`).then(r => r.find(v => !ch || RANK[v.version_type] <= RANK[ch]))

  async function installPack(p, proj, v) {
    const f = v.files.find(f => f.primary) || v.files[0]
    return installPackData(p, unzipSync(await bytes(f.url)), { id: proj.id, name: proj.title, version: v.version_number, vid: v.id, icon: proj.icon_url })
  }
  // Installs an unpacked .mrpack (from Modrinth or a local file) as one mod entry.
  // skip: sha1s of mod files the profile already has (pack update): those are not downloaded or copied again.
  async function installPackData(p, zip, meta, skip = new Set()) {
    if (!zip['modrinth.index.json']) throw new Error('Not a Modrinth modpack (.mrpack)')
    const index = JSON.parse(new TextDecoder().decode(zip['modrinth.index.json']))
    const out = []
    const all = index.files.filter(f => f.env?.client !== 'unsupported'), todo = all.filter(f => !skip.has(f.hashes?.sha1))
    // 8 downloads at a time; one pack-wide progress row, since most mods are too small to show their own.
    const queue = [...todo], start = Date.now(), id = `pack-${start}`, name = meta.name || index.name
    let done = 0, got = 0
    const tick = end => {
      progress.hook?.({ id, name: `${name}: ${done}/${todo.length} files`, got: done, total: todo.length, speed: got / ((Date.now() - start) / 1000 || 1), done: end })
      p.__status?.(`Downloading mods ${done}/${todo.length}`) // new modpack profile: progress on its Play button
    }
    try {
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let f; (f = queue.shift());) {
          if (p.__stopped?.()) throw new Error('Stopped')
          const url = f.downloads.find(u => PACK_HOSTS.test(u))
          if (!url) throw new Error(`Modpack file from untrusted host: ${f.path}`)
          // Checked against the pack's sha1: a cut-off or wrong file is fetched once more, then the import fails instead of a broken jar.
          const ok = d => !f.hashes?.sha1 || crypto.createHash('sha1').update(d).digest('hex') === f.hashes.sha1
          if (fromStore(files(p), f.path, f.hashes?.sha1)) { out.push(f.path); done++; tick(); continue } // already in another profile
          let data = await bytes(url)
          if (!ok(data) && !ok(data = await bytes(url))) throw new Error(`Download corrupted (hash mismatch): ${f.path}`)
          write(files(p), f.path, data); out.push(f.path); got += data.length; done++; tick()
        }
      }).map(w => w.catch(e => { queue.length = 0; throw e })))
    } finally { tick(true) }
    for (const [name, data] of Object.entries(zip)) {
      const m = name.match(/^(client-)?overrides\/(.+[^/])$/)
      if (m && !(PACK_FILE.test(m[2]) && skip.has(crypto.createHash('sha1').update(data).digest('hex')))) write(files(p), m[2], data), out.push(m[2])
    }
    const mc = index.dependencies.minecraft, loader = Object.entries(index.dependencies).find(([k]) => k !== 'minecraft')
    return {
      mod: { ...meta, name: meta.name || index.name, files: [...new Set(out)], pack: true, clientOnly: all.filter(f => f.env?.server === 'unsupported').map(f => f.path) },
      deps: [],
      warn: `Modpack needs Minecraft ${mc}${loader ? ` with ${loader[0]} ${loader[1]}` : ''} in your launcher`,
    }
  }

  return {
    installPackData, PACK_FILE,
    search: async (p, text, page, { kind = 'mod', sort, categories = [], env }) => {
      if (kind === 'following') {
        const token = settings().modrinthToken
        if (!token) throw new Error('Add your Modrinth token in Settings to see followed projects')
        const me = await json(`${MR}/user`, { authorization: token })
        const list = await json(`${MR}/user/${me.id}/follows`, { authorization: token })
        const hits = list.filter(m => !text || m.title.toLowerCase().includes(text.toLowerCase()))
        return { pages: Math.ceil(hits.length / 20), items: hits.slice((page - 1) * 20, page * 20)
          .map(m => ({ id: m.id, title: m.title, author: '', desc: m.description, icon: m.icon_url, downloads: m.downloads })) }
      }
      const loaderFacet = (kind === 'mod' || kind === 'modpack') && p.mc.loader !== 'vanilla' ? [[`categories:${p.mc.loader}`]] : []
      const envFacet = env === 'client' ? [['client_side:required', 'client_side:optional']] : env === 'server' ? [['server_side:required', 'server_side:optional']] : []
      const facets = [[`project_type:${kind}`], [`versions:${p.mc.version}`], ...loaderFacet, ...categories.map(c => [`categories:${c}`]), ...envFacet]
      const index = (!sort || sort === 'popular') && text ? 'relevance' : SORT[sort] || SORT.popular
      const r = await json(`${MR}/search?query=${q(text)}&facets=${q(facets)}&index=${index}&limit=20&offset=${(page - 1) * 20}`)
      return { pages: Math.ceil(r.total_hits / 20), items: r.hits.map(m => ({ id: m.project_id, title: m.title, author: m.author, desc: m.description, icon: m.icon_url, downloads: m.downloads, tags: m.categories.filter(c => !LOADERS.has(c)) })) }
    },

    async install(p, id, vid) {
      const proj = await json(`${MR}/project/${q(id)}`)
      const v = vid ? await json(`${MR}/version/${q(vid)}`) : await latest(p, id, proj.project_type)
      if (!v) throw new Error(`${proj.title} has no version for ${p.mc.loader} ${p.mc.version}`)
      if (proj.project_type === 'modpack') return installPack(p, proj, v)
      const dir = DIRS[proj.project_type]
      if (!dir) throw new Error(`Unsupported project type: ${proj.project_type}`)
      const f = v.files.find(f => f.primary) || v.files[0]
      const rel = `${dir}/${path.basename(f.filename)}`
      if (!fromStore(files(p), rel, f.hashes?.sha1)) write(files(p), rel, await bytes(f.url))
      return {
        mod: { id: proj.id, name: proj.title, version: v.version_number, vid: v.id, icon: proj.icon_url, files: [rel] },
        deps: v.dependencies.filter(d => d.dependency_type === 'required' && d.project_id).map(d => ({ id: d.project_id })),
        incompat: v.dependencies.filter(d => d.dependency_type === 'incompatible' && d.project_id).map(d => d.project_id),
      }
    },

    latest: async (p, m) => {
      const type = m.pack ? 'modpack' : Object.keys(DIRS).find(k => m.files[0].startsWith(DIRS[k] + '/')) || 'mod'
      const v = await latest(p, m.id, type, m.channel)
      return v && { version: v.version_number, vid: v.id }
    },

    async details(p, id) {
      const proj = await json(`${MR}/project/${q(id)}`)
      const versions = await json(`${MR}/project/${q(id)}/version?${filter(p, proj.project_type)}`)
      return {
        title: proj.title, author: '', icon: proj.icon_url, summary: proj.description, body: proj.body, format: 'md',
        gallery: proj.gallery.map(g => g.url), website: proj.source_url || proj.wiki_url,
        versions: versions.map(v => ({ vid: v.id, name: v.version_number, date: v.date_published, downloads: v.downloads, tag: v.version_type !== 'release' ? v.version_type : undefined })),
      }
    },

    filters: async (p, kind = 'mod') => ({ categories: (await json(`${MR}/tag/category`)).filter(c => c.project_type === kind && c.header === 'categories').map(c => ({ id: c.name, name: c.name[0].toUpperCase() + c.name.slice(1) })).sort((a, b) => a.name.localeCompare(b.name)) }),
    changelog: async (p, id, vid) => (await json(`${MR}/version/${q(vid)}`)).changelog || null,
    url: (p, id) => `https://modrinth.com/project/${id}`,
  }
}
