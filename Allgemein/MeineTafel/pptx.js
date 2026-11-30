'use strict';
/* PowerPoint laden: jede Folie wird eine Tafelseite (als Bild), darauf kann man schreiben.
   Windows-App mit installiertem PowerPoint: PowerPoint selbst wandelt die Folien um (originalgetreu).
   Sonst (Internet-Version): vereinfachter eigener Leser – Texte, Bilder, einfache Formen und Tabellen.
   Die Datei bleibt auf dem Gerät. Nutzt Globals aus index.html: $, W, S, uid, toast, mkPage, setPage */
(() => {
const MAX = 60;

/* ---------- Zip lesen (nur was eine .pptx braucht) ---------- */
async function zip(buf) {
  const v = new DataView(buf), u = new Uint8Array(buf);
  let e = u.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Das ist keine .pptx-Datei');
  let p = v.getUint32(e + 16, true);
  const n = v.getUint16(e + 10, true), files = new Map(), dec = new TextDecoder();
  for (let i = 0; i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    files.set(dec.decode(u.subarray(p + 46, p + 46 + nl)), { method, size, off });
    p += 46 + nl + el + cl;
  }
  let gesamt = 0;
  const bytes = async name => {
    const f = files.get(name); if (!f) return null;
    const start = f.off + 30 + v.getUint16(f.off + 26, true) + v.getUint16(f.off + 28, true), raw = u.subarray(start, start + f.size);
    const out = f.method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    if ((gesamt += out.length) > 600e6) throw new Error('Die Datei ist zu groß');
    return out;
  };
  return { has: n => files.has(n), bytes, xml: async name => { const b = await bytes(name); return b ? new DOMParser().parseFromString(dec.decode(b), 'application/xml') : null } };
}

/* ---------- XML-Helfer (ohne Namensraum-Vorsilben) ---------- */
const kids = (el, name) => el ? [...el.children].filter(c => !name || c.localName === name) : [];
const kid = (el, ...path) => path.reduce((e, n) => e ? kids(e, n)[0] || null : null, el);
const all = (el, name) => el ? [...el.getElementsByTagNameNS('*', name)] : [];
const att = (el, n, d = null) => el && el.hasAttribute(n) ? el.getAttribute(n) : d;
const rid = (el, n) => el ? el.getAttribute('r:' + n) : null;

async function rels(z, part) {
  const i = part.lastIndexOf('/'), dir = part.slice(0, i), x = await z.xml(dir + '/_rels/' + part.slice(i + 1) + '.rels'), m = {};
  for (const r of all(x, 'Relationship')) {
    if (att(r, 'TargetMode') === 'External') continue;
    const t = att(r, 'Target'), seg = (t.startsWith('/') ? t.slice(1) : dir + '/' + t).split('/'), out = [];
    seg.forEach(s => { if (s === '..') out.pop(); else if (s !== '.') out.push(s) });
    m[att(r, 'Id')] = { path: out.join('/'), type: att(r, 'Type', '').split('/').pop() };
  }
  return m;
}
const relOf = (m, type) => Object.values(m).find(r => r.type === type);

/* ---------- Farben ---------- */
const PRESET = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00' };
function color(el, theme) {   // el: Element, das eine Farbangabe als Kind enthält (z. B. solidFill)
  const c = kids(el).find(x => /Clr$/.test(x.localName)); if (!c) return null;
  let hex = null;
  if (c.localName === 'srgbClr') hex = '#' + att(c, 'val');
  else if (c.localName === 'sysClr') hex = '#' + att(c, 'lastClr', '000000');
  else if (c.localName === 'prstClr') hex = PRESET[att(c, 'val')] || '#000000';
  else if (c.localName === 'schemeClr') { const k = att(c, 'val'); hex = theme[{ bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }[k] || k] || null }
  if (!hex) return null;
  let rgb = [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16));
  const pct = n => { const m = kid(c, n); return m ? +att(m, 'val') / 1e5 : null };
  const mod = pct('lumMod'), off = pct('lumOff'), tint = pct('tint'), shade = pct('shade'), alpha = pct('alpha');
  if (mod != null) rgb = rgb.map(x => x * mod); if (off != null) rgb = rgb.map(x => x + 255 * off);
  if (tint != null) rgb = rgb.map(x => x * tint + 255 * (1 - tint)); if (shade != null) rgb = rgb.map(x => x * shade);
  return `rgba(${rgb.map(x => Math.round(Math.max(0, Math.min(255, x))))},${alpha == null ? 1 : alpha})`;
}

/* ---------- Eigener Folienleser ---------- */
async function renderOwn(buf, status) {
  const z = await zip(buf), pres = await z.xml('ppt/presentation.xml');
  if (!pres) throw new Error('Keine Präsentation gefunden (alte .ppt-Dateien bitte als .pptx speichern)');
  const prels = await rels(z, 'ppt/presentation.xml'), sz = all(pres, 'sldSz')[0];
  const cx = +att(sz, 'cx', 12192000), cy = +att(sz, 'cy', 6858000), CW = 1920, CH = Math.round(CW * cy / cx), k = CW / cx, PT = 12700 * k;
  const ids = all(pres, 'sldId').map(e => prels[rid(e, 'id')]).filter(Boolean);
  const cache = new Map(), part = async p => { if (!p) return null; if (!cache.has(p)) cache.set(p, { x: await z.xml(p), r: await rels(z, p) }); return cache.get(p) };
  const bild = new Map();
  const image = async p => {
    if (!bild.has(p)) bild.set(p, (async () => {
      const b = await z.bytes(p), ext = p.split('.').pop().toLowerCase(), type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp' }[ext];
      if (!b || !type) return null;
      const url = URL.createObjectURL(new Blob([b], { type }));
      return await new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url });
    })());
    return bild.get(p);
  };
  const out = [];
  for (let i = 0; i < Math.min(ids.length, MAX); i++) {
    status(i + 1, Math.min(ids.length, MAX));
    const slide = await part(ids[i].path), layoutRel = relOf(slide.r, 'slideLayout'), layout = layoutRel && await part(layoutRel.path);
    const masterRel = layout && relOf(layout.r, 'slideMaster'), master = masterRel && await part(masterRel.path);
    const themeRel = master && relOf(master.r, 'theme'), tx = themeRel && await z.xml(themeRel.path), theme = {};
    kids(all(tx, 'clrScheme')[0]).forEach(c => { const v = c.firstElementChild; if (v) theme[c.localName] = '#' + (att(v, 'lastClr') || att(v, 'val')) });
    const c = document.createElement('canvas'); c.width = CW; c.height = CH;
    const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, CW, CH);

    // Hintergrund: Folie, sonst Layout, sonst Master
    for (const src of [slide, layout, master]) {
      const bg = src && all(src.x, 'bg')[0]; if (!bg) continue;
      const pr = kid(bg, 'bgPr'), blip = pr && all(pr, 'blip')[0], grad = pr && kid(pr, 'gradFill');
      if (blip) { const r = src.r[rid(blip, 'embed')], im = r && await image(r.path); if (im) g.drawImage(im, 0, 0, CW, CH) }
      else { const col = pr ? color(grad ? all(grad, 'gs')[0] : kid(pr, 'solidFill'), theme) : color(kid(bg, 'bgRef'), theme); if (col) { g.fillStyle = col; g.fillRect(0, 0, CW, CH) } }
      break;
    }
    const styles = master && all(master.x, 'txStyles')[0];
    const phOf = sp => { const ph = all(kid(sp, 'nvSpPr') || kid(sp, 'nvPicPr') || kid(sp, 'nvGraphicFramePr'), 'ph')[0]; return ph ? { type: att(ph, 'type', 'body'), idx: att(ph, 'idx') } : null };
    const findPh = (src, ph) => src && ph && all(src.x, 'sp').find(sp => { const q = phOf(sp); if (!q) return false; return ph.idx != null && q.idx != null ? q.idx === ph.idx : q.type === ph.type || (ph.type === 'ctrTitle' && q.type === 'title') });
    const box = (xfrm, tf) => {
      const off = kid(xfrm, 'off'), ext = kid(xfrm, 'ext'); if (!off || !ext) return null;
      const x = +att(off, 'x') * tf.sx + tf.dx, y = +att(off, 'y') * tf.sy + tf.dy, w = +att(ext, 'cx') * tf.sx, h = +att(ext, 'cy') * tf.sy;
      return { x: x * k, y: y * k, w: w * k, h: h * k, rot: +att(xfrm, 'rot', 0) / 60000, fh: att(xfrm, 'flipH') === '1', fv: att(xfrm, 'flipV') === '1' };
    };
    const place = (b, fn) => { g.save(); g.translate(b.x + b.w / 2, b.y + b.h / 2); g.rotate(b.rot * Math.PI / 180); g.translate(-b.w / 2, -b.h / 2); fn(); g.restore() };
    const path = (geo, w, h) => {
      g.beginPath();
      if (geo === 'ellipse') g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 7);
      else if (geo === 'roundRect') g.roundRect(0, 0, w, h, Math.min(w, h) * .16);
      else if (geo === 'triangle') { g.moveTo(w / 2, 0); g.lineTo(w, h); g.lineTo(0, h); g.closePath() }
      else if (geo === 'rightArrow') { g.moveTo(0, h * .25); g.lineTo(w * .65, h * .25); g.lineTo(w * .65, 0); g.lineTo(w, h / 2); g.lineTo(w * .65, h); g.lineTo(w * .65, h * .75); g.lineTo(0, h * .75); g.closePath() }
      else g.rect(0, 0, w, h);
    };
    const line = (spPr, style) => {
      const ln = kid(spPr, 'ln');
      if (ln && kid(ln, 'noFill')) return null;
      const col = (ln && color(kid(ln, 'solidFill'), theme)) || color(kid(style, 'lnRef'), theme);
      return col && (ln || +att(kid(style, 'lnRef'), 'idx', 0) > 0) ? { col, w: Math.max(1, (+att(ln, 'w', 9525)) * k) } : null;
    };
    // Text eines Rahmens: Absätze mit Läufen, umbrechen, bei Überlänge verkleinern
    const text = (body, b, ph, chain, defCol, stilFarbe) => {   // stilFarbe: Formstil gibt die Schriftfarbe vor
      const bp = kid(body, 'bodyPr'), ins = (n, d) => +att(bp, n, d) * k;
      const L = ins('lIns', 91440), R = ins('rIns', 91440), T = ins('tIns', 45720), B = ins('bIns', 45720), anchor = att(bp, 'anchor') || chain.map(s => att(kid(s, 'txBody', 'bodyPr'), 'anchor')).find(Boolean) || (ph && ph.type === 'ctrTitle' ? 'b' : 't');
      const isTitle = ph && /title/i.test(ph.type), isBody = ph && /body|obj/.test(ph.type) && !isTitle;
      const lvlPr = lvl => [...chain.map(s => kid(s, 'txBody', 'lstStyle', 'lvl' + (lvl + 1) + 'pPr')), kid(styles, isTitle ? 'titleStyle' : ph ? 'bodyStyle' : 'otherStyle', 'lvl' + (lvl + 1) + 'pPr')].filter(Boolean);
      const layoutText = scale => {
        const lines = []; let num = 0;
        for (const p of kids(body, 'p')) {
          const pPr = kid(p, 'pPr'), lvl = +att(pPr, 'lvl', 0), inh = lvlPr(lvl), prs = [pPr, ...inh].filter(Boolean);
          const first = n => { for (const s of prs) { const v = att(s, n); if (v != null) return v } return null };
          const algn = first('algn') || (ph && ph.type === 'ctrTitle' ? 'ctr' : 'l');
          const defR = inh.map(s => kid(s, 'defRPr')).filter(Boolean);
          const runs = [];
          for (const r of p.children) {
            if (r.localName === 'br') { runs.push({ br: true }); continue }
            if (r.localName !== 'r' && r.localName !== 'fld') continue;
            const rp = kid(r, 'rPr'), t = kid(r, 't'); if (!t) continue;
            const src = [rp, ...defR].filter(Boolean), get = n => { for (const s of src) { const v = att(s, n); if (v != null) return v } return null };
            const size = (+get('sz') || (isTitle ? 4400 : 1800)) / 100 * PT * scale;
            const col = (stilFarbe ? [rp].filter(Boolean) : src).map(s => color(kid(s, 'solidFill'), theme)).find(Boolean) || defCol;
            runs.push({ t: t.textContent, size, col, font: `${get('i') === '1' ? 'italic ' : ''}${get('b') === '1' ? 'bold ' : ''}${size}px ABeeZee,sans-serif`, u: get('u') && get('u') !== 'none' });
          }
          const size = (runs.find(r => r.size) || {}).size || (+att(kid(p, 'endParaRPr'), 'sz', 1800)) / 100 * PT * scale;
          const noBu = prs.some(s => kid(s, 'buNone')), buCh = prs.map(s => kid(s, 'buChar')).find(Boolean), buNum = prs.map(s => kid(s, 'buAutoNum')).find(Boolean);
          let bullet = '';
          if (!noBu && runs.length && (buCh || buNum || isBody)) bullet = buNum ? ++num + '.' : (buCh && !/[-]/.test(att(buCh, 'char'))) ? att(buCh, 'char') : '•';
          const indent = lvl * 36 * PT * scale + (bullet ? 24 * PT * scale * (size / (28 * PT * scale) || 1) : 0), avail = b.w - L - R - indent;
          let cur = { seg: [], w: 0, h: size, algn, indent, bullet, col: (runs[0] || {}).col || defCol, bsize: size };
          const push = () => { lines.push(cur); cur = { seg: [], w: 0, h: size, algn, indent, bullet: '', col: cur.col, bsize: size } };
          for (const r of runs) {
            if (r.br) { push(); continue }
            g.font = r.font;
            for (const word of r.t.split(/(\s+)/)) {
              if (!word) continue;
              let w = g.measureText(word).width;
              if (cur.w + w > avail && cur.seg.length && word.trim()) push();
              if (!cur.seg.length && !word.trim()) continue;
              cur.seg.push({ ...r, t: word, w }); cur.w += w; cur.h = Math.max(cur.h, r.size);
            }
          }
          push();
        }
        return { lines, h: lines.reduce((s, l) => s + l.h * 1.18, 0) };
      };
      let sc = 1, lay = layoutText(sc);
      while (lay.h > b.h - T - B + 4 && sc > .45) { sc -= .08; lay = layoutText(sc) }
      let y = anchor === 'ctr' ? (b.h - lay.h) / 2 : anchor === 'b' ? b.h - B - lay.h : T;
      g.textBaseline = 'alphabetic'; g.textAlign = 'left';
      for (const l of lay.lines) {
        const base = y + l.h * .92;
        let x = l.algn === 'ctr' ? (b.w - l.w - l.indent) / 2 + l.indent : l.algn === 'r' ? b.w - R - l.w : L + l.indent;
        if (l.bullet && l.seg.length) { g.font = `${l.bsize * .9}px ABeeZee,sans-serif`; g.fillStyle = l.col; g.fillText(l.bullet, x - g.measureText(l.bullet).width - l.bsize * .3, base) }
        for (const s of l.seg) { g.font = s.font; g.fillStyle = s.col; g.fillText(s.t, x, base); if (s.u) g.fillRect(x, base + s.size * .1, s.w, Math.max(1, s.size * .06)); x += s.w }
        y += l.h * 1.18;
      }
    };

    const draw = async (tree, src, tf, own) => {
      for (const el of kids(tree)) {
        const kind = el.localName;
        if (kind === 'grpSp') {
          const x = kid(el, 'grpSpPr', 'xfrm'), o = kid(x, 'off'), e = kid(x, 'ext'), co = kid(x, 'chOff'), ce = kid(x, 'chExt');
          let n = tf;
          if (o && e && co && ce) {
            const sx = +att(e, 'cx') / (+att(ce, 'cx') || 1), sy = +att(e, 'cy') / (+att(ce, 'cy') || 1);
            n = { sx: tf.sx * sx, sy: tf.sy * sy, dx: tf.dx + tf.sx * (+att(o, 'x') - sx * +att(co, 'x')), dy: tf.dy + tf.sy * (+att(o, 'y') - sy * +att(co, 'y')) };
          }
          await draw(el, src, n, own); continue;
        }
        if (kind === 'AlternateContent') { const f = kid(el, 'Fallback') || kid(el, 'Choice'); if (f) await draw(f, src, tf, own); continue }
        if (!['sp', 'pic', 'cxnSp', 'graphicFrame'].includes(kind)) continue;
        const ph = phOf(el);
        if (!own && ph) continue;   // Platzhalter aus Layout/Master nicht zeichnen
        const inL = own ? findPh(layout, ph) : null, inM = own ? findPh(master, ph) : null, chain = [el, inL, inM].filter(Boolean);
        const xfrm = kind === 'graphicFrame' ? kid(el, 'xfrm') : chain.map(s => kid(s, 'spPr', 'xfrm')).find(Boolean);
        const b = xfrm && box(xfrm, tf); if (!b) continue;
        const spPr = kid(el, 'spPr'), style = kid(el, 'style');
        if (kind === 'pic') {
          const blip = all(el, 'blip')[0], r = blip && src.r[rid(blip, 'embed')], im = r && await image(r.path);
          const crop = all(el, 'srcRect')[0], cr = n => +att(crop, n, 0) / 1e5;
          place(b, () => {
            if (!im) { g.strokeStyle = '#9ca3af'; g.strokeRect(0, 0, b.w, b.h); g.fillStyle = '#6b7280'; g.font = `${Math.min(28, b.h / 3)}px ABeeZee,sans-serif`; g.fillText('Bild/Video nicht darstellbar', 8, b.h / 2); return }
            if (b.fh || b.fv) { g.translate(b.fh ? b.w : 0, b.fv ? b.h : 0); g.scale(b.fh ? -1 : 1, b.fv ? -1 : 1) }
            const sx = im.width * cr('l'), sy = im.height * cr('t');
            g.drawImage(im, sx, sy, Math.max(1, im.width * (1 - cr('l') - cr('r'))), Math.max(1, im.height * (1 - cr('t') - cr('b'))), 0, 0, b.w, b.h);
          });
        } else if (kind === 'graphicFrame') {
          const tbl = all(el, 'tbl')[0];
          if (!tbl) { place(b, () => { g.strokeStyle = '#9ca3af'; g.strokeRect(0, 0, b.w, b.h); g.fillStyle = '#6b7280'; g.font = '28px ABeeZee,sans-serif'; g.fillText('Diagramm nicht darstellbar', 12, 40) }); continue }
          const cols = kids(kid(tbl, 'tblGrid'), 'gridCol').map(c => +att(c, 'w') * tf.sx * k);
          let y = b.y;
          kids(tbl, 'tr').forEach((tr, ri) => {
            const h = +att(tr, 'h') * tf.sy * k; let x = b.x;
            kids(tr, 'tc').forEach((tc, ci) => {
              const span = +att(tc, 'gridSpan', 1), w = cols.slice(ci, ci + span).reduce((a, c) => a + c, 0);
              if (att(tc, 'hMerge') !== '1' && att(tc, 'vMerge') !== '1') {
                g.fillStyle = color(kid(tc, 'tcPr', 'solidFill'), theme) || (ri === 0 ? '#dbe4f5' : '#ffffff'); g.fillRect(x, y, w, h);
                g.strokeStyle = '#8a93a6'; g.lineWidth = 2; g.strokeRect(x, y, w, h);
                const body = kid(tc, 'txBody'); if (body) { g.save(); g.translate(x, y); text(body, { w, h }, null, [], theme.dk1 || '#000'); g.restore() }
              }
              x += cols[ci] || 0;
            });
            y += h;
          });
        } else {
          const geo = att(kid(spPr, 'prstGeom'), 'prst', 'rect'), isLine = kind === 'cxnSp' || geo === 'line' || /Connector/.test(geo);
          let fill = null;
          if (!kid(spPr, 'noFill') && !isLine) {
            const grad = kid(spPr, 'gradFill');
            fill = color(kid(spPr, 'solidFill'), theme) || (grad && color(all(grad, 'gs')[0], theme)) || (style && +att(kid(style, 'fillRef'), 'idx', 0) > 0 ? color(kid(style, 'fillRef'), theme) : null);
          }
          const ln = line(spPr, style);
          place(b, () => {
            if (isLine) { if (ln) { g.strokeStyle = ln.col; g.lineWidth = ln.w; g.beginPath(); g.moveTo(b.fh ? b.w : 0, b.fv ? b.h : 0); g.lineTo(b.fh ? 0 : b.w, b.fv ? 0 : b.h); g.stroke() } return }
            if (fill) { path(geo, b.w, b.h); g.fillStyle = fill; g.fill() }
            if (ln) { path(geo, b.w, b.h); g.strokeStyle = ln.col; g.lineWidth = ln.w; g.stroke() }
          });
          const body = kid(el, 'txBody');
          if (body && all(body, 't').length) { const sc = color(kid(style, 'fontRef'), theme); place(b, () => text(body, b, ph, chain.slice(1), sc || theme.dk1 || '#000000', !!sc)) }
        }
      }
    };
    const one = { sx: 1, sy: 1, dx: 0, dy: 0 };
    const zeigtMaster = att(slide.x.documentElement, 'showMasterSp') !== '0';
    if (zeigtMaster && master) await draw(all(master.x, 'spTree')[0], master, one, false);
    if (zeigtMaster && layout) await draw(all(layout.x, 'spTree')[0], layout, one, false);
    await draw(all(slide.x, 'spTree')[0], slide, one, true);
    out.push(c.toDataURL('image/jpeg', .9));
  }
  return { bilder: out, gesamt: ids.length };
}

