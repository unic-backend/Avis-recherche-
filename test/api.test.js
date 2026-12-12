'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'cle-admin-test-0123456789abcdef';
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'avis-test-'));
let srv;

// Faux service push (HTTPS local) : enregistre les notifications reçues.
const recus = [];
const pushSrv = https.createServer({
  key: fs.readFileSync(path.join(__dirname, 'fixtures', 'push-test.key')),
  cert: fs.readFileSync(path.join(__dirname, 'fixtures', 'push-test.crt')),
}, (rq, rs) => {
  recus.push({ chemin: rq.url, encodage: rq.headers['content-encoding'], auth: rq.headers.authorization, urgence: rq.headers.urgency });
  rs.writeHead(rq.url === '/push/disparu' ? 410 : 201).end();
});

// Faux Smile ID (HTTPS local) : vérifie les signatures, garde les envois, répond au statut avec le verdict du test.
const { Signature } = require('smile-identity-core');
const SMILE = new Signature('1234', 'cle-smile-test');
const smileEnvois = new Map(); // job_id → { prep, zip }
let smileVerdict = { ResultCode: '0810', ResultText: 'Document Verified' };
const smileSrv = https.createServer({
  key: fs.readFileSync(path.join(__dirname, 'fixtures', 'push-test.key')),
  cert: fs.readFileSync(path.join(__dirname, 'fixtures', 'push-test.crt')),
}, async (rq, rs) => {
  const corps = Buffer.concat(await rq.toArray());
  const json = (code, d) => rs.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(d));
  if (rq.url.startsWith('/zip/')) { smileEnvois.get(rq.url.slice(5)).zip = corps; return rs.writeHead(200).end(); }
  const d = JSON.parse(corps);
  if (!SMILE.confirm_signature(d.timestamp, d.signature)) return json(401, {});
  if (rq.url === '/v1/upload') {
    smileEnvois.set(d.partner_params.job_id, { prep: d });
    return json(200, { upload_url: `https://127.0.0.1:${smileSrv.address().port}/zip/${d.partner_params.job_id}`, smile_job_id: '0000000042' });
  }
  if (rq.url === '/v1/job_status') return json(200, { job_complete: true, result: smileVerdict, ...SMILE.generate_signature() });
  json(404, {});
});

function abonnement(nom) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `https://127.0.0.1:${pushSrv.address().port}/push/${nom}`,
    keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
}
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const jpeg = require('jpeg-js');
const visages = require('./visages');

// Images de synthèse : motif A (cercles), sa variante (plus claire, recadrée) et motif B (rayures).
function image(motif, { clair = 0, decal = 0 } = {}) {
  const W = 240, data = Buffer.alloc(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const X = x + decal, i = (y * W + x) * 4;
    const r = Math.hypot(X - 120, y - 120);
    const [R, G, B] = motif === 'A'
      ? (Math.floor(r / 18) % 2 ? [200, 40, 40] : [250, 220, 60])
      : (Math.floor((X + y) / 14) % 2 ? [30, 90, 200] : [20, 20, 20]);
    data[i] = Math.min(255, R + clair); data[i + 1] = Math.min(255, G + clair); data[i + 2] = Math.min(255, B + clair); data[i + 3] = 255;
  }
  return 'data:image/jpeg;base64,' + jpeg.encode({ data, width: W, height: W }, 90).data.toString('base64');
}

async function suivreAvis(id, token, nom) {
  const r = await req('POST', `/api/avis/${id}/suivre`, { body: { abonnement: abonnement(nom) }, headers: { 'X-Token': token } });
  assert.equal(r.status, 201);
}

// Plus petit JPEG valide (1×1 pixel).
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

const avisValide = (extra = {}) => ({
  type: 'personne', statut: 'perdu', titre: 'Awa Diop, 8 ans',
  description: 'Robe jaune, tresses, vue près du marché.', ville: 'Dakar', lieu: 'Médina',
  date_evenement: new Date().toISOString().slice(0, 10), contact_nom: 'Moussa',
  contact_tel: '+221 77 123 45 67', age: '8', lat: 14.6868, lng: -17.4562, lien: 'parent', ...extra, // Gueule Tapée
});

// Publication : compte citoyen par défaut (cookie de session), sauf cookie fourni ou anonyme.
// Les autres requêtes sont anonymes (vue du public) sauf en-têtes explicites.
let COMPTE = null;
async function req(method, url, { body, headers = {}, raw, anonyme = false } = {}) {
  const publier = method === 'POST' && url === '/api/avis';
  const cookie = publier && !anonyme && COMPTE && !headers.Cookie ? { Cookie: COMPTE } : {};
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...cookie, ...headers },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
}

const A = { 'X-Admin': ADMIN };
// Publie un avis ; une disparition (en attente de vérification) est aussitôt vérifiée par l'admin.
async function creer(extra, opts = {}) {
  const r = await req('POST', '/api/avis', { body: avisValide(extra), ...opts });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (r.data.en_attente) {
    const v = await req('POST', `/api/admin/avis/${r.data.id}/valider`, { body: {}, headers: A });
    r.data.alertes = v.data.alertes;
  }
  return r.data;
}

