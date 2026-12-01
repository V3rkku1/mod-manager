// Friends, online status and shared groups on public GitHub gists (the Settings GitHub token, gist scope).
// Skipped: an own server. Status and group changes arrive within a couple of minutes instead of instantly.
const { json, get, q } = require('./lib')
const GH = 'https://api.github.com', PRESENCE = 'mm-presence.json', groupFile = id => `mm-group-${id}.json`
const USER = /^[a-z\d][a-z\d-]{0,38}$/i

// Last change wins per key (a mod, a member); ties go to the larger name so every app picks the same entry.
const lww = (...maps) => {
  const o = {}
  for (const m of maps) for (const [k, v] of Object.entries(m || {})) { const c = o[k]; if (!c || v.t > c.t || (v.t === c.t && String(v.by) > String(c.by))) o[k] = v }
  return o
}

module.exports = getToken => {
  const ids = {}, logins = {} // gist ids by "user/file", login by token
  const h = () => {
    const t = getToken()
    if (!t) throw new Error('Sign in with GitHub in Settings → Accounts to use friends and groups')
    return { authorization: `Bearer ${t}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }
  }
  const me = async () => logins[getToken()] ||= (await json(`${GH}/user`, h()).catch(e => Promise.reject(e.status === 401 ? new Error('GitHub rejected your sign-in. Sign in again in Settings → Accounts.') : e))).login
  const key = (u, f) => `${u}/${f}`.toLowerCase()
  // shortcut: looks at a user's newest 100 gists; page through them if someone keeps more.
  // Not found is remembered for a minute (a friend without Mod Manager status cost one lookup per friend list load).
  const miss = {}
  const gistId = async (u, f) => {
    const k = key(u, f); if (ids[k] || miss[k] > Date.now()) return ids[k]
    const id = (await json(`${GH}/users/${q(u)}/gists?per_page=100`, h())).find(g => g.files?.[f])?.id
    if (id) ids[k] = id; else if (f === PRESENCE) miss[k] = Date.now() + 60e3 // group gists must show up as soon as a member makes one
    return id
  }
  async function read(u, f) {
    const id = await gistId(u, f); if (!id) return null
    const g = await json(`${GH}/gists/${q(id)}`, h()), file = g.files?.[f]
    if (!file || g.owner?.login?.toLowerCase() !== u.toLowerCase()) return null // only the member's own gist counts
    try { return JSON.parse(file.truncated ? await (await get(file.raw_url)).text() : file.content) } catch { return null }
  }
  async function write(f, data, description) {
    const u = await me(), body = JSON.stringify({ description, public: true, files: { [f]: { content: JSON.stringify(data) } } })
    const id = await gistId(u, f)
    const g = (id && await json(`${GH}/gists/${q(id)}`, h(), { method: 'PATCH', body }).catch(e => e.status === 404 ? null : Promise.reject(e)))
      || await json(`${GH}/gists`, h(), { method: 'POST', body })
    return ids[key(u, f)] = g.id
  }
  return {
    share: (pid, code) => write(`mm-share-${pid}.txt`, code, 'Mod Manager: shared mod list'),
    me, user: n => json(`${GH}/users/${q(n)}`, h()),
    presence: u => read(u, PRESENCE), setPresence: d => write(PRESENCE, d, 'Mod Manager: online status'),
    // Friend requests and group invites: a comment on the person's status gist, their mailbox. GitHub records who wrote it,
    // so a request can't claim to be from someone else, and it arrives even if they haven't added you yet.
    hasMailbox: async () => !!await gistId(await me(), PRESENCE),
    notify: async (u, data) => {
      const id = await gistId(u, PRESENCE)
      if (!id) throw new Error(`${u} hasn't signed in to GitHub in Mod Manager yet, so the request can't reach them`)
      await json(`${GH}/gists/${q(id)}/comments`, h(), { method: 'POST', body: JSON.stringify({ body: 'mm:' + JSON.stringify(data) }) })
    },
    inbox: async () => {
      const id = await gistId(await me(), PRESENCE); if (!id) return []
      const n = (await json(`${GH}/gists/${q(id)}`, h())).comments || 0; if (!n) return []
      const list = await json(`${GH}/gists/${q(id)}/comments?per_page=100&page=${Math.ceil(n / 100)}`, h()) // the newest 100
      return list.flatMap(c => { try { if (!c.body?.startsWith('mm:') || !USER.test(c.user?.login || '')) return []; const d = JSON.parse(c.body.slice(3)); return d && typeof d === 'object' ? [{ ...d, from: c.user.login, t: Date.parse(c.created_at) || 0 }] : [] } catch { return [] } })
    },
    group: (u, id) => read(u, groupFile(id)), setGroup: (id, d) => write(groupFile(id), d, `Mod Manager group: ${d.n}`),
  }
}
Object.assign(module.exports, { lww, USER })
