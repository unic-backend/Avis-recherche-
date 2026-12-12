'use strict';
// Vérification de la pièce d'identité par Smile ID (Document Verification) : authenticité du document,
// lecture des informations, comparaison du selfie avec la photo de la pièce.
// Avis consultatif : la décision reste humaine (administrateur ou autorité).
const { WebApi, Utilities, Signature } = require('smile-identity-core');

const PARTENAIRE = process.env.SMILE_PARTNER_ID;
const CLE = process.env.SMILE_API_KEY;
const RAPPEL = process.env.SMILE_CALLBACK_URL; // https://votre-site/api/smile/resultat
const SERVEUR = process.env.SMILE_SERVEUR || '0'; // 0 = bac à sable, 1 = production
const PAYS = process.env.SMILE_PAYS || 'SN';
const CODES_OK = (process.env.SMILE_CODES_OK || '0810').split(',').map((c) => c.trim()).filter(Boolean);
const DOCUMENT_VERIFICATION = 6;

const actif = Boolean(PARTENAIRE && CLE && RAPPEL);
const partiel = !actif && Boolean(PARTENAIRE || CLE || RAPPEL);

// Images en mémoire (JPEG) : envoyées en base64, jamais écrites en clair sur le disque.
function soumettre(userId, jobId, { selfie, recto, verso }) {
  const images = [{ image_type_id: 2, image: selfie.toString('base64') }, { image_type_id: 3, image: recto.toString('base64') }];
  if (verso) images.push({ image_type_id: 7, image: verso.toString('base64') });
  return new WebApi(PARTENAIRE, RAPPEL, CLE, SERVEUR).submit_job(
    { user_id: userId, job_id: jobId, job_type: DOCUMENT_VERIFICATION }, images, { country: PAYS }, {});
}

const chaine = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null);

// Résultat relu chez Smile ID (réponse signée, vérifiée par le SDK). null tant que le travail n'est pas terminé.
async function resultat(userId, jobId) {
  const d = await new Utilities(PARTENAIRE, CLE, SERVEUR).get_job_status(userId, jobId, { return_history: false, return_images: false });
  if (!d.job_complete) return null;
  const r = d.result && typeof d.result === 'object' ? d.result : {};
  const code = String(r.ResultCode ?? d.code ?? '');
  return {
    statut: CODES_OK.includes(code) ? 'ok' : 'a_examiner',
    code,
    texte: chaine(r.ResultText),
    actions: Object.fromEntries(Object.entries(r.Actions || {}).filter(([, v]) => typeof v === 'string').slice(0, 30)),
    nom: chaine(r.FullName), naissance: chaine(r.DOB), expiration: chaine(r.ExpirationDate),
    numero: chaine(r.IDNumber), piece: chaine(r.IDType), pays: chaine(r.Country),
    recu_le: new Date().toISOString(),
  };
}

function signatureValide(timestamp, signature) {
  if (typeof timestamp !== 'string' || typeof signature !== 'string') return false;
  try { return new Signature(PARTENAIRE, CLE).confirm_signature(timestamp, signature); } catch { return false; }
}

module.exports = { actif, partiel, soumettre, resultat, signatureValide };
