'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const webpush = require('web-push');
const vision = require('./vision');
const sms = require('./sms');
const smile = require('./smile');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
// Clé admin courte = devinable : refusée (administration désactivée).
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').length >= 24 ? process.env.ADMIN_TOKEN : '';
// Second facteur : seuls ces numéros, connectés par code SMS, peuvent administrer (journal nominatif).
const ADMIN_TELEPHONES = (process.env.ADMIN_TELEPHONES || '').split(',').map((t) => normaliserTel(t.trim())).filter(Boolean);
const SAUVEGARDES_JOURS = Number(process.env.SAUVEGARDES_JOURS) || 7;
const REPORTS_TO_HIDE = 3;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_THUMB_BYTES = 400 * 1024;
const TYPES = ['personne', 'animal', 'objet', 'vehicule', 'suspect'];
const STATUTS = ['perdu', 'trouve', 'vole', 'recherche'];
// Situations possibles par catégorie. « suspect » : avis de recherche réservé à la Police et à la Gendarmerie.
const STATUTS_PAR_TYPE = {
  personne: ['perdu', 'trouve'], animal: ['perdu', 'trouve', 'vole'], objet: ['perdu', 'trouve', 'vole'],
  vehicule: ['vole', 'trouve'], suspect: ['recherche'],
};
const TYPES_ALERTES = ['personne', 'animal', 'objet', 'vehicule']; // jamais d'alerte push pour un suspect (risque de lynchage)
const ORG_SUSPECTS = ['police', 'gendarmerie'];
// Organisations autorisées à voir les signalements confidentiels et à utiliser la reconnaissance faciale.
const ORG_SENSIBLES = ['police', 'gendarmerie', 'hopital', 'enfance'];
// Organisations habilitées à vérifier (et donc publier) une disparition signalée par un particulier.
const ORG_VERIFICATEURS = ['police', 'gendarmerie', 'enfance'];
const LIENS = ['parent', 'fratrie', 'conjoint', 'famille', 'proche', 'autre'];
const SESSION_COMPTE_JOURS = 30;
const SEUIL_VISAGE = 0.6;        // distance au-delà : visages différents
const SEUIL_VISAGE_FORT = 0.45;  // en dessous : ressemblance forte, les autorités sont alertées
// Recherche par un citoyen : aucune erreur tolérée. Deux photos, toutes deux sous ce seuil, et un écart net
// avec le deuxième avis le plus proche ; sinon aucun résultat n'est montré (les autorités prennent le relais).
const SEUIL_VISAGE_CITOYEN = 0.4;
const MARGE_VISAGE_CITOYEN = 0.08;
const COHERENCE_PHOTOS = 0.45;   // les deux photos doivent montrer la même personne
const VISAGE_RECHERCHES_JOUR = Number(process.env.VISAGE_RECHERCHES_JOUR) || 10; // par compte citoyen
const RAYONS_KM = [1, 3, 5, 10, 25, 50];
const ORG_TYPES = ['police', 'gendarmerie', 'hopital', 'enfance', 'association'];
const ORG_RAYONS_KM = [5, 10, 25, 50, 100]; // null = compétence nationale
const SUIVI_ACTIONS = ['pris_en_charge', 'verifie', 'info', 'retrouve', 'masque'];
const SESSION_HEURES = 12;
const SEUIL_RESSEMBLANCE = 0.6;       // en dessous : photos sans rapport
const SEUIL_ALERTE_OBJET = 0.75;      // au-dessus : on prévient le propriétaire d'un objet perdu
const MAX_ZONES_PAR_APPAREIL = 5;
// Sénégal (avec une marge) : toute position hors de cette zone est refusée.
const ZONE = { latMin: 12.2, latMax: 16.8, lngMin: -17.6, lngMax: -11.3 };
// Seuls les services push officiels des navigateurs sont contactés (évite d'utiliser le serveur pour joindre n'importe quelle adresse).
const PUSH_HOSTS = (process.env.PUSH_HOSTS ||
  'fcm.googleapis.com,updates.push.services.mozilla.com,web.push.apple.com,.notify.windows.com,.push.apple.com')
  .split(',').map((h) => h.trim()).filter(Boolean);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Base de données ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'avis.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS avis (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK (type IN ('personne','animal','objet','vehicule','suspect')),
    statut TEXT NOT NULL CHECK (statut IN ('perdu','trouve','vole','recherche')),
    titre TEXT NOT NULL,
    description TEXT NOT NULL,
    age INTEGER,
    ville TEXT NOT NULL,
    lieu TEXT,
    date_evenement TEXT NOT NULL,
    photo TEXT,
    contact_nom TEXT NOT NULL,
    contact_tel TEXT NOT NULL,
    resolu INTEGER NOT NULL DEFAULT 0,
    signalements INTEGER NOT NULL DEFAULT 0,
    protege INTEGER NOT NULL DEFAULT 0,
    lat REAL,
    lng REAL,
    token_hash TEXT NOT NULL,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  DROP INDEX IF EXISTS idx_avis_liste;
  CREATE INDEX IF NOT EXISTS idx_avis_resolu_date ON avis (resolu, cree_le DESC);
  CREATE TABLE IF NOT EXISTS signalements (
    avis_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    ip_hash TEXT NOT NULL,
    PRIMARY KEY (avis_id, ip_hash)
  );
  CREATE TABLE IF NOT EXISTS abonnements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    rayon_km REAL NOT NULL,
    types TEXT NOT NULL,
    zone TEXT NOT NULL,
    cree_le TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (endpoint, lat, lng)
  );
  CREATE INDEX IF NOT EXISTS idx_abonnements_pos ON abonnements (lat, lng);
  CREATE TABLE IF NOT EXISTS organisations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nom TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('police','gendarmerie','hopital','enfance','association')),
    telephone TEXT NOT NULL,
    zone TEXT,
    lat REAL,
    lng REAL,
    rayon_km REAL,
    identifiant TEXT NOT NULL UNIQUE,
    mdp_hash TEXT NOT NULL,
    actif INTEGER NOT NULL DEFAULT 1,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    expire_le TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS suivis (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    avis_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    org_id INTEGER NOT NULL REFERENCES organisations(id),
    action TEXT NOT NULL,
    message TEXT,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_suivis_avis ON suivis (avis_id);
  CREATE TABLE IF NOT EXISTS temoignages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    avis_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    contact TEXT,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_temoignages_avis ON temoignages (avis_id);
  CREATE TABLE IF NOT EXISTS suivi_famille (
    avis_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    PRIMARY KEY (avis_id, endpoint)
  );
  CREATE TABLE IF NOT EXISTS rapprochements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    perdu_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    trouve_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    org_id INTEGER REFERENCES organisations(id),
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS empreintes (
    avis_id INTEGER PRIMARY KEY REFERENCES avis(id) ON DELETE CASCADE,
    vecteur BLOB NOT NULL
  );
  -- Données biométriques : descripteur numérique du visage (jamais l'image), effacé dès que le cas est clos.
  CREATE TABLE IF NOT EXISTS visages (
    avis_id INTEGER PRIMARY KEY REFERENCES avis(id) ON DELETE CASCADE,
    descripteur BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS utilisateurs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telephone TEXT NOT NULL UNIQUE,
    nom TEXT NOT NULL,
    bloque INTEGER NOT NULL DEFAULT 0,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS codes_sms (
    telephone TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expire_le TEXT NOT NULL,
    essais INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions_compte (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    expire_le TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS abonnements_org (
    org_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    PRIMARY KEY (org_id, endpoint)
  );
  -- Journal des accès sensibles (données confidentielles, reconnaissance faciale, modération).
  CREATE TABLE IF NOT EXISTS journal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    acteur TEXT NOT NULL,
    action TEXT NOT NULL,
    avis_id INTEGER,
    detail TEXT,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Vérification d'identité des comptes qui publient (garantie contre les faux avis).
db.exec(`
  CREATE TABLE IF NOT EXISTS identites (
    user_id INTEGER PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
    statut TEXT NOT NULL CHECK (statut IN ('en_attente', 'verifie', 'refuse')),
    donnees BLOB NOT NULL,          -- chiffré : nom, naissance, adresse, pièce, IP…
    piece_hash TEXT NOT NULL UNIQUE, -- une pièce d'identité = un seul compte
    fichiers TEXT NOT NULL,         -- noms des images chiffrées
    controles TEXT NOT NULL,        -- résultats des contrôles automatiques
    motif TEXT,
    soumis_le TEXT NOT NULL DEFAULT (datetime('now')),
    decide_le TEXT,
    decide_par TEXT
  );
  -- Dossiers refusés puis remplacés : conservés comme preuve (usurpation, faux documents).
  CREATE TABLE IF NOT EXISTS identites_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    statut TEXT NOT NULL, donnees BLOB NOT NULL, fichiers TEXT NOT NULL, controles TEXT NOT NULL,
    motif TEXT, soumis_le TEXT, decide_le TEXT, decide_par TEXT,
    archive_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Enquête sur un déclarant : consultations Police/Gendarmerie masquées au citoyen jusqu'à « fin ».
  CREATE TABLE IF NOT EXISTS enquetes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    avis_id INTEGER,
    org_id INTEGER NOT NULL REFERENCES organisations(id),
    agent TEXT NOT NULL,
    motif TEXT NOT NULL,
    debut TEXT NOT NULL DEFAULT (datetime('now')),
    fin TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS visages_comptes (
    user_id INTEGER PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
    descripteur BLOB NOT NULL
  );
`);

// Migrations : colonnes ajoutées après la première version.
const colonnes = new Set(db.prepare('PRAGMA table_info(avis)').all().map((c) => c.name));
for (const [nom, def] of [['protege', 'INTEGER NOT NULL DEFAULT 0'], ['lat', 'REAL'], ['lng', 'REAL'],
  ['masque', 'INTEGER NOT NULL DEFAULT 0'], ['org_id', 'INTEGER'], ['sexe', 'TEXT'], ['taille_cm', 'INTEGER'],
  ['vetements', 'TEXT'], ['contact_public', 'INTEGER NOT NULL DEFAULT 1'], ['user_id', 'INTEGER'],
  ['immatriculation', 'TEXT'], ['numero_serie', 'TEXT'], ['immat_norm', 'TEXT'], ['serie_norm', 'TEXT'],
  ['reference_plainte', 'TEXT'], ['lien', 'TEXT'], ['verifie', 'INTEGER NOT NULL DEFAULT 1'],
  ['a_confirmer', 'INTEGER NOT NULL DEFAULT 0'], ['visage', 'INTEGER']]) {
  if (!colonnes.has(nom)) db.exec(`ALTER TABLE avis ADD COLUMN ${nom} ${def}`);
}
// Résultat Smile ID, chiffré (nom, naissance, numéro lus sur la pièce).
for (const table of ['identites', 'identites_archives']) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === 'smile')) db.exec(`ALTER TABLE ${table} ADD COLUMN smile BLOB`);
}
// Second facteur des autorités : portables des agents ; chaque session est rattachée à un agent.
if (!db.prepare('PRAGMA table_info(organisations)').all().some((c) => c.name === 'agents')) {
  db.exec("ALTER TABLE organisations ADD COLUMN agents TEXT NOT NULL DEFAULT '[]'");
}
if (!db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'agent')) db.exec('ALTER TABLE sessions ADD COLUMN agent TEXT');
const journalAncien = !db.prepare('PRAGMA table_info(journal)').all().some((c) => c.name === 'sceau');
if (journalAncien) db.exec('ALTER TABLE journal ADD COLUMN sceau TEXT');
// Anciennes bases : les contraintes CHECK (catégories, situations) ne s'élargissent qu'en reconstruisant la table.
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'avis'").get().sql;
  if (!sql.includes("'vehicule'")) {
    const neuf = sql.replace(/^CREATE TABLE "?avis"?/, 'CREATE TABLE avis_neuf')
      .replace("CHECK (type IN ('personne','animal','objet'))", "CHECK (type IN ('personne','animal','objet','vehicule','suspect'))")
      .replace("CHECK (statut IN ('perdu','trouve'))", "CHECK (statut IN ('perdu','trouve','vole','recherche'))");
    if (!neuf.includes("'vehicule'") || !neuf.includes("'vole'") || !neuf.startsWith('CREATE TABLE avis_neuf')) {
      throw new Error('Migration de la table avis impossible : schéma inattendu.');
    }
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec(`BEGIN; ${neuf}; INSERT INTO avis_neuf SELECT * FROM avis; DROP TABLE avis;
        ALTER TABLE avis_neuf RENAME TO avis; COMMIT;`);
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Migration : clés étrangères invalides.');
  }
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_avis_resolu_date ON avis (resolu, cree_le DESC);
  CREATE INDEX IF NOT EXISTS idx_avis_pos ON avis (lat, lng);
  CREATE INDEX IF NOT EXISTS idx_avis_immat ON avis (immat_norm);
  CREATE INDEX IF NOT EXISTS idx_avis_serie ON avis (serie_norm);
  CREATE INDEX IF NOT EXISTS idx_avis_user ON avis (user_id);`);

// Clé conservée dans DATA_DIR (générée une fois) quand elle n'est pas fournie par l'environnement.
function cleLocale(nom) {
  const fichier = path.join(DATA_DIR, nom);
  if (fs.existsSync(fichier)) return fs.readFileSync(fichier, 'utf8');
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(fichier, s, { mode: 0o600 });
  return s;
}

// Secret serveur (codes SMS, empreintes des numéros de pièce).
const SECRET = process.env.SECRET || cleLocale('secret.key');

// Pièces d'identité et selfies : chiffrés (AES-256-GCM) sur le disque et dans la base.
// En production, fournir IDENTITE_KEY par l'environnement et la sauvegarder à part des données.
const CLE_IDENTITES = crypto.createHash('sha256').update(process.env.IDENTITE_KEY || cleLocale('identite.key')).digest();
const IDENTITES_DIR = path.join(DATA_DIR, 'identites');
fs.mkdirSync(IDENTITES_DIR, { recursive: true, mode: 0o700 });
function chiffrer(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', CLE_IDENTITES, iv);
  const data = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
function dechiffrer(buf) {
  const d = crypto.createDecipheriv('aes-256-gcm', CLE_IDENTITES, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

// Clés VAPID (notifications push) : variables d'environnement, sinon générées une fois et conservées.
const VAPID = (() => {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  const fichier = path.join(DATA_DIR, 'vapid.json');
  if (fs.existsSync(fichier)) return JSON.parse(fs.readFileSync(fichier, 'utf8'));
  const cles = webpush.generateVAPIDKeys();
  fs.writeFileSync(fichier, JSON.stringify(cles), { mode: 0o600 });
  return cles;
})();
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:alertes@example.org', VAPID.publicKey, VAPID.privateKey);

// Un avis validé par l'admin (protege = 1) ne peut plus être masqué par des signalements.
// Un avis masqué par une autorité ne s'affiche plus, même s'il était protégé.
// Protection des personnes : un signalement de personne trouvée, ou une recherche de personne
// close, n'est jamais public (photo et coordonnées réservées aux autorités, à l'admin et à la famille).
const PRIVE = `(type = 'personne' AND (statut = 'trouve' OR resolu = 1))`;
// Une disparition publiée par un particulier n'est visible qu'après vérification par une autorité (verifie = 1).
const VISIBLE = `(masque = 0 AND verifie = 1 AND NOT ${PRIVE} AND (signalements < ${REPORTS_TO_HIDE} OR protege = 1))`;
// Colonnes publiques : le téléphone n'apparaît que si la famille l'a accepté ; le numéro de série est masqué
// (on le vérifie en le saisissant en entier, voir /api/verifier).
const PUBLIC_COLS = `avis.id, type, statut, titre, description, age, sexe, taille_cm, vetements, ville, lieu, date_evenement,
  photo, contact_nom, CASE WHEN contact_public = 1 THEN contact_tel END AS contact_tel, contact_public,
  immatriculation, CASE WHEN numero_serie IS NOT NULL THEN '•••' || substr(numero_serie, -4) END AS numero_serie,
  resolu, lat, lng, avis.cree_le,
  (SELECT o.nom FROM organisations o WHERE o.id = avis.org_id) AS org_nom,
  (SELECT o.type FROM organisations o WHERE o.id = avis.org_id) AS org_type,
  (SELECT s.action FROM suivis s WHERE s.avis_id = avis.id AND s.action != 'masque' ORDER BY s.id DESC LIMIT 1) AS suivi`;

// Colonnes complètes (autorités, admin, famille) : téléphone toujours présent.
const ALL_COLS = PUBLIC_COLS.replace('CASE WHEN contact_public = 1 THEN contact_tel END AS contact_tel', 'contact_tel')
  .replace("CASE WHEN numero_serie IS NOT NULL THEN '•••' || substr(numero_serie, -4) END AS numero_serie", 'numero_serie')
  + `, (${PRIVE}) AS prive, verifie, a_confirmer, visage, reference_plainte, lien, user_id,
  (SELECT u.nom FROM utilisateurs u WHERE u.id = avis.user_id) AS compte_nom,
  (SELECT u.telephone FROM utilisateurs u WHERE u.id = avis.user_id) AS compte_tel,
  (SELECT i.statut FROM identites i WHERE i.user_id = avis.user_id) AS identite_statut`;
if (ALL_COLS.includes('CASE WHEN')) throw new Error('ALL_COLS : colonne masquée oubliée.');

const stmt = {
  avisVisible: db.prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE id = ? AND ${VISIBLE}`),
  avisComplet: db.prepare(`SELECT ${ALL_COLS}, masque, signalements FROM avis WHERE id = ?`),
  avisPrive: db.prepare(`SELECT id, type, statut, titre, ville, photo, token_hash, user_id, org_id, verifie, resolu, a_confirmer,
    (${PRIVE}) AS prive FROM avis WHERE id = ?`),
  supprimer: db.prepare('DELETE FROM avis WHERE id = ?'),
};

