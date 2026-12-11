'use strict';
// Reconnaissance visuelle : transforme une photo en « empreinte » de 512 nombres (MobileNet v1, ImageNet).
// Deux photos du même type d'objet ont des empreintes proches (similarité cosinus élevée).
// Tout tourne sur le serveur, en WebAssembly : rien à télécharger sur les téléphones.
const fs = require('node:fs');
const path = require('node:path');
const tf = require('@tensorflow/tfjs-core');
require('@tensorflow/tfjs-backend-wasm');
const tfl = require('@tensorflow/tfjs-layers');
const jpeg = require('jpeg-js');

const DOSSIER = path.join(__dirname, 'models', 'mobilenet_v1_0.50_224');
const COUCHE = 'global_average_pooling2d_1';
const TAILLE = 224;

let modeleP;
function modele() {
  modeleP ??= (async () => {
    await tf.setBackend('wasm');
    await tf.ready();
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

/** Empreinte normalisée (Float32Array de 512) d'une image JPEG. */
function empreinte(jpegBuffer) {
  return enSerie(async () => {
    const m = await modele();
    const { width, height, data } = jpeg.decode(jpegBuffer, { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 64 });
    return tf.tidy(() => {
      const img = tf.tensor3d(data, [height, width, 3], 'int32');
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

const versBlob = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
const depuisBlob = (b) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** Attend la fin des calculs en cours (ex. avant une recherche). */
const attente = () => enSerie(() => {});

module.exports = { empreinte, similarite, versBlob, depuisBlob, attente, prechauffer: () => modele() };
