# Tacquet Hub — guide de reprise

Ce document explique comment faire vivre le Hub : ajouter une application,
publier une mise à jour, administrer, dépanner. Pour l'installation initiale,
voir [README.md](README.md).

---

## 1. Règles à ne jamais enfreindre

1. **Bases de production intouchables.** Le Hub ne crée, ne modifie et ne
   supprime rien dans les bases QHSE (MariaDB, 192.168.0.134:3306) et Tracker
   (Postgres `solidworks_tracker`). Il n'a que sa propre base `tacquet_hub`.
   Toute intégration d'app réutilise l'accès aux données **tel qu'il existe
   aujourd'hui**, sans migration.
2. **Une app intégrée fonctionne exactement comme avant.** Mêmes écrans, mêmes
   fonctions, mêmes données. Seuls changent : la connexion (faite par le Hub)
   et l'endroit où elle s'ouvre.
3. **Aucun secret dans Git.** Le dépôt [BL4arbi/idkmaybe](https://github.com/BL4arbi/idkmaybe)
   est **public**. Jamais de `.env`, de `db-config.js`, de mot de passe ou de
   token dans un commit. Le `.gitignore` les bloque ; vérifier `git status`
   avant chaque commit.
4. **Tester avant de publier.** Une release part chez tout le monde dans les
   4 heures. Toujours `npm start` puis `npm run build` et installer l'exe sur
   son propre PC avant `npm run release`.

---

## 2. Organisation

```
backend/                      API du Hub (Docker, 192.168.0.134:4100)
  src/db/schema.sql           tables + LISTE DES APPLICATIONS (bloc INSERT INTO apps)
  src/db/migrate.js           applique le schéma à chaque démarrage, crée le compte admin s'il n'existe pas
  src/routes/auth.js          connexion, changement de mot de passe
  src/routes/admin.js         comptes, accès par app, mots de passe temporaires
  src/routes/tickets.js       tickets, messages, captures
  src/scripts/reset-admin.js  secours : redonner un mot de passe au compte admin
frontend/                     application Electron
  electron/main.js            fenêtre, session chiffrée, captures, logs, mises à jour auto
  electron/preload.js         ponts autorisés entre l'écran et Electron (window.hub)
  electron/apps/index.js      REGISTRE DES APPS : une vue par app, gardée en mémoire (bascule instantanée)
  electron/apps/qhse-host.js  fait tourner le processus principal de QHSE tel quel dans le Hub
  electron/apps/tracker-host.js  session Tracker venant du Hub + aperçu SolidWorks
  electron/preloads/          window.electronAPI de chaque app (même API que son propre preload)
  apps.sources.json           où se trouve le code de chaque app (C:/qhse, C:/thomas_app/frontend…)
  scripts/sync-apps.js        copie les apps dans apps/ avant chaque build
  apps/                       copie des apps (générée, JAMAIS dans Git : contient db-config.js de QHSE)
  renderer/                   écrans du Hub (HTML/CSS/JS sans framework, sans étape de build)
    js/apps.js                page d'accueil : les tuiles des apps
    js/admin-users.js         Administration > Utilisateurs et accès
    js/tickets.js             Mes tickets / Administration > Tickets
    js/report.js              fenêtre « Signaler un problème »
    js/theme.js               mode jour / sombre
    css/style.css             couleurs (variables en haut du fichier, jour puis sombre)
  asset/apps/<clé>.png        icône de chaque app sur sa tuile
  scripts/release.js          version +1, build, publication GitHub
```

Qui parle à quoi :

```
PC utilisateur                         Serveur 192.168.0.134
┌──────────────────────┐   HTTP 4100   ┌──────────────────────────┐
│ Tacquet Hub          │──────────────▶│ API Hub ──▶ base tacquet_hub │
│  (connexion, accès,  │  (connexion,  └──────────────────────────┘
│   tickets)           │   admin,
│                      │   tickets)     inchangés :
│  apps intégrées ─────┼──────────────▶ MariaDB QHSE, API + Postgres Tracker
└──────────────────────┘  même chemin qu'aujourd'hui
```

---

## 3. Vitesse : ce qui est garanti

Le passage au Hub ne doit **rien ralentir**. Principes appliqués et à respecter :

- **Les écrans du Hub sont dans l'installateur.** Rien n'est téléchargé pour
  afficher une page ; changer de page dans le Hub ne recharge rien.
- **L'API du Hub n'est appelée qu'à la connexion, dans l'administration et pour
  les tickets.** Jamais pendant qu'on travaille dans une app.
- **Bascule instantanée entre apps (mesuré : 1 à 2 ms).** Chaque app tourne
  dans sa propre vue (`WebContentsView`) dans la fenêtre du Hub, **préchargée
  en arrière-plan 1,5 s après la connexion puis gardée en mémoire**. Revenir
  sur une app = l'afficher, sans rechargement : on la retrouve exactement où
  on l'avait laissée (formulaire en cours, plan ouvert, filtre…).
- **Chaque app garde son chemin de données actuel** (QHSE → MariaDB en direct,
  Tracker → son API) : mêmes temps de réponse qu'aujourd'hui.
- Coût : environ 100 à 200 Mo de mémoire par app ouverte, comme si elle était
  lancée séparément — mais un seul Electron au lieu de trois.

Mesuré sur l'API (15 utilisateurs qui agissent **au même instant**, ce qui est
plus dur que l'usage réel) :

| Action | Médiane | Pire cas |
|---|---|---|
| 15 connexions simultanées | 230 ms | 260 ms |
| Ouverture du Hub | 32 ms | 69 ms |
| Liste de ses tickets | 39 ms | 122 ms |
| Envoi d'un ticket avec capture (530 Ko) | 124 ms | 193 ms |

Ce qui le permet : mots de passe vérifiés en parallèle (scrypt de Node, 8 fils),
jusqu'à 20 connexions base simultanées, vérification de session par simple
requête indexée. Pour refaire la mesure après une modification, lancer un test
de charge équivalent contre `docker-compose.local.yml` (section 9).

Règle pour tout ajout : **ne jamais mettre d'appel réseau au Hub sur le chemin
d'une action courante** dans une app.

---

## 4. Ajouter une application

### 4.1 Ce qui marche dès aujourd'hui (tuile + droits d'accès)

1. **Déclarer l'app** dans `backend/src/db/schema.sql`, bloc `INSERT INTO apps` :

   ```sql
   ('planning', 'Planning atelier', 'Planification des machines', ARRAY['user', 'chef'], 4)
   --  clé       nom affiché         description                  rôles possibles       ordre
   ```

   - `clé` : courte, minuscules, sans espace, **ne plus jamais la changer**
     (elle relie les accès et les tickets).
   - `rôles` : du moins au plus élevé. Le compte admin reçoit le dernier.

2. **Redémarrer l'API** sur le serveur : `docker restart tacquet-hub-api`
   (le schéma est réappliqué, la nouvelle app apparaît ; rien d'existant n'est effacé).
   Si le code du backend a changé, reconstruire l'image (README, étape 3).

3. **Icône** : déposer un PNG carré (256×256 conseillé) dans
   `frontend/asset/apps/<clé>.png`. Sans icône, la tuile affiche l'initiale.

4. Dans **Administration > Utilisateurs et accès**, une colonne apparaît pour
   cette app : choisir qui y a accès et avec quel rôle. On peut aussi y choisir
   l'app dans « Signaler un problème ».

### 4.2 Ouvrir l'app dans le Hub

Chaque app continue d'être développée **dans son propre dossier/dépôt**. Le Hub
copie ses fichiers au moment du build (`scripts/sync-apps.js`) : une
correction faite dans `C:\qhse` part chez tout le monde au prochain
`npm run update` du Hub.

Les trois cas existants servent de modèles :

| App | Type | Ce que le Hub fait |
|---|---|---|
| Tacquet Measure | pages web simples, pas de processus principal | ouvre `index.html`, rien d'autre |
| Tracker | écrans Vue construits (`dist/`) + petite API Electron | preload `preloads/tracker.js` (même `window.electronAPI`), session obtenue du serveur Tracker via `/api/auth/hub-login` |
| QHSE | processus principal complet (IPC, base MariaDB, exports) | `qhse-host.js` charge **son propre `main.js` tel quel**, en lui donnant l'identité du Hub à la place de son écran de connexion ; ses canaux IPC sont préfixés `qhse:` |

Pour une nouvelle app :

1. Dans `frontend/apps.sources.json` : `"<clé>": "C:/chemin/de/l-app"`.
2. Dans `frontend/scripts/sync-apps.js` : une fonction `<clé>(src, dest)` qui
   copie ce dont elle a besoin (modèle Measure pour une app web simple).
3. Dans `frontend/electron/apps/index.js`, bloc `DEFS` : sa page d'entrée,
   son preload si elle utilise `window.electronAPI`, et `legacyUserData`
   (nom du dossier de l'ancienne app dans `%APPDATA%`, pour reprendre ses
   réglages locaux).
4. Si elle a un processus principal à elle : s'inspirer de `qhse-host.js`
   (charger son `main.js` sans le modifier) ou de `tracker-host.js`
   (réécrire ses quelques canaux IPC).
5. Déclarer la clé côté serveur (§4.1) et tester fonction par fonction (§7)
   sur des bases de **test** (§9).

Identité : chaque app reçoit la personne connectée au Hub et **le rôle choisi
dans l'administration du Hub**. QHSE et le Tracker retrouvent le compte de la
personne **par son email professionnel** : il doit être identique dans le Hub
(bouton **Modifier** sur sa ligne) et dans l'app.

### 4.3 Ajouter ou renommer un rôle

Modifier le tableau `ARRAY[...]` de l'app dans `schema.sql`, redémarrer l'API.
Retirer un rôle déjà attribué : d'abord réattribuer les personnes concernées
dans l'administration, sinon elles gardent un rôle qui n'existe plus.

---

## 5. Publier une mise à jour

Dépôt de livraison : **https://github.com/BL4arbi/idkmaybe** (public, nécessaire
pour que les Hubs installés téléchargent les mises à jour sans mot de passe).

