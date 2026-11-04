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