/* PNG aus PowerPoint in platzsparendes JPEG umwandeln */
const toJpeg = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); res(c.toDataURL('image/jpeg', .9)) }; im.onerror = rej; im.src = src });

let laeuft = false;
async function importPptx(file) {
  if (!/\.(pptx|ppsx|ppt|pps)$/i.test(file.name)) { toast('Bitte eine PowerPoint-Datei wählen (.pptx)', 4000); return }
  if (laeuft) { toast('Es wird schon eine Präsentation geladen'); return }
  laeuft = true;
  try {
    toast('PowerPoint wird geladen …', 120000);
    const buf = await file.arrayBuffer();
    let res = null, einfach = false;
    if (window.planer && window.planer.powerpoint) {
      const r = await window.planer.powerpoint(file.name, buf);
      if (r && r.ok && r.bilder.length) res = { bilder: await Promise.all(r.bilder.map(toJpeg)), gesamt: r.gesamt };
    }
    if (!res) {
      if (/\.(ppt|pps)$/i.test(file.name)) throw new Error('Alte .ppt-Dateien bitte in PowerPoint als .pptx speichern');
      await document.fonts.load('32px ABeeZee').catch(() => {});
      res = await renderOwn(buf, (i, n) => toast(`Folie ${i} / ${n} …`, 120000)); einfach = true;
    }
    if (!res.bilder.length) throw new Error('Keine Folien gefunden');
    const leer = S.pages.length === 1 && !S.pages[0].objs.length && !S.pages[0].bgImg, first = leer ? 0 : S.pages.length;
    const neu = res.bilder.map(src => { const id = uid(); S.images[id] = src; const p = mkPage('plain', [], id); p.slide = true; return p });
    if (leer) S.pages = neu; else S.pages.push(...neu);
    setPage(first);
    toast(`${neu.length} Folie${neu.length === 1 ? '' : 'n'} geladen${res.gesamt > neu.length ? ' (nur die ersten ' + MAX + ')' : ''}${einfach ? ' – vereinfachte Darstellung. Exakt: in PowerPoint als PDF speichern und „PDF laden“.' : ''}`, einfach ? 9000 : 3500);
  } catch (err) { console.error(err); toast('PowerPoint konnte nicht geladen werden: ' + err.message, 7000) }
  finally { laeuft = false }
}

const input = document.createElement('input');
input.type = 'file'; input.id = 'filePpt'; input.hidden = true;
input.accept = window.planer && window.planer.powerpoint ? '.pptx,.ppsx,.ppt,.pps' : '.pptx,.ppsx';
document.body.appendChild(input);
input.onchange = () => { const f = input.files[0]; input.value = ''; if (f) importPptx(f) };
window.__ppt = { open: () => input.click(), load: importPptx, renderOwn };
// PowerPoint-Datei auf die Tafel ziehen
addEventListener('drop', e => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && /\.(pptx|ppsx|ppt|pps)$/i.test(f.name)) { e.preventDefault(); importPptx(f) } });
})();