1. Tester : `cd frontend && npm start` (recopie les apps puis lance le Hub).
2. Nouvelle version :

   ```bash
   cd C:\tacquet_hub\frontend
   npm run update
   ```

   Le script, comme celui de QHSE : version +1, recopie des apps à jour,
   installateur, puis affiche le chemin des **3 fichiers à livrer** :
   `Tacquet-Hub-Setup-<version>.exe`, `….exe.blockmap` et `latest.yml`
   (dans `frontend\release\`).
3. Sur https://github.com/BL4arbi/idkmaybe/releases/new : tag `v<version>`,
   téléverser les 3 fichiers, **Publish release**. (Avec la variable `GH_TOKEN`
   définie, le script envoie lui-même un brouillon de release.)
4. Committer le changement de version : `git commit -am "chore: v<version>"`.

Avant `npm run update`, les apps doivent être à jour dans leurs dossiers :
pour le Tracker, `npm run build` dans `C:\thomas_app\frontend` (le Hub prend
son `dist/`).

Sur les PC, comme pour QHSE : au démarrage (puis toutes les 4 heures), une fenêtre propose la nouvelle
version : « Mettre à jour » affiche le pourcentage de téléchargement, installe
et rouvre le Hub tout seul. « Plus tard » : la question revient au prochain démarrage.
Rien ne s'installe sans que la personne ait cliqué « Mettre à jour ».

Mise à jour de l'**API** (backend) : sur le serveur, récupérer le code, puis
`docker build -t tacquet-hub-api backend`, `docker rm -f tacquet-hub-api` et
relancer la commande `docker run` du README. Les données (base + captures dans le
volume `tacquet-hub-uploads`) sont conservées.

---

## 6. Administration courante

| Besoin | Où |
|---|---|
| Créer un compte | Administration > Utilisateurs et accès > **Nouvel utilisateur** (mot de passe temporaire tapé ou généré) |
| Mot de passe oublié | **Réinit. mot de passe** sur la ligne, transmettre le mot de passe temporaire |
| Donner / retirer une app | Colonne de l'app : rôle ou `—` (effet immédiat) |
| Bloquer quelqu'un | Décocher **Actif** (déconnecté immédiatement, historique conservé) |
| Mot de passe admin perdu | Sur le serveur : `docker exec tacquet-hub-api npm run reset-admin -- "NouveauMotDePasse"` |
| Traiter un ticket | Administration > Tickets : statut, priorité, réponse ; « Informations techniques » = erreurs récentes et poste |

Sauvegarde de la base du Hub (à planifier sur le serveur) :

```bash
docker exec <conteneur-postgres> pg_dump -U postgres tacquet_hub > tacquet_hub_AAAA-MM-JJ.sql
```

---

## 7. Avant d'intégrer une app : checklist « rien ne change »

À remplir pour chaque app **avant** sa première release dans le Hub :

- [ ] Liste de toutes ses pages et fonctions (une ligne chacune).
- [ ] Chaque fonction testée dans le Hub sur un poste de test, résultat identique à l'app seule.
- [ ] Aucune requête d'écriture nouvelle ou modifiée vers sa base (comparer le code d'accès aux données avant/après).
- [ ] Les rôles du Hub donnent exactement les mêmes droits que les rôles de l'app aujourd'hui.
- [ ] Ancienne app toujours installée et utilisable en parallèle pendant la transition (retour arrière possible).
- [ ] Sauvegarde de la base de l'app faite juste avant la release.

---

## 8. Dépannage

| Symptôme | Cause probable / action |
|---|---|
| « Serveur injoignable » à la connexion | PC hors réseau Tacquet, API arrêtée (`docker ps` sur 192.168.0.134) ou port 4100 bloqué |
| Tester sur un autre serveur | Créer `%APPDATA%\tacquet-hub\config.json` : `{ "serverUrl": "http://hôte:port" }` |
| Pas de mise à jour reçue | Release encore en brouillon, ou `latest.yml` manquant dans la release |
| Comprendre un plantage | `%APPDATA%\tacquet-hub\hub-log.txt` sur le poste ; les 50 dernières lignes sont jointes à chaque ticket |
| Erreurs de l'API | `docker logs tacquet-hub-api` |

---

## 9. Essayer en local (sans toucher au serveur)

```bash
docker compose -f docker-compose.local.yml up -d --build
```

Lance une base de test et l'API du Hub sur ce PC (`http://localhost:4100`).
Pour que le Hub installé l'utilise, créer `%APPDATA%\tacquet-hub\config.json` :
`{ "serverUrl": "http://localhost:4100" }` — **le supprimer** ensuite pour
revenir au serveur 192.168.0.134. Arrêt : `docker compose -f docker-compose.local.yml down`
(ajouter `-v` pour effacer les données de test).

---

## 10. Serveur du Tracker : connexion automatique depuis le Hub

Le Tracker ouvert dans le Hub demande une session à son serveur
(`POST /api/auth/hub-login`, ajouté dans `C:\thomas_app\backend`). Ce serveur
interroge l'API du Hub pour savoir qui est la personne et son rôle, puis ouvre
une session sur **son compte Tracker (même email)**. S'il n'en a pas, le compte
est **créé à la première ouverture** (email vérifié, mot de passe aléatoire :
on passe par le Hub). Rien d'autre n'est créé ni modifié dans la base du
Tracker ; le rôle du Hub s'applique en mémoire, `users.role` reste tel quel.

Tant que le serveur du Tracker sur 192.168.0.134 n'a pas cette mise à jour, le
Tracker s'ouvre dans le Hub sur **son écran de connexion habituel** (comme
avant). Variable facultative du serveur Tracker : `HUB_API_URL` (par défaut
`http://192.168.0.134:4100`).