// ---------- Utilitaires ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

function egalSecret(attendu, recu) {
  if (typeof recu !== 'string' || !recu || !attendu) return false;
  return crypto.timingSafeEqual(sha256(attendu), sha256(recu));
}

const tokenValide = (row, token) =>
  !!row && typeof token === 'string' && !!token &&
  crypto.timingSafeEqual(Buffer.from(row.token_hash, 'hex'), sha256(token));

function texte(v, { min = 0, max }) {
  if (typeof v !== 'string') return min === 0 ? null : undefined;
  const s = v.trim().replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (s.length < min || s.length > max) return undefined;
  return s || null;
}

// Téléphone au format international. 9 chiffres commençant par 7 ou 3 : numéro sénégalais.
function normaliserTel(v) {
  if (typeof v !== 'string') return null;
  let t = v.replace(/[\s.\-()]/g, '');
  if (t.startsWith('00')) t = '+' + t.slice(2);
  if (/^[37]\d{8}$/.test(t)) t = '+221' + t;
  return /^\+[1-9]\d{7,14}$/.test(t) ? t : null;
}

// Plaque, châssis, IMEI, numéro de série : lettres et chiffres seulement, en majuscules.
const normaliserNumero = (v) => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');

const sansAccents = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// Accuser ou désigner un coupable est réservé à la Police et à la Gendarmerie.
// « On m'a volé ma moto » est accepté ; « ce voleur », « il m'a agressé » ne le sont pas.
const ACCUSATIONS = [
  /\b(voleur|voleuse|voleurs|agresseur|agresseuse|agresseurs|escroc|escrocs|arnaqueur|arnaqueuse|arnaqueurs|violeur|kidnappeur|ravisseur|ravisseuse|malfaiteur|malfaiteurs|bandit|bandits|criminel|criminelle|criminels|delinquant|delinquante|suspect|suspecte|suspects|coupable|coupables|complice|complices|pickpocket|braqueur|braqueurs)\b/,
  /\b(il|elle|ils|elles|cet homme|cette femme|ce monsieur|cette dame|ce garcon|cette fille|ce jeune|cet individu|cette personne|ces individus|ces jeunes|mon voisin|ma voisine|mon ex|le nomme|la nommee)\s+(m'|nous |l'|les |lui )?(a|ont|aurait|auraient)\s+(vole|volee|agresse|agressee|frappe|frappee|escroque|arnaque|viole|violee|menace|kidnappe|enleve|enlevee|poignarde|attaque|tue|blesse|braque|cambriole|depouille)\b/,
  /\b(c'est lui|c'est elle|c'est eux|je l'accuse|j'accuse|je denonce|a denoncer|recherche pour (vol|agression|meurtre|viol|escroquerie))\b/,
];
const accusation = (...textes) => {
  const t = sansAccents(textes.filter(Boolean).join(' \n '));
  return ACCUSATIONS.some((r) => r.test(t));
};

const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('hex');

// Journal des accès sensibles.
// Infalsifiable : chaque ligne est scellée avec la précédente (HMAC). Modifier ou supprimer une ligne
// casse la chaîne, et refaire les sceaux exige SECRET. Une seule instance écrit le journal.
const stmtJournal = db.prepare('INSERT INTO journal (acteur, action, avis_id, detail, cree_le, sceau) VALUES (?, ?, ?, ?, ?, ?)');
const sceller = (precedent, j) => hmac(`${precedent}|${j.acteur}|${j.action}|${j.avis_id ?? ''}|${j.detail ?? ''}|${j.cree_le}`);
// Lignes d'avant le scellement : scellées une seule fois, à l'ajout de la colonne. Ensuite, un sceau
// effacé n'est jamais refait : il reste une rupture.
if (journalAncien) {
  let precedent = '';
  for (const j of db.prepare('SELECT * FROM journal ORDER BY id').all()) {
    precedent = sceller(precedent, j);
    db.prepare('UPDATE journal SET sceau = ? WHERE id = ?').run(precedent, j.id);
  }
}
let dernierSceau = db.prepare('SELECT sceau FROM journal ORDER BY id DESC LIMIT 1').get()?.sceau || '';
function verifierJournal() {
  let precedent = '', lignes = 0;
  for (const j of db.prepare('SELECT * FROM journal ORDER BY id').iterate()) {
    if (j.sceau !== sceller(precedent, j)) return { ok: false, lignes, rupture: j.id };
    precedent = j.sceau;
    lignes++;
  }
  return { ok: true, lignes };
}
const acteur = (req) => (req.org ? `org:${req.org.id} ${req.org.nom}${req.org.agent ? ` · ${req.org.agent}` : ''}`
  : req.admin ? `admin${req.user ? ` ${req.user.telephone}` : ''}`
  : req.user ? `compte:${req.user.id} ${req.user.telephone}` : 'admin');
function journal(req, action, avisId = null, detail = null) {
  const j = { acteur: acteur(req), action, avis_id: avisId, detail, cree_le: new Date().toISOString().slice(0, 19).replace('T', ' ') };
  dernierSceau = sceller(dernierSceau, j);
  stmtJournal.run(j.acteur, action, avisId, detail, j.cree_le, dernierSceau);
}

// ---------- Surveillance des autorités ----------
// Consultations sensibles : plafond par agent sur 24 h glissantes, compté dans le journal (survit aux
// redémarrages). Plafond atteint : refus, journal, SMS aux administrateurs. L'administrateur peut lever la limite.
const PLAFONDS_PRO = {
  consultation_identite: Number(process.env.PRO_DOSSIERS_JOUR) || 20,
  consultation: Number(process.env.PRO_CONFIDENTIELS_JOUR) || 60,
  recherche_visage: Number(process.env.PRO_VISAGES_JOUR) || 30,
};
const LIBELLES_PLAFONDS = { consultation_identite: 'dossiers d\'identité', consultation: 'avis confidentiels', recherche_visage: 'recherches par visage' };
db.exec(`CREATE INDEX IF NOT EXISTS journal_acteur ON journal (acteur, action, cree_le);
  CREATE INDEX IF NOT EXISTS journal_action ON journal (action, detail)`);

// Début du comptage : il y a 24 h, ou la dernière levée de limite par l'administrateur.
const debutComptage = (qui, action) => db.prepare(`SELECT max(datetime('now', '-1 day'), coalesce(max(cree_le), '')) AS t
  FROM journal WHERE action = 'plafond_leve' AND detail = ?`).get(`${qui} · ${action}`).t;
// Un même avis rouvert ne compte qu'une fois.
const consultations = (qui, action, depuis) => db.prepare(`SELECT COUNT(DISTINCT coalesce(avis_id, -id)) AS n FROM journal
  WHERE acteur = ? AND action = ? AND cree_le > ?`).get(qui, action, depuis).n;

function alerterAdmins(message) {
  console.warn(`🚨 ${message}`);
  for (const tel of ADMIN_TELEPHONES) sms.envoyerSms(tel, message).catch((e) => console.error('sms', e.message));
}

// Avant une consultation sensible par une autorité : null si permise, sinon le message de refus.
function plafondAtteint(req, action, avisId = null) {
  if (!req.org) return null;
  const qui = acteur(req);
  const depuis = debutComptage(qui, action);
  const deja = avisId != null && db.prepare(`SELECT 1 FROM journal WHERE acteur = ? AND action = ? AND avis_id = ? AND cree_le > ?`)
    .get(qui, action, avisId, depuis);
  if (deja || consultations(qui, action, depuis) < PLAFONDS_PRO[action]) return null;
  // Une alerte par dépassement (pas une par tentative).
  if (!db.prepare(`SELECT 1 FROM journal WHERE acteur = ? AND action = 'plafond_atteint' AND detail = ? AND cree_le > ?`).get(qui, action, depuis)) {
    journal(req, 'plafond_atteint', null, action);
    alerterAdmins(`ALERTE Avis de recherche : ${qui} a atteint la limite de ${PLAFONDS_PRO[action]} ${LIBELLES_PLAFONDS[action]} en 24 h. Verifiez sur la page admin.`);
  }
  return `Limite atteinte : ${PLAFONDS_PRO[action]} ${LIBELLES_PLAFONDS[action]} en 24 h. L'équipe de la plateforme est prévenue ; appelez-la en cas d'urgence.`;
}

// Cas clos : les données biométriques ne sont plus nécessaires, elles sont effacées.
const effacerVisage = (avisId) => db.prepare('DELETE FROM visages WHERE avis_id = ?').run(avisId);

function decoderJpeg(dataUrl, maxBytes) {
  const m = typeof dataUrl === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  // Vérifie la signature JPEG réelle, pas seulement le type déclaré.
  if (buf.length > maxBytes || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  return buf;
}

const fichiersPhoto = (nom) => [path.join(UPLOAD_DIR, `${nom}.jpg`), path.join(UPLOAD_DIR, `${nom}_m.jpg`)];
const supprimerPhoto = (nom) => nom && fichiersPhoto(nom).forEach((f) => fs.rm(f, { force: true }, () => {}));

// Quotas en mémoire par clé (suffisant pour une instance unique).
function quota(max, fenetreMs) {
  const hits = new Map();
  setInterval(() => hits.clear(), fenetreMs).unref();
  return (cle) => {
    const n = (hits.get(cle) || 0) + 1;
    hits.set(cle, n);
    return n <= max;
  };
}

function limiteur(max, fenetreMs) {
  const autorise = quota(max, fenetreMs);
  return (req, res, next) =>
    // Les organisations partenaires connectées (souvent derrière une même IP) ne sont pas limitées.
    req.org || autorise(req.ip) ? next() : res.status(429).json({ erreur: 'Trop de requêtes. Réessayez plus tard.' });
}

// ---------- Géographie ----------
const arrondir = (x) => Math.round(x * 1000) / 1000; // ~110 m : protège la position exacte

function position(lat, lng) {
  lat = Number(lat); lng = Number(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < ZONE.latMin || lat > ZONE.latMax || lng < ZONE.lngMin || lng > ZONE.lngMax) return null;
  return { lat: arrondir(lat), lng: arrondir(lng) };
}

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Rectangle englobant un cercle : préfiltre rapide par index avant le calcul exact.
function boite({ lat, lng }, km) {
  const dLat = km / 111;
  const dLng = km / (111 * Math.cos((lat * Math.PI) / 180));
  return [lat - dLat, lat + dLat, lng - dLng, lng + dLng];
}

// ---------- Alertes push ----------
const quotaDiffusion = quota(3, 24 * 60 * 60 * 1000); // 3 alertes de zone par jour et par IP

function hotePushAutorise(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.some((h) => (h.startsWith('.') ? u.hostname.endsWith(h) : u.hostname === h));
  } catch { return false; }
}

// Envoie une notification ; supprime l'abonnement s'il n'existe plus côté navigateur (404/410).
async function envoyerPush(sub, payload, urgency = 'normal') {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
      TTL: 24 * 60 * 60, urgency, timeout: 10_000,
    });
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      db.prepare('DELETE FROM abonnements WHERE endpoint = ?').run(sub.endpoint);
      db.prepare('DELETE FROM suivi_famille WHERE endpoint = ?').run(sub.endpoint);
      db.prepare('DELETE FROM abonnements_org WHERE endpoint = ?').run(sub.endpoint);
    } else console.error('push', err.statusCode || err.message);
  }
}

// Prévient les appareils de la famille qui suivent cet avis (témoignage, suivi officiel, rapprochement…).
function notifierFamille(avisId, payload, urgency = 'high') {
  const subs = db.prepare('SELECT * FROM suivi_famille WHERE avis_id = ?').all(avisId);
  Promise.allSettled(subs.map((s) => envoyerPush(s, { url: `/#/avis/${avisId}`, tag: `famille-${avisId}`, ...payload }, urgency)))
    .catch(() => {});
  return subs.length;
}

// Prévient les autorités compétentes pour la zone de l'avis (avis à vérifier, correspondance de visage…).
function alerterAutorites(a, payload, urgency = 'high', types = ORG_TYPES) {
  const subs = db.prepare(`SELECT o.lat AS olat, o.lng AS olng, o.rayon_km, o.type, s.* FROM abonnements_org s
    JOIN organisations o ON o.id = s.org_id WHERE o.actif = 1`).all()
    .filter((s) => types.includes(s.type) && (!s.rayon_km || a.lat == null || distanceKm({ lat: s.olat, lng: s.olng }, a) <= s.rayon_km));
  Promise.allSettled(subs.map((s) => envoyerPush(s, { url: '/#/pro', tag: `pro-${a.id}`, ...payload }, urgency))).catch(() => {});
  return subs.length;
}

function destinataires(a) {
  // Jamais d'alerte publique pour une personne trouvée, un avis non vérifié ou un suspect.
  if (a.prive || !a.verifie || !TYPES_ALERTES.includes(a.type)) return [];
  const max = RAYONS_KM.at(-1);
  const proches = new Map();
  for (const s of db.prepare('SELECT * FROM abonnements WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?').all(...boite(a, max))) {
    if (!s.types.split(',').includes(a.type)) continue;
    const d = distanceKm(a, s);
    if (d > s.rayon_km) continue;
    // Un appareil abonné à plusieurs zones ne reçoit qu'une notification.
    if (!proches.has(s.endpoint) || proches.get(s.endpoint).d > d) proches.set(s.endpoint, { s, d });
  }
  return [...proches.values()];
}

async function diffuser(a, liste) {
  const icones = { personne: '🚨', animal: '🐾', objet: '📦', vehicule: '🚗' };
  const noms = { personne: 'Personne', animal: 'Animal', objet: 'Objet', vehicule: 'Véhicule' };
  const etats = { perdu: a.type === 'personne' ? 'disparue' : 'perdu', trouve: 'trouvé', vole: 'volé' };
  const titre = `${icones[a.type]} ${noms[a.type]} ${etats[a.statut]}`.replace('Personne trouvé', 'Personne trouvée');
  const urgence = a.type === 'personne' && a.statut === 'perdu' ? 'high' : 'normal';
  for (let i = 0; i < liste.length; i += 50) {
    await Promise.allSettled(liste.slice(i, i + 50).map(({ s, d }) => envoyerPush(s, {
      title: `${titre} — ${a.ville}`,
      body: `${a.titre}${d < 1 ? ' · à moins d\'1 km' : ` · à ${Math.round(d)} km`} de votre zone « ${s.zone} »`,
      url: `/avis/${a.id}`,
      tag: `avis-${a.id}`,
      image: a.photo ? `/uploads/${a.photo}.jpg` : undefined,
    }, urgence)));
  }
}

// Envoie les alertes de zone d'un avis (à la publication, ou à sa vérification par une autorité).
function lancerDiffusion(a, req) {
  let liste = destinataires(a);
  if (liste.length && req && !req.org && !quotaDiffusion(req.ip)) liste = [];
  if (liste.length) diffuser(a, liste).catch((err) => console.error('diffusion', err));
  return liste.length;
}

// ---------- Recherche visuelle (objets, animaux, véhicules) ----------
const TYPES_VISUELS = ['objet', 'animal', 'vehicule'];

// Calcule l'empreinte de la photo, puis prévient les propriétaires d'objets perdus qui ressemblent à un objet trouvé.
async function indexerPhoto(a) {
  const v = await vision.empreinte(fs.readFileSync(fichiersPhoto(a.photo)[1]));
  db.prepare('INSERT OR REPLACE INTO empreintes (avis_id, vecteur) VALUES (?, ?)').run(a.id, vision.versBlob(v));
  if (a.statut !== 'trouve') return;
  for (const r of ressemblances(v, { type: a.type, statut: 'perdu', exclure: a.id })) {
    if (r.score < SEUIL_ALERTE_OBJET) break;
    notifierFamille(r.id, {
      title: { animal: '🐾 Un animal qui ressemble au vôtre a été trouvé', vehicule: '🚗 Un véhicule qui ressemble au vôtre a été trouvé' }[a.type]
        || '📦 Un objet qui ressemble au vôtre a été trouvé',
      body: `${a.titre} — ${a.ville}. Vérifiez la photo.`,
      url: `/avis/${a.id}`,
      tag: `ressemblance-${r.id}-${a.id}`,
    }, 'normal');
  }
}