// Codes SMS : en test, le fournisseur « console » les écrit dans la sortie du serveur.
const smsRecus = [];
async function code(tel) {
  for (let i = 0; i < 50; i++) {
    const m = smsRecus.findLast((l) => l.includes(tel));
    if (m) return /code est (\d{6})/.exec(m)[1];
    await attendre(20);
  }
  throw new Error('SMS non reçu');
}
async function connecter(tel, nom = 'Awa Ndiaye') {
  smsRecus.length = 0;
  const r1 = await req('POST', '/api/compte/code', { body: { telephone: tel }, anonyme: true });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const r2 = await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: await code(r1.data.telephone), nom }, anonyme: true });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  return r2.headers.get('set-cookie').split(';')[0];
}
// Dossier d'identité complet (pièce, selfies) pour le visage donné.
const dossierIdentite = (visage, extra = {}) => ({
  nom: 'Awa Ndiaye', naissance: '1990-05-14', adresse: 'Rue 10, villa 25', ville: 'Médina, Dakar',
  piece_type: 'cni', piece_numero: '1 234 1990 01234', consentement: true,
  recto: visages.visage(visage, { marge: 1.5 }), verso: image('B'), selfie: visages.visage(visage, { decal: 8 }),
  profil: visages.visage('f'), tenue: visages.visage(visage, { marge: 0.9 }), ...extra,
});
async function identifier(cookie, visage, extra) {
  const r = await req('POST', '/api/identite', { body: dossierIdentite(visage, extra), headers: { Cookie: cookie } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const moi = (await req('GET', '/api/compte/moi', { headers: { Cookie: cookie } })).data;
  return moi.id;
}

// Connexion autorités : mot de passe + code SMS envoyé au portable d'un agent enregistré.
async function proConnexion(identifiant, motdepasse, telephone) {
  smsRecus.length = 0;
  const corps = { identifiant, motdepasse, telephone };
  const r1 = await req('POST', '/api/pro/connexion', { body: corps });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const r2 = await req('POST', '/api/pro/connexion', { body: { ...corps, code: await code(r1.data.telephone) } });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  return { Cookie: r2.headers.get('set-cookie').split(';')[0] };
}
let agentsCrees = 0;
async function orgConnectee(org) {
  const agent = `77 600 ${String(++agentsCrees).padStart(2, '0')} 00`;
  const cree = await req('POST', '/api/admin/organisations', { body: { agents: agent, ...org }, headers: A });
  assert.equal(cree.status, 201, JSON.stringify(cree.data));
  return proConnexion(org.identifiant, cree.data.motdepasse, agent);
}

before(async () => {
  await new Promise((ok) => pushSrv.listen(0, '127.0.0.1', ok));
  await new Promise((ok) => smileSrv.listen(0, '127.0.0.1', ok));
  srv = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT, DATA_DIR, ADMIN_TOKEN: ADMIN, PUBLICATIONS_PAR_HEURE: 100, PUBLICATIONS_PAR_JOUR: 1000, SMS_PROVIDER: 'console',
      PUSH_HOSTS: '127.0.0.1', NODE_TLS_REJECT_UNAUTHORIZED: '0', HTTPS_PROXY: '', https_proxy: '', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
      ADMIN_TELEPHONES: '77 555 00 99', PRO_DOSSIERS_JOUR: 2,
      SMILE_PARTNER_ID: '1234', SMILE_API_KEY: 'cle-smile-test', SMILE_CALLBACK_URL: `${BASE}/api/smile/resultat`,
      SMILE_SERVEUR: `https://127.0.0.1:${smileSrv.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  srv.stdout.on('data', (d) => smsRecus.push(...d.toString().split('\n').filter((l) => l.startsWith('[SMS '))));
  await new Promise((ok, ko) => {
    srv.stdout.on('data', (d) => d.toString().includes('http://') && ok());
    srv.on('exit', (c) => ko(new Error(`serveur arrêté (${c})`)));
  });
  COMPTE = await connecter('77 555 00 01');
  // Administrateur : clé + numéro autorisé connecté par SMS (second facteur).
  A.Cookie = await connecter('77 555 00 99', 'Admin Plateforme');
  // Le compte de test publie : identité vérifiée par l'administrateur.
  const id = await identifier(COMPTE, 'a');
  assert.equal((await req('POST', `/api/admin/identites/${id}`, { body: { decision: 'verifie' }, headers: A })).status, 200);
});

after(() => {
  srv.kill('SIGTERM');
  pushSrv.close();
  smileSrv.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('santé', async () => {
  assert.deepEqual((await req('GET', '/healthz')).data, { ok: true });
});

test('publication valide puis lecture', async () => {
  const { id, token } = await creer();
  assert.ok(id > 0 && token.length > 20);
  const { data } = await req('GET', `/api/avis/${id}`);
  assert.equal(data.titre, 'Awa Diop, 8 ans');
  assert.equal(data.age, 8);
  assert.equal(data.token_hash, undefined, 'le hash du code ne doit jamais sortir');
});

test('validation des champs', async () => {
  const r = await req('POST', '/api/avis', { body: { type: 'x' } });
  assert.equal(r.status, 400);
  assert.ok(r.data.champs.includes('titre'));
  const futur = await req('POST', '/api/avis', { body: avisValide({ date_evenement: '2099-01-01' }) });
  assert.deepEqual(futur.data.champs, ['date_evenement']);
  const tel = await req('POST', '/api/avis', { body: avisValide({ contact_tel: '<script>' }) });
  assert.deepEqual(tel.data.champs, ['contact_tel']);
});

test('photo : JPEG réel accepté, faux refusé, miniature servie', async () => {
  const faux = await req('POST', '/api/avis', { body: avisValide({ photo: 'data:image/jpeg;base64,PHNjcmlwdD4=' }) });
  assert.equal(faux.status, 400);
  const { id } = await creer({ photo: JPEG, miniature: JPEG });
  const { data } = await req('GET', `/api/avis/${id}`);
  for (const suffixe of ['', '_m']) {
    const img = await fetch(`${BASE}/uploads/${data.photo}${suffixe}.jpg`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
  }
});

test('envoi trop volumineux refusé proprement', async () => {
  const r = await req('POST', '/api/avis', { raw: JSON.stringify({ x: 'a'.repeat(6e6) }), headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 413);
});

test('JSON mal formé et non-JSON refusés (anti-CSRF)', async () => {
  assert.equal((await req('POST', '/api/avis', { raw: '{bad', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await req('POST', '/api/avis/1/signaler', { raw: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
});

test('recherche : filtres et caractères spéciaux', async () => {
  await creer({ type: 'objet', statut: 'trouve', titre: 'Sac noir 100% cuir', age: '' });
  const sac = await req('GET', '/api/avis?q=100%25&type=objet');
  assert.equal(sac.data.avis.length, 1);
  const joker = await req('GET', '/api/avis?q=' + encodeURIComponent('%'));
  assert.ok(joker.data.avis.every((a) => /%/.test(a.titre + a.description)), '% doit être littéral');
  const perso = await req('GET', '/api/avis?type=personne');
  assert.ok(perso.data.avis.every((a) => a.type === 'personne'));
});

test('gestion : mauvais code refusé, bon code accepté', async () => {
  const { id, token } = await creer();
  assert.equal((await req('POST', `/api/avis/${id}/resolu`, { body: {}, headers: { 'X-Token': 'faux' } })).status, 403);
  assert.equal((await req('POST', `/api/avis/${id}/resolu`, { body: {}, headers: { 'X-Token': token } })).status, 200);
  const resolus = await req('GET', '/api/avis?resolu=1');
  // Protection : une personne retrouvée disparaît du public, mais la famille garde l'accès.
  assert.ok(!resolus.data.avis.some((a) => a.id === id));
  assert.equal((await req('GET', `/api/avis/${id}`)).status, 404);
  assert.equal((await req('GET', `/api/avis/${id}`, { headers: { 'X-Token': token } })).data.resolu, 1);
  assert.equal((await req('DELETE', `/api/avis/${id}`, { body: {}, headers: { 'X-Token': token } })).status, 200);
  assert.equal((await req('GET', `/api/avis/${id}`)).status, 404);
});

test('signalements : masquage, puis validation admin protège', async () => {
  const { id } = await creer({ type: 'animal', titre: 'Chèvre', age: '' });
  // Une seule IP en test : un signalement compte une fois par IP.
  await req('POST', `/api/avis/${id}/signaler`, { body: {} });
  await req('POST', `/api/avis/${id}/signaler`, { body: {} });
  assert.equal((await req('GET', '/api/admin/signales', { headers: { 'X-Admin': 'faux' } })).status, 403);
  const liste = await req('GET', '/api/admin/signales', { headers: A });
  assert.equal(liste.data.find((a) => a.id === id).signalements, 1);
  assert.equal((await req('POST', `/api/admin/avis/${id}/valider`, { body: {}, headers: A })).status, 200);
  const apres = await req('GET', '/api/admin/signales', { headers: A });
  assert.ok(!apres.data.some((a) => a.id === id));
});

test('lien partagé : aperçu WhatsApp échappé', async () => {
  const { id } = await creer({ titre: 'Test "<b>guillemets</b>"', photo: JPEG });
  const { data } = await req('GET', `/avis/${id}`);
  assert.match(data, /og:title" content="DISPARITION — Test &#34;&#60;b&#62;guillemets/);
  assert.match(data, /og:image" content="http:\/\/127\.0\.0\.1:\d+\/uploads\/[a-f0-9]{32}\.jpg"/);
  assert.ok(!data.includes('<b>guillemets'));
});

test('en-têtes de sécurité', async () => {
  const { headers } = await req('GET', '/');
  assert.match(headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('x-powered-by'), null);
});

test('position obligatoire et limitée au Sénégal', async () => {
  const sans = await req('POST', '/api/avis', { body: avisValide({ lat: undefined, lng: undefined }) });
  assert.deepEqual(sans.data.champs, ['position']);
  const paris = await req('POST', '/api/avis', { body: avisValide({ lat: 48.85, lng: 2.35 }) });
  assert.deepEqual(paris.data.champs, ['position']);
});

test('recherche autour d\'un point', async () => {
  const { id } = await creer({ lat: 12.583, lng: -16.272, titre: 'Vélo à Ziguinchor' });
  const zig = await req('GET', '/api/avis?lat=12.58&lng=-16.27&rayon=10');
  assert.deepEqual(zig.data.avis.map((a) => a.id), [id]);
  const dakar = await req('GET', '/api/avis?lat=14.687&lng=-17.456&rayon=10');
  assert.ok(!dakar.data.avis.some((a) => a.id === id));
});

test('abonnement : validations (service push inconnu refusé)', async () => {
  const base = { lat: 14.6868, lng: -17.4562, rayon: 3, types: ['personne'], zone: 'Gueule Tapée, Dakar' };
  const pirate = { endpoint: 'https://evil.example/x', keys: abonnement('x').keys };
  assert.equal((await req('POST', '/api/alertes', { body: { ...base, abonnement: pirate } })).status, 400);
  assert.equal((await req('POST', '/api/alertes', { body: { ...base, rayon: 7, abonnement: abonnement('x') } })).status, 400);
  assert.equal((await req('POST', '/api/alertes', { body: { ...base, lat: 48.8, abonnement: abonnement('x') } })).status, 400);
  const cle = await req('GET', '/api/alertes/cle');
  assert.match(cle.data.cle, /^[A-Za-z0-9_-]{80,}$/);
});

test('alertes de zone : bons destinataires, catégories, nettoyage', async () => {
  const zones = [
    ['medina', 14.6805, -17.4500, 3, ['personne']],          // ~0,8 km de Gueule Tapée
    ['fann', 14.6900, -17.4650, 3, ['personne', 'animal']],  // ~1 km
    ['thies', 14.7910, -16.9260, 25, ['personne']],         // ~58 km : hors rayon
    ['objets', 14.6880, -17.4480, 5, ['objet']],            // catégorie différente
    ['disparu', 14.6920, -17.4420, 3, ['personne']],        // service renvoie 410
  ];
  const subs = {};
  for (const [nom, lat, lng, rayon, types] of zones) {
    subs[nom] = abonnement(nom);
    const r = await req('POST', '/api/alertes', { body: { abonnement: subs[nom], lat, lng, rayon, types, zone: nom } });
    assert.equal(r.status, 201, nom);
  }
  // Deuxième zone pour Médina : une seule notification quand même.
  await req('POST', '/api/alertes', { body: { abonnement: subs.medina, lat: 14.6868, lng: -17.4562, rayon: 1, types: ['personne'], zone: 'GT' } });

  const { alertes } = await creer({ titre: 'Enfant perdu à Gueule Tapée' });
  assert.equal(alertes, 3);
  await attendre(800);
  assert.deepEqual(recus.map((r) => r.chemin).sort(), ['/push/disparu', '/push/fann', '/push/medina']);
  assert.ok(recus.every((r) => r.encodage === 'aes128gcm' && /^vapid t=/.test(r.auth) && r.urgence === 'high'));

  // L'abonnement 410 a été supprimé ; seul Fann suit les animaux.
  recus.length = 0;
  const animal = await creer({ type: 'animal', titre: 'Chat perdu', age: '' });
  assert.equal(animal.alertes, 1);
  await attendre(500);
  assert.deepEqual(recus.map((r) => r.chemin), ['/push/fann']);

  const mes = await req('POST', '/api/alertes/mes-zones', { body: { endpoint: subs.medina.endpoint } });
  assert.equal(mes.data.length, 2);
  await req('POST', '/api/alertes/supprimer', { body: { endpoint: subs.medina.endpoint } });
  assert.equal((await req('POST', '/api/alertes/mes-zones', { body: { endpoint: subs.medina.endpoint } })).data.length, 0);
});

test('anti-abus : 3 alertes de zone par jour et par IP', async () => {
  // 1 diffusion d'un particulier déjà faite (les disparitions vérifiées par une autorité ne comptent pas).
  const animal = { type: 'animal', titre: 'Mouton perdu', age: '' };
  assert.equal((await creer(animal)).alertes, 1);
  assert.equal((await creer(animal)).alertes, 1);
  const bloquee = await creer(animal);
  assert.equal(bloquee.alertes, 0);
  assert.ok(bloquee.id > 0, "l'avis est publié même sans alerte");
});

test('autorités : création par l\'admin, connexion, session', async () => {
  const org = { nom: 'Commissariat de Médina', type: 'police', telephone: '33 800 00 00', identifiant: 'police.medina',
    zone: 'Médina, Dakar', lat: 14.6805, lng: -17.45, rayon: 5, agents: '77 610 00 01, +221 78 610 00 02' };
  assert.equal((await req('POST', '/api/admin/organisations', { body: org })).status, 403, 'admin requis');
  const bad = await req('POST', '/api/admin/organisations', { body: { ...org, type: 'armee', rayon: 7, agents: '77 610 00 01, +33 6 12 34 56 78' }, headers: A });
  assert.deepEqual(bad.data.champs.sort(), ['agents', 'rayon', 'type']);
  const cree = await req('POST', '/api/admin/organisations', { body: org, headers: A });
  assert.equal(cree.status, 201);
  assert.ok(cree.data.motdepasse.length >= 16);
  assert.equal((await req('POST', '/api/admin/organisations', { body: org, headers: A })).status, 409);

  const mdp = cree.data.motdepasse;
  const connexion = (body) => req('POST', '/api/pro/connexion', { body });
  assert.equal((await connexion({ identifiant: 'police.medina', motdepasse: 'faux', telephone: '77 610 00 01' })).status, 401);
  assert.equal((await connexion({ identifiant: 'inconnu', motdepasse: 'x' })).status, 401);
  // Second facteur : le mot de passe seul ne suffit pas ; seuls les portables enregistrés reçoivent un code.
  const sansTel = await connexion({ identifiant: 'police.medina', motdepasse: mdp });
  assert.equal(sansTel.status, 400);
  assert.equal(sansTel.headers.get('set-cookie'), null);
  assert.equal((await connexion({ identifiant: 'police.medina', motdepasse: mdp, telephone: '77 699 99 99' })).status, 403, 'numéro inconnu');
  smsRecus.length = 0;
  const etape1 = await connexion({ identifiant: 'POLICE.medina ', motdepasse: mdp, telephone: '78 610 00 02' });
  assert.deepEqual(etape1.data, { code_envoye: true, telephone: '+221786100002' });
  assert.equal(etape1.headers.get('set-cookie'), null, 'pas de session avant le code');
  assert.match(smsRecus.at(-1), /Espace autorites/);
  const faux = await connexion({ identifiant: 'police.medina', motdepasse: mdp, telephone: '78 610 00 02', code: '000000' });
  assert.equal(faux.status, 400);
  const bonCode = await code('+221786100002');
  assert.equal((await connexion({ identifiant: 'police.medina', motdepasse: mdp, telephone: '77 610 00 01', code: bonCode })).status, 400,
    'code lié au portable qui l\'a reçu');
  const ok = await connexion({ identifiant: 'police.medina', motdepasse: mdp, telephone: '78 610 00 02', code: bonCode });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.agent, '+221786100002');
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  globalThis.policeCookie = cookie.split(';')[0];
  globalThis.policeId = cree.data.id;
  assert.equal((await req('GET', '/api/pro/moi')).data, null);
  assert.equal((await req('GET', '/api/pro/moi', { headers: { Cookie: policeCookie } })).data.nom, 'Commissariat de Médina');

  // Journal nominatif ; agent retiré par l'admin : sa session est coupée immédiatement.
  const journal = (await req('GET', '/api/admin/journal', { headers: A })).data;
  assert.ok(journal.some((j) => j.action === 'connexion' && j.acteur.endsWith('Commissariat de Médina · +221786100002')));
  assert.ok(journal.some((j) => j.action === 'connexion_refusee' && j.acteur.endsWith('· +221776999999')));
  assert.equal((await req('POST', `/api/admin/organisations/${policeId}`, { body: { agents: '+33 6 12 34 56 78' }, headers: A })).status, 400);
  const autre = await proConnexion('police.medina', mdp, '77 610 00 01');
  assert.equal((await req('POST', `/api/admin/organisations/${policeId}`, { body: { agents: '77 610 00 01' }, headers: A })).status, 200);
  assert.equal((await req('GET', '/api/pro/moi', { headers: { Cookie: policeCookie } })).data, null, 'agent retiré déconnecté');
  assert.equal((await req('GET', '/api/pro/moi', { headers: autre })).data.agent, '+221776100001', 'autre agent toujours connecté');
  globalThis.policeCookie = autre.Cookie;
});

test('autorités : tableau de bord limité à la zone, disparitions en premier', async () => {
  const C = { Cookie: policeCookie };
  const objet = await creer({ type: 'objet', titre: 'Portefeuille Médina', age: '', lat: 14.681, lng: -17.449 });
  const enfant = await creer({ titre: 'Enfant perdu Fass', lat: 14.688, lng: -17.448 });
  const { data } = await req('GET', '/api/pro/avis', { headers: C });
  const ids = data.map((a) => a.id);
  assert.ok(ids.includes(objet.id) && ids.includes(enfant.id));
  assert.ok(!data.some((a) => a.titre === 'Vélo à Ziguinchor'), 'hors zone exclu');
  assert.ok(ids.indexOf(enfant.id) < ids.indexOf(objet.id), 'personnes disparues en premier');
  globalThis.enfant = enfant;
});

test('autorités : suivi officiel public, masquage et retrouvé', async () => {
  const C = { Cookie: policeCookie };
  const { id, token } = enfant;
  assert.equal((await req('POST', `/api/pro/avis/${id}/suivi`, { body: { action: 'pris_en_charge' } })).status, 401);
  assert.equal((await req('POST', `/api/pro/avis/${id}/suivi`, { body: { action: 'pirater' }, headers: C })).status, 400);
  assert.equal((await req('POST', `/api/pro/avis/${id}/suivi`, { body: { action: 'pris_en_charge', message: 'Équipe sur place.' }, headers: C })).status, 201);
  const pub = (await req('GET', `/api/avis/${id}`)).data;
  assert.equal(pub.suivi, 'pris_en_charge');
  assert.deepEqual(pub.suivis.map((s) => [s.action, s.org_nom, s.message]), [['pris_en_charge', 'Commissariat de Médina', 'Équipe sur place.']]);

  // Masquer exige un motif, cache l'avis au public, et remonte en modération.
  const faux = await creer({ titre: 'Avis douteux' });
  assert.equal((await req('POST', `/api/pro/avis/${faux.id}/suivi`, { body: { action: 'masque' }, headers: C })).status, 400);
  await req('POST', `/api/pro/avis/${faux.id}/suivi`, { body: { action: 'masque', message: 'Famille jointe : faux avis.' }, headers: C });
  assert.equal((await req('GET', `/api/avis/${faux.id}`)).status, 404);
  const mod = await req('GET', '/api/admin/signales', { headers: A });
  assert.equal(mod.data.find((a) => a.id === faux.id)?.masque, 1);
  await req('POST', `/api/admin/avis/${faux.id}/valider`, { body: {}, headers: A });
  assert.equal((await req('GET', `/api/avis/${faux.id}`)).status, 200, 'admin peut rétablir');

  // « Retrouvé » par une autorité : la recherche continue jusqu'à la confirmation de la famille.
  await req('POST', `/api/pro/avis/${id}/suivi`, { body: { action: 'retrouve', message: 'Remis à sa mère.' }, headers: C });
  assert.equal((await req('GET', `/api/avis/${id}`)).status, 200, 'toujours recherché');
  assert.equal((await req('GET', `/api/avis/${id}`, { headers: C })).data.a_confirmer, 1);
  assert.equal((await req('POST', `/api/avis/${id}/confirmation`, { body: { retrouve: true }, anonyme: true })).status, 403);
  assert.equal((await req('POST', `/api/avis/${id}/confirmation`, { body: { retrouve: true }, headers: { 'X-Token': token } })).status, 200);
  assert.equal((await req('GET', `/api/avis/${id}`)).status, 404, 'personne retrouvée : plus publique');
  assert.equal((await req('GET', `/api/avis/${id}`, { headers: C })).data.resolu, 1);
});

test('autorités : export CSV protégé contre les formules', async () => {
  const C = { Cookie: policeCookie };
  await creer({ titre: '=HYPERLINK("http://x")', lat: 14.682, lng: -17.45 });
  const r = await req('GET', '/api/pro/avis.csv', { headers: C });
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.ok(r.data.includes(`"'=HYPERLINK(""http://x"")"`));
  assert.equal((await req('GET', '/api/pro/avis.csv')).status, 401);
});

test('autorités : publication officielle, annuaire, désactivation', async () => {
  const C = { Cookie: policeCookie };
  const r = await req('POST', '/api/avis', { body: avisValide({ titre: 'Homme non identifié admis' }), headers: C });
  assert.equal(r.status, 201);
  assert.equal((await req('GET', `/api/avis/${r.data.id}`)).data.org_nom, 'Commissariat de Médina');
  const annuaire = await req('GET', '/api/partenaires');
  assert.deepEqual(annuaire.data.map((o) => o.nom), ['Commissariat de Médina']);
  assert.equal(annuaire.data[0].identifiant, undefined, 'aucune donnée de connexion publique');

  await req('POST', `/api/admin/organisations/${policeId}`, { body: { actif: false }, headers: A });
  assert.equal((await req('GET', '/api/pro/moi', { headers: C })).data, null, 'session coupée');
  assert.equal((await req('GET', '/api/pro/avis', { headers: C })).status, 401);
  assert.equal((await req('GET', '/api/partenaires')).data.length, 0);
});

test('module 1 : fiche détaillée et contact protégé', async () => {
  const bad = await req('POST', '/api/avis', { body: avisValide({ sexe: 'X', taille_cm: 900 }) });
  assert.deepEqual(bad.data.champs.sort(), ['sexe', 'taille_cm']);
  const { id, token } = await creer({ sexe: 'F', taille_cm: 120, vetements: 'Robe jaune, sandales', contact_public: false });
  const pub = (await req('GET', `/api/avis/${id}`)).data;
  assert.deepEqual([pub.sexe, pub.taille_cm, pub.vetements], ['F', 120, 'Robe jaune, sandales']);
  assert.equal(pub.contact_tel, null, 'numéro caché au public');
  assert.equal((await req('GET', `/api/avis/${id}`, { headers: { 'X-Token': token } })).data.contact_tel, '+221 77 123 45 67');
});

test('contact sécurisé : témoignage transmis à la famille et aux autorités', async () => {
  const { id, token } = await creer({ titre: 'Ibrahima, 10 ans', contact_public: false });
  await suivreAvis(id, token, 'famille-ibrahima');
  recus.length = 0;
  assert.equal((await req('POST', `/api/avis/${id}/temoignages`, { body: { message: 'x' } })).status, 400);
  const t = await req('POST', `/api/avis/${id}/temoignages`, { body: { message: 'Vu au marché Sandaga vers 15 h.', contact: '77 000 11 22' } });
  assert.equal(t.status, 201);
  await attendre(400);
  assert.deepEqual(recus.map((r) => r.chemin), ['/push/famille-ibrahima']);
  assert.equal((await req('GET', `/api/avis/${id}/temoignages`)).status, 403, 'jamais public');
  const fam = await req('GET', `/api/avis/${id}/temoignages`, { headers: { 'X-Token': token } });
  assert.equal(fam.data[0].message, 'Vu au marché Sandaga vers 15 h.');
  const adm = await req('GET', `/api/avis/${id}/temoignages`, { headers: A });
  assert.equal(adm.data[0].contact, '77 000 11 22');
});

test('module 2 : personne trouvée confidentielle et rapprochement', async () => {
  // Disparitions : la bonne (fille ~7 ans à Pikine) et deux leurres.
  const bonne = await creer({ titre: 'Mariama, 7 ans', sexe: 'F', age: '7', taille_cm: 115, lat: 14.755, lng: -17.39, date_evenement: '2026-12-01' });
  const garcon = await creer({ titre: 'Modou, 7 ans', sexe: 'M', age: '7', lat: 14.755, lng: -17.39 });
  const loin = await creer({ titre: 'Khady, 30 ans', sexe: 'F', age: '30', lat: 12.58, lng: -16.27 });
  await suivreAvis(bonne.id, bonne.token, 'famille-mariama');

  const t = await req('POST', '/api/avis', { body: avisValide({
    statut: 'trouve', titre: 'Fillette trouvée seule', sexe: 'F', age: '7', taille_cm: 115, lat: 14.76, lng: -17.385,
  }) });
  assert.equal(t.status, 201);
  assert.equal(t.data.prive, true);
  assert.equal(t.data.alertes, 0, 'aucune alerte publique');
  assert.equal((await req('GET', `/api/avis/${t.data.id}`)).status, 404, 'jamais public');
  assert.ok(!(await req('GET', '/api/avis?type=personne&statut=trouve')).data.avis.length);

  const liste = await req('GET', '/api/admin/rapprochements', { headers: A });
  const dossier = liste.data.find((x) => x.id === t.data.id);
  assert.equal(dossier.candidats[0].id, bonne.id, 'meilleur candidat en premier');
  assert.ok(!dossier.candidats.some((c) => c.id === garcon.id), 'sexe différent exclu');
  assert.ok(!dossier.candidats.some((c) => c.id === loin.id), 'âge et distance incompatibles exclus');

  recus.length = 0;
  const ok = await req('POST', '/api/admin/rapprochements', { body: { perdu_id: bonne.id, trouve_id: t.data.id }, headers: A });
  assert.equal(ok.status, 201);
  await attendre(400);
  assert.deepEqual(recus.map((r) => r.chemin), ['/push/famille-mariama']);
  const F = { 'X-Token': bonne.token };
  let fam = (await req('GET', `/api/avis/${bonne.id}`, { headers: F })).data;
  assert.deepEqual([fam.resolu, fam.a_confirmer], [0, 1], 'la famille doit confirmer');
  // La famille répond « ce n'est pas mon enfant » : la recherche continue, le signalement est rouvert.
  await req('POST', `/api/avis/${bonne.id}/confirmation`, { body: { retrouve: false }, headers: F });
  fam = (await req('GET', `/api/avis/${bonne.id}`, { headers: F })).data;
  assert.deepEqual([fam.resolu, fam.a_confirmer], [0, 0]);
  assert.equal((await req('GET', `/api/avis/${bonne.id}`)).status, 200, 'toujours publique');
  assert.ok((await req('GET', '/api/admin/rapprochements', { headers: A })).data.some((x) => x.id === t.data.id), 'signalement rouvert');
  await req('POST', '/api/admin/rapprochements', { body: { perdu_id: bonne.id, trouve_id: t.data.id }, headers: A });
  await req('POST', `/api/avis/${bonne.id}/confirmation`, { body: { retrouve: true }, headers: F });
  assert.equal((await req('GET', `/api/avis/${bonne.id}`, { headers: F })).data.resolu, 1);
  assert.equal((await req('POST', '/api/admin/rapprochements', { body: { perdu_id: garcon.id, trouve_id: garcon.id }, headers: A })).status, 400);
});

test('module 3 : recherche par photo et alerte de ressemblance', async () => {
  const objet = { type: 'objet', age: '', lat: 14.69, lng: -17.44 };
  const perdu = await creer({ ...objet, titre: 'Sac à motifs ronds', photo: image('A') });
  await creer({ ...objet, statut: 'trouve', titre: 'Sac rayé bleu', photo: image('B') });
  await suivreAvis(perdu.id, perdu.token, 'famille-sac');
  recus.length = 0;
  const trouve = await creer({ ...objet, statut: 'trouve', titre: 'Sac trouvé à Colobane', photo: image('A', { clair: 25, decal: 12 }) });
  await req('POST', '/api/recherche-photo', { body: { photo: image('B') } }); // attend la fin des analyses
  await attendre(300);
  assert.deepEqual(recus.map((r) => r.chemin), ['/push/famille-sac'], 'propriétaire prévenu');

  const r = await req('POST', '/api/recherche-photo', { body: { photo: image('A', { clair: 10, decal: 5 }), statut: 'trouve' } });
  assert.equal(r.status, 200);
  assert.equal(r.data[0].id, trouve.id, 'la photo la plus proche en premier');
  assert.ok(r.data[0].score >= 75, `score ${r.data[0].score}`);
  const autre = r.data.find((a) => a.titre === 'Sac rayé bleu');
  assert.ok(!autre || autre.score < r.data[0].score - 15, 'objet différent nettement moins bien classé');
  assert.equal((await req('POST', '/api/recherche-photo', { body: { photo: 'data:image/jpeg;base64,AAAA' } })).status, 400);
});

test('module 5 : vérification et clôture par l\'admin', async () => {
  const { id } = await creer({ type: 'animal', titre: 'Chien à vérifier', age: '' });
  assert.ok((await req('GET', '/api/admin/nouveaux', { headers: A })).data.some((a) => a.id === id));
  await req('POST', `/api/admin/avis/${id}/valider`, { body: {}, headers: A });
  assert.ok(!(await req('GET', '/api/admin/nouveaux', { headers: A })).data.some((a) => a.id === id), 'vérifié : sort de la file');
  await req('POST', `/api/admin/avis/${id}/cloturer`, { body: {}, headers: A });
  assert.equal((await req('GET', `/api/avis/${id}`)).data.resolu, 1, 'animal clos reste visible');
});

test('comptes : identité vérifiée par SMS, sessions, blocage', async () => {
  // Sans compte : publication refusée.
  const anonyme = await req('POST', '/api/avis', { body: avisValide(), anonyme: true });
  assert.equal(anonyme.status, 401);
  assert.equal(anonyme.data.connexion, true);
  assert.equal((await req('POST', '/api/compte/code', { body: { telephone: '12' } })).status, 400);
  assert.equal((await req('POST', '/api/compte/code', { body: { telephone: '+33 6 12 34 56 78' } })).status, 400, 'numéros étrangers refusés (fraude SMS)');

  // Mauvais codes : 5 essais au maximum, puis le code est détruit.
  smsRecus.length = 0;
  const tel = '+221 78 000 00 09';
  const d = await req('POST', '/api/compte/code', { body: { telephone: tel } });
  assert.equal(d.data.telephone, '+221780000009', 'numéro normalisé');
  const bon = await code('+221780000009');
  for (let i = 0; i < 5; i++) {
    const faux = String((Number(bon) + 1 + i) % 1e6).padStart(6, '0');
    assert.equal((await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: faux, nom: 'Test Test' } })).status, 400);
  }
  assert.equal((await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: bon, nom: 'Test Test' } })).status, 400, 'code détruit après 5 échecs');

  // Nouveau compte : prénom + nom exigés, puis session HttpOnly / SameSite=Strict.
  smsRecus.length = 0;
  await req('POST', '/api/compte/code', { body: { telephone: tel } });
  const c = await code('+221780000009');
  const sansNom = await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: c } });
  assert.equal(sansNom.data.nom_requis, true);
  const ok = await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: c, nom: 'Fatou Diop' } });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(ok.headers.get('set-cookie'), /SameSite=Strict/i);
  const C = { Cookie: ok.headers.get('set-cookie').split(';')[0] };
  assert.equal((await req('GET', '/api/compte/moi', { headers: C })).data.nom, 'Fatou Diop');
  assert.equal((await req('POST', '/api/compte/connexion', { body: { telephone: tel, code: c } })).status, 400, 'code à usage unique');

  // Sans identité vérifiée : pas de publication.
  const sansId = await req('POST', '/api/avis', { body: avisValide({ type: 'objet', titre: 'Clés de voiture', age: '' }), headers: C });
  assert.deepEqual([sansId.status, sansId.data.identite], [403, true]);
  // L'auteur gère son avis avec son compte ; les autres non.
  const a = await creer({ type: 'objet', titre: 'Clés de voiture', age: '' });
  assert.ok((await req('GET', '/api/compte/avis', { headers: { Cookie: COMPTE } })).data.some((x) => x.id === a.id));
  assert.equal((await req('POST', `/api/avis/${a.id}/resolu`, { body: {}, headers: C })).status, 403);
  assert.equal((await req('POST', `/api/avis/${a.id}/resolu`, { body: {}, headers: { Cookie: COMPTE } })).status, 200);

  // Compte bloqué (fausse annonce) : session coupée, plus de code SMS.
  const moi = (await req('GET', '/api/compte/moi', { headers: C })).data;
  await req('POST', `/api/admin/utilisateurs/${moi.id}`, { body: { bloque: true }, headers: A });
  assert.equal((await req('GET', '/api/compte/moi', { headers: C })).data, null);
  assert.equal((await req('POST', '/api/avis', { body: avisValide(), headers: C })).status, 401);
  assert.equal((await req('POST', '/api/compte/code', { body: { telephone: tel } })).status, 403);
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data.some((j) => j.action === 'blocage_compte'));
});

test('disparition : vérification par une autorité avant publication', async () => {
  const police = await orgConnectee({ nom: 'Brigade de Fass', type: 'gendarmerie', telephone: '33 800 11 11',
    identifiant: 'gendarmerie.fass', zone: 'Fass, Dakar', lat: 14.687, lng: -17.455, rayon: 10 });
  const asso = await orgConnectee({ nom: 'Association Entraide', type: 'association', telephone: '33 800 22 22',
    identifiant: 'asso.entraide', rayon: '' });
  await req('POST', '/api/pro/notifications', { body: { abonnement: abonnement('gendarmes') }, headers: police });
  const sub = abonnement('voisin-fass');
  await req('POST', '/api/alertes', { body: { abonnement: sub, lat: 14.687, lng: -17.456, rayon: 3, types: ['personne'], zone: 'Fass' } });

  assert.equal((await req('POST', '/api/avis', { body: avisValide({ lien: 'inconnu' }) })).data.champs[0], 'lien', 'lien de parenté obligatoire');
  recus.length = 0;
  const r = await req('POST', '/api/avis', { body: avisValide({ titre: 'Aminata, 6 ans', reference_plainte: 'PV 123/2026' }) });
  assert.equal(r.status, 201);
  assert.deepEqual([r.data.en_attente, r.data.alertes], [true, 0], 'pas d\'alerte avant vérification');
  await attendre(400);
  assert.deepEqual(recus.map((x) => x.chemin), ['/push/gendarmes'], 'autorités prévenues, pas le public');
  assert.equal((await req('GET', `/api/avis/${r.data.id}`)).status, 404, 'invisible avant vérification');
  assert.ok(!(await req('GET', '/api/avis?q=Aminata')).data.avis.length);
  const famille = (await req('GET', `/api/avis/${r.data.id}`, { headers: { 'X-Token': r.data.token } })).data;
  assert.deepEqual([famille.verifie, famille.reference_plainte, famille.lien], [0, 'PV 123/2026', 'parent']);

  // Une association ne voit ni ne vérifie un avis en attente ; la gendarmerie oui (publication + alertes).
  const refus = await req('POST', `/api/pro/avis/${r.data.id}/suivi`, { body: { action: 'verifie' }, headers: asso });
  assert.equal(refus.status, 403);
  assert.equal((await req('POST', `/api/pro/avis/${r.data.id}/suivi`, { body: { action: 'masque', message: 'x' }, headers: asso })).status, 403);
  assert.equal((await req('GET', `/api/avis/${r.data.id}`, { headers: asso })).status, 404, 'association : pas d\'accès à un avis non vérifié');
  assert.ok(!(await req('GET', '/api/pro/avis', { headers: asso })).data.some((a) => a.id === r.data.id));
  // Prise en charge ≠ vérification ; « retrouvé » interdit tant que le déclarant n'est pas vérifié.
  assert.equal((await req('POST', `/api/pro/avis/${r.data.id}/suivi`, { body: { action: 'pris_en_charge' }, headers: police })).status, 201);
  assert.equal((await req('GET', `/api/avis/${r.data.id}`)).status, 404, 'toujours en attente après prise en charge');
  assert.equal((await req('POST', `/api/pro/avis/${r.data.id}/suivi`, { body: { action: 'retrouve' }, headers: police })).status, 409);
  const trouve = await req('POST', '/api/avis', { body: avisValide({ statut: 'trouve', titre: 'Fillette trouvée', lien: undefined }) });
  const rap = await req('POST', '/api/admin/rapprochements', { body: { perdu_id: r.data.id, trouve_id: trouve.data.id }, headers: A });
  assert.equal(rap.status, 400, 'pas de rapprochement avec un avis non vérifié');
  recus.length = 0;
  const v = await req('POST', `/api/pro/avis/${r.data.id}/suivi`, { body: { action: 'verifie', message: 'Famille reçue au poste.' }, headers: police });
  assert.equal(v.status, 201);
  assert.ok(v.data.alertes >= 1);
  assert.equal((await req('GET', `/api/avis/${r.data.id}`)).status, 200, 'publié');
  await attendre(400);
  assert.ok(recus.some((x) => x.chemin === '/push/voisin-fass'));
  const pub = (await req('GET', `/api/avis/${r.data.id}`)).data;
  assert.equal(pub.reference_plainte, undefined, 'référence de plainte jamais publique');
  assert.equal(pub.compte_tel, undefined, 'téléphone du compte jamais public');
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data.some((j) => j.action === 'suivi_verifie' && j.avis_id === r.data.id));
  globalThis.gendarmerie = police;
  globalThis.association = asso;
});

test('accusations réservées à la Police et à la Gendarmerie', async () => {
  const objet = { type: 'objet', statut: 'vole', age: '' };
  for (const description of ['Ce voleur habite à Pikine.', 'Il m\'a agressé et a pris mon sac.', 'Cet individu m\'a volé mon téléphone.', 'Je dénonce mon voisin.']) {
    const r = await req('POST', '/api/avis', { body: avisValide({ ...objet, titre: 'Téléphone', description }) });
    assert.equal(r.status, 400, description);
    assert.match(r.data.erreur, /Police et à la Gendarmerie/);
  }
  const ok = await req('POST', '/api/avis', { body: avisValide({ ...objet, titre: 'Téléphone Samsung noir', description: 'On m\'a volé mon téléphone au marché. Récompense.' }) });
  assert.equal(ok.status, 201, 'décrire un vol sans accuser est permis');

  // Avis de suspect : citoyen et hôpital refusés ; gendarmerie acceptée, sans alerte push.
  const suspect = { type: 'suspect', statut: 'recherche', titre: 'Individu recherché', description: 'Recherché pour vol à main armée à Fass.', age: '' };
  assert.equal((await req('POST', '/api/avis', { body: avisValide(suspect) })).status, 403);
  const hopital = await orgConnectee({ nom: 'Hôpital Principal', type: 'hopital', telephone: '33 839 50 50', identifiant: 'hopital.principal', rayon: '' });
  assert.equal((await req('POST', '/api/avis', { body: avisValide(suspect), headers: hopital })).status, 403);
  const r = await req('POST', '/api/avis', { body: avisValide(suspect), headers: gendarmerie });
  assert.equal(r.status, 201);
  assert.equal(r.data.alertes, 0, 'jamais d\'alerte push pour un suspect');
  const pub = (await req('GET', `/api/avis/${r.data.id}`)).data;
  assert.deepEqual([pub.contact_nom, pub.org_nom], ['Brigade de Fass', 'Brigade de Fass'], 'contact : l\'unité seulement');
  assert.equal((await req('POST', '/api/alertes', { body: { abonnement: abonnement('s'), lat: 14.69, lng: -17.45, rayon: 3, types: ['suspect'], zone: 'X' } })).status, 400);
  globalThis.hopital = hopital;
});

test('véhicules volés : vérifier avant d\'acheter', async () => {
  const v = await creer({ type: 'vehicule', statut: 'vole', titre: 'Moto Jakarta rouge', age: '', description: 'Volée devant la maison.',
    immatriculation: 'dk-1234-ab', numero_serie: 'LBMPCJ123AB456789' });
  const pub = (await req('GET', `/api/avis/${v.id}`)).data;
  assert.equal(pub.immatriculation, 'DK-1234-AB');
  assert.equal(pub.numero_serie, '•••6789', 'numéro de série masqué au public');
  assert.deepEqual((await req('GET', '/api/verifier?numero=DK 1234 AB')).data.map((x) => x.id), [v.id]);
  assert.deepEqual((await req('GET', '/api/verifier?numero=lbmpcj123ab456789')).data.map((x) => x.id), [v.id]);
  assert.deepEqual((await req('GET', '/api/verifier?numero=6789')).status, 400, 'numéro partiel refusé');
  assert.equal((await req('GET', '/api/verifier?numero=DK9999ZZ')).data.length, 0);
  assert.equal((await req('POST', '/api/avis', { body: avisValide({ type: 'vehicule', statut: 'perdu', age: '' }) })).status, 400);
  // Le téléphone volé est retrouvé : l'avis clos ne sort plus.
  await req('POST', `/api/avis/${v.id}/resolu`, { body: {}, headers: { 'X-Token': v.token } });
  assert.equal((await req('GET', '/api/verifier?numero=DK1234AB')).data.length, 0);
});

test('reconnaissance faciale : réservée aux autorités, indice seulement', async () => {
  const P = A;
  // Photo d'objet montrant un visage : refusée (empêche de publier la photo d'un « suspect »).
  const visageObjet = await req('POST', '/api/avis', { body: avisValide({ type: 'objet', statut: 'vole', titre: 'Sac', age: '', photo: visages.visage('b') }) });
  assert.equal(visageObjet.status, 400);
  assert.match(visageObjet.data.erreur, /visage/);

  // Disparue avec une photo nette ; une autre avec une photo de groupe (inutilisable).
  const perdue = await creer({ titre: 'Coumba, 25 ans', sexe: 'F', age: '25', lat: 14.70, lng: -17.44, photo: visages.visage('a') });
  const groupe = await creer({ titre: 'Photo de groupe', sexe: 'F', age: '25', photo: visages.groupe() });
  const autre = await creer({ titre: 'Rokhaya, 24 ans', sexe: 'F', age: '24', lat: 14.70, lng: -17.44, photo: visages.visage('c') });
  await req('POST', '/api/recherche-photo', { body: { photo: image('B') } }); // attend la fin des analyses
  await attendre(300);
  const etat = async (id) => (await req('GET', `/api/avis/${id}`, { headers: P })).data.visage;
  assert.equal(await etat(perdue.id), 1, 'visage analysé');
  assert.equal(await etat(groupe.id), 2, 'plusieurs visages : non utilisé');

  // Une personne trouvée (autre photo du même visage, âge mal estimé, ville éloignée).
  await req('POST', '/api/pro/notifications', { body: { abonnement: abonnement('police-visage') }, headers: hopital });
  recus.length = 0;
  const t = await req('POST', '/api/avis', { body: avisValide({ statut: 'trouve', titre: 'Femme désorientée', sexe: 'F', age: '40',
    lat: 14.79, lng: -16.93, photo: visages.visage('a', { marge: 0.9, decal: 20, echelle: 0.5, clair: 25, qualite: 70 }) }) });
  assert.equal(t.status, 201);
  assert.equal(t.data.prive, true);
  assert.equal(t.data.alertes, 0);
  assert.equal(Object.keys(t.data).filter((k) => /candidat|visage|resultat/.test(k)).length, 0, 'aucun résultat pour la personne qui signale');
  await req('POST', '/api/recherche-photo', { body: { photo: image('B') } });
  await attendre(400);
  assert.deepEqual(recus.map((x) => x.chemin), ['/push/police-visage'], 'autorités alertées de la correspondance');

  const dossier = (await req('GET', '/api/admin/rapprochements', { headers: A })).data.find((x) => x.id === t.data.id);
  assert.equal(dossier.candidats[0].id, perdue.id, 'retrouvée malgré l\'âge mal estimé, grâce au visage');
  assert.ok(dossier.candidats[0].visage_distance < 0.45, `distance ${dossier.candidats[0].visage_distance}`);
  const rivale = dossier.candidats.find((c) => c.id === autre.id);
  assert.ok(!rivale || rivale.visage_distance == null || rivale.visage_distance > dossier.candidats[0].visage_distance + 0.15);

  // Aucune recherche de visage publique : la recherche par photo ignore les personnes.
  const pub = await req('POST', '/api/recherche-photo', { body: { photo: visages.visage('a'), type: 'personne' } });
  assert.ok(!pub.data.some((x) => x.type === 'personne'));
  // Association : refusée. Hôpital : autorisé, journalisé.
  assert.equal((await req('POST', '/api/pro/recherche-visage', { body: { photo: visages.visage('a') }, headers: association })).status, 403);
  assert.equal((await req('POST', '/api/pro/recherche-visage', { body: { photo: visages.visage('a') } })).status, 401);
  const rv = await req('POST', '/api/pro/recherche-visage', { body: { photo: visages.visage('a', { echelle: 0.6, clair: 15 }) }, headers: hopital });
  assert.equal(rv.status, 200);
  assert.equal(rv.data.resultats[0].id, perdue.id);
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data.some((j) => j.action === 'recherche_visage' && j.acteur.includes('Hôpital')));
  assert.equal((await req('GET', `/api/avis/${t.data.id}`, { headers: association })).status, 404, 'confidentiel fermé aux associations');

  // Cas clos : le descripteur du visage est effacé.
  await req('POST', `/api/avis/${perdue.id}/resolu`, { body: {}, headers: { 'X-Token': perdue.token } });
  const apres = await req('POST', '/api/pro/recherche-visage', { body: { photo: visages.visage('a') }, headers: hopital });
  assert.ok(!apres.data.resultats.some((x) => x.id === perdue.id), 'données biométriques effacées');
});

test('reconnaissance faciale citoyenne : identifiée, stricte, sans fuite', async () => {
  const C = { Cookie: COMPTE };
  const chercher = (photos, headers = C) => req('POST', '/api/visage/recherche', { body: { photos }, headers });
  const b = (o) => visages.visage('b', o);

  const perdu = await creer({ titre: 'Ndeye, 9 ans', sexe: 'F', age: '9', reference_plainte: 'PV 9/2026', photo: b() });
  // Disparition non vérifiée (peut-être un faux) : jamais dans la recherche citoyenne.
  const attente = await req('POST', '/api/avis', { body: avisValide({ titre: 'Avis en attente', photo: visages.visage('d') }) });
  assert.equal(attente.data.en_attente, true);
  await req('POST', '/api/recherche-photo', { body: { photo: image('B') } }); // attend la fin des analyses
  await attendre(300);

  assert.equal((await chercher([b(), b()], {})).status, 401, 'compte vérifié obligatoire');
  assert.equal((await chercher([b()])).status, 400, 'deux photos obligatoires');
  const groupe = await chercher([visages.groupe(), b()]);
  assert.deepEqual([groupe.status, groupe.data.qualite, groupe.data.photo], [422, 'plusieurs', 1]);
  const petit = await chercher([b(), b({ echelle: 0.25 })]);
  assert.equal(petit.status, 422);
  assert.ok(['petit', 'flou', 'aucun'].includes(petit.data.qualite), petit.data.qualite);
  assert.equal((await chercher([b(), visages.visage('e')])).data.qualite, 'differents', 'deux personnes différentes refusées');

  // Même personne, autres cadrages, tête penchée de 25° : retrouvée (le visage est redressé avant comparaison).
  await req('POST', '/api/pro/notifications', { body: { abonnement: abonnement('hopital-citoyen') }, headers: hopital });
  recus.length = 0;
  const ok = await chercher([b({ marge: 0.9, decal: 15, clair: 20, qualite: 75 }), b({ rot: 25, marge: 0.8 })]);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.resultat?.id, perdu.id);
  for (const k of ['compte_tel', 'compte_nom', 'reference_plainte', 'lien', 'user_id', 'token_hash', 'visage_distance']) {
    assert.equal(ok.data.resultat[k], undefined, `${k} jamais transmis au citoyen`);
  }
  await attendre(400);
  assert.ok(recus.some((x) => x.chemin === '/push/hopital-citoyen'), 'autorités prévenues de la correspondance');
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data
    .some((j) => j.action === 'recherche_visage_citoyen' && j.avis_id === perdu.id && /^compte:\d+ \+221/.test(j.acteur)), 'recherche journalisée avec l\'identité');

  // Personne non vérifiée, signalement confidentiel « trouvé » ou inconnue : aucun résultat.
  assert.equal((await chercher([visages.visage('d'), visages.visage('d', { decal: 10 })])).data.resultat, null, 'avis en attente invisible');
  assert.equal((await chercher([visages.visage('a'), visages.visage('a', { decal: 10 })])).data.resultat, null, 'personnes trouvées et cas clos exclus');
  assert.equal((await chercher([visages.visage('e'), visages.visage('e', { decal: 10 })])).data.resultat, null);

  // « Ce n'est pas la même personne » : journalisé pour mesurer les erreurs.
  assert.equal((await req('POST', '/api/visage/erreur', { body: { avis_id: perdu.id }, headers: C })).status, 200);

  // « C'est bien elle » : signalement confidentiel, message à la famille, numéro partagé seulement si accepté.
  const refuse = await req('POST', '/api/avis', { body: avisValide({ statut: 'trouve', titre: 'Fillette', correspond_a: attente.data.id }) });
  assert.deepEqual([refuse.status, refuse.data.champs], [400, ['correspond_a']], 'jamais vers un avis non vérifié');
  const trouve = await req('POST', '/api/avis', { body: avisValide({ statut: 'trouve', titre: 'Fillette trouvée au marché', ville: 'Thiès',
    description: 'Elle attend avec moi devant la pharmacie.', correspond_a: perdu.id, partager_tel: true, photo: b({ decal: 12 }) }) });
  assert.equal(trouve.status, 201);
  assert.equal(trouve.data.prive, true);
  const msgs = (await req('GET', `/api/avis/${perdu.id}/temoignages`, { headers: { 'X-Token': perdu.token } })).data;
  assert.match(msgs[0].message, /pense avoir trouvé cette personne à Thiès/);
  assert.equal(msgs[0].contact, '+221775550001');
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data.some((j) => j.action === 'trouve_signale' && j.avis_id === perdu.id));
  // Les autorités habilitées voient qui a reconnu la personne, pour le rappeler ; pas les associations.
  const corr = await req('GET', '/api/pro/correspondances-citoyens', { headers: hopital });
  assert.ok(corr.data.some((j) => j.id === perdu.id && j.action === 'recherche_visage_citoyen' && j.acteur.includes('+221775550001')));
  assert.equal((await req('GET', '/api/pro/correspondances-citoyens', { headers: association })).status, 403);
});

test('identité vérifiée obligatoire pour publier (pièce, selfies, adresse)', async () => {
  const U = await connecter('77 444 00 02', 'Mamadou Sy');
  const H = { Cookie: U };
  const soumettre = (body, headers = H) => req('POST', '/api/identite', { body, headers });

  // Sans identité : consulter oui, publier non ; signaler une personne trouvée reste possible (urgence).
  const pub = await req('POST', '/api/avis', { body: avisValide({ type: 'objet', age: '', titre: 'Téléphone' }), headers: H });
  assert.deepEqual([pub.status, pub.data.identite], [403, true]);
  assert.equal((await req('POST', '/api/avis', { body: avisValide({ statut: 'trouve', titre: 'Enfant seul' }), headers: H })).status, 201);
  assert.equal((await req('GET', '/api/compte/moi', { headers: H })).data.identite, null);

  assert.equal((await soumettre(dossierIdentite('b'), {})).status, 401);
  const mineur = await soumettre(dossierIdentite('b', { naissance: '2012-01-01' }));
  assert.deepEqual([mineur.status, mineur.data.champs], [400, ['naissance']], 'majeurs seulement');
  assert.deepEqual((await soumettre(dossierIdentite('b', { consentement: false, verso: undefined }))).data.champs, ['consentement', 'verso']);
  const N = { piece_numero: 'X1234567' };
  const groupe = await soumettre(dossierIdentite('b', { ...N, selfie: visages.groupe() }));
  assert.deepEqual([groupe.status, groupe.data.etape], [422, 'selfie']);
  const fixe = await soumettre(dossierIdentite('b', { ...N, profil: visages.visage('b', { decal: 20 }) }));
  assert.deepEqual([fixe.status, fixe.data.etape], [422, 'profil'], 'photo imprimée : la tête ne tourne pas');
  const volee = await soumettre(dossierIdentite('b'));
  assert.equal(volee.status, 409, 'pièce déjà utilisée par un autre compte');

  // Même visage que le compte de test, autre pièce : accepté en attente, mais signalé au vérificateur.
  assert.equal((await soumettre(dossierIdentite('a', { piece_numero: 'A0123456', piece_type: 'passeport', verso: undefined }))).status, 201);
  assert.equal((await soumettre(dossierIdentite('a'))).status, 409, 'pas de nouvel envoi pendant la vérification');
  const moi = (await req('GET', '/api/compte/moi', { headers: H })).data;
  assert.equal(moi.identite, 'en_attente');
  // Fichiers chiffrés sur le disque, jamais servis publiquement.
  const fichiers = fs.readdirSync(path.join(DATA_DIR, 'identites'));
  assert.ok(fichiers.length >= 4 && fichiers.every((f) => fs.readFileSync(path.join(DATA_DIR, 'identites', f)).subarray(0, 2).toString('hex') !== 'ffd8'));
  assert.equal((await fetch(`${BASE}/uploads/${fichiers[0]}`)).status, 404);

  // En attente : l'avis est enregistré mais pas publié.
  const objet = await req('POST', '/api/avis', { body: avisValide({ type: 'objet', age: '', titre: 'Téléphone Tecno' }), headers: H });
  assert.deepEqual([objet.status, objet.data.en_attente], [201, true]);
  assert.equal((await req('GET', `/api/avis/${objet.data.id}`)).status, 404);
  assert.equal((await req('POST', `/api/admin/avis/${objet.data.id}/valider`, { body: {}, headers: A })).status, 409, 'identité d\'abord');

  // L'administrateur voit les contrôles et les images ; il refuse avec un motif.
  const file = (await req('GET', '/api/admin/identites', { headers: A })).data;
  const dossier = file.find((i) => i.user_id === moi.id);
  assert.equal(dossier.donnees.piece_numero, 'A0123456');
  assert.ok(dossier.controles.alertes.some((x) => x.includes('Même visage')), JSON.stringify(dossier.controles));
  assert.ok(dossier.controles.selfie_piece < 0.5, `selfie/pièce ${dossier.controles.selfie_piece}`);
  const img = await fetch(`${BASE}/api/admin/identites/${moi.id}/images/recto`, { headers: A });
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(await img.arrayBuffer()).subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal((await fetch(`${BASE}/api/admin/identites/${moi.id}/images/recto`)).status, 403, "sans clé admin");
  assert.equal((await req('POST', `/api/admin/identites/${moi.id}`, { body: { decision: 'refuse' }, headers: A })).status, 400, 'motif obligatoire');
  assert.equal((await req('POST', `/api/admin/identites/${moi.id}`, { body: { decision: 'refuse', motif: 'Visage déjà utilisé' }, headers: A })).status, 200);
  const refuse = await req('POST', '/api/avis', { body: avisValide({ type: 'objet', age: '', titre: 'Sac' }), headers: H });
  assert.equal(refuse.status, 403);
  assert.match(refuse.data.erreur, /Visage déjà utilisé/);

  // Nouvel envoi (son vrai visage) ; disparition déclarée : la Gendarmerie contrôle la pièce puis publie.
  smsRecus.length = 0;
  assert.equal((await soumettre(dossierIdentite('b', { piece_numero: '2 345 1985 99999' }))).status, 201);
  const disp = await req('POST', '/api/avis', { body: avisValide({ titre: 'Aïssatou, 5 ans' }), headers: H });
  assert.equal(disp.data.en_attente, true);
  assert.equal((await req('GET', `/api/pro/avis/${disp.data.id}/identite`, { headers: association })).status, 403);
  const vue = await req('GET', `/api/pro/avis/${disp.data.id}/identite`, { headers: gendarmerie });
  assert.deepEqual([vue.status, vue.data.statut, vue.data.donnees.adresse], [200, 'en_attente', 'Rue 10, villa 25']);
  const selfie = await fetch(`${BASE}/api/pro/avis/${disp.data.id}/identite/images/selfie`, { headers: gendarmerie });
  assert.equal(selfie.headers.get('content-type'), 'image/jpeg');
  const sansControle = await req('POST', `/api/pro/avis/${disp.data.id}/suivi`, { body: { action: 'verifie' }, headers: gendarmerie });
  assert.deepEqual([sansControle.status, sansControle.data.identite], [409, true]);
  const ok = await req('POST', `/api/pro/avis/${disp.data.id}/suivi`, { body: { action: 'verifie', identite: true }, headers: gendarmerie });
  assert.equal(ok.status, 201);
  assert.equal((await req('GET', '/api/compte/moi', { headers: H })).data.identite, 'verifie');
  assert.equal((await req('GET', '/api/compte/moi', { headers: H })).data.nom, 'Awa Ndiaye', 'nom de la pièce');
  assert.equal((await req('GET', `/api/avis/${disp.data.id}`)).status, 200, 'disparition publiée');
  assert.equal((await req('GET', `/api/avis/${objet.data.id}`)).status, 200, 'avis en attente publiés avec l\'identité');
  await attendre(200);
  assert.ok(smsRecus.some((l) => l.includes('identite est verifiee')), 'prévenu par SMS');
  const j = (await req('GET', '/api/admin/journal', { headers: A })).data.map((x) => x.action);
  for (const action of ['identite_soumise', 'piece_deja_utilisee', 'identite_refusee', 'consultation_identite', 'image_identite', 'identite_verifiee']) {
    assert.ok(j.includes(action), action);
  }
});

test('Smile ID : pièce contrôlée par le prestataire, résultat relu chez Smile ID', async () => {
  const cookie = await connecter('77 555 00 60');
  assert.equal((await req('GET', '/api/compte/moi', { headers: { Cookie: cookie } })).data.verification_externe, 'Smile ID');
  const id = await identifier(cookie, 'c', { piece_numero: '3 456 1988 77777' });

  // Envoi signé : vérification de document, Sénégal, selfie + recto + verso.
  const dossier = async () => (await req('GET', '/api/admin/identites', { headers: A })).data.find((i) => i.user_id === id).smile;
  const recu = () => [...smileEnvois.values()].find((e) => e.prep.partner_params.user_id === String(id) && e.zip);
  for (let i = 0; i < 100 && !recu(); i++) await attendre(50);
  let s;
  for (let i = 0; i < 10 && (s = await dossier()).statut === 'envoi'; i++) await attendre(100);
  assert.equal(s.statut, 'envoye', JSON.stringify(s));
  const { prep, zip } = smileEnvois.get(s.job_id);
  assert.equal(prep.partner_params.user_id, String(id));
  assert.equal(prep.partner_params.job_type, 6);
  assert.equal(prep.country, 'SN');
  assert.equal(prep.callback_url, `${BASE}/api/smile/resultat`);
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  for (const t of [2, 3, 7]) assert.ok(zip.includes(`"image_type_id":${t}`), `image ${t} envoyée`);

  // Rappel : signature fausse ou travail inconnu refusés.
  const rappel = (b) => req('POST', '/api/smile/resultat', { body: b, anonyme: true });
  const pp = { user_id: String(id), job_id: s.job_id, job_type: 6 };
  assert.equal((await rappel({ PartnerParams: pp, timestamp: new Date().toISOString(), signature: 'faux' })).status, 401);
  assert.equal((await rappel({ PartnerParams: { ...pp, job_id: 'autre' }, ...SMILE.generate_signature() })).status, 404);

  // Le contenu du rappel n'est pas cru (la signature ne couvre que la date) : le verdict est relu chez Smile ID.
  smileVerdict = { ResultCode: '0811', ResultText: 'No Face Match', FullName: 'NOM LU PAR SMILE', ExpirationDate: '2020-01-01',
    Actions: { Verify_Document: 'Passed', Selfie_To_ID_Card_Compare: 'Failed' } };
  assert.equal((await rappel({ PartnerParams: pp, ResultCode: '0810', ResultText: 'Document Verified', ...SMILE.generate_signature() })).status, 200);
  s = await dossier();
  assert.equal(s.statut, 'a_examiner');
  assert.equal(s.code, '0811');
  assert.equal(s.nom, 'NOM LU PAR SMILE');
  assert.equal(s.expiration, '2020-01-01');
  assert.equal(s.actions.Selfie_To_ID_Card_Compare, 'Failed');
  // Résultat chiffré au repos (base et journal SQLite).
  for (const f of fs.readdirSync(DATA_DIR).map((n) => path.join(DATA_DIR, n)).filter((p) => fs.statSync(p).isFile())) {
    assert.ok(!fs.readFileSync(f).includes('NOM LU PAR SMILE'), `en clair dans ${f}`);
  }
  smileVerdict = { ResultCode: '0810', ResultText: 'Document Verified' };
  assert.equal((await req('POST', `/api/admin/identites/${id}`, { body: { decision: 'refuse', motif: 'Pièce expirée' }, headers: A })).status, 200);
});

test('administration : deux facteurs, journal nominatif et scellé, sauvegarde', async () => {
  const cleSeule = await req('GET', '/api/admin/journal', { headers: { 'X-Admin': ADMIN } });
  assert.equal(cleSeule.status, 403);
  assert.equal(cleSeule.data.connexion, true, 'clé valide : second facteur demandé');
  assert.equal((await req('GET', '/api/admin/journal', { headers: { 'X-Admin': ADMIN, Cookie: COMPTE } })).status, 403, 'numéro non autorisé');
  const fausseCle = await req('GET', '/api/admin/journal', { headers: { 'X-Admin': 'x'.repeat(32), Cookie: A.Cookie } });
  assert.equal(fausseCle.status, 403);
  assert.equal(fausseCle.data.connexion, undefined, 'rien révélé sans la clé');
  const journal = (await req('GET', '/api/admin/journal', { headers: A })).data;
  const ligne = journal.findLast((j) => j.action === 'identite_verifiee'); // la plus ancienne : identité de COMPTE
  assert.equal(ligne.acteur, 'admin +221775550099', 'journal nominatif');

  // Journal scellé : une modification directe dans la base est détectée.
  const integrite = async () => (await req('GET', '/api/admin/journal/integrite', { headers: A })).data;
  assert.equal((await integrite()).ok, true);
  const { DatabaseSync } = require('node:sqlite');
  const base = new DatabaseSync(path.join(DATA_DIR, 'avis.db'));
  base.prepare('UPDATE journal SET acteur = ? WHERE id = ?').run('inconnu', ligne.id);
  assert.deepEqual(await integrite(), { ok: false, lignes: journal.filter((j) => j.id < ligne.id).length, rupture: ligne.id });
  base.prepare('UPDATE journal SET acteur = ? WHERE id = ?').run(ligne.acteur, ligne.id);
  base.close();
  assert.equal((await integrite()).ok, true);

  // Sauvegarde du jour : copie cohérente et lisible.
  const dossier = path.join(DATA_DIR, 'sauvegardes');
  assert.deepEqual(fs.readdirSync(dossier), [`avis-${new Date().toISOString().slice(0, 10)}.db`]);
  const copie = new DatabaseSync(path.join(dossier, fs.readdirSync(dossier)[0]));
  assert.equal(copie.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.ok(copie.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('identites', 'journal')").all().length === 2, 'schéma complet');
  copie.close();
});

test('autorités : plafond de consultations sensibles par agent, alerte aux administrateurs', async () => {
  const agent = await orgConnectee({ nom: 'Brigade de Ouakam', type: 'gendarmerie', telephone: '33 800 00 19', identifiant: 'gend.ouakam' });
  globalThis.ouakam = agent;
  const ids = [];
  for (const titre of ['Awa Ba, 7 ans', 'Binta Ba, 9 ans', 'Coumba Ba, 5 ans']) ids.push((await req('POST', '/api/avis', { body: avisValide({ titre }) })).data.id);
  const voir = (id) => req('GET', `/api/pro/avis/${id}/identite`, { headers: agent });
  assert.equal((await fetch(`${BASE}/api/pro/avis/${ids[0]}/identite/images/selfie`, { headers: agent })).status, 403, 'images : dossier ouvert d\'abord');
  assert.equal((await voir(ids[0])).status, 200);
  assert.equal((await voir(ids[0])).status, 200, 'un dossier rouvert ne compte qu\'une fois');
  assert.equal((await voir(ids[1])).status, 200);
  smsRecus.length = 0;
  const bloque = await voir(ids[2]);
  assert.equal(bloque.status, 429);
  assert.match(bloque.data.erreur, /Limite atteinte : 2 dossiers/);
  assert.equal((await voir(ids[2])).status, 429);
  assert.equal((await voir(ids[0])).status, 200, 'dossier déjà ouvert : toujours lisible');
  for (let i = 0; i < 50 && !smsRecus.length; i++) await attendre(20);
  const alertes = smsRecus.filter((l) => l.includes('+221775550099') && l.includes('ALERTE'));
  assert.equal(alertes.length, 1, 'une seule alerte SMS aux administrateurs');
  assert.match(alertes[0], /Brigade de Ouakam/);

  // L'administrateur voit l'agent bloqué et peut lever la limite (journalisé).
  const surv = (await req('GET', '/api/admin/surveillance', { headers: A })).data;
  const ligne = surv.find((l) => l.acteur.includes('Brigade de Ouakam'));
  assert.deepEqual([ligne.action, ligne.n, ligne.plafond, ligne.bloque], ['consultation_identite', 2, 2, true]);
  assert.equal(surv[0].acteur, ligne.acteur, 'les plus actifs d\'abord');
  assert.equal((await req('POST', '/api/admin/plafonds', { body: { acteur: ligne.acteur, action: 'inconnue' }, headers: A })).status, 400);
  assert.equal((await req('POST', '/api/admin/plafonds', { body: { acteur: ligne.acteur, action: 'consultation_identite' }, headers: A })).status, 200);
  assert.equal((await voir(ids[2])).status, 200, 'limite levée');
  const journal = (await req('GET', '/api/admin/journal', { headers: A })).data;
  assert.ok(journal.some((j) => j.action === 'plafond_atteint' && j.acteur === ligne.acteur));
  assert.ok(journal.some((j) => j.action === 'plafond_leve' && j.acteur === 'admin +221775550099'));
});

test('transparence : le citoyen voit qui a consulté son dossier, sans numéro d\'agent', async () => {
  assert.equal((await req('GET', '/api/compte/acces')).status, 401);
  const acces = (await req('GET', '/api/compte/acces', { headers: { Cookie: COMPTE } })).data;
  const ligne = (nom, quoi) => acces.find((a) => a.nom === nom && a.quoi.includes(quoi));
  assert.equal(ligne('Brigade de Ouakam', 'consulté votre dossier')?.type, 'gendarmerie');
  assert.ok(ligne('Brigade de Ouakam', 'photos') === undefined, 'aucune photo vue par cette brigade');
  assert.ok(ligne('Équipe de la plateforme', 'validé votre identité'));
  assert.ok(ligne('Smile ID (prestataire)', 'reçu votre pièce'));
  assert.equal(acces.filter((a) => a.nom === 'Brigade de Ouakam' && a.quoi.includes('consulté')).length, 1, 'regroupé par 10 min');
  assert.ok(acces.every((a) => ['Brigade de Ouakam', 'Équipe de la plateforme', 'Smile ID (prestataire)'].includes(a.nom)), 'seulement ce dossier');
  assert.ok(!JSON.stringify(acces).includes('+221'), 'jamais le numéro de l\'agent');
  assert.ok(acces.every((a, i) => i === 0 || acces[i - 1].quand >= a.quand), 'plus récentes d\'abord');

  // Consultation contestée : journalisée, administrateurs prévenus.
  const c = ligne('Brigade de Ouakam', 'consulté');
  assert.equal((await req('POST', '/api/compte/acces/signalement', { body: { nom: c.nom }, headers: { Cookie: COMPTE } })).status, 400);
  smsRecus.length = 0;
  assert.equal((await req('POST', '/api/compte/acces/signalement', { body: c, headers: { Cookie: COMPTE } })).status, 200);
  for (let i = 0; i < 50 && !smsRecus.length; i++) await attendre(20);
  assert.ok(smsRecus.some((l) => l.includes('+221775550099') && l.includes('consultation anormale')));
  assert.ok((await req('GET', '/api/admin/journal', { headers: A })).data.some((j) => j.action === 'acces_conteste' && j.detail.startsWith('Brigade de Ouakam')));
});

test('enquête : consultations Police/Gendarmerie masquées au déclarant, contrôle de l\'admin', async () => {
  const C = { Cookie: COMPTE };
  const disparition = (await req('GET', '/api/compte/avis', { headers: C })).data.find((x) => x.type === 'personne' && x.statut === 'perdu');
  const ouvrir = (headers, motif) => req('POST', `/api/pro/avis/${disparition.id}/enquete`, { body: { motif }, headers });
  const enfance = await orgConnectee({ nom: 'AEMO Dakar', type: 'enfance', telephone: '33 800 00 20', identifiant: 'aemo.dakar' });
  assert.equal((await ouvrir(enfance, 'Déclarant suspect, PV 123/2026')).status, 403, 'Police et Gendarmerie seulement');
  const police = ouakam;
  assert.equal((await ouvrir(police, 'court')).status, 400);
  const visibles = async () => (await req('GET', '/api/compte/acces', { headers: C })).data;
  assert.ok((await visibles()).some((x) => x.nom === 'Brigade de Ouakam'));

  const ouverte = await ouvrir(police, 'Déclarant suspect de trafic, PV 123/2026');
  assert.equal(ouverte.status, 201);
  assert.equal(ouverte.data.org_nom, 'Brigade de Ouakam');
  const dossier = await req('GET', `/api/pro/avis/${disparition.id}/identite`, { headers: police });
  assert.equal(dossier.data.enquete.id, ouverte.data.id);
  assert.ok(!JSON.stringify(dossier.data.enquete).includes('+221'), 'numéro de l\'agent non diffusé');
  // Le déclarant ne voit plus les consultations Police/Gendarmerie (ni celle qui vient d'avoir lieu) ; le reste demeure.
  let acces = await visibles();
  assert.ok(!acces.some((x) => ['gendarmerie', 'police'].includes(x.type) && /consulté|photos/.test(x.quoi)), JSON.stringify(acces));
  assert.ok(acces.some((x) => x.nom === 'Équipe de la plateforme') && acces.some((x) => x.nom.startsWith('Smile ID')));

  // Rouvrir prolonge la même enquête (début inchangé).
  const prolongee = await ouvrir(police, 'Prolongation demandée par le parquet');
  assert.equal(prolongee.status, 200);
  assert.deepEqual([prolongee.data.id, prolongee.data.debut], [ouverte.data.id, ouverte.data.debut]);
  const liste = (await req('GET', '/api/admin/enquetes', { headers: A })).data;
  assert.equal(liste.filter((e) => e.user_id === disparition.user_id).length, 1);
  assert.equal(liste[0].motif, 'Déclarant suspect de trafic, PV 123/2026');

  // L'administrateur clôt : tout redevient visible pour le citoyen.
  assert.equal((await req('POST', `/api/admin/enquetes/${ouverte.data.id}/clore`, { body: {}, headers: A })).status, 200);
  assert.equal((await req('POST', `/api/admin/enquetes/${ouverte.data.id}/clore`, { body: {}, headers: A })).status, 404);
  acces = await visibles();
  assert.ok(acces.some((x) => x.nom === 'Brigade de Ouakam' && x.quoi.includes('consulté')));
  const journal = (await req('GET', '/api/admin/journal', { headers: A })).data.map((j) => j.action);
  for (const action of ['enquete_ouverte', 'enquete_prolongee', 'enquete_close']) assert.ok(journal.includes(action), action);
});

test('limite anti-spam des publications', async () => {
  let r;
  for (let i = 0; i < 102; i++) r = await req('POST', '/api/avis', { body: avisValide() });
  assert.equal(r.status, 429);
});
