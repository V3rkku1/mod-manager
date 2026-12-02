// Minimal NBT walker: finds a compound inside a (gzipped) NBT file without decoding the rest.
// Used to move the singleplayer host's player (level.dat → Data.Player) into a server's playerdata/<uuid>.dat.
const zlib = require('zlib')

// Byte position after a tag payload of the given type.
function skip(b, p, type) {
  switch (type) {
    case 0: return p
    case 1: return p + 1
    case 2: return p + 2
    case 3: case 5: return p + 4
    case 4: case 6: return p + 8
    case 7: return p + 4 + b.readInt32BE(p)
    case 8: return p + 2 + b.readUInt16BE(p)
    case 9: { const t = b[p], n = b.readInt32BE(p + 1); p += 5; for (let i = 0; i < n; i++) p = skip(b, p, t); return p }
    case 10: for (;;) { const t = b[p++]; if (t === 0) return p; p += 2 + b.readUInt16BE(p); p = skip(b, p, t) }
    case 11: return p + 4 + 4 * b.readInt32BE(p)
    case 12: return p + 4 + 8 * b.readInt32BE(p)
    default: throw new Error(`Bad NBT tag ${type}`)
  }
}
// [start, end) of the payload of the compound at `names` (e.g. ['Data', 'Player']) in an uncompressed root compound.
function find(b, names) {
  if (b[0] !== 10) throw new Error('Not an NBT file')
  let p = 3 + b.readUInt16BE(1)
  for (const want of names) {
    for (;;) {
      const t = b[p++]; if (t === 0) return null
      const len = b.readUInt16BE(p), name = b.toString('utf8', p + 2, p + 2 + len); p += 2 + len
      if (name === want && t === 10) break
      p = skip(b, p, t)
    }
  }
  return [p, skip(b, p, 10)]
}
// level.dat (gzipped) → gzipped playerdata file with the singleplayer host's player, or null if the world has none.
function playerFromLevel(levelDat) {
  const b = zlib.gunzipSync(levelDat), r = find(b, ['Data', 'Player'])
  return r && zlib.gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), b.subarray(r[0], r[1])]))
}

module.exports = { skip, find, playerFromLevel }
