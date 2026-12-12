'use strict';
// Images de test pour la reconnaissance faciale, fabriquées à la volée à partir des photos de
// démonstration fournies avec face-api (aucun visage n'est stocké dans ce dépôt).
const fs = require('node:fs');
const path = require('node:path');
const jpeg = require('jpeg-js');

const DEMO = path.join(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'demo');
const cache = new Map();
const source = (f) => cache.get(f) || cache.set(f, jpeg.decode(fs.readFileSync(path.join(DEMO, f)), { useTArray: true })).get(f);

// Boîtes [x, y, largeur, hauteur] de visages détectés dans les photos de démonstration.
const VISAGES = {
  a: ['sample1.jpg', [414, 355, 178, 238]],
  b: ['sample1.jpg', [838, 421, 187, 227]],
  c: ['sample2.jpg', [1447, 153, 193, 243]],
  d: ['sample5.jpg', [1112, 197, 159, 236]],
  e: ['sample6.jpg', [1180, 304, 188, 280]],
  f: ['sample5.jpg', [597, 414, 166, 248]], // tête tournée (lacet ≈ 0,35)
};

/** Recadre un visage (marge, décalage, échelle, luminosité, rotation en degrés) et renvoie un JPEG en data URL. */
function visage(nom, { marge = 0.6, decal = 0, echelle = 1, clair = 0, qualite = 90, rot = 0 } = {}) {
  const [fichier, [x, y, w, h]] = VISAGES[nom];
  const img = source(fichier);
  const x0 = Math.max(0, Math.round(x - w * marge + decal)), y0 = Math.max(0, Math.round(y - h * marge));
  const x1 = Math.min(img.width, Math.round(x + w * (1 + marge) + decal)), y1 = Math.min(img.height, Math.round(y + h * (1 + marge)));
  const W = Math.round((x1 - x0) * echelle), H = Math.round((y1 - y0) * echelle);
  const data = Buffer.alloc(W * H * 4);
  const a = rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    // Rotation autour du centre du recadrage (plus proche voisin), bornée à l'image source.
    const u = x0 + i / echelle - cx, v = y0 + j / echelle - cy;
    const sx = Math.min(img.width - 1, Math.max(0, Math.round(cx + u * cos - v * sin)));
    const sy = Math.min(img.height - 1, Math.max(0, Math.round(cy + u * sin + v * cos)));
    const s = (sy * img.width + sx) * 4, d = (j * W + i) * 4;
    for (let k = 0; k < 3; k++) data[d + k] = Math.min(255, img.data[s + k] + clair);
    data[d + 3] = 255;
  }
  return 'data:image/jpeg;base64,' + jpeg.encode({ data, width: W, height: H }, qualite).data.toString('base64');
}

/** Photo de groupe (plusieurs visages). */
const groupe = () => 'data:image/jpeg;base64,' + fs.readFileSync(path.join(DEMO, 'sample1.jpg')).toString('base64');

module.exports = { visage, groupe };
