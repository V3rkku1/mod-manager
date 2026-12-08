// Shared helpers: HTTP, safe paths, archive extraction. Skipped: retry/backoff.
const fs = require('fs'), path = require('path')
const { unzipSync } = require('fflate')
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads')

const UA = 'mod-manager/0.4'
// Rejects when signal aborts even if p ignores it: Electron's net.fetch can keep waiting, or end a body early without an error.
const race = (p, s) => s ? Promise.race([p, new Promise((_, no) => s.aborted ? no(s.reason) : s.addEventListener('abort', () => no(s.reason), { once: true }))]) : p
// Retries network errors, 429 and 5xx with backoff; API calls time out after 60 s (big downloads don't).
async function get(url, headers = {}, init = {}, tries = 4) {
  let r
  for (let i = 0; ; i++) {
    try {
      r = await race(fetch(url, { ...init, headers: { 'User-Agent': UA, ...headers } }), init.signal)
      if ((r.status === 429 || r.status >= 500) && i < tries - 1) throw Object.assign(new Error(`HTTP ${r.status}`), { retry: true })
      break
    } catch (e) {
      if (i >= tries - 1 || init.signal?.aborted && !e.retry) throw e.name === 'TimeoutError' ? new Error(`Timed out: ${url.split('?')[0]}`) : e
      await new Promise(res => setTimeout(res, 500 * 2 ** i))
    }
  }
  if (!r.ok) {
    const e = new Error(`HTTP ${r.status} for ${url.split('?')[0]}`)
    e.status = r.status
    throw e
  }
  return r
}
const json = (url, headers, init = {}) => get(url, headers, { signal: AbortSignal.timeout(60e3), ...init }).then(r => r.json())
// Downloads over 256 KB report progress to the hook (download queue UI).
const progress = { hook: null }
let dlId = 0
// A download that sends nothing for 30 s is aborted and retried (fetch alone can hang for minutes on a dead socket).
// quiet: not listed in the Downloads panel (thousands of game files; the sidebar counts them).
const bytes = async (url, headers, tries = 3, quiet) => {
  const ac = new AbortController(), short = url.split('?')[0]
  let t, end = () => {}
  const idle = () => { clearTimeout(t); t = setTimeout(() => ac.abort(new Error(`Download stalled: ${short}`)), 30e3) }
  idle()
  try {
    const r = await get(url, headers, { signal: ac.signal }), total = +r.headers.get('content-length') || 0
    const show = !quiet && progress.hook && total >= 256e3, id = ++dlId, name = decodeURIComponent(short.split('/').filter(Boolean).pop() || 'download'), start = Date.now(), chunks = []
    let got = 0, last = 0
    end = () => show && progress.hook({ id, name, got, total, done: true })
    await race((async () => {
      for await (const c of r.body) {
        if (ac.signal.aborted) break
        idle(); chunks.push(c); got += c.length
        if (show && Date.now() - last > 250) last = Date.now(), progress.hook({ id, name, got, total, speed: got / ((Date.now() - start) / 1000 || 1) })
      }
    })(), ac.signal)
    if (ac.signal.aborted) throw ac.signal.reason
    return new Uint8Array(Buffer.concat(chunks))
  } catch (e) {
    if (!ac.signal.aborted || tries <= 1) throw ac.signal.aborted ? ac.signal.reason : e
    return bytes(url, headers, tries - 1, quiet)
  } finally { clearTimeout(t); end() }
}
// Runs fn over items, n at a time.
async function pool(items, n, fn) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]) }))
}
const q = s => encodeURIComponent(typeof s === 'string' ? s : JSON.stringify(s))

// Resolve rel inside base; throws on zip-slip / absolute paths from untrusted archives or share codes.
const inside = (base, rel) => {
  const full = path.resolve(base, rel), r = path.relative(path.resolve(base), full)
  if (!r || r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) throw new Error(`Unsafe path: ${rel}`) // relative(): a drive root as base works too
  return full
}
const write = (base, rel, data) => {
  const full = inside(base, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, data)
}
// Delete a file, then any parent dirs it leaves empty (up to base).
const remove = (base, rel) => {
  let full = inside(base, rel)
  fs.rmSync(full, { force: true })
  while ((full = path.dirname(full)) !== path.resolve(base)) {
    try { fs.rmdirSync(full) } catch { break }
  }
}
// All files under dir as forward-slash relative paths.
const walk = dir => fs.existsSync(dir)
  ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(d => d.isFile())
    .map(d => path.relative(dir, path.join(d.parentPath ?? d.path, d.name)).split(path.sep).join('/'))
  : []

const isZip = b => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04
const is7z = b => b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf
const isRar = b => b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21

// Returns { 'rel/path': Uint8Array } for zip/7z/rar, or { name: data } for a plain file.
// Only .zip/.7z/.rar are unpacked: .jar/.ts4script are zips that must stay whole.
// 7z/RAR and zips over 1 MB unpack in a worker thread so the app stays responsive; if a worker can't start, here.
function extract(name, data) {
  if (!/\.(zip|7z|rar)$/i.test(name) || isZip(data) && data.length < 1e6) return unpack(name, data)
  return new Promise((ok, no) => {
    let w
    try { w = new Worker(__filename, { workerData: { name, data } }) } catch { return unpack(name, data).then(ok, no) }
    w.once('message', r => r.error ? no(new Error(r.error)) : ok(r.out))
    w.once('error', () => unpack(name, data).then(ok, no))
  })
}
if (!isMainThread && workerData?.name) unpack(workerData.name, workerData.data).then(out => parentPort.postMessage({ out }), e => parentPort.postMessage({ error: e.message }))
async function unpack(name, data) {
  const archive = /\.(zip|7z|rar)$/i.test(name)
  if (archive && isZip(data)) {
    const out = {}
    for (const [f, d] of Object.entries(unzipSync(data))) if (!f.endsWith('/')) out[f.replace(/\\/g, '/')] = d
    return out
  }
  if (archive && (is7z(data) || isRar(data))) {
    const sz = await require('7z-wasm')({ print: () => {}, printErr: () => {} }) // fresh instance per archive = free MEMFS cleanup
    sz.FS.writeFile('/a', data)
    sz.FS.mkdir('/o')
    sz.callMain(['x', '/a', '-o/o', '-y'])
    const out = {}
    const rec = d => sz.FS.readdir(d).filter(n => n !== '.' && n !== '..').forEach(n => {
      const p = `${d}/${n}`
      sz.FS.isDir(sz.FS.stat(p).mode) ? rec(p) : out[p.slice(3)] = sz.FS.readFile(p)
    })
    rec('/o')
    if (!Object.keys(out).length) throw new Error(`Could not extract ${name}`)
    return out
  }
  return { [path.basename(name)]: data }
}

module.exports = { progress, get, json, bytes, pool, q, inside, write, remove, walk, extract }
