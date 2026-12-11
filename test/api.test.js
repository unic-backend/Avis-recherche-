'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'cle-admin-test';
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'avis-test-'));
let srv;

// Plus petit JPEG valide (1×1 pixel).
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

const avisValide = (extra = {}) => ({
  type: 'personne', statut: 'perdu', titre: 'Awa Diop, 8 ans',
  description: 'Robe jaune, tresses, vue près du marché.', ville: 'Dakar', lieu: 'Médina',
  date_evenement: new Date().toISOString().slice(0, 10), contact_nom: 'Moussa',
  contact_tel: '+221 77 123 45 67', age: '8', ...extra,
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
  srv = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR, ADMIN_TOKEN: ADMIN },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ok, ko) => {
    srv.stdout.on('data', (d) => d.toString().includes('http://') && ok());
    srv.on('exit', (c) => ko(new Error(`serveur arrêté (${c})`)));
  });
});

after(() => {
  srv.kill('SIGTERM');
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

test('limite anti-spam : 10 publications par heure', async () => {
  let r;
  for (let i = 0; i < 12; i++) r = await req('POST', '/api/avis', { body: avisValide() });
  assert.equal(r.status, 429);
});
