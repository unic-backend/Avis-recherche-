'use strict';

// ---------- Helpers ----------
const $main = document.getElementById('main');
const $toast = document.getElementById('toast');

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

let toastTimer;
function toast(msg, type = 'info') {
  $toast.textContent = msg;
  $toast.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.className = 'toast'), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.erreur || 'Erreur réseau.'), { data });
  return data;
}

const TYPES = { personne: 'Personne', animal: 'Animal', objet: 'Objet' };
const ORGS = {
  police: ['👮', 'Police nationale'],
  gendarmerie: ['🛡️', 'Gendarmerie nationale'],
  hopital: ['🏥', 'Hôpital / centre de santé'],
  enfance: ['🧒', 'Protection de l\'enfance'],
  association: ['🤝', 'Association humanitaire'],
};
const SUIVIS = {
  pris_en_charge: ['🛡️', 'Pris en charge'],
  verifie: ['✅', 'Avis vérifié'],
  info: ['ℹ️', 'Information'],
  retrouve: ['🎉', 'Retrouvé / résolu'],
  masque: ['🚫', 'Masquer (faux ou dangereux)'],
};
// Numéros d'urgence nationaux.
const URGENCES = [['17', 'Police secours', '👮'], ['18', 'Sapeurs-pompiers', '🚒'], ['1515', 'SAMU', '🚑'], ['116', 'Enfance en danger', '🧒']];
const marqueOfficielle = (a) => (a.org_nom ? '✓ Avis officiel' : a.suivi && a.suivi !== 'masque' ? `${SUIVIS[a.suivi][0]} ${SUIVIS[a.suivi][1]}` : null);
const statutLabel = (a) =>
  a.resolu ? (a.statut === 'perdu' ? 'Retrouvé' : 'Rendu') :
  a.statut === 'trouve' ? 'Trouvé' : a.type === 'personne' ? 'Disparu(e)' : 'Perdu';
const statutClass = (a) => (a.resolu ? 'ok' : a.statut === 'trouve' ? 'info' : 'alert');

const dateFr = (d) =>
  new Date(d.length === 10 ? d + 'T00:00:00' : d.replace(' ', 'T') + 'Z')
    .toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

const telDigits = (t) => t.replace(/[^\d+]/g, '');
const lienAvis = (id) => `${location.origin}/avis/${id}`;

// Codes de gestion conservés sur l'appareil.
const mesAvis = {
  all: () => { try { return JSON.parse(localStorage.getItem('mes-avis')) || {}; } catch { return {}; } },
  get: (id) => mesAvis.all()[id],
  set(id, token) { const m = mesAvis.all(); m[id] = token; localStorage.setItem('mes-avis', JSON.stringify(m)); },
  del(id) { const m = mesAvis.all(); delete m[id]; localStorage.setItem('mes-avis', JSON.stringify(m)); },
};

function photoEl(a, cls, mini = false) {
  return a.photo
    ? h('img', { class: cls, src: `/uploads/${a.photo}${mini ? '_m' : ''}.jpg`, alt: `Photo : ${a.titre}`, loading: mini ? 'lazy' : 'eager', decoding: 'async' })
    : h('div', { class: `${cls} placeholder`, 'aria-hidden': 'true' }, a.type === 'personne' ? '👤' : a.type === 'animal' ? '🐾' : '📦');
}

function badge(a) {
  return h('span', { class: `badge ${statutClass(a)}` }, statutLabel(a));
}

function setTitle(t) { document.title = t ? `${t} — Avis de recherche` : 'Avis de recherche'; }

// ---------- Localisation ----------
const RAYONS = [[1, '1 km'], [3, '3 km — quartiers voisins'], [5, '5 km'], [10, '10 km'], [25, '25 km'], [50, '50 km — toute la région']];
const dansSenegal = ({ lat, lng }) => lat >= 12.2 && lat <= 16.8 && lng >= -17.6 && lng <= -11.3;

let localitesP;
const localites = () => (localitesP ??= fetch('/localites.json')
  .then((r) => r.json())
  .then((l) => l.map(([nom, dep, lat, lng]) => ({ nom, label: `${nom}, ${dep}`, lat, lng })))
  .catch(() => { localitesP = null; return []; }));

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const plusProche = (pos, liste) =>
  liste.reduce((best, x) => (!best || distanceKm(pos, x) < distanceKm(pos, best) ? x : best), null);