function ressemblances(v, { type, statut, exclure = 0, limite = 12 }) {
  const where = [VISIBLE, 'resolu = 0', 'avis.id != ?'];
  const params = [exclure];
  if (TYPES_VISUELS.includes(type)) { where.push('type = ?'); params.push(type); } else where.push(`type IN ('objet','animal','vehicule')`);
  if (STATUTS.includes(statut)) { where.push('statut = ?'); params.push(statut); }
  const rows = db.prepare(`SELECT ${PUBLIC_COLS}, e.vecteur FROM avis JOIN empreintes e ON e.avis_id = avis.id
    WHERE ${where.join(' AND ')}`).all(...params);
  return rows
    .map(({ vecteur, ...a }) => ({ ...a, score: vision.similarite(v, vision.depuisBlob(vecteur)) }))
    .filter((a) => a.score >= SEUIL_RESSEMBLANCE)
    .sort((x, y) => y.score - x.score)
    .slice(0, limite);
}

// ---------- Reconnaissance faciale ----------
// Règles de sécurité :
// - autorités habilitées : recherche dans toutes les personnes disparues et trouvées (indices à vérifier) ;
// - citoyens à l'identité vérifiée : seulement parmi les disparitions vérifiées et déjà publiques, avec des
//   exigences strictes (2 photos nettes, seuil serré, aucun résultat en cas de doute) ; chaque recherche est
//   journalisée avec l'identité du demandeur et toute correspondance alerte les autorités ;
// - jamais de recherche dans les signalements confidentiels (personnes trouvées) ni dans les avis non vérifiés ;
// - un résultat n'est qu'un indice : l'identité se confirme en personne ;
// - seul le descripteur numérique est conservé, et il est effacé quand le cas est clos.
const lireVisage = (id) => {
  const r = db.prepare('SELECT descripteur FROM visages WHERE avis_id = ?').get(id);
  return r ? vision.depuisBlob(r.descripteur) : null;
};

// Personnes (disparues ou trouvées) dont le visage ressemble au descripteur donné.
function visagesProches(d, { statut, exclure = 0, limite = 10 }) {
  return db.prepare(`SELECT ${ALL_COLS}, v.descripteur FROM avis JOIN visages v ON v.avis_id = avis.id
      WHERE type = 'personne' AND statut = ? AND resolu = 0 AND masque = 0 AND avis.id != ?`).all(statut, exclure)
    .map(({ descripteur, ...a }) => ({ ...a, visage_distance: Math.round(vision.distanceVisage(d, vision.depuisBlob(descripteur)) * 100) / 100 }))
    .filter((a) => a.visage_distance < SEUIL_VISAGE)
    .sort((x, y) => x.visage_distance - y.visage_distance)
    .slice(0, limite);
}

// Analyse la photo d'une personne. visage : 0 = aucun visage net, 1 = analysé, 2 = plusieurs visages,
// 3 = visage inexploitable (trop petit, flou, de profil ou penché).
async function indexerVisage(a, { alerter = true } = {}) {
  const { nb, descripteur } = await vision.visage(fs.readFileSync(fichiersPhoto(a.photo)[0]));
  db.prepare('UPDATE avis SET visage = ? WHERE id = ?').run(descripteur ? 1 : nb === 0 ? 0 : nb > 1 ? 2 : 3, a.id);
  if (!descripteur) return effacerVisage(a.id);
  db.prepare('INSERT OR REPLACE INTO visages (avis_id, descripteur) VALUES (?, ?)').run(a.id, vision.versBlob(descripteur));
  if (!alerter) return;
  const fort = visagesProches(descripteur, { statut: a.statut === 'trouve' ? 'perdu' : 'trouve', exclure: a.id })
    .filter((x) => x.visage_distance < SEUIL_VISAGE_FORT);
  if (fort.length) {
    // Pas de nom ni de photo dans la notification : seulement une invitation à vérifier.
    alerterAutorites(a, { title: '⚠️ Correspondance possible à vérifier', body: `Une ressemblance de visage concerne un avis à ${a.ville}. Ouvrez votre tableau de bord.` },
      'high', ORG_SENSIBLES);
  }
}

// Méthode de calcul changée (ex. redressement du visage) : tous les visages en cours sont recalculés.
async function reindexerVisages() {
  if (db.prepare('PRAGMA user_version').get().user_version >= vision.VERSION_VISAGE) return;
  const liste = db.prepare(`SELECT id, photo FROM avis WHERE type = 'personne' AND resolu = 0 AND photo IS NOT NULL`).all();
  for (const a of liste) await indexerVisage(a, { alerter: false }).catch((err) => console.error('visage', a.id, err.message));
  db.exec(`PRAGMA user_version = ${vision.VERSION_VISAGE}`);
  if (liste.length) console.log(`${liste.length} visage(s) recalculé(s).`);
}

// Recherche citoyenne : disparitions vérifiées et publiques seulement. Pour chaque avis, on retient la plus
// mauvaise des deux distances (les deux photos doivent ressembler). Renvoie { avis, distance } ou un refus.
function correspondanceCitoyenne(descripteurs) {
  const classes = db.prepare(`SELECT avis.id, v.descripteur FROM avis JOIN visages v ON v.avis_id = avis.id
      WHERE type = 'personne' AND statut = 'perdu' AND resolu = 0 AND ${VISIBLE}`).all()
    .map((r) => {
      const g = vision.depuisBlob(r.descripteur);
      return { id: r.id, distance: Math.max(...descripteurs.map((d) => vision.distanceVisage(d, g))) };
    })
    .sort((x, y) => x.distance - y.distance);
  const [premier, second] = classes;
  if (!premier || premier.distance >= SEUIL_VISAGE_CITOYEN) return { avis: null };
  // Deux avis presque aussi ressemblants : trop incertain pour un citoyen.
  if (second && second.distance - premier.distance < MARGE_VISAGE_CITOYEN) return { avis: null, ambigu: true, premier };
  return { avis: stmt.avisVisible.get(premier.id), distance: premier.distance };
}

// ---------- Rapprochement personnes trouvées ↔ disparues ----------
// Score sur 100 : sexe, âge, taille, distance et dates compatibles. Les incompatibilités nettes excluent,
// sauf si le visage est très ressemblant (âge et taille d'une personne trouvée ne sont que des estimations).
// Le visage ajoute jusqu'à 50 points.
function candidats(t, limite = 5) {
  const vt = lireVisage(t.id);
  const where = [`type = 'personne'`, `statut = 'perdu'`, 'resolu = 0', 'masque = 0'];
  const params = [];
  // Avec un visage, on cherche dans tout le pays : la personne a pu être emmenée loin.
  if (t.lat != null && !vt) { where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'); params.push(...boite(t, 150)); }
  const jour = (d) => Date.parse(String(d).slice(0, 10)) / 864e5;
  return db.prepare(`SELECT ${ALL_COLS}, v.descripteur FROM avis LEFT JOIN visages v ON v.avis_id = avis.id
      WHERE ${where.join(' AND ')} LIMIT 5000`).all(...params)
    .map(({ descripteur, ...p }) => {
      const dv = vt && descripteur ? vision.distanceVisage(vt, vision.depuisBlob(descripteur)) : null;
      const visageFort = dv != null && dv < SEUIL_VISAGE_FORT;
      let score = 0;
      let exclu = false;
      if (t.sexe && p.sexe) { if (t.sexe !== p.sexe) exclu = true; else score += 25; }
      if (t.age != null && p.age != null) {
        const ecart = Math.abs(t.age - p.age);
        if (ecart > 8) exclu = true; else score += 25 * (1 - ecart / 8);
      }
      if (t.taille_cm && p.taille_cm) {
        const ecart = Math.abs(t.taille_cm - p.taille_cm);
        if (ecart > 25) exclu = true; else score += 10 * Math.max(0, 1 - ecart / 15);
      }
      const km = t.lat != null && p.lat != null ? distanceKm(t, p) : null;
      if (km != null) score += 25 * Math.max(0, 1 - km / 100);
      if (km != null && km > 150 && !visageFort) return null;
      const jours = jour(t.date_evenement) - jour(p.date_evenement);
      if (jours < -2) exclu = true; // trouvé avant d'avoir disparu
      else score += 15 * Math.max(0, 1 - jours / 180);
      if (exclu && !visageFort) return null;
      const bonus = dv == null ? 0 : 50 * Math.min(1, Math.max(0, (SEUIL_VISAGE - dv) / (SEUIL_VISAGE - 0.35)));
      return {
        ...p, score: Math.round(score), score_total: Math.round(score + bonus),
        visage_distance: dv == null ? null : Math.round(dv * 100) / 100,
        distance_km: km == null ? null : Math.round(km * 10) / 10,
      };
    })
    .filter(Boolean)
    .sort((x, y) => y.score_total - x.score_total)
    .slice(0, limite);
}

// Personnes trouvées en attente (dans une zone, ou partout) avec leurs disparitions candidates.
function aRapprocher(org) {
  const where = [`type = 'personne'`, `statut = 'trouve'`, 'resolu = 0', 'masque = 0'];
  const params = [];
  if (org?.rayon_km) { where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'); params.push(...boite(org, org.rayon_km)); }
  return db.prepare(`SELECT ${ALL_COLS} FROM avis WHERE ${where.join(' AND ')} ORDER BY avis.cree_le DESC LIMIT 100`).all(...params)
    .filter((t) => !org?.rayon_km || distanceKm(org, t) <= org.rayon_km)
    .map((t) => ({ ...t, candidats: candidats(t) }));
}

// L'autorité indique que la personne est retrouvée : la recherche reste ouverte tant que la famille
// n'a pas confirmé elle-même sur le site (a_confirmer = 1). Le signalement « trouvé » est traité.
function confirmerRapprochement(req, perduId, trouveId) {
  const org = req.org || null;
  const p = stmt.avisComplet.get(perduId);
  const t = stmt.avisComplet.get(trouveId);
  if (!p || !t || p.type !== 'personne' || t.type !== 'personne' || p.statut !== 'perdu' || t.statut !== 'trouve'
    || p.resolu || t.resolu || p.masque) return 'Rapprochement impossible.';
  // Un avis non vérifié peut être un faux, déposé pour localiser un enfant : jamais de « retrouvé » sans vérification.
  if (!p.verifie) return 'Vérifiez d\'abord l\'identité du déclarant de cette disparition (avis en attente).';
  db.prepare('INSERT INTO rapprochements (perdu_id, trouve_id, org_id) VALUES (?, ?, ?)').run(p.id, t.id, org?.id ?? null);
  db.prepare('UPDATE avis SET a_confirmer = 1, protege = 1 WHERE id = ?').run(p.id);
  db.prepare('UPDATE avis SET resolu = 1, protege = 1 WHERE id = ?').run(t.id);
  effacerVisage(t.id);
  const contact = org ? `${org.nom}, ${org.telephone}` : 'la police (17)';
  if (org) {
    db.prepare(`INSERT INTO suivis (avis_id, org_id, action, message) VALUES (?, ?, 'retrouve', ?)`)
      .run(p.id, org.id, `Personne peut-être retrouvée. Contact : ${contact}. La famille doit confirmer sur le site.`);
  }
  journal(req, 'rapprochement', p.id, `trouvé #${t.id}`);
  notifierFamille(p.id, {
    title: '🎉 Votre proche a peut-être été retrouvé(e)',
    body: `Contactez ${contact}, puis confirmez sur le site. Sans confirmation, la recherche continue.`,
  });
  return null;
}

const echapperHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- Application ----------
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; " +
      "connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.get('/healthz', (req, res) => {
  db.prepare('SELECT 1').get();
  res.json({ ok: true });
});

// Anti-CSRF : toute écriture doit être du JSON (un formulaire d'un autre site ne peut pas en envoyer).
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && !/^application\/json\b/i.test(req.get('Content-Type') || '')) {
    return res.status(415).json({ erreur: 'Requête invalide.' });
  }
  res.set('Cache-Control', 'no-store');
  next();
});
const json = express.json({ limit: '5mb' });
const jsonIdentite = express.json({ limit: '12mb' }); // pièce + selfies : 5 photos
app.use('/api', (req, res, next) => (req.path === '/identite' ? next() : json(req, res, next)));

// ---------- Session des organisations partenaires ----------
function lireCookie(req, nom) {
  const c = (req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(nom + '='));
  try { return c ? decodeURIComponent(c.slice(nom.length + 1)) : null; } catch { return null; }
}
const stmtSession = db.prepare(`SELECT o.*, s.agent FROM sessions s JOIN organisations o ON o.id = s.org_id
  WHERE s.token_hash = ? AND s.expire_le > datetime('now') AND o.actif = 1 AND s.agent IS NOT NULL`);
const stmtSessionCompte = db.prepare(`SELECT u.* FROM sessions_compte s JOIN utilisateurs u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.expire_le > datetime('now') AND u.bloque = 0`);
app.use('/api', (req, res, next) => {
  const t = lireCookie(req, 'session');
  req.org = t ? stmtSession.get(sha256(t).toString('hex')) || null : null;
  const c = lireCookie(req, 'compte');
  req.user = c ? stmtSessionCompte.get(sha256(c).toString('hex')) || null : null;
  next();
});
// Gros envoi accepté seulement d'un compte connecté (pas de 12 Mo anonymes).
app.use('/api/identite', (req, res, next) => (req.user ? jsonIdentite(req, res, next)
  : res.status(401).json({ erreur: 'Connexion requise.', connexion: true })));

// ---------- Comptes citoyens : identité vérifiée par SMS ----------
// Au Sénégal, chaque carte SIM est enregistrée avec une pièce d'identité : un numéro vérifié rattache
// chaque avis à une personne réelle, que la justice peut identifier en cas d'abus. Gratuit pour l'usager.
const quotaCodesParTel = quota(3, 15 * 60 * 1000);
// Plafond par jour : limite les essais de code sur un même numéro (5 essais × 10 codes) et le coût des SMS.
const quotaCodesParTelJour = quota(10, 24 * 60 * 60 * 1000);
const quotaSmsJour = quota(Number(process.env.SMS_MAX_JOUR) || 3000, 24 * 60 * 60 * 1000);
// Indicatifs acceptés (anti-fraude aux SMS internationaux surtaxés). Par défaut : Sénégal.
const INDICATIFS_SMS = (process.env.SMS_INDICATIFS || '+221').split(',').map((x) => x.trim()).filter(Boolean);
const stmtIdentite = db.prepare('SELECT statut, motif FROM identites WHERE user_id = ?');
const comptePublic = (u) => {
  const i = stmtIdentite.get(u.id);
  return { id: u.id, nom: u.nom, telephone: u.telephone, identite: i?.statut || null, identite_motif: i?.statut === 'refuse' ? i.motif : null,
    verification_externe: smile.actif ? 'Smile ID' : null };
};

// Code à 6 chiffres par SMS (10 min, 5 essais) : comptes citoyens et agents des autorités.
// Renvoient null si tout va bien, sinon [statut HTTP, message].
async function envoyerCode(tel, message) {
  if (!quotaCodesParTel(tel)) return [429, 'Trop de codes demandés pour ce numéro. Réessayez dans 15 minutes.'];
  if (!quotaCodesParTelJour(tel)) return [429, 'Trop de codes demandés pour ce numéro aujourd\'hui. Réessayez demain.'];
  if (!quotaSmsJour('global')) return [503, 'Service très sollicité. Réessayez plus tard.'];
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  db.prepare(`INSERT OR REPLACE INTO codes_sms (telephone, code_hash, expire_le, essais)
    VALUES (?, ?, datetime('now', '+10 minutes'), 0)`).run(tel, hmac(`${tel}:${code}`));
  try {
    await sms.envoyerSms(tel, message(code));
  } catch (err) {
    console.error('sms', err.message);
    db.prepare('DELETE FROM codes_sms WHERE telephone = ?').run(tel);
    return [503, 'Envoi du SMS impossible pour le moment. Réessayez plus tard.'];
  }
  return null;
}

function verifierCode(tel, saisi) {
  const code = typeof saisi === 'string' ? saisi.replace(/\s/g, '') : '';
  const row = tel && db.prepare("SELECT * FROM codes_sms WHERE telephone = ? AND expire_le > datetime('now')").get(tel);
  if (!row || !/^\d{6}$/.test(code)) return [400, 'Code invalide ou expiré. Demandez un nouveau code.'];
  if (!crypto.timingSafeEqual(Buffer.from(row.code_hash, 'hex'), Buffer.from(hmac(`${tel}:${code}`), 'hex'))) {
    // 5 essais au maximum par code : deviner un code à 6 chiffres devient impossible.
    if (row.essais + 1 >= 5) db.prepare('DELETE FROM codes_sms WHERE telephone = ?').run(tel);
    else db.prepare('UPDATE codes_sms SET essais = essais + 1 WHERE telephone = ?').run(tel);
    return [400, 'Code incorrect.'];
  }
  return null;
}
const smsAccepte = (tel) => INDICATIFS_SMS.some((i) => tel.startsWith(i));

