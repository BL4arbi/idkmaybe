-- Base tacquet_logistique (stock, puis machines et véhicules). Idempotent :
-- appliqué à chaque démarrage, n'efface jamais rien.

CREATE SEQUENCE IF NOT EXISTS seq_article START 1;      -- C00001
CREATE SEQUENCE IF NOT EXISTS seq_emplacement START 1;  -- E00001

CREATE TABLE IF NOT EXISTS emplacements (
  id             SERIAL PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  nom            TEXT NOT NULL,
  parent_id      INT REFERENCES emplacements(id),
  actif          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id  INT,
  created_by_nom TEXT
);

CREATE TABLE IF NOT EXISTS fournisseurs (
  id             SERIAL PRIMARY KEY,
  nom            TEXT NOT NULL,
  contact        TEXT,
  email          TEXT,
  tel            TEXT,
  notes          TEXT,
  actif          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id  INT,
  created_by_nom TEXT
);

ALTER TABLE fournisseurs ADD COLUMN IF NOT EXISTS lien TEXT;   -- site / page de commande

-- Modifications de fiches : version (contrôle d'édition simultanée) + qui/quand.
ALTER TABLE emplacements ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE emplacements ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE emplacements ADD COLUMN IF NOT EXISTS updated_by_id INT;
ALTER TABLE emplacements ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;
ALTER TABLE fournisseurs ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE fournisseurs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE fournisseurs ADD COLUMN IF NOT EXISTS updated_by_id INT;
ALTER TABLE fournisseurs ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;

-- Historique des modifications de fiches (jamais effacé).
CREATE TABLE IF NOT EXISTS historique (
  id          BIGSERIAL PRIMARY KEY,
  entite      TEXT NOT NULL CHECK (entite IN ('article', 'fournisseur', 'emplacement')),
  entite_id   INT NOT NULL,
  action      TEXT NOT NULL,                -- creation | modification
  changements JSONB NOT NULL DEFAULT '{}',  -- { champ: { de, vers } }
  user_id     INT,
  user_nom    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS historique_entite_idx ON historique (entite, entite_id, created_at DESC);

CREATE TABLE IF NOT EXISTS articles (
  id                    SERIAL PRIMARY KEY,
  code                  TEXT NOT NULL UNIQUE,
  type                  TEXT NOT NULL DEFAULT 'consommable' CHECK (type IN ('consommable', 'matiere')),
  nom                   TEXT NOT NULL,
  description           TEXT,
  unite                 TEXT NOT NULL DEFAULT 'pièce',
  ref_fournisseur       TEXT,
  fournisseur_id        INT REFERENCES fournisseurs(id),
  seuil_alerte          NUMERIC CHECK (seuil_alerte IS NULL OR seuil_alerte >= 0),
  quantite_commande     NUMERIC CHECK (quantite_commande IS NULL OR quantite_commande >= 0),
  emplacement_defaut_id INT REFERENCES emplacements(id),
  photo                 TEXT,
  actif                 BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id         INT,
  created_by_nom        TEXT
);
CREATE INDEX IF NOT EXISTS articles_nom_idx ON articles (lower(nom));
ALTER TABLE articles ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS updated_by_id INT;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;

-- Unités de stockage (pièce, lot, carton…) : liste commune, enrichie par les gestionnaires.
CREATE TABLE IF NOT EXISTS unites (
  id             SERIAL PRIMARY KEY,
  nom            TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_nom TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS unites_nom_uq ON unites (lower(nom));
INSERT INTO unites (nom) VALUES ('pièce'), ('lot'), ('boîte'), ('carton'), ('paquet'), ('sachet'), ('palette'),
  ('rouleau'), ('bobine'), ('paire'), ('jeu'), ('kit'), ('m'), ('L'), ('kg') ON CONFLICT DO NOTHING;
INSERT INTO unites (nom) SELECT DISTINCT unite FROM articles ON CONFLICT DO NOTHING;

-- Journal : on ne modifie ni ne supprime jamais une ligne. Une erreur se
-- corrige par un mouvement 'correction' (inverse du mouvement visé).
CREATE TABLE IF NOT EXISTS mouvements (
  id                     BIGSERIAL PRIMARY KEY,
  article_id             INT NOT NULL REFERENCES articles(id),
  type                   TEXT NOT NULL CHECK (type IN ('entree', 'sortie', 'transfert', 'inventaire', 'correction')),
  quantite               NUMERIC NOT NULL CHECK (quantite >= 0),
  emplacement_origine_id INT REFERENCES emplacements(id),
  emplacement_dest_id    INT REFERENCES emplacements(id),
  ecart                  NUMERIC,                          -- inventaire : compté - attendu
  commentaire            TEXT,
  source                 TEXT NOT NULL DEFAULT 'hub' CHECK (source IN ('telephone', 'hub', 'import')),
  corrige_id             BIGINT REFERENCES mouvements(id), -- correction : mouvement corrigé
  client_id              UUID,                             -- anti-doublon (double appui, réseau coupé)
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id          INT NOT NULL,
  created_by_nom         TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mouvements_client_id_uq ON mouvements (client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS mouvements_corrige_uq ON mouvements (corrige_id) WHERE corrige_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mouvements_article_idx ON mouvements (article_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mouvements_date_idx ON mouvements (created_at DESC);

-- Lecture rapide : toujours mise à jour dans la transaction du mouvement.
CREATE TABLE IF NOT EXISTS stock_actuel (
  article_id     INT NOT NULL REFERENCES articles(id),
  emplacement_id INT NOT NULL REFERENCES emplacements(id),
  quantite       NUMERIC NOT NULL CHECK (quantite >= 0),
  PRIMARY KEY (article_id, emplacement_id)
);

-- "Atelier > Armoire bleue R&D > Étagère 2"
CREATE OR REPLACE VIEW emplacements_chemin AS
  WITH RECURSIVE t AS (
    SELECT id, nom::text AS chemin FROM emplacements WHERE parent_id IS NULL
    UNION ALL
    SELECT e.id, t.chemin || ' > ' || e.nom FROM emplacements e JOIN t ON e.parent_id = t.id
  )
  SELECT id, chemin FROM t;

-- ═══ Commandes fournisseurs ═══════════════════════════════════════════════
-- brouillon -> envoyee -> partielle -> recue ; annulee. Une réception = mouvements
-- d'entrée rattachés à la ligne (mouvements.commande_ligne_id) : le stock reste
-- toujours le journal.
CREATE SEQUENCE IF NOT EXISTS seq_commande START 1;   -- BC00001

CREATE TABLE IF NOT EXISTS commandes (
  id               SERIAL PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,
  fournisseur_id   INT NOT NULL REFERENCES fournisseurs(id),
  statut           TEXT NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'envoyee', 'partielle', 'recue', 'annulee')),
  reference        TEXT,             -- n° de commande / confirmation chez le fournisseur
  date_attendue    DATE,
  commentaire      TEXT,
  date_envoi       TIMESTAMPTZ,
  envoyee_par_nom  TEXT,
  date_cloture     TIMESTAMPTZ,
  version          INT NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id    INT,
  created_by_nom   TEXT,
  updated_at       TIMESTAMPTZ,
  updated_by_id    INT,
  updated_by_nom   TEXT
);
CREATE INDEX IF NOT EXISTS commandes_statut_idx ON commandes (statut, created_at DESC);

CREATE TABLE IF NOT EXISTS commande_lignes (
  id                  SERIAL PRIMARY KEY,
  commande_id         INT NOT NULL REFERENCES commandes(id),
  article_id          INT NOT NULL REFERENCES articles(id),
  quantite_commandee  NUMERIC NOT NULL CHECK (quantite_commandee > 0),
  quantite_recue      NUMERIC NOT NULL DEFAULT 0 CHECK (quantite_recue >= 0),
  UNIQUE (commande_id, article_id)
);
CREATE INDEX IF NOT EXISTS commande_lignes_article_idx ON commande_lignes (article_id);

ALTER TABLE mouvements ADD COLUMN IF NOT EXISTS commande_ligne_id INT REFERENCES commande_lignes(id);
CREATE INDEX IF NOT EXISTS mouvements_ligne_idx ON mouvements (commande_ligne_id) WHERE commande_ligne_id IS NOT NULL;

-- Historique : les commandes et les véhicules y sont aussi.
ALTER TABLE historique DROP CONSTRAINT IF EXISTS historique_entite_check;
ALTER TABLE historique ADD CONSTRAINT historique_entite_check
  CHECK (entite IN ('article', 'fournisseur', 'emplacement', 'commande', 'vehicule', 'matiere', 'piece', 'demande'));

-- ═══ Véhicules ════════════════════════════════════════════════════════════
CREATE SEQUENCE IF NOT EXISTS seq_vehicule START 1;   -- V00001

CREATE TABLE IF NOT EXISTS vehicules (
  id                        SERIAL PRIMARY KEY,
  code                      TEXT NOT NULL UNIQUE,
  plaque                    TEXT NOT NULL,
  modele                    TEXT,
  attribution               TEXT,          -- personne ou service à qui il est affecté (ex. « Agence du nord »)
  etat                      TEXT NOT NULL DEFAULT 'disponible' CHECK (etat IN ('disponible', 'en_maintenance', 'hors_service')),
  date_controle_technique   DATE,
  date_controle_pollution   DATE,
  date_assurance            DATE,
  date_entretien            DATE,
  kilometrage               INT CHECK (kilometrage IS NULL OR kilometrage >= 0),
  notes                     TEXT,
  actif                     BOOLEAN NOT NULL DEFAULT TRUE,
  version                   INT NOT NULL DEFAULT 1,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id             INT,
  created_by_nom            TEXT,
  updated_at                TIMESTAMPTZ,
  updated_by_id             INT,
  updated_by_nom            TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicules_plaque_uq ON vehicules (upper(replace(replace(plaque, '-', ''), ' ', '')));

-- Prises / retours : qui a eu le véhicule, quand, kilométrage, pour quelle affaire.
-- L'index partiel garantit en base qu'un véhicule n'a qu'une sortie en cours.
CREATE TABLE IF NOT EXISTS vehicule_usages (
  id               BIGSERIAL PRIMARY KEY,
  vehicule_id      INT NOT NULL REFERENCES vehicules(id),
  user_id          INT,
  user_nom         TEXT NOT NULL,
  debut            TIMESTAMPTZ NOT NULL DEFAULT now(),
  fin              TIMESTAMPTZ,
  km_debut         INT,
  km_fin           INT,
  affaire          TEXT,
  commentaire      TEXT,
  source           TEXT NOT NULL DEFAULT 'hub',
  cloture_par_nom  TEXT,          -- renseigné si quelqu'un d'autre a clôturé (oubli de retour)
  cloture_note     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicule_usage_ouvert_uq ON vehicule_usages (vehicule_id) WHERE fin IS NULL;
CREATE INDEX IF NOT EXISTS vehicule_usages_idx ON vehicule_usages (vehicule_id, debut DESC);

-- Planning : réservations (un conflit est refusé, vérifié sous verrou du véhicule).
CREATE TABLE IF NOT EXISTS vehicule_reservations (
  id               SERIAL PRIMARY KEY,
  vehicule_id      INT NOT NULL REFERENCES vehicules(id),
  user_id          INT,
  user_nom         TEXT NOT NULL,        -- pour qui (par défaut celui qui réserve)
  debut            TIMESTAMPTZ NOT NULL,
  fin              TIMESTAMPTZ NOT NULL,
  affaire          TEXT,
  motif            TEXT,
  statut           TEXT NOT NULL DEFAULT 'active' CHECK (statut IN ('active', 'annulee')),
  version          INT NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id    INT,
  created_by_nom   TEXT,
  annulee_par_nom  TEXT,
  annulee_at       TIMESTAMPTZ,
  CHECK (fin > debut)
);
CREATE INDEX IF NOT EXISTS vehicule_resa_idx ON vehicule_reservations (vehicule_id, debut) WHERE statut = 'active';

-- Confirmation : la demande d'un utilisateur reste « en_attente » (elle bloque déjà le créneau) jusqu'à
-- ce qu'un gestionnaire la confirme (« active ») ou la refuse (« refusee », avec la raison).
ALTER TABLE vehicule_reservations DROP CONSTRAINT IF EXISTS vehicule_reservations_statut_check;
ALTER TABLE vehicule_reservations ADD CONSTRAINT vehicule_reservations_statut_check
  CHECK (statut IN ('en_attente', 'active', 'refusee', 'annulee'));
ALTER TABLE vehicule_reservations ADD COLUMN IF NOT EXISTS decide_par_nom TEXT;
ALTER TABLE vehicule_reservations ADD COLUMN IF NOT EXISTS decide_at TIMESTAMPTZ;
ALTER TABLE vehicule_reservations ADD COLUMN IF NOT EXISTS motif_refus TEXT;
CREATE INDEX IF NOT EXISTS vehicule_resa_attente_idx ON vehicule_reservations (created_at) WHERE statut = 'en_attente';

-- Rappel avant la sortie : la gestion marque « véhicule remis » (remis_at) pour retirer l'alerte à tous les gestionnaires.
ALTER TABLE vehicule_reservations ADD COLUMN IF NOT EXISTS remis_at TIMESTAMPTZ;
ALTER TABLE vehicule_reservations ADD COLUMN IF NOT EXISTS remis_par_nom TEXT;

-- Réponses à ses demandes que la personne a fermées avec la croix (par personne ; clé = « resa:12:refusee »…).
CREATE TABLE IF NOT EXISTS notif_vues (
  user_id INT NOT NULL,
  cle     TEXT NOT NULL,
  vu_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, cle)
);

-- ═══ Stock matière (matière brute) ════════════════════════════════════════
-- Catalogue des matières (la liste grandit à chaque ajout), les morceaux réels (barre, tôle…)
-- avec ce qu'il reste, chaque retrait tracé, et les demandes des utilisateurs.
CREATE SEQUENCE IF NOT EXISTS seq_matiere_piece START 1;     -- B00001 (QR sur le morceau)
CREATE SEQUENCE IF NOT EXISTS seq_matiere_demande START 1;   -- D00001

CREATE TABLE IF NOT EXISTS matieres (
  id             SERIAL PRIMARY KEY,
  nom            TEXT NOT NULL,                 -- désignation complète, ex. « Inox 304L rond Ø30 »
  nuance         TEXT,
  forme          TEXT,                          -- barre ronde, plat, tube, tôle…
  dimensions     TEXT,
  unite          TEXT NOT NULL DEFAULT 'mm',    -- unité de mesure suivie (mm, m, kg, pièce…)
  longueur_mini  NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (longueur_mini >= 0), -- sous ce reste : « chute »
  stock_mini     NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (stock_mini >= 0),    -- alerte quand le total passe dessous
  notes          TEXT,
  actif          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id  INT,
  created_by_nom TEXT,
  version        INT NOT NULL DEFAULT 1,
  updated_at     TIMESTAMPTZ,
  updated_by_id  INT,
  updated_by_nom TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS matieres_nom_uq ON matieres (lower(nom));

-- Qui fournit quelle matière (un fournisseur peut en fournir plusieurs, une matière en avoir plusieurs).
CREATE TABLE IF NOT EXISTS matiere_fournisseurs (
  matiere_id     INT NOT NULL REFERENCES matieres(id) ON DELETE CASCADE,
  fournisseur_id INT NOT NULL REFERENCES fournisseurs(id),
  reference      TEXT,
  delai_jours    INT CHECK (delai_jours IS NULL OR delai_jours >= 0),
  prix           NUMERIC(12,2) CHECK (prix IS NULL OR prix >= 0),
  notes          TEXT,
  PRIMARY KEY (matiere_id, fournisseur_id)
);

CREATE TABLE IF NOT EXISTS matiere_demandes (
  id             SERIAL PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  matiere_id     INT REFERENCES matieres(id),
  libelle        TEXT NOT NULL,                 -- matière demandée (reprise du catalogue ou saisie libre)
  quantite       NUMERIC(12,3) NOT NULL CHECK (quantite > 0),
  unite          TEXT,
  affaire        TEXT,
  urgence        TEXT NOT NULL DEFAULT 'normale' CHECK (urgence IN ('normale', 'urgente')),
  commentaire    TEXT,
  statut         TEXT NOT NULL DEFAULT 'demandee' CHECK (statut IN ('demandee', 'validee', 'commandee', 'recue', 'refusee', 'annulee')),
  fournisseur_id INT REFERENCES fournisseurs(id),
  reponse        TEXT,                          -- mot du gestionnaire (refus, délai…)
  demandeur_id   INT,
  demandeur_nom  TEXT NOT NULL,
  traite_par_nom TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  version        INT NOT NULL DEFAULT 1,
  updated_at     TIMESTAMPTZ,
  updated_by_id  INT,
  updated_by_nom TEXT
);
CREATE INDEX IF NOT EXISTS matiere_demandes_statut_idx ON matiere_demandes (statut);
CREATE INDEX IF NOT EXISTS matiere_demandes_demandeur_idx ON matiere_demandes (demandeur_id);
-- Réponse du service Achat : délai de livraison annoncé et n° de commande chez le fournisseur.
ALTER TABLE matiere_demandes ADD COLUMN IF NOT EXISTS date_attendue DATE;
ALTER TABLE matiere_demandes ADD COLUMN IF NOT EXISTS reference TEXT;

CREATE TABLE IF NOT EXISTS matiere_pieces (
  id                SERIAL PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  matiere_id        INT NOT NULL REFERENCES matieres(id),
  quantite_initiale NUMERIC(12,3) NOT NULL CHECK (quantite_initiale > 0),
  quantite_restante NUMERIC(12,3) NOT NULL CHECK (quantite_restante >= 0),
  statut            TEXT NOT NULL DEFAULT 'stock' CHECK (statut IN ('stock', 'chute', 'epuise')),
  emplacement_id    INT REFERENCES emplacements(id),
  fournisseur_id    INT REFERENCES fournisseurs(id),
  n_coulee          TEXT,
  certificat        TEXT,
  notes             TEXT,
  demande_id        INT REFERENCES matiere_demandes(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id     INT,
  created_by_nom    TEXT,
  version           INT NOT NULL DEFAULT 1,
  updated_at        TIMESTAMPTZ,
  updated_by_id     INT,
  updated_by_nom    TEXT
);
CREATE INDEX IF NOT EXISTS matiere_pieces_matiere_idx ON matiere_pieces (matiere_id, statut);

-- Journal : réception, retraits (qui, combien, pour quelle affaire), corrections, rebut.
CREATE TABLE IF NOT EXISTS matiere_mouvements (
  id            BIGSERIAL PRIMARY KEY,
  piece_id      INT NOT NULL REFERENCES matiere_pieces(id),
  type          TEXT NOT NULL CHECK (type IN ('reception', 'prelevement', 'correction', 'rebut')),
  delta         NUMERIC(12,3) NOT NULL,         -- négatif pour un retrait
  restant_apres NUMERIC(12,3) NOT NULL,
  affaire       TEXT,
  commentaire   TEXT,
  source        TEXT NOT NULL DEFAULT 'bureau' CHECK (source IN ('bureau', 'telephone')),
  client_id     UUID UNIQUE,                    -- évite le double envoi (réseau coupé)
  user_id       INT,
  user_nom      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS matiere_mouvements_piece_idx ON matiere_mouvements (piece_id, id DESC);

-- Charge utile des véhicules (kg) : sert à vérifier que les machines d'un chantier peuvent être transportées.
ALTER TABLE vehicules ADD COLUMN IF NOT EXISTS charge_utile_kg INT CHECK (charge_utile_kg IS NULL OR charge_utile_kg >= 0);
