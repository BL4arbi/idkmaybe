-- Nouveaux modules (pointage, machines, suivi de chantier). Idempotent, appliqué APRÈS schema.sql.
-- Fichier séparé : si une erreur s'y glisse, le Stock, les Véhicules et la Matière continuent de démarrer
-- (migrate.js journalise « ATTENTION » et poursuit).

-- ── Pointage hebdomadaire (modèle CMP-FOR-05) ───────────────────────────
-- Un pointage = une personne (compte Hub) pour une semaine ISO. Les dates ne sont jamais stockées en dur
-- sur l'en-tête : elles se déduisent de (annee, semaine). Statuts : brouillon -> signe (visa du salarié)
-- -> saisi (pris en compte par la gestion).
CREATE TABLE IF NOT EXISTS pointages (
  id             SERIAL PRIMARY KEY,
  user_id        INT NOT NULL,
  user_nom       TEXT NOT NULL,
  annee          INT NOT NULL,
  semaine        INT NOT NULL CHECK (semaine BETWEEN 1 AND 53),
  statut         TEXT NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'signe', 'saisi')),
  version        INT NOT NULL DEFAULT 1,
  signe_at       TIMESTAMPTZ,
  saisi_par_nom  TEXT,
  saisi_at       TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, annee, semaine)
);
CREATE INDEX IF NOT EXISTS pointages_semaine_idx ON pointages (annee, semaine);

-- Une ligne = une plage horaire (2 par jour : matin / après-midi).
CREATE TABLE IF NOT EXISTS pointage_lignes (
  pointage_id  INT NOT NULL REFERENCES pointages(id) ON DELETE CASCADE,
  jour         DATE NOT NULL,
  plage        SMALLINT NOT NULL CHECK (plage IN (1, 2)),
  debut        TIME,
  fin          TIME,
  h_voyage     NUMERIC(4,2) NOT NULL DEFAULT 0,
  poste        TEXT,
  vehicule     TEXT,
  equipe       TEXT,
  affaire      TEXT,           -- n° d'affaire / client / site / détail, ou un code d'activité (TT, R&D, Atelier…)
  PRIMARY KEY (pointage_id, jour, plage)
);