app.post('/api/compte/code', limiteur(10, 60 * 60 * 1000), async (req, res) => {
  const tel = normaliserTel(req.body?.telephone);
  if (!tel) return res.status(400).json({ erreur: 'Numéro de téléphone invalide.' });
  if (!smsAccepte(tel)) return res.status(400).json({ erreur: 'Seuls les numéros sénégalais sont acceptés.' });
  if (db.prepare('SELECT 1 FROM utilisateurs WHERE telephone = ? AND bloque = 1').get(tel)) {
    return res.status(403).json({ erreur: 'Ce compte est suspendu. Contactez l\'équipe de la plateforme.' });
  }
  const echec = await envoyerCode(tel, (code) => `Avis de recherche : votre code est ${code}. Ne le communiquez a personne, meme a un agent.`);
  if (echec) return res.status(echec[0]).json({ erreur: echec[1] });
  res.json({ ok: true, telephone: tel });
});

app.post('/api/compte/connexion', limiteur(30, 15 * 60 * 1000), (req, res) => {
  const tel = normaliserTel(req.body?.telephone);
  const echec = verifierCode(tel, req.body?.code);
  if (echec) return res.status(echec[0]).json({ erreur: echec[1] });
  let u = db.prepare('SELECT * FROM utilisateurs WHERE telephone = ?').get(tel);
  if (u?.bloque) return res.status(403).json({ erreur: 'Ce compte est suspendu.' });
  if (!u) {
    // Nouveau compte : prénom et nom obligatoires (le code reste valable le temps de les saisir).
    const nom = texte(req.body?.nom, { min: 3, max: 80 });
    if (!nom || !/\S+\s+\S+/.test(nom)) return res.status(400).json({ erreur: 'Indiquez votre prénom et votre nom.', nom_requis: true });
    const { lastInsertRowid } = db.prepare('INSERT INTO utilisateurs (telephone, nom) VALUES (?, ?)').run(tel, nom);
    u = db.prepare('SELECT * FROM utilisateurs WHERE id = ?').get(Number(lastInsertRowid));
  }
  db.prepare('DELETE FROM codes_sms WHERE telephone = ?').run(tel);
  db.prepare("DELETE FROM sessions_compte WHERE expire_le <= datetime('now')").run();
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO sessions_compte (token_hash, user_id, expire_le) VALUES (?, ?, datetime('now', '+${SESSION_COMPTE_JOURS} days'))`)
    .run(sha256(token).toString('hex'), u.id);
  res.cookie('compte', token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: SESSION_COMPTE_JOURS * 864e5 });
  res.json(comptePublic(u));
});

app.get('/api/compte/moi', (req, res) => res.json(req.user ? comptePublic(req.user) : null));

app.post('/api/compte/deconnexion', (req, res) => {
  const c = lireCookie(req, 'compte');
  if (c) db.prepare('DELETE FROM sessions_compte WHERE token_hash = ?').run(sha256(c).toString('hex'));
  res.clearCookie('compte', { path: '/' }).json({ ok: true });
});

// Transparence : le citoyen voit qui a consulté son dossier d'identité. Organisation et date seulement,
// jamais le numéro de l'agent (sécurité des agents).
const ACCES_IDENTITE = {
  consultation_identite: 'a consulté votre dossier d\'identité',
  image_identite: 'a vu les photos de votre dossier',
  consultation_identites: 'a ouvert votre dossier pour le vérifier',
  identite_verifiee: 'a validé votre identité',
  identite_refusee: 'a refusé votre identité',
};
app.get('/api/compte/acces', (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Connexion requise.', connexion: true });
  const c = `compte:${req.user.id}`;
  const actions = Object.keys(ACCES_IDENTITE);
  // detail : « compte:5 », « compte:5 · … » ou une liste « compte:1, compte:5 ».
  const lignes = db.prepare(`SELECT acteur, action, cree_le FROM journal WHERE action IN (${actions.map(() => '?').join(', ')})
    AND (detail LIKE ? OR ', ' || detail || ',' LIKE ?) ORDER BY id DESC LIMIT 500`).all(...actions, `${c} · %`, `%, ${c},%`);
  const orgs = new Map(db.prepare('SELECT id, nom, type FROM organisations').all().map((o) => [o.id, o]));
  // Enquête en cours : consultations Police/Gendarmerie masquées depuis 1 h avant son ouverture, jusqu'à sa fin.
  const masqueDepuis = db.prepare(`SELECT datetime(min(debut), '-1 hour') AS t FROM enquetes WHERE user_id = ? AND fin > datetime('now')`)
    .get(req.user.id).t;
  const acces = [];
  const vus = new Set();
  for (const l of lignes) {
    const m = /^org:(\d+) /.exec(l.acteur);
    const o = m && orgs.get(Number(m[1]));
    if (masqueDepuis && ORG_SUSPECTS.includes(o?.type) && l.action.endsWith('_identite') && l.cree_le >= masqueDepuis) continue;
    const qui = o ? { type: o.type, nom: o.nom } : l.acteur.startsWith('admin') ? { type: 'plateforme', nom: 'Équipe de la plateforme' } : null;
    const cle = qui && `${qui.nom}|${l.action}|${l.cree_le.slice(0, 15)}`; // une ligne par organisation, action et 10 min
    if (!qui || vus.has(cle)) continue;
    vus.add(cle);
    acces.push({ quand: l.cree_le, ...qui, quoi: ACCES_IDENTITE[l.action] });
  }
  const s = lireSmile(stmtIdentiteComplete.get(req.user.id));
  if (s?.envoye_le) {
    acces.push({ quand: s.envoye_le.slice(0, 19).replace('T', ' '), type: 'prestataire', nom: 'Smile ID (prestataire)', quoi: 'a reçu votre pièce et votre selfie pour contrôle' });
  }
  res.json(acces.sort((x, y) => (x.quand < y.quand ? 1 : -1)).slice(0, 100));
});

// Consultation jugée anormale par le citoyen : journalisée, administrateurs prévenus par SMS.
const quotaContestations = quota(3, 24 * 60 * 60 * 1000);
app.post('/api/compte/acces/signalement', (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Connexion requise.', connexion: true });
  const champs = ['nom', 'quoi', 'quand'].map((k) => texte(req.body?.[k], { min: 1, max: 120 }));
  if (champs.some((v) => !v)) return res.status(400).json({ erreur: 'Consultation invalide.' });
  if (!quotaContestations(req.user.id)) return res.status(429).json({ erreur: 'Trois signalements par jour au maximum. Appelez l\'équipe de la plateforme.' });
  journal(req, 'acces_conteste', null, champs.join(' · '));
  alerterAdmins(`Avis de recherche : le compte ${req.user.id} signale une consultation anormale de son dossier (${champs[0]}, ${champs[2]}). Verifiez le journal.`);
  res.json({ ok: true });
});

app.get('/api/compte/avis', (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Connexion requise.' });
  res.json(db.prepare(`SELECT ${ALL_COLS}, masque FROM avis WHERE user_id = ? ORDER BY avis.cree_le DESC LIMIT 200`).all(req.user.id));
});

// ---------- Vérifier avant d'acheter (anti-recel) ----------
// Numéro complet obligatoire : on ne peut pas parcourir la liste des numéros, seulement vérifier le sien.
app.get('/api/verifier', limiteur(30, 60 * 60 * 1000), (req, res) => {
  const n = normaliserNumero(req.query.numero);
  if (n.length < 5 || n.length > 30) return res.status(400).json({ erreur: 'Saisissez la plaque, le numéro de châssis ou l\'IMEI en entier.' });
  res.json(db.prepare(`SELECT avis.id, type, statut, titre, ville, date_evenement, immatriculation FROM avis
    WHERE ${VISIBLE} AND resolu = 0 AND statut IN ('vole', 'perdu') AND (immat_norm = ? OR serie_norm = ?) LIMIT 5`).all(n, n));
});

// ---------- Vérification d'identité (obligatoire pour publier) ----------
// Empêche qu'une personne mal intentionnée publie un faux avis pour récupérer un enfant.
// Pièce d'identité (recto, verso), selfie de face, selfie tête tournée (pas une simple photo imprimée),
// selfie en tenant la pièce, adresse. Contrôles automatiques + décision humaine (admin ou autorité).
const PIECES = { cni: 'Carte d\'identité CEDEAO', passeport: 'Passeport', permis: 'Permis de conduire', sejour: 'Carte de séjour ou consulaire' };
const PIECES_RECTO_VERSO = ['cni', 'permis', 'sejour'];
const IMAGES_IDENTITE = ['recto', 'verso', 'selfie', 'profil', 'tenue'];
const quotaIdentite = quota(5, 24 * 60 * 60 * 1000);
const stmtIdentiteComplete = db.prepare('SELECT * FROM identites WHERE user_id = ?');
const arrondi = (x) => (x == null ? null : Math.round(x * 100) / 100);

function lireIdentite(userId) {
  const r = stmtIdentiteComplete.get(userId);
  if (!r) return null;
  return { user_id: r.user_id, statut: r.statut, motif: r.motif, soumis_le: r.soumis_le, decide_le: r.decide_le, decide_par: r.decide_par,
    donnees: JSON.parse(dechiffrer(r.donnees).toString('utf8')), controles: JSON.parse(r.controles),
    images: Object.keys(JSON.parse(r.fichiers)), smile: lireSmile(r) };
}

// ---------- Smile ID (contrôle externe de la pièce, consultatif) ----------
const lireSmile = (r) => (r?.smile ? JSON.parse(dechiffrer(r.smile).toString('utf8')) : null);

// N'écrit que si le dossier attend encore ce travail : un dossier renvoyé entre-temps n'est pas écrasé.
function majSmile(userId, jobId, maj) {
  const s = lireSmile(stmtIdentiteComplete.get(userId));
  const champs = s?.job_id === jobId && maj(s);
  if (champs) db.prepare('UPDATE identites SET smile = ? WHERE user_id = ?').run(chiffrer(Buffer.from(JSON.stringify({ ...s, ...champs }))), userId);
}

function envoyerSmile(userId, images) {
  const jobId = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE identites SET smile = ? WHERE user_id = ?')
    .run(chiffrer(Buffer.from(JSON.stringify({ job_id: jobId, statut: 'envoi', envoye_le: new Date().toISOString() }))), userId);
  smile.soumettre(String(userId), jobId, images)
    .then(() => majSmile(userId, jobId, (s) => s.statut === 'envoi' && { statut: 'envoye' }))
    .catch((e) => {
      console.error('smile :', e.message);
      majSmile(userId, jobId, (s) => s.statut === 'envoi' && { statut: 'erreur', erreur: String(e.message).slice(0, 200) });
    });
}

async function actualiserSmile(userId, jobId) {
  const r = await smile.resultat(String(userId), jobId);
  if (r) majSmile(userId, jobId, () => r);
}

// Au démarrage : un résultat arrivé pendant un arrêt est relu ; un envoi coupé par l'arrêt est signalé.
function reprendreSmile() {
  for (const { user_id: id } of db.prepare(`SELECT user_id FROM identites WHERE statut = 'en_attente' AND smile IS NOT NULL`).all()) {
    const s = lireSmile(stmtIdentiteComplete.get(id));
    if (s.statut === 'envoye') actualiserSmile(id, s.job_id).catch((e) => console.error('smile :', e.message));
    if (s.statut === 'envoi') majSmile(id, s.job_id, () => ({ statut: 'erreur', erreur: 'Envoi interrompu par un redémarrage.' }));
  }
}

function imageIdentite(userId, cle) {
  const r = stmtIdentiteComplete.get(userId);
  const nom = r && IMAGES_IDENTITE.includes(cle) ? JSON.parse(r.fichiers)[cle] : null;
  return nom ? dechiffrer(fs.readFileSync(path.join(IDENTITES_DIR, nom))) : null;
}

// Identité validée : les avis du compte en attente sont publiés (les disparitions restent soumises à la Police).
function deciderIdentite(req, userId, verifie, motif = null) {
  const r = stmtIdentiteComplete.get(userId);
  if (!r) return 'Identité introuvable.';
  if (r.statut !== 'en_attente') return 'Cette identité a déjà été traitée.';
  db.prepare(`UPDATE identites SET statut = ?, motif = ?, decide_le = datetime('now'), decide_par = ? WHERE user_id = ?`)
    .run(verifie ? 'verifie' : 'refuse', motif, acteur(req), userId);
  journal(req, verifie ? 'identite_verifiee' : 'identite_refusee', null, `compte:${userId}${motif ? ` · ${motif}` : ''}`);
  const u = db.prepare('SELECT telephone FROM utilisateurs WHERE id = ?').get(userId);
  if (verifie) {
    const { nom } = JSON.parse(dechiffrer(r.donnees).toString('utf8'));
    db.prepare('UPDATE utilisateurs SET nom = ? WHERE id = ?').run(nom, userId);
    const attente = db.prepare(`SELECT id FROM avis WHERE user_id = ? AND verifie = 0 AND masque = 0 AND resolu = 0
      AND NOT (type = 'personne' AND statut = 'perdu')`).all(userId);
    for (const { id } of attente) {
      db.prepare('UPDATE avis SET verifie = 1 WHERE id = ?').run(id);
      lancerDiffusion(stmt.avisComplet.get(id), null);
    }
  }
  sms.envoyerSms(u.telephone, verifie
    ? 'Avis de recherche : votre identite est verifiee. Vous pouvez publier vos avis.'
    : `Avis de recherche : verification d'identite refusee (${motif}). Vous pouvez recommencer sur le site.`).catch((e) => console.error('sms', e.message));
  return null;
}

app.post('/api/identite', limiteur(30, 24 * 60 * 60 * 1000), async (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Connexion requise.', connexion: true });
  const avant = stmtIdentiteComplete.get(req.user.id);
  if (avant?.statut === 'verifie') return res.status(409).json({ erreur: 'Votre identité est déjà vérifiée.' });
  if (avant?.statut === 'en_attente') return res.status(409).json({ erreur: 'Votre vérification est en cours.' });
  const b = req.body || {};
  const naissance = /^\d{4}-\d{2}-\d{2}$/.test(b.naissance) && !isNaN(Date.parse(b.naissance)) ? b.naissance : null;
  const age = naissance && (Date.now() - Date.parse(naissance)) / (365.25 * 864e5);
  const nom = texte(b.nom, { min: 5, max: 80 });
  const numero = normaliserNumero(b.piece_numero);
  const champs = {
    nom: nom && /\S+\s+\S+/.test(nom) ? nom : undefined,
    naissance: age >= 18 && age <= 110 ? naissance : undefined,
    adresse: texte(b.adresse, { min: 5, max: 200 }) || undefined,
    ville: texte(b.ville, { min: 2, max: 80 }) || undefined,
    piece_type: PIECES[b.piece_type] ? b.piece_type : undefined,
    piece_numero: numero.length >= 5 && numero.length <= 25 ? String(b.piece_numero).trim().toUpperCase() : undefined,
    consentement: b.consentement === true ? true : undefined,
  };
  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  if (age != null && age < 18) {
    return res.status(400).json({ erreur: 'Il faut être majeur (18 ans) pour publier un avis. Demandez à un parent ou appelez le 116.', champs: ['naissance'] });
  }
  const images = {};
  for (const cle of IMAGES_IDENTITE) {
    if (!b[cle] && (cle === 'verso' && !PIECES_RECTO_VERSO.includes(b.piece_type))) continue;
    images[cle] = decoderJpeg(b[cle], MAX_PHOTO_BYTES);
    if (!images[cle]) invalides.push(cle);
  }
  if (invalides.length) return res.status(400).json({ erreur: 'Informations ou photos manquantes.', champs: invalides });
  if (!quotaIdentite(req.user.id)) return res.status(429).json({ erreur: 'Trop d\'essais aujourd\'hui. Réessayez demain.' });

  // Une pièce = un compte : une même pièce sur deux comptes trahit une usurpation.
  const pieceHash = hmac(`piece:${champs.piece_type}:${numero}`);
  const autre = db.prepare('SELECT user_id FROM identites WHERE piece_hash = ? AND user_id != ?').get(pieceHash, req.user.id);
  if (autre) {
    journal(req, 'piece_deja_utilisee', null, `compte:${autre.user_id}`);
    return res.status(409).json({ erreur: 'Cette pièce d\'identité est déjà utilisée par un autre compte. Contactez l\'équipe de la plateforme.' });
  }

  // Contrôles automatiques. Bloquants : ce que la personne peut corriger en reprenant la photo.
  const refus = (etape, erreur) => res.status(422).json({ erreur, etape });
  let selfie, piece, profil, tenue;
  try {
    selfie = await vision.visage(images.selfie, { exigence: 'stricte' });
    if (selfie.qualite !== 'ok') return refus('selfie', `Selfie : ${CONSEILS_PHOTO[selfie.qualite]}`);
    [piece] = await vision.visages(images.recto);
    if (!piece?.descripteur) return refus('recto', 'Photo de la pièce : visage illisible. Photographiez la pièce à plat, en entier, sans reflet.');
    [profil] = await vision.visages(images.profil);
    // Une photo imprimée ne tourne pas la tête : on exige un vrai changement d'angle.
    if (!profil || Math.abs(profil.lacet) < 0.25 || Math.abs(profil.lacet) - Math.abs(selfie.lacet) < 0.12) {
      return refus('profil', 'Photo tête tournée : tournez davantage la tête sur le côté (comme pour regarder votre épaule), visage toujours dans le cadre.');
    }
    tenue = await vision.visages(images.tenue);
    if (!tenue.length) return refus('tenue', 'Photo avec la pièce : votre visage n\'est pas visible. Tenez la pièce à côté de votre visage.');
  } catch { return res.status(400).json({ erreur: 'Photo illisible.' }); }

  // Non bloquants : signalés à la personne qui vérifie, qui décide.
  const dist = (a, b2) => (a && b2 ? arrondi(vision.distanceVisage(a, b2)) : null);
  const tenuePiece = tenue.slice(1).map((v) => dist(v.descripteur, piece.descripteur)).filter((x) => x != null).sort((x, y) => x - y)[0] ?? null;
  const doublons = db.prepare('SELECT user_id, descripteur FROM visages_comptes WHERE user_id != ?').all(req.user.id)
    .filter((r) => vision.distanceVisage(selfie.descripteur, vision.depuisBlob(r.descripteur)) < 0.4).map((r) => r.user_id);
  const controles = {
    selfie_piece: dist(selfie.descripteur, piece.descripteur),
    selfie_profil: dist(selfie.descripteur, profil.descripteur),
    selfie_tenue: dist(selfie.descripteur, tenue[0].descripteur),
    tenue_piece: tenuePiece,
    lacet_profil: arrondi(profil.lacet),
    doublons,
    alertes: [],
  };
  const A = controles.alertes;
  if (controles.selfie_piece == null || controles.selfie_piece >= 0.6) A.push('❌ Le selfie ne correspond pas à la photo de la pièce.');
  else if (controles.selfie_piece >= 0.5) A.push('⚠️ Ressemblance faible entre le selfie et la photo de la pièce (photo ancienne ?).');
  if (controles.selfie_profil == null || controles.selfie_profil >= 0.6) A.push('⚠️ La photo tête tournée ne semble pas montrer la même personne.');
  if (controles.selfie_tenue == null || controles.selfie_tenue >= 0.6) A.push('❌ La personne qui tient la pièce ne semble pas être la même que sur le selfie.');
  if (tenuePiece == null) A.push('⚠️ La photo de la pièce tenue en main n\'a pas pu être lue : comparez à l\'œil.');
  else if (tenuePiece >= 0.6) A.push('❌ La pièce tenue en main ne semble pas être celle envoyée.');
  if (doublons.length) A.push(`🚨 Même visage que le(s) compte(s) ${doublons.join(', ')} : risque de comptes multiples.`);

  const fichiers = {};
  for (const [cle, buf] of Object.entries(images)) {
    fichiers[cle] = `${crypto.randomBytes(16).toString('hex')}.bin`;
    fs.writeFileSync(path.join(IDENTITES_DIR, fichiers[cle]), chiffrer(buf), { mode: 0o600 });
  }
  const donnees = { ...champs, consentement: undefined, telephone: req.user.telephone, ip: req.ip, navigateur: String(req.get('user-agent') || '').slice(0, 200) };
  if (avant) {
    db.prepare(`INSERT INTO identites_archives (user_id, statut, donnees, fichiers, controles, motif, soumis_le, decide_le, decide_par, smile)
      SELECT user_id, statut, donnees, fichiers, controles, motif, soumis_le, decide_le, decide_par, smile FROM identites WHERE user_id = ?`).run(req.user.id);
  }
  db.prepare(`INSERT OR REPLACE INTO identites (user_id, statut, donnees, piece_hash, fichiers, controles) VALUES (?, 'en_attente', ?, ?, ?, ?)`)
    .run(req.user.id, chiffrer(Buffer.from(JSON.stringify(donnees))), pieceHash, JSON.stringify(fichiers), JSON.stringify(controles));
  db.prepare('INSERT OR REPLACE INTO visages_comptes (user_id, descripteur) VALUES (?, ?)').run(req.user.id, vision.versBlob(selfie.descripteur));
  if (smile.actif) envoyerSmile(req.user.id, images);
  journal(req, 'identite_soumise', null, `${A.length} alerte(s)`);
  res.status(201).json({ statut: 'en_attente' });
});

// Smile ID prévient quand le résultat est prêt. Sa signature ne couvre que la date, pas le contenu :
// le résultat n'est donc pas pris dans la requête mais relu directement chez Smile ID.
app.post('/api/smile/resultat', limiteur(600, 60 * 60 * 1000), async (req, res) => {
  const b = req.body || {};
  if (!smile.actif || !smile.signatureValide(b.timestamp, b.signature)) return res.status(401).json({ erreur: 'Signature invalide.' });
  const userId = Number(b.PartnerParams?.user_id) || 0;
  const s = lireSmile(stmtIdentiteComplete.get(userId));
  if (!s || s.job_id !== b.PartnerParams?.job_id) return res.status(404).json({ erreur: 'Travail inconnu.' });
  try { await actualiserSmile(userId, s.job_id); } catch (e) { console.error('smile :', e.message); }
  res.json({ ok: true });
});

// ---------- Recherche par visage pour les citoyens identifiés ----------
// Pour qui trouve un enfant ou une personne égarée loin d'un commissariat.
const quotaVisagesCompte = quota(VISAGE_RECHERCHES_JOUR, 24 * 60 * 60 * 1000);
const CONSEILS_PHOTO = {
  aucun: 'Aucun visage détecté. Photographiez le visage de face, en grand, à la lumière.',
  plusieurs: 'Plusieurs visages sur la photo. Cadrez une seule personne.',
  petit: 'Visage trop petit. Rapprochez-vous (environ 1 mètre).',
  flou: 'Photo pas assez nette. Restez immobile, à la lumière, et reprenez la photo.',
  profil: 'Visage de profil. Prenez la photo bien de face.',
  incline: 'Tête trop penchée. Prenez la photo bien droite.',
  differents: 'Les deux photos ne montrent pas la même personne. Reprenez-les.',
};

app.post('/api/visage/recherche', limiteur(30, 24 * 60 * 60 * 1000), async (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Identifiez-vous avec votre numéro de téléphone.', connexion: true });
  const photos = Array.isArray(req.body?.photos) && req.body.photos.length === 2 ? req.body.photos.map((p) => decoderJpeg(p, MAX_PHOTO_BYTES)) : null;
  if (!photos || photos.some((p) => !p)) return res.status(400).json({ erreur: 'Deux photos du visage sont nécessaires (JPEG, 3 Mo max).' });
  if (!quotaVisagesCompte(req.user.id)) return res.status(429).json({ erreur: `${VISAGE_RECHERCHES_JOUR} recherches par jour au maximum. Appelez le 17 ou le 116.` });
  const descripteurs = [];
  for (const [i, img] of photos.entries()) {
    let r;
    try { r = await vision.visage(img, { exigence: 'stricte' }); } catch { return res.status(400).json({ erreur: 'Photo illisible.' }); }
    if (r.qualite !== 'ok') return res.status(422).json({ erreur: `Photo ${i + 1} : ${CONSEILS_PHOTO[r.qualite]}`, qualite: r.qualite, photo: i + 1 });
    descripteurs.push(r.descripteur);
  }
  if (vision.distanceVisage(...descripteurs) >= COHERENCE_PHOTOS) {
    return res.status(422).json({ erreur: CONSEILS_PHOTO.differents, qualite: 'differents' });
  }
  const r = correspondanceCitoyenne(descripteurs);
  journal(req, 'recherche_visage_citoyen', r.avis?.id ?? null,
    r.avis ? `correspondance ${r.distance.toFixed(2)}` : r.ambigu ? `ambigu (#${r.premier.id})` : 'aucune correspondance');
  if (r.avis) {
    // Toute correspondance est signalée : si l'enfant est entre de mauvaises mains, l'identité du demandeur est connue.
    alerterAutorites(r.avis, { title: '🧒 Recherche par visage : correspondance', body: `Un citoyen identifié a photographié une personne qui ressemble à un avis de ${r.avis.ville}.` },
      'high', ORG_SENSIBLES);
  }
  res.json({ resultat: r.avis || null, ambigu: !!r.ambigu });
});

// « Ce n'est pas la même personne » : sert à mesurer les erreurs de la reconnaissance.
app.post('/api/visage/erreur', limiteur(30, 60 * 60 * 1000), (req, res) => {
  if (!req.user) return res.status(401).json({ erreur: 'Connexion requise.' });
  const id = Number(req.body?.avis_id) || 0;
  if (!stmt.avisVisible.get(id)) return res.status(404).json({ erreur: 'Avis introuvable.' });
  journal(req, 'visage_erreur_signalee', id);
  res.json({ ok: true });
});

// Liste + recherche
app.get('/api/avis', (req, res) => {
  const where = [VISIBLE];
  const params = [];
  const { q, type, statut, resolu } = req.query;

  where.push('resolu = ?'); params.push(resolu === '1' ? 1 : 0);
  if (TYPES.includes(type)) { where.push('type = ?'); params.push(type); }
  if (STATUTS.includes(statut)) { where.push('statut = ?'); params.push(statut); }
  const centre = position(req.query.lat, req.query.lng);
  if (centre) {
    const km = RAYONS_KM.includes(Number(req.query.rayon)) ? Number(req.query.rayon) : 10;
    where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?');
    params.push(...boite(centre, km));
  }

  if (typeof q === 'string' && q.trim()) {
    const like = '%' + q.trim().slice(0, 80).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    where.push(`(titre LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR ville LIKE ? ESCAPE '\\' OR lieu LIKE ? ESCAPE '\\'
      OR immatriculation LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like, like);
  }

  const page = Math.max(0, Math.min(1000, parseInt(req.query.page, 10) || 0));
  const parPage = 24;
  const rows = db
    .prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE ${where.join(' AND ')} ORDER BY cree_le DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, parPage + 1, page * parPage);

  res.json({ avis: rows.slice(0, parPage), suivant: rows.length > parPage });
});

// Auteur de l'avis : compte connecté, organisation qui l'a publié, ou code de gestion.
function estProprietaire(req, row) {
  if (!row) return false;
  if (req.user && row.user_id === req.user.id) return true;
  if (req.org && row.org_id === req.org.id) return true;
  return tokenValide(row, req.get('X-Token'));
}

// Deux facteurs : la clé, et (si ADMIN_TELEPHONES est défini) un compte connecté par SMS sur un numéro autorisé.
const estAdmin = (req) => egalSecret(ADMIN_TOKEN, req.get('X-Admin'))
  && (!ADMIN_TELEPHONES.length || ADMIN_TELEPHONES.includes(req.user?.telephone));

// Accès complet : administrateur, auteur, ou autorité (les signalements confidentiels
// ne sont ouverts qu'à la Police, la Gendarmerie, aux hôpitaux et à la protection de l'enfance).
function accesComplet(req, row) {
  if (!row) return false;
  if (estAdmin(req) || estProprietaire(req, row)) return true;
  // Avis confidentiel ou pas encore vérifié (peut-être un faux) : autorités habilitées seulement.
  if (req.org) return (!row.prive && row.verifie) || ORG_SENSIBLES.includes(req.org.type);
  return false;
}

app.get('/api/avis/:id', (req, res) => {
  const id = Number(req.params.id) || 0;
  const priv = stmt.avisPrive.get(id);
  const complet = accesComplet(req, priv);
  const row = complet ? stmt.avisComplet.get(id) : stmt.avisVisible.get(id);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  if (complet) {
    row.nb_temoignages = db.prepare('SELECT COUNT(*) AS n FROM temoignages WHERE avis_id = ?').get(id).n;
    row.proprietaire = estProprietaire(req, priv);
    if (req.org && !row.proprietaire && (row.prive || !row.verifie)) {
      const limite = plafondAtteint(req, 'consultation', id);
      if (limite) return res.status(429).json({ erreur: limite });
      journal(req, 'consultation', id);
    }
  }
  row.suivis = db.prepare(`SELECT s.action, s.message, s.cree_le, o.nom AS org_nom, o.type AS org_type
    FROM suivis s JOIN organisations o ON o.id = s.org_id
    WHERE s.avis_id = ? AND s.action != 'masque' ORDER BY s.id`).all(row.id);
  res.json(row);
});

const PUBLICATIONS_PAR_JOUR = Number(process.env.PUBLICATIONS_PAR_JOUR) || 10; // par compte citoyen
const quotaPublicationsCompte = quota(PUBLICATIONS_PAR_JOUR, 24 * 60 * 60 * 1000);

app.post('/api/avis', limiteur(Number(process.env.PUBLICATIONS_PAR_HEURE) || 10, 60 * 60 * 1000), async (req, res) => {
  // Personne ne publie sans identité vérifiée : compte citoyen (SMS) ou organisation partenaire.
  if (!req.user && !req.org) {
    return res.status(401).json({ erreur: 'Identifiez-vous avec votre numéro de téléphone pour publier.', connexion: true });
  }
  const b = { ...req.body };
  const type = TYPES.includes(b.type) ? b.type : undefined;
  // Identité vérifiée obligatoire pour publier. Exception : signaler une personne trouvée (jamais public, urgent).
  const identite = req.user ? stmtIdentite.get(req.user.id) : null;
  const sansIdentite = type === 'personne' && b.statut === 'trouve';
  if (req.user && !sansIdentite && !['en_attente', 'verifie'].includes(identite?.statut)) {
    return res.status(403).json({ identite: true, erreur: identite?.statut === 'refuse'
      ? `Vérification d'identité refusée (${identite.motif}). Recommencez la vérification pour publier.`
      : 'Pour publier un avis, vérifiez d\'abord votre identité (pièce d\'identité, photo, adresse). C\'est gratuit.' });
  }
  if (req.user && !quotaPublicationsCompte(req.user.id)) {
    return res.status(429).json({ erreur: `${PUBLICATIONS_PAR_JOUR} avis par jour au maximum. Réessayez demain.` });
  }
  if (type === 'suspect' && !ORG_SUSPECTS.includes(req.org?.type)) {
    return res.status(403).json({ erreur: 'Seules la Police et la Gendarmerie peuvent publier un avis de recherche de suspect.' });
  }
  // Avis de suspect : coordonnées de l'unité de police ou de gendarmerie uniquement.
  if (type === 'suspect') Object.assign(b, { contact_nom: req.org.nom.slice(0, 80), contact_tel: req.org.telephone, contact_public: true });
  const numero = (v, max) => (v == null || v === '' ? null
    : typeof v === 'string' && v.trim().length <= max && normaliserNumero(v).length >= 4 ? v.trim().toUpperCase() : undefined);
  const champs = {
    type,
    statut: STATUTS_PAR_TYPE[type]?.includes(b.statut) ? b.statut : undefined,
    titre: texte(b.titre, { min: 2, max: 120 }),
    description: texte(b.description, { min: 10, max: 3000 }),
    ville: texte(b.ville, { min: 2, max: 80 }),
    lieu: texte(b.lieu, { max: 160 }),
    date_evenement: /^\d{4}-\d{2}-\d{2}$/.test(b.date_evenement) && !isNaN(Date.parse(b.date_evenement)) ? b.date_evenement : undefined,
    contact_nom: texte(b.contact_nom, { min: 2, max: 80 }),
    contact_tel: typeof b.contact_tel === 'string' && /^\+?[\d\s.-]{6,20}$/.test(b.contact_tel.trim()) ? b.contact_tel.trim() : undefined,
    age: b.age === '' || b.age == null ? null : Number.isInteger(Number(b.age)) && b.age >= 0 && b.age <= 130 ? Number(b.age) : undefined,
    position: position(b.lat, b.lng) || undefined,
    sexe: b.sexe == null || b.sexe === '' ? null : ['F', 'M'].includes(b.sexe) ? b.sexe : undefined,
    taille_cm: b.taille_cm == null || b.taille_cm === '' ? null
      : Number.isInteger(Number(b.taille_cm)) && b.taille_cm >= 30 && b.taille_cm <= 230 ? Number(b.taille_cm) : undefined,
    vetements: texte(b.vetements, { max: 500 }),
    contact_public: b.contact_public === false || b.contact_public === '0' ? 0 : 1,
    immatriculation: type === 'vehicule' ? numero(b.immatriculation, 20) : null,
    numero_serie: type === 'vehicule' || type === 'objet' ? numero(b.numero_serie, 40) : null,
    reference_plainte: texte(b.reference_plainte, { max: 60 }),
    // Lien avec la personne disparue : obligatoire pour un particulier (vérifié ensuite par les autorités).
    lien: type === 'personne' && b.statut === 'perdu' && !req.org ? (LIENS.includes(b.lien) ? b.lien : undefined) : null,
  };
  if (type !== 'personne') Object.assign(champs, { sexe: null, taille_cm: null, vetements: null });

  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  // Tolérance d'un jour pour les fuseaux horaires en avance sur UTC.
  const demain = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  if (champs.date_evenement && champs.date_evenement > demain) invalides.push('date_evenement');
  // Personne trouvée reconnue sur un avis de disparition (recherche par visage) : famille et autorités prévenues.
  let cible = null;
  if (b.correspond_a != null && b.correspond_a !== '') {
    cible = type === 'personne' && champs.statut === 'trouve' ? stmt.avisVisible.get(Number(b.correspond_a) || 0) : null;
    if (!cible || cible.type !== 'personne' || cible.statut !== 'perdu' || cible.resolu) invalides.push('correspond_a');
  }
  if (invalides.length) return res.status(400).json({ erreur: 'Champs invalides.', champs: invalides });
  if (!req.org && accusation(champs.titre, champs.description, champs.lieu, champs.vetements)) {
    return res.status(400).json({
      erreur: 'Désigner ou accuser quelqu\'un (voleur, agresseur…) est réservé à la Police et à la Gendarmerie. '
        + 'Décrivez seulement la personne, l\'animal ou l\'objet recherché. Pour porter plainte : appelez le 17.',
      champs: ['description'],
    });
  }

  let photo = null;
  if (b.photo) {
    const grande = decoderJpeg(b.photo, MAX_PHOTO_BYTES);
    const mini = b.miniature ? decoderJpeg(b.miniature, MAX_THUMB_BYTES) : grande;
    if (!grande || !mini) return res.status(400).json({ erreur: 'Photo invalide (JPEG, 3 Mo max).', champs: ['photo'] });
    // Objet, animal, véhicule : pas de visage. Empêche de publier la photo d'une personne « suspecte ».
    if (!req.org && type !== 'personne') {
      let visages = [];
      try { visages = await vision.detecterVisages(grande); } catch (err) { console.error('visages', err.message); }
      if (visages.some((v) => v.score >= 0.85 && v.largeur >= 0.08)) {
        return res.status(400).json({ erreur: 'La photo montre le visage d\'une personne. Publiez une photo de l\'objet, de l\'animal ou du véhicule seul.', champs: ['photo'] });
      }
    }
    photo = crypto.randomBytes(16).toString('hex');
    const [f1, f2] = fichiersPhoto(photo);
    fs.writeFileSync(f1, grande);
    fs.writeFileSync(f2, mini);
  }

  const token = crypto.randomBytes(24).toString('base64url');
  try {
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO avis (type, statut, titre, description, age, ville, lieu, date_evenement, photo, contact_nom, contact_tel,
                  lat, lng, token_hash, org_id, protege, sexe, taille_cm, vetements, contact_public, user_id, immatriculation,
                  numero_serie, immat_norm, serie_norm, reference_plainte, lien, verifie)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(champs.type, champs.statut, champs.titre, champs.description, champs.age, champs.ville, champs.lieu,
        champs.date_evenement, photo, champs.contact_nom, champs.contact_tel, champs.position.lat, champs.position.lng,
        sha256(token).toString('hex'), req.org?.id ?? null, req.org ? 1 : 0,
        champs.sexe, champs.taille_cm, champs.vetements, champs.contact_public, req.org ? null : req.user.id,
        champs.immatriculation, champs.numero_serie, normaliserNumero(champs.immatriculation) || null,
        normaliserNumero(champs.numero_serie) || null, champs.reference_plainte, champs.lien,
        // Disparition signalée par un particulier : publiée seulement après vérification par une autorité
        // (empêche les faux avis destinés à récupérer un enfant ou à retrouver une personne en fuite).
        (type === 'personne' && champs.statut === 'perdu' && !req.org) || (req.user && !sansIdentite && identite.statut !== 'verifie') ? 0 : 1);
    const avis = stmt.avisComplet.get(Number(lastInsertRowid));
    const alertes = lancerDiffusion(avis, req);
    if (!avis.verifie) {
      alerterAutorites(avis, { title: '🔎 Disparition à vérifier', body: `${avis.ville} : un avis attend votre vérification avant publication.` },
        'high', ORG_VERIFICATEURS);
    }
    if (cible) prevenirTrouve(req, cible, avis, b.partager_tel === true);
    res.status(201).json({ id: avis.id, token, alertes, prive: !!avis.prive, en_attente: !avis.verifie });
    // Analyse en arrière-plan : la publication ne dépend pas de la vision.
    if (photo && TYPES_VISUELS.includes(avis.type)) indexerPhoto(avis).catch((err) => console.error('vision', err.message));
    if (photo && avis.type === 'personne') indexerVisage(avis).catch((err) => console.error('visage', err.message));
  } catch (err) {
    supprimerPhoto(photo);
    throw err;
  }
});

