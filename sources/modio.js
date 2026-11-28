// mod.io (games like Baldur's Gate 3, SnowRunner, Deep Rock Galactic): needs a free API key from mod.io/me/access.
// Mods are unpacked as-is into the target folder, like CurseForge / GameBanana games.
const { json, bytes, q, write, extract } = require('../lib')
const API = 'https://api.mod.io/v1'
const SORT = { popular: '-downloads_total', updated: '-date_updated', newest: '-date_live' }

module.exports = ({ files, settings }) => {
  const api = (path, params = '') => {
    const key = settings().modioKey
    if (!key) throw new Error('Add your mod.io API key in Settings → Mod sites first (free at mod.io/me/access)')
    return json(`${API}${path}?api_key=${q(key)}${params}`).catch(e => Promise.reject(e.status === 401 ? new Error('mod.io rejected the API key: check it in Settings → Mod sites') : e))
  }
  const card = m => ({ id: String(m.id), title: m.name, author: m.submitted_by?.username, desc: m.summary, icon: m.logo?.thumb_320x180, downloads: m.stats?.downloads_total, tags: (m.tags || []).map(t => t.name) })
  const newest = async (p, id) => (await api(`/games/${q(p.game)}/mods/${q(id)}/files`, '&_sort=-date_added&_limit=100')).data
  const ver = f => f.version || f.filename

  return {
    games: async text => (await api('/games', `&_limit=60${text ? `&_q=${q(text)}` : ''}`)).data
      .map(g => ({ id: String(g.id), name: g.name, icon: g.icon?.thumb_64x64, cover: g.logo?.thumb_640x360 || g.logo?.original, banner: g.header?.original || g.logo?.original, wide: true })),

    filters: async p => ({ categories: (await api(`/games/${q(p.game)}/tags`)).data.flatMap(g => g.tags || []).map(t => ({ id: t, name: t })) }),

    search: async (p, text, page, { sort, categories = [] }) => {
      const r = await api(`/games/${q(p.game)}/mods`, `&_limit=20&_offset=${(page - 1) * 20}&_sort=${SORT[sort] || SORT.popular}${text ? `&_q=${q(text)}` : ''}${categories.length ? `&tags-in=${q(categories.join(','))}` : ''}`)
      return { pages: Math.max(1, Math.ceil(r.result_total / 20)), items: r.data.map(card) }
    },

    async install(p, id, vid) {
      const [m, list, deps] = await Promise.all([api(`/games/${q(p.game)}/mods/${q(id)}`), newest(p, id), api(`/games/${q(p.game)}/mods/${q(id)}/dependencies`).catch(() => ({ data: [] }))])
      const f = vid ? list.find(f => String(f.id) === String(vid)) : m.modfile || list[0]
      if (!f?.download?.binary_url) throw new Error(`${m.name} has no downloadable file`)
      const out = []
      for (const [rel, d] of Object.entries(await extract(f.filename, await bytes(f.download.binary_url)))) write(files(p), rel, d), out.push(rel)
      return { mod: { id: String(id), name: m.name, version: ver(f), vid: String(f.id), icon: m.logo?.thumb_320x180, files: out }, deps: deps.data.map(d => ({ id: String(d.mod_id) })) }
    },

    latest: async (p, mod) => { const m = await api(`/games/${q(p.game)}/mods/${q(mod.id)}`); return m.modfile && { version: ver(m.modfile), vid: String(m.modfile.id) } },

    async details(p, id) {
      const [m, list] = await Promise.all([api(`/games/${q(p.game)}/mods/${q(id)}`), newest(p, id)])
      return {
        title: m.name, author: m.submitted_by?.username, icon: m.logo?.thumb_320x180, summary: m.summary, body: m.description || m.summary, format: 'html',
        gallery: (m.media?.images || []).map(i => i.thumb_1280x720 || i.original), website: m.profile_url,
        versions: list.map(f => ({ vid: String(f.id), name: ver(f), date: new Date(f.date_added * 1000).toISOString() })),
      }
    },
    changelog: async (p, id, vid) => (await newest(p, id)).find(f => String(f.id) === String(vid))?.changelog || null,
    url: async (p, id) => (await api(`/games/${q(p.game)}/mods/${q(id)}`)).profile_url,
  }
}