## 11. Ce qui reste propre à chaque app

- QHSE garde ses liens « Comptes » et « Mot de passe » : ils agissent sur les
  comptes de **sa** base, comme avant, mais dans le Hub ce sont les comptes et
  rôles du Hub qui comptent. Son lien « Déconnexion » déconnecte du Hub.
- Le Tracker garde son bouton « Mode sombre / Mode jour » et sa déconnexion
  (qui affiche son écran de connexion, sans sortir du Hub).
- Measure charge pdf.js et jsPDF depuis Internet, comme avant.

## 12. Assistant Tacquet (chat Streamlit)

L'assistant n'est pas copié dans le Hub : c'est une appli web (Python,
Streamlit, Ollama) qui tourne sur **un poste du réseau** (`lancer_chat.bat`,
port 8502). Le Hub l'affiche dans sa vue, comme une page.

- Adresse utilisée par le Hub : `http://192.168.0.75:8502` par défaut (PC de
  L. Boutouil, où tournent Ollama et le GPU ; à changer lors du passage sur AWS)
  (`DEFAULT_ASSISTANT_URL` dans `electron/apps/remote-host.js`). Pour un
  poste : `"assistantUrl"` dans `config.json` (voir §9).
- Connexion automatique : le Hub envoie sa session dans un cookie `hub_token`
  (jamais dans l'adresse). `hub_sso.py` (dossier de l'assistant) la vérifie
  auprès de l'API du Hub (`HUB_URL` dans son `config.py`) : pas d'accès
  « Assistant Tacquet » dans le Hub → refusé.
