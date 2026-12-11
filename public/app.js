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

// ---------- Vue : liste ----------
const filtres = { q: '', type: '', statut: '', resolu: '0' };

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
    const params = new URLSearchParams({ ...filtres, page });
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

  function chips(nom, options, label) {
    return h('div', { class: 'chips', role: 'radiogroup', 'aria-label': label },
      options.map(([val, txt]) => {
        const b = h('button', {
          type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(filtres[nom] === val),
          onclick: () => {
            filtres[nom] = val;
            b.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-checked', String(c === b)));
            charger();
          },
        }, txt);
        return b;
      }));
  }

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
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: filtres.resolu === '1', onchange: (e) => { filtres.resolu = e.target.checked ? '1' : '0'; charger(); } }),
          'Afficher les cas résolus')),
      grille, plus));
  charger();
}

function carte(a) {
  return h('a', { class: `card${a.resolu ? ' resolved' : ''}`, href: `#/avis/${a.id}` },
    h('div', { class: 'card-media' }, photoEl(a, 'card-img', true), badge(a)),
    h('div', { class: 'card-body' },
      h('span', { class: 'kicker' }, TYPES[a.type]),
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
    ['Ville', a.ville],
    a.lieu && ['Lieu précis', a.lieu],
    [a.statut === 'perdu' ? 'Depuis le' : 'Trouvé le', dateFr(a.date_evenement)],
  ].filter(Boolean);

  $main.replaceChildren(h('article', { class: 'container narrow detail' },
    h('a', { href: '#/', class: 'back no-print' }, '← Tous les avis'),
    h('p', { class: `print-banner ${statutClass(a)}` }, a.resolu ? 'RETROUVÉ' : a.statut === 'perdu' ? 'AVIS DE RECHERCHE' : 'TROUVÉ'),
    h('div', { class: 'detail-media' }, photoEl(a, 'detail-img'), badge(a)),
    h('h1', { class: 'detail-title' }, a.titre),
    h('dl', { class: 'facts' }, infos.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('p', { class: 'description' }, a.description),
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
      h('button', { class: 'btn btn-ghost', onclick: () => print() }, '🖨 Imprimer l\'affiche')),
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

  const preview = h('div', { class: 'photo-preview', hidden: true });
  const age = champ('Âge', h('input', { name: 'age', type: 'number', min: 0, max: 130, inputmode: 'numeric' }));
  const avertissement = h('p', { class: 'notice' },
    '⚠️ Disparition d\'une personne : prévenez d\'abord la police ou la gendarmerie. Cet avis complète leur action, il ne la remplace pas.');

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
      champ('Ville', h('input', { name: 'ville', required: true, minlength: 2, maxlength: 80, autocomplete: 'address-level2' }))),
    champ('Lieu précis', h('input', { name: 'lieu', maxlength: 160, placeholder: 'Quartier, rue, repère…' })),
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
    if (form.type.value === 'objet') data.age = '';
    Object.assign(data, photoData || {});
    try {
      const { id, token } = await api('/api/avis', { method: 'POST', body: JSON.stringify(data) });
      mesAvis.set(id, token);
      vueConfirmation(id, token);
    } catch (err) {
      (err.data?.champs || []).forEach((n) => form.elements[n]?.setAttribute('aria-invalid', 'true'));
      toast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Publier l\'avis';
    }
  });

  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('a', { href: '#/', class: 'back' }, '← Retour'),
    h('h1', {}, 'Publier un avis'),
    h('p', { class: 'lead' }, 'Gratuit, sans inscription. Les champs marqués * sont obligatoires.'),
    form));
}

function vueConfirmation(id, token) {
  const gestion = `${location.origin}/#/gerer/${id}/${token}`;
  $main.replaceChildren(h('div', { class: 'container narrow confirm' },
    h('div', { class: 'confirm-icon', 'aria-hidden': 'true' }, '✓'),
    h('h1', {}, 'Avis publié'),
    h('p', { class: 'lead' }, 'Partagez-le maintenant : chaque partage compte.'),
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

// ---------- Vue : modération ----------
async function vueAdmin() {
  setTitle('Modération');
  const cle = sessionStorage.getItem('admin');
  const liste = h('div', { class: 'admin-list' });
  $main.replaceChildren(h('div', { class: 'container narrow' },
    h('h1', {}, 'Modération'),
    h('p', { class: 'lead' }, 'Avis signalés. « Valider » les protège définitivement contre les faux signalements.'),
    liste));

  if (!cle) {
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Clé admin', placeholder: 'Clé admin' });
    liste.append(h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); sessionStorage.setItem('admin', input.value); vueAdmin(); } },
      input, h('button', { class: 'btn btn-primary' }, 'Entrer')));
    return;
  }
  const opts = (method) => ({ method, headers: { 'X-Admin': cle } });
  const action = (fn) => async () => { try { await fn(); } catch (e) { toast(e.message, 'error'); } };
  let avis;
  try { avis = await api('/api/admin/signales', opts('GET')); } catch (e) {
    sessionStorage.removeItem('admin');
    toast(e.message, 'error');
    return vueAdmin();
  }
  if (!avis.length) { liste.append(h('p', { class: 'empty' }, 'Aucun avis signalé. 🎉')); return; }
  liste.append(...avis.map((a) => h('div', { class: 'admin-row' },
    photoEl(a, 'admin-img', true),
    h('div', { class: 'admin-info' },
      h('a', { href: `#/avis/${a.id}` }, a.titre),
      h('p', { class: 'meta' }, `${a.signalements} signalement(s) · ${a.ville} · ${a.contact_tel}`)),
    h('div', { class: 'actions' },
      h('button', { class: 'btn btn-success small', onclick: action(async () => { await api(`/api/admin/avis/${a.id}/valider`, opts('POST')); toast('Avis validé.', 'success'); vueAdmin(); }) }, 'Valider'),
      h('button', { class: 'btn btn-danger small', onclick: action(async () => {
        if (!confirm('Supprimer définitivement cet avis ?')) return;
        await api(`/api/admin/avis/${a.id}`, opts('DELETE')); toast('Avis supprimé.'); vueAdmin();
      }) }, 'Supprimer')))));
}

// ---------- Routeur ----------
function focusMain() { $main.focus({ preventScroll: true }); scrollTo(0, 0); }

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
  else vueListe();
  focusMain();
}

addEventListener('hashchange', router);
router();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
