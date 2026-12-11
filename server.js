'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const REPORTS_TO_HIDE = 3;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Base de données ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'avis.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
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
    token_hash TEXT NOT NULL,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_avis_liste ON avis (signalements, resolu, cree_le DESC);
  CREATE TABLE IF NOT EXISTS signalements (
    avis_id INTEGER NOT NULL REFERENCES avis(id) ON DELETE CASCADE,
    ip_hash TEXT NOT NULL,
    PRIMARY KEY (avis_id, ip_hash)
  );
`);

const PUBLIC_COLS = `id, type, statut, titre, description, age, ville, lieu, date_evenement,
  photo, contact_nom, contact_tel, resolu, cree_le`;

// ---------- Utilitaires ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function tokenValide(row, token) {
  if (!row || typeof token !== 'string' || !token) return false;
  const a = Buffer.from(row.token_hash, 'hex');
  const b = Buffer.from(sha256(token), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function texte(v, { min = 0, max }) {
  if (typeof v !== 'string') return min === 0 ? null : undefined;
  const s = v.trim().replace(/\s+\n/g, '\n');
  if (s.length < min || s.length > max) return undefined;
  return s || null;
}

function sauverPhoto(dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return undefined;
  const buf = Buffer.from(m[1], 'base64');
  // Vérifie la signature JPEG réelle, pas seulement le type déclaré.
  if (buf.length > MAX_PHOTO_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return undefined;
  const nom = crypto.randomBytes(16).toString('hex') + '.jpg';
  fs.writeFileSync(path.join(UPLOAD_DIR, nom), buf);
  return nom;
}

// Limiteur simple en mémoire (suffisant pour une instance unique).
function limiteur(max, fenetreMs) {
  const hits = new Map();
  setInterval(() => hits.clear(), fenetreMs).unref();
  return (req, res, next) => {
    const n = (hits.get(req.ip) || 0) + 1;
    hits.set(req.ip, n);
    if (n > max) return res.status(429).json({ erreur: 'Trop de requêtes. Réessayez plus tard.' });
    next();
  };
}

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
    'Permissions-Policy': 'geolocation=(), camera=(self)',
  });
  next();
});

app.use(express.json({ limit: '5mb' }));

// Liste + recherche
app.get('/api/avis', (req, res) => {
  const where = ['signalements < ?'];
  const params = [REPORTS_TO_HIDE];
  const { q, type, statut, resolu } = req.query;

  if (['personne', 'animal', 'objet'].includes(type)) { where.push('type = ?'); params.push(type); }
  if (['perdu', 'trouve'].includes(statut)) { where.push('statut = ?'); params.push(statut); }
  where.push('resolu = ?'); params.push(resolu === '1' ? 1 : 0);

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

app.get('/api/avis/:id', (req, res) => {
  const row = db.prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE id = ? AND signalements < ?`).get(Number(req.params.id) || 0, REPORTS_TO_HIDE);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  res.json(row);
});

app.post('/api/avis', limiteur(10, 60 * 60 * 1000), (req, res) => {
  const b = req.body || {};
  const champs = {
    type: ['personne', 'animal', 'objet'].includes(b.type) ? b.type : undefined,
    statut: ['perdu', 'trouve'].includes(b.statut) ? b.statut : undefined,
    titre: texte(b.titre, { min: 2, max: 120 }),
    description: texte(b.description, { min: 10, max: 3000 }),
    ville: texte(b.ville, { min: 2, max: 80 }),
    lieu: texte(b.lieu, { max: 160 }),
    date_evenement: /^\d{4}-\d{2}-\d{2}$/.test(b.date_evenement) && !isNaN(Date.parse(b.date_evenement)) ? b.date_evenement : undefined,
    contact_nom: texte(b.contact_nom, { min: 2, max: 80 }),
    contact_tel: typeof b.contact_tel === 'string' && /^\+?[\d\s.-]{6,20}$/.test(b.contact_tel.trim()) ? b.contact_tel.trim() : undefined,
    age: b.age === '' || b.age == null ? null : Number.isInteger(Number(b.age)) && b.age >= 0 && b.age <= 130 ? Number(b.age) : undefined,
  };

  const invalides = Object.entries(champs).filter(([, v]) => v === undefined).map(([k]) => k);
  if (champs.date_evenement && champs.date_evenement > new Date().toISOString().slice(0, 10)) invalides.push('date_evenement');
  if (invalides.length) return res.status(400).json({ erreur: 'Champs invalides.', champs: invalides });

  let photo = null;
  if (b.photo) {
    photo = sauverPhoto(b.photo);
    if (!photo) return res.status(400).json({ erreur: 'Photo invalide (JPEG, 3 Mo max).', champs: ['photo'] });
  }

  const token = crypto.randomBytes(24).toString('base64url');
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO avis (type, statut, titre, description, age, ville, lieu, date_evenement, photo, contact_nom, contact_tel, token_hash)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(champs.type, champs.statut, champs.titre, champs.description, champs.age, champs.ville, champs.lieu,
      champs.date_evenement, photo, champs.contact_nom, champs.contact_tel, sha256(token));

  res.status(201).json({ id: Number(lastInsertRowid), token });
});

const lireAvecToken = (req) => db.prepare('SELECT id, photo, token_hash FROM avis WHERE id = ?').get(Number(req.params.id) || 0);

app.post('/api/avis/:id/resolu', limiteur(30, 60 * 1000), (req, res) => {
  const row = lireAvecToken(req);
  if (!tokenValide(row, req.get('X-Token'))) return res.status(403).json({ erreur: 'Code de gestion invalide.' });
  db.prepare('UPDATE avis SET resolu = ? WHERE id = ?').run(req.body?.resolu === false ? 0 : 1, row.id);
  res.json({ ok: true });
});

app.delete('/api/avis/:id', limiteur(30, 60 * 1000), (req, res) => {
  const row = lireAvecToken(req);
  if (!tokenValide(row, req.get('X-Token'))) return res.status(403).json({ erreur: 'Code de gestion invalide.' });
  db.prepare('DELETE FROM avis WHERE id = ?').run(row.id);
  if (row.photo) fs.rm(path.join(UPLOAD_DIR, row.photo), { force: true }, () => {});
  res.json({ ok: true });
});

app.post('/api/avis/:id/signaler', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!db.prepare('SELECT 1 FROM avis WHERE id = ?').get(id)) return res.status(404).json({ erreur: 'Avis introuvable.' });
  const { changes } = db.prepare('INSERT OR IGNORE INTO signalements (avis_id, ip_hash) VALUES (?, ?)').run(id, sha256(req.ip));
  if (changes) db.prepare('UPDATE avis SET signalements = signalements + 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ erreur: 'Route inconnue.' }));

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true, fallthrough: false }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));

// Erreurs (JSON trop gros, JSON mal formé, etc.)
app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ erreur: status === 413 ? 'Envoi trop volumineux.' : status < 500 ? 'Requête invalide.' : 'Erreur serveur.' });
});

app.listen(PORT, () => console.log(`Avis de recherche → http://localhost:${PORT}`));
