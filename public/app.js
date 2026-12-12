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

const TYPES = { personne: 'Personne', animal: 'Animal', objet: 'Objet', vehicule: 'Véhicule', suspect: 'Recherché par la police' };
const ICONES = { personne: '👤', animal: '🐾', objet: '📦', vehicule: '🚗', suspect: '🚔' };
const LIENS = { parent: 'Parent (père, mère, tuteur)', fratrie: 'Frère ou sœur', conjoint: 'Époux ou épouse', famille: 'Autre membre de la famille', proche: 'Ami(e) ou voisin(e)', autre: 'Autre' };
// Organisations : publication d'avis de suspect, vérification des disparitions, données sensibles.
const ORG_SUSPECTS = ['police', 'gendarmerie'];
const ORG_VERIFICATEURS = ['police', 'gendarmerie', 'enfance'];
const ORG_SENSIBLES = ['police', 'gendarmerie', 'hopital', 'enfance'];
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
  a.resolu ? (a.type === 'suspect' ? 'Clos' : a.statut === 'trouve' ? 'Rendu' : 'Retrouvé') :
  a.statut === 'trouve' ? 'Trouvé' : a.statut === 'vole' ? 'Volé' : a.statut === 'recherche' ? 'Recherché' :
  a.type === 'personne' ? 'Disparu(e)' : 'Perdu';
const statutClass = (a) => (a.resolu ? 'ok' : a.statut === 'trouve' ? 'info' : 'alert');
const DATES = { perdu: 'Depuis le', trouve: 'Trouvé le', vole: 'Volé le', recherche: 'Faits du' };
const BANNIERES = { perdu: 'AVIS DE RECHERCHE', trouve: 'TROUVÉ', vole: 'VOLÉ', recherche: 'RECHERCHÉ PAR LA POLICE' };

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
    : h('div', { class: `${cls} placeholder`, 'aria-hidden': 'true' }, ICONES[a.type] || '📦');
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
        h('div', { class: 'hero-links' },
          h('a', { class: 'hero-link', href: '#/visage' }, '🧒 J\'ai trouvé une personne'),
          h('a', { class: 'hero-link', href: '#/photo' }, '📷 Rechercher par photo'),
          h('a', { class: 'hero-link', href: '#/verifier' }, '🔎 Vérifier avant d\'acheter')))),
    h('div', { class: 'container' },
      h('div', { class: 'filters' },
        chips('type', [['', 'Tout'], ['personne', 'Personnes'], ['animal', 'Animaux'], ['objet', 'Objets'], ['vehicule', 'Véhicules'], ['suspect', '🚔 Police']], 'Catégorie'),
        chips('statut', [['', 'Toutes situations'], ['perdu', 'Perdus'], ['trouve', 'Trouvés'], ['vole', 'Volés']], 'Statut'),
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
      a.verifie === 0 && h('span', { class: 'official attente' }, '⏳ En attente de vérification'),
      a.a_confirmer === 1 && h('span', { class: 'official confirmer' }, '🎉 Retrouvé(e) ? À confirmer'),
      h('h2', { class: 'card-title' }, a.titre),
      h('p', { class: 'meta' }, `📍 ${a.ville}${a.lieu ? ' · ' + a.lieu : ''}`),
      a.immatriculation && h('p', { class: 'meta' }, `🔢 ${a.immatriculation}`),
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
      await api(`/api/avis/${a.id}/resolu`, { method: 'POST', headers: enTetesAcces(a.id), body: JSON.stringify({ resolu: !a.resolu }) });
      toast(a.resolu ? 'Avis réactivé.' : 'Bonne nouvelle ! Avis marqué comme résolu.', 'success');
      vueDetail(a.id);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function supprimer() {
    if (!confirm('Supprimer définitivement cet avis ?')) return;
    try {
      await api(`/api/avis/${a.id}`, { method: 'DELETE', headers: enTetesAcces(a.id) });
      mesAvis.del(a.id);
      toast('Avis supprimé.');
      location.hash = '#/';
    } catch (e) { toast(e.message, 'error'); }
  }

  // Réponse de la famille quand une autorité pense avoir retrouvé la personne.
  async function confirmer(retrouve) {
    if (!retrouve && !confirm('Ce n\'est pas la bonne personne ? La recherche continue et les autorités sont prévenues.')) return;
    try {
      await api(`/api/avis/${a.id}/confirmation`, { method: 'POST', headers: enTetesAcces(a.id), body: JSON.stringify({ retrouve }) });
      toast(retrouve ? 'Quelle joie ! L\'avis est clos.' : 'Compris : la recherche continue.', 'success');
      vueDetail(a.id);
    } catch (e) { toast(e.message, 'error'); }
  }

  const proprio = !!(a.proprietaire || token);
  const wa = a.contact_tel ? telDigits(a.contact_tel).replace(/^\+/, '') : '';
  const infos = [
    ['Catégorie', TYPES[a.type]],
    a.sexe && ['Sexe', SEXES[a.sexe]],
    a.age != null && ['Âge', `${a.age} ans`],
    a.taille_cm && ['Taille', `≈ ${a.taille_cm} cm`],
    a.vetements && ['Vêtements portés', a.vetements],
    a.immatriculation && ['Immatriculation', a.immatriculation],
    a.numero_serie && [a.type === 'vehicule' ? 'N° de châssis' : 'N° de série / IMEI', a.numero_serie],
    ['Quartier / localité', a.ville],
    a.lieu && ['Lieu précis', a.lieu],
    [DATES[a.statut], dateFr(a.date_evenement)],
  ].filter(Boolean);
  // Informations réservées (auteur, autorités, admin) : identité vérifiée du déclarant.
  const reserve = [
    a.compte_nom && ['Déclarant (identité vérifiée)', `${a.compte_nom} · ${a.compte_tel}`],
    a.lien && ['Lien avec la personne', LIENS[a.lien]],
    a.reference_plainte && ['Référence plainte / déclaration', a.reference_plainte],
  ].filter(Boolean);
  const etatVisage = a.type === 'personne' && a.photo && a.visage != null && {
    0: '⚠️ Aucun visage net sur la photo : la reconnaissance faciale des autorités ne peut pas aider. Une photo de face, récente, est préférable.',
    1: '✓ Photo utilisable par les autorités pour la reconnaissance faciale.',
    2: '⚠️ Plusieurs visages sur la photo : la reconnaissance faciale est désactivée pour cet avis.',
    3: '⚠️ Visage trop petit, flou ou de profil : la reconnaissance faciale ne peut pas l\'utiliser. Une photo de face, nette et récente, est préférable.',
  }[a.visage];

  // Contact sécurisé : le témoin écrit via la plateforme, sans voir le numéro de la famille.
  const suspect = a.type === 'suspect';
  const temoForm = !a.prive && !a.resolu && h('form', { class: 'temoignage no-print', novalidate: true },
    h('h3', {}, suspect ? '✉️ Informer les enquêteurs' : '✉️ Écrire via la plateforme'),
    champ('Votre message', h('textarea', { name: 'message', required: true, minlength: 5, maxlength: 1000, rows: 3,
      placeholder: suspect ? 'Où et quand ? Ne tentez rien vous-même.'
        : a.statut === 'trouve' ? 'Pourquoi pensez-vous que c\'est à vous ?' : 'Où et quand l\'avez-vous vu(e) ? Tout détail compte.' })),
    champ('Votre téléphone (facultatif)', h('input', { name: 'contact', type: 'tel', pattern: '\\+?[\\d\\s.\\-]{6,20}', autocomplete: 'tel', placeholder: 'Pour être rappelé' })),
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Envoyer'),
    h('small', { class: 'help' }, suspect ? `Transmis uniquement à ${a.org_nom}.` : 'Transmis uniquement à la famille et aux autorités partenaires.'));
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
    a.verifie === 0 && h('div', { class: 'notice attente' },
      h('strong', {}, '⏳ En attente de vérification — pas encore public'),
      h('p', {}, proprio
        ? `Pour protéger les enfants, une disparition est vérifiée par la police, la gendarmerie ou la protection de l'enfance avant publication. Présentez-vous au commissariat ou à la brigade le plus proche avec votre pièce d'identité et une photo, en donnant la référence n° ${a.id}.`
        : 'Vérifiez l\'identité du déclarant et son lien avec la personne avant de publier.')),
    a.a_confirmer === 1 && h('div', { class: 'notice confirmer no-print' },
      h('strong', {}, '🎉 Une autorité pense avoir retrouvé la personne'),
      proprio
        ? [h('p', {}, 'Contactez l\'autorité indiquée dans le suivi ci-dessous. Quand vous l\'avez retrouvée, confirmez-le ici. Sans votre confirmation, la recherche continue.'),
          h('div', { class: 'actions' },
            h('button', { class: 'btn btn-success', onclick: () => confirmer(true) }, '✓ Oui, retrouvé(e)'),
            h('button', { class: 'btn btn-ghost', onclick: () => confirmer(false) }, '✗ Ce n\'est pas la bonne personne'))]
        : h('p', {}, 'En attente de la confirmation de la famille. La recherche reste ouverte.')),
    !!a.prive && h('p', { class: 'notice prive' }, a.statut === 'trouve'
      ? '🔒 Signalement confidentiel : il n\'est pas publié. Seuls le déclarant et les autorités habilitées y ont accès.'
      : '🔒 Cas résolu : l\'avis n\'est plus public afin de protéger la personne.'),
    suspect && !a.resolu && h('p', { class: 'notice danger' },
      '🚔 Ne tentez rien vous-même : n\'approchez pas cette personne. Appelez le 17 ou l\'unité indiquée. Toute violence est un délit.'),
    !a.prive && h('p', { class: `print-banner ${statutClass(a)}` }, a.resolu ? 'RETROUVÉ' : BANNIERES[a.statut]),
    h('div', { class: 'detail-media' }, photoEl(a, 'detail-img'), badge(a)),
    h('h1', { class: 'detail-title' }, a.titre),
    a.org_nom && h('p', { class: 'org-badge' }, `${ORGS[a.org_type][0]} Publié par ${a.org_nom} `, h('span', { class: 'check' }, '✓ officiel')),
    h('dl', { class: 'facts' }, infos.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('p', { class: 'description' }, a.description),
    reserve.length > 0 && h('section', { class: 'reserve no-print' },
      h('h2', {}, '🔐 Informations réservées'),
      h('dl', { class: 'facts' }, reserve.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))))),
    etatVisage && proprio && h('p', { class: 'help no-print' }, etatVisage),
    a.suivis?.length > 0 && h('section', { class: 'timeline' },
      h('h2', {}, 'Suivi par les autorités'),
      h('ol', {}, a.suivis.map((s) => h('li', {},
        h('p', { class: 'tl-head' }, h('strong', {}, `${SUIVIS[s.action][0]} ${SUIVIS[s.action][1]}`),
          ` · ${ORGS[s.org_type][0]} ${s.org_nom} · ${dateFr(s.cree_le)}`),
        s.message && h('p', { class: 'tl-msg' }, s.message))))),
    h('section', { class: 'contact' },
      h('h2', {}, a.prive ? 'Déclarant' : suspect ? 'Vous l\'avez vu ?' : a.statut === 'trouve' ? 'C\'est à vous ?' : 'Vous avez une information ?'),
      contact, temoForm),
    temoins,
    !a.prive && h('p', { class: 'print-url' }, lien),
    !a.prive && a.verifie !== 0 && h('div', { class: 'actions no-print' },
      h('button', { class: 'btn btn-ghost', onclick: partager }, '↗ Partager'),
      h('a', { class: 'btn btn-ghost', href: `https://wa.me/?text=${encodeURIComponent(`${texteParta}\n${lien}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp'),
      h('button', { class: 'btn btn-ghost', onclick: () => print() }, '🖨 Imprimer l\'affiche'),
      a.lat != null && h('a', { class: 'btn btn-ghost', href: `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}`, target: '_blank', rel: 'noopener' }, '🗺 Voir sur la carte')),
    proprio && h('section', { class: 'owner no-print' },
      h('h2', {}, 'Gérer mon avis'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-success', onclick: basculerResolu }, a.resolu ? 'Réactiver l\'avis'
          : a.statut === 'trouve' ? '✓ Marquer comme rendu' : a.type === 'suspect' ? '✓ Clore l\'avis' : '✓ Marquer comme retrouvé'),
        boutonSuivre(a.id),
        h('button', { class: 'btn btn-danger', onclick: supprimer }, 'Supprimer'))),
    h('p', { class: 'published no-print' }, `Publié le ${dateFr(a.cree_le)}`,
      !a.prive && [' · ', h('button', { class: 'link', onclick: signaler }, 'Signaler un abus')])));
}

