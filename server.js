'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const webpush = require('web-push');
const vision = require('./vision');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const REPORTS_TO_HIDE = 3;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_THUMB_BYTES = 400 * 1024;
const TYPES = ['personne', 'animal', 'objet'];
const STATUTS = ['perdu', 'trouve'];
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
    type TEXT NOT NULL CHECK (type IN ('personne','animal','objet')),
    statut TEXT NOT NULL CHECK (statut IN ('perdu','trouve')),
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
`);

// Migrations : colonnes ajoutées après la première version.
const colonnes = new Set(db.prepare('PRAGMA table_info(avis)').all().map((c) => c.name));
for (const [nom, def] of [['protege', 'INTEGER NOT NULL DEFAULT 0'], ['lat', 'REAL'], ['lng', 'REAL'],
  ['masque', 'INTEGER NOT NULL DEFAULT 0'], ['org_id', 'INTEGER'], ['sexe', 'TEXT'], ['taille_cm', 'INTEGER'],
  ['vetements', 'TEXT'], ['contact_public', 'INTEGER NOT NULL DEFAULT 1']]) {
  if (!colonnes.has(nom)) db.exec(`ALTER TABLE avis ADD COLUMN ${nom} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_avis_pos ON avis (lat, lng)');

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
const VISIBLE = `(masque = 0 AND NOT ${PRIVE} AND (signalements < ${REPORTS_TO_HIDE} OR protege = 1))`;
// Colonnes publiques : le téléphone n'apparaît que si la famille l'a accepté.
const PUBLIC_COLS = `avis.id, type, statut, titre, description, age, sexe, taille_cm, vetements, ville, lieu, date_evenement,
  photo, contact_nom, CASE WHEN contact_public = 1 THEN contact_tel END AS contact_tel, contact_public,
  resolu, lat, lng, avis.cree_le,
  (SELECT o.nom FROM organisations o WHERE o.id = avis.org_id) AS org_nom,
  (SELECT o.type FROM organisations o WHERE o.id = avis.org_id) AS org_type,
  (SELECT s.action FROM suivis s WHERE s.avis_id = avis.id AND s.action != 'masque' ORDER BY s.id DESC LIMIT 1) AS suivi`;

// Colonnes complètes (autorités, admin, famille) : téléphone toujours présent.
const ALL_COLS = PUBLIC_COLS.replace('CASE WHEN contact_public = 1 THEN contact_tel END AS contact_tel', 'contact_tel')
  + `, (${PRIVE}) AS prive`;