// Un citoyen pense avoir trouvé la personne d'un avis vérifié : message à la famille (avec son numéro vérifié
// seulement s'il l'accepte), alerte aux autorités de la zone où la personne a été trouvée.
function prevenirTrouve(req, cible, trouve, partagerTel) {
  const message = `🧒 ${req.org ? req.org.nom : 'Un citoyen à l\'identité vérifiée'} pense avoir trouvé cette personne à ${trouve.ville}`
    + `${trouve.lieu ? ` (${trouve.lieu})` : ''}, le ${trouve.date_evenement.split('-').reverse().join('/')}. ${trouve.description}`;
  const contact = partagerTel ? (req.user?.telephone || req.org?.telephone) : null;
  db.prepare('INSERT INTO temoignages (avis_id, message, contact) VALUES (?, ?, ?)').run(cible.id, message.slice(0, 1000), contact);
  notifierFamille(cible.id, { title: '🧒 Votre proche a peut-être été trouvé(e)', body: 'Ouvrez votre avis : un message vous attend. Prévenez aussi la police (17).' });
  alerterAutorites(trouve, { title: '🧒 Personne recherchée peut-être trouvée', body: `Signalée à ${trouve.ville}. Ouvrez votre tableau de bord.` }, 'high', ORG_SENSIBLES);
  journal(req, 'trouve_signale', cible.id, `signalement #${trouve.id}${contact ? ' · numéro partagé' : ''}`);
}