- Compte : retrouvé par l'email (colonne `email` ajoutée à `users` dans
  `data/agent.db`, rien d'autre ne change), sinon par l'identifiant (le compte
  `admin` du Hub retrouve le compte `admin` de l'assistant et ses
  conversations), sinon créé. Le rôle (user / admin = panneau admin) vient du
  Hub pour la connexion, sans écrire en base.
- Ouvert dans un navigateur (`http://poste:8502`), l'assistant garde son écran
  de connexion et ses comptes, comme avant. Si l'API du Hub est injoignable,
  il affiche aussi son écran de connexion.
- Dans le Hub, son bouton « Déconnexion » est masqué : on se déconnecte du Hub.
- Serveur de l'assistant arrêté : le Hub affiche « L'Assistant Tacquet est
  injoignable ».

## 13. Apps web sur le réseau (modèle `remote`)

L'Assistant, et plus tard Stock / Parc machines / Véhicules, sont des pages web
servies par un serveur du réseau, affichées dans une vue du Hub avec le cookie
`hub_token` (`electron/apps/remote-host.js`). Ajouter une app de ce type :

1. Clé + rôles dans `schema.sql` (§4.1), redémarrer l'API.
2. Entrée `{ remote: true, label, startHint }` dans `DEFS` (`apps/index.js`) et
   son adresse dans `remoteUrls` (`main.js`).