// ---------- Photos ----------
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

// ---------- Compte citoyen : identité vérifiée par SMS ----------
let compteP;
const monCompte = () => (compteP ??= api('/api/compte/moi').catch(() => { compteP = null; return null; }));
const telLocal = (t) => t.replace(/^\+221(\d{2})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3 $4').replace(/^\+221/, '');

// Connexion en deux étapes : numéro → code SMS (+ prénom et nom pour un nouveau compte).
function blocConnexion(apres) {
  let tel = '';
  const zone = h('div', { class: 'connexion' });
  const intro = h('div', { class: 'connexion-intro' },
    h('h2', {}, '📱 Identifiez-vous en 30 secondes'),
    h('p', {}, 'Pour empêcher les faux avis et protéger les enfants, chaque avis est rattaché à un numéro de téléphone vérifié. Gratuit. Votre numéro n\'est jamais publié sans votre accord.'));

  function etape1() {
    const input = h('input', { name: 'telephone', type: 'tel', required: true, autocomplete: 'tel', inputmode: 'tel', placeholder: '77 000 00 00', value: telLocal(tel) });
    const btn = h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Recevoir un code par SMS');
    const f = h('form', { class: 'form', novalidate: true }, champ('Votre numéro de téléphone', input), btn);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        ({ telephone: tel } = await api('/api/compte/code', { method: 'POST', body: JSON.stringify({ telephone: input.value }) }));
        etape2(false, '');
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    });
    zone.replaceChildren(intro, f);
  }

  function etape2(nomRequis, valeurCode) {
    const code = h('input', { name: 'code', required: true, inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: 6, placeholder: '••••••', value: valeurCode, class: 'code-sms' });
    const nom = nomRequis && h('input', { name: 'nom', required: true, minlength: 3, maxlength: 80, autocomplete: 'name', placeholder: 'Ex. : Awa Diop' });
    const btn = h('button', { class: 'btn btn-primary block', type: 'submit' }, nomRequis ? 'Créer mon compte' : 'Valider');
    const f = h('form', { class: 'form', novalidate: true },
      champ(`Code reçu par SMS au ${tel}`, code),
      nom && champ('Votre prénom et votre nom', nom, 'Votre vrai nom : il n\'est visible que par les autorités.'),
      btn,
      h('button', { type: 'button', class: 'link', onclick: etape1 }, 'Changer de numéro ou renvoyer un code'));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const u = await api('/api/compte/connexion', { method: 'POST', body: JSON.stringify({ telephone: tel, code: code.value, nom: nom?.value }) });
        compteP = Promise.resolve(u);
        toast(`Bienvenue ${u.nom} !`, 'success');
        apres(u);
      } catch (err) {
        if (err.data?.nom_requis && !nomRequis) return etape2(true, code.value);
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
    zone.replaceChildren(intro, f);
    (nom || code).focus();
  }

  etape1();
  return zone;
}

// ---------- Vue : formulaire ----------
const SITUATIONS = {
  personne: [['perdu', 'Disparue'], ['trouve', 'Trouvée']],
  animal: [['perdu', 'Perdu'], ['trouve', 'Trouvé'], ['vole', 'Volé']],
  objet: [['perdu', 'Perdu'], ['trouve', 'Trouvé'], ['vole', 'Volé']],
  vehicule: [['vole', 'Volé'], ['trouve', 'Trouvé / abandonné']],
  suspect: [['recherche', 'Recherché']],
};
const TITRES = {
  personne: ['Nom et prénom', 'Ex. : Awa Diop'],
  animal: ['Nom ou description de l\'animal', 'Ex. : Bélier blanc « Thiopet »'],
  objet: ['Objet', 'Ex. : Téléphone Samsung noir'],
  vehicule: ['Véhicule', 'Ex. : Moto Jakarta rouge'],
  suspect: ['Nom ou signalement', 'Ex. : Individu non identifié'],
};

// Affiche ou masque un bloc ; ses champs masqués sont désactivés (ni validés, ni envoyés).
function montrer(el, visible) {
  el.hidden = !visible;
  el.querySelectorAll('input, select, textarea').forEach((i) => { i.disabled = !visible; });
}

async function vueFormulaire() {
  setTitle('Publier un avis');
  $main.replaceChildren(h('div', { class: 'container narrow' }, h('div', { class: 'card skeleton tall' })));
  const [org, compte] = await Promise.all([api('/api/pro/moi').catch(() => null), monCompte()]);
  if (!org && !compte) {
    $main.replaceChildren(h('div', { class: 'container narrow' },
      h('a', { href: '#/', class: 'back' }, '← Retour'),
      h('h1', {}, 'Publier un avis'),
      blocConnexion(() => vueFormulaire())));
    return;
  }
  if (!org && !['en_attente', 'verifie'].includes(compte.identite)) return allerIdentite();

  let photoData = null;
  const today = new Date().toISOString().slice(0, 10);
  const loc = champLocalite('ville', 'Quartier / localité');
  const preview = h('div', { class: 'photo-preview', hidden: true });
  const age = champ('Âge', h('input', { name: 'age', type: 'number', min: 0, max: 130, inputmode: 'numeric' }));
  const titreLabel = document.createTextNode('');
  const titre = h('input', { name: 'titre', required: true, minlength: 2, maxlength: 120 });
  const blocPersonne = h('div', { class: 'bloc-personne' },
    segmente('Sexe', 'sexe', [['F', 'Fille / femme'], ['M', 'Garçon / homme'], ['', 'Je ne sais pas']], ''),
    champ('Taille approximative (cm)', h('input', { name: 'taille_cm', type: 'number', min: 30, max: 230, inputmode: 'numeric', placeholder: 'Ex. : 120' })),
    champ('Vêtements portés', h('textarea', { name: 'vetements', maxlength: 500, rows: 2, placeholder: 'Ex. : t-shirt jaune, short bleu, sandales' })));
  const lien = champ('Votre lien avec la personne', h('select', { name: 'lien', required: true },
    h('option', { value: '', selected: true, disabled: true }, 'Choisir…'),
    Object.entries(LIENS).map(([v, t]) => h('option', { value: v }, t))));
  const plainte = champ('N° de plainte ou de déclaration (facultatif)', h('input', { name: 'reference_plainte', maxlength: 60, placeholder: 'Ex. : PV 125/2026' }),
    'Remis par la police ou la gendarmerie. Jamais publié ; il accélère la vérification.');
  const immat = champ('Immatriculation', h('input', { name: 'immatriculation', maxlength: 20, autocapitalize: 'characters', placeholder: 'Ex. : DK-1234-AB' }));
  const serieLabel = document.createTextNode('');
  const serie = champ(serieLabel, h('input', { name: 'numero_serie', maxlength: 40, autocapitalize: 'characters' }),
    'Masqué au public : seule une personne qui le saisit en entier peut vérifier l\'objet avant de l\'acheter.');
  const contactPublic = h('label', { class: 'consent' },
    h('input', { type: 'checkbox', name: 'contact_public', checked: true }),
    h('span', {}, 'Afficher mon téléphone publiquement. Décoché, les témoins vous écrivent via la plateforme.'));
  const notices = {
    verification: h('div', { class: 'notice attente' },
      h('strong', {}, '🛡️ Vérification avant publication'),
      h('p', {}, 'Pour protéger les enfants des faux avis, une disparition est vérifiée par la police, la gendarmerie ou la protection de l\'enfance avant d\'être publiée. Déclarez aussi la disparition au commissariat le plus proche (urgence : ',
        h('a', { href: 'tel:17' }, '17'), ').')),
    confidentiel: h('p', { class: 'notice prive' },
      '🔒 Personne trouvée : ce signalement ne sera pas publié. Il est transmis aux autorités, qui le comparent aux avis de disparition et préviennent la famille. Restez avec la personne si vous le pouvez, en sécurité, et appelez le 17.'),
    vol: h('p', { class: 'notice' },
      '⚖️ Décrivez seulement ce qui a été volé. Ne nommez et n\'accusez personne, et ne publiez aucun visage : c\'est le rôle de la police. Déclarez le vol au 17.'),
    suspect: h('p', { class: 'notice danger' },
      '🚔 Avis officiel de recherche. Aucune alerte push n\'est envoyée (risque de violences). Le contact affiché est celui de votre unité.'),
  };
  const photoAide = document.createTextNode('');
  const bandeau = org
    ? h('p', { class: 'org-badge' }, `${ORGS[org.type][0]} Publié au nom de ${org.nom} `, h('span', { class: 'check' }, '✓ officiel'))
    : compte.identite === 'verifie'
      ? h('p', { class: 'compte-ligne' }, `🪪 Identité vérifiée : ${compte.nom} (${compte.telephone})`)
      : h('p', { class: 'notice attente' }, '⏳ Votre identité est en cours de vérification : vos avis seront publiés dès qu\'elle sera validée.');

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

  const types = [['personne', '👤 Personne'], ['animal', '🐾 Animal'], ['objet', '📦 Objet'], ['vehicule', '🚗 Véhicule'],
    ...(org && ORG_SUSPECTS.includes(org.type) ? [['suspect', '🚔 Suspect']] : [])];
  const situation = h('div');
  const contact = h('div', { class: 'row' },
    champ('Votre nom', h('input', { name: 'contact_nom', required: true, minlength: 2, maxlength: 80, autocomplete: 'name', value: (org?.nom || compte.nom).slice(0, 80) })),
    champ('Téléphone de contact', h('input', { name: 'contact_tel', type: 'tel', required: true, pattern: '\\+?[\\d\\s.\\-]{6,20}', autocomplete: 'tel', placeholder: '+221 77 000 00 00', value: org?.telephone || compte.telephone }),
      'Indicatif pays conseillé pour WhatsApp.'));
  const form = h('form', { class: 'form', novalidate: true },
    segmente('Catégorie', 'type', types, 'personne'),
    situation,
    ...Object.values(notices),
    champ(titreLabel, titre),
    age,
    blocPersonne,
    immat,
    serie,
    champ('Description', h('textarea', { name: 'description', required: true, minlength: 10, maxlength: 3000, rows: 5,
      placeholder: 'Signes distinctifs, couleur, marque, circonstances…' })),
    h('div', { class: 'row' },
      champ('Date', h('input', { name: 'date_evenement', type: 'date', required: true, max: today, value: today })),
      loc.el),
    champ('Lieu précis', h('input', { name: 'lieu', maxlength: 160, placeholder: 'Rue, école, marché, repère…' })),
    champ('Photo', photoInput, photoAide),
    preview,
    lien,
    plainte,
    contact,
    contactPublic,
    h('label', { class: 'consent' },
      h('input', { type: 'checkbox', name: 'consent', required: true }),
      h('span', {}, 'Je certifie que les informations sont exactes. Une fausse déclaration peut entraîner des poursuites.')),
    h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Publier l\'avis'));

  const bouton = () => form.querySelector('[type=submit]');
  function majSituations() {
    const t = form.type.value;
    const actuel = form.statut?.value;
    const options = SITUATIONS[t];
    situation.replaceChildren(segmente('Situation', 'statut', options, options.some(([v]) => v === actuel) ? actuel : options[0][0]));
  }
  function majChamps() {
    const t = form.type.value, st = form.statut.value;
    const personne = t === 'personne';
    const disparition = personne && st === 'perdu' && !org;
    const prive = personne && st === 'trouve';
    montrer(age, personne || t === 'animal');
    montrer(blocPersonne, personne);
    montrer(immat, t === 'vehicule');
    montrer(serie, t === 'vehicule' || t === 'objet');
    serieLabel.data = t === 'vehicule' ? 'N° de châssis (facultatif)' : 'N° de série ou IMEI (facultatif)';
    montrer(lien, disparition);
    montrer(plainte, disparition || st === 'vole');
    montrer(contact, t !== 'suspect');
    montrer(contactPublic, !prive && t !== 'suspect');
    notices.verification.hidden = !disparition;
    notices.confidentiel.hidden = !prive;
    notices.vol.hidden = st !== 'vole';
    notices.suspect.hidden = t !== 'suspect';
    [titreLabel.data, titre.placeholder] = prive ? ['Nom et prénom (si connus)', 'Ex. : inconnu, environ 6 ans'] : TITRES[t];
    photoAide.data = personne
      ? 'Photo récente, de face, la personne seule sur la photo : elle permet aussi aux autorités de la reconnaître.'
      : t === 'suspect' ? 'Photo fournie dans le cadre de l\'enquête.' : 'Photo de l\'animal, de l\'objet ou du véhicule seul, sans visage.';
    bouton().textContent = prive ? '🔒 Transmettre aux autorités' : disparition ? 'Envoyer pour vérification' : 'Publier l\'avis';
  }
  form.addEventListener('change', (e) => {
    if (e.target.name === 'type') majSituations();
    if (e.target.name === 'type' || e.target.name === 'statut') majChamps();
  });
  majSituations();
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
    const data = Object.fromEntries(new FormData(form)); // les champs masqués (désactivés) n'y sont pas
    delete data.consent;
    delete data.photo; // le fichier brut n'est jamais envoyé : seule la version compressée part
    delete data.miniature;
    data.contact_public = form.contact_public.checked;
    Object.assign(data, photoData || {});
    const { lat, lng } = loc.valeur();
    Object.assign(data, { lat, lng });
    try {
      const r = await api('/api/avis', { method: 'POST', body: JSON.stringify(data) });
      mesAvis.set(r.id, r.token);
      vueConfirmation(r.id, r.token, r.alertes, data.ville,
        { prive: r.prive, attente: r.en_attente, type: data.type, statut: data.statut, miniature: photoData?.miniature });
    } catch (err) {
      if (err.data?.connexion) { compteP = null; return vueFormulaire(); }
      if (err.data?.identite) { compteP = null; toast(err.message, 'error'); return allerIdentite(); }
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
    h('p', { class: 'lead' }, 'Gratuit. Les champs marqués * sont obligatoires.'),
    bandeau,
    form));
}

