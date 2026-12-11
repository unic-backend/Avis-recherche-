# Avis de recherche

Plateforme web installable (PWA) pour publier et consulter des avis de recherche :
personnes disparues, animaux et objets perdus ou trouvés.

## Fonctionnalités

- Publication gratuite, sans inscription (photo compressée côté navigateur, données GPS EXIF supprimées).
- Recherche plein texte + filtres (catégorie, perdu / trouvé, cas résolus).
- Contact direct : appel, WhatsApp. Partage natif et diffusion WhatsApp.
- Affiche A4 imprimable (« AVIS DE RECHERCHE » / « RETROUVÉ »).
- Lien de gestion secret : marquer comme résolu, supprimer.
- Signalement d'abus : avis masqué après 3 signalements, page de modération `/#/admin` pour valider (protège contre les faux signalements) ou supprimer.
- **Alertes géographiques** : chaque habitant choisit son quartier (liste nationale ou GPS), un rayon (1 à 50 km) et des catégories. Un nouvel avis envoie une notification push aux abonnés proches (ex. enfant perdu à Gueule Tapée → Médina, Fass, Colobane, Fann…). Anti-abus : 3 alertes de zone par jour et par IP.
- **Espace autorités** (`/#/pro`) pour Police nationale, Gendarmerie nationale, hôpitaux, protection de l'enfance et associations :
  comptes créés uniquement par l'admin après vérification, tableau de bord de leur zone (disparitions en premier),
  suivi officiel public (pris en charge, vérifié, information, retrouvé), masquage des faux avis avec motif,
  publication d'avis officiels (badge ✓), export tableur, alertes de zone.
- **Personnes disparues** : sexe, âge, taille approximative, vêtements portés, dernier lieu, date.
  **Contact sécurisé** : la famille peut masquer son téléphone ; les témoins écrivent via la plateforme
  (message lu par la famille et les autorités), notification push à la famille (`🔔 Recevoir les nouvelles`).
- **Personnes retrouvées** : signalement **confidentiel**, jamais publié (ni fiche, ni photo, ni téléphone).
  Les autorités et l'admin voient les disparitions compatibles (score sur 100 : sexe, âge, taille, distance, dates)
  et confirment le rapprochement : les deux avis sont clôturés, la famille est prévenue.
  Un cas de personne résolu disparaît aussi du public.
- **Recherche par photo** (`/#/photo`) pour objets et animaux : empreinte visuelle MobileNet calculée sur le serveur,
  annonces classées par ressemblance. Un objet trouvé très ressemblant (≥ 75 %) prévient le propriétaire qui suit son avis.
- **Administration** : nouveaux avis à vérifier (alerte mineurs), avis signalés, clôture, suppression des fausses annonces,
  rapprochements.
- Page publique « Urgences et partenaires » : 17, 18, 1515, 116 et annuaire des organisations.
- Filtre « Près de moi » et lien « Voir sur la carte ».
- Lien partagé `/avis/123` : aperçu avec titre et photo dans WhatsApp, Facebook…
- Photos légères : miniature ~60 Ko pour la liste, grande photo pour le détail.
- Installable sur téléphone, fonctionne hors ligne pour les avis déjà consultés.
- Mode sombre, accessible au clavier et aux lecteurs d'écran.

## Démarrer

Prérequis : Node.js 22.13 ou plus récent.

```bash
npm install
npm start          # http://localhost:3000
npm test           # 22 tests automatisés (API, alertes, autorités)
```

## Configuration

| Variable      | Défaut   | Rôle                                                   |
|---------------|----------|--------------------------------------------------------|
| `PORT`        | `3000`   | Port HTTP                                              |
| `DATA_DIR`    | `./data` | Base SQLite + photos (à sauvegarder)                   |
| `ADMIN_TOKEN` | —        | Clé de la page de modération (longue et secrète)       |
| `VAPID_SUBJECT` | `mailto:alertes@example.org` | Contact exigé par les services push : **mettre votre e-mail** |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | générées dans `DATA_DIR/vapid.json` | Clés des notifications (ne jamais les changer après lancement) |
| `PUBLICATIONS_PAR_HEURE` | `10` | Publications max par heure et par IP |
| `PUBLICATIONS_PAR_JOUR` | `10` | Publications max par jour et par compte citoyen |
| `TRUST_PROXY` | —        | Mettre `1` derrière un proxy (Render, Railway, Nginx…) |
| `SECRET` | généré dans `DATA_DIR/secret.key` | Clé de hachage des codes SMS (ne pas perdre) |
| `SMS_PROVIDER` | — (aucun compte possible) | `orange`, `twilio` ou `console` (affiche le code dans les journaux : **test uniquement**) |
| `ORANGE_AUTH` / `ORANGE_SENDER` | — | API SMS Orange : en-tête `Basic …` de l'appli et numéro expéditeur (`+221…`) |
| `TWILIO_SID` / `TWILIO_TOKEN` / `TWILIO_FROM` | — | Alternative Twilio |
| `SMS_INDICATIFS` | `+221` | Indicatifs acceptés, séparés par des virgules (anti-fraude SMS) |
| `SMS_MAX_JOUR` | `3000` | Plafond global de SMS par jour (protège la facture) |

