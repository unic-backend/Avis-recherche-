'use strict';
// Reconnaissance visuelle : transforme une photo en « empreinte » de 512 nombres (MobileNet v1, ImageNet).
// Deux photos du même type d'objet ont des empreintes proches (similarité cosinus élevée).
// Visages : détection + descripteur de 128 nombres (face-api, réseaux SSD MobileNet et ResNet).
// Tout tourne sur le serveur, en WebAssembly : rien à télécharger sur les téléphones.
const fs = require('node:fs');
const path = require('node:path');
const tf = require('@tensorflow/tfjs-core');
require('@tensorflow/tfjs-backend-wasm');
const tfl = require('@tensorflow/tfjs-layers');
const faceapi = require('@vladmandic/face-api/dist/face-api.node-wasm.js');
const jpeg = require('jpeg-js');

const DOSSIER_VISAGES = path.join(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'model');
// Un visage n'est compté que s'il est net (score) et assez grand dans l'image.
const VISAGE_SCORE_MIN = 0.7;
const VISAGE_LARGEUR_MIN = 0.05;

let backendP;
const backend = () => (backendP ??= tf.setBackend('wasm').then(() => tf.ready()).catch((err) => { backendP = null; throw err; }));

const DOSSIER = path.join(__dirname, 'models', 'mobilenet_v1_0.50_224');
const COUCHE = 'global_average_pooling2d_1';
const TAILLE = 224;

let modeleP;
function modele() {
  modeleP ??= (async () => {
    await backend();
    const json = JSON.parse(fs.readFileSync(path.join(DOSSIER, 'model.json'), 'utf8'));
    const poids = Buffer.concat(json.weightsManifest.flatMap((g) => g.paths).map((p) => fs.readFileSync(path.join(DOSSIER, p))));
    const complet = await tfl.loadLayersModel({
      load: async () => ({
        modelTopology: json.modelTopology,
        weightSpecs: json.weightsManifest.flatMap((g) => g.weights),
        weightData: poids.buffer.slice(poids.byteOffset, poids.byteOffset + poids.length),
      }),
    });
    // On garde la représentation avant la classification : plus générale que les 1000 catégories.
    return tfl.model({ inputs: complet.inputs, outputs: complet.getLayer(COUCHE).output });
  })().catch((err) => { modeleP = null; throw err; });
  return modeleP;
}

// Calculs en série : une seule image à la fois, mémoire stable même sous charge.
let file = Promise.resolve();
const enSerie = (fn) => (file = file.then(fn, fn));

const decoder = (buf) => {
  const { width, height, data } = jpeg.decode(buf, { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 64 });
  return tf.tensor3d(data, [height, width, 3], 'int32');
};

/** Empreinte normalisée (Float32Array de 512) d'une image JPEG. */
function empreinte(jpegBuffer) {
  return enSerie(async () => {
    const m = await modele();
    return tf.tidy(() => {
      const img = decoder(jpegBuffer);
      const redim = tf.cast(tf.image.resizeBilinear(img, [TAILLE, TAILLE]), 'float32');
      const entree = tf.expandDims(tf.sub(tf.div(redim, 127.5), 1)); // pixels ramenés entre -1 et 1
      const v = tf.reshape(m.predict(entree), [-1]);
      return new Float32Array(tf.div(v, tf.norm(v)).dataSync());
    });
  });
}

/** Similarité cosinus entre deux empreintes normalisées (1 = identiques). */
function similarite(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ---------- Visages ----------
let visagesP;
function modelesVisages() {
  visagesP ??= (async () => {
    await backend();
    await faceapi.nets.ssdMobilenetv1.loadFromDisk(DOSSIER_VISAGES);
    await faceapi.nets.faceLandmark68Net.loadFromDisk(DOSSIER_VISAGES);
    await faceapi.nets.faceRecognitionNet.loadFromDisk(DOSSIER_VISAGES);
    return new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5, maxResults: 20 });
  })().catch((err) => { visagesP = null; throw err; });
  return visagesP;
}

const nets = (largeur) => (d) => {
  const det = d.detection || d;
  return det.score >= VISAGE_SCORE_MIN && det.box.width / largeur >= VISAGE_LARGEUR_MIN;
};

/** Visages nets présents dans l'image (détection seule, aucune identification). */
function detecterVisages(jpegBuffer) {
  return enSerie(async () => {
    const opt = await modelesVisages();
    const img = decoder(jpegBuffer);
    try {
      const largeur = img.shape[1];
      return (await faceapi.detectAllFaces(img, opt)).filter(nets(largeur))
        .map((d) => ({ score: d.score, largeur: d.box.width / largeur }));
    } finally { img.dispose(); }
  });
}

// Exigences de qualité. « stricte » : photo prise par un citoyen pour chercher (aucune erreur tolérée) ;
// « normale » : photo d'un avis, souvent ancienne, choisie par la famille.
// lacet = rotation gauche-droite de la tête (0 = de face, ~0,5 = de profil), mesuré sur les repères du visage.
const QUALITES = {
  stricte: { score: 0.9, largeurPx: 80, lacet: 0.3 },
  normale: { score: 0.7, largeurPx: 40, lacet: 0.45 },
};
const ROULIS_MAX = 15 * Math.PI / 180; // tête penchée au-delà : alignement obligatoire

const moyenne = (pts) => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