function vueConfirmation(id, token, alertes = 0, zone = '', { prive = false, attente = false, type, statut, miniature } = {}) {
  const gestion = `${location.origin}/#/gerer/${id}/${token}`;
  const similaires = h('section', { class: 'similaires', 'aria-live': 'polite' });
  // Objet, animal ou véhicule avec photo : annonces visuellement proches dans l'autre sens (perdu/volé ↔ trouvé).
  if (miniature && ['objet', 'animal', 'vehicule'].includes(type)) {
    api('/api/recherche-photo', { method: 'POST', body: JSON.stringify({ photo: miniature, type, statut: statut === 'trouve' ? undefined : 'trouve' }) })
      .then((liste) => liste.filter((a) => a.id !== id && (statut !== 'trouve' || a.statut !== 'trouve')))
      .then((liste) => liste.length && similaires.append(
        h('h2', {}, statut === 'trouve' ? '📷 Avis de perte ou de vol qui ressemblent' : '📷 Déjà signalés et qui ressemblent'),
        h('div', { class: 'grid' }, liste.slice(0, 6).map(carteScore))))
      .catch(() => {});
  }
  const [icone, titre] = attente ? ['⏳', 'Avis enregistré : vérification en cours'] : prive ? ['🔒', 'Signalement transmis'] : ['✓', 'Avis publié'];
  $main.replaceChildren(h('div', { class: 'container narrow confirm' },
    h('div', { class: 'confirm-icon', 'aria-hidden': 'true' }, icone),
    h('h1', {}, titre),
    attente
      ? [h('p', { class: 'lead' }, 'Pour protéger les enfants, une disparition n\'est publiée qu\'après vérification par une autorité.'),
        h('ol', { class: 'etapes' },
          h('li', {}, 'Rendez-vous au commissariat ou à la brigade de gendarmerie le plus proche, avec votre pièce d\'identité et une photo de la personne.'),
          h('li', {}, 'Donnez la référence de votre avis : ', h('strong', {}, `n° ${id}`), '.'),
          h('li', {}, 'Dès la vérification, l\'avis est publié et les habitants du quartier sont alertés.'))]
      : prive
        ? h('p', { class: 'lead' }, 'Merci. Ce signalement n\'est pas public : les autorités le comparent aux avis de disparition et préviennent la famille. Si la personne est en danger, appelez le 17.')
        : [h('p', { class: `alert-sent ${alertes ? 'ok' : ''}` }, alertes
          ? `🔔 Alerte envoyée à ${alertes} personne${alertes > 1 ? 's' : ''} autour de ${zone}.`
          : type === 'suspect' ? '🚔 Avis officiel publié (sans alerte push).' : '🔔 Personne n\'est encore abonné aux alertes de cette zone.'),
        h('p', { class: 'lead' }, 'Partagez-le maintenant sur WhatsApp : chaque partage compte.')],
    h('div', { class: 'actions center' },
      h('a', { class: 'btn btn-primary', href: `#/avis/${id}` }, attente || prive ? 'Voir mon avis' : 'Voir l\'avis'),
      attente || prive
        ? h('a', { class: 'btn btn-ghost', href: 'tel:17' }, '📞 Appeler le 17')
        : h('a', { class: 'btn btn-whatsapp', href: `https://wa.me/?text=${encodeURIComponent(`Aidez-nous à partager cet avis 🙏\n${lienAvis(id)}`)}`, target: '_blank', rel: 'noopener' }, 'Diffuser sur WhatsApp')),
    h('div', { class: 'suivre' },
      h('p', {}, 'Soyez prévenu dès qu\'un témoignage, une autorité ou une correspondance concerne votre avis.'),
      boutonSuivre(id)),
    similaires,
    h('div', { class: 'secret' },
      h('h2', {}, '🔑 Lien de gestion de secours'),
      h('p', {}, 'Votre avis est lié à votre compte. Ce lien permet aussi de le gérer sans connexion : gardez-le pour vous.'),
      h('input', { class: 'secret-input', readonly: true, value: gestion, 'aria-label': 'Lien de gestion', onfocus: (e) => e.target.select() }),
      h('button', { class: 'btn btn-ghost', onclick: async () => { await navigator.clipboard.writeText(gestion); toast('Lien de gestion copié.'); } }, 'Copier le lien'))));
  focusMain();
}

// ---------- Vue : mes avis ----------
async function vueMesAvis() {
  setTitle('Mes avis');
  const grille = h('div', { class: 'grid', 'aria-live': 'polite' }, h('div', { class: 'card skeleton' }));
  const page = h('div', { class: 'container' }, h('h1', {}, 'Mes avis'));
  $main.replaceChildren(page);
  const compte = await monCompte();
  if (compte) {
    page.append(h('p', { class: 'compte-ligne' }, `📱 ${compte.nom} · ${compte.telephone} · `,
      h('a', { href: '#/identite' }, { verifie: '🪪 Identité vérifiée', en_attente: '⏳ Identité en vérification', refuse: '⚠️ Identité refusée' }[compte.identite] || '🪪 Vérifier mon identité'), ' · ',
      h('button', { class: 'link', onclick: async () => {
        await api('/api/compte/deconnexion', { method: 'POST' }).catch(() => {});
        compteP = null;
        vueMesAvis();
      } }, 'Se déconnecter')));
  } else {
    page.append(h('div', { class: 'narrow-box' }, blocConnexion(() => vueMesAvis())));
  }
  page.append(grille);
  const liste = compte ? await api('/api/compte/avis').catch(() => []) : [];
  // Avis gérés par lien de secours sur cet appareil.
  const connus = new Set(liste.map((a) => String(a.id)));
  const ids = Object.keys(mesAvis.all()).filter((id) => !connus.has(id));
  const res = await Promise.allSettled(ids.map((id) => api(`/api/avis/${id}`, { headers: enTetesAcces(id) })));
  res.forEach((r, i) => { if (r.status === 'fulfilled') liste.push(r.value); else if (r.reason?.message === 'Avis introuvable.') mesAvis.del(ids[i]); });
  liste.sort((x, y) => (y.cree_le > x.cree_le ? 1 : -1));
  grille.replaceChildren(...(liste.length ? liste.map(carte) : [h('div', { class: 'empty' },
    h('p', {}, compte ? 'Vous n\'avez encore publié aucun avis.' : 'Connectez-vous pour retrouver vos avis.'),
    h('a', { href: '#/nouveau', class: 'btn btn-primary' }, 'Publier un avis'))]));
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
    h('p', { class: 'lead' }, 'Photographiez un objet, un animal ou un véhicule : la plateforme trouve les annonces qui lui ressemblent.'),
    h('p', { class: 'help' }, 'Vous avez trouvé un enfant ou une personne égarée ? ', h('a', { href: '#/visage' }, 'Utilisez la recherche par visage sécurisée'), '.'),
    h('div', { class: 'filters' },
      groupeChips(etat, 'type', [['objet', '📦 Objets'], ['animal', '🐾 Animaux'], ['vehicule', '🚗 Véhicules']], 'Catégorie', chercher),
      groupeChips(etat, 'statut', [['trouve', 'Parmi les trouvés'], ['perdu', 'Parmi les perdus'], ['vole', 'Parmi les volés']], 'Chercher', chercher)),
    h('div', { class: 'photo-search' },
      h('label', { class: 'btn btn-primary photo-pick' }, '📷 Prendre ou choisir une photo', input),
      apercu),
    h('p', { class: 'help' }, 'La photo n\'est pas enregistrée : elle sert uniquement à la comparaison.'),
    resultats));
}