function maPosition() {
  return new Promise((ok, ko) => {
    if (!navigator.geolocation) return ko(new Error('Géolocalisation indisponible sur cet appareil.'));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        dansSenegal(pos) ? ok(pos) : ko(new Error('Votre position est hors du Sénégal. Choisissez un quartier.'));
      },
      (e) => ko(new Error(e.code === 1 ? 'Autorisez l\'accès à votre position, ou choisissez un quartier.' : 'Position introuvable. Choisissez un quartier.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}

// Champ « quartier » : liste nationale de localités + bouton GPS. Renvoie toujours des coordonnées.
function champLocalite(name, label) {
  const MSG = 'Choisissez une proposition de la liste, ou utilisez 📍.';
  const datalist = h('datalist', { id: `liste-${name}` });
  localites().then((l) => datalist.append(...l.map((x) => h('option', { value: x.label }))));
  let pos = null;
  const etat = h('small', { class: 'help', 'aria-live': 'polite' }, 'Tapez un quartier ou une ville, ou utilisez votre position.');
  const input = h('input', {
    name, id: `f-${name}`, required: true, list: `liste-${name}`, autocomplete: 'off', placeholder: 'Ex. : Gueule Tapée, Dakar',
    oninput: async () => {
      const v = input.value.trim().toLowerCase();
      const l = await localites();
      const m = l.find((x) => x.label.toLowerCase() === v) || l.find((x) => x.nom.toLowerCase() === v);
      pos = m && { lat: m.lat, lng: m.lng };
      input.setCustomValidity(pos ? '' : MSG);
      etat.textContent = pos ? '✓ Zone reconnue' : MSG;
    },
  });
  input.setCustomValidity(MSG);
  const gps = h('button', {
    type: 'button', class: 'btn btn-ghost',
    onclick: async () => {
      gps.disabled = true;
      etat.textContent = 'Localisation en cours…';
      try {
        const p = await maPosition();
        const proche = plusProche(p, await localites());
        pos = p;
        input.value = proche ? `Près de ${proche.label}` : 'Ma position';
        input.setCustomValidity('');
        input.removeAttribute('aria-invalid');
        etat.textContent = '✓ Position GPS utilisée (arrondie à 100 m)';
      } catch (e) {
        etat.textContent = e.message;
      } finally {
        gps.disabled = false;
      }
    },
  }, '📍 Ma position');
  const el = h('div', { class: 'field' },
    h('label', { for: input.id }, label, h('span', { class: 'req', 'aria-hidden': 'true' }, ' *')),
    h('div', { class: 'loc' }, input, gps), etat, datalist);
  return { el, valeur: () => (pos ? { label: input.value.trim(), ...pos } : null) };
}

// Groupe de filtres exclusifs (boutons radio stylés en pastilles).
function groupeChips(etat, nom, options, label, onchange) {
  return h('div', { class: 'chips', role: 'radiogroup', 'aria-label': label },
    options.map(([val, txt]) => {
      const b = h('button', {
        type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(etat[nom] === val),
        onclick: () => {
          etat[nom] = val;
          b.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-checked', String(c === b)));
          onchange();
        },
      }, txt);
      return b;
    }));
}

// ---------- Vue : liste ----------
const filtres = { q: '', type: '', statut: '', resolu: '0' };
let autour = {}; // { lat, lng, rayon } quand « Près de moi » est actif

function vueListe() {
  setTitle('');
  let page = 0;
  let ctrl;
  const grille = h('div', { class: 'grid', 'aria-live': 'polite' });
  const plus = h('button', { class: 'btn btn-ghost more', hidden: true, onclick: () => charger(false) }, 'Afficher plus');

  async function charger(reset = true) {
    if (reset) {
      page = 0;
      grille.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'card skeleton' })));
    }
    ctrl?.abort();
    ctrl = new AbortController();
    const params = new URLSearchParams({ ...filtres, ...autour, page });
    try {
      const { avis, suivant } = await api(`/api/avis?${params}`, { signal: ctrl.signal });
      if (reset) grille.replaceChildren();
      grille.append(...avis.map(carte));
      if (reset && !avis.length) grille.append(vide());
      plus.hidden = !suivant;
      page++;
    } catch (e) {
      if (e.name === 'AbortError') return;
      grille.replaceChildren(h('p', { class: 'empty' }, 'Impossible de charger les avis. Vérifiez votre connexion.'));
    }
  }

  function vide() {
    return h('div', { class: 'empty' },
      h('p', {}, 'Aucun avis ne correspond à votre recherche.'),
      h('a', { href: '#/nouveau', class: 'btn btn-primary' }, 'Publier un avis'));
  }

  const chips = (nom, options, label) => groupeChips(filtres, nom, options, label, charger);


  const presDeMoi = h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(!!autour.lat),
    onclick: async () => {
      if (autour.lat) { autour = {}; presDeMoi.setAttribute('aria-pressed', 'false'); return charger(); }
      try {
        presDeMoi.disabled = true;
        const p = await maPosition();
        autour = { lat: p.lat.toFixed(3), lng: p.lng.toFixed(3), rayon: 10 };
        presDeMoi.setAttribute('aria-pressed', 'true');
        charger();
      } catch (e) { toast(e.message, 'error'); } finally { presDeMoi.disabled = false; }
    },
  }, '📍 Près de moi (10 km)');

  let debounce;
  const recherche = h('input', {
    type: 'search', class: 'search', placeholder: 'Nom, objet, ville, quartier…', value: filtres.q,
    'aria-label': 'Rechercher un avis', enterkeyhint: 'search',
    oninput: (e) => { clearTimeout(debounce); debounce = setTimeout(() => { filtres.q = e.target.value; charger(); }, 300); },
  });

  $main.replaceChildren(
    h('section', { class: 'hero' },
      h('div', { class: 'container' },
        h('h1', {}, 'Retrouvons-les ensemble'),
        h('p', { class: 'lead' }, 'Personnes disparues, animaux et objets perdus ou trouvés. Publiez un avis gratuitement et partagez-le en un clic.'),
        recherche)),
    h('div', { class: 'container' },
      h('div', { class: 'filters' },
        chips('type', [['', 'Tout'], ['personne', 'Personnes'], ['animal', 'Animaux'], ['objet', 'Objets']], 'Catégorie'),
        chips('statut', [['', 'Perdus et trouvés'], ['perdu', 'Recherchés'], ['trouve', 'Trouvés']], 'Statut'),
        presDeMoi,
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: filtres.resolu === '1', onchange: (e) => { filtres.resolu = e.target.checked ? '1' : '0'; charger(); } }),
          'Afficher les cas résolus')),
      !localStorage.getItem('alertes') && h('a', { class: 'promo', href: '#/alertes' },
        h('span', { class: 'promo-icon', 'aria-hidden': 'true' }, '🔔'),
        h('span', {}, h('strong', {}, 'Soyez alerté immédiatement'), h('br'), 'si quelqu\'un disparaît près de chez vous.'),
        h('span', { class: 'promo-cta' }, 'Activer →')),
      grille, plus));
  charger();
}

function carte(a) {
  return h('a', { class: `card${a.resolu ? ' resolved' : ''}`, href: `#/avis/${a.id}` },
    h('div', { class: 'card-media' }, photoEl(a, 'card-img', true), badge(a)),
    h('div', { class: 'card-body' },
      h('span', { class: 'kicker' }, TYPES[a.type]),
      marqueOfficielle(a) && h('span', { class: 'official' }, marqueOfficielle(a)),
      h('h2', { class: 'card-title' }, a.titre),
      h('p', { class: 'meta' }, `📍 ${a.ville}${a.lieu ? ' · ' + a.lieu : ''}`),
      h('p', { class: 'meta' }, `📅 ${dateFr(a.date_evenement)}`)));
}

