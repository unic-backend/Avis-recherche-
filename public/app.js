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

// En-têtes donnant accès aux données protégées : code de gestion (famille) ou clé admin.
function enTetesAcces(id) {
  const t = mesAvis.get(id);
  const cle = sessionStorage.getItem('admin');
  return { ...(t && { 'X-Token': t }), ...(cle && { 'X-Admin': cle }) };
}

const SEXES = { F: 'Fille / femme', M: 'Garçon / homme' };
const descPersonne = (a) => [SEXES[a.sexe], a.age != null && `${a.age} ans`, a.taille_cm && `${a.taille_cm} cm`, a.ville]
  .filter(Boolean).join(' · ');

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
        recherche,
        h('a', { class: 'hero-link', href: '#/photo' }, '📷 Rechercher un objet ou un animal par photo'))),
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
      a.prive ? h('span', { class: 'official prive' }, '🔒 Confidentiel') : marqueOfficielle(a) && h('span', { class: 'official' }, marqueOfficielle(a)),
      h('h2', { class: 'card-title' }, a.titre),
      h('p', { class: 'meta' }, `📍 ${a.ville}${a.lieu ? ' · ' + a.lieu : ''}`),
      h('p', { class: 'meta' }, `📅 ${dateFr(a.date_evenement)}`)));
}

