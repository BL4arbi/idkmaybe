# Plan : Stock, Machines, Véhicules (handout pour Claude Code)

Ce document sert de cahier des charges et de plan de travail. Chaque session
Claude Code reprend **une phase** : on la lit en entier, on lit `HANDOFF.md`
(règles du Hub), puis on livre la phase avec ses tests avant de passer à la
suivante. **Phase 1 = stock des consommables avec QR code au téléphone.** Les
phases suivantes sont décrites pour que le modèle de données de la phase 1
ne les bloque pas, mais on ne les code pas tant que la 1 n'est pas en service.

---

## 0. Besoins (notes de départ, à garder)

- **Machines** (~150) : nom, état (maintenance…), nomenclature (celle de
  Fred), poids, dimensions, nombre de caisses et localisation de chaque
  caisse, vue éclatée avec la référence des pièces à changer (à terme intégrée
  au fichier STEP), accessibilité, mesures (à préciser, voir §8).
  Fournisseur → pièces → référence et emplacement.
  Emplacements distingués : origine → destination (ex. « Agora »).
  Commentaires de traçabilité.
- **Consommables** (huile de coupe… armoire bleue R&D) : référence, stock tenu
  à jour, alerte quand il manque, commandes automatiques, **mise à jour du
  stock en scannant un QR code au téléphone**.
- **Matière** : le stock doit dire précisément ce qui reste.
- **Véhicules** : plaque, date du contrôle technique, attribution par
  intervention avec historique, réservation (même principe pour les machines).
- **Téléphone** : une version téléphone pour mettre à jour vite (scan du QR
  collé sur la machine ou le produit). D'abord sur le Wi-Fi de l'entreprise,
  plus tard depuis un autre réseau.

---

## 1. Décisions d'architecture

### 1.1 Un serveur « logistique », plusieurs apps dans le Hub