// ---------- Vue : vérifier avant d'acheter (anti-recel) ----------
function vueVerifier() {
  setTitle('Vérifier avant d\'acheter');
  const resultat = h('div', { 'aria-live': 'polite' });
  const input = h('input', { name: 'numero', required: true, minlength: 5, maxlength: 40, autocapitalize: 'characters', autocomplete: 'off',
    placeholder: 'Ex. : DK-1234-AB ou 356938035643809' });
  const btn = h('button', { class: 'btn btn-primary block', type: 'submit' }, '🔎 Vérifier');
  const form = h('form', { class: 'form', novalidate: true },
    champ('Plaque, numéro de châssis, IMEI ou numéro de série', input, 'IMEI d\'un téléphone : composez *#06#. Saisissez le numéro en entier.'), btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const liste = await api(`/api/verifier?numero=${encodeURIComponent(input.value)}`);
      resultat.replaceChildren(liste.length
        ? h('div', { class: 'notice danger verif' },
          h('strong', {}, '⚠️ Signalé volé ou perdu. N\'achetez pas.'),
          h('p', {}, 'Acheter un bien volé est un délit (recel). Prévenez la police au 17.'),
          h('ul', {}, liste.map((a) => h('li', {}, h('a', { href: `#/avis/${a.id}` }, a.titre), ` · ${statutLabel(a)} à ${a.ville} le ${dateFr(a.date_evenement)}`))))
        : h('div', { class: 'notice ok verif' },
          h('strong', {}, '✓ Aucun signalement pour ce numéro.'),
          h('p', {}, 'Cela ne garantit pas que le bien est sûr : exigez une facture ou une carte grise au nom du vendeur.')));
    } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
  });
  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, '🔎 Vérifier avant d\'acheter'),
    h('p', { class: 'lead' }, 'Moto, voiture, téléphone d\'occasion : vérifiez en un instant qu\'il n\'a pas été déclaré volé.'),
    form, resultat));
}

// ---------- Vérification d'identité (obligatoire pour publier) ----------
const PIECES = { cni: 'Carte d\'identité CEDEAO', passeport: 'Passeport', permis: 'Permis de conduire', sejour: 'Carte de séjour ou consulaire' };
const IMAGES_IDENTITE = {
  recto: ['🪪', 'Pièce : recto', 'Posée à plat, en entier, sans reflet.'],
  verso: ['🔄', 'Pièce : verso', 'Le dos de la pièce.'],
  selfie: ['🙂', 'Selfie de face', 'Visage bien de face, à la lumière, seul sur la photo.'],
  profil: ['↪️', 'Selfie tête tournée', 'Tournez la tête sur le côté, comme pour regarder votre épaule.'],
  tenue: ['🤳', 'Selfie avec la pièce', 'Tenez la pièce à côté de votre visage, photo de la pièce visible.'],
};
const ageDe = (d) => Math.floor((Date.now() - Date.parse(d)) / (365.25 * 864e5));

// Emplacement photo (appareil photo du téléphone) avec aperçu.
function slotPhoto(cle, capture) {
  const [icone, titre, aide] = IMAGES_IDENTITE[cle];
  let valeur = null;
  const vide = () => h('span', { class: 'slot-vide', 'data-icone': icone }, titre);
  const input = h('input', { type: 'file', accept: 'image/*', capture, class: 'visually-hidden', 'aria-label': titre });
  const label = h('label', { class: `visage-slot${['recto', 'verso'].includes(cle) ? ' paysage' : ''}` }, vide(), input);
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    try {
      valeur = (await compresserPhoto(f)).photo;
      label.firstChild.replaceWith(h('img', { src: valeur, alt: titre }));
      label.classList.remove('a-refaire');
    } catch { toast('Image illisible. Reprenez la photo.', 'error'); }
  });
  const el = h('div', { class: 'slot-bloc' }, label, h('small', { class: 'help' }, aide));
  return { el, valeur: () => valeur, refaire: () => { valeur = null; label.firstChild.replaceWith(vide()); label.classList.add('a-refaire'); } };
}

// Dossier d'identité pour la personne qui vérifie (admin ou autorité). srcImage(cle) → URL ou promesse d'URL.
function blocIdentite(i, srcImage) {
  const d = i.donnees, c = i.controles;
  const images = h('div', { class: 'identite-images' }, i.images.map((cle) => {
    const img = h('img', { alt: IMAGES_IDENTITE[cle][1] });
    Promise.resolve(srcImage(cle)).then((u) => { img.src = u; }).catch(() => {});
    return h('figure', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); if (img.src) open(img.src); } }, img), h('figcaption', {}, IMAGES_IDENTITE[cle][1]));
  }));
  const faits = [
    ['Nom (pièce)', d.nom], ['Né(e) le', `${dateFr(d.naissance)} (${ageDe(d.naissance)} ans)`], ['Adresse', `${d.adresse}, ${d.ville}`],
    ['Pièce', `${PIECES[d.piece_type]} n° ${d.piece_numero}`], ['Téléphone vérifié', d.telephone], ['Envoyé le', `${dateFr(i.soumis_le)} · IP ${d.ip}`],
  ];
  return h('div', { class: 'identite' },
    images,
    h('dl', { class: 'facts' }, faits.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('div', { class: `notice ${c.alertes.length ? 'danger' : 'ok'}` },
      h('strong', {}, c.alertes.length ? 'Points à contrôler' : '✓ Contrôles automatiques sans alerte'),
      c.alertes.length ? h('ul', {}, c.alertes.map((x) => h('li', {}, x))) : null,
      h('p', { class: 'help' }, `Distances de visage (0 = identique, ≥ 0,6 = personnes différentes) : selfie/pièce ${c.selfie_piece ?? '—'} · `
        + `selfie/tête tournée ${c.selfie_profil ?? '—'} · selfie/photo avec la pièce ${c.selfie_tenue ?? '—'}. Un indice, pas une preuve : regardez les photos.`)),
    blocSmile(i.smile));
}

const SMILE_STATUTS = {
  envoi: '⏳ Envoi à Smile ID…', envoye: '⏳ Contrôle en cours chez Smile ID', erreur: '⚠️ Smile ID n\'a pas pu contrôler la pièce',
  ok: '✓ Pièce validée par Smile ID', a_examiner: '❌ Smile ID n\'a pas validé la pièce',
};
function blocSmile(s) {
  if (!s) return null;
  const expiree = Date.parse(s.expiration) < Date.now();
  const lus = [['Nom lu', s.nom], ['Naissance lue', s.naissance], ['N° lu', s.numero], ['Expire le', s.expiration],
    ['Document', [s.piece, s.pays].filter(Boolean).join(' · ')]].filter(([, v]) => v);
  const ton = s.statut === 'a_examiner' || expiree ? 'danger' : s.statut === 'ok' ? 'ok' : 'attente';
  return h('div', { class: `notice ${ton}` },
    h('strong', {}, SMILE_STATUTS[s.statut] || s.statut),
    s.code ? h('p', {}, `Code ${s.code}${s.texte ? ` : ${s.texte}` : ''}`) : null,
    s.erreur ? h('p', { class: 'help' }, s.erreur) : null,
    expiree ? h('p', {}, '❌ Pièce expirée.') : null,
    lus.length ? h('dl', { class: 'facts' }, lus.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))) : null,
    Object.keys(s.actions || {}).length ? h('ul', { class: 'help' }, Object.entries(s.actions).map(([k, v]) => h('li', {}, `${k.replace(/_/g, ' ')} : ${v}`))) : null,
    h('p', { class: 'help' }, 'Comparez le nom et le numéro lus avec ceux déclarés. Avis consultatif : la décision vous revient.'));
}

