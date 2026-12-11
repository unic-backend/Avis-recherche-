'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const REPORTS_TO_HIDE = 3;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_THUMB_BYTES = 400 * 1024;
const TYPES = ['personne', 'animal', 'objet'];
const STATUTS = ['perdu', 'trouve'];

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
`);

// Migration : bases créées avant l'ajout de la modération.
if (!db.prepare('PRAGMA table_info(avis)').all().some((c) => c.name === 'protege')) {
  db.exec('ALTER TABLE avis ADD COLUMN protege INTEGER NOT NULL DEFAULT 0');
}

// Un avis validé par l'admin (protege = 1) ne peut plus être masqué par des signalements.
const VISIBLE = `(signalements < ${REPORTS_TO_HIDE} OR protege = 1)`;
const PUBLIC_COLS = `id, type, statut, titre, description, age, ville, lieu, date_evenement,
  photo, contact_nom, contact_tel, resolu, cree_le`;

const stmt = {
  avisVisible: db.prepare(`SELECT ${PUBLIC_COLS} FROM avis WHERE id = ? AND ${VISIBLE}`),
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
    'Permissions-Policy': 'geolocation=(), camera=(self), microphone=()',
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

// Liste + recherche
app.get('/api/avis', (req, res) => {
  const where = [VISIBLE];
  const params = [];
  const { q, type, statut, resolu } = req.query;

  where.push('resolu = ?'); params.push(resolu === '1' ? 1 : 0);
  if (TYPES.includes(type)) { where.push('type = ?'); params.push(type); }
  if (STATUTS.includes(statut)) { where.push('statut = ?'); params.push(statut); }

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
  const row = stmt.avisVisible.get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  res.json(row);
});

app.post('/api/avis', limiteur(10, 60 * 60 * 1000), (req, res) => {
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
      .prepare(`INSERT INTO avis (type, statut, titre, description, age, ville, lieu, date_evenement, photo, contact_nom, contact_tel, token_hash)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(champs.type, champs.statut, champs.titre, champs.description, champs.age, champs.ville, champs.lieu,
        champs.date_evenement, photo, champs.contact_nom, champs.contact_tel, sha256(token).toString('hex'));
    res.status(201).json({ id: Number(lastInsertRowid), token });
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

app.post('/api/avis/:id/signaler', limiteur(20, 60 * 60 * 1000), (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!stmt.avisPrive.get(id)) return res.status(404).json({ erreur: 'Avis introuvable.' });
  const { changes } = db.prepare('INSERT OR IGNORE INTO signalements (avis_id, ip_hash) VALUES (?, ?)').run(id, sha256(req.ip).toString('hex'));
  if (changes) db.prepare('UPDATE avis SET signalements = signalements + 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- Modération (activée seulement si ADMIN_TOKEN est défini) ----------
const admin = express.Router();
admin.use(limiteur(60, 60 * 1000), (req, res, next) =>
  egalSecret(ADMIN_TOKEN, req.get('X-Admin')) ? next() : res.status(403).json({ erreur: 'Clé admin invalide.' }));

admin.get('/signales', (req, res) => {
  res.json(db.prepare(`SELECT ${PUBLIC_COLS}, signalements, protege FROM avis
    WHERE signalements > 0 AND protege = 0 ORDER BY signalements DESC, cree_le DESC LIMIT 100`).all());
});

admin.post('/avis/:id/valider', (req, res) => {
  const { changes } = db.prepare('UPDATE avis SET protege = 1 WHERE id = ?').run(Number(req.params.id) || 0);
  changes ? res.json({ ok: true }) : res.status(404).json({ erreur: 'Avis introuvable.' });
});

admin.delete('/avis/:id', (req, res) => {
  const row = stmt.avisPrive.get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ erreur: 'Avis introuvable.' });
  stmt.supprimer.run(row.id);
  supprimerPhoto(row.photo);
  res.json({ ok: true });
});

app.use('/api/admin', admin);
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

const server = app.listen(PORT, () => console.log(`Avis de recherche → http://localhost:${PORT}`));

// Arrêt propre : termine les requêtes en cours puis ferme la base.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
