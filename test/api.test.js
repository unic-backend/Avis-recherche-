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
const ADMIN = 'cle-admin-test';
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

function abonnement(nom) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `https://127.0.0.1:${pushSrv.address().port}/push/${nom}`,
    keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
}
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

// Plus petit JPEG valide (1×1 pixel).
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

const avisValide = (extra = {}) => ({
  type: 'personne', statut: 'perdu', titre: 'Awa Diop, 8 ans',
  description: 'Robe jaune, tresses, vue près du marché.', ville: 'Dakar', lieu: 'Médina',
  date_evenement: new Date().toISOString().slice(0, 10), contact_nom: 'Moussa',
  contact_tel: '+221 77 123 45 67', age: '8', lat: 14.6868, lng: -17.4562, ...extra, // Gueule Tapée
});

async function req(method, url, { body, headers = {}, raw } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
}

const creer = async (extra) => (await req('POST', '/api/avis', { body: avisValide(extra) })).data;

before(async () => {
  await new Promise((ok) => pushSrv.listen(0, '127.0.0.1', ok));
  srv = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT, DATA_DIR, ADMIN_TOKEN: ADMIN, PUBLICATIONS_PAR_HEURE: 30,
      PUSH_HOSTS: '127.0.0.1', NODE_TLS_REJECT_UNAUTHORIZED: '0', HTTPS_PROXY: '', https_proxy: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ok, ko) => {
    srv.stdout.on('data', (d) => d.toString().includes('http://') && ok());
    srv.on('exit', (c) => ko(new Error(`serveur arrêté (${c})`)));
  });
});

after(() => {
  srv.kill('SIGTERM');
  pushSrv.close();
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
  assert.ok(resolus.data.avis.some((a) => a.id === id));
  assert.equal((await req('DELETE', `/api/avis/${id}`, { body: {}, headers: { 'X-Token': token } })).status, 200);
  assert.equal((await req('GET', `/api/avis/${id}`)).status, 404);
});

test('signalements : masquage, puis validation admin protège', async () => {
  const { id } = await creer();
  // Une seule IP en test : un signalement compte une fois par IP.
  await req('POST', `/api/avis/${id}/signaler`, { body: {} });
  await req('POST', `/api/avis/${id}/signaler`, { body: {} });
  assert.equal((await req('GET', '/api/admin/signales', { headers: { 'X-Admin': 'faux' } })).status, 403);
  const liste = await req('GET', '/api/admin/signales', { headers: { 'X-Admin': ADMIN } });
  assert.equal(liste.data.find((a) => a.id === id).signalements, 1);
  assert.equal((await req('POST', `/api/admin/avis/${id}/valider`, { body: {}, headers: { 'X-Admin': ADMIN } })).status, 200);
  const apres = await req('GET', '/api/admin/signales', { headers: { 'X-Admin': ADMIN } });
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
  // 2 diffusions déjà faites au test précédent.
  assert.equal((await creer()).alertes, 1);
  const bloquee = await creer();
  assert.equal(bloquee.alertes, 0);
  assert.ok(bloquee.id > 0, "l'avis est publié même sans alerte");
});

test('autorités : création par l\'admin, connexion, session', async () => {
  const A = { 'X-Admin': ADMIN };
  const org = { nom: 'Commissariat de Médina', type: 'police', telephone: '33 800 00 00', identifiant: 'police.medina',
    zone: 'Médina, Dakar', lat: 14.6805, lng: -17.45, rayon: 5 };
  assert.equal((await req('POST', '/api/admin/organisations', { body: org })).status, 403, 'admin requis');
  const bad = await req('POST', '/api/admin/organisations', { body: { ...org, type: 'armee', rayon: 7 }, headers: A });
  assert.deepEqual(bad.data.champs.sort(), ['rayon', 'type']);
  const cree = await req('POST', '/api/admin/organisations', { body: org, headers: A });
  assert.equal(cree.status, 201);
  assert.ok(cree.data.motdepasse.length >= 16);
  assert.equal((await req('POST', '/api/admin/organisations', { body: org, headers: A })).status, 409);

  assert.equal((await req('POST', '/api/pro/connexion', { body: { identifiant: 'police.medina', motdepasse: 'faux' } })).status, 401);
  assert.equal((await req('POST', '/api/pro/connexion', { body: { identifiant: 'inconnu', motdepasse: 'x' } })).status, 401);
  const ok = await req('POST', '/api/pro/connexion', { body: { identifiant: 'POLICE.medina ', motdepasse: cree.data.motdepasse } });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  globalThis.policeCookie = cookie.split(';')[0];
  globalThis.policeId = cree.data.id;
  assert.equal((await req('GET', '/api/pro/moi')).data, null);
  assert.equal((await req('GET', '/api/pro/moi', { headers: { Cookie: policeCookie } })).data.nom, 'Commissariat de Médina');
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
  globalThis.enfantId = enfant.id;
});

test('autorités : suivi officiel public, masquage et retrouvé', async () => {
  const C = { Cookie: policeCookie };
  const id = enfantId;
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
  const mod = await req('GET', '/api/admin/signales', { headers: { 'X-Admin': ADMIN } });
  assert.equal(mod.data.find((a) => a.id === faux.id)?.masque, 1);
  await req('POST', `/api/admin/avis/${faux.id}/valider`, { body: {}, headers: { 'X-Admin': ADMIN } });
  assert.equal((await req('GET', `/api/avis/${faux.id}`)).status, 200, 'admin peut rétablir');

  await req('POST', `/api/pro/avis/${id}/suivi`, { body: { action: 'retrouve', message: 'Remis à sa mère.' }, headers: C });
  assert.equal((await req('GET', `/api/avis/${id}`)).data.resolu, 1);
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

  await req('POST', `/api/admin/organisations/${policeId}`, { body: { actif: false }, headers: { 'X-Admin': ADMIN } });
  assert.equal((await req('GET', '/api/pro/moi', { headers: C })).data, null, 'session coupée');
  assert.equal((await req('GET', '/api/pro/avis', { headers: C })).status, 401);
  assert.equal((await req('GET', '/api/partenaires')).data.length, 0);
});

test('limite anti-spam des publications', async () => {
  let r;
  for (let i = 0; i < 32; i++) r = await req('POST', '/api/avis', { body: avisValide() });
  assert.equal(r.status, 429);
});