## Production

- Servir en HTTPS (obligatoire pour la PWA et le partage).
- Monter `DATA_DIR` sur un disque persistant et le sauvegarder.
- Définir `ADMIN_TOKEN` (ex. `openssl rand -base64 32`). Page admin : `/#/admin` (signalements + accès des autorités).
- Vérifier les numéros d'urgence affichés (`URGENCES` dans `public/app.js`) avant le lancement.
- Surveillance : `GET /healthz`.
- Sauvegarder `vapid.json` : le perdre désabonne tout le monde.
- iPhone : alertes disponibles seulement si l'appli est ajoutée à l'écran d'accueil (iOS 16.4+).
- Coordonnées de `public/localites.json` : approximatives, à affiner avec des données officielles.
- Incrémenter `VERSION` dans `public/sw.js` à chaque déploiement.

## Reconnaissance visuelle

Modèle MobileNet v1 0.50 (224 px) de TensorFlow.js, inclus dans `models/` (5 Mo, licence Apache 2.0),
exécuté en WebAssembly (`@tensorflow/tfjs-backend-wasm`) : aucun service externe, aucune clé.
Environ 0,1 à 0,3 s par photo. Seuils dans `server.js` : `SEUIL_RESSEMBLANCE` (affichage), `SEUIL_ALERTE_OBJET` (notification).
Ces seuils ont été réglés sur des images de test : à ajuster avec de vraies photos.


## Identité, vérification et sécurité des personnes

- **Tout est gratuit, mais rien n'est anonyme** : publier exige un compte vérifié par SMS (prénom + nom).
  Au Sénégal, chaque SIM est enregistrée à une pièce d'identité. Codes : 6 chiffres, 10 min, 5 essais,
  3 codes / 15 min et 10 / jour par numéro. L'admin peut bloquer un compte (faux avis).
- **Disparition déclarée par un citoyen = en attente** : invisible, aucune alerte, tant que la Police, la
  Gendarmerie ou la protection de l'enfance n'a pas vérifié l'identité du déclarant et son lien avec la
  personne (bouton « ✅ Vérifié : publier »). « Pris en charge » ne publie pas. Aucun « retrouvé » ni
  rapprochement n'est possible sur un avis non vérifié (un faux parent pourrait localiser l'enfant).
- **Retrouvé** : seul l'auteur confirme sur le site. Sans sa confirmation, la recherche continue.
- **Accusations interdites** aux citoyens (« ce voleur », « il m'a agressé »…). Les avis « Recherché »
  (suspects) sont réservés à la Police et à la Gendarmerie, sans alerte push (risque de lynchage).
- **Vols** : objets, animaux, motos et voitures. Plaque, châssis, IMEI : `/#/verifier` (numéro entier
  obligatoire ; le n° de série est masqué au public).
- **Journal** : accès aux données confidentielles, vérifications, recherches par visage, blocages (`/#/admin`).

## Reconnaissance faciale

`@vladmandic/face-api` (MIT, modèles inclus dans `node_modules`), exécuté sur le serveur : aucun service externe.
- **Aucune recherche publique** : la personne qui trouve quelqu'un le signale ; seules la Police, la Gendarmerie,
  les hôpitaux et la protection de l'enfance comparent les visages. Le déclarant ne voit jamais les résultats.
- Seule l'empreinte (128 nombres) est stockée, jamais une image de visage ; elle est effacée à la clôture.
- Une photo n'est indexée que si elle montre **un seul** visage net. 100 recherches / jour / organisation, journalisées.
- Seuils : `SEUIL_VISAGE` 0,6 (affichage), `SEUIL_VISAGE_FORT` 0,45 (alerte aux autorités, sans nom).
- **Une ressemblance n'est jamais une identification** : l'interface l'écrit à chaque résultat.
- Limites connues : seuils réglés sur des photos de test (adultes, peu de diversité). Les modèles publics sont
  moins précis sur les enfants et certaines carnations : **à évaluer sur de vraies photos avant lancement**.
- **Cadre légal** : données biométriques et de mineurs → déclaration / autorisation préalable probable auprès
  de la CDP (loi n° 2008-12). À faire valider par un juriste avant la mise en production.