// ---------- Vue : détail ----------
async function vueDetail(id) {
  $main.replaceChildren(h('div', { class: 'container narrow' }, h('div', { class: 'card skeleton tall' })));
  let a;
  try { a = await api(`/api/avis/${id}`); } catch (e) {
    $main.replaceChildren(h('div', { class: 'container narrow empty' },
      h('h1', {}, 'Avis introuvable'), h('p', {}, 'Il a peut-être été supprimé ou masqué.'),
      h('a', { href: '#/', class: 'btn btn-primary' }, 'Retour aux avis')));
    return;
  }
  setTitle(a.titre);
  const token = mesAvis.get(a.id);
  const lien = lienAvis(a.id);
  const texteParta = `${statutLabel(a).toUpperCase()} — ${a.titre} (${a.ville}). Contact : ${a.contact_tel}`;

  async function partager() {
    if (navigator.share) {
      try { await navigator.share({ title: a.titre, text: texteParta, url: lien }); } catch { /* annulé */ }
    } else {
      await navigator.clipboard.writeText(`${texteParta}\n${lien}`);
      toast('Lien copié.');
    }
  }

  async function signaler() {
    if (!confirm('Signaler cet avis comme faux, abusif ou dangereux ?')) return;
    try { await api(`/api/avis/${a.id}/signaler`, { method: 'POST' }); toast('Merci, signalement envoyé.'); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function basculerResolu() {
    try {
      await api(`/api/avis/${a.id}/resolu`, { method: 'POST', headers: { 'X-Token': token }, body: JSON.stringify({ resolu: !a.resolu }) });
      toast(a.resolu ? 'Avis réactivé.' : 'Bonne nouvelle ! Avis marqué comme résolu.', 'success');
      vueDetail(a.id);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function supprimer() {
    if (!confirm('Supprimer définitivement cet avis ?')) return;
    try {
      await api(`/api/avis/${a.id}`, { method: 'DELETE', headers: { 'X-Token': token } });
      mesAvis.del(a.id);
      toast('Avis supprimé.');
      location.hash = '#/';
    } catch (e) { toast(e.message, 'error'); }
  }

  const wa = telDigits(a.contact_tel).replace(/^\+/, '');
  const infos = [
    ['Catégorie', TYPES[a.type]],
    a.age != null && ['Âge', `${a.age} ans`],
    ['Quartier / localité', a.ville],
    a.lieu && ['Lieu précis', a.lieu],
    [a.statut === 'perdu' ? 'Depuis le' : 'Trouvé le', dateFr(a.date_evenement)],
  ].filter(Boolean);

  $main.replaceChildren(h('article', { class: 'container narrow detail' },
    h('a', { href: '#/', class: 'back no-print' }, '← Tous les avis'),
    h('p', { class: `print-banner ${statutClass(a)}` }, a.resolu ? 'RETROUVÉ' : a.statut === 'perdu' ? 'AVIS DE RECHERCHE' : 'TROUVÉ'),
    h('div', { class: 'detail-media' }, photoEl(a, 'detail-img'), badge(a)),
    h('h1', { class: 'detail-title' }, a.titre),
    a.org_nom && h('p', { class: 'org-badge' }, `${ORGS[a.org_type][0]} Publié par ${a.org_nom} `, h('span', { class: 'check' }, '✓ officiel')),
    h('dl', { class: 'facts' }, infos.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('p', { class: 'description' }, a.description),
    a.suivis?.length > 0 && h('section', { class: 'timeline' },
      h('h2', {}, 'Suivi par les autorités'),
      h('ol', {}, a.suivis.map((s) => h('li', {},
        h('p', { class: 'tl-head' }, h('strong', {}, `${SUIVIS[s.action][0]} ${SUIVIS[s.action][1]}`),
          ` · ${ORGS[s.org_type][0]} ${s.org_nom} · ${dateFr(s.cree_le)}`),
        s.message && h('p', { class: 'tl-msg' }, s.message))))),
    h('section', { class: 'contact' },
      h('h2', {}, a.statut === 'perdu' ? 'Vous avez une information ?' : 'C\'est à vous ?'),
      h('p', { class: 'contact-line' }, `Contacter ${a.contact_nom} : `, h('strong', {}, a.contact_tel)),
      h('div', { class: 'actions no-print' },
        h('a', { class: 'btn btn-primary', href: `tel:${telDigits(a.contact_tel)}` }, '📞 Appeler'),
        wa.length >= 8 && h('a', { class: 'btn btn-whatsapp', href: `https://wa.me/${wa}?text=${encodeURIComponent(`Bonjour, au sujet de l'avis « ${a.titre} » : ${lien}`)}`, target: '_blank', rel: 'noopener' }, '💬 WhatsApp'))),
    h('p', { class: 'print-url' }, lien),
    h('div', { class: 'actions no-print' },
      h('button', { class: 'btn btn-ghost', onclick: partager }, '↗ Partager'),
      h('a', { class: 'btn btn-ghost', href: `https://wa.me/?text=${encodeURIComponent(`${texteParta}\n${lien}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp'),
      h('button', { class: 'btn btn-ghost', onclick: () => print() }, '🖨 Imprimer l\'affiche'),
      a.lat != null && h('a', { class: 'btn btn-ghost', href: `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}`, target: '_blank', rel: 'noopener' }, '🗺 Voir sur la carte')),
    token && h('section', { class: 'owner no-print' },
      h('h2', {}, 'Gérer mon avis'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-success', onclick: basculerResolu }, a.resolu ? 'Réactiver l\'avis' : (a.statut === 'perdu' ? '✓ Marquer comme retrouvé' : '✓ Marquer comme rendu')),
        h('button', { class: 'btn btn-danger', onclick: supprimer }, 'Supprimer'))),
    h('p', { class: 'published no-print' }, `Publié le ${dateFr(a.cree_le)} · `,
      h('button', { class: 'link', onclick: signaler }, 'Signaler un abus'))));
}

// ---------- Vue : formulaire ----------
// Le passage par canvas supprime les métadonnées EXIF (dont la position GPS).
function versJpeg(bmp, max, qualite) {
  const ratio = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = Object.assign(document.createElement('canvas'), {
    width: Math.round(bmp.width * ratio), height: Math.round(bmp.height * ratio),
  });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // fond blanc pour les images transparentes (PNG)
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', qualite);
}

async function compresserPhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    return { photo: versJpeg(bmp, 1200, 0.82), miniature: versJpeg(bmp, 480, 0.75) };
  } finally {
    bmp.close();
  }
}

function champ(label, input, aide) {
  const id = input.id || (input.id = 'f-' + input.name);
  return h('div', { class: 'field' },
    h('label', { for: id }, label, input.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    input,
    aide && h('small', { class: 'help' }, aide));
}

function segmente(legend, name, options, checked) {
  return h('fieldset', { class: 'field segmented' },
    h('legend', { class: 'label' }, legend),
    options.map(([val, txt]) => h('label', {},
      h('input', { type: 'radio', name, value: val, checked: val === checked, required: true }),
      h('span', {}, txt))));
}

function vueFormulaire() {
  setTitle('Publier un avis');
  let photoData = null;
  const today = new Date().toISOString().slice(0, 10);
  const loc = champLocalite('ville', 'Quartier / localité');

  const preview = h('div', { class: 'photo-preview', hidden: true });
  const age = champ('Âge', h('input', { name: 'age', type: 'number', min: 0, max: 130, inputmode: 'numeric' }));
  const avertissement = h('p', { class: 'notice' },
    '⚠️ Disparition d\'une personne : prévenez d\'abord la police ou la gendarmerie (',
    h('a', { href: 'tel:17' }, 'appeler le 17'), '). Cet avis complète leur action, il ne la remplace pas.');
  const bandeauOfficiel = h('p', { class: 'org-badge', hidden: true });

  const photoInput = h('input', {
    name: 'photo', type: 'file', accept: 'image/*',
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        photoData = await compresserPhoto(f);
        preview.replaceChildren(h('img', { src: photoData.miniature, alt: 'Aperçu de la photo' }),
          h('button', { type: 'button', class: 'btn btn-ghost small', onclick: () => { photoData = null; photoInput.value = ''; preview.hidden = true; } }, 'Retirer'));
        preview.hidden = false;
      } catch { toast('Image illisible. Essayez une autre photo.', 'error'); photoInput.value = ''; }
    },
  });

  const form = h('form', { class: 'form', novalidate: true },
    segmente('Catégorie', 'type', [['personne', '👤 Personne'], ['animal', '🐾 Animal'], ['objet', '📦 Objet']], 'personne'),
    segmente('Situation', 'statut', [['perdu', 'Perdu / disparu'], ['trouve', 'Trouvé']], 'perdu'),
    avertissement,
    champ('Titre de l\'avis', h('input', { name: 'titre', required: true, minlength: 2, maxlength: 120, placeholder: 'Ex. : Awa Diop, 8 ans — ou — Sac noir avec papiers' })),
    age,
    champ('Description', h('textarea', { name: 'description', required: true, minlength: 10, maxlength: 3000, rows: 5,
      placeholder: 'Signes distinctifs, vêtements portés, couleur, marque, circonstances…' })),
    h('div', { class: 'row' },
      champ('Date', h('input', { name: 'date_evenement', type: 'date', required: true, max: today, value: today })),
      loc.el),
    champ('Lieu précis', h('input', { name: 'lieu', maxlength: 160, placeholder: 'Rue, école, marché, repère…' })),
    champ('Photo', photoInput, 'Une photo récente et nette augmente fortement les chances.'),
    preview,
    h('div', { class: 'row' },
      champ('Votre nom', h('input', { name: 'contact_nom', required: true, minlength: 2, maxlength: 80, autocomplete: 'name' })),
      champ('Téléphone', h('input', { name: 'contact_tel', type: 'tel', required: true, pattern: '\\+?[\\d\\s.\\-]{6,20}', autocomplete: 'tel', placeholder: '+221 77 000 00 00' }),
        'Indicatif pays conseillé pour WhatsApp.')),
    h('label', { class: 'consent' },
      h('input', { type: 'checkbox', name: 'consent', required: true }),
      h('span', {}, 'Je certifie que les informations sont exactes et que j\'ai le droit de publier cette photo. Mon téléphone sera visible publiquement.')),
    h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Publier l\'avis'));

  form.addEventListener('change', (e) => {
    if (e.target.name === 'type' || e.target.name === 'statut') majChamps();
  });
  function majChamps() {
    const estPersonne = form.type.value === 'personne';
    age.hidden = form.type.value === 'objet';
    avertissement.hidden = !(estPersonne && form.statut.value === 'perdu');
  }
  majChamps();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    if (!form.checkValidity()) {
      const bad = [...form.elements].filter((el) => !el.checkValidity());
      bad.forEach((el) => el.setAttribute('aria-invalid', 'true'));
      bad[0].focus();
      toast('Vérifiez les champs en rouge.', 'error');
      return;
    }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Publication…';
    const data = Object.fromEntries(new FormData(form));
    delete data.consent;
    delete data.photo; // le fichier brut n'est jamais envoyé : seule la version compressée part
    delete data.miniature;
    if (form.type.value === 'objet') data.age = '';
    Object.assign(data, photoData || {});
    const { lat, lng } = loc.valeur();
    Object.assign(data, { lat, lng });
    try {
      const { id, token, alertes } = await api('/api/avis', { method: 'POST', body: JSON.stringify(data) });
      mesAvis.set(id, token);
      vueConfirmation(id, token, alertes, data.ville);
    } catch (err) {
      (err.data?.champs || []).map((n) => (n === 'position' ? 'ville' : n))
        .forEach((n) => form.elements[n]?.setAttribute('aria-invalid', 'true'));
      toast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Publier l\'avis';
    }
  });

  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, 'Publier un avis'),
    h('p', { class: 'lead' }, 'Gratuit, sans inscription. Les champs marqués * sont obligatoires.'),
    bandeauOfficiel,
    form));
  // Organisation connectée : l'avis porte son badge officiel et ses coordonnées.
  api('/api/pro/moi').then((o) => {
    if (!o) return;
    bandeauOfficiel.replaceChildren(`${ORGS[o.type][0]} Publié au nom de ${o.nom} `, h('span', { class: 'check' }, '✓ officiel'));
    bandeauOfficiel.hidden = false;
    if (!form.contact_nom.value) form.contact_nom.value = o.nom.slice(0, 80);
    if (!form.contact_tel.value) form.contact_tel.value = o.telephone;
  }).catch(() => {});
}

function vueConfirmation(id, token, alertes = 0, zone = '') {
  const gestion = `${location.origin}/#/gerer/${id}/${token}`;
  $main.replaceChildren(h('div', { class: 'container narrow confirm' },
    h('div', { class: 'confirm-icon', 'aria-hidden': 'true' }, '✓'),
    h('h1', {}, 'Avis publié'),
    h('p', { class: `alert-sent ${alertes ? 'ok' : ''}` }, alertes
      ? `🔔 Alerte envoyée à ${alertes} personne${alertes > 1 ? 's' : ''} autour de ${zone}.`
      : '🔔 Personne n\'est encore abonné aux alertes de cette zone.'),
    h('p', { class: 'lead' }, 'Partagez-le maintenant sur WhatsApp : chaque partage compte.'),
    h('div', { class: 'actions center' },
      h('a', { class: 'btn btn-primary', href: `#/avis/${id}` }, 'Voir l\'avis'),
      h('a', { class: 'btn btn-whatsapp', href: `https://wa.me/?text=${encodeURIComponent(`Aidez-nous à partager cet avis 🙏\n${lienAvis(id)}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp')),
    h('div', { class: 'secret' },
      h('h2', {}, '🔑 Votre lien de gestion'),
      h('p', {}, 'Gardez-le précieusement : il permet de marquer l\'avis comme résolu ou de le supprimer depuis un autre appareil. Ne le partagez pas.'),
      h('input', { class: 'secret-input', readonly: true, value: gestion, 'aria-label': 'Lien de gestion', onfocus: (e) => e.target.select() }),
      h('button', { class: 'btn btn-ghost', onclick: async () => { await navigator.clipboard.writeText(gestion); toast('Lien de gestion copié.'); } }, 'Copier le lien'))));
  focusMain();
}

// ---------- Vue : mes avis ----------
async function vueMesAvis() {
  setTitle('Mes avis');
  const ids = Object.keys(mesAvis.all());
  const grille = h('div', { class: 'grid' });
  $main.replaceChildren(h('div', { class: 'container' },
    h('h1', {}, 'Mes avis'),
    h('p', { class: 'lead' }, 'Avis publiés depuis cet appareil.'),
    grille));
  if (!ids.length) {
    grille.append(h('div', { class: 'empty' }, h('p', {}, 'Vous n\'avez encore publié aucun avis.'),
      h('a', { href: '#/nouveau', class: 'btn btn-primary' }, 'Publier un avis')));
    return;
  }
  const res = await Promise.allSettled(ids.map((id) => api(`/api/avis/${id}`)));
  res.forEach((r, i) => { if (r.status === 'fulfilled') grille.append(carte(r.value)); else if (r.reason?.message === 'Avis introuvable.') mesAvis.del(ids[i]); });
}

// ---------- Vue : alertes de zone ----------
const b64urlVersOctets = (b64) => Uint8Array.from(
  atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function abonnementActuel() {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function vueAlertes() {
  setTitle('Alertes de mon quartier');
  const supporte = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const iphone = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const installe = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const zones = h('div', { class: 'zones', 'aria-live': 'polite' });
  const page = h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, '🔔 Alertes de mon quartier'),
    h('p', { class: 'lead' }, 'Recevez une notification dès qu\'un enfant, une personne, un animal ou un objet est signalé près de chez vous. Gratuit, sans inscription.'));
  $main.replaceChildren(page);

  if (!supporte) {
    page.append(h('p', { class: 'notice' }, iphone
      ? '📱 Sur iPhone : touchez Partager ⬆️ puis « Sur l\'écran d\'accueil ». Ouvrez ensuite l\'application depuis l\'écran d\'accueil et revenez sur cette page.'
      : 'Votre navigateur ne gère pas les notifications. Utilisez Chrome, Firefox ou Edge à jour.'));
    return;
  }
  if (iphone && !installe) page.append(h('p', { class: 'notice' }, '📱 Sur iPhone, installez d\'abord l\'application : Partager ⬆️ → « Sur l\'écran d\'accueil ».'));

  async function afficherZones() {
    const sub = await abonnementActuel();
    const liste = sub ? await api('/api/alertes/mes-zones', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => []) : [];
    if (liste.length) localStorage.setItem('alertes', '1'); else localStorage.removeItem('alertes');
    zones.replaceChildren(...(liste.length ? [h('h2', {}, 'Mes zones surveillées')] : []), ...liste.map((z) => h('div', { class: 'zone-row' },
      h('div', {}, h('strong', {}, z.zone), h('p', { class: 'meta' },
        `Rayon ${z.rayon_km} km · ${z.types.split(',').map((t) => TYPES[t]).join(', ')}`)),
      h('button', {
        class: 'btn btn-ghost small', 'aria-label': `Arrêter les alertes pour ${z.zone}`,
        onclick: async () => {
          try {
            await api('/api/alertes/supprimer', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint, id: z.id }) });
            toast('Zone retirée.');
            afficherZones();
          } catch (e) { toast(e.message, 'error'); }
        },
      }, 'Retirer'))));
  }

  const loc = champLocalite('zone', 'Mon quartier ou ma ville');
  const rayon = h('select', { name: 'rayon', id: 'f-rayon' }, RAYONS.map(([v, t]) => h('option', { value: v, selected: v === 3 }, t)));
  const types = h('fieldset', { class: 'field checks' }, h('legend', { class: 'label' }, 'Me prévenir pour'),
    [['personne', 'Personnes disparues', true], ['animal', 'Animaux', false], ['objet', 'Objets', false]].map(([v, t, c]) =>
      h('label', {}, h('input', { type: 'checkbox', name: 'types', value: v, checked: c }), t)));
  const bouton = h('button', { class: 'btn btn-primary block', type: 'submit' }, '🔔 Activer les alertes');

  const form = h('form', { class: 'form', novalidate: true }, loc.el, champ('Rayon', rayon), types, bouton,
    h('p', { class: 'help' }, 'Votre position n\'est jamais publiée. Elle est arrondie à 100 m et sert uniquement à choisir les alertes.'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const zone = loc.valeur();
    const choix = [...form.querySelectorAll('[name=types]:checked')].map((c) => c.value);
    if (!zone) { form.zone.setAttribute('aria-invalid', 'true'); form.zone.focus(); return toast('Choisissez votre quartier.', 'error'); }
    if (!choix.length) return toast('Cochez au moins une catégorie.', 'error');
    if (Notification.permission === 'denied') return toast('Notifications bloquées : autorisez-les dans les réglages du navigateur.', 'error');
    bouton.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Autorisez les notifications pour recevoir les alertes.');
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const { cle } = await api('/api/alertes/cle');
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlVersOctets(cle) });
      }
      await api('/api/alertes', { method: 'POST', body: JSON.stringify({
        abonnement: sub.toJSON(), lat: zone.lat, lng: zone.lng, rayon: Number(rayon.value), types: choix, zone: zone.label,
      }) });
      toast(`Alertes activées : ${zone.label}`, 'success');
      afficherZones();
    } catch (err) {
      toast(err.message || 'Activation impossible.', 'error');
    } finally {
      bouton.disabled = false;
    }
  });

  page.append(zones, form);
  afficherZones();
}