// Seul l'auteur déclare l'avis résolu : tant qu'il ne l'a pas fait, la recherche continue.
app.post('/api/avis/:id/resolu', limiteur(30, 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!estProprietaire(req, row)) return res.status(403).json({ erreur: 'Seul l\'auteur de l\'avis peut le modifier.' });
  const resolu = req.body?.resolu === false ? 0 : 1;
  db.prepare('UPDATE avis SET resolu = ?, a_confirmer = 0 WHERE id = ?').run(resolu, row.id);
  if (resolu) effacerVisage(row.id);
  res.json({ ok: true });
});

// Réponse de la famille quand une autorité pense avoir retrouvé la personne.
app.post('/api/avis/:id/confirmation', limiteur(30, 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!estProprietaire(req, row)) return res.status(403).json({ erreur: 'Seul l\'auteur de l\'avis peut confirmer.' });
  if (typeof req.body?.retrouve !== 'boolean') return res.status(400).json({ erreur: 'Requête invalide.' });
  if (!row.a_confirmer) return res.status(409).json({ erreur: 'Aucune confirmation en attente pour cet avis.' });
  if (req.body.retrouve) {
    db.prepare('UPDATE avis SET resolu = 1, a_confirmer = 0 WHERE id = ?').run(row.id);
    effacerVisage(row.id);
  } else {
    // Ce n'est pas la bonne personne : la recherche continue, le signalement « trouvé » est rouvert.
    db.prepare('UPDATE avis SET a_confirmer = 0 WHERE id = ?').run(row.id);
    const r = db.prepare('SELECT id, trouve_id FROM rapprochements WHERE perdu_id = ? ORDER BY id DESC LIMIT 1').get(row.id);
    if (r) {
      db.prepare('UPDATE avis SET resolu = 0 WHERE id = ?').run(r.trouve_id);
      db.prepare('DELETE FROM rapprochements WHERE id = ?').run(r.id);
      // Son empreinte de visage avait été effacée : on la recalcule pour les prochains rapprochements.
      const t = stmt.avisComplet.get(r.trouve_id);
      if (t?.photo) indexerVisage(t).catch((e) => console.error('visage', e.message));
    }
    alerterAutorites({ id: row.id, ...stmt.avisComplet.get(row.id) },
      { title: '↩️ Rapprochement refusé par la famille', body: 'La recherche continue. Ouvrez votre tableau de bord.' }, 'normal', ORG_SENSIBLES);
  }
  journal(req, req.body?.retrouve === true ? 'confirmation_famille' : 'refus_famille', row.id);
  res.json({ ok: true });
});

app.delete('/api/avis/:id', limiteur(30, 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!estProprietaire(req, row)) return res.status(403).json({ erreur: 'Seul l\'auteur de l\'avis peut le supprimer.' });
  stmt.supprimer.run(row.id);
  supprimerPhoto(row.photo);
  res.json({ ok: true });
});

// ---------- Contact sécurisé : témoignages ----------
// Un témoin écrit via la plateforme : la famille et les autorités le lisent, sans que le numéro soit exposé.
app.post('/api/avis/:id/temoignages', limiteur(10, 60 * 60 * 1000), (req, res) => {
  const a = stmt.avisVisible.get(Number(req.params.id) || 0);
  if (!a) return res.status(404).json({ erreur: 'Avis introuvable.' });
  const message = texte(req.body?.message, { min: 5, max: 1000 });
  const contact = req.body?.contact == null || req.body.contact === '' ? null
    : typeof req.body.contact === 'string' && /^\+?[\d\s.-]{6,20}$/.test(req.body.contact.trim()) ? req.body.contact.trim() : undefined;
  if (!message || contact === undefined) return res.status(400).json({ erreur: 'Message (5 caractères min.) ou téléphone invalide.' });
  db.prepare('INSERT INTO temoignages (avis_id, message, contact) VALUES (?, ?, ?)').run(a.id, message, contact);
  notifierFamille(a.id, { title: `💬 Nouveau témoignage — ${a.titre}`, body: message.slice(0, 140) });
  res.status(201).json({ ok: true });
});

app.get('/api/avis/:id/temoignages', (req, res) => {
  const id = Number(req.params.id) || 0;
  const row = stmt.avisPrive.get(id);
  if (!accesComplet(req, row)) return res.status(403).json({ erreur: 'Accès réservé à la famille et aux autorités.' });
  if (req.org && !estProprietaire(req, row)) journal(req, 'temoignages', id);
  res.json(db.prepare('SELECT id, message, contact, cree_le FROM temoignages WHERE avis_id = ? ORDER BY id DESC').all(id));
});

// La famille (code de gestion) reçoit les nouvelles de son avis par notification.
app.post('/api/avis/:id/suivre', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!estProprietaire(req, row)) return res.status(403).json({ erreur: 'Seul l\'auteur de l\'avis peut suivre ses nouvelles.' });
  const sub = req.body?.abonnement;
  const cleOk = (k, max) => typeof k === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(k) && k.length <= max;
  if (!sub || !endpointValide(sub.endpoint) || !cleOk(sub.keys?.p256dh, 200) || !cleOk(sub.keys?.auth, 100)) {
    return res.status(400).json({ erreur: 'Navigateur non compatible avec les notifications.' });
  }
  db.prepare('INSERT OR REPLACE INTO suivi_famille (avis_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
    .run(row.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth);
  res.status(201).json({ ok: true });
});

// ---------- Recherche par photo ----------
app.post('/api/recherche-photo', limiteur(30, 60 * 60 * 1000), async (req, res) => {
  const img = decoderJpeg(req.body?.photo, MAX_PHOTO_BYTES);
  if (!img) return res.status(400).json({ erreur: 'Photo invalide (JPEG, 3 Mo max).' });
  let v;
  try {
    await vision.attente(); // les photos publiées juste avant sont analysées
    v = await vision.empreinte(img);
  } catch {
    return res.status(400).json({ erreur: 'Photo illisible.' });
  }
  res.json(ressemblances(v, { type: req.body.type, statut: req.body.statut }).map((a) => ({ ...a, score: Math.round(a.score * 100) })));
});