// Transparence : qui a consulté mon dossier d'identité (organisation et date, jamais le nom de l'agent).
const dateHeureFr = (d) => new Date(d.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const ICONES_ACCES = { plateforme: '🛠️', prestataire: '🔐' };
function blocAcces() {
  const liste = h('div', {}, h('div', { class: 'card skeleton' }));
  const signaler = (a) => async (e) => {
    if (!confirm(`Signaler cette consultation comme anormale ?\n${a.nom} ${a.quoi}, le ${dateHeureFr(a.quand)}.`)) return;
    e.target.disabled = true;
    try {
      await api('/api/compte/acces/signalement', { method: 'POST', body: JSON.stringify({ nom: a.nom, quoi: a.quoi, quand: a.quand }) });
      toast('Signalement envoyé à l\'équipe de la plateforme.');
      e.target.textContent = 'Signalé';
    } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
  };
  api('/api/compte/acces').then((acces) => liste.replaceChildren(acces.length
    ? h('ul', { class: 'journal-liste' }, acces.map((a) => h('li', {},
      h('span', { class: 'meta' }, dateHeureFr(a.quand)), ` ${ORGS[a.type]?.[0] || ICONES_ACCES[a.type] || '🏛'} `, h('strong', {}, a.nom), ` ${a.quoi} `,
      h('button', { class: 'link', type: 'button', onclick: signaler(a) }, 'Signaler'))))
    : h('p', { class: 'help' }, 'Personne n\'a encore consulté votre dossier.')))
    .catch((e) => liste.replaceChildren(h('p', { class: 'help' }, e.message)));
  return h('section', {}, h('h2', { class: 'section-title' }, '🔍 Qui a consulté mon dossier'),
    h('p', { class: 'help' }, 'Chaque consultation est enregistrée. Une consultation vous semble anormale ? Signalez-la : l\'équipe de la plateforme est prévenue.'),
    liste);
}

// L'adresse affichée suit la vue : le lien « Publier un avis » fonctionne ensuite.
function allerIdentite() {
  history.replaceState(null, '', '#/identite');
  return vueIdentite();
}

async function vueIdentite() {
  setTitle('Vérifier mon identité');
  const page = h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, '🪪 Vérifier mon identité'),
    h('p', { class: 'lead' }, 'Obligatoire pour publier un avis. Une seule fois, gratuit, environ 3 minutes.'),
    h('p', { class: 'help' }, 'Pourquoi ? Pour qu\'aucune personne mal intentionnée ne publie un faux avis afin de récupérer un enfant. '
      + 'Vos documents sont chiffrés ; seuls l\'équipe de vérification et, pour une disparition, la Police ou la Gendarmerie peuvent les voir.'));
  $main.replaceChildren(page);
  const compte = await monCompte();
  if (!compte) return page.append(blocConnexion(() => vueIdentite()));
  if (compte.identite === 'verifie') {
    return page.append(h('div', { class: 'notice ok' }, h('strong', {}, `✅ Identité vérifiée : ${compte.nom}`),
      h('p', {}, h('a', { class: 'btn btn-primary', href: '#/nouveau' }, 'Publier un avis'))), blocAcces());
  }
  if (compte.identite === 'en_attente') {
    return page.append(h('div', { class: 'notice attente' }, h('strong', {}, '⏳ Vérification en cours (24 h au plus)'),
      h('p', {}, 'Vous pouvez déjà publier : vos avis seront mis en ligne dès la validation. Disparition urgente ? Appelez le 17 : la police peut publier immédiatement.'),
      h('p', {}, h('a', { class: 'btn btn-primary', href: '#/nouveau' }, 'Préparer un avis'))), blocAcces());
  }
  if (compte.identite === 'refuse') {
    page.append(h('div', { class: 'notice danger' }, h('strong', {}, 'Vérification refusée'), h('p', {}, `Motif : ${compte.identite_motif}. Vous pouvez recommencer.`)), blocAcces());
  }
  page.append(h('p', { class: 'help' }, 'Vous avez trouvé un enfant ou une personne égarée ? Pas besoin de vérification : ', h('a', { href: '#/visage' }, 'signalez-la ici'), '.'));

  const max18 = new Date(Date.now() - 18 * 365.25 * 864e5).toISOString().slice(0, 10);
  const type = h('select', { name: 'piece_type', required: true }, Object.entries(PIECES).map(([v, t]) => h('option', { value: v }, t)));
  const slots = Object.fromEntries(Object.keys(IMAGES_IDENTITE).map((cle) => [cle, slotPhoto(cle, ['recto', 'verso'].includes(cle) ? 'environment' : 'user')]));
  const majVerso = () => { slots.verso.el.hidden = type.value === 'passeport'; };
  type.addEventListener('change', majVerso);
  majVerso();
  const consent = h('input', { type: 'checkbox', name: 'consentement', required: true });
  const envoyer = h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Envoyer pour vérification');
  const form = h('form', { class: 'form', novalidate: true },
    h('h2', { class: 'section-title' }, '1. Vos informations'),
    champ('Prénom et nom (comme sur la pièce)', h('input', { name: 'nom', required: true, minlength: 5, maxlength: 80, autocomplete: 'name', value: compte.nom })),
    champ('Date de naissance', h('input', { name: 'naissance', type: 'date', required: true, max: max18 }), 'Il faut être majeur.'),
    champ('Adresse', h('input', { name: 'adresse', required: true, minlength: 5, maxlength: 200, autocomplete: 'street-address', placeholder: 'Ex. : Rue 10, villa 25' })),
    champ('Quartier et ville', h('input', { name: 'ville', required: true, minlength: 2, maxlength: 80, placeholder: 'Ex. : Médina, Dakar' })),
    champ('Type de pièce', type),
    champ('Numéro de la pièce', h('input', { name: 'piece_numero', required: true, minlength: 5, maxlength: 40, autocapitalize: 'characters', autocomplete: 'off' })),
    h('h2', { class: 'section-title' }, '2. Votre pièce d\'identité'),
    h('div', { class: 'visage-slots' }, slots.recto.el, slots.verso.el),
    h('h2', { class: 'section-title' }, '3. Votre visage'),
    h('p', { class: 'help' }, 'Trois photos prises maintenant, par vous. Elles prouvent que vous êtes une vraie personne et la titulaire de la pièce.'),
    h('div', { class: 'visage-slots trois' }, slots.selfie.el, slots.profil.el, slots.tenue.el),
    h('label', { class: 'consent' }, consent, h('span', {},
      'J\'accepte que ces données soient conservées chiffrées comme garantie et transmises aux autorités en cas d\'enquête. '
      + (compte.verification_externe ? `Ma pièce et mon selfie sont aussi contrôlés par ${compte.verification_externe}, prestataire de vérification d'identité. ` : '')
      + 'Une fausse déclaration ou un faux avis expose à des poursuites.')),
    envoyer);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    form.querySelectorAll('[aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid'));
    const data = Object.fromEntries(['nom', 'naissance', 'adresse', 'ville', 'piece_type', 'piece_numero'].map((n) => [n, form.elements[n].value]));
    const requis = Object.keys(slots).filter((cle) => !(cle === 'verso' && type.value === 'passeport'));
    const manquante = requis.find((cle) => !slots[cle].valeur());
    if (manquante) return toast(`Photo manquante : ${IMAGES_IDENTITE[manquante][1]}.`, 'error');
    if (!consent.checked) return toast('Cochez la case d\'accord pour continuer.', 'error');
    for (const cle of requis) data[cle] = slots[cle].valeur();
    data.consentement = true;
    envoyer.disabled = true;
    envoyer.textContent = 'Contrôle des photos… (quelques secondes)';
    try {
      await api('/api/identite', { method: 'POST', body: JSON.stringify(data) });
      compteP = null;
      toast('Dossier envoyé. Vous serez prévenu par SMS.', 'success');
      vueIdentite();
    } catch (err) {
      if (err.data?.connexion) { compteP = null; return vueIdentite(); }
      if (err.data?.etape) slots[err.data.etape]?.refaire();
      (err.data?.champs || []).forEach((n) => (slots[n] ? slots[n].refaire() : form.elements[n]?.setAttribute('aria-invalid', 'true')));
      toast(err.message, 'error');
    } finally {
      envoyer.disabled = false;
      envoyer.textContent = 'Envoyer pour vérification';
    }
  });
  page.append(form);
}

// ---------- Vue : j'ai trouvé une personne (recherche par visage, citoyens identifiés) ----------
async function vueVisage() {
  setTitle('J\'ai trouvé une personne');
  const page = h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, '🧒 J\'ai trouvé une personne'),
    h('p', { class: 'lead' }, 'Un enfant ou une personne égarée ? Vérifiez en 1 minute si sa famille la recherche.'),
    h('div', { class: 'notice attente' },
      h('strong', {}, 'D\'abord, sa sécurité'),
      h('ol', { class: 'etapes' },
        h('li', {}, 'Restez avec elle dans un lieu public, à la vue de tous.'),
        h('li', {}, 'Appelez le ', h('a', { href: 'tel:116' }, '116'), ' (enfant) ou le ', h('a', { href: 'tel:17' }, '17'), ' (police) si vous le pouvez.'),
        h('li', {}, 'Ne publiez jamais sa photo sur les réseaux sociaux.'))));
  $main.replaceChildren(page);
  const compte = await monCompte();
  if (!compte) {
    page.append(h('p', { class: 'help' }, 'Pour protéger les enfants, seule une personne identifiée peut faire cette recherche.'),
      blocConnexion(() => vueVisage()));
    return;
  }

  const photos = [null, null];
  const zone = h('div', { 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn btn-primary block', type: 'button', disabled: true }, '🔎 Rechercher parmi les avis');
  const slot = (i) => {
    const input = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'visually-hidden', 'aria-label': `Photo ${i + 1} du visage` });
    const label = h('label', { class: 'visage-slot' }, h('span', { class: 'slot-vide' }, `Photo ${i + 1}`), input);
    input.addEventListener('change', async () => {
      const f = input.files[0];
      input.value = '';
      if (!f) return;
      try {
        photos[i] = await compresserPhoto(f);
        label.firstChild.replaceWith(h('img', { src: photos[i].miniature, alt: `Photo ${i + 1}` }));
        label.classList.remove('a-refaire');
        btn.disabled = !photos.every(Boolean);
        zone.replaceChildren();
      } catch { toast('Image illisible. Reprenez la photo.', 'error'); }
    });
    const reset = () => { photos[i] = null; label.firstChild.replaceWith(h('span', { class: 'slot-vide' }, `Reprendre la photo ${i + 1}`)); label.classList.add('a-refaire'); btn.disabled = true; };
    return { label, reset };
  };
  const slots = [slot(0), slot(1)];

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    zone.replaceChildren(h('p', { class: 'help' }, 'Comparaison en cours… (quelques secondes)'));
    try {
      const r = await api('/api/visage/recherche', { method: 'POST', body: JSON.stringify({ photos: photos.map((p) => p.photo) }) });
      zone.replaceChildren(r.resultat ? resultat(r.resultat) : aucun(r.ambigu));
      zone.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      if (e.data?.connexion) { compteP = null; return vueVisage(); }
      if (e.data?.qualite) (e.data.photo ? [slots[e.data.photo - 1]] : slots).forEach((s) => s.reset());
      zone.replaceChildren(h('p', { class: 'notice danger' }, e.message));
    } finally { btn.disabled = !photos.every(Boolean); }
  });

  const signaler = (cible) => h('button', { class: 'btn btn-primary', onclick: () => zone.replaceChildren(formTrouve(cible)) },
    cible ? '✅ Oui, c\'est bien elle / lui' : '📣 Signaler la personne trouvée');

  function resultat(a) {
    const faits = [
      a.age != null && `${a.age} ans`, a.sexe && (a.sexe === 'F' ? 'fille / femme' : 'garçon / homme'),
      a.taille_cm && `${a.taille_cm} cm`, `disparu(e) le ${dateFr(a.date_evenement)} à ${a.ville}`,
    ].filter(Boolean).join(' · ');
    return h('section', { class: 'card resultat-visage' },
      h('p', { class: 'kicker' }, '⚠️ Correspondance probable : à vérifier'),
      h('div', { class: 'comparaison' },
        h('figure', {}, h('img', { src: photos[0].miniature, alt: 'Votre photo' }), h('figcaption', {}, 'Votre photo')),
        h('figure', {}, photoEl(a, 'cand-img'), h('figcaption', {}, 'Avis de recherche'))),
      h('h2', {}, a.titre),
      h('p', { class: 'meta' }, faits),
      a.vetements && h('p', { class: 'meta' }, `Vêtements : ${a.vetements}`),
      h('div', { class: 'notice' },
        h('strong', {}, 'Vérifiez avant de répondre'),
        h('ul', {},
          h('li', {}, 'L\'âge, la taille et les signes particuliers correspondent-ils ?'),
          h('li', {}, 'Demandez-lui son prénom et celui de ses parents.'),
          h('li', {}, 'Un visage peut ressembler à un autre : en cas de doute, répondez « Non ».'))),
      h('div', { class: 'actions' },
        signaler(a),
        h('button', { class: 'btn btn-ghost', onclick: async (e) => {
          e.currentTarget.disabled = true;
          await api('/api/visage/erreur', { method: 'POST', body: JSON.stringify({ avis_id: a.id }) }).catch(() => {});
          zone.replaceChildren(aucun(false, 'Merci. '));
        } }, '❌ Non, ce n\'est pas la même personne')),
      h('p', { class: 'help' }, h('a', { href: `#/avis/${a.id}` }, 'Voir l\'avis complet')));
  }

  function aucun(ambigu, prefixe = '') {
    return h('section', { class: 'notice' },
      h('strong', {}, ambigu ? 'Plusieurs avis se ressemblent : impossible d\'être certain.' : `${prefixe}Aucun avis ne correspond avec certitude.`),
      h('p', {}, 'Cela ne veut pas dire que personne ne la cherche : sa famille n\'a peut-être pas encore publié d\'avis. '
        + 'Signalez-la : les autorités comparent son visage avec tous les signalements et vous rappellent.'),
      h('div', { class: 'actions' }, signaler(null), h('a', { class: 'btn btn-ghost', href: 'tel:17' }, '📞 Appeler le 17')));
  }

  function formTrouve(cible) {
    const loc = champLocalite('ville', 'Où est la personne maintenant ?');
    const lieu = h('input', { name: 'lieu', maxlength: 160, placeholder: 'Ex. : devant la pharmacie du marché' });
    const message = h('textarea', { name: 'description', required: true, minlength: 10, maxlength: 3000, rows: 3,
      placeholder: 'Comment va-t-elle ? Que dit-elle ? Où l\'attendez-vous ?' });
    const partager = h('input', { type: 'checkbox', name: 'partager_tel' });
    const envoyer = h('button', { class: 'btn btn-primary block', type: 'submit' }, cible ? 'Prévenir la famille et les autorités' : 'Prévenir les autorités');
    const form = h('form', { class: 'form', novalidate: true },
      h('h2', {}, cible ? `Prévenir la famille de « ${cible.titre} »` : 'Signaler la personne trouvée'),
      loc.el,
      champ('Précisions sur le lieu', lieu),
      champ('Message', message),
      cible && h('label', { class: 'consent' }, partager,
        h('span', {}, `Donner mon numéro (${compte.telephone}) à la famille, vérifiée par les autorités, pour qu'elle m'appelle.`)),
      h('p', { class: 'help' }, 'Votre signalement est confidentiel : seuls la famille et les autorités le voient.'),
      envoyer);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const z = loc.valeur();
      if (!z) { form.ville.setAttribute('aria-invalid', 'true'); form.ville.focus(); return toast('Indiquez où se trouve la personne.', 'error'); }
      if (message.value.trim().length < 10) { message.focus(); return toast('Message trop court (10 caractères minimum).', 'error'); }
      envoyer.disabled = true;
      try {
        await api('/api/avis', { method: 'POST', body: JSON.stringify({
          type: 'personne', statut: 'trouve', titre: (cible ? `Ressemble à : ${cible.titre}` : 'Personne trouvée').slice(0, 120),
          description: message.value, ville: z.label.slice(0, 80), lieu: lieu.value, lat: z.lat, lng: z.lng,
          date_evenement: new Date().toISOString().slice(0, 10), contact_nom: compte.nom.slice(0, 80), contact_tel: compte.telephone,
          contact_public: false, photo: photos[0].photo, miniature: photos[0].miniature,
          correspond_a: cible?.id, partager_tel: partager.checked,
        }) });
        zone.replaceChildren(h('section', { class: 'notice ok' },
          h('strong', {}, cible ? '✅ La famille et les autorités sont prévenues.' : '✅ Les autorités sont prévenues.'),
          h('p', {}, 'Restez avec la personne si vous le pouvez, dans un lieu public. Ne la confiez qu\'à la police ou à une famille dont l\'identité a été vérifiée.'),
          h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: 'tel:17' }, '📞 Appeler le 17'), h('a', { class: 'btn btn-ghost', href: '#/mes-avis' }, 'Mes avis'))));
      } catch (err) {
        envoyer.disabled = false;
        if (err.data?.connexion) { compteP = null; return vueVisage(); }
        toast(err.message, 'error');
      }
    });
    return form;
  }

  page.append(
    h('h2', { class: 'section-title' }, '📷 Deux photos de son visage'),
    h('p', { class: 'help' }, 'De face, à environ 1 mètre, à la lumière, une seule personne sur la photo. Prenez-les l\'une après l\'autre.'),
    h('div', { class: 'visage-slots' }, slots.map((s) => s.label)),
    btn,
    h('p', { class: 'help' }, '🔒 Les photos ne sont pas conservées. La recherche porte seulement sur les avis vérifiés par les autorités. '
      + 'Elle est enregistrée avec votre identité, et les autorités sont prévenues en cas de correspondance.'),
    zone);
}