-- Codes d'activité proposés dans la colonne « affaire » (liste à compléter avec la gestion).
CREATE TABLE IF NOT EXISTS pointage_codes (
  code     TEXT PRIMARY KEY,
  libelle  TEXT NOT NULL,
  actif    BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO pointage_codes (code, libelle) VALUES
  ('TT', 'Télétravail'),
  ('R&D', 'R&D'),
  ('Atelier', 'Atelier'),
  ('Bureau', 'Bureau')
ON CONFLICT (code) DO NOTHING;


-- ── Parc machines ────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS machines_code_seq;
CREATE TABLE IF NOT EXISTS machines (
  id               SERIAL PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE DEFAULT ('M' || lpad(nextval('machines_code_seq')::text, 5, '0')),
  reference        TEXT,                 -- référence interne / n° de série
  designation      TEXT NOT NULL,
  categorie        TEXT,
  marque           TEXT,
  modele           TEXT,
  poids_kg         NUMERIC(9,1) CHECK (poids_kg IS NULL OR poids_kg >= 0),
  longueur_mm      INT CHECK (longueur_mm IS NULL OR longueur_mm >= 0),
  largeur_mm       INT CHECK (largeur_mm IS NULL OR largeur_mm >= 0),
  hauteur_mm       INT CHECK (hauteur_mm IS NULL OR hauteur_mm >= 0),
  lieu             TEXT,                 -- où elle est : atelier, étagère, chantier…
  etat             TEXT NOT NULL DEFAULT 'disponible' CHECK (etat IN ('disponible', 'en_maintenance', 'hors_service')),
  caracteristiques TEXT,                 -- libre : puissance, course, capacité…
  notes            TEXT,
  actif            BOOLEAN NOT NULL DEFAULT TRUE,
  version          INT NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_nom   TEXT
);
CREATE INDEX IF NOT EXISTS machines_categorie_idx ON machines (categorie);

-- Indisponibilités (maintenance, prêt…) : jours inclus.
CREATE TABLE IF NOT EXISTS machine_indispos (
  id            SERIAL PRIMARY KEY,
  machine_id    INT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  debut         DATE NOT NULL,
  fin           DATE NOT NULL,
  motif         TEXT,
  created_by_nom TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (fin >= debut)
);
CREATE INDEX IF NOT EXISTS machine_indispos_idx ON machine_indispos (machine_id, debut);

-- ── Suivi de chantier ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chantiers (
  id            SERIAL PRIMARY KEY,
  affaire       TEXT,                    -- n° d'affaire (ex. 26/05-0389)
  nom           TEXT NOT NULL,
  client        TEXT,
  site          TEXT,
  date_debut    DATE,
  date_fin      DATE,
  statut        TEXT NOT NULL DEFAULT 'preparation' CHECK (statut IN ('preparation', 'en_cours', 'pause', 'termine', 'annule')),
  chef_nom      TEXT,
  qhse_id       TEXT,                    -- chantier correspondant dans QHSE (lecture seule), s'il existe
  notes         TEXT,
  version       INT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_nom TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (date_fin IS NULL OR date_debut IS NULL OR date_fin >= date_debut)
);
CREATE INDEX IF NOT EXISTS chantiers_statut_idx ON chantiers (statut, date_debut);
CREATE INDEX IF NOT EXISTS chantiers_affaire_idx ON chantiers (affaire);

CREATE TABLE IF NOT EXISTS chantier_membres (
  id            SERIAL PRIMARY KEY,
  chantier_id   INT NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
  user_id       INT,                     -- compte Hub (reçoit les notifications), s'il en a un
  nom           TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'technicien' CHECK (role IN ('chef', 'technicien', 'atelier', 'bureau', 'qhse')),
  UNIQUE (chantier_id, nom)
);

CREATE TABLE IF NOT EXISTS chantier_machines (
  id            SERIAL PRIMARY KEY,
  chantier_id   INT NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
  machine_id    INT NOT NULL REFERENCES machines(id),
  debut         DATE NOT NULL,
  fin           DATE NOT NULL,
  CHECK (fin >= debut)
);
CREATE INDEX IF NOT EXISTS chantier_machines_idx ON chantier_machines (machine_id, debut);

-- Journal : ce qui est fait, décidé, signalé. Jamais modifié ni supprimé (trace).
CREATE TABLE IF NOT EXISTS chantier_evenements (
  id            SERIAL PRIMARY KEY,
  chantier_id   INT NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
  type          TEXT NOT NULL DEFAULT 'info' CHECK (type IN ('info', 'fait', 'decision', 'probleme', 'changement')),
  texte         TEXT NOT NULL,
  user_id       INT,
  user_nom      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chantier_evenements_idx ON chantier_evenements (chantier_id, id DESC);

-- Points ouverts : à faire / à décider, avec un responsable.
CREATE TABLE IF NOT EXISTS chantier_points (
  id            SERIAL PRIMARY KEY,
  chantier_id   INT NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
  texte         TEXT NOT NULL,
  responsable_nom TEXT,
  echeance      DATE,
  statut        TEXT NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'clos')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_nom TEXT,
  clos_at       TIMESTAMPTZ,
  clos_par_nom  TEXT
);
CREATE INDEX IF NOT EXISTS chantier_points_idx ON chantier_points (chantier_id, statut);

-- Note de frais hebdomadaire (suite du pointage) : une ligne par jour avec dépense. Forfaits dans services/pointage.js.
CREATE TABLE IF NOT EXISTS pointage_frais (
  pointage_id     INT NOT NULL REFERENCES pointages(id) ON DELETE CASCADE,
  jour            DATE NOT NULL,
  pays            TEXT CHECK (pays IN ('Suisse', 'Allemagne', 'Autre')),   -- NULL = France
  pays_autre      TEXT,
  repas           BOOLEAN NOT NULL DEFAULT FALSE,
  hotel           TEXT CHECK (hotel IN ('standard', 'paris')),
  divers_libelle  TEXT,
  divers_montant  NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (divers_montant >= 0),
  PRIMARY KEY (pointage_id, jour)
);

-- Messages de la gestion sur une feuille : commentaire libre, ou correction (avec ce qui a changé). Lus par la personne.
CREATE TABLE IF NOT EXISTS pointage_notes (
  id           SERIAL PRIMARY KEY,
  pointage_id  INT NOT NULL REFERENCES pointages(id) ON DELETE CASCADE,
  auteur_id    INT NOT NULL,
  auteur_nom   TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('commentaire', 'correction')),
  texte        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  lu_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pointage_notes_idx ON pointage_notes (pointage_id, id);

-- Absence d'un jour (congé payé, récupération, maladie, férié, autre) : une journée entière ou une demi-journée.
CREATE TABLE IF NOT EXISTS pointage_absences (
  pointage_id  INT NOT NULL REFERENCES pointages(id) ON DELETE CASCADE,
  jour         DATE NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('cp', 'recup', 'maladie', 'ferie', 'autre')),
  duree        NUMERIC(2,1) NOT NULL DEFAULT 1 CHECK (duree IN (0.5, 1)),
  PRIMARY KEY (pointage_id, jour)
);

-- Semaines types d'une personne (une seule peut être « par défaut » : elle préremplit les semaines vides).
-- dow : 0 = lundi ... 6 = dimanche. lignes : [{ dow, plage, debut, fin, poste, affaire, vehicule, equipe, h_voyage }]
CREATE TABLE IF NOT EXISTS pointage_modeles (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL,
  nom         TEXT NOT NULL,
  lignes      JSONB NOT NULL DEFAULT '[]'::jsonb,
  defaut      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, nom)
);
CREATE UNIQUE INDEX IF NOT EXISTS pointage_modeles_defaut_idx ON pointage_modeles (user_id) WHERE defaut;

-- Contrat : durée hebdomadaire de référence (au-delà = heures supplémentaires à récupérer). Saisi par la gestion.
CREATE TABLE IF NOT EXISTS pointage_contrats (
  user_id       INT PRIMARY KEY,
  user_nom      TEXT NOT NULL,
  heures_hebdo  NUMERIC(5,2) NOT NULL DEFAULT 35 CHECK (heures_hebdo > 0 AND heures_hebdo <= 60),
  updated_par   TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Droits de l'année saisis par la gestion : congés payés acquis (en jours) et report de récupération (en heures,
-- au 1er janvier). Sans ligne pour une année, le report de récupération est celui de la fin de l'année précédente.
CREATE TABLE IF NOT EXISTS pointage_soldes (
  user_id        INT NOT NULL,
  annee          INT NOT NULL,
  cp_acquis      NUMERIC(5,1) NOT NULL DEFAULT 0 CHECK (cp_acquis >= 0),
  recup_initial  NUMERIC(6,2),
  updated_par    TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, annee)
);