- Un nouveau service **`tacquet-logistique`** (Node 22 + Express 4 + `pg`,
  comme l'API du Hub), dans ce dépôt : `logistique/`. Base Postgres à lui :
  **`tacquet_logistique`** sur le même Postgres que le Hub (192.168.0.134).
  Port **4200**. Séparé de l'API du Hub : un bug dans le stock ne bloque
  jamais la connexion au Hub.
- Il sert **lui-même ses pages web** (HTML/CSS/JS sans framework, même style
  que `frontend/renderer` : mêmes couleurs, mode jour/sombre, logo) :
  - pages bureau : `/stock`, plus tard `/machines`, `/vehicules` ;
  - pages téléphone : `/m/...` (grands boutons, une main, lisibles dehors).
- Dans le Hub, chaque pan est **une app à part** dans le menu, ouverte comme
  l'Assistant Tacquet (vue web + cookie `hub_token`, voir
  `electron/apps/assistant-host.js`) :

  | Clé Hub | Nom | Rôles (du plus faible au plus fort) | Phase |
  |---|---|---|---|
  | `stock` | Stock | `user`, `gestionnaire` | 1 |
  | `machines` | Parc machines | `user`, `gestionnaire` | 3 |
  | `vehicules` | Véhicules | `user`, `gestionnaire` | 4 |

  Avantage : une nouvelle fonction = mise à jour du serveur seulement, **pas
  de nouvelle release du Hub** (sauf pour ajouter une clé d'app).
- Authentification : le serveur logistique vérifie le jeton du Hub auprès de
  `GET {HUB_API_URL}/api/auth/me` (comme le Tracker, `C:\thomas_app\backend`
  route `hub-login`), résultat gardé **15 s en mémoire** par jeton (un accès retiré dans le Hub s'éteint en 15 s au plus ; `/me` relit déjà l'utilisateur à chaque appel) pour ne
  pas solliciter le Hub à chaque requête. Le rôle vient de `apps[].role`.
  Pas de comptes propres : les comptes sont ceux du Hub.
  - Hub : cookie `hub_token` posé par le Hub sur la vue.
  - Téléphone : écran de connexion avec l'email et le mot de passe du Hub
    (`POST {HUB}/api/auth/login`, relayé par le serveur logistique), session
    gardée 30 jours dans un cookie `httpOnly` sur le téléphone.
- Toutes les tables ont `created_at`, `created_by` (id + nom Hub) : on sait
  toujours qui a fait quoi.

### 1.2 Le stock = un journal de mouvements (règle centrale)

**On ne modifie jamais une quantité à la main.** Chaque entrée, sortie,
transfert ou inventaire est une ligne de `mouvements` ; la quantité en stock
est la somme des mouvements. Conséquences :
- l'historique est complet (qui, quand, combien, d'où, vers où, commentaire) ;
- deux personnes qui scannent en même temps ne s'écrasent pas ;
- un inventaire (« j'ai compté 12 ») crée un mouvement d'ajustement
  (`+/-` l'écart), visible comme tel ;
- une erreur se corrige par un mouvement inverse, jamais en effaçant.

La table `stock_actuel` (article × emplacement → quantité) est mise à jour
dans **la même transaction** que le mouvement, pour des lectures instantanées ;
une commande `npm run verifier-stock` recalcule tout depuis le journal et
signale les écarts (test de cohérence).

### 1.3 QR code : la caméra du téléphone, sans appli

Point d'attention : sur un site en `http://` (pas `https`), **les navigateurs
interdisent à une page d'ouvrir la caméra**. Donc en phase 1 on **ne scanne
pas dans la page** : le QR contient une **adresse**, l'appareil photo normal
du téléphone (iPhone et Android le font tout seuls) la reconnaît et ouvre la
page de l'article. Rien à installer, ça marche en `http` sur le Wi-Fi.

- Contenu du QR : `http://<serveur>:4200/q/<CODE>`
- `CODE` court, stable, jamais réutilisé, préfixé par le type :
  `C` consommable, `A` matière, `E` emplacement, puis plus tard `M` machine,
  `K` caisse, `V` véhicule. Ex. `C00042`, `E00007`. Le code est aussi imprimé
  en clair sous le QR (lecture à l'œil, recherche au clavier).
- **Adresse du serveur dans les QR : demander au service informatique un nom
  interne** (ex. `logistique.tacquet.local` → 192.168.0.134) **avant
  d'imprimer les étiquettes**. Avec une IP en dur, un déménagement du serveur
  (AWS…) obligerait à réimprimer toutes les étiquettes. Réglage
  `PUBLIC_URL` dans le `.env` du serveur.
- `/q/<CODE>` redirige vers la bonne page selon le préfixe.
- Phase 5 (HTTPS) : scanner dans la page en continu (inventaire rapide), avec
  la même étiquette.

### 1.4 Déploiement

- Comme le Hub : un dossier dans le zip `dist/tacquet-134` (`logistique/` +
  Dockerfile), installé par `install.ps1` (conteneur Docker, port 4200,
  pare-feu 4200 sur le **serveur**, base créée si absente, sauvegarde avant
  mise à jour, retour arrière si le service ne répond pas).
- Sauvegarde : `pg_dump` quotidien de `tacquet_logistique` (tâche planifiée
  sur 134, 30 jours gardés). Le stock devient une donnée de production.
- Tests en local : `docker-compose.local.yml` reçoit un service
  `logistique` (comme `api`), base de test jetable. **Jamais de test sur la
  base de 134.**

---

## 2. Phase 1 : stock des consommables + QR code (à faire en premier)

### 2.1 Ce que ça fait

1. Le gestionnaire crée les **emplacements** (ex. Atelier > Armoire bleue R&D
   > Étagère 2) et les **articles** (huile de coupe 5 L, disques, gants…),
   avec un seuil d'alerte.
2. Il imprime les **étiquettes QR** (une par article, collée sur le bac ou
   l'étagère ; une par emplacement).
3. Au téléphone : on vise l'étiquette avec l'appareil photo → la page de
   l'article s'ouvre → gros boutons **Prendre** / **Remettre** /
   **Inventaire** → quantité (−1, +1, clavier numérique) → emplacement
   proposé (le dernier utilisé, ou scan de l'étiquette d'emplacement) →
   commentaire facultatif (« chantier 24-05-0339 ») → **Valider**. Fini en
   3 touches pour le cas courant.
4. Sous le seuil : l'article passe en **« à commander »** : badge dans le
   Hub (app Stock), liste « à commander » groupée par fournisseur. Phase 1 :
   pas d'envoi automatique de commande (voir phase 2).
5. Dans le Hub (bureau) : liste des articles avec recherche, filtres
   (emplacement, à commander), fiche article (stock par emplacement, journal
   des mouvements), export Excel, saisie des réceptions de commande.

### 2.2 Données (Postgres `tacquet_logistique`)

```sql
emplacements (id, code UNIQUE, nom, parent_id → emplacements, actif, created_at, created_by)
fournisseurs (id, nom, contact, email, tel, notes, actif)
articles (
  id, code UNIQUE,              -- C00042
  type,                         -- 'consommable' (phase 2 : 'matiere')
  nom, description, unite,      -- 'pièce', 'L', 'boîte', 'm'…
  ref_fournisseur, fournisseur_id → fournisseurs,
  seuil_alerte NUMERIC,         -- en dessous : à commander
  quantite_commande NUMERIC,    -- quantité habituelle à commander
  emplacement_defaut_id → emplacements,
  photo, actif, created_at, created_by)
mouvements (
  id, article_id, type,         -- 'entree' | 'sortie' | 'transfert' | 'inventaire' | 'correction'
  quantite NUMERIC,             -- toujours positive ; le type donne le sens
  emplacement_origine_id, emplacement_dest_id,
  ecart NUMERIC,                -- pour 'inventaire' : compté − attendu
  commentaire, source,          -- 'telephone' | 'hub' | 'import'
  annule_par → mouvements,      -- une correction pointe le mouvement corrigé
  created_at, created_by_id, created_by_nom)
stock_actuel (article_id, emplacement_id, quantite, PRIMARY KEY (article_id, emplacement_id))
```

Règles : quantités `NUMERIC` (litres, mètres) ; une sortie qui ferait passer
sous zéro est **refusée** avec un message clair (« il en reste 2 ici »),
sauf par un inventaire ; schéma idempotent (`CREATE ... IF NOT EXISTS`)
appliqué au démarrage comme `backend/src/db/migrate.js`.

### 2.3 API (préfixe `/api`, jeton Hub obligatoire)

| Méthode | Route | Rôle min. |
|---|---|---|
| GET | `/articles?q=&emplacement=&a_commander=` | user |
| GET | `/articles/:code` (fiche + stock par emplacement + 50 derniers mouvements) | user |
| POST/PATCH | `/articles`, `/articles/:id` | gestionnaire |
| GET/POST/PATCH | `/emplacements`, `/fournisseurs` | lecture user, écriture gestionnaire |
| POST | `/mouvements` `{ article, type, quantite, origine, dest, commentaire }` | user (inventaire et correction : gestionnaire) |
| GET | `/mouvements?article=&depuis=&utilisateur=` | user |
| GET | `/a-commander` (groupé par fournisseur) | user |
| GET | `/etiquettes.pdf?codes=C00042,C00043` | gestionnaire |
| POST | `/import` (Excel des articles existants) | gestionnaire |
| GET | `/export.xlsx` | user |

`POST /mouvements` accepte un `client_id` (UUID créé par le téléphone) :
renvoyer deux fois la même requête (réseau Wi-Fi qui coupe, double appui)
**n'enregistre qu'un mouvement**.

### 2.4 Étiquettes

- PDF A4 généré par le serveur (`qrcode` + `pdfkit`), planche d'étiquettes
  autocollantes (format à confirmer, voir §8), et format unitaire pour une
  imprimante d'étiquettes si l'atelier en a une.
- Chaque étiquette : QR, code en clair, nom de l'article, logo Tacquet.
- QR en niveau de correction **M** minimum (étiquettes salies en atelier),
  taille ≥ 2,5 cm.

### 2.5 Écrans téléphone (`/m`)

- Connexion (email + mot de passe Hub, « Se souvenir de moi » coché).
- Page article (ouverte par le QR) : nom, photo, **stock ici / total**, trois
  gros boutons, confirmation verte plein écran après validation.
- Page emplacement (QR d'emplacement) : ce qu'il contient, et « Inventaire de
  cet emplacement » (compter article par article).
- Recherche (pour un article sans étiquette) et « derniers articles ».
- Fonctionne en mode jour/sombre ; testé sur un iPhone et un Android réels.

### 2.6 Tests à livrer avec la phase 1

- API : mouvements et `stock_actuel` cohérents (recalcul depuis le journal),
  refus sous zéro, double envoi = un mouvement, 15 personnes qui sortent le
  même article en même temps → stock juste, rôles (user ne crée pas
  d'article, n'a pas accès sans l'app Stock dans le Hub).
- Bout en bout dans le Hub (CDP, comme `e2e-assistant`), et sur téléphone
  (vue mobile du navigateur intégré + un vrai téléphone sur le Wi-Fi).
- Étiquette imprimée, scannée par l'appareil photo d'un iPhone et d'un
  Android → la bonne page s'ouvre.

### 2.7 Terminé quand

L'armoire bleue R&D est entièrement étiquetée, ses articles importés, et
pendant une semaine les sorties sont faites au téléphone ; l'inventaire de fin
de semaine donne un écart nul ou expliqué.

---

## 3. Phase 2 : fournisseurs, commandes, matière

- **Commandes** : « à commander » → le gestionnaire valide un **bon de
  commande** par fournisseur (PDF, quantités pré-remplies avec
  `quantite_commande`) ; statuts brouillon → envoyée → reçue (partiellement) ;
  la réception crée les mouvements d'entrée. L'envoi automatique par email au
  fournisseur ne vient qu'après validation par l'utilisateur de ce
  fonctionnement (une commande part chez un tiers : toujours une validation
  humaine au début).
- Notifications : badge dans le Hub + résumé quotidien « à commander » dans
  l'app Stock. (Email interne en option si le serveur SMTP du Tracker est
  utilisable.)
- **Matière** (`articles.type = 'matiere'`) : « ce qui reste doit être
  précis », donc la matière se suit **par morceau** (`matiere_pieces` :
  nuance, forme, dimensions, longueur/surface restante, emplacement, n° de
  coulée/certificat) ; une découpe crée un mouvement et met à jour la longueur
  restante ; une chute sous la longueur mini passe en « chute ». QR par barre ou
  par rack.

## 4. Phase 3 : parc machines (~150)

- `machines` : code `M…`, nom, catégorie, n° de série, état (`en service`,
  `en maintenance`, `hors service`, `en chantier`, `réservée`), poids,
  dimensions (L×l×h), accessibilité (encombrement, levage, alimentation…),
  emplacement actuel, photo, documents (notice, PV).
- `caisses` : code `K…`, machine, n° de caisse (1/4…), contenu, poids,
  dimensions, emplacement. QR sur chaque caisse : scan = « caisse 2/4 de la
  machine X, ici ».
- **Nomenclature** (celle de Fred) : `nomenclature` machine → pièces
  (repère, désignation, réf. fabricant, réf. fournisseur, fournisseur,
  quantité, pièce d'usure oui/non, emplacement de la pièce de rechange en
  stock → lien vers `articles`). Import depuis son fichier (format à
  récupérer, voir §8).
- **Vue éclatée** : image ou PDF avec repères cliquables → la pièce dans la
  nomenclature. Ensuite : affichage du **STEP** dans la page (bibliothèque
  `occt-import-js` + three.js, lecture dans le navigateur) avec les pièces
  reliées aux repères ; à étudier sur les vrais fichiers avant de promettre.
- **Maintenance** : plan (tous les N heures/mois), interventions (date, qui,
  pièces changées → sortie de stock automatique, commentaire), historique.
- **Déplacements** : origine → destination (atelier, chantier, « Agora »…),
  date, qui, commentaire de traçabilité ; la machine et ses caisses suivent.
- Mesures : voir §8 (lien possible avec Tacquet Measure).

## 5. Phase 4 : véhicules et réservations

- `vehicules` : code `V…`, plaque, modèle, date du prochain contrôle
  technique (alerte 30 jours avant), entretien, kilométrage, documents.
- Attribution : à une personne et/ou à une intervention (n° d'affaire), avec
  historique ; scan du QR du véhicule (pare-soleil) au départ et au retour,
  kilométrage saisi.
- **Réservations** communes véhicules + machines : calendrier, conflit
  refusé, une réservation passe la machine en « réservée » sur la période.

## 6. Phase 5 : hors du Wi-Fi, scan dans la page

- **Recommandation : un VPN** (WireGuard, ou celui que l'informatique
  utilise déjà) plutôt qu'une redirection de port : ouvrir le port 4200 sur
  Internet exposerait le stock et les comptes du Hub. Si une ouverture
  publique est décidée : HTTPS obligatoire (nom de domaine + certificat Let's
  Encrypt via un reverse proxy, ex. Caddy), limitation des tentatives de
  connexion, journal d'accès.
- Avec HTTPS : scanner dans la page (`BarcodeDetector`, sinon `zxing-js`),
  enchaînement rapide pour les inventaires, et appli installable (PWA). Les
  étiquettes déjà collées restent valables (même `CODE`).
- Mode hors ligne (entrepôt sans réseau) : file d'attente des mouvements sur
  le téléphone, envoyés au retour du réseau ; possible grâce au `client_id`.

---

## 7. Règles (en plus de celles de `HANDOFF.md`)

- Ne rien toucher aux bases QHSE, Tracker, Assistant : la logistique a sa base.
- Aucune quantité modifiée sans mouvement (§1.2). Pas de suppression de
  mouvement, d'article ou de machine : `actif = false`.
- Toute page téléphone est testée en vrai sur iPhone et Android.
- Chaque phase : tests automatiques + essai réel avant mise en service ;
  mise à jour de ce fichier (cocher, noter les décisions prises).

## 8. Questions à trancher avant ou pendant la phase concernée

| # | Question | Phase |
|---|---|---|
| 1 | Nom interne pour le serveur (ex. `logistique.tacquet.local`) : à demander à l'informatique avant d'imprimer | 1 |
| 2 | Étiquettes : planche A4 (quelle référence) ou imprimante d'étiquettes (marque/modèle) ? | 1 |
| 3 | Liste actuelle des consommables (Excel ?) pour l'import, et qui sera gestionnaire | 1 |
| 4 | « Commande auto » : proposer le bon de commande à valider, ou l'envoyer tout seul au fournisseur ? | 2 |
| 5 | Matière : suivie par morceau (longueur restante) ou par quantité totale ? | 2 |
| 6 | Nomenclature de Fred : format du fichier (Excel, export SolidWorks ?) | 3 |
| 7 | « Agora » : un site, un client, un entrepôt ? Liste des lieux d'origine/destination | 3 |
| 8 | « Possibilité de mesurer les … » : mesurer quoi (pièces sur la vue éclatée avec Tacquet Measure ?) | 3 |
| 9 | Les vues éclatées existent-elles déjà (PDF, STEP) pour les 150 machines ? | 3 |
| 10 | Téléphones : personnels ou de l'entreprise ? iPhone, Android ou les deux ? | 1 |

## 9. Décisions prises (3 nov. 2026)

- Le **gestionnaire** est un rôle de l'app Stock dans l'administration du Hub
  (comme les autres apps) ; il crée articles et emplacements, génère et
  imprime les QR. Les codes QR sont générés par le serveur (pas saisis à la main).
- Pas d'Excel de départ : les articles sont créés dans l'app (import Excel
  conservé en option).
- Pas de nom interne pour le serveur : on tourne sur l'IP 192.168.0.134. Un
  déménagement serait rare ; au pire on réimprime les étiquettes.
- Inventaire/correction : `gestionnaire` seulement. Correction = mouvement
  inverse (colonne `corrige_id`), une seule fois par mouvement.
- Seuil : « à commander » quand le total est **inférieur ou égal** au seuil.
- Côté Hub (fait) : `remote-host.js` générique, clés `stock`/`machines`/
  `vehicules` prévues, app `stock` déclarée dans `schema.sql`.

## 10. Avancement

- [~] Phase 1 : stock consommables + QR (armoire bleue R&D en pilote)
  - [x] Serveur `logistique/`, base, mouvements, API, import/export Excel, étiquettes PDF
  - [x] Pages bureau (`/stock`) et téléphone (`/m`), app « Stock » dans le Hub
  - [x] Tests : 19 API + navigateur + vrai Hub + décodage du QR (voir HANDOFF §14)
  - [x] Installation sur 134 préparée (`dist/tacquet-134`), sauvegarde quotidienne
  - [ ] Mise en service sur 134 + release du Hub
  - [ ] Essai réel iPhone + Android, étiquette imprimée et scannée
  - [ ] Pilote armoire bleue R&D une semaine, inventaire de fin de semaine
- [~] Phase 2 : commandes fournisseurs, matière
  - [x] Commandes : brouillon → envoyée → reçue (partielle), bon PDF, réception = entrées de stock, « attendu » pris en compte
  - [ ] Matière suivie par morceau (question n°5 à trancher)
- [ ] Phase 3 : parc machines
- [~] Phase 4 : véhicules et réservations
  - [x] Parc (import du listing Excel), prise/retour avec km, dernier utilisateur, planning de réservations
  - [x] Rappels contrôle technique / pollution… pour le gestionnaire du parc (bannière + pastille dans le Hub)
  - [ ] Mise en service sur 134, import du vrai listing, essai téléphone, release du Hub
  - [ ] Réservation des machines (même principe, quand le parc machines existera)
- [ ] Phase 5 : accès hors Wi-Fi (VPN/HTTPS), scan dans la page