app.post('/api/avis/:id/signaler', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!stmt.avisVisible.get(id)) return res.status(404).json({ erreur: 'Avis introuvable.' });
  const { changes } = db.prepare('INSERT OR IGNORE INTO signalements (avis_id, ip_hash) VALUES (?, ?)').run(id, sha256(req.ip).toString('hex'));
  if (changes) db.prepare('UPDATE avis SET signalements = signalements + 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- Abonnements aux alertes de zone ----------
app.get('/api/alertes/cle', (req, res) => res.json({ cle: VAPID.publicKey, rayons: RAYONS_KM }));

const endpointValide = (e) => typeof e === 'string' && e.length <= 1000 && hotePushAutorise(e);

app.post('/api/alertes', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const { abonnement: sub, lat, lng, rayon, types, zone } = req.body || {};
  const pos = position(lat, lng);
  const typesOk = Array.isArray(types) ? [...new Set(types)].filter((t) => TYPES_ALERTES.includes(t)) : [];
  const zoneOk = texte(zone, { min: 2, max: 80 });
  const cleOk = (k, max) => typeof k === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(k) && k.length <= max;
  if (!sub || !endpointValide(sub.endpoint) || !cleOk(sub.keys?.p256dh, 200) || !cleOk(sub.keys?.auth, 100)) {
    return res.status(400).json({ erreur: 'Navigateur non compatible avec les alertes.' });
  }
  if (!pos || !RAYONS_KM.includes(Number(rayon)) || !typesOk.length || !zoneOk) {
    return res.status(400).json({ erreur: 'Zone ou options invalides.' });
  }
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM abonnements WHERE endpoint = ?').get(sub.endpoint);
  if (n >= MAX_ZONES_PAR_APPAREIL) return res.status(409).json({ erreur: `${MAX_ZONES_PAR_APPAREIL} zones maximum par appareil.` });
  db.prepare(`INSERT INTO abonnements (endpoint, p256dh, auth, lat, lng, rayon_km, types, zone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (endpoint, lat, lng) DO UPDATE SET rayon_km = excluded.rayon_km, types = excluded.types, zone = excluded.zone,
              p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, pos.lat, pos.lng, Number(rayon), typesOk.join(','), zoneOk);
  res.status(201).json({ ok: true });
});

// L'endpoint (connu seulement du navigateur abonné) sert de preuve de propriété ; jamais dans l'URL.
app.post('/api/alertes/mes-zones', limiteur(60, 60 * 1000), (req, res) => {
  if (!endpointValide(req.body?.endpoint)) return res.json([]);
  res.json(db.prepare('SELECT id, zone, rayon_km, types FROM abonnements WHERE endpoint = ? ORDER BY id').all(req.body.endpoint));
});

app.post('/api/alertes/supprimer', limiteur(60, 60 * 1000), (req, res) => {
  const { endpoint, id } = req.body || {};
  if (!endpointValide(endpoint)) return res.status(400).json({ erreur: 'Requête invalide.' });
  if (id == null) db.prepare('DELETE FROM abonnements WHERE endpoint = ?').run(endpoint);
  else db.prepare('DELETE FROM abonnements WHERE endpoint = ? AND id = ?').run(endpoint, Number(id) || 0);
  res.json({ ok: true });
});

// ---------- Modération (activée seulement si ADMIN_TOKEN est défini) ----------
const admin = express.Router();
// Seuls les échecs comptent : au-delà de 20 en 15 min, plus aucune tentative n'est examinée depuis cette IP.
const echecsAdmin = new Map();
setInterval(() => echecsAdmin.clear(), 15 * 60 * 1000).unref();
admin.use((req, res, next) => {
  if ((echecsAdmin.get(req.ip) || 0) >= 20) return res.status(429).json({ erreur: 'Trop de tentatives. Réessayez plus tard.' });
  if (estAdmin(req)) { req.admin = true; return next(); }
  echecsAdmin.set(req.ip, (echecsAdmin.get(req.ip) || 0) + 1);
  // « connexion » seulement après une clé valide : rien n'est révélé sans la clé.
  res.status(403).json(egalSecret(ADMIN_TOKEN, req.get('X-Admin'))
    ? { erreur: 'Connectez-vous avec un numéro administrateur (code SMS).', connexion: true }
    : { erreur: 'Clé admin invalide.' });
});

admin.get('/signales', (req, res) => {
  res.json(db.prepare(`SELECT ${ALL_COLS}, signalements, protege, masque FROM avis
    WHERE (signalements > 0 AND protege = 0) OR masque = 1
    ORDER BY masque DESC, signalements DESC, avis.cree_le DESC LIMIT 100`).all());
});

// Avis récents pas encore vérifiés (ni par l'admin, ni par une autorité) : disparitions en attente d'abord.
admin.get('/nouveaux', (req, res) => {
  res.json(db.prepare(`SELECT ${ALL_COLS}, signalements, masque FROM avis
    WHERE protege = 0 AND masque = 0 AND resolu = 0 ORDER BY verifie ASC, avis.cree_le DESC LIMIT 50`).all());
});

// Clôture exceptionnelle (fausse annonce, décès, abandon) : la famille confirme normalement elle-même.
admin.post('/avis/:id/cloturer', (req, res) => {
  const id = Number(req.params.id) || 0;
  const { changes } = db.prepare('UPDATE avis SET resolu = 1, a_confirmer = 0 WHERE id = ?').run(id);
  if (!changes) return res.status(404).json({ erreur: 'Avis introuvable.' });
  effacerVisage(id);
  journal(req, 'cloture', id);
  res.json({ ok: true });
});

admin.get('/rapprochements', (req, res) => res.json(aRapprocher(null)));
admin.post('/rapprochements', (req, res) => {
  const erreur = confirmerRapprochement(req, Number(req.body?.perdu_id) || 0, Number(req.body?.trouve_id) || 0);
  erreur ? res.status(400).json({ erreur }) : res.status(201).json({ ok: true });
});

// Vérifier : publie un avis en attente (et envoie alors les alertes de zone) et le protège des faux signalements.
admin.post('/avis/:id/valider', (req, res) => {
  const id = Number(req.params.id) || 0;
  const avant = stmt.avisPrive.get(id);
  if (!avant) return res.status(404).json({ erreur: 'Avis introuvable.' });
  if (!avant.verifie && avant.user_id && stmtIdentite.get(avant.user_id)?.statut !== 'verifie') {
    return res.status(409).json({ erreur: 'Vérifiez d\'abord l\'identité de l\'auteur (section « Identités à vérifier »).', identite: true });
  }
  db.prepare('UPDATE avis SET protege = 1, masque = 0, verifie = 1 WHERE id = ?').run(id);
  journal(req, 'verification', id);
  res.json({ ok: true, alertes: avant.verifie ? 0 : lancerDiffusion(stmt.avisComplet.get(id), null) });
});

admin.delete('/avis/:id', (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  stmt.supprimer.run(row.id);
  supprimerPhoto(row.photo);
  journal(req, 'suppression', row.id, row.titre);
  res.json({ ok: true });
});

// Fausse annonce : le compte est suspendu (plus de connexion ni de publication).
admin.post('/utilisateurs/:id', (req, res) => {
  const id = Number(req.params.id) || 0;
  if (typeof req.body?.bloque !== 'boolean') return res.status(400).json({ erreur: 'Requête invalide.' });
  const { changes } = db.prepare('UPDATE utilisateurs SET bloque = ? WHERE id = ?').run(req.body.bloque ? 1 : 0, id);
  if (!changes) return res.status(404).json({ erreur: 'Compte introuvable.' });
  if (req.body.bloque) db.prepare('DELETE FROM sessions_compte WHERE user_id = ?').run(id);
  journal(req, req.body.bloque ? 'blocage_compte' : 'deblocage_compte', null, `compte:${id}`);
  res.json({ ok: true });
});

// Identités à vérifier : données déchiffrées pour l'administrateur seulement, chaque consultation journalisée.
admin.get('/identites', (req, res) => {
  const liste = db.prepare(`SELECT i.user_id FROM identites i WHERE i.statut = 'en_attente' ORDER BY i.soumis_le LIMIT 50`).all()
    .map((r) => ({ ...lireIdentite(r.user_id),
      avis_en_attente: db.prepare('SELECT COUNT(*) AS n FROM avis WHERE user_id = ? AND verifie = 0').get(r.user_id).n }));
  if (liste.length) journal(req, 'consultation_identites', null, liste.map((i) => `compte:${i.user_id}`).join(', '));
  res.json(liste);
});

admin.get('/identites/:id/images/:cle', (req, res) => {
  const img = imageIdentite(Number(req.params.id) || 0, req.params.cle);
  if (!img) return res.status(404).json({ erreur: 'Image introuvable.' });
  journal(req, 'image_identite', null, `compte:${req.params.id} · ${req.params.cle}`);
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }).send(img);
});

admin.post('/identites/:id', (req, res) => {
  const verifie = req.body?.decision === 'verifie';
  const motif = texte(req.body?.motif, { max: 200 });
  if (!verifie && req.body?.decision !== 'refuse') return res.status(400).json({ erreur: 'Décision invalide.' });
  if (!verifie && !motif) return res.status(400).json({ erreur: 'Indiquez le motif du refus.' });
  const erreur = deciderIdentite(req, Number(req.params.id) || 0, verifie, motif);
  erreur ? res.status(409).json({ erreur }) : res.json({ ok: true });
});

admin.get('/journal', (req, res) => {
  res.json(db.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT 300').all());
});
admin.get('/journal/integrite', (req, res) => res.json(verifierJournal()));

// Consultations sensibles des autorités sur 24 h, les plus actives d'abord.
admin.get('/surveillance', (req, res) => {
  const actions = Object.keys(PLAFONDS_PRO);
  const lignes = db.prepare(`SELECT DISTINCT acteur, action FROM journal WHERE acteur LIKE 'org:%'
    AND action IN (${actions.map(() => '?').join(', ')}) AND cree_le > datetime('now', '-1 day')`).all(...actions);
  res.json(lignes.map(({ acteur: qui, action }) => {
    const n = consultations(qui, action, debutComptage(qui, action));
    return { acteur: qui, action, libelle: LIBELLES_PLAFONDS[action], n, plafond: PLAFONDS_PRO[action], bloque: n >= PLAFONDS_PRO[action] };
  }).sort((x, y) => y.n / y.plafond - x.n / x.plafond).slice(0, 100));
});

admin.get('/enquetes', (req, res) => {
  res.json(db.prepare(`SELECT e.id, e.user_id, e.avis_id, e.agent, e.motif, e.debut, e.fin, o.nom AS org_nom FROM enquetes e
    JOIN organisations o ON o.id = e.org_id WHERE e.fin > datetime('now') ORDER BY e.debut DESC`).all());
});
// Clore une enquête : les consultations masquées redeviennent visibles pour le citoyen.
admin.post('/enquetes/:id/clore', (req, res) => {
  const e = db.prepare(`SELECT * FROM enquetes WHERE id = ? AND fin > datetime('now')`).get(Number(req.params.id) || 0);
  if (!e) return res.status(404).json({ erreur: 'Enquête introuvable ou déjà close.' });
  db.prepare(`UPDATE enquetes SET fin = datetime('now') WHERE id = ?`).run(e.id);
  journal(req, 'enquete_close', e.avis_id, `compte:${e.user_id}`);
  res.json({ ok: true });
});

admin.post('/plafonds', (req, res) => {
  const { acteur: qui, action } = req.body || {};
  if (typeof qui !== 'string' || !qui.startsWith('org:') || !PLAFONDS_PRO[action]) return res.status(400).json({ erreur: 'Demande invalide.' });
  journal(req, 'plafond_leve', null, `${qui} · ${action}`);
  res.json({ ok: true });
});

// ---------- Organisations : gestion par l'admin ----------
const scrypt = (mdp, sel) => new Promise((ok, ko) => crypto.scrypt(mdp, sel, 64, (e, k) => (e ? ko(e) : ok(k))));

async function hacherMdp(mdp) {
  const sel = crypto.randomBytes(16);
  return `${sel.toString('hex')}:${(await scrypt(mdp, sel)).toString('hex')}`;
}

async function verifierMdp(mdp, stocke) {
  const [sel, hash] = stocke.split(':');
  const calcule = await scrypt(typeof mdp === 'string' ? mdp : '', Buffer.from(sel, 'hex'));
  return crypto.timingSafeEqual(calcule, Buffer.from(hash, 'hex'));
}

// Hash factice : un identifiant inconnu prend autant de temps qu'un mauvais mot de passe.
const HASH_FACTICE = `${'0'.repeat(32)}:${'0'.repeat(128)}`;
const nouveauMdp = () => crypto.randomBytes(12).toString('base64url');
const ORG_COLS = 'id, nom, type, telephone, zone, lat, lng, rayon_km, identifiant, actif, cree_le, agents';

// Portables personnels des agents (second facteur) : 1 à 20 numéros recevant les SMS.
function lireAgents(v) {
  const brut = (Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/)).map((t) => String(t).trim()).filter(Boolean);
  const tels = [...new Set(brut.map(normaliserTel))];
  return brut.length && tels.length <= 20 && tels.every((t) => t && smsAccepte(t)) ? tels : undefined;
}

admin.get('/organisations', (req, res) => {
  res.json(db.prepare(`SELECT ${ORG_COLS} FROM organisations ORDER BY actif DESC, type, nom`).all()
    .map((o) => ({ ...o, agents: JSON.parse(o.agents) })));
});

admin.post('/organisations', async (req, res) => {
  const b = req.body || {};
  const national = b.rayon == null || b.rayon === '';
  const pos = national ? null : position(b.lat, b.lng);
  const champs = {
    nom: texte(b.nom, { min: 2, max: 120 }),
    type: ORG_TYPES.includes(b.type) ? b.type : undefined,
    telephone: typeof b.telephone === 'string' && /^\+?[\d\s.-]{3,20}$/.test(b.telephone.trim()) ? b.telephone.trim() : undefined,
    identifiant: typeof b.identifiant === 'string' && /^[a-z0-9._-]{3,40}$/.test(b.identifiant.trim().toLowerCase())
      ? b.identifiant.trim().toLowerCase() : undefined,
    zone: national ? 'National' : texte(b.zone, { min: 2, max: 80 }),
    rayon: national ? null : ORG_RAYONS_KM.includes(Number(b.rayon)) ? Number(b.rayon) : undefined,
    position: national ? null : pos || undefined,
    agents: lireAgents(b.agents),
  };
  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  if (invalides.length) return res.status(400).json({ erreur: 'Champs invalides.', champs: invalides });
  if (db.prepare('SELECT 1 FROM organisations WHERE identifiant = ?').get(champs.identifiant)) {
    return res.status(409).json({ erreur: 'Cet identifiant existe déjà.', champs: ['identifiant'] });
  }
  const mdp = nouveauMdp();
  const { lastInsertRowid } = db.prepare(`INSERT INTO organisations (nom, type, telephone, zone, lat, lng, rayon_km, identifiant, mdp_hash, agents)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(champs.nom, champs.type, champs.telephone, champs.zone,
    pos?.lat ?? null, pos?.lng ?? null, champs.rayon, champs.identifiant, await hacherMdp(mdp), JSON.stringify(champs.agents));
  journal(req, 'organisation_creee', null, `${champs.identifiant} · agents ${champs.agents.join(', ')}`);
  // Le mot de passe n'est affiché qu'une fois : il n'est stocké que sous forme de hash.
  res.status(201).json({ id: Number(lastInsertRowid), identifiant: champs.identifiant, motdepasse: mdp });
});

admin.post('/organisations/:id', async (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!db.prepare('SELECT 1 FROM organisations WHERE id = ?').get(id)) return res.status(404).json({ erreur: 'Organisation introuvable.' });
  const r = { ok: true };
  const agents = req.body?.agents === undefined ? null : lireAgents(req.body.agents);
  if (agents === undefined) return res.status(400).json({ erreur: 'Numéros de portable invalides (1 à 20, numéros sénégalais).', champs: ['agents'] });
  if (typeof req.body?.actif === 'boolean') db.prepare('UPDATE organisations SET actif = ? WHERE id = ?').run(req.body.actif ? 1 : 0, id);
  if (req.body?.reinitialiser === true) {
    r.motdepasse = nouveauMdp();
    db.prepare('UPDATE organisations SET mdp_hash = ? WHERE id = ?').run(await hacherMdp(r.motdepasse), id);
  }
  if (agents) {
    db.prepare('UPDATE organisations SET agents = ? WHERE id = ?').run(JSON.stringify(agents), id);
    // Agent retiré : ses sessions sont coupées immédiatement.
    const retires = db.prepare('SELECT agent FROM sessions WHERE org_id = ?').all(id).map((x) => x.agent).filter((a) => !agents.includes(a));
    for (const a of retires) db.prepare('DELETE FROM sessions WHERE org_id = ? AND agent IS ?').run(id, a);
    journal(req, 'agents_modifies', null, `organisation ${id} · ${agents.join(', ')}`);
  }
  // Désactivation ou nouveau mot de passe : toutes les sessions ouvertes sont coupées.
  if (req.body?.actif === false || r.motdepasse) db.prepare('DELETE FROM sessions WHERE org_id = ?').run(id);
  res.json(r);
});

app.use('/api/admin', admin);

// ---------- Espace autorités et partenaires ----------
app.get('/api/partenaires', (req, res) => {
  res.json(db.prepare('SELECT nom, type, telephone, zone FROM organisations WHERE actif = 1 ORDER BY type, nom').all());
});

const orgPublique = (o) => ({ id: o.id, nom: o.nom, type: o.type, telephone: o.telephone, zone: o.zone, rayon_km: o.rayon_km, agent: o.agent });

// Deux facteurs : mot de passe de l'organisation + code SMS envoyé au portable personnel d'un agent
// enregistré par l'administrateur. Un mot de passe divulgué ne suffit pas ; chaque action porte le numéro de l'agent.
// Étape 1 : identifiant, mot de passe, portable → code envoyé. Étape 2 : les mêmes + code → session.
app.post('/api/pro/connexion', limiteur(30, 15 * 60 * 1000), async (req, res) => {
  const { identifiant, motdepasse, code } = req.body || {};
  const o = typeof identifiant === 'string'
    ? db.prepare('SELECT * FROM organisations WHERE identifiant = ? AND actif = 1').get(identifiant.trim().toLowerCase())
    : null;
  const ok = await verifierMdp(motdepasse, o?.mdp_hash || HASH_FACTICE);
  if (!o || !ok) return res.status(401).json({ erreur: 'Identifiant ou mot de passe incorrect.' });
  const agents = JSON.parse(o.agents);
  if (!agents.length) return res.status(403).json({ erreur: 'Aucun agent enregistré pour cet accès. Demandez à l\'équipe de la plateforme d\'ajouter vos numéros de portable.' });
  const tel = normaliserTel(req.body?.telephone);
  if (!tel) return res.status(400).json({ erreur: 'Indiquez votre numéro de portable d\'agent.', agent: true });
  if (!agents.includes(tel)) {
    journal({ org: { ...o, agent: tel } }, 'connexion_refusee', null, 'numéro non enregistré');
    return res.status(403).json({ erreur: 'Ce numéro n\'est pas enregistré pour cet accès.', agent: true });
  }
  if (code === undefined) {
    const echec = await envoyerCode(tel, (c) => `Espace autorites : votre code est ${c}. Ne le donnez a personne. Pas vous ? Prevenez l'administrateur.`);
    if (echec) return res.status(echec[0]).json({ erreur: echec[1] });
    return res.json({ code_envoye: true, telephone: tel });
  }
  const echec = verifierCode(tel, code);
  if (echec) return res.status(echec[0]).json({ erreur: echec[1], code: true });
  db.prepare('DELETE FROM codes_sms WHERE telephone = ?').run(tel);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("DELETE FROM sessions WHERE expire_le <= datetime('now')").run();
  db.prepare(`INSERT INTO sessions (token_hash, org_id, agent, expire_le) VALUES (?, ?, ?, datetime('now', '+${SESSION_HEURES} hours'))`)
    .run(sha256(token).toString('hex'), o.id, tel);
  journal({ org: { ...o, agent: tel } }, 'connexion');
  res.cookie('session', token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: SESSION_HEURES * 3600e3 });
  res.json(orgPublique({ ...o, agent: tel }));
});

// Session courante (null si visiteur) : jamais d'erreur, pour ne pas polluer les pages publiques.
app.get('/api/pro/moi', (req, res) => res.json(req.org ? orgPublique(req.org) : null));

const pro = express.Router();
pro.use((req, res, next) => (req.org ? next() : res.status(401).json({ erreur: 'Connexion requise.' })));

pro.post('/deconnexion', (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(lireCookie(req, 'session')).toString('hex'));
  res.clearCookie('session', { path: '/' }).json({ ok: true });
});