// ---------- Vue : modération ----------
async function vueAdmin() {
  setTitle('Administration');
  const cle = sessionStorage.getItem('admin');
  const page = h('div', { class: 'container narrow' }, h('h1', {}, 'Administration'));
  $main.replaceChildren(page);

  if (!cle) {
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Clé admin', placeholder: 'Clé admin' });
    page.append(h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); sessionStorage.setItem('admin', input.value); vueAdmin(); } },
      input, h('button', { class: 'btn btn-primary' }, 'Entrer')));
    return;
  }
  const opts = (method, body) => ({ method, headers: { 'X-Admin': cle }, body: body && JSON.stringify(body) });
  const action = (fn) => async (...args) => { try { await fn(...args); } catch (e) { toast(e.message, 'error'); } };
  let avis;
  try { avis = await api('/api/admin/signales', opts('GET')); } catch (e) {
    sessionStorage.removeItem('admin');
    toast(e.message, 'error');
    return vueAdmin();
  }

  // Avis signalés ou masqués par une autorité
  page.append(h('h2', {}, 'Avis signalés ou masqués'),
    h('p', { class: 'help' }, '« Valider » rétablit l\'avis et le protège contre les faux signalements.'),
    h('div', { class: 'admin-list' }, avis.length ? avis.map((a) => h('div', { class: 'admin-row' },
      photoEl(a, 'admin-img', true),
      h('div', { class: 'admin-info' },
        a.masque ? h('strong', {}, a.titre) : h('a', { href: `#/avis/${a.id}` }, a.titre),
        h('p', { class: 'meta' }, `${a.masque ? '🚫 Masqué par une autorité · ' : ''}${a.signalements} signalement(s) · ${a.ville} · ${a.contact_tel}`)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-success small', onclick: action(async () => { await api(`/api/admin/avis/${a.id}/valider`, opts('POST')); toast('Avis rétabli.', 'success'); vueAdmin(); }) }, 'Valider'),
        h('button', { class: 'btn btn-danger small', onclick: action(async () => {
          if (!confirm('Supprimer définitivement cet avis ?')) return;
          await api(`/api/admin/avis/${a.id}`, opts('DELETE')); toast('Avis supprimé.'); vueAdmin();
        }) }, 'Supprimer')))) : h('p', { class: 'empty' }, 'Aucun avis signalé. 🎉')));

  // Organisations partenaires
  const acces = h('div', { 'aria-live': 'polite' });
  function montrerAcces(identifiant, motdepasse) {
    const texte = `Plateforme Avis de recherche — accès autorités\n${location.origin}/#/pro\nIdentifiant : ${identifiant}\nMot de passe : ${motdepasse}`;
    acces.replaceChildren(h('div', { class: 'secret' },
      h('h2', {}, '🔑 Accès à transmettre'),
      h('p', {}, 'Remettez ces accès en main propre ou par appel. Le mot de passe ne sera plus jamais affiché.'),
      h('pre', { class: 'credentials' }, texte),
      h('button', { class: 'btn btn-ghost', onclick: async () => { await navigator.clipboard.writeText(texte); toast('Accès copiés.'); } }, 'Copier')));
    acces.scrollIntoView({ behavior: 'smooth' });
  }
  const orgs = h('div', { class: 'zones' });
  async function chargerOrgs() {
    const liste = await api('/api/admin/organisations', opts('GET'));
    orgs.replaceChildren(...(liste.length ? liste.map((o) => h('div', { class: `zone-row${o.actif ? '' : ' inactive'}` },
      h('div', {}, h('strong', {}, `${ORGS[o.type][0]} ${o.nom}`),
        h('p', { class: 'meta' }, `${o.identifiant} · ${o.zone}${o.rayon_km ? ` (${o.rayon_km} km)` : ''} · ${o.telephone}${o.actif ? '' : ' · DÉSACTIVÉE'}`)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost small', onclick: action(async () => {
          if (!confirm(`Générer un nouveau mot de passe pour ${o.nom} ? L'ancien ne marchera plus.`)) return;
          const r = await api(`/api/admin/organisations/${o.id}`, opts('POST', { reinitialiser: true }));
          montrerAcces(o.identifiant, r.motdepasse);
        }) }, 'Nouveau mot de passe'),
        h('button', { class: `btn ${o.actif ? 'btn-danger' : 'btn-success'} small`, onclick: action(async () => {
          await api(`/api/admin/organisations/${o.id}`, opts('POST', { actif: !o.actif }));
          chargerOrgs();
        }) }, o.actif ? 'Désactiver' : 'Réactiver')))) : [h('p', { class: 'help' }, 'Aucune organisation pour l\'instant.')]));
  }

  const loc = champLocalite('zone_org', 'Zone de compétence (centre)');
  const rayon = h('select', { id: 'f-rayon_org' },
    [['', 'National — tout le Sénégal'], ...[5, 10, 25, 50, 100].map((v) => [String(v), `${v} km autour du centre`])]
      .map(([v, t]) => h('option', { value: v, selected: v === '10' }, t)));
  const majZone = () => { loc.el.hidden = rayon.value === ''; };
  rayon.addEventListener('change', majZone);
  const form = h('form', { class: 'form', novalidate: true },
    champ('Nom de l\'organisation', h('input', { name: 'nom', required: true, maxlength: 120, placeholder: 'Ex. : Commissariat de Médina' })),
    champ('Type', h('select', { name: 'type', id: 'f-type' }, Object.entries(ORGS).map(([v, [i, t]]) => h('option', { value: v }, `${i} ${t}`)))),
    h('div', { class: 'row' },
      champ('Téléphone public', h('input', { name: 'telephone', type: 'tel', required: true, placeholder: '33 800 00 00' })),
      champ('Identifiant de connexion', h('input', { name: 'identifiant', required: true, pattern: '[a-z0-9._\\-]{3,40}', placeholder: 'police.medina', autocapitalize: 'none' }),
        'Minuscules, chiffres, point, tiret.')),
    champ('Compétence', rayon),
    loc.el,
    h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Créer l\'accès'));
  majZone();
  form.addEventListener('submit', action(async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const z = loc.valeur();
    if (rayon.value && (!z || !form.zone_org.value.trim())) { form.zone_org.focus(); throw new Error('Choisissez la zone de compétence.'); }
    const r = await api('/api/admin/organisations', opts('POST', {
      nom: d.nom, type: d.type, telephone: d.telephone, identifiant: d.identifiant,
      rayon: rayon.value || null, zone: z?.label, lat: z?.lat, lng: z?.lng,
    }));
    form.reset(); majZone();
    montrerAcces(r.identifiant, r.motdepasse);
    chargerOrgs();
  }));

  page.append(h('h2', { class: 'section-title' }, 'Autorités et partenaires'),
    h('p', { class: 'help' }, 'Police, Gendarmerie, hôpitaux, protection de l\'enfance, associations. Vérifiez l\'identité de l\'organisation avant de créer un accès.'),
    orgs, h('h2', { class: 'section-title' }, 'Nouvel accès'), form, acces);
  chargerOrgs().catch((e) => toast(e.message, 'error'));
}