const stmt = {
  avisVisible: db.prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE id = ? AND ${VISIBLE}`),
  avisComplet: db.prepare(`SELECT ${ALL_COLS}, masque, signalements FROM avis WHERE id = ?`),
  avisPrive: db.prepare('SELECT id, photo, token_hash FROM avis WHERE id = ?'),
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

function destinataires(a) {
  if (a.prive) return []; // jamais d'alerte publique pour une personne trouvée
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
  const titres = {
    personne: a.statut === 'perdu' ? '🚨 Personne disparue' : '🙋 Personne trouvée',
    animal: a.statut === 'perdu' ? '🐾 Animal perdu' : '🐾 Animal trouvé',
    objet: a.statut === 'perdu' ? '📦 Objet perdu' : '📦 Objet trouvé',
  };
  const urgence = a.type === 'personne' && a.statut === 'perdu' ? 'high' : 'normal';
  for (let i = 0; i < liste.length; i += 50) {
    await Promise.allSettled(liste.slice(i, i + 50).map(({ s, d }) => envoyerPush(s, {
      title: `${titres[a.type]} — ${a.ville}`,
      body: `${a.titre}${d < 1 ? ' · à moins d\'1 km' : ` · à ${Math.round(d)} km`} de votre zone « ${s.zone} »`,
      url: `/avis/${a.id}`,
      tag: `avis-${a.id}`,
      image: a.photo ? `/uploads/${a.photo}.jpg` : undefined,
    }, urgence)));
  }
}

// ---------- Recherche visuelle (objets et animaux) ----------
const TYPES_VISUELS = ['objet', 'animal'];

// Calcule l'empreinte de la photo, puis prévient les propriétaires d'objets perdus qui ressemblent à un objet trouvé.
async function indexerPhoto(a) {
  const v = await vision.empreinte(fs.readFileSync(fichiersPhoto(a.photo)[1]));
  db.prepare('INSERT OR REPLACE INTO empreintes (avis_id, vecteur) VALUES (?, ?)').run(a.id, vision.versBlob(v));
  if (a.statut !== 'trouve') return;
  for (const r of ressemblances(v, { type: a.type, statut: 'perdu', exclure: a.id })) {
    if (r.score < SEUIL_ALERTE_OBJET) break;
    notifierFamille(r.id, {
      title: a.type === 'animal' ? '🐾 Un animal qui ressemble au vôtre a été trouvé' : '📦 Un objet qui ressemble au vôtre a été trouvé',
      body: `${a.titre} — ${a.ville}. Vérifiez la photo.`,
      url: `/avis/${a.id}`,
      tag: `ressemblance-${r.id}-${a.id}`,
    }, 'normal');
  }
}

function ressemblances(v, { type, statut, exclure = 0, limite = 12 }) {
  const where = [VISIBLE, 'resolu = 0', 'avis.id != ?'];
  const params = [exclure];
  if (TYPES_VISUELS.includes(type)) { where.push('type = ?'); params.push(type); } else where.push(`type IN ('objet','animal')`);
  if (STATUTS.includes(statut)) { where.push('statut = ?'); params.push(statut); }
  const rows = db.prepare(`SELECT ${PUBLIC_COLS}, e.vecteur FROM avis JOIN empreintes e ON e.avis_id = avis.id
    WHERE ${where.join(' AND ')}`).all(...params);
  return rows
    .map(({ vecteur, ...a }) => ({ ...a, score: vision.similarite(v, vision.depuisBlob(vecteur)) }))
    .filter((a) => a.score >= SEUIL_RESSEMBLANCE)
    .sort((x, y) => y.score - x.score)
    .slice(0, limite);
}

// ---------- Rapprochement personnes trouvées ↔ disparues ----------
// Score sur 100 : sexe, âge, taille, distance et dates compatibles. Les incompatibilités nettes excluent.
function candidats(t, limite = 5) {
  const where = [`type = 'personne'`, `statut = 'perdu'`, 'resolu = 0', 'masque = 0'];
  const params = [];
  if (t.lat != null) { where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'); params.push(...boite(t, 150)); }
  const jour = (d) => Date.parse(String(d).slice(0, 10)) / 864e5;
  return db.prepare(`SELECT ${ALL_COLS} FROM avis WHERE ${where.join(' AND ')} LIMIT 2000`).all(...params)
    .map((p) => {
      let score = 0;
      if (t.sexe && p.sexe) { if (t.sexe !== p.sexe) return null; score += 25; }
      if (t.age != null && p.age != null) {
        const ecart = Math.abs(t.age - p.age);
        if (ecart > 8) return null;
        score += 25 * (1 - ecart / 8);
      }
      if (t.taille_cm && p.taille_cm) {
        const ecart = Math.abs(t.taille_cm - p.taille_cm);
        if (ecart > 25) return null;
        score += 10 * Math.max(0, 1 - ecart / 15);
      }
      const km = t.lat != null && p.lat != null ? distanceKm(t, p) : null;
      if (km != null) score += 25 * Math.max(0, 1 - km / 100);
      const jours = jour(t.date_evenement) - jour(p.date_evenement);
      if (jours < -2) return null; // trouvé avant d'avoir disparu
      score += 15 * Math.max(0, 1 - jours / 180);
      return { ...p, score: Math.round(score), distance_km: km == null ? null : Math.round(km * 10) / 10 };
    })
    .filter(Boolean)
    .sort((x, y) => y.score - x.score)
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

function confirmerRapprochement(perduId, trouveId, org) {
  const p = stmt.avisComplet.get(perduId);
  const t = stmt.avisComplet.get(trouveId);
  if (!p || !t || p.type !== 'personne' || t.type !== 'personne' || p.statut !== 'perdu' || t.statut !== 'trouve') return false;
  db.prepare('INSERT INTO rapprochements (perdu_id, trouve_id, org_id) VALUES (?, ?, ?)').run(p.id, t.id, org?.id ?? null);
  db.prepare('UPDATE avis SET resolu = 1, protege = 1 WHERE id IN (?, ?)').run(p.id, t.id);
  if (org) {
    db.prepare(`INSERT INTO suivis (avis_id, org_id, action, message) VALUES (?, ?, 'retrouve', ?)`)
      .run(p.id, org.id, `Personne retrouvée (rapprochement confirmé). Contact : ${org.nom}, ${org.telephone}.`);
  }
  notifierFamille(p.id, {
    title: '🎉 Votre proche a été retrouvé(e)',
    body: org ? `Contactez ${org.nom} au ${org.telephone}.` : 'Contactez la police au 17 pour les démarches.',
  });
  return true;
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
app.use('/api', express.json({ limit: '5mb' }));

// ---------- Session des organisations partenaires ----------
function lireCookie(req, nom) {
  const c = (req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(nom + '='));
  try { return c ? decodeURIComponent(c.slice(nom.length + 1)) : null; } catch { return null; }
}
const stmtSession = db.prepare(`SELECT o.* FROM sessions s JOIN organisations o ON o.id = s.org_id
  WHERE s.token_hash = ? AND s.expire_le > datetime('now') AND o.actif = 1`);
app.use('/api', (req, res, next) => {
  const t = lireCookie(req, 'session');
  req.org = t ? stmtSession.get(sha256(t).toString('hex')) || null : null;
  next();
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
    where.push(`(titre LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR ville LIKE ? ESCAPE '\\' OR lieu LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }

  const page = Math.max(0, Math.min(1000, parseInt(req.query.page, 10) || 0));
  const parPage = 24;
  const rows = db
    .prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE ${where.join(' AND ')} ORDER BY cree_le DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, parPage + 1, page * parPage);

  res.json({ avis: rows.slice(0, parPage), suivant: rows.length > parPage });
});