3. Adresses par défaut dans `remote-host.js` ; surcharge par poste dans
   `config.json` : `"assistantUrl"`, `"logistiqueUrl"` (le Hub y ajoute
   `/stock`, `/machines`, `/vehicules`).

Les clés `stock`, `machines` et `vehicules` sont **déjà prévues côté Hub** : une
app n'apparaît dans les tuiles que si la clé existe dans `schema.sql` et que
l'admin l'a attribuée. Voir [PLAN-LOGISTIQUE.md](PLAN-LOGISTIQUE.md).

## 14. Serveur logistique (Stock, puis Parc machines et Véhicules)

Dossier `logistique/` : service Node (Express + `pg`) sur **192.168.0.134:4200**,
base **`tacquet_logistique`** (même Postgres que le Hub, créée au premier
démarrage). Il sert ses propres pages : `/stock` (affichée dans le Hub, app
« Stock ») et `/m/...` (téléphone). Plan complet : [PLAN-LOGISTIQUE.md](PLAN-LOGISTIQUE.md).

- **Connexion** : jeton du Hub (cookie `hub_token` posé par le Hub, ou cookie
  `lg_session` de la connexion téléphone), vérifié auprès de
  `GET {HUB_API_URL}/api/auth/me`, gardé 15 s en mémoire. Pas de compte propre :
  rôles `user` / `gestionnaire` donnés dans Administration du Hub (app « Stock »).