// ---------- Vue : détail ----------
async function vueDetail(id) {
  $main.replaceChildren(h('div', { class: 'container narrow' }, h('div', { class: 'card skeleton tall' })));
  let a;
  try { a = await api(`/api/avis/${id}`, { headers: enTetesAcces(id) }); } catch (e) {
    $main.replaceChildren(h('div', { class: 'container narrow empty' },
      h('h1', {}, 'Avis introuvable'), h('p', {}, 'Il a été retiré : cas résolu, signalement confidentiel ou suppression.'),
      h('a', { href: '#/', class: 'btn btn-primary' }, 'Retour aux avis')));
    return;
  }
  setTitle(a.titre);
  const token = mesAvis.get(a.id);
  const lien = lienAvis(a.id);
  const texteParta = `${statutLabel(a).toUpperCase()} — ${a.titre} (${a.ville}).${a.contact_tel ? ` Contact : ${a.contact_tel}` : ''}`;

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

  const wa = a.contact_tel ? telDigits(a.contact_tel).replace(/^\+/, '') : '';
  const infos = [
    ['Catégorie', TYPES[a.type]],
    a.sexe && ['Sexe', SEXES[a.sexe]],
    a.age != null && ['Âge', `${a.age} ans`],
    a.taille_cm && ['Taille', `≈ ${a.taille_cm} cm`],
    a.vetements && ['Vêtements portés', a.vetements],
    ['Quartier / localité', a.ville],
    a.lieu && ['Lieu précis', a.lieu],
    [a.statut === 'perdu' ? 'Depuis le' : 'Trouvé le', dateFr(a.date_evenement)],
  ].filter(Boolean);

  // Contact sécurisé : le témoin écrit via la plateforme, sans voir le numéro de la famille.
  const temoForm = !a.prive && h('form', { class: 'temoignage no-print', novalidate: true },
    h('h3', {}, '✉️ Écrire via la plateforme'),
    champ('Votre message', h('textarea', { name: 'message', required: true, minlength: 5, maxlength: 1000, rows: 3,
      placeholder: a.statut === 'perdu' ? 'Où et quand l\'avez-vous vu(e) ? Tout détail compte.' : 'Pourquoi pensez-vous que c\'est à vous ?' })),
    champ('Votre téléphone (facultatif)', h('input', { name: 'contact', type: 'tel', pattern: '\\+?[\\d\\s.\\-]{6,20}', autocomplete: 'tel', placeholder: 'Pour être rappelé' })),
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Envoyer'),
    h('small', { class: 'help' }, 'Transmis uniquement à la famille et aux autorités partenaires.'));
  if (temoForm) temoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!temoForm.checkValidity()) return toast('Message trop court ou téléphone invalide.', 'error');
    const btn = temoForm.querySelector('button');
    btn.disabled = true;
    try {
      await api(`/api/avis/${a.id}/temoignages`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(temoForm))) });
      temoForm.reset();
      toast('Merci ! Message transmis.', 'success');
    } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
  });

  // Famille, admin ou autorité : témoignages reçus.
  const temoins = a.nb_temoignages != null && h('section', { class: 'temoins no-print', 'aria-live': 'polite' },
    h('h2', {}, `💬 Témoignages reçus (${a.nb_temoignages})`));
  if (temoins && a.nb_temoignages) {
    api(`/api/avis/${a.id}/temoignages`, { headers: enTetesAcces(a.id) }).then((liste) => temoins.append(
      h('ol', { class: 'temoins-liste' }, liste.map((t) => h('li', {},
        h('p', {}, t.message),
        h('p', { class: 'meta' }, dateFr(t.cree_le), t.contact ? [' · ', h('a', { href: `tel:${telDigits(t.contact)}` }, `📞 ${t.contact}`)] : ' · sans téléphone'))))))
      .catch((e) => temoins.append(h('p', { class: 'help' }, e.message)));
  } else if (temoins) temoins.append(h('p', { class: 'help' }, 'Aucun pour l\'instant. Vous serez prévenu si vous activez les notifications.'));

  const contact = a.contact_tel
    ? [h('p', { class: 'contact-line' }, `Contacter ${a.contact_nom} : `, h('strong', {}, a.contact_tel)),
      h('div', { class: 'actions no-print' },
        h('a', { class: 'btn btn-primary', href: `tel:${telDigits(a.contact_tel)}` }, '📞 Appeler'),
        wa.length >= 8 && h('a', { class: 'btn btn-whatsapp', href: `https://wa.me/${wa}?text=${encodeURIComponent(`Bonjour, au sujet de l'avis « ${a.titre} » : ${lien}`)}`, target: '_blank', rel: 'noopener' }, '💬 WhatsApp'))]
    : [h('p', { class: 'contact-line' }, '🔒 Contact protégé : le numéro de la famille n\'est pas public.')];

  $main.replaceChildren(h('article', { class: 'container narrow detail' },
    h('a', { href: '#/', class: 'back no-print' }, '← Tous les avis'),
    !!a.prive && h('p', { class: 'notice prive' }, a.statut === 'trouve'
      ? '🔒 Signalement confidentiel : il n\'est pas publié. Seuls le déclarant et les autorités partenaires y ont accès.'
      : '🔒 Cas résolu : l\'avis n\'est plus public afin de protéger la personne.'),
    !a.prive && h('p', { class: `print-banner ${statutClass(a)}` }, a.resolu ? 'RETROUVÉ' : a.statut === 'perdu' ? 'AVIS DE RECHERCHE' : 'TROUVÉ'),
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
      h('h2', {}, a.prive ? 'Déclarant' : a.statut === 'perdu' ? 'Vous avez une information ?' : 'C\'est à vous ?'),
      contact, temoForm),
    temoins,
    !a.prive && h('p', { class: 'print-url' }, lien),
    !a.prive && h('div', { class: 'actions no-print' },
      h('button', { class: 'btn btn-ghost', onclick: partager }, '↗ Partager'),
      h('a', { class: 'btn btn-ghost', href: `https://wa.me/?text=${encodeURIComponent(`${texteParta}\n${lien}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp'),
      h('button', { class: 'btn btn-ghost', onclick: () => print() }, '🖨 Imprimer l\'affiche'),
      a.lat != null && h('a', { class: 'btn btn-ghost', href: `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}`, target: '_blank', rel: 'noopener' }, '🗺 Voir sur la carte')),
    token && h('section', { class: 'owner no-print' },
      h('h2', {}, 'Gérer mon avis'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-success', onclick: basculerResolu }, a.resolu ? 'Réactiver l\'avis' : (a.statut === 'perdu' ? '✓ Marquer comme retrouvé' : '✓ Marquer comme rendu')),
        boutonSuivre(a.id, token),
        h('button', { class: 'btn btn-danger', onclick: supprimer }, 'Supprimer'))),
    h('p', { class: 'published no-print' }, `Publié le ${dateFr(a.cree_le)}`,
      !a.prive && [' · ', h('button', { class: 'link', onclick: signaler }, 'Signaler un abus')])));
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
  const titreLabel = document.createTextNode('Nom et prénom');
  const titre = h('input', { name: 'titre', required: true, minlength: 2, maxlength: 120 });
  const blocPersonne = h('div', { class: 'bloc-personne' },
    segmente('Sexe', 'sexe', [['F', 'Fille / femme'], ['M', 'Garçon / homme'], ['', 'Je ne sais pas']], ''),
    champ('Taille approximative (cm)', h('input', { name: 'taille_cm', type: 'number', min: 30, max: 230, inputmode: 'numeric', placeholder: 'Ex. : 120' })),
    champ('Vêtements portés', h('textarea', { name: 'vetements', maxlength: 500, rows: 2, placeholder: 'Ex. : t-shirt jaune, short bleu, sandales' })));
  const contactPublic = h('label', { class: 'consent' },
    h('input', { type: 'checkbox', name: 'contact_public', checked: true }),
    h('span', {}, 'Afficher mon téléphone publiquement. Décoché, les témoins vous écrivent via la plateforme.'));
  const confidentiel = h('p', { class: 'notice prive' },
    '🔒 Personne trouvée : ce signalement ne sera pas publié. Il est transmis aux autorités partenaires, qui le comparent aux avis de disparition et préviennent la famille.');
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
    confidentiel,
    champ(titreLabel, titre),
    age,
    blocPersonne,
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
    contactPublic,
    h('label', { class: 'consent' },
      h('input', { type: 'checkbox', name: 'consent', required: true }),
      h('span', {}, 'Je certifie que les informations sont exactes et que j\'ai le droit de partager cette photo.')),
    h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Publier l\'avis'));

  form.addEventListener('change', (e) => {
    if (e.target.name === 'type' || e.target.name === 'statut') majChamps();
  });
  const TITRES = {
    personne: ['Nom et prénom', 'Ex. : Awa Diop'],
    animal: ['Nom ou description de l\'animal', 'Ex. : Chat roux « Minou »'],
    objet: ['Objet', 'Ex. : Sac noir avec papiers'],
  };
  const bouton = () => form.querySelector('[type=submit]');
  const estPrive = () => form.type.value === 'personne' && form.statut.value === 'trouve';
  function majChamps() {
    const estPersonne = form.type.value === 'personne';
    age.hidden = form.type.value === 'objet';
    blocPersonne.hidden = !estPersonne;
    [titreLabel.data, titre.placeholder] = estPersonne && form.statut.value === 'trouve'
      ? ['Nom et prénom (si connus)', 'Ex. : inconnu, environ 6 ans'] : TITRES[form.type.value];
    avertissement.hidden = !(estPersonne && form.statut.value === 'perdu');
    confidentiel.hidden = !estPrive();
    contactPublic.hidden = estPrive();
    bouton().textContent = estPrive() ? '🔒 Transmettre aux autorités' : 'Publier l\'avis';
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
    const btn = bouton();
    btn.disabled = true;
    btn.textContent = 'Envoi…';
    const data = Object.fromEntries(new FormData(form));
    delete data.consent;
    delete data.photo; // le fichier brut n'est jamais envoyé : seule la version compressée part
    delete data.miniature;
    data.contact_public = form.contact_public.checked;
    if (form.type.value === 'objet') data.age = '';
    if (form.type.value !== 'personne') { delete data.sexe; delete data.taille_cm; delete data.vetements; }
    Object.assign(data, photoData || {});
    const { lat, lng } = loc.valeur();
    Object.assign(data, { lat, lng });
    try {
      const r = await api('/api/avis', { method: 'POST', body: JSON.stringify(data) });
      mesAvis.set(r.id, r.token);
      vueConfirmation(r.id, r.token, r.alertes, data.ville, { prive: r.prive, type: data.type, statut: data.statut, miniature: photoData?.miniature });
    } catch (err) {
      (err.data?.champs || []).map((n) => (n === 'position' ? 'ville' : n))
        .forEach((n) => form.elements[n]?.setAttribute('aria-invalid', 'true'));
      toast(err.message, 'error');
      btn.disabled = false;
      majChamps();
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

function vueConfirmation(id, token, alertes = 0, zone = '', { prive = false, type, statut, miniature } = {}) {
  const gestion = `${location.origin}/#/gerer/${id}/${token}`;
  const similaires = h('section', { class: 'similaires', 'aria-live': 'polite' });
  // Objet ou animal avec photo : annonces visuellement proches dans l'autre sens (perdu ↔ trouvé).
  if (miniature && (type === 'objet' || type === 'animal')) {
    api('/api/recherche-photo', { method: 'POST', body: JSON.stringify({ photo: miniature, type, statut: statut === 'perdu' ? 'trouve' : 'perdu' }) })
      .then((liste) => liste.length && similaires.append(
        h('h2', {}, statut === 'perdu' ? '📷 Déjà signalés et qui ressemblent' : '📷 Avis de perte qui ressemblent'),
        h('div', { class: 'grid' }, liste.slice(0, 6).map(carteScore))))
      .catch(() => {});
  }
  $main.replaceChildren(h('div', { class: 'container narrow confirm' },
    h('div', { class: 'confirm-icon', 'aria-hidden': 'true' }, prive ? '🔒' : '✓'),
    h('h1', {}, prive ? 'Signalement transmis' : 'Avis publié'),
    prive
      ? h('p', { class: 'lead' }, 'Merci. Ce signalement n\'est pas public : les autorités partenaires le comparent aux avis de disparition et préviennent la famille. Si la personne est en danger, appelez le 17.')
      : [h('p', { class: `alert-sent ${alertes ? 'ok' : ''}` }, alertes
        ? `🔔 Alerte envoyée à ${alertes} personne${alertes > 1 ? 's' : ''} autour de ${zone}.`
        : '🔔 Personne n\'est encore abonné aux alertes de cette zone.'),
      h('p', { class: 'lead' }, 'Partagez-le maintenant sur WhatsApp : chaque partage compte.')],
    h('div', { class: 'actions center' },
      h('a', { class: 'btn btn-primary', href: `#/avis/${id}` }, prive ? 'Voir mon signalement' : 'Voir l\'avis'),
      prive
        ? h('a', { class: 'btn btn-ghost', href: 'tel:17' }, '📞 Appeler le 17')
        : h('a', { class: 'btn btn-whatsapp', href: `https://wa.me/?text=${encodeURIComponent(`Aidez-nous à partager cet avis 🙏\n${lienAvis(id)}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp')),
    h('div', { class: 'suivre' },
      h('p', {}, 'Soyez prévenu dès qu\'un témoignage, une autorité ou une correspondance concerne votre avis.'),
      boutonSuivre(id, token)),
    similaires,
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
  const res = await Promise.allSettled(ids.map((id) => api(`/api/avis/${id}`, { headers: enTetesAcces(id) })));
  res.forEach((r, i) => { if (r.status === 'fulfilled') grille.append(carte(r.value)); else if (r.reason?.message === 'Avis introuvable.') mesAvis.del(ids[i]); });
}

// ---------- Vue : recherche par photo ----------
function carteScore(a) {
  const c = carte(a);
  c.querySelector('.card-media').append(h('span', { class: 'score' }, `${a.score} % similaire`));
  return c;
}

function vuePhoto() {
  setTitle('Recherche par photo');
  const etat = { type: 'objet', statut: 'trouve' };
  let miniature = null;
  const resultats = h('div', { class: 'grid', 'aria-live': 'polite' });
  const apercu = h('div', { class: 'photo-preview', hidden: true });

  async function chercher() {
    if (!miniature) return;
    resultats.replaceChildren(...Array.from({ length: 3 }, () => h('div', { class: 'card skeleton' })));
    try {
      const liste = await api('/api/recherche-photo', { method: 'POST', body: JSON.stringify({ photo: miniature, ...etat }) });
      resultats.replaceChildren(...(liste.length ? liste.map(carteScore) : [h('div', { class: 'empty' },
        h('p', {}, 'Aucune annonce ressemblante pour l\'instant.'),
        h('p', { class: 'help' }, 'Publiez un avis avec cette photo et activez les notifications : vous serez prévenu si un objet ressemblant est signalé.'),
        h('a', { class: 'btn btn-primary', href: '#/nouveau' }, 'Publier un avis'))]));
    } catch (e) { resultats.replaceChildren(h('p', { class: 'empty' }, e.message)); }
  }

  const input = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      ({ miniature } = await compresserPhoto(f));
      apercu.replaceChildren(h('img', { src: miniature, alt: 'Photo recherchée' }));
      apercu.hidden = false;
      chercher();
    } catch { toast('Image illisible. Essayez une autre photo.', 'error'); }
    input.value = '';
  } });

  $main.replaceChildren(h('div', { class: 'container' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, '📷 Recherche par photo'),
    h('p', { class: 'lead' }, 'Photographiez un objet ou un animal : la plateforme trouve les annonces qui lui ressemblent.'),
    h('div', { class: 'filters' },
      groupeChips(etat, 'type', [['objet', '📦 Objets'], ['animal', '🐾 Animaux']], 'Catégorie', chercher),
      groupeChips(etat, 'statut', [['trouve', 'Parmi les trouvés'], ['perdu', 'Parmi les perdus']], 'Chercher', chercher)),
    h('div', { class: 'photo-search' },
      h('label', { class: 'btn btn-primary photo-pick' }, '📷 Prendre ou choisir une photo', input),
      apercu),
    h('p', { class: 'help' }, 'La photo n\'est pas enregistrée : elle sert uniquement à la comparaison.'),
    resultats));
}

// ---------- Rapprochements (autorités et admin) ----------
function blocRapprochements(url, headers = {}, apres = null) {
  const el = h('div', { class: 'rapprochements', 'aria-live': 'polite' }, h('div', { class: 'card skeleton' }));
  async function charger() {
    const liste = await api(url, { headers });
    el.replaceChildren(...(liste.length ? liste.map((t) => h('article', { class: 'rappro' },
      h('div', { class: 'rappro-trouve' },
        photoEl(t, 'pro-img', true),
        h('div', {},
          h('p', { class: 'kicker' }, `🔒 Personne trouvée · ${dateFr(t.date_evenement)}`),
          h('a', { href: `#/avis/${t.id}`, class: 'pro-title' }, t.titre),
          h('p', { class: 'meta' }, descPersonne(t)),
          h('p', { class: 'meta' }, `Signalée par ${t.contact_nom} · `, h('a', { href: `tel:${telDigits(t.contact_tel)}` }, t.contact_tel)))),
      t.candidats.length
        ? h('ol', { class: 'candidats', 'aria-label': 'Disparitions compatibles' }, t.candidats.map((p) => h('li', {},
          photoEl(p, 'cand-img', true),
          h('div', {},
            h('a', { href: `#/avis/${p.id}` }, p.titre),
            h('p', { class: 'meta' }, `${descPersonne(p)}${p.distance_km != null ? ` · ${p.distance_km} km` : ''} · disparu(e) le ${dateFr(p.date_evenement)}`)),
          h('span', { class: 'score-pill' }, `${p.score}/100`),
          h('button', { class: 'btn btn-success small', onclick: async (e) => {
            if (!confirm(`Confirmer que la personne trouvée correspond à « ${p.titre} » ? La famille sera prévenue et les deux avis seront clôturés.`)) return;
            e.currentTarget.disabled = true;
            try {
              await api(url, { method: 'POST', headers, body: JSON.stringify({ perdu_id: p.id, trouve_id: t.id }) });
              toast('Rapprochement confirmé. Famille prévenue.', 'success');
              apres ? apres() : charger().catch(() => {});
            } catch (err) { toast(err.message, 'error'); }
          } }, 'Confirmer'))))
        : h('p', { class: 'help' }, 'Aucune disparition compatible pour l\'instant.')))
      : [h('p', { class: 'help' }, 'Aucune personne trouvée en attente. 🎉')]));
  }
  charger().catch((e) => el.replaceChildren(h('p', { class: 'help' }, e.message)));
  return el;
}

// ---------- Vue : alertes de zone ----------
const b64urlVersOctets = (b64) => Uint8Array.from(
  atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));

// Demande la permission et renvoie l'abonnement push de l'appareil (créé si besoin).
async function obtenirAbonnement() {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    throw new Error(/iphone|ipad|ipod/i.test(navigator.userAgent)
      ? 'Sur iPhone : installez d\'abord l\'application (Partager ⬆️ → « Sur l\'écran d\'accueil »).'
      : 'Notifications non disponibles sur ce navigateur.');
  }
  if (Notification.permission === 'denied') throw new Error('Notifications bloquées : autorisez-les dans les réglages du navigateur.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Autorisez les notifications pour être prévenu.');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) return sub;
  const { cle } = await api('/api/alertes/cle');
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlVersOctets(cle) });
}

