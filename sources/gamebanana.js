const { json, bytes, q, write, extract } = require('../lib')
const GB = 'https://gamebanana.com/apiv11'
const SORT = { popular: 'Generic_MostDownloaded', updated: 'Generic_LatestModified', newest: 'Generic_Newest', rated: 'Generic_MostLiked' }
const img = (m, size = '220') => { const i = m._aPreviewMedia?._aImages?.[0]; return i && `${i._sBaseUrl}/${i[`_sFile${size}`] || i._sFile}` }
// Mods keep plain ids; Sounds (a separate GameBanana section, e.g. Deadlock voice and ability sounds) are "sound-<id>".
const ref = id => /^sound-/.test(id) ? ['Sound', id.slice(6)] : ['Mod', String(id)]
const idOf = m => (m._sModelName === 'Sound' ? 'sound-' : '') + m._idRow
// thumb: the larger screenshot, for grid views (Deadlock Browse).
const card = m => ({ id: idOf(m), title: m._sName, author: m._aSubmitter?._sName, desc: m._aRootCategory?._sName || '', icon: img(m), thumb: img(m, '530'),
  likes: m._nLikeCount, views: m._nViewCount, date: m._tsDateUpdated || m._tsDateModified || m._tsDateAdded,
  tags: [...m._bIsObsolete ? ['Outdated'] : [], ...m._sModelName === 'Sound' ? ['Sound'] : [], ...m._aSubCategory?._sName ? [m._aSubCategory._sName] : []] })
const LINK = /gamebanana\.com\/(mods|sounds)\/(\d+)/i
// Category (Deadlock: the hero) and its parent (Skins), kept on the installed mod.
const catOf = m => m._aCategory && { id: String(m._aCategory._idRow), name: m._aCategory._sName, sup: m._aSuperCategory?._sName }
const cats = q => json(`${GB}/Mod/Categories?${q}&_sSort=a_to_z`)

module.exports = ({ files }) => {
  const profile = id => { const [model, n] = ref(id); return json(`${GB}/${model}/${q(n)}/ProfilePage`) }
  const newest = m => [...(m._aFiles || [])].sort((a, b) => b._tsDateAdded - a._tsDateAdded)

  return {
    games: async text => text?.length > 1 ? (await json(`${GB}/Util/Game/NameMatch?_sName=${q(text)}`))._aRecords
      .map(g => ({ id: String(g._idRow), name: g._sName, icon: g._sIconUrl, cover: g._sBannerUrl, banner: g._sBannerUrl, wide: true })) : [],

    // Sections: the game's top categories. Chips: the subcategories of the top category that has the most, with their
    // icons; on Deadlock that is Skins, whose subcategories are the heroes. One chip at a time (GameBanana filters by one).
    filters: async p => {
      const roots = await cats(`_idGameRow=${q(p.game)}`), subs = await Promise.all(roots.map(r => cats(`_idCategoryRow=${r._idRow}`).catch(() => [])))
      const most = subs.reduce((a, b) => b.length > a.length ? b : a, [])
      const sounds = (await json(`${GB}/Sound/Index?_nPage=1&_nPerpage=1&_aFilters%5BGeneric_Game%5D=${q(p.game)}`).catch(() => null))?._aMetadata?._nRecordCount
      return { single: true, sections: [...roots.map(r => ({ id: String(r._idRow), name: r._sName })), ...sounds ? [{ id: 'sound', name: 'Sounds' }] : []], categories: most.map(c => ({ id: String(c._idRow), name: c._sName, icon: c._sIconUrl || undefined })) }
    },

    search: async (p, text, page, { sort, categories = [], section }) => {
      // A pasted GameBanana link (mods/123 or sounds/123) shows that item.
      const link = text.match(LINK)
      if (link) { const id = (link[1].toLowerCase() === 'sounds' ? 'sound-' : '') + link[2], m = await profile(id); return { pages: 1, items: [{ ...card({ ...m, _sModelName: ref(id)[0] }), id }] } }
      const sound = section === 'sound', cat = sound ? null : categories.at(-1) || section
      // Text search covers Mods and Sounds (not News, Requests or WiPs) unless the Sounds section is picked.
      const r = text
        ? await json(`${GB}/Util/Search/Results?${sound ? '_sModelName=Sound&' : ''}_sOrder=best_match&_idGameRow=${q(p.game)}&_sSearchString=${q(text)}&_nPage=${page}`)
        : await json(`${GB}/${sound ? 'Sound' : 'Mod'}/Index?_nPage=${page}&_nPerpage=20&_aFilters%5BGeneric_Game%5D=${q(p.game)}${cat ? `&_aFilters%5BGeneric_Category%5D=${q(cat)}` : ''}&_sSort=${SORT[sort] || SORT.popular}`)
      r._aRecords = r._aRecords.filter(m => ['Mod', 'Sound'].includes(m._sModelName ?? 'Mod'))
      // shortcut: GameBanana's text search ignores categories, so a picked hero/section filters each result page here (pages can come out short); upgrade if the API gains a category parameter.
      const items = text && cat ? r._aRecords.filter(m => [m._aRootCategory?._idRow, m._aSubCategory?._idRow].map(String).includes(String(cat))) : r._aRecords
      return { pages: Math.ceil(r._aMetadata._nRecordCount / (r._aMetadata._nPerpage || 20)), items: items.map(card) }
    },

    async install(p, id, vid) {
      const m = await profile(id)
      const f = vid ? m._aFiles?.find(f => String(f._idRow) === String(vid)) : newest(m)[0]
      if (!f) throw new Error(`${m._sName} has no downloadable files`)
      const out = []
      for (const [rel, d] of Object.entries(await extract(f._sFile, await bytes(f._sDownloadUrl)))) write(files(p), rel, d), out.push(rel)
      return { mod: { id: String(id), name: m._sName, version: f._sVersion || m._sVersion || f._sFile, vid: String(f._idRow), icon: img(m), files: out, cat: catOf(m) }, deps: [] }
    },

    // Category of an installed mod, for mods installed before it was saved (Deadlock: the hero).
    cat: async id => catOf(await profile(id)),

    latest: async (p, mod) => { const m = await profile(mod.id), f = newest(m)[0]; return f && { version: f._sVersion || m._sVersion || f._sFile, vid: String(f._idRow) } },

    async details(p, id) {
      const m = await profile(id)
      return {
        title: m._sName, author: m._aSubmitter?._sName, icon: img(m), summary: m._sDescription, format: 'html',
        body: (/^https:\/\/files\.gamebanana\.com\/[\w./-]+$/.test(m._aPreviewMedia?._aMetadata?._sAudioUrl) ? `<audio controls preload="none" src="${m._aPreviewMedia._aMetadata._sAudioUrl}"></audio>` : '') + (m._sText || ''), // Sounds: listen before installing
        gallery: (m._aPreviewMedia?._aImages || []).map(i => `${i._sBaseUrl}/${i._sFile530 || i._sFile}`), website: m._sProfileUrl,
        versions: newest(m).map(f => ({ vid: String(f._idRow), name: f._sFile + (f._sDescription ? ` — ${f._sDescription}` : ''), date: new Date(f._tsDateAdded * 1000).toISOString(), downloads: f._nDownloadCount })),
      }
    },

    url: (p, id) => { const [model, n] = ref(id); return `https://gamebanana.com/${model.toLowerCase()}s/${n}` },
  }
}
