const path = require('path')
const { json, bytes, q, write, extract } = require('../lib')
const CF = 'https://api.curseforge.com/v1', MC = 432
const CLASS = { mod: 6, resourcepack: 12, shader: 6552 }, DIRS = { 6: 'mods', 12: 'resourcepacks', 6552: 'shaderpacks' }
const LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }
const SORT = { popular: 2, updated: 3, newest: 11 }
// A CurseForge file as groups share it: folder + file name (validated, it comes from a friend's gist).
const CF_FILE = /^(mods|resourcepacks|shaderpacks)\/[\w .+()[\]'!,-]+\.(jar|zip)$/

module.exports = ({ files, settings }) => {
  const raw = path => {
    const key = settings().curseforgeKey
    if (!key) throw new Error('Add your CurseForge API key in Settings (gear icon) first')
    return json(CF + path, { 'x-api-key': key })
  }
  const api = path => raw(path).then(r => r.data)
  const isMc = p => p.type === 'modrinth'
  const gameId = p => isMc(p) ? MC : p.game
  const fileFilter = p => isMc(p) ? `&gameVersion=${q(p.mc.version)}&modLoaderType=${LOADER[p.mc.loader] || 0}` : ''
  // ch: update channel (releaseType 1 release, 2 beta, 3 alpha); none = newest file.
  const RANK = { release: 1, beta: 2, alpha: 3 }
  const latestFile = async (p, id, classId, ch) => (await api(`/mods/${q(id)}/files?pageSize=${ch ? 30 : 1}${classId === 6 ? fileFilter(p) : isMc(p) ? `&gameVersion=${q(p.mc.version)}` : ''}`)).find(f => !ch || f.releaseType <= RANK[ch])

  return {
    games: async () => {
      const all = []
      for (let i = 0; ; i += 50) {
        const page = await api(`/games?index=${i}&pageSize=50`)
        all.push(...page); if (page.length < 50) break
      }
      return all.filter(g => g.id !== MC).map(g => ({ id: String(g.id), slug: g.slug, name: g.name, icon: g.assets?.iconUrl, cover: g.assets?.tileUrl, wide: true }))
    },

    search: async (p, text, page, { kind = 'mod', sort }) => {
      const mc = isMc(p) ? `&classId=${CLASS[kind] || 6}&gameVersion=${q(p.mc.version)}` + (kind === 'mod' ? `&modLoaderType=${LOADER[p.mc.loader]}` : '') : ''
      const r = await raw(`/mods/search?gameId=${gameId(p)}&searchFilter=${q(text)}&sortField=${SORT[sort] || 2}&sortOrder=desc&index=${(page - 1) * 20}&pageSize=20${mc}`)
      // shortcut: CurseForge caps index+pageSize at 10000.
      return { pages: Math.min(Math.ceil(r.pagination.totalCount / 20), 500), items: r.data.map(m => ({ id: String(m.id), slug: m.slug, title: m.name, author: m.authors?.[0]?.name, desc: m.summary, icon: m.logo?.thumbnailUrl, downloads: m.downloadCount })) }
    },

    // extra.file ('mods/x.jar', shared by a group): without an API key the file comes straight from CurseForge's public
    // file server (files/<id / 1000>/<id % 1000>/<name>), so friends without a key get CurseForge mods too.
    async install(p, id, vid, extra) {
      if (!settings().curseforgeKey && vid && /^\d+$/.test(vid) && CF_FILE.test(extra?.file || '')) {
        const name = path.basename(extra.file), data = await bytes(`https://mediafilez.forgecdn.net/files/${Math.floor(vid / 1000)}/${vid % 1000}/${encodeURIComponent(name)}`), out = []
        if (isMc(p)) write(files(p), extra.file, data), out.push(extra.file)
        else for (const [rel, d] of Object.entries(await extract(name, data))) write(files(p), rel, d), out.push(rel)
        return { mod: { id: String(id), name: extra.name || name, version: name, vid: String(vid), files: out, cdn: extra.file }, deps: [] }
      }
      const m = await api(`/mods/${q(id)}`)
      const f = vid ? await api(`/mods/${q(id)}/files/${q(vid)}`) : await latestFile(p, id, m.classId)
      if (!f) throw new Error(`${m.name} has no file for this game version`)
      if (!f.downloadUrl) throw new Error(`${m.name}: the author blocks downloads outside the CurseForge site. Get it from ${m.links?.websiteUrl}`)
      const data = await bytes(f.downloadUrl), out = []
      if (isMc(p)) {
        const rel = `${DIRS[m.classId] || 'mods'}/${path.basename(f.fileName)}`
        write(files(p), rel, data); out.push(rel)
      } else for (const [rel, d] of Object.entries(await extract(f.fileName, data))) write(files(p), rel, d), out.push(rel)
      return {
        mod: { id: String(m.id), name: m.name, version: f.displayName, vid: String(f.id), icon: m.logo?.thumbnailUrl, files: out, cdn: `${isMc(p) ? DIRS[m.classId] || 'mods' : 'mods'}/${path.basename(f.fileName)}` },
        deps: f.dependencies.filter(d => d.relationType === 3).map(d => ({ id: String(d.modId) })),
      }
    },

    latest: async (p, mod) => {
      const m = await api(`/mods/${q(mod.id)}`), f = await latestFile(p, mod.id, m.classId, mod.channel)
      return f && { version: f.displayName, vid: String(f.id) }
    },

    async details(p, id) {
      const [m, body] = await Promise.all([api(`/mods/${q(id)}`), api(`/mods/${q(id)}/description`)])
      const list = await api(`/mods/${q(id)}/files?pageSize=50${m.classId === 6 ? fileFilter(p) : ''}`)
      return {
        title: m.name, author: m.authors?.[0]?.name, icon: m.logo?.thumbnailUrl, summary: m.summary, body, format: 'html',
        gallery: (m.screenshots || []).map(s => s.url), website: m.links?.websiteUrl,
        versions: list.map(f => ({ vid: String(f.id), name: f.displayName, date: f.fileDate, downloads: f.downloadCount, tag: { 2: 'beta', 3: 'alpha' }[f.releaseType] })),
      }
    },

    changelog: async (p, id, vid) => { const h = await api(`/mods/${q(id)}/files/${q(vid)}/changelog`); return h ? { html: h } : null },
    url: (p, id) => `https://www.curseforge.com/projects/${id}`,
  }
}
module.exports.CF_FILE = CF_FILE