// Famille : notifications pour un avis précis (témoignages, suivi des autorités, correspondances).
function boutonSuivre(id, token) {
  const btn = h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => {
    btn.disabled = true;
    try {
      const sub = await obtenirAbonnement();
      await api(`/api/avis/${id}/suivre`, { method: 'POST', headers: { 'X-Token': token }, body: JSON.stringify({ abonnement: sub.toJSON() }) });
      btn.textContent = '✓ Notifications activées';
      toast('Vous serez prévenu des nouvelles de cet avis.', 'success');
    } catch (e) { btn.disabled = false; toast(e.message, 'error'); }
  } }, '🔔 Recevoir les nouvelles');
  return btn;
}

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
    bouton.disabled = true;
    try {
      const sub = await obtenirAbonnement();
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

  const bouton = (txt, cls, fn) => h('button', { class: `btn ${cls} small`, onclick: action(fn) }, txt);
  const valider = (a, txt) => bouton(txt, 'btn-success', async () => {
    await api(`/api/admin/avis/${a.id}/valider`, opts('POST')); toast('Avis vérifié et protégé.', 'success'); vueAdmin();
  });
  const cloturer = (a) => bouton('Clôturer', 'btn-ghost', async () => {
    if (!confirm(`Clôturer la recherche « ${a.titre} » (cas résolu) ?`)) return;
    await api(`/api/admin/avis/${a.id}/cloturer`, opts('POST')); toast('Recherche clôturée.'); vueAdmin();
  });
  const supprimer = (a) => bouton('Supprimer', 'btn-danger', async () => {
    if (!confirm('Supprimer définitivement cet avis (fausse annonce) ?')) return;
    await api(`/api/admin/avis/${a.id}`, opts('DELETE')); toast('Avis supprimé.'); vueAdmin();
  });
  const ligne = (a, meta, ...boutons) => h('div', { class: 'admin-row' },
    photoEl(a, 'admin-img', true),
    h('div', { class: 'admin-info' },
      h('a', { href: `#/avis/${a.id}` }, a.titre),
      h('p', { class: 'meta' }, `${a.prive ? '🔒 Confidentiel · ' : ''}${TYPES[a.type]} · ${statutLabel(a)} · ${a.ville} · ${a.contact_tel}`),
      meta && h('p', { class: 'meta warn' }, meta)),
    h('div', { class: 'actions' }, boutons));

  // Avis signalés ou masqués par une autorité
  page.append(h('h2', {}, 'Avis signalés ou masqués'),
    h('p', { class: 'help' }, '« Rétablir » remet l\'avis en ligne et le protège contre les faux signalements.'),
    h('div', { class: 'admin-list' }, avis.length
      ? avis.map((a) => ligne(a, `${a.masque ? '🚫 Masqué par une autorité · ' : ''}${a.signalements} signalement(s)`, valider(a, 'Rétablir'), cloturer(a), supprimer(a)))
      : h('p', { class: 'empty' }, 'Aucun avis signalé. 🎉')));

  // Personnes trouvées à rapprocher des disparitions
  page.append(h('h2', { class: 'section-title' }, '🔎 Personnes trouvées à rapprocher'),
    h('p', { class: 'help' }, 'Signalements confidentiels comparés aux avis de disparition (sexe, âge, taille, lieu, dates).'),
    blocRapprochements('/api/admin/rapprochements', { 'X-Admin': cle }, vueAdmin));

  // Nouveaux avis à vérifier
  const nouveaux = h('div', { class: 'admin-list' }, h('div', { class: 'card skeleton' }));
  page.append(h('h2', { class: 'section-title' }, 'Nouveaux avis à vérifier'),
    h('p', { class: 'help' }, 'Vérifiez la cohérence, la photo et les informations sur les mineurs. « Vérifier » protège l\'avis contre les faux signalements.'),
    nouveaux);
  api('/api/admin/nouveaux', opts('GET')).then((liste) => nouveaux.replaceChildren(...(liste.length
    ? liste.map((a) => ligne(a, a.type === 'personne' && a.age != null && a.age < 18 ? '🧒 Mineur : vérifiez photo et informations' : '', valider(a, '✓ Vérifier'), cloturer(a), supprimer(a)))
    : [h('p', { class: 'empty' }, 'Tout est vérifié. 🎉')]))).catch((e) => nouveaux.replaceChildren(h('p', { class: 'help' }, e.message)));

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
    const temoins = a.nb_temoignages > 0 && h('div', { class: 'temoins-liste', hidden: true });
    const voirTemoins = temoins && h('button', { type: 'button', class: 'link', 'aria-expanded': 'false', onclick: async () => {
      const ouvert = temoins.hidden;
      voirTemoins.setAttribute('aria-expanded', String(ouvert));
      temoins.hidden = !ouvert;
      if (!ouvert || temoins.childElementCount) return;
      try {
        const liste = await api(`/api/avis/${a.id}/temoignages`);
        temoins.append(...liste.map((t) => h('p', {}, h('span', { class: 'meta' }, `${dateFr(t.cree_le)}${t.contact ? ` · ${t.contact}` : ''} — `), t.message)));
      } catch (err) { temoins.append(h('p', { class: 'help' }, err.message)); }
    } }, `💬 ${a.nb_temoignages} témoignage(s)`);
    return h('article', { class: `pro-row${a.masque ? ' masked' : ''}` },
      photoEl(a, 'pro-img', true),
      h('div', { class: 'pro-info' },
        h('div', { class: 'pro-badges' }, badge(a), a.masque ? h('span', { class: 'badge muted' }, '🚫 Masqué') : null,
          !!a.prive && h('span', { class: 'official prive' }, '🔒 Confidentiel'),
          marqueOfficielle(a) && h('span', { class: 'official' }, marqueOfficielle(a))),
        a.masque ? h('strong', { class: 'pro-title' }, a.titre) : h('a', { href: `#/avis/${a.id}`, class: 'pro-title' }, a.titre),
        h('p', { class: 'meta' }, `${TYPES[a.type]} · ${a.type === 'personne' ? descPersonne(a) : a.ville} · ${dateFr(a.date_evenement)}`),
        a.vetements && h('p', { class: 'meta' }, `Vêtements : ${a.vetements}`),
        h('p', { class: 'meta' }, `Contact : ${a.contact_nom} · `, h('a', { href: `tel:${telDigits(a.contact_tel)}` }, a.contact_tel)),
        a.signalements > 0 && h('p', { class: 'meta warn' }, `⚠️ ${a.signalements} signalement(s) d'internautes`),
        voirTemoins, temoins),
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
    h('h2', { class: 'section-title' }, '🔎 Personnes trouvées à rapprocher'),
    blocRapprochements('/api/pro/rapprochements', {}, vuePro),
    h('h2', { class: 'section-title' }, 'Avis de ma zone'),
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
  else if (route === 'photo') vuePhoto();
  else vueListe();
  focusMain();
}

addEventListener('hashchange', router);
router();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
