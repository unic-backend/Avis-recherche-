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
| `ADMIN_TOKEN` | —        | Clé de la page de modération : 24 caractères minimum, sinon administration désactivée |
| `ADMIN_TELEPHONES` | —   | Numéros administrateurs (virgules). Second facteur : clé + compte connecté par SMS sur un de ces numéros |
| `PRO_DOSSIERS_JOUR` | `20` | Dossiers d'identité qu'un agent peut ouvrir en 24 h |
| `PRO_CONFIDENTIELS_JOUR` | `60` | Avis confidentiels (non publics) qu'un agent peut consulter en 24 h |
| `PRO_VISAGES_JOUR` | `30` | Recherches par visage par agent en 24 h (en plus de 100 par organisation) |
| `SAUVEGARDES_JOURS` | `7` | Sauvegardes quotidiennes de la base conservées dans `DATA_DIR/sauvegardes` |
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
| `IDENTITE_KEY` | générée dans `DATA_DIR/identite.key` | Clé de chiffrement des pièces d'identité : **à fournir et sauvegarder à part** |
| `VISAGE_RECHERCHES_JOUR` | `10` | Recherches par visage par jour et par compte citoyen |
| `SMILE_PARTNER_ID` / `SMILE_API_KEY` | — | Smile ID (contrôle externe des pièces). Les deux + `SMILE_CALLBACK_URL` pour l'activer |
| `SMILE_CALLBACK_URL` | — | Adresse publique HTTPS du rappel : `https://votre-site/api/smile/resultat` |
| `SMILE_SERVEUR` | `0` | `0` = bac à sable Smile ID, `1` = production |
| `SMILE_PAYS` | `SN` | Pays des pièces envoyées à Smile ID |
| `SMILE_CODES_OK` | `0810` | Codes résultat Smile ID affichés « Pièce validée » (à confirmer avec Smile ID) |

## Production

- Servir en HTTPS (obligatoire pour la PWA et le partage).
- Monter `DATA_DIR` sur un disque persistant. Sauvegarde : copier hors du serveur `sauvegardes/` (copie cohérente
  faite chaque jour ; ne jamais copier `avis.db` en marche), `uploads/`, `identites/` et les clés (ou fournir
  `SECRET` et `IDENTITE_KEY` par l'environnement et les garder à part). Tester une restauration avant le lancement.
- Définir `ADMIN_TOKEN` (ex. `openssl rand -base64 32`) **et `ADMIN_TELEPHONES`**. Page admin : `/#/admin`.
  Retirer un numéro de la liste retire l'accès. Au démarrage : contrôle d'intégrité de la base et du journal.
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

- **Tout est gratuit, mais rien n'est anonyme** : compte vérifié par SMS (codes : 6 chiffres, 10 min, 5 essais,
  3 codes / 15 min et 10 / jour par numéro). L'admin peut bloquer un compte (faux avis).
- **Publier exige une identité vérifiée** (`/#/identite`, une seule fois) : nom, date de naissance (majeur),
  adresse, pièce (CNI CEDEAO, passeport, permis, carte de séjour) recto/verso, selfie de face, selfie tête
  tournée (une photo imprimée ne tourne pas) et selfie en tenant la pièce. Contrôles automatiques :
  qualité des photos, tête réellement tournée (bloquants) ; ressemblance selfie ↔ pièce ↔ photo avec la pièce,
  même visage sur un autre compte (signalés). **Décision humaine** : l'administrateur, ou la Police / Gendarmerie /
  protection de l'enfance pour une disparition (bouton « Identité contrôlée : publier »). Résultat envoyé par SMS.
  Une pièce = un seul compte. Pendant la vérification, les avis sont enregistrés mais pas publiés.
  Exception : signaler une personne trouvée (confidentiel, urgent) ne demande pas cette vérification.
- **Données d'identité** : images et informations chiffrées (AES-256-GCM) dans `DATA_DIR/identites` et la base ;
  jamais servies publiquement ; chaque consultation est journalisée ; dossiers refusés archivés comme preuve.
  **Définir `IDENTITE_KEY`** en production et la sauvegarder séparément (sans elle, les dossiers sont illisibles).
  Durée de conservation, droit d'accès et de rectification : à fixer avec la CDP avant lancement.
- **Smile ID (optionnel)** : si configuré, selfie + pièce recto/verso sont envoyés à Smile ID (Document
  Verification : authenticité, lecture de la pièce, selfie ↔ photo). Le vérificateur voit le verdict, le nom,
  le numéro et la date d'expiration lus. **Consultatif** : la décision reste humaine. Le rappel de Smile ID n'est
  pas cru tel quel (sa signature ne couvre que la date) : le résultat est relu chez Smile ID. Résultat chiffré.
  Non testé contre la vraie API (hôte inaccessible en développement) : valider en bac à sable avant la production
  (codes résultat, types de pièces acceptés pour le Sénégal). Transfert de données à un prestataire étranger :
  à déclarer à la CDP ; le texte de consentement mentionne Smile ID quand il est actif.
- **Disparition déclarée par un citoyen = en attente** : invisible, aucune alerte, tant que la Police, la
  Gendarmerie ou la protection de l'enfance n'a pas vérifié l'identité du déclarant et son lien avec la
  personne (bouton « ✅ Vérifié : publier »). « Pris en charge » ne publie pas. Aucun « retrouvé » ni
  rapprochement n'est possible sur un avis non vérifié (un faux parent pourrait localiser l'enfant).