// ---------- Vue : urgences et partenaires ----------
async function vuePartenaires() {
  setTitle('Urgences et partenaires');
  const liste = h('div', { class: 'zones' }, h('div', { class: 'card skeleton' }));
  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('h1', {}, 'Urgences et partenaires'),
    h('p', { class: 'lead' }, 'En cas de disparition, appelez immédiatement les secours. Les organisations ci-dessous suivent les avis de la plateforme.'),
    h('div', { class: 'urgences' }, URGENCES.map(([num, nom, ico]) => h('a', { class: 'urgence', href: `tel:${num}` },
      h('span', { class: 'urgence-ico', 'aria-hidden': 'true' }, ico), h('strong', {}, num), h('span', {}, nom)))),
    h('h2', { class: 'section-title' }, 'Organisations partenaires'),
    liste,
    h('p', { class: 'help' }, 'Vous représentez la Police, la Gendarmerie, un hôpital, un service de protection de l\'enfance ou une association ? ',
      h('a', { href: '#/pro' }, 'Accédez à l\'espace autorités'), '.')));
  try {
    const orgs = await api('/api/partenaires');
    liste.replaceChildren(...(orgs.length ? orgs.map((o) => h('div', { class: 'zone-row' },
      h('div', { class: 'partner' }, h('span', { class: 'partner-ico', 'aria-hidden': 'true' }, ORGS[o.type][0]),
        h('div', {}, h('strong', {}, o.nom), h('p', { class: 'meta' }, `${ORGS[o.type][1]} · ${o.zone}`))),
      h('a', { class: 'btn btn-ghost small', href: `tel:${telDigits(o.telephone)}` }, `📞 ${o.telephone}`)))
      : [h('p', { class: 'help' }, 'Les premiers partenaires arrivent bientôt.')]));
  } catch {
    liste.replaceChildren(h('p', { class: 'help' }, 'Impossible de charger la liste.'));
  }
}