- **Règle centrale** : jamais de quantité modifiée à la main. Tout passe par la
  table `mouvements` (entrée, sortie, transfert, inventaire, correction) ;
  `stock_actuel` est mise à jour dans la même transaction. Pas de suppression :
  on corrige par un mouvement inverse, on désactive (`actif = false`).
- **QR codes** : le QR contient `PUBLIC_URL/q/CODE` (ex. `http://192.168.0.134:4200/q/C00042`),
  lu par l'appareil photo du téléphone, sans appli. Si l'adresse du serveur change
  un jour, il faudra réimprimer les étiquettes (changer `PUBLIC_URL`).
- **Étiquettes** : PDF A4 3×7 ou une par page, générés par le serveur
  (gestionnaire : onglet Articles → cocher → « Étiquettes QR »).
- **Vérifier la cohérence** : `docker exec tacquet-logistique npm run verifier-stock`
  recalcule tout depuis le journal et signale les écarts.

Installation / mise à jour sur 134 : `INSTALLER.bat` (étape 2/3). Elle reprend
l'accès Postgres du Hub, crée la base si besoin, **sauvegarde la base avant une
mise à jour**, remet l'ancienne version si le nouveau serveur ne répond pas, ouvre
le port 4200 et planifie la **sauvegarde quotidienne** (2 h, 30 jours gardés dans
`C:	acquet-logistique-sauvegardes`, script `sauvegarde-logistique.ps1`). Une panne
de cette étape ne touche ni le Hub ni le Tracker.

Tests (toujours en local, jamais sur 134) :

```bash
docker compose -f docker-compose.local.yml up -d --build   # Hub API + base + logistique
cd logistique && npm install
npm test                                  # 19 tests API (rôles, concurrence, double envoi, import/export…)
npm i --no-save puppeteer-core jsqr pngjs
node tests/e2e-ui.mjs                     # navigateur : téléphone (QR, Prendre) + bureau
node tests/e2e-hub.mjs                    # le vrai Hub Electron ouvre l'app Stock
node tests/qr-decode.mjs                  # le QR contient bien PUBLIC_URL/q/CODE
```

Reste à faire à la main avant mise en service : essai sur un vrai iPhone et un
vrai Android sur le Wi-Fi, impression et lecture d'une vraie étiquette, mise en
service sur 134, release du Hub (la tuile « Stock » n'apparaît qu'après).

## 15. Commandes fournisseurs, véhicules, rappels (même serveur `logistique/`)

**Commandes** (`src/routes/commandes.js`, onglet « Commandes » du Stock)
- Statuts : brouillon → envoyée → reçue en partie → reçue ; annulée. « Créer les bons depuis À commander »
  fait un brouillon par fournisseur (quantité habituelle `quantite_commande`, sinon seuil − stock). Aucun envoi
  automatique : le gestionnaire valide, imprime le bon (PDF) et le transmet lui-même (« Marquer comme envoyée »).
- Une réception = un mouvement d'**entrée** rattaché à la ligne (`mouvements.commande_ligne_id`) ; la ligne et le
  statut sont mis à jour dans la même transaction (verrou sur la commande). Corriger la réception corrige aussi la ligne.
  Une commande soldée refuse une réception de plus. Téléphone : bouton « Réceptionner N » sur la page de l'article.
