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
| `TRUST_PROXY` | —        | Mettre `1` derrière un proxy (Render, Railway, Nginx…) |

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
