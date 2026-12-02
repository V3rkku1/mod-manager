// Mod config files as form fields, written back in place (comments and layout kept).
// Line formats: TOML (Forge/NeoForge/Fabric), BepInEx .cfg, old Forge .cfg (B:/I:/D:/S: prefixes), .properties. JSON: leaf values.
// Skipped (shown as plain text instead): multi-line values, JSON5 / JSON with comments, YAML, SNBT.

const LINE_FORMATS = /\.(toml|cfg|properties|conf|ini)$/i
const meta = lines => {
  const out = { desc: [] }
  for (const raw of lines) {
    const l = raw.replace(/^#+\s?/, '').trim(); let m
    if ((m = l.match(/^Range:\s*(-?[\d.]+)\s*~\s*(-?[\d.]+)/i))) out.min = +m[1], out.max = +m[2]
    else if ((m = l.match(/^(?:Allowed|Acceptable) values?:\s*(.+)/i))) out.options = m[1].split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean)
    else if ((m = l.match(/^Default(?: value)?:\s*(.*)/i))) out.def = m[1].trim().replace(/^"(.*)"$/, '$1')
    else if (/^Setting type:/i.test(l) || !l) continue
    else out.desc.push(l)
  }
  return { ...out, desc: out.desc.join(' ').slice(0, 400) }
}
const typeOf = (v, m) => m.options ? 'enum' : /^(true|false)$/i.test(v) ? 'bool' : /^-?\d+(\.\d+)?$/.test(v) ? 'num' : 'text'

function parseLines(text, file) {
  const lines = text.split(/\r?\n/), fields = [], toml = /\.toml$/i.test(file)
  let section = '', notes = [], depth = []
  lines.forEach((line, i) => {
    const t = line.trim(); let m
    if (!t) return void (notes = [])
    if (/^[#;]/.test(t) || t.startsWith('//')) return void notes.push(t.replace(/^(\/\/|;)/, '#'))
    if ((m = t.match(/^\[+([^\]]+)\]+$/))) return section = m[1].trim(), void (notes = [])
    if ((m = t.match(/^([\w.\- "']+?)\s*\{$/))) return depth.push(m[1].trim()), section = depth.join('.'), void (notes = []) // old Forge category {
    if (t === '}') return depth.pop(), section = depth.join('.'), void (notes = [])
    m = line.match(/^(\s*)([BIDS]:)?("[^"]+"|[\w.\-$@ ]+?)(\s*[=:]\s*)(.*?)(\s+#.*)?$/)
    if (!m || /^\[/.test(m[5].trim()) && !/\]\s*$/.test(m[5].trim())) return void (notes = []) // multi-line array: skipped
    let v = m[5].trim(), quoted = false
    if (toml && /^".*"$/.test(v)) v = JSON.parse(v), quoted = true
    else if (toml && /^'.*'$/.test(v)) v = v.slice(1, -1), quoted = "'"
    const md = meta(notes)
    let type = m[2] === 'B:' ? 'bool' : m[2] === 'I:' || m[2] === 'D:' ? 'num' : typeOf(v, md)
    if (/^\[.*\]$/.test(v)) type = 'text'
    fields.push({ id: String(i), key: m[3].replace(/^"|"$/g, ''), section, value: v, type, ...md, quoted, line: i })
    notes = []
  })
  return fields
}
function setLine(text, field, value) {
  const lines = text.split(/(?<=\n)/), i = field.line, l = lines[i], eol = l.match(/\r?\n$/)?.[0] || ''
  const m = l.replace(/\r?\n$/, '').match(/^(\s*)([BIDS]:)?("[^"]+"|[\w.\-$@ ]+?)(\s*[=:]\s*)(.*?)(\s+#.*)?$/)
  const v = field.quoted === true ? JSON.stringify(String(value)) : field.quoted ? `'${value}'` : String(value)
  lines[i] = m[1] + (m[2] || '') + m[3] + m[4] + v + (m[6] || '') + eol
  return lines.join('')
}

const leaves = (o, p = [], out = []) => {
  if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) leaves(v, [...p, k], out)
  else out.push({ id: JSON.stringify(p), key: p.at(-1) ?? '', section: p.slice(0, -1).join('.'), value: Array.isArray(o) ? JSON.stringify(o) : String(o),
    type: typeof o === 'boolean' ? 'bool' : typeof o === 'number' ? 'num' : Array.isArray(o) || o === null ? 'text' : 'text', json: typeof o, desc: '' })
  return out
}

// { format, fields } — fields empty when the file can't be edited as a form (then the text editor is used).
function parse(text, file) {
  if (/\.json$/i.test(file)) { try { return { format: 'json', fields: leaves(JSON.parse(text)) } } catch { return { format: 'text', fields: [] } } }
  if (LINE_FORMATS.test(file)) return { format: 'lines', fields: parseLines(text, file) }
  return { format: 'text', fields: [] }
}
// changes: { [field id]: new value as a string }. Values are checked against the field's type.
function apply(text, file, changes) {
  const { format, fields } = parse(text, file), byId = new Map(fields.map(f => [f.id, f]))
  const check = (f, v) => {
    v = String(v)
    if (f.type === 'bool' && !/^(true|false)$/i.test(v)) throw new Error(`${f.key}: true or false`)
    if (f.type === 'num' && !/^-?\d+(\.\d+)?$/.test(v)) throw new Error(`${f.key}: a number`)
    if (f.type === 'num' && f.min != null && (+v < f.min || +v > f.max)) throw new Error(`${f.key}: ${f.min} to ${f.max}`)
    if (/[\r\n]/.test(v)) throw new Error(`${f.key}: one line only`)
    return v
  }
  if (format === 'json') {
    const o = JSON.parse(text), indent = text.match(/\n([ \t]+)"/)?.[1] || '  '
    for (const [id, v] of Object.entries(changes)) {
      const f = byId.get(id); if (!f) continue
      const p = JSON.parse(id), val = check(f, v); let t = o
      for (const k of p.slice(0, -1)) t = t[k]
      const last = p.at(-1)
      t[last] = f.json === 'boolean' ? /^true$/i.test(val) : f.json === 'number' ? +val : f.value.startsWith('[') ? JSON.parse(val) : f.json === 'object' && val === 'null' ? null : val
    }
    return JSON.stringify(o, null, indent) + (text.endsWith('\n') ? '\n' : '')
  }
  if (format !== 'lines') throw new Error('This file is edited as text')
  for (const [id, v] of Object.entries(changes)) { const f = byId.get(id); if (f) text = setLine(text, f, check(f, v)) }
  return text
}

module.exports = { parse, apply }
