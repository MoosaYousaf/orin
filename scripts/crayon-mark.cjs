// The Orchestaff mark: a hand-drawn crayon "OS". scripts/render-icons.cjs runs draw() in a page to make the app icon and
// renderer/mark.png. plain() gives the same letters as smooth lines for sizes where crayon grain would blur.
// Points are on a 238 x 238 tile. The seed fixes the drawing: a new seed gives a different icon.
const O = Array.from({ length: 16 }, (_, i) => { const a = -1.15 - i * .465; return [80 + 39 * Math.cos(a), 120 + 61 * Math.sin(a)]; });
const S = [[197,82],[190,63],[172,55],[152,64],[145,84],[156,103],[178,117],[197,136],[199,160],[182,178],[158,178],[139,158]];
const MARK = { seed: 27, strokes: [{ pts: O, w: 8, passes: 4, wob: 2.2, spread: .24 }, { pts: S, w: 8.5, passes: 4, wob: 2.2, spread: .2 }] };
const VIEW = [33, 30, 180, 180];
const SLATE = '#282a36';
function plain(pts) {
  const at = i => pts[Math.max(0, Math.min(pts.length - 1, i))], n = v => +v.toFixed(1);
  return `M${pts[0].map(n)}` + pts.slice(1).map((d, i) => { const a = at(i - 1), b = at(i), e = at(i + 2); return `C${[b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, ...d].map(n)}`; }).join('');
}
const plainMark = () => `<ellipse cx="80" cy="120" rx="39" ry="61"/><path d="${plain(S)}"/>`;
function rng(a) { return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const wave = r => { const p = [1, 2.3, 4.1].map(f => [f, r() * 6.28, 1 / f]); return t => p.reduce((s, [f, a, m]) => s + Math.sin(t * f * 6.28 + a) * m, 0) / 1.6; };
function curve(pts) {
  const out = [], P = i => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < 14; j++) { const t = j / 14, [a, b, c, d] = [P(i - 1), P(i), P(i + 1), P(i + 2)];
    out.push([0, 1].map(k => .5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3))); }
  return out;
}
function noise(r) { const g = Float32Array.from({ length: 65536 }, r); return (x, y) => { const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, q = (a, b) => g[(b & 255) * 256 + (a & 255)]; return (q(i, j) * (1 - u) + q(i + 1, j) * u) * (1 - v) + (q(i, j + 1) * (1 - u) + q(i + 1, j + 1) * u) * v; }; }
// Wax fibers give a pressure map. The paper grain then decides where the wax sticks.
function draw(canvas, size, opt, { tile = true, pad = 0 } = {}) {
  canvas.width = canvas.height = size;
  const r = rng(opt.seed), k = (size - 2 * pad) / 238, off = document.createElement('canvas'); off.width = off.height = size;
  const c = off.getContext('2d', { willReadFrequently: true }); c.globalCompositeOperation = 'lighter'; c.lineCap = 'butt';
  for (const s of opt.strokes) for (let p = 0; p < s.passes; p++) {
    const line = curve(s.pts), n = line.length, wx = wave(r), wy = wave(r), press = wave(r), fibers = Math.round(s.w * 1.5), z = s.spread, sx = 1 + (r() - .5) * z, sy = 1 + (r() - .5) * z * .7, dx = (r() - .5) * z * 40, dy = (r() - .5) * z * 40, mx = s.pts.reduce((a, q) => a + q[0], 0) / s.pts.length, my = s.pts.reduce((a, q) => a + q[1], 0) / s.pts.length;
    for (let f = 0; f < fibers; f++) {
      const o = ((f + r()) / fibers - .5) * s.w, edge = 1 - Math.abs(o / s.w * 2) ** 3 * .55, tone = (r() < .16 ? .12 : .34 + r() * .5) * edge, dry = wave(r), a0 = Math.floor(r() * 7), a1 = n - 1 - Math.floor(r() * 7);
      for (let i = a0; i < a1; i++) {
        const q = [i, i + 1].map(m => { const a = line[Math.max(0, m - 1)], b = line[Math.min(n - 1, m + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = m / n; return [mx + (line[m][0] - mx) * sx + dx + wx(t) * s.wob - (b[1] - a[1]) / l * o, my + (line[m][1] - my) * sy + dy + wy(t) * s.wob + (b[0] - a[0]) / l * o]; });
        c.strokeStyle = `rgba(255,255,255,${Math.max(0, tone * (.8 + .2 * press(i / n) + .34 * dry(i / n * 3)))})`; c.lineWidth = k * .85;
        c.beginPath(); c.moveTo(pad + q[0][0] * k, pad + q[0][1] * k); c.lineTo(pad + q[1][0] * k, pad + q[1][1] * k); c.stroke();
      }
    }
  }
  const map = c.getImageData(0, 0, size, size), d = map.data, g = noise(r);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, u = x / k, v = y / k, h = .82 * (1 - Math.exp(-d[i + 3] / 255 * 2.1));
    const grain = .5 + 1.9 * (.45 * g(u * 1.2, v * 1.2) + .4 * g(u * 2.4 + 40, v * 2.4) + .15 * g(u * .4, v * .4 + 90) - .5);
    const t = Math.max(0, Math.min(1, (h * 1.15 - grain * .8) / .22 + .15)), ink = h < .03 ? 0 : t * t * (3 - 2 * t);
    d[i] = 246; d[i + 1] = 246; d[i + 2] = 243; d[i + 3] = 255 * ink * .97;
  }
  c.putImageData(map, 0, 0);
  const x = canvas.getContext('2d');
  if (tile) {
    const w = size - 2 * pad; x.save(); x.beginPath(); x.roundRect(pad, pad, w, w, w * .225); if (pad) { x.shadowColor = 'rgba(0,0,0,.35)'; x.shadowBlur = pad * .28; x.shadowOffsetY = pad * .1; }
    x.fillStyle = SLATE; x.fill(); x.restore();
    const im = x.getImageData(0, 0, size, size), e = im.data;
    for (let i = 0; i < e.length; i += 4) if (e[i + 3] === 255) { const q = i / 4, n = (g((q % size) / k * 2.2, Math.floor(q / size) / k * 2.2 + 17) - .5) * 7; e[i] += n; e[i + 1] += n; e[i + 2] += n; }
    x.putImageData(im, 0, 0);
  }
  x.drawImage(off, 0, 0);
}
if (typeof module === 'object') module.exports = { plainMark, SLATE };
