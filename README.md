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
- Lien partagé `/avis/123` : aperçu avec titre et photo dans WhatsApp, Facebook…
- Photos légères : miniature ~60 Ko pour la liste, grande photo pour le détail.
- Installable sur téléphone, fonctionne hors ligne pour les avis déjà consultés.
- Mode sombre, accessible au clavier et aux lecteurs d'écran.

## Démarrer

Prérequis : Node.js 22.13 ou plus récent.

```bash
npm install
npm start          # http://localhost:3000
npm test           # 12 tests automatisés de l'API
```

## Configuration

| Variable      | Défaut   | Rôle                                                   |
|---------------|----------|--------------------------------------------------------|
| `PORT`        | `3000`   | Port HTTP                                              |
| `DATA_DIR`    | `./data` | Base SQLite + photos (à sauvegarder)                   |
| `ADMIN_TOKEN` | —        | Clé de la page de modération (longue et secrète)       |
| `TRUST_PROXY` | —        | Mettre `1` derrière un proxy (Render, Railway, Nginx…) |

## Production

- Servir en HTTPS (obligatoire pour la PWA et le partage).
- Monter `DATA_DIR` sur un disque persistant et le sauvegarder.
- Définir `ADMIN_TOKEN` (ex. `openssl rand -base64 32`).
- Surveillance : `GET /healthz`.
- Incrémenter `VERSION` dans `public/sw.js` à chaque déploiement.