- **Retrouvé** : seul l'auteur confirme sur le site. Sans sa confirmation, la recherche continue.
- **Accusations interdites** aux citoyens (« ce voleur », « il m'a agressé »…). Les avis « Recherché »
  (suspects) sont réservés à la Police et à la Gendarmerie, sans alerte push (risque de lynchage).
- **Vols** : objets, animaux, motos et voitures. Plaque, châssis, IMEI : `/#/verifier` (numéro entier
  obligatoire ; le n° de série est masqué au public).
- **Comptes autorités à deux facteurs** : mot de passe de l'organisation + code SMS envoyé au portable personnel
  d'un agent enregistré par l'administrateur (1 à 20 par organisation, bouton « Agents »). Un mot de passe divulgué
  ne suffit pas. Chaque connexion et chaque action portent le numéro de l'agent ; un agent retiré est déconnecté
  immédiatement. Organisation sans agent : connexion impossible (ajouter les agents après la mise à jour ;
  les sessions ouvertes avant sont fermées).
- **Transparence pour le citoyen** (`/#/identite`) : liste de qui a consulté son dossier (organisation, date et
  heure, action ; jamais le numéro de l'agent), y compris l'équipe de la plateforme et Smile ID. Bouton « Signaler »
  : consultation contestée journalisée et SMS aux `ADMIN_TELEPHONES` (3 par jour et par compte).
- **Enquête** : la Police ou la Gendarmerie peut ouvrir une enquête sur un déclarant suspect (motif et référence
  obligatoires) depuis son dossier. Leurs consultations (dossier, photos) lui sont masquées pendant 30 jours, depuis
  1 h avant l'ouverture ; rouvrir prolonge sans changer le début. Les décisions (identité validée ou refusée)
  restent visibles. Jamais masqué à l'administrateur : « Enquêtes en cours » (`/#/admin`), bouton « Clore »
  (tout redevient visible). Ouverture, prolongation et clôture journalisées.
- **Surveillance des autorités** : plafond par agent sur 24 h (dossiers d'identité, avis confidentiels, recherches
  par visage), compté dans le journal. Un dossier rouvert ne compte qu'une fois ; les images d'une pièce ne sont
  servies que pour un dossier ouvert. Plafond atteint : accès bloqué, SMS aux `ADMIN_TELEPHONES`, agent en rouge
  dans « Surveillance des autorités » (`/#/admin`). L'administrateur peut lever la limite (journalisé).
- **Journal** : accès aux données confidentielles, vérifications, recherches par visage, blocages (`/#/admin`).
  Nominatif (numéro de l'administrateur). **Scellé** : chaque action est chaînée à la précédente (HMAC avec
  `SECRET`) ; une modification ou un effacement dans la base est signalé (page admin, démarrage). Le sceau du
  jour est écrit dans les journaux de l'hébergeur (ancre hors de la base). Limite : qui détient `SECRET` et la base
  peut tout refaire, d'où `SECRET` hors du disque et les ancres à conserver.

## Reconnaissance faciale

`@vladmandic/face-api` (MIT, modèles inclus dans `node_modules`), exécuté sur le serveur : aucun service externe.

**Citoyens identifiés** (`/#/visage`, « J'ai trouvé une personne ») — pour les zones loin d'un commissariat :
- Compte vérifié par SMS obligatoire ; 10 recherches / jour / compte (`VISAGE_RECHERCHES_JOUR`).
- Recherche **uniquement** parmi les disparitions vérifiées par les autorités et déjà publiques : jamais dans
  les avis en attente, les personnes trouvées (confidentielles) ou les cas clos. Aucune information privée renvoyée.
- Deux photos exigées, nettes, de face, une seule personne, visage ≥ 80 px ; les deux doivent montrer la même personne.
- Résultat montré seulement si les deux photos sont très proches du même avis (distance < 0,40) **et** nettement
  plus proches de lui que de tout autre (écart ≥ 0,08). Dans le doute : aucun résultat, signalement aux autorités.
- Le citoyen compare lui-même (photos côte à côte, âge, vêtements, questions à poser) avant de répondre.
- Chaque recherche est journalisée avec son numéro ; toute correspondance alerte la police, qui voit qui a cherché.
- « C'est bien elle » : signalement confidentiel + message à la famille (numéro du citoyen seulement s'il l'accepte).
- Les photos de recherche ne sont jamais enregistrées.

**Autorités** (Police, Gendarmerie, hôpitaux, protection de l'enfance) : recherche dans les disparus et les
personnes trouvées, seuil large (0,6), résultats présentés comme des indices. 100 recherches / jour / organisation.

**Précision** :
- Le visage est **redressé** (yeux à l'horizontale) avant calcul. Mesuré sur 17 visages de test : une tête penchée
  de 20–25° donnait 0,45–0,68 sans redressement (confondue avec une autre personne) ; 0,24 au plus avec.
  Personnes différentes : 0,52 minimum. Changement de méthode → visages recalculés au démarrage (`PRAGMA user_version`).
- Contrôles de qualité : netteté (score de détection), taille, visage de profil (lacet), tête penchée.
- Seul le descripteur (128 nombres) est stocké, jamais une image de visage ; il est effacé à la clôture.
- **Limites honnêtes** : aucun système de reconnaissance faciale n'est exact à 100 %. Les tests portent sur des
  photos d'adultes ; les modèles publics sont moins fiables sur les jeunes enfants et certaines carnations.
  **À évaluer sur de vraies photos (avec l'accord des familles) avant lancement**, et suivre les « Ce n'est pas
  la même personne » dans le journal.
- **Cadre légal** : données biométriques et de mineurs → déclaration / autorisation préalable probable auprès
  de la CDP (loi n° 2008-12). À faire valider par un juriste avant la mise en production.
