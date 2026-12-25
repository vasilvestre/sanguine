// Canvas 2D painter for `ui.engine.TriInst` frames (64 bytes each) from the `ui.web` host.
// The stock ui.web render.js never reads `frame.tris`; `web/build.sh` patches render.js to call
// this painter between each band's quads and text runs on the 2D canvas it already composes on.
//
// Per-vertex inks are premultiplied linear RGBA f16x4. Canvas 2D wants straight sRGB, so a
// triangle is filled with the average of its three vertex colours (the room mesh is flat-shaded
// per triangle; gradients, if any, flatten to their average — a deliberate demo limit).

const TRI_STRIDE = 64
const CLIP_STRIDE = 32
const FLAG_OVERLAY = 4
const BAND_SHIFT = 8
const NO_CLIP = 0xffffffff

function decodeHalf(word) {
  const sign = word & 0x8000 ? -1 : 1
  const exponent = (word >> 10) & 0x1f
  const frac = word & 0x03ff
  if (exponent === 0x1f) return frac ? NaN : sign * Infinity
  if (exponent === 0) return sign * frac * 2 ** -24
  return sign * (1024 + frac) * 2 ** (exponent - 25)
}

function linearToSrgbByte(c) {
  if (!(c > 0)) return 0
  if (c >= 1) return 255
  const s = c < 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, Math.round(255 * s)))
}

function finiteNonNeg(v) {
  return Number.isFinite(v) && v > 0 ? v : 0
}

// Premultiplied linear f16x4 inks repeat across adjacent flat-shaded triangles; cache their
// Canvas "rgba(...)" string by the two 32-bit halves so the f16 decode + sRGB pow runs once.
const flatColorCache = new Map()
function flatColorStyle(lo, hi) {
  let inner = flatColorCache.get(lo)
  if (inner === undefined) {
    inner = new Map()
    flatColorCache.set(lo, inner)
  }
  let style = inner.get(hi)
  if (style !== undefined) return style
  const r = decodeHalf(lo & 0xffff)
  const g = decodeHalf((lo >>> 16) & 0xffff)
  const b = decodeHalf(hi & 0xffff)
  const a = decodeHalf((hi >>> 16) & 0xffff)
  if (!(a > 0.0005) || !Number.isFinite(a)) {
    style = null
  } else {
    const inv = 1 / a
    style = `rgba(${linearToSrgbByte(Math.min(1, Math.max(0, r * inv)))},${linearToSrgbByte(Math.min(1, Math.max(0, g * inv)))},${linearToSrgbByte(Math.min(1, Math.max(0, b * inv)))},${Math.min(1, a)})`
  }
  inner.set(hi, style)
  return style
}