- **Attendu** = quantités commandées non reçues des commandes envoyées/partielles. `a_commander` = stock + attendu ≤ seuil ;
  `stock_bas` = stock ≤ seuil. « À commander » liste aussi « déjà commandé, en attente de livraison ».
- Concurrence : version sur chaque commande (409 « modifiée par X »), historique `historique` (entité `commande`).
  L'utilisateur courant est passé en paramètre (jamais en variable partagée).
- Pas encore fait : **matière suivie par morceau** (question n°5 du plan : par morceau ou par quantité ?).

**Véhicules** (`src/routes/vehicules.js`, app Hub `vehicules`, rôles `user` / `gestionnaire`)
- Pages : `/vehicules` (bureau : Planning calendrier, Parc, Rappels) et `/m/vehicules`, `/m/vehicule/V00001` (téléphone,
  QR sur le pare-soleil, `/q/V…`). Étiquettes QR : `/api/vehicules/etiquettes.pdf` (mêmes tailles que le stock).
- Prise / retour : kilométrage (retour ≥ départ, compteur jamais en arrière), n° d'affaire. **Une seule sortie en cours par
  véhicule, garantie par un index unique partiel en base.** Oubli de retour : le suivant confirme et la sortie précédente
  est clôturée à son nom. Rendre pour un autre : gestionnaire seulement. « Dernière personne à l'avoir utilisé » = dernière ligne
  de `vehicule_usages`.
- Planning : `vehicule_reservations`, conflit refusé (message avec le nom et les horaires), vérifié sous verrou du véhicule ;
  modifier/annuler : son auteur ou un gestionnaire. Une prise pendant la réservation d'un autre demande confirmation.