// Accès complet : autorité connectée, administrateur, ou famille (code de gestion).
function accesComplet(req, id) {
  if (req.org || egalSecret(ADMIN_TOKEN, req.get('X-Admin'))) return true;
  const t = req.get('X-Token');
  return !!t && tokenValide(stmt.avisPrive.get(id), t);
}

app.get('/api/avis/:id', (req, res) => {
  const id = Number(req.params.id) || 0;
  const complet = accesComplet(req, id);
  const row = complet ? stmt.avisComplet.get(id) : stmt.avisVisible.get(id);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  if (complet) row.nb_temoignages = db.prepare('SELECT COUNT(*) AS n FROM temoignages WHERE avis_id = ?').get(id).n;
  row.suivis = db.prepare(`SELECT s.action, s.message, s.cree_le, o.nom AS org_nom, o.type AS org_type
    FROM suivis s JOIN organisations o ON o.id = s.org_id
    WHERE s.avis_id = ? AND s.action != 'masque' ORDER BY s.id`).all(row.id);
  res.json(row);
});

app.post('/api/avis', limiteur(Number(process.env.PUBLICATIONS_PAR_HEURE) || 10, 60 * 60 * 1000), (req, res) => {
  const b = req.body || {};
  const champs = {
    type: TYPES.includes(b.type) ? b.type : undefined,
    statut: STATUTS.includes(b.statut) ? b.statut : undefined,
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
  };

  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  // Tolérance d'un jour pour les fuseaux horaires en avance sur UTC.
  const demain = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  if (champs.date_evenement && champs.date_evenement > demain) invalides.push('date_evenement');
  if (invalides.length) return res.status(400).json({ erreur: 'Champs invalides.', champs: invalides });

  let photo = null;
  if (b.photo) {
    const grande = decoderJpeg(b.photo, MAX_PHOTO_BYTES);
    const mini = b.miniature ? decoderJpeg(b.miniature, MAX_THUMB_BYTES) : grande;
    if (!grande || !mini) return res.status(400).json({ erreur: 'Photo invalide (JPEG, 3 Mo max).', champs: ['photo'] });
    photo = crypto.randomBytes(16).toString('hex');
    const [f1, f2] = fichiersPhoto(photo);
    fs.writeFileSync(f1, grande);
    fs.writeFileSync(f2, mini);
  }

  const token = crypto.randomBytes(24).toString('base64url');
  try {
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO avis (type, statut, titre, description, age, ville, lieu, date_evenement, photo, contact_nom, contact_tel,
                  lat, lng, token_hash, org_id, protege, sexe, taille_cm, vetements, contact_public)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(champs.type, champs.statut, champs.titre, champs.description, champs.age, champs.ville, champs.lieu,
        champs.date_evenement, photo, champs.contact_nom, champs.contact_tel, champs.position.lat, champs.position.lng,
        sha256(token).toString('hex'), req.org?.id ?? null, req.org ? 1 : 0,
        champs.sexe, champs.taille_cm, champs.vetements, champs.contact_public);
    const avis = stmt.avisComplet.get(Number(lastInsertRowid));
    // Le quota ne compte que les publications qui alertent réellement quelqu'un.
    let liste = destinataires(avis);
    if (liste.length && !req.org && !quotaDiffusion(req.ip)) liste = [];
    res.status(201).json({ id: avis.id, token, alertes: liste.length, prive: !!avis.prive });
    // Envoi et analyse en arrière-plan : la publication ne dépend ni des services push ni de la vision.
    if (liste.length) diffuser(avis, liste).catch((err) => console.error('diffusion', err));
    if (photo && TYPES_VISUELS.includes(avis.type)) indexerPhoto(avis).catch((err) => console.error('vision', err.message));
  } catch (err) {
    supprimerPhoto(photo);
    throw err;
  }
});

