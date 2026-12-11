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

/**
 * Descripteur du visage de la photo : { descripteur: Float32Array(128), nb }.
 * nb = nombre de visages nets ; le descripteur n'est fourni que s'il y en a exactement un
 * (sur une photo de groupe, on ne peut pas savoir qui est la personne recherchée).
 */
function visage(jpegBuffer) {
  return enSerie(async () => {
    const opt = await modelesVisages();
    const img = decoder(jpegBuffer);
    try {
      const r = (await faceapi.detectAllFaces(img, opt).withFaceLandmarks().withFaceDescriptors()).filter(nets(img.shape[1]));
      return { nb: r.length, descripteur: r.length === 1 ? new Float32Array(r[0].descriptor) : null };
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

module.exports = {
  empreinte, similarite, detecterVisages, visage, distanceVisage, versBlob, depuisBlob, attente,
  prechauffer: () => Promise.all([modele(), modelesVisages()]),
};