// Avis de la zone de compétence : avis à vérifier, puis disparitions, puis les plus récents.
// Les signalements confidentiels ne sont montrés qu'aux organisations habilitées.
function avisDeZone(org, { resolu, type }) {
  const where = ['resolu = ?'];
  const params = [resolu === '1' ? 1 : 0];
  if (!ORG_SENSIBLES.includes(org.type)) where.push(`NOT ${PRIVE}`, 'verifie = 1');
  if (TYPES.includes(type)) { where.push('type = ?'); params.push(type); }
  if (org.rayon_km) { where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'); params.push(...boite(org, org.rayon_km)); }
  const rows = db.prepare(`SELECT ${ALL_COLS}, signalements, masque,
      (SELECT COUNT(*) FROM suivis s WHERE s.avis_id = avis.id) AS nb_suivis,
      (SELECT COUNT(*) FROM temoignages t WHERE t.avis_id = avis.id) AS nb_temoignages
    FROM avis WHERE ${where.join(' AND ')}
    ORDER BY verifie ASC, a_confirmer DESC, (type = 'personne' AND statut = 'perdu') DESC, avis.cree_le DESC LIMIT 500`).all(...params);
  return org.rayon_km ? rows.filter((a) => distanceKm(org, a) <= org.rayon_km) : rows;
}

pro.get('/avis', (req, res) => res.json(avisDeZone(req.org, req.query)));

pro.get('/avis.csv', (req, res) => {
  const cols = ['id', 'cree_le', 'type', 'statut', 'verifie', 'titre', 'age', 'sexe', 'taille_cm', 'vetements', 'ville', 'lieu',
    'date_evenement', 'immatriculation', 'numero_serie', 'reference_plainte', 'lien', 'contact_nom', 'contact_tel',
    'compte_nom', 'compte_tel', 'description', 'suivi', 'nb_temoignages', 'lat', 'lng'];
  // Neutralise les formules (=, +, -, @) qu'un tableur exécuterait.
  const cell = (v) => {
    let t = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return `"${t.replace(/"/g, '""')}"`;
  };
  const lignes = [cols.join(';'), ...avisDeZone(req.org, req.query).map((a) => cols.map((c) => cell(a[c])).join(';'))];
  res.type('text/csv; charset=utf-8')
    .attachment(`avis-${new Date().toISOString().slice(0, 10)}.csv`)
    .send('﻿' + lignes.join('\r\n'));
});

pro.post('/avis/:id/suivi', (req, res) => {
  const a = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!a) return res.status(404).json({ erreur: 'Avis introuvable.' });
  const action = SUIVI_ACTIONS.includes(req.body?.action) ? req.body.action : null;
  const message = texte(req.body?.message, { max: 500 });
  if (!action || message === undefined) return res.status(400).json({ erreur: 'Action invalide.' });
  if ((action === 'info' || action === 'masque') && !message) return res.status(400).json({ erreur: 'Ajoutez un message.' });
  if (a.prive && !ORG_SENSIBLES.includes(req.org.type)) return res.status(403).json({ erreur: 'Signalement confidentiel.' });
  // Une disparition en attente n'est publiée que par la Police, la Gendarmerie ou la protection de l'enfance.
  if (!a.verifie && !ORG_SENSIBLES.includes(req.org.type)) return res.status(403).json({ erreur: 'Avis en attente de vérification.' });
  if (!a.verifie && (action === 'verifie' || action === 'retrouve') && !ORG_VERIFICATEURS.includes(req.org.type)) {
    return res.status(403).json({ erreur: 'Cet avis doit d\'abord être vérifié par la Police, la Gendarmerie ou la protection de l\'enfance.' });
  }
  // Jamais de « retrouvé » sur un avis non vérifié : le déclarant est peut-être celui qui cherche l'enfant pour lui nuire.
  if (!a.verifie && action === 'retrouve') return res.status(409).json({ erreur: 'Vérifiez d\'abord l\'identité du déclarant.' });
  // Publier une disparition = avoir contrôlé l'identité du déclarant (pièce, selfies, adresse).
  if (!a.verifie && action === 'verifie' && a.user_id) {
    const statutId = stmtIdentite.get(a.user_id)?.statut;
    if (statutId !== 'verifie') {
      if (statutId !== 'en_attente' || req.body?.identite !== true) {
        return res.status(409).json({ identite: true, erreur: statutId === 'en_attente'
          ? 'Contrôlez la pièce d\'identité et les photos du déclarant, puis confirmez.'
          : 'Le déclarant n\'a pas d\'identité vérifiée : publication impossible.' });
      }
      deciderIdentite(req, a.user_id, true);
    }
  }
  db.prepare('INSERT INTO suivis (avis_id, org_id, action, message) VALUES (?, ?, ?, ?)').run(a.id, req.org.id, action, message);
  let alertes = 0;
  if (action === 'masque') db.prepare('UPDATE avis SET masque = 1 WHERE id = ?').run(a.id);
  else if (a.verifie || action === 'verifie') {
    // Avis suivi par une autorité : protégé contre les faux signalements. Seule l'action « vérifié » publie un avis en attente.
    db.prepare('UPDATE avis SET protege = 1, verifie = 1 WHERE id = ?').run(a.id);
    if (!a.verifie) alertes = lancerDiffusion(stmt.avisComplet.get(a.id), req);
  }
  if (action === 'retrouve') {
    // Son propre avis : clos. Celui d'une famille : elle doit confirmer, sinon la recherche continue.
    if (a.org_id === req.org.id) { db.prepare('UPDATE avis SET resolu = 1 WHERE id = ?').run(a.id); effacerVisage(a.id); }
    else db.prepare('UPDATE avis SET a_confirmer = 1 WHERE id = ?').run(a.id);
  }
  if (action === 'masque' || action === 'verifie' || action === 'retrouve' || a.prive) journal(req, `suivi_${action}`, a.id, message);
  const libelles = {
    pris_en_charge: '🛡️ Pris en charge', verifie: '✅ Avis vérifié et publié', info: 'ℹ️ Information',
    retrouve: '🎉 Retrouvé(e) ? Confirmez sur le site',
  };
  if (libelles[action]) notifierFamille(a.id, { title: `${libelles[action]} — ${req.org.nom}`, body: message || 'Ouvrez votre avis pour les détails.' });
  res.status(201).json({ ok: true, alertes });
});

// Identité du déclarant d'une disparition : Police, Gendarmerie, protection de l'enfance. Journalisé.
function identiteDeclarant(req, res) {
  if (!ORG_VERIFICATEURS.includes(req.org.type)) { res.status(403).json({ erreur: 'Réservé à la Police, la Gendarmerie et la protection de l\'enfance.' }); return null; }
  const a = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!a || a.type !== 'personne' || a.statut !== 'perdu' || !a.user_id) { res.status(404).json({ erreur: 'Aucune identité pour cet avis.' }); return null; }
  return a;
}
pro.get('/avis/:id/identite', (req, res) => {
  const a = identiteDeclarant(req, res);
  if (!a) return;
  const i = lireIdentite(a.user_id);
  if (!i) return res.status(404).json({ erreur: 'Le déclarant n\'a pas fait vérifier son identité.' });
  const limite = plafondAtteint(req, 'consultation_identite', a.id);
  if (limite) return res.status(429).json({ erreur: limite });
  journal(req, 'consultation_identite', a.id, `compte:${a.user_id}`);
  res.json({ ...i, enquete: enqueteActive.get(a.user_id) || null });
});

// Enquête sur un déclarant suspect (Police, Gendarmerie) : leurs consultations de son dossier lui sont masquées
// pendant 30 jours, pour ne pas l'alerter. Une seule enquête active par personne : la rouvrir la prolonge sans
// changer son début. Jamais masquée à l'administrateur, qui peut la clore.
const ENQUETE_JOURS = 30;
const enqueteActive = db.prepare(`SELECT e.id, e.motif, e.debut, e.fin, o.nom AS org_nom FROM enquetes e
  JOIN organisations o ON o.id = e.org_id WHERE e.user_id = ? AND e.fin > datetime('now') ORDER BY e.fin DESC LIMIT 1`);
pro.post('/avis/:id/enquete', (req, res) => {
  if (!ORG_SUSPECTS.includes(req.org.type)) return res.status(403).json({ erreur: 'Réservé à la Police et à la Gendarmerie.' });
  const a = identiteDeclarant(req, res);
  if (!a) return;
  const motif = texte(req.body?.motif, { min: 10, max: 300 });
  if (!motif) return res.status(400).json({ erreur: 'Indiquez le motif et la référence (PV, procédure), 10 caractères minimum.', champs: ['motif'] });
  const active = enqueteActive.get(a.user_id);
  if (active) db.prepare(`UPDATE enquetes SET fin = datetime('now', '+${ENQUETE_JOURS} days') WHERE id = ?`).run(active.id);
  else {
    db.prepare(`INSERT INTO enquetes (user_id, avis_id, org_id, agent, motif, fin) VALUES (?, ?, ?, ?, ?, datetime('now', '+${ENQUETE_JOURS} days'))`)
      .run(a.user_id, a.id, req.org.id, req.org.agent, motif);
  }
  journal(req, active ? 'enquete_prolongee' : 'enquete_ouverte', a.id, `compte:${a.user_id} · ${motif}`);
  res.status(active ? 200 : 201).json(enqueteActive.get(a.user_id));
});
pro.get('/avis/:id/identite/images/:cle', (req, res) => {
  const a = identiteDeclarant(req, res);
  if (!a) return;
  // Images : seulement d'un dossier ouvert (et donc compté) par ce même agent depuis 24 h.
  if (!db.prepare(`SELECT 1 FROM journal WHERE acteur = ? AND action = 'consultation_identite' AND avis_id = ? AND cree_le > datetime('now', '-1 day')`)
    .get(acteur(req), a.id)) return res.status(403).json({ erreur: 'Ouvrez d\'abord le dossier d\'identité.' });
  const img = imageIdentite(a.user_id, req.params.cle);
  if (!img) return res.status(404).json({ erreur: 'Image introuvable.' });
  journal(req, 'image_identite', a.id, `compte:${a.user_id} · ${req.params.cle}`);
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }).send(img);
});

// Données sensibles (signalements confidentiels, visages) : organisations habilitées seulement.
const sensible = (req, res, next) => (ORG_SENSIBLES.includes(req.org.type) ? next()
  : res.status(403).json({ erreur: 'Réservé à la Police, la Gendarmerie, aux hôpitaux et à la protection de l\'enfance.' }));

pro.get('/rapprochements', sensible, (req, res) => res.json(aRapprocher(req.org)));
pro.post('/rapprochements', sensible, (req, res) => {
  const erreur = confirmerRapprochement(req, Number(req.body?.perdu_id) || 0, Number(req.body?.trouve_id) || 0);
  erreur ? res.status(400).json({ erreur }) : res.status(201).json({ ok: true });
});

// Recherche par visage : autorités habilitées, quota quotidien, chaque recherche est journalisée.
// La photo n'est jamais enregistrée.
const quotaVisagesOrg = quota(100, 24 * 60 * 60 * 1000);
pro.post('/recherche-visage', sensible, async (req, res) => {
  if (!quotaVisagesOrg(req.org.id)) return res.status(429).json({ erreur: 'Quota de recherches atteint pour aujourd\'hui.' });
  const limite = plafondAtteint(req, 'recherche_visage');
  if (limite) return res.status(429).json({ erreur: limite });
  const img = decoderJpeg(req.body?.photo, MAX_PHOTO_BYTES);
  if (!img) return res.status(400).json({ erreur: 'Photo invalide (JPEG, 3 Mo max).' });
  const statut = req.body?.statut === 'trouve' ? 'trouve' : 'perdu';
  let r;
  try { r = await vision.visage(img); } catch { return res.status(400).json({ erreur: 'Photo illisible.' }); }
  const resultats = r.descripteur ? visagesProches(r.descripteur, { statut }) : [];
  journal(req, 'recherche_visage', null, `${statut} · ${r.nb} visage(s) · ${resultats.length} résultat(s)`);
  res.json({ visages: r.nb, qualite: r.qualite, conseil: CONSEILS_PHOTO[r.qualite] || null, resultats });
});

// Correspondances trouvées par des citoyens et personnes signalées comme trouvées : la police peut rappeler
// le demandeur (identité vérifiée par SMS). Consultation journalisée.
pro.get('/correspondances-citoyens', sensible, (req, res) => {
  journal(req, 'consultation_correspondances');
  res.json(db.prepare(`SELECT j.id AS jid, j.cree_le AS quand, j.acteur, j.action, j.detail, a.id, a.titre, a.ville, a.photo, a.type, a.resolu
    FROM journal j JOIN avis a ON a.id = j.avis_id
    WHERE j.action IN ('recherche_visage_citoyen', 'trouve_signale', 'visage_erreur_signalee') AND j.cree_le > datetime('now', '-14 days')
    ORDER BY j.id DESC LIMIT 100`).all());
});

// Notifications de l'organisation : avis à vérifier, correspondances de visage, refus des familles.
pro.post('/notifications', (req, res) => {
  const sub = req.body?.abonnement;
  const cleOk = (k, max) => typeof k === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(k) && k.length <= max;
  if (!sub || !endpointValide(sub.endpoint) || !cleOk(sub.keys?.p256dh, 200) || !cleOk(sub.keys?.auth, 100)) {
    return res.status(400).json({ erreur: 'Navigateur non compatible avec les notifications.' });
  }
  db.prepare('INSERT OR REPLACE INTO abonnements_org (org_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
    .run(req.org.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth);
  res.status(201).json({ ok: true });
});

app.use('/api/pro', pro);
app.use('/api', (req, res) => res.status(404).json({ erreur: 'Route inconnue.' }));

// ---------- Pages ----------
const INDEX_HTML = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');

// Lien partageable : aperçu (titre + photo) dans WhatsApp, Facebook, etc.
app.get('/avis/:id', (req, res) => {
  const a = stmt.avisVisible.get(Number(req.params.id) || 0);
  let html = INDEX_HTML;
  if (a) {
    const base = `${req.protocol}://${req.get('host')}`;
    const statut = a.resolu ? 'RETROUVÉ' : a.type === 'suspect' ? 'RECHERCHÉ PAR LA POLICE'
      : a.statut === 'trouve' ? 'TROUVÉ' : a.statut === 'vole' ? 'VOLÉ' : a.type === 'personne' ? 'DISPARITION' : 'PERDU';
    const meta = [
      ['og:type', 'article'],
      ['og:title', `${statut} — ${a.titre} (${a.ville})`],
      ['og:description', a.description.slice(0, 200)],
      ['og:url', `${base}/avis/${a.id}`],
      a.photo && ['og:image', `${base}/uploads/${a.photo}.jpg`],
    ].filter(Boolean).map(([k, v]) => `<meta property="${k}" content="${echapperHtml(v)}">`);
    meta.push(`<meta name="twitter:card" content="${a.photo ? 'summary_large_image' : 'summary'}">`);
    html = html.replace('</head>', `  ${meta.join('\n  ')}\n</head>`);
  }
  res.type('html').set('Cache-Control', 'no-cache').send(html);
});

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '365d', immutable: true, fallthrough: false }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));

// Erreurs (JSON trop gros, JSON mal formé, fichier absent, etc.)
app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    erreur: status === 413 ? 'Envoi trop volumineux.' : status === 404 ? 'Introuvable.' : status < 500 ? 'Requête invalide.' : 'Erreur serveur.',
  });
});

// Sauvegarde quotidienne cohérente (copier un SQLite en marche peut donner une copie corrompue).
// À copier hors du serveur avec uploads/, identites/ et les clés (ou fournir SECRET et IDENTITE_KEY).
const SAUVEGARDES_DIR = path.join(DATA_DIR, 'sauvegardes');
function sauvegarder() {
  try {
    fs.mkdirSync(SAUVEGARDES_DIR, { recursive: true, mode: 0o700 });
    const fichier = path.join(SAUVEGARDES_DIR, `avis-${new Date().toISOString().slice(0, 10)}.db`);
    fs.rmSync(fichier, { force: true });
    db.exec(`VACUUM INTO '${fichier.replace(/'/g, "''")}'`);
    fs.chmodSync(fichier, 0o600);
    const anciennes = fs.readdirSync(SAUVEGARDES_DIR).filter((f) => /^avis-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -SAUVEGARDES_JOURS);
    for (const f of anciennes) fs.rmSync(path.join(SAUVEGARDES_DIR, f));
    // Ancre hors de la base : les journaux de l'hébergeur gardent l'état du journal chaque jour.
    const n = db.prepare('SELECT COUNT(*) AS n FROM journal').get().n;
    console.log(`Sauvegarde ${path.basename(fichier)} · journal : ${n} lignes, dernier sceau ${dernierSceau.slice(0, 16)}`);
  } catch (e) { console.error('🚨 Sauvegarde impossible :', e.message); }
}

const server = app.listen(PORT, () => {
  console.log(`Avis de recherche → http://localhost:${PORT}`);
  const integrite = db.prepare('PRAGMA quick_check').get();
  if (Object.values(integrite)[0] !== 'ok') console.error('🚨 Base de données endommagée :', integrite);
  const j = verifierJournal();
  if (!j.ok) console.error(`🚨 Journal modifié : chaîne rompue à la ligne ${j.rupture}.`);
  sauvegarder();
  setInterval(sauvegarder, 24 * 60 * 60 * 1000).unref();
  if (process.env.ADMIN_TOKEN && !ADMIN_TOKEN) console.warn('⚠️ ADMIN_TOKEN trop court (24 caractères minimum) : administration désactivée.');
  if (ADMIN_TOKEN && !ADMIN_TELEPHONES.length) console.warn('⚠️ ADMIN_TELEPHONES non défini : administration protégée par la seule clé.');
  if (!process.env.IDENTITE_KEY) console.warn('⚠️ IDENTITE_KEY non définie : clé de chiffrement des pièces d\'identité stockée avec les données (DATA_DIR).');
  if (!sms.configure()) console.warn('⚠️ SMS_PROVIDER non configuré : aucun compte citoyen ne peut être créé.');
  if (smile.partiel) console.warn('⚠️ Smile ID désactivé : SMILE_PARTNER_ID, SMILE_API_KEY et SMILE_CALLBACK_URL sont tous nécessaires.');
  if (smile.actif) reprendreSmile();
  // Charge le modèle de vision dès le démarrage : la première recherche par photo reste rapide.
  vision.prechauffer().then(reindexerVisages).catch((err) => console.error('vision indisponible :', err.message));
});

// Arrêt propre : termine les requêtes en cours puis ferme la base.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