app.post('/api/avis/:id/resolu', limiteur(30, 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!tokenValide(row, req.get('X-Token'))) return res.status(403).json({ erreur: 'Code de gestion invalide.' });
  db.prepare('UPDATE avis SET resolu = ? WHERE id = ?').run(req.body?.resolu === false ? 0 : 1, row.id);
  res.json({ ok: true });
});

app.delete('/api/avis/:id', limiteur(30, 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!tokenValide(row, req.get('X-Token'))) return res.status(403).json({ erreur: 'Code de gestion invalide.' });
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
  if (!accesComplet(req, id)) return res.status(403).json({ erreur: 'Accès réservé à la famille et aux autorités.' });
  res.json(db.prepare('SELECT id, message, contact, cree_le FROM temoignages WHERE avis_id = ? ORDER BY id DESC').all(id));
});

// La famille (code de gestion) reçoit les nouvelles de son avis par notification.
app.post('/api/avis/:id/suivre', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!tokenValide(row, req.get('X-Token'))) return res.status(403).json({ erreur: 'Code de gestion invalide.' });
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
  if (!stmt.avisPrive.get(id)) return res.status(404).json({ erreur: 'Avis introuvable.' });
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
  const typesOk = Array.isArray(types) ? [...new Set(types)].filter((t) => TYPES.includes(t)) : [];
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
admin.use(limiteur(60, 60 * 1000), (req, res, next) =>
  egalSecret(ADMIN_TOKEN, req.get('X-Admin')) ? next() : res.status(403).json({ erreur: 'Clé admin invalide.' }));

admin.get('/signales', (req, res) => {
  res.json(db.prepare(`SELECT ${ALL_COLS}, signalements, protege, masque FROM avis
    WHERE (signalements > 0 AND protege = 0) OR masque = 1
    ORDER BY masque DESC, signalements DESC, avis.cree_le DESC LIMIT 100`).all());
});

// Avis récents pas encore vérifiés (ni par l'admin, ni par une autorité).
admin.get('/nouveaux', (req, res) => {
  res.json(db.prepare(`SELECT ${ALL_COLS}, signalements, masque FROM avis
    WHERE protege = 0 AND masque = 0 AND resolu = 0 ORDER BY avis.cree_le DESC LIMIT 50`).all());
});