- **Rappels** (contrôle technique, pollution, assurance, entretien ; retard / ≤ 7 j / ≤ 30 j) : `GET /api/vehicules/alertes`,
  **gestionnaire seulement** (403 sinon, et les rappels sont absents de la liste pour un utilisateur simple). Côté Hub :
  `frontend/renderer/js/parc-alertes.js` (bannière sur l'accueil + pastille sur le menu « Véhicules », toutes les 30 min, via
  l'IPC `logistique:alertes` du processus principal) : seulement si le compte est gestionnaire de l'app `vehicules`.
- **Chargement initial automatique** : si `logistique/seed/vehicules.xlsx` existe (placé dans `dist/tacquet-134`, gitignoré) et que la
  table `vehicules` est vide, le serveur le charge à son premier démarrage (`src/services/seed.js`) ; jamais rechargé ensuite.
- Exports Excel : `GET /api/vehicules/export.xlsx` (Parc avec alertes, Utilisations, Réservations) et `GET /api/commandes/export.xlsx`
  (Commandes, Lignes), gestionnaire seulement ; le stock a déjà `GET /api/export.xlsx`.
- Import manuel du listing (`POST /api/vehicules/import`, bouton « Importer un Excel » du Parc), pour un futur listing : colonnes N° d'immatriculation,
  Modèle, Attribution, contrôle pollution / technique (assurance, entretien, km si présents) ; titre répété ignoré ; plaques déjà
  connues ignorées (ou dates mises à jour avec « maj »). **Le fichier réel contient des noms de personnes : il est dans
  `.gitignore` (`*.xlsx`), jamais dans le dépôt public.**
- Le login téléphone accepte un compte qui a le Stock **ou** les Véhicules.
- Tests : `npm test` (32 : stock, commandes, véhicules) ; navigateur : `e2e-commandes.mjs`, `e2e-vehicules.mjs`
  (importe aussi le vrai listing s'il est présent), `e2e-hub-parc.mjs` (vrai Hub). Tous contre la pile **locale** seulement.
- Mise en service : app `vehicules` ajoutée à `backend/src/db/schema.sql` (copie dans `dist/tacquet-134/hub-server`) → INSTALLER.bat
  puis donner l'accès « Véhicules » dans Administration ; release du Hub pour la tuile, la bannière et la pastille.

## 16. Stock matière (app Hub `matiere`, même serveur `logistique/`)
- Suivi **par morceau** (barre, tôle…) : `matieres` (catalogue qui grandit), `matiere_pieces` (code `B00001`, reste, chute / épuisé,
  emplacement, n° de coulée, certificat), `matiere_mouvements` (journal : entrée, retrait avec affaire, correction, rebut),
  `matiere_demandes` (demandée → validée → commandée → reçue, ou refusée / annulée), `matiere_fournisseurs` (qui fournit quelle matière).
- Droits : tous consultent, retirent et font des demandes ; le gestionnaire crée les matières, réceptionne, corrige, traite les demandes.
  Un utilisateur ne voit que ses demandes. Prix des fournisseurs visibles du gestionnaire seulement.
- Fournisseurs, emplacements, unités, étiquettes : **tables et routes partagées avec le Stock** (`requireApp(['stock','matiere'])`).
- Retrait : verrou sur le morceau, jamais plus que le reste, `client_id` contre le double envoi, statut recalculé (chute sous `longueur_mini`).
- Pages : `/matiere` (bureau), `/m/matiere` et QR `/q/B…` → `/m/piece/B…` (téléphone). Export Excel (gestionnaire).
- Réservation de véhicule : « Réservé pour » = liste du personnel QHSE (MariaDB, lecture seule, `QHSE_DB_*` dans `.env`, fichier
  `qhse-lecture.env` à côté de INSTALLER.bat), sinon comptes du Hub (`GET /api/auth/annuaire`).
- Tests : `npm test` (41) ; navigateur : `e2e-matiere.mjs` (pile locale seulement).
- Mise en service : app `matiere` dans `schema.sql` du Hub → INSTALLER.bat, puis donner l'accès « Stock matière » ; nouvelle release du Hub
  (tuile + `main.js` / `apps/index.js` + icône `asset/apps/matiere.png`, copie provisoire de l'icône Stock).

## 17. Confirmation des réservations, rôle Achat, notifications
- **Véhicules** : une demande d'un utilisateur est `en_attente` (elle **bloque déjà le créneau**) jusqu'à ce qu'un gestionnaire la
  confirme (`active`) ou la refuse (`refusee`, raison obligatoire, visible du demandeur 14 jours). Un gestionnaire réserve
  directement (`active`). Changer les dates d'une réservation confirmée la remet en attente (sauf par un gestionnaire).
  Routes : `GET /vehicules/reservations/a-confirmer`, `POST …/reservations/:id/confirmer|refuser`. Planning : barres hachurées ⏳,
  panneau « à confirmer » (bureau + téléphone). La prise d'un véhicule avertit aussi si une demande en attente commence dans l'heure.
- **Rôle `achat`** (Hub : `stock` et `matiere` = `user` < `achat` < `gestionnaire`, `ROLES` de `logistique/src/auth.js` et `schema.sql` du Hub) :
  traite les demandes de matière (`traiter`, `recevoir`, annulation) avec **délai de livraison** (`date_attendue`), **n° de commande**
  (`reference`) et fournisseur ; gère les commandes fournisseurs du Stock et les fournisseurs ; voit les prix. Le gestionnaire garde tout.
  Achat ne crée ni articles ni matières (gestionnaire).
- **Notifications** : `GET /api/notifications` (lecture seule) → à confirmer (gestionnaire Véhicules), demandes à traiter (Achat /
  gestionnaire Matière), commandes en retard (Stock), et la réponse à SES demandes (3 jours). Hub : `frontend/renderer/js/notifications.js`
  (bandeau d'accueil, pastilles du menu, notification bureau quand du travail arrive), IPC `logistique:notifications`.
- Tests : `npm test` (47, dont `validation.test.js`) ; navigateur : `e2e-validation.mjs` (pile locale seulement).
- Mise en service : INSTALLER.bat (schéma Hub avec `achat` + serveur logistique), release du Hub, puis donner le rôle « Achat »
  dans Administration > Utilisateurs et accès.