// ---------- Rapprochements (autorités et admin) ----------
// Une distance de visage n'est qu'un indice : deux personnes différentes peuvent se ressembler.
const libelleVisage = (d) => (d < 0.4 ? 'visage très ressemblant' : d < 0.45 ? 'visage ressemblant' : 'visage peut-être ressemblant');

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
          !p.verifie && h('span', { class: 'official attente' }, '⏳ Déclarant non vérifié'),
          p.visage_distance != null && h('span', { class: `score-pill visage ${p.visage_distance < 0.45 ? 'fort' : ''}` }, `🧑 ${libelleVisage(p.visage_distance)}`),
          h('button', { class: 'btn btn-success small', onclick: async (e) => {
            if (!confirm(`Confirmer que la personne trouvée correspond à « ${p.titre} » ?\n\nVérifiez d'abord l'identité en personne : une ressemblance ne suffit jamais. La famille sera prévenue et devra confirmer.`)) return;
            e.currentTarget.disabled = true;
            try {
              await api(url, { method: 'POST', headers, body: JSON.stringify({ perdu_id: p.id, trouve_id: t.id }) });
              toast('Famille prévenue : elle doit confirmer sur le site.', 'success');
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
function boutonSuivre(id) {
  const btn = h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => {
    btn.disabled = true;
    try {
      const sub = await obtenirAbonnement();
      await api(`/api/avis/${id}/suivre`, { method: 'POST', headers: enTetesAcces(id), body: JSON.stringify({ abonnement: sub.toJSON() }) });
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
    // Clé valide : reste le second facteur (numéro administrateur vérifié par SMS).
    if (e.data?.connexion) return page.append(h('p', { class: 'notice attente' }, e.message), blocConnexion(() => vueAdmin()));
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
  const bloquer = (a) => a.user_id && bouton('Bloquer le compte', 'btn-danger', async () => {
    if (!confirm(`Bloquer le compte ${a.compte_tel} ? Il ne pourra plus se connecter ni publier.`)) return;
    await api(`/api/admin/utilisateurs/${a.user_id}`, opts('POST', { bloque: true })); toast('Compte bloqué.'); vueAdmin();
  });
  const ligne = (a, meta, ...boutons) => h('div', { class: 'admin-row' },
    photoEl(a, 'admin-img', true),
    h('div', { class: 'admin-info' },
      h('a', { href: `#/avis/${a.id}` }, a.titre),
      h('p', { class: 'meta' }, `${a.prive ? '🔒 Confidentiel · ' : ''}${a.verifie ? '' : '⏳ En attente · '}${TYPES[a.type]} · ${statutLabel(a)} · ${a.ville} · ${a.contact_tel}`),
      a.compte_tel && h('p', { class: 'meta' }, `Compte : ${a.compte_nom} · ${a.compte_tel}${a.lien ? ` · ${LIENS[a.lien] || a.lien}` : ''}`),
      meta && h('p', { class: 'meta warn' }, meta)),
    h('div', { class: 'actions' }, boutons));

  // Avis signalés ou masqués par une autorité
  page.append(h('h2', {}, 'Avis signalés ou masqués'),
    h('p', { class: 'help' }, '« Rétablir » remet l\'avis en ligne et le protège contre les faux signalements.'),
    h('div', { class: 'admin-list' }, avis.length
      ? avis.map((a) => ligne(a, `${a.masque ? '🚫 Masqué par une autorité · ' : ''}${a.signalements} signalement(s)`, valider(a, 'Rétablir'), cloturer(a), supprimer(a), bloquer(a)))
      : h('p', { class: 'empty' }, 'Aucun avis signalé. 🎉')));

  // Personnes trouvées à rapprocher des disparitions
  page.append(h('h2', { class: 'section-title' }, '🔎 Personnes trouvées à rapprocher'),
    h('p', { class: 'help' }, 'Signalements confidentiels comparés aux avis de disparition (sexe, âge, taille, lieu, dates).'),
    blocRapprochements('/api/admin/rapprochements', { 'X-Admin': cle }, vueAdmin));

  // Identités à vérifier : images chargées avec la clé admin (jamais d'URL publique).
  const identites = h('div', { class: 'admin-list' }, h('div', { class: 'card skeleton' }));
  page.append(h('h2', { class: 'section-title' }, '🪪 Identités à vérifier'),
    h('p', { class: 'help' }, 'Comparez le selfie, la pièce et la photo avec la pièce. Vérifiez nom, âge et adresse. En cas de doute, refusez : un faux compte peut servir à enlever un enfant.'),
    identites);
  const imageAdmin = (id) => (cleImg) => fetch(`/api/admin/identites/${id}/images/${cleImg}`, { headers: { 'X-Admin': cle } })
    .then((r) => (r.ok ? r.blob() : Promise.reject())).then((b) => URL.createObjectURL(b));
  api('/api/admin/identites', opts('GET')).then((liste) => identites.replaceChildren(...(liste.length
    ? liste.map((i) => h('article', { class: 'card identite-carte' },
      blocIdentite(i, imageAdmin(i.user_id)),
      i.avis_en_attente > 0 && h('p', { class: 'meta' }, `${i.avis_en_attente} avis en attente de cette identité.`),
      h('div', { class: 'actions' },
        bouton('✅ Identité vérifiée', 'btn-success', async () => {
          if (!confirm(`Confirmer l'identité de ${i.donnees.nom} ? Ses avis en attente seront publiés (sauf disparitions : Police).`)) return;
          await api(`/api/admin/identites/${i.user_id}`, opts('POST', { decision: 'verifie' })); toast('Identité vérifiée.', 'success'); vueAdmin();
        }),
        bouton('🚫 Refuser', 'btn-danger', async () => {
          const motif = prompt('Motif du refus (envoyé par SMS) :');
          if (!motif || !motif.trim()) return;
          await api(`/api/admin/identites/${i.user_id}`, opts('POST', { decision: 'refuse', motif: motif.trim() })); toast('Identité refusée.'); vueAdmin();
        }))))
    : [h('p', { class: 'empty' }, 'Aucune identité en attente. 🎉')]))).catch((e) => identites.replaceChildren(h('p', { class: 'help' }, e.message)));

  // Nouveaux avis à vérifier
  const nouveaux = h('div', { class: 'admin-list' }, h('div', { class: 'card skeleton' }));
  page.append(h('h2', { class: 'section-title' }, 'Nouveaux avis à vérifier'),
    h('p', { class: 'help' }, 'Vérifiez la cohérence, la photo et les informations sur les mineurs. Une disparition « en attente » n\'est publiée qu\'après vérification de l\'identité du déclarant.'),
    nouveaux);
  api('/api/admin/nouveaux', opts('GET')).then((liste) => nouveaux.replaceChildren(...(liste.length
    ? liste.map((a) => ligne(a, a.type === 'personne' && a.age != null && a.age < 18 ? '🧒 Mineur : vérifiez photo et informations' : '',
      valider(a, a.verifie ? '✓ Vérifier' : '✓ Vérifier et publier'), cloturer(a), supprimer(a), bloquer(a)))
    : [h('p', { class: 'empty' }, 'Tout est vérifié. 🎉')]))).catch((e) => nouveaux.replaceChildren(h('p', { class: 'help' }, e.message)));

  // Enquêtes en cours : consultations masquées au citoyen. Contrôle des abus : l'admin peut clore.
  const enquetes = h('div', { class: 'zones' });
  async function chargerEnquetes() {
    const liste = await api('/api/admin/enquetes', opts('GET'));
    enquetes.replaceChildren(...(liste.length ? liste.map((e) => h('div', { class: 'zone-row' },
      h('div', {}, h('strong', {}, `${e.org_nom} · ${telLocal(e.agent)}`),
        h('p', { class: 'meta' }, `Compte ${e.user_id}${e.avis_id ? ` · avis ${e.avis_id}` : ''} · du ${dateFr(e.debut)} au ${dateFr(e.fin)}`),
        h('p', { class: 'meta' }, `Motif : ${e.motif}`)),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost small', onclick: action(async () => {
        if (!confirm('Clore cette enquête ? Le citoyen verra de nouveau les consultations masquées.')) return;
        await api(`/api/admin/enquetes/${e.id}/clore`, opts('POST', {}));
        toast('Enquête close (journalisé).');
        chargerEnquetes();
      }) }, 'Clore'))))
      : [h('p', { class: 'help' }, 'Aucune enquête en cours.')]));
  }
  page.append(h('h2', { class: 'section-title' }, '🔒 Enquêtes en cours'),
    h('p', { class: 'help' }, 'Consultations de la Police et de la Gendarmerie masquées au citoyen (30 jours, renouvelables). Vérifiez que chaque motif est réel.'),
    enquetes);
  chargerEnquetes().catch((e) => enquetes.replaceChildren(h('p', { class: 'help' }, e.message)));

  // Surveillance : consultations sensibles des autorités (plafond par agent sur 24 h).
  const surveillance = h('div', { class: 'zones' });
  async function chargerSurveillance() {
    const liste = await api('/api/admin/surveillance', opts('GET'));
    surveillance.replaceChildren(...(liste.length ? liste.map((l) => h('div', { class: `zone-row${l.bloque ? ' alerte' : ''}` },
      h('div', {}, h('strong', {}, l.acteur.replace(/^org:\d+ /, '')),
        h('p', { class: 'meta' }, `${l.bloque ? '🚨 Limite atteinte · ' : ''}${l.n} / ${l.plafond} ${l.libelle} en 24 h`)),
      l.bloque && h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost small', onclick: action(async () => {
        if (!confirm(`Lever la limite pour ${l.acteur} ? Vérifiez d'abord auprès de son service que ces consultations sont justifiées.`)) return;
        await api('/api/admin/plafonds', opts('POST', { acteur: l.acteur, action: l.action }));
        toast('Limite levée (journalisé).');
        chargerSurveillance();
      }) }, 'Lever la limite'))))
      : [h('p', { class: 'help' }, 'Aucune consultation sensible depuis 24 h.')]));
  }
  page.append(h('h2', { class: 'section-title' }, '🛰️ Surveillance des autorités (24 h)'),
    h('p', { class: 'help' }, 'Dossiers d\'identité, avis confidentiels et recherches par visage, par agent. Au-delà de la limite, l\'accès est bloqué et vous êtes prévenu par SMS.'),
    surveillance);
  chargerSurveillance().catch((e) => surveillance.replaceChildren(h('p', { class: 'help' }, e.message)));

  // Journal des actions sensibles (accès aux données confidentielles, recherches par visage…)
  const journalEl = h('div', { class: 'journal' }, h('div', { class: 'card skeleton' }));
  const integrite = h('div', { 'aria-live': 'polite' });
  page.append(h('h2', { class: 'section-title' }, '📜 Journal des actions sensibles'), integrite, journalEl);
  api('/api/admin/journal/integrite', opts('GET')).then((r) => integrite.replaceChildren(h('p', { class: `notice ${r.ok ? 'ok' : 'danger'}` }, r.ok
    ? `🔒 Journal intact : ${r.lignes} actions scellées, aucune modification.`
    : `🚨 Journal modifié : chaîne rompue à l'action n° ${r.rupture}. Prévenez immédiatement le responsable sécurité.`))).catch(() => {});
  api('/api/admin/journal', opts('GET')).then((liste) => journalEl.replaceChildren(liste.length
    ? h('ul', { class: 'journal-liste' }, liste.map((j) => h('li', {},
      h('span', { class: 'meta' }, `${dateFr(j.cree_le)} · ${j.acteur}`), ` ${j.action}`,
      j.avis_id ? [' · ', h('a', { href: `#/avis/${j.avis_id}` }, `avis ${j.avis_id}`)] : '', j.detail ? ` · ${j.detail}` : '')))
    : h('p', { class: 'empty' }, 'Aucune action enregistrée.'))).catch((e) => journalEl.replaceChildren(h('p', { class: 'help' }, e.message)));

  // Organisations partenaires
  const acces = h('div', { 'aria-live': 'polite' });
  function montrerAcces(identifiant, motdepasse) {
    const texte = `Plateforme Avis de recherche — accès autorités\n${location.origin}/#/pro\nIdentifiant : ${identifiant}\nMot de passe : ${motdepasse}\nConnexion : code SMS envoyé au portable de l'agent.`;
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
        h('p', { class: 'meta' }, `${o.identifiant} · ${o.zone}${o.rayon_km ? ` (${o.rayon_km} km)` : ''} · ${o.telephone}${o.actif ? '' : ' · DÉSACTIVÉE'}`),
        h('p', { class: 'meta' }, o.agents.length ? `📱 Agents : ${o.agents.map(telLocal).join(', ')}` : '⚠️ Aucun agent : connexion impossible')),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost small', onclick: action(async () => {
          const v = prompt(`Portables des agents de ${o.nom} (séparés par des virgules). Un numéro retiré perd l'accès immédiatement.`, o.agents.map(telLocal).join(', '));
          if (v === null) return;
          await api(`/api/admin/organisations/${o.id}`, opts('POST', { agents: v }));
          toast('Agents enregistrés.');
          chargerOrgs();
        }) }, 'Agents'),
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
    champ('Portables personnels des agents', h('textarea', { name: 'agents', required: true, rows: 2, placeholder: '77 000 00 01, 78 000 00 02' }),
      'Chaque connexion exige un code SMS envoyé à l\'un de ces numéros. Vérifiez chaque agent.'),
    h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Créer l\'accès'));
  majZone();
  form.addEventListener('submit', action(async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const z = loc.valeur();
    if (rayon.value && (!z || !form.zone_org.value.trim())) { form.zone_org.focus(); throw new Error('Choisissez la zone de compétence.'); }
    const r = await api('/api/admin/organisations', opts('POST', {
      nom: d.nom, type: d.type, telephone: d.telephone, identifiant: d.identifiant, agents: d.agents,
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
  // Second facteur : code SMS envoyé au portable personnel de l'agent.
  const tel = h('input', { name: 'telephone', type: 'tel', required: true, autocomplete: 'tel', inputmode: 'tel', placeholder: '77 000 00 00' });
  const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '123456' });
  const etapeCode = champ('Code reçu par SMS', code, 'Valable 10 minutes. Ne le donnez à personne.');
  etapeCode.hidden = true; // pas « required » : un champ caché obligatoire bloquerait l'envoi
  const btn = h('button', { class: 'btn btn-primary block', type: 'submit' }, 'Recevoir le code par SMS');
  const form = h('form', { class: 'form' }, champ('Identifiant', id), champ('Mot de passe', mdp),
    champ('Votre portable d\'agent', tel, 'Numéro personnel enregistré par l\'équipe de la plateforme.'), etapeCode, btn);
  const recommencer = () => { etapeCode.hidden = true; btn.textContent = 'Recevoir le code par SMS'; };
  for (const el of [id, mdp, tel]) el.addEventListener('input', recommencer);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const r = await api('/api/pro/connexion', { method: 'POST', body: JSON.stringify({
        identifiant: id.value, motdepasse: mdp.value, telephone: tel.value, ...(!etapeCode.hidden && { code: code.value }) }) });
      if (r.code_envoye) {
        etapeCode.hidden = false;
        btn.textContent = 'Se connecter';
        toast(`Code envoyé au ${telLocal(r.telephone)}.`);
        code.focus();
      } else vuePro();
    } catch (err) {
      toast(err.message, 'error');
      if (err.data?.agent) tel.focus();
    }
    btn.disabled = false;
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

  const verificateur = ORG_VERIFICATEURS.includes(org.type);
  const sensibleOrg = ORG_SENSIBLES.includes(org.type);
  async function suivi(a, action, message, extra = {}) {
    const r = await api(`/api/pro/avis/${a.id}/suivi`, { method: 'POST', body: JSON.stringify({ action, message, ...extra }) });
    toast(r.alertes ? `Enregistré · ${r.alertes} alerte(s) envoyée(s).` : 'Suivi enregistré.', 'success');
    charger();
  }

  function ligne(a) {
    const enAttente = !a.verifie && !a.masque;
    const action = h('select', { 'aria-label': `Action pour ${a.titre}` },
      Object.entries(SUIVIS).map(([v, [i, t]]) => h('option', { value: v }, `${i} ${t}`)));
    const message = h('input', { maxlength: 500, placeholder: 'Message public (motif obligatoire pour masquer)', 'aria-label': 'Message' });
    const form = h('form', { class: 'suivi-form' }, action, message, h('button', { class: 'btn btn-primary small' }, 'Enregistrer'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (action.value === 'masque' && !confirm('Masquer cet avis au public ? L\'administrateur sera informé.')) return;
      try { await suivi(a, action.value, message.value); } catch (err) { toast(err.message, 'error'); }
    });
    // Disparition déclarée par un citoyen : rien n'est public avant vérification par une autorité.
    const publier = (identite) => h('button', { class: 'btn btn-success small', onclick: async (e) => {
      if (!confirm('Vous avez vérifié l\'identité du déclarant et son lien avec la personne ?\n\nL\'avis sera publié et les alertes envoyées.')) return;
      e.currentTarget.disabled = true;
      try { await suivi(a, 'verifie', 'Identité du déclarant vérifiée par les autorités.', identite ? { identite: true } : {}); }
      catch (err) { e.currentTarget.disabled = false; toast(err.message, 'error'); }
    } }, identite ? '✅ Identité contrôlée : publier' : '✅ Vérifié : publier');
    // Dossier d'identité du déclarant (pièce, selfies, adresse) : consultation journalisée.
    const dossier = h('div', { class: 'identite-panneau' });
    // Enquête (Police, Gendarmerie) : nos consultations sont masquées au déclarant pendant 30 jours.
    const blocEnquete = (enquete) => {
      const zone = h('div', {});
      const rendre = (e) => zone.replaceChildren(
        e && h('p', { class: 'notice attente' }, `🔒 Enquête en cours (${e.org_nom}) jusqu'au ${dateFr(e.fin)} : les consultations de la Police et de la Gendarmerie sont masquées au déclarant.`),
        h('button', { class: 'btn btn-ghost small', onclick: async () => {
          const motif = prompt(`${e ? 'Prolonger l\'enquête de 30 jours.' : 'Ouvrir une enquête : vos consultations seront masquées au déclarant pendant 30 jours. L\'administrateur en est informé.'}\n\nMotif et référence (PV, procédure) :`);
          if (!motif?.trim()) return;
          try {
            rendre(await api(`/api/pro/avis/${a.id}/enquete`, { method: 'POST', body: JSON.stringify({ motif: motif.trim() }) }));
            toast('Enquête enregistrée (journalisée).');
          } catch (err) { toast(err.message, 'error'); }
        } }, e ? '🔒 Prolonger l\'enquête (30 jours)' : '🔒 Ouvrir une enquête'));
      rendre(enquete);
      return zone;
    };
    const voirDossier = h('button', { class: 'btn btn-ghost small', onclick: async () => {
      voirDossier.disabled = true;
      try {
        const i = await api(`/api/pro/avis/${a.id}/identite`);
        dossier.replaceChildren(blocIdentite(i, (cle) => `/api/pro/avis/${a.id}/identite/images/${cle}`),
          ORG_SUSPECTS.includes(org.type) && blocEnquete(i.enquete),
          i.statut === 'en_attente' && h('div', { class: 'actions' }, publier(true)));
      } catch (err) { voirDossier.disabled = false; toast(err.message, 'error'); }
    } }, '🪪 Voir la pièce d\'identité du déclarant');
    const sansIdentite = a.user_id && !['en_attente', 'verifie'].includes(a.identite_statut);
    const verification = enAttente && verificateur && h('div', { class: 'notice attente' },
      h('strong', {}, '⏳ Disparition à vérifier avant publication'),
      h('p', {}, 'Contrôlez la pièce d\'identité et les selfies du déclarant, appelez-le, vérifiez son lien avec la personne (livret de famille). En cas de doute, ne publiez pas : un faux avis peut servir à retrouver un enfant pour lui nuire.'),
      sansIdentite && h('p', { class: 'meta warn' }, '⚠️ Déclarant sans identité vérifiée : publication impossible.'),
      dossier,
      h('div', { class: 'actions' },
        a.user_id && !sansIdentite && voirDossier,
        (!a.user_id || a.identite_statut === 'verifie') && publier(false),
        h('button', { class: 'btn btn-danger small', onclick: async () => {
          const motif = prompt('Motif (faux avis, déclarant non joignable, pas de lien…) :');
          if (!motif || !motif.trim()) return;
          try { await suivi(a, 'masque', motif.trim()); } catch (err) { toast(err.message, 'error'); }
        } }, '🚫 Refuser')));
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
          enAttente && h('span', { class: 'official attente' }, '⏳ À vérifier'),
          !!a.a_confirmer && h('span', { class: 'official confirmer' }, '🎉 Attente confirmation famille'),
          !!a.prive && h('span', { class: 'official prive' }, '🔒 Confidentiel'),
          marqueOfficielle(a) && h('span', { class: 'official' }, marqueOfficielle(a))),
        a.masque ? h('strong', { class: 'pro-title' }, a.titre) : h('a', { href: `#/avis/${a.id}`, class: 'pro-title' }, a.titre),
        h('p', { class: 'meta' }, `${TYPES[a.type]} · ${a.type === 'personne' ? descPersonne(a) : a.ville} · ${dateFr(a.date_evenement)}`),
        a.vetements && h('p', { class: 'meta' }, `Vêtements : ${a.vetements}`),
        (a.immatriculation || a.numero_serie) && h('p', { class: 'meta' },
          [a.immatriculation && `Plaque : ${a.immatriculation}`, a.numero_serie && `N° de série : ${a.numero_serie}`].filter(Boolean).join(' · ')),
        h('p', { class: 'meta' }, `Contact : ${a.contact_nom} · `, h('a', { href: `tel:${telDigits(a.contact_tel)}` }, a.contact_tel)),
        a.compte_tel && h('p', { class: 'meta' }, `Compte vérifié par SMS : ${a.compte_nom} · `,
          h('a', { href: `tel:${telDigits(a.compte_tel)}` }, a.compte_tel), a.lien ? ` · lien : ${LIENS[a.lien] || a.lien}` : ''),
        a.reference_plainte && h('p', { class: 'meta' }, `Plainte : ${a.reference_plainte}`),
        a.signalements > 0 && h('p', { class: 'meta warn' }, `⚠️ ${a.signalements} signalement(s) d'internautes`),
        voirTemoins, temoins, verification),
      form);
  }

  // Citoyens identifiés ayant reconnu une personne recherchée : la police peut les rappeler.
  function blocCorrespondancesCitoyens() {
    const el = h('div', { class: 'journal' }, h('p', { class: 'help' }, 'Chargement…'));
    const LIB = { recherche_visage_citoyen: '🔎 Recherche avec correspondance', trouve_signale: '🧒 Déclare l\'avoir trouvée', visage_erreur_signalee: '❌ « Pas la même personne »' };
    api('/api/pro/correspondances-citoyens').then((liste) => el.replaceChildren(liste.length
      ? h('ul', { class: 'journal-liste' }, liste.map((j) => {
        const tel = /\+\d{8,15}/.exec(j.acteur)?.[0];
        return h('li', {},
          h('span', { class: 'meta' }, `${dateFr(j.quand)} · `), `${LIB[j.action]} · `,
          h('a', { href: `#/avis/${j.id}` }, j.titre), ` (${j.ville})`,
          tel && [' · Citoyen : ', h('a', { href: `tel:${tel}` }, tel)], j.detail ? ` · ${j.detail}` : '');
      }))
      : h('p', { class: 'help' }, 'Aucune correspondance ces 14 derniers jours.')))
      .catch((e) => el.replaceChildren(h('p', { class: 'help' }, e.message)));
    return el;
  }

  // Recherche par visage : réservée aux autorités habilitées, journalisée, résultats = simples pistes.
  function blocRechercheVisage() {
    const etatV = { statut: 'perdu' };
    const res = h('div', { class: 'visage-resultats', 'aria-live': 'polite' });
    const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      input.value = '';
      if (!f) return;
      res.replaceChildren(h('p', { class: 'help' }, 'Analyse du visage…'));
      try {
        const { photo } = await compresserPhoto(f);
        const r = await api('/api/pro/recherche-visage', { method: 'POST', body: JSON.stringify({ photo, statut: etatV.statut }) });
        if (r.qualite !== 'ok') return res.replaceChildren(h('p', { class: 'notice' }, r.conseil || 'Photo inexploitable.'));
        res.replaceChildren(
          h('p', { class: 'notice danger' }, '⚠️ Simple indice. Une ressemblance n\'est jamais une identification : vérifiez l\'identité (pièce, famille, témoins) avant toute décision.'),
          ...(r.resultats.length ? r.resultats.map((p) => h('article', { class: 'rappro-trouve' },
            photoEl(p, 'pro-img', true),
            h('div', {},
              h('a', { href: `#/avis/${p.id}`, class: 'pro-title' }, p.titre),
              h('p', { class: 'meta' }, `${descPersonne(p)} · ${dateFr(p.date_evenement)}${p.prive ? ' · 🔒 confidentiel' : ''}`),
              h('span', { class: `score-pill visage ${p.visage_distance < 0.45 ? 'fort' : ''}` }, `🧑 ${libelleVisage(p.visage_distance)}`))))
            : [h('p', { class: 'help' }, 'Aucun visage ressemblant parmi les avis en cours.')]));
      } catch (err) { res.replaceChildren(h('p', { class: 'help' }, err.message)); }
    });
    return h('div', { class: 'photo-search' },
      groupeChips(etatV, 'statut', [['perdu', 'Parmi les disparus'], ['trouve', 'Parmi les personnes trouvées']], 'Chercher', () => res.replaceChildren()),
      h('label', { class: 'btn btn-primary photo-pick' }, '📷 Photo du visage', input),
      h('p', { class: 'help' }, 'La photo n\'est pas conservée. Chaque recherche est enregistrée au journal (100 par jour).'),
      res);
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
      tuile(avis.filter((a) => !a.verifie && !a.masque).length, 'À vérifier', 'warn'),
      tuile(avis.filter((a) => !a.nb_suivis).length, 'Sans suivi'));
    liste.replaceChildren(...(avis.length ? avis.map(ligne) : [h('p', { class: 'empty' }, 'Aucun avis dans votre zone.')]));
  }

  const exporter = h('a', { class: 'btn btn-ghost', href: '/api/pro/avis.csv', download: '',
    onclick: (e) => { e.currentTarget.href = `/api/pro/avis.csv?${new URLSearchParams(etat)}`; } }, '⬇ Export tableur');
  const boutonNotifs = h('button', { class: 'btn btn-ghost', onclick: async () => {
    boutonNotifs.disabled = true;
    try {
      const sub = await obtenirAbonnement();
      await api('/api/pro/notifications', { method: 'POST', body: JSON.stringify({ abonnement: sub.toJSON() }) });
      boutonNotifs.textContent = '✓ Alertes activées';
      toast('Cet appareil recevra les avis à vérifier et les correspondances.', 'success');
    } catch (err) { boutonNotifs.disabled = false; toast(err.message, 'error'); }
  } }, '🔔 Alertes autorités');

  $main.replaceChildren(h('div', { class: 'container' },
    h('div', { class: 'pro-head' },
      h('div', {},
        h('p', { class: 'kicker' }, `${ORGS[org.type][0]} ${ORGS[org.type][1]}`),
        h('h1', {}, org.nom),
        h('p', { class: 'meta' }, `Zone : ${org.zone}${org.rayon_km ? ` (${org.rayon_km} km)` : ''} · Agent ${telLocal(org.agent || '')}`)),
      h('div', { class: 'actions' },
        h('a', { class: 'btn btn-primary', href: '#/nouveau' }, '＋ Avis officiel'),
        h('a', { class: 'btn btn-ghost', href: '#/alertes' }, '🔔 Alertes de ma zone'),
        boutonNotifs,
        exporter,
        h('button', { class: 'btn btn-ghost', onclick: async () => { await api('/api/pro/deconnexion', { method: 'POST' }).catch(() => {}); vueProConnexion(); } }, 'Déconnexion'))),
    sensibleOrg && [
      h('h2', { class: 'section-title' }, '🔎 Personnes trouvées à rapprocher'),
      blocRapprochements('/api/pro/rapprochements', {}, vuePro),
      h('h2', { class: 'section-title' }, '🧑 Recherche par visage'),
      blocRechercheVisage(),
      h('h2', { class: 'section-title' }, '🧒 Correspondances signalées par des citoyens'),
      blocCorrespondancesCitoyens()],
    h('h2', { class: 'section-title' }, 'Avis de ma zone'),
    stats,
    h('div', { class: 'filters' },
      groupeChips(etat, 'type', [['', 'Tout'], ['personne', 'Personnes'], ['animal', 'Animaux'], ['objet', 'Objets'], ['vehicule', 'Véhicules'], ['suspect', 'Suspects']], 'Catégorie', charger),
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
  else if (route === 'verifier') vueVerifier();
  else if (route === 'visage') vueVisage();
  else if (route === 'identite') vueIdentite();
  else vueListe();
  focusMain();
}

addEventListener('hashchange', router);
router();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