/** Yeux, angle de la tête (roulis) et rotation gauche-droite (lacet) d'après les 68 repères. */
function geometrie(f) {
  const p = f.landmarks.positions;
  const og = moyenne(p.slice(36, 42)), od = moyenne(p.slice(42, 48)), nez = p[30];
  const dx = od.x - og.x, dy = od.y - og.y, ecart2 = dx * dx + dy * dy || 1;
  const centre = { x: (og.x + od.x) / 2, y: (og.y + od.y) / 2 };
  return { centre, roulis: Math.atan2(dy, dx), lacet: ((nez.x - centre.x) * dx + (nez.y - centre.y) * dy) / ecart2 };
}

const detecter = async (img, opt) => faceapi.detectAllFaces(img, opt).withFaceLandmarks().withFaceDescriptors();

// Descripteur du visage f calculé sur l'image redressée (yeux à l'horizontale) ; null si le redressement échoue.
async function descripteurRedresse(img, f, g, opt) {
  if (Math.abs(g.roulis) < 4 * Math.PI / 180) return new Float32Array(f.descriptor);
  const [h, w] = img.shape;
  const redresse = tf.tidy(() => tf.cast(tf.clipByValue(tf.squeeze(tf.image.rotateWithOffset(
    tf.expandDims(tf.cast(img, 'float32')), g.roulis, 0, [g.centre.x / w, g.centre.y / h])), 0, 255), 'int32'));
  try {
    const proche = (d) => Math.hypot(d.detection.box.x + d.detection.box.width / 2 - g.centre.x, d.detection.box.y + d.detection.box.height / 2 - g.centre.y);
    const [f2] = (await detecter(redresse, opt)).sort((a, b) => proche(a) - proche(b));
    return f2 && proche(f2) < f.detection.box.width ? new Float32Array(f2.descriptor) : null;
  } finally { redresse.dispose(); }
}

/**
 * Analyse le visage d'une photo : { nb, qualite, descripteur }.
 * nb = nombre de visages nets ; le descripteur n'est fourni que s'il y en a exactement un
 * (sur une photo de groupe, on ne peut pas savoir qui est la personne recherchée) et que la photo est exploitable.
 * qualite : 'ok' | 'aucun' | 'plusieurs' | 'petit' | 'flou' | 'profil' | 'incline'.
 * Le visage est redressé (yeux à l'horizontale) avant le calcul : une tête penchée de 20° suffisait
 * sinon à faire passer une même personne pour une autre.
 */
function visage(jpegBuffer, { exigence = 'normale' } = {}) {
  const q = QUALITES[exigence];
  return enSerie(async () => {
    const opt = await modelesVisages();
    const img = decoder(jpegBuffer);
    try {
      const r = (await detecter(img, opt)).filter(nets(img.shape[1]));
      if (r.length !== 1) return { nb: r.length, qualite: r.length ? 'plusieurs' : 'aucun', descripteur: null };
      const [f] = r;
      const g = geometrie(f);
      const refus = (qualite) => ({ nb: 1, qualite, descripteur: null });
      if (f.detection.score < q.score) return refus('flou');
      if (f.detection.box.width < q.largeurPx) return refus('petit');
      if (Math.abs(g.lacet) > q.lacet) return refus('profil');
      const d = await descripteurRedresse(img, f, g, opt);
      if (d) return { nb: 1, qualite: 'ok', descripteur: d, lacet: g.lacet };
      return exigence === 'stricte' || Math.abs(g.roulis) > ROULIS_MAX ? refus('incline')
        : { nb: 1, qualite: 'ok', descripteur: new Float32Array(f.descriptor), lacet: g.lacet };
    } finally { img.dispose(); }
  });
}

/**
 * Tous les visages d'une photo, du plus grand au plus petit : [{ score, largeurPx, lacet, descripteur }].
 * Sert à la vérification d'identité : photo de la pièce (avec parfois une petite photo « fantôme ») et
 * selfie en tenant la pièce (deux visages : la personne et la photo de la pièce).
 */
function visages(jpegBuffer, { scoreMin = 0.6, largeurMin = 30 } = {}) {
  return enSerie(async () => {
    const opt = await modelesVisages();
    const img = decoder(jpegBuffer);
    try {
      const r = (await detecter(img, opt)).filter((f) => f.detection.score >= scoreMin && f.detection.box.width >= largeurMin)
        .sort((a, b) => b.detection.box.width - a.detection.box.width).slice(0, 4);
      const out = [];
      for (const f of r) {
        const g = geometrie(f);
        const d = await descripteurRedresse(img, f, g, opt);
        out.push({ score: f.detection.score, largeurPx: Math.round(f.detection.box.width), lacet: g.lacet,
          descripteur: d || (Math.abs(g.roulis) <= ROULIS_MAX ? new Float32Array(f.descriptor) : null) });
      }
      return out;
    } finally { img.dispose(); }
  });
}

/** Distance entre deux visages : 0 = identiques ; au-delà de 0,6 : personnes différentes. */
function distanceVisage(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

const versBlob = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
const depuisBlob = (b) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** Attend la fin des calculs en cours (ex. avant une recherche). */
const attente = () => enSerie(() => {});

// Version du calcul des descripteurs : à incrémenter si la méthode change (les visages enregistrés sont recalculés).
const VERSION_VISAGE = 2;

module.exports = {
  empreinte, similarite, detecterVisages, visage, visages, distanceVisage, versBlob, depuisBlob, attente, VERSION_VISAGE,
  prechauffer: () => Promise.all([modele(), modelesVisages()]),
};