// ---------- Vue : espace autorités ----------
function vueProConnexion() {
  setTitle('Espace autorités');
  const id = h('input', { name: 'identifiant', id: 'f-identifiant', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const mdp = h('input', { name: 'motdepasse', id: 'f-motdepasse', type: 'password', required: true, autocomplete: 'current-password' });
  const btn = h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Se connecter');
  const form = h('form', { class: 'form' }, champ('Identifiant', id), champ('Mot de passe', mdp), btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      await api('/api/pro/connexion', { method: 'POST', body: JSON.stringify({ identifiant: id.value, motdepasse: mdp.value }) });
      vuePro();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('h1', {}, '🏛 Espace autorités'),
    h('p', { class: 'lead' }, 'Réservé à la Police nationale, la Gendarmerie nationale, aux hôpitaux, aux services de protection de l\'enfance et aux associations humanitaires partenaires.'),
    form,
    h('p', { class: 'help' }, 'Les accès sont délivrés par l\'équipe de la plateforme après vérification de l\'organisation.')));
}

async function vuePro() {
  let org;
  try { org = await api('/api/pro/moi'); } catch { /* hors ligne */ }
  if (!org) return vueProConnexion();
  setTitle('Espace autorités');
  const etat = { resolu: '0', type: '' };
  const stats = h('div', { class: 'stats' });
  const liste = h('div', { class: 'pro-list', 'aria-live': 'polite' });
  const tuile = (n, label, cls = '') => h('div', { class: `stat ${cls}` }, h('strong', {}, String(n)), h('span', {}, label));

  function ligne(a) {
    const action = h('select', { 'aria-label': `Action pour ${a.titre}` },
      Object.entries(SUIVIS).map(([v, [i, t]]) => h('option', { value: v }, `${i} ${t}`)));
    const message = h('input', { maxlength: 500, placeholder: 'Message public (motif obligatoire pour masquer)', 'aria-label': 'Message' });
    const form = h('form', { class: 'suivi-form' }, action, message, h('button', { class: 'btn btn-primary small' }, 'Enregistrer'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (action.value === 'masque' && !confirm('Masquer cet avis au public ? L\'administrateur sera informé.')) return;
      try {
        await api(`/api/pro/avis/${a.id}/suivi`, { method: 'POST', body: JSON.stringify({ action: action.value, message: message.value }) });
        toast('Suivi enregistré.', 'success');
        charger();
      } catch (err) { toast(err.message, 'error'); }
    });
    return h('article', { class: `pro-row${a.masque ? ' masked' : ''}` },
      photoEl(a, 'pro-img', true),
      h('div', { class: 'pro-info' },
        h('div', { class: 'pro-badges' }, badge(a), a.masque ? h('span', { class: 'badge muted' }, '🚫 Masqué') : null,
          marqueOfficielle(a) && h('span', { class: 'official' }, marqueOfficielle(a))),
        a.masque ? h('strong', { class: 'pro-title' }, a.titre) : h('a', { href: `#/avis/${a.id}`, class: 'pro-title' }, a.titre),
        h('p', { class: 'meta' }, `${TYPES[a.type]}${a.age != null ? ` · ${a.age} ans` : ''} · ${a.ville} · ${dateFr(a.date_evenement)}`),
        h('p', { class: 'meta' }, `Contact : ${a.contact_nom} · `, h('a', { href: `tel:${telDigits(a.contact_tel)}` }, a.contact_tel)),
        a.signalements > 0 && h('p', { class: 'meta warn' }, `⚠️ ${a.signalements} signalement(s) d'internautes`)),
      form);
  }

  async function charger() {
    liste.replaceChildren(h('div', { class: 'card skeleton' }));
    let avis;
    try { avis = await api(`/api/pro/avis?${new URLSearchParams(etat)}`); } catch (e) {
      if (e.message === 'Connexion requise.') return vueProConnexion();
      return liste.replaceChildren(h('p', { class: 'empty' }, e.message));
    }
    stats.replaceChildren(
      tuile(avis.length, etat.resolu === '1' ? 'Résolus' : 'Avis actifs'),
      tuile(avis.filter((a) => a.type === 'personne' && a.statut === 'perdu').length, 'Personnes disparues', 'alert'),
      tuile(avis.filter((a) => !a.nb_suivis).length, 'Sans suivi', 'warn'));
    liste.replaceChildren(...(avis.length ? avis.map(ligne) : [h('p', { class: 'empty' }, 'Aucun avis dans votre zone.')]));
  }

  const exporter = h('a', { class: 'btn btn-ghost', href: '/api/pro/avis.csv', download: '',
    onclick: (e) => { e.currentTarget.href = `/api/pro/avis.csv?${new URLSearchParams(etat)}`; } }, '⬇ Export tableur');

  $main.replaceChildren(h('div', { class: 'container' },
    h('div', { class: 'pro-head' },
      h('div', {},
        h('p', { class: 'kicker' }, `${ORGS[org.type][0]} ${ORGS[org.type][1]}`),
        h('h1', {}, org.nom),
        h('p', { class: 'meta' }, `Zone : ${org.zone}${org.rayon_km ? ` (${org.rayon_km} km)` : ''}`)),
      h('div', { class: 'actions' },
        h('a', { class: 'btn btn-primary', href: '#/nouveau' }, '＋ Avis officiel'),
        h('a', { class: 'btn btn-ghost', href: '#/alertes' }, '🔔 Alertes de ma zone'),
        exporter,
        h('button', { class: 'btn btn-ghost', onclick: async () => { await api('/api/pro/deconnexion', { method: 'POST' }).catch(() => {}); vueProConnexion(); } }, 'Déconnexion'))),
    stats,
    h('div', { class: 'filters' },
      groupeChips(etat, 'type', [['', 'Tout'], ['personne', 'Personnes'], ['animal', 'Animaux'], ['objet', 'Objets']], 'Catégorie', charger),
      groupeChips(etat, 'resolu', [['0', 'En cours'], ['1', 'Résolus']], 'État', charger)),
    liste));
  charger();
}

// ---------- Routeur ----------
function focusMain() { $toast.className = 'toast'; $main.focus({ preventScroll: true }); scrollTo(0, 0); }

function router() {
  const direct = /^\/avis\/(\d+)$/.exec(location.pathname);
  if (direct) { history.replaceState(null, '', `/#/avis/${direct[1]}`); return router(); }
  const [, route, id, token] = location.hash.split('/');
  if (route === 'gerer' && id && token) {
    mesAvis.set(id, token);
    history.replaceState(null, '', `/#/avis/${id}`);
    return router();
  }
  if (route === 'avis' && id) vueDetail(id);
  else if (route === 'nouveau') vueFormulaire();
  else if (route === 'mes-avis') vueMesAvis();
  else if (route === 'admin') vueAdmin();
  else if (route === 'alertes') vueAlertes();
  else if (route === 'pro') vuePro();
  else if (route === 'partenaires') vuePartenaires();
  else vueListe();
  focusMain();
}

addEventListener('hashchange', router);
router();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