function validClipCount(frame) {
  const clips = frame?.clips
  const raw = frame?.clipCount
  if (!ArrayBuffer.isView(clips) || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(Math.floor(raw), Math.floor(clips.byteLength / CLIP_STRIDE))
}

function validTriCount(frame) {
  const tris = frame?.tris
  const raw = frame?.triCount
  if (!ArrayBuffer.isView(tris) || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(Math.floor(raw), Math.floor(tris.byteLength / TRI_STRIDE))
}

// Mirrors `readClipSlot` / `instClipOk`: NO_CLIP means unclipped; a slot past the table drops
// the triangle; an all-zero rect leaves it unclipped; an empty rect hides it.
function clipInfo(frame, slot, clipCount) {
  if (slot === NO_CLIP) return { skip: false, clip: null }
  if (!(slot < clipCount)) return { skip: true, clip: null }
  const base = slot * CLIP_STRIDE
  const data = new DataView(frame.clips.buffer, frame.clips.byteOffset + base, CLIP_STRIDE)
  const x = data.getFloat32(0, true)
  const y = data.getFloat32(4, true)
  const w = data.getFloat32(8, true)
  const h = data.getFloat32(12, true)
  if (x === 0 && y === 0 && w === 0 && h === 0) return { skip: false, clip: null }
  const cw = finiteNonNeg(w)
  const ch = finiteNonNeg(h)
  if (!Number.isFinite(x) || !Number.isFinite(y) || cw === 0 || ch === 0) return { skip: true, clip: null }
  const r0 = finiteNonNeg(data.getFloat32(16, true))
  const r1 = finiteNonNeg(data.getFloat32(20, true))
  const r2 = finiteNonNeg(data.getFloat32(24, true))
  const r3 = finiteNonNeg(data.getFloat32(28, true))
  const radii = r0 || r1 || r2 || r3 ? [r0, r1, r2, r3] : null
  return { skip: false, clip: { x, y, w: cw, h: ch, radii } }
}

function applyClip(ctx, c) {
  ctx.beginPath()
  if (c.radii) ctx.roundRect(c.x, c.y, c.w, c.h, c.radii)
  else ctx.rect(c.x, c.y, c.w, c.h)
  ctx.clip()
}

// Used by render.js to force its band-interleaved path whenever triangles are present.
export function hasTris2d(frame, wantOverlay) {
  const count = validTriCount(frame)
  if (!count) return false
  const data = new DataView(frame.tris.buffer, frame.tris.byteOffset, count * TRI_STRIDE)
  for (let i = 0; i < count; i++) {
    const flags = data.getUint32(i * TRI_STRIDE + 52, true)
    if (((flags & FLAG_OVERLAY) !== 0) === !!wantOverlay) return true
  }
  return false
}

// Highest draw band present among the matching layer's triangles (0 when none).
export function maxTriBand2d(frame, wantOverlay) {
  const count = validTriCount(frame)
  if (!count) return 0
  const data = new DataView(frame.tris.buffer, frame.tris.byteOffset, count * TRI_STRIDE)
  let top = 0
  for (let i = 0; i < count; i++) {
    const flags = data.getUint32(i * TRI_STRIDE + 52, true)
    if (((flags & FLAG_OVERLAY) !== 0) !== !!wantOverlay) continue
    const b = (flags >>> BAND_SHIFT) & 0xff
    if (b > top) top = b
  }
  return top
}

// Draws one band (or every band when `band` is -1) of base and/or overlay triangles.
// Callers already own `ctx`'s scaling and clearing; this saves and restores ctx state.
export function drawTris2d(ctx, frame, width, height, scale, layer = 'all', clear = false, band = -1) {
  const count = validTriCount(frame)
  const wantBand = band === undefined || band === null || band < 0 ? -1 : Number.isInteger(band) && band <= 255 ? band : -2
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0
  let drawn = 0
  ctx.save()
  try {
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    if (clear) ctx.clearRect(0, 0, width, height)
    if (!count || wantBand === -2) return 0
    const data = new DataView(frame.tris.buffer, frame.tris.byteOffset, count * TRI_STRIDE)
    const clipCount = validClipCount(frame)
    const clipCache = []
    const passes = layer === 'base' ? [false] : layer === 'overlay' ? [true] : [false, true]
    let activeClip = -2
    let clipped = false
    let pendingStyle = null
    const flushPath = () => {
      if (pendingStyle !== null) {
        ctx.fill()
        pendingStyle = null
      }
    }
    const restoreClip = () => {
      flushPath()
      if (clipped) {
        ctx.restore()
        clipped = false
      }
    }
    for (const wantOverlay of passes) {
      activeClip = -2
      for (let i = 0; i < count; i++) {
        const p = i * TRI_STRIDE
        const flags = data.getUint32(p + 52, true)
        if (((flags & FLAG_OVERLAY) !== 0) !== wantOverlay) continue
        if (wantBand >= 0 && ((flags >>> BAND_SHIFT) & 0xff) !== wantBand) continue
        const slot = data.getUint32(p + 48, true)
        let ci = clipCache[slot]
        if (ci === undefined) ci = clipCache[slot] = clipInfo(frame, slot, clipCount)
        if (ci.skip) continue
        const clipKey = ci.clip ? slot : -1
        if (clipKey !== activeClip) {
          restoreClip()
          if (ci.clip) {
            ctx.save()
            ctx.setTransform(scale, 0, 0, scale, 0, 0)
            applyClip(ctx, ci.clip)
            clipped = true
          }
          activeClip = clipKey
        }
        const ax = data.getFloat32(p, true)
        const ay = data.getFloat32(p + 4, true)
        const bx = data.getFloat32(p + 8, true)
        const by = data.getFloat32(p + 12, true)
        const cx = data.getFloat32(p + 16, true)
        const cy = data.getFloat32(p + 20, true)
        if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)
            || !Number.isFinite(cx) || !Number.isFinite(cy)) continue
        const loA = data.getUint32(p + 24, true)
        const hiA = data.getUint32(p + 28, true)
        const loB = data.getUint32(p + 32, true)
        const hiB = data.getUint32(p + 36, true)
        const loC = data.getUint32(p + 40, true)
        const hiC = data.getUint32(p + 44, true)
        let style
        if (loA === loB && hiA === hiB && loA === loC && hiA === hiC) {
          style = flatColorStyle(loA, hiA)
          if (style === null) continue
        } else {
          const ar = decodeHalf(loA & 0xffff)
          const ag = decodeHalf((loA >>> 16) & 0xffff)
          const ab = decodeHalf(hiA & 0xffff)
          const aa = decodeHalf((hiA >>> 16) & 0xffff)
          const br = decodeHalf(loB & 0xffff)
          const bg = decodeHalf((loB >>> 16) & 0xffff)
          const bb = decodeHalf(hiB & 0xffff)
          const ba = decodeHalf((hiB >>> 16) & 0xffff)
          const cr = decodeHalf(loC & 0xffff)
          const cg = decodeHalf((loC >>> 16) & 0xffff)
          const cb = decodeHalf(hiC & 0xffff)
          const ca = decodeHalf((hiC >>> 16) & 0xffff)
          const alpha = (aa + ba + ca) / 3
          if (!(alpha > 0.0005) || !Number.isFinite(alpha)) continue
          const inv = 1 / (3 * alpha)
          const r = Math.min(1, Math.max(0, (ar + br + cr) * inv))
          const g = Math.min(1, Math.max(0, (ag + bg + cg) * inv))
          const b = Math.min(1, Math.max(0, (ab + bb + cb) * inv))
          style = `rgba(${linearToSrgbByte(r)},${linearToSrgbByte(g)},${linearToSrgbByte(b)},${Math.min(1, alpha)})`
        }
        if (style !== pendingStyle) {
          flushPath()
          ctx.beginPath()
          ctx.fillStyle = style
          pendingStyle = style
        }
        ctx.moveTo(ax, ay)
        ctx.lineTo(bx, by)
        ctx.lineTo(cx, cy)
        ctx.closePath()
        drawn++
      }
      restoreClip()
    }
    flushPath()
    restoreClip()
    return drawn
  } finally {
    ctx.restore()
    recordStats(frame, drawn, (typeof performance !== 'undefined' ? performance.now() : 0) - t0)
  }
}

function recordStats(frame, drawn, ms) {
  if (typeof globalThis === 'undefined') return
  if (globalThis.__workOsTriFrame !== frame) {
    globalThis.__workOsTriFrame = frame
    const id = (globalThis.__workOsTriFrameId || 0) + 1
    globalThis.__workOsTriFrameId = id
    globalThis.__workOsTriStats = { frame: id, triangles: 0, ms: 0 }
  }
  const st = globalThis.__workOsTriStats
  st.triangles += drawn
  st.ms += ms
  if (!st.scheduled) {
    st.scheduled = true
    queueMicrotask(() => {
      if (globalThis.__workOsTriLogged !== st.triangles) {
        globalThis.__workOsTriLogged = st.triangles
        console.log(`[work-os web] ${st.triangles} triangles, 2D draw ${st.ms.toFixed(2)} ms`)
      }
    })
  }
}