admin.post('/avis/:id/cloturer', (req, res) => {
  const { changes } = db.prepare('UPDATE avis SET resolu = 1 WHERE id = ?').run(Number(req.params.id) || 0);
  changes ? res.json({ ok: true }) : res.status(404).json({ erreur: 'Avis introuvable.' });
});

admin.get('/rapprochements', (req, res) => res.json(aRapprocher(null)));
admin.post('/rapprochements', (req, res) => {
  const ok = confirmerRapprochement(Number(req.body?.perdu_id) || 0, Number(req.body?.trouve_id) || 0, null);
  ok ? res.status(201).json({ ok: true }) : res.status(400).json({ erreur: 'Rapprochement impossible.' });
});

admin.post('/avis/:id/valider', (req, res) => {
  const { changes } = db.prepare('UPDATE avis SET protege = 1, masque = 0 WHERE id = ?').run(Number(req.params.id) || 0);
  changes ? res.json({ ok: true }) : res.status(404).json({ erreur: 'Avis introuvable.' });
});

admin.delete('/avis/:id', (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  stmt.supprimer.run(row.id);
  supprimerPhoto(row.photo);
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
const ORG_COLS = 'id, nom, type, telephone, zone, lat, lng, rayon_km, identifiant, actif, cree_le';

admin.get('/organisations', (req, res) => {
  res.json(db.prepare(`SELECT ${ORG_COLS} FROM organisations ORDER BY actif DESC, type, nom`).all());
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
  };
  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  if (invalides.length) return res.status(400).json({ erreur: 'Champs invalides.', champs: invalides });
  if (db.prepare('SELECT 1 FROM organisations WHERE identifiant = ?').get(champs.identifiant)) {
    return res.status(409).json({ erreur: 'Cet identifiant existe déjà.', champs: ['identifiant'] });
  }
  const mdp = nouveauMdp();
  const { lastInsertRowid } = db.prepare(`INSERT INTO organisations (nom, type, telephone, zone, lat, lng, rayon_km, identifiant, mdp_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(champs.nom, champs.type, champs.telephone, champs.zone,
    pos?.lat ?? null, pos?.lng ?? null, champs.rayon, champs.identifiant, await hacherMdp(mdp));
  // Le mot de passe n'est affiché qu'une fois : il n'est stocké que sous forme de hash.
  res.status(201).json({ id: Number(lastInsertRowid), identifiant: champs.identifiant, motdepasse: mdp });
});

admin.post('/organisations/:id', async (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!db.prepare('SELECT 1 FROM organisations WHERE id = ?').get(id)) return res.status(404).json({ erreur: 'Organisation introuvable.' });
  const r = { ok: true };
  if (typeof req.body?.actif === 'boolean') db.prepare('UPDATE organisations SET actif = ? WHERE id = ?').run(req.body.actif ? 1 : 0, id);
  if (req.body?.reinitialiser === true) {
    r.motdepasse = nouveauMdp();
    db.prepare('UPDATE organisations SET mdp_hash = ? WHERE id = ?').run(await hacherMdp(r.motdepasse), id);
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

const orgPublique = (o) => ({ id: o.id, nom: o.nom, type: o.type, telephone: o.telephone, zone: o.zone, rayon_km: o.rayon_km });

app.post('/api/pro/connexion', limiteur(10, 15 * 60 * 1000), async (req, res) => {
  const { identifiant, motdepasse } = req.body || {};
  const o = typeof identifiant === 'string'
    ? db.prepare('SELECT * FROM organisations WHERE identifiant = ? AND actif = 1').get(identifiant.trim().toLowerCase())
    : null;
  const ok = await verifierMdp(motdepasse, o?.mdp_hash || HASH_FACTICE);
  if (!o || !ok) return res.status(401).json({ erreur: 'Identifiant ou mot de passe incorrect.' });
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("DELETE FROM sessions WHERE expire_le <= datetime('now')").run();
  db.prepare(`INSERT INTO sessions (token_hash, org_id, expire_le) VALUES (?, ?, datetime('now', '+${SESSION_HEURES} hours'))`)
    .run(sha256(token).toString('hex'), o.id);
  res.cookie('session', token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: SESSION_HEURES * 3600e3 });
  res.json(orgPublique(o));
});

// Session courante (null si visiteur) : jamais d'erreur, pour ne pas polluer les pages publiques.
app.get('/api/pro/moi', (req, res) => res.json(req.org ? orgPublique(req.org) : null));

const pro = express.Router();
pro.use((req, res, next) => (req.org ? next() : res.status(401).json({ erreur: 'Connexion requise.' })));

pro.post('/deconnexion', (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(lireCookie(req, 'session')).toString('hex'));
  res.clearCookie('session', { path: '/' }).json({ ok: true });
});

// Avis de la zone de compétence : disparitions de personnes en premier, puis les plus récents.
function avisDeZone(org, { resolu, type }) {
  const where = ['resolu = ?'];
  const params = [resolu === '1' ? 1 : 0];
  if (TYPES.includes(type)) { where.push('type = ?'); params.push(type); }
  if (org.rayon_km) { where.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'); params.push(...boite(org, org.rayon_km)); }
  const rows = db.prepare(`SELECT ${ALL_COLS}, signalements, masque,
      (SELECT COUNT(*) FROM suivis s WHERE s.avis_id = avis.id) AS nb_suivis,
      (SELECT COUNT(*) FROM temoignages t WHERE t.avis_id = avis.id) AS nb_temoignages
    FROM avis WHERE ${where.join(' AND ')}
    ORDER BY (type = 'personne' AND statut = 'perdu') DESC, avis.cree_le DESC LIMIT 500`).all(...params);
  return org.rayon_km ? rows.filter((a) => distanceKm(org, a) <= org.rayon_km) : rows;
}

pro.get('/avis', (req, res) => res.json(avisDeZone(req.org, req.query)));

pro.get('/avis.csv', (req, res) => {
  const cols = ['id', 'cree_le', 'type', 'statut', 'titre', 'age', 'sexe', 'taille_cm', 'vetements', 'ville', 'lieu', 'date_evenement',
    'contact_nom', 'contact_tel', 'description', 'suivi', 'nb_temoignages', 'lat', 'lng'];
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
  db.prepare('INSERT INTO suivis (avis_id, org_id, action, message) VALUES (?, ?, ?, ?)').run(a.id, req.org.id, action, message);
  if (action === 'retrouve') db.prepare('UPDATE avis SET resolu = 1, protege = 1 WHERE id = ?').run(a.id);
  else if (action === 'masque') db.prepare('UPDATE avis SET masque = 1 WHERE id = ?').run(a.id);
  // Un avis suivi par une autorité ne peut plus être masqué par de faux signalements.
  else db.prepare('UPDATE avis SET protege = 1 WHERE id = ?').run(a.id);
  const libelles = { pris_en_charge: '🛡️ Pris en charge', verifie: '✅ Avis vérifié', info: 'ℹ️ Information', retrouve: '🎉 Retrouvé' };
  if (libelles[action]) notifierFamille(a.id, { title: `${libelles[action]} — ${req.org.nom}`, body: message || 'Ouvrez votre avis pour les détails.' });
  res.status(201).json({ ok: true });
});

pro.get('/rapprochements', (req, res) => res.json(aRapprocher(req.org)));
pro.post('/rapprochements', (req, res) => {
  const ok = confirmerRapprochement(Number(req.body?.perdu_id) || 0, Number(req.body?.trouve_id) || 0, req.org);
  ok ? res.status(201).json({ ok: true }) : res.status(400).json({ erreur: 'Rapprochement impossible.' });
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
    const statut = a.resolu ? 'RETROUVÉ' : a.statut === 'trouve' ? 'TROUVÉ' : a.type === 'personne' ? 'DISPARITION' : 'PERDU';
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

const server = app.listen(PORT, () => {
  console.log(`Avis de recherche → http://localhost:${PORT}`);
  // Charge le modèle de vision dès le démarrage : la première recherche par photo reste rapide.
  vision.prechauffer().catch((err) => console.error('vision indisponible :', err.message));
});

// Arrêt propre : termine les requêtes en cours puis ferme la base.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
