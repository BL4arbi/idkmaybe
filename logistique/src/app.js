import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { hubUrl, requireApp, requireLogin, messagePage } from './auth.js';
import { HttpError, wrap } from './utils.js';
import api from './routes/api.js';
import commandes from './routes/commandes.js';
import vehicules from './routes/vehicules.js';
import matiere from './routes/matiere.js';
import epi from './routes/epi.js';
import pointage from './routes/pointage.js';
import habilitations from './routes/habilitations.js';
import machines from './routes/machines.js';
import chantiers from './routes/chantiers.js';
import notifications from './routes/notifications.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(__dirname, '..', 'public');
const THIRTY_DAYS = 30 * 24 * 3600;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.use('/assets', express.static(path.join(pub, 'assets'), { maxAge: '5m' }));
app.get('/logo.png', (_req, res) => res.sendFile(path.join(pub, 'logo.png')));

app.use('/api/vehicules', express.json({ limit: '1mb' }), vehicules);
app.use('/api/matiere', express.json({ limit: '1mb' }), matiere);
app.use('/api/epi', express.json({ limit: '20kb' }), epi);
app.use('/api/pointage', express.json({ limit: '100kb' }), pointage);
app.use('/api/habilitations', habilitations);
app.use('/api/machines', express.json({ limit: '100kb' }), machines);
app.use('/api/chantiers', express.json({ limit: '100kb' }), chantiers);
app.use('/api/notifications', express.json({ limit: '10kb' }), notifications);
app.use('/api/commandes', express.json({ limit: '1mb' }), commandes);
app.use('/api', express.json({ limit: '1mb' }), api);

// ── Phone login: the Hub's email + password, relayed to the Hub ──────────
const attempts = new Map(); // ip -> [timestamps]
function tooManyAttempts(ip) {
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 5 * 60_000);
  attempts.set(ip, recent);
  return recent.length >= 10;
}

app.get('/m/login', (_req, res) => res.sendFile(path.join(pub, 'login.html')));

app.post('/m/login', express.json({ limit: '10kb' }), wrap(async (req, res) => {
  const ip = req.socket.remoteAddress;
  if (tooManyAttempts(ip)) throw new HttpError(429, 'Trop de tentatives. Réessayez dans quelques minutes.');
  const { identifier, password } = req.body || {};
  if (!identifier || !password) throw new HttpError(400, 'Email et mot de passe obligatoires.');
  let hub;
  try {
    hub = await fetch(`${hubUrl()}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new HttpError(503, 'Le serveur du Hub ne répond pas.');
  }
  const body = await hub.json().catch(() => ({}));
  if (!hub.ok) {
    if (hub.status === 401) attempts.get(ip).push(Date.now());
    throw new HttpError(hub.status === 401 || hub.status === 403 ? hub.status : 502, body.error || 'Connexion impossible.');
  }
  if (!(body.apps || []).some((a) => ['stock', 'vehicules', 'machines', 'matiere', 'qhse', 'pointage', 'chantiers'].includes(a.key))) {
    throw new HttpError(403, 'Votre compte n’a accès ni au Stock, ni aux Véhicules, ni à la Matière. Demandez-le à l’administrateur du Hub.');
  }
  if (body.user?.must_change_password) {
    throw new HttpError(403, 'Changez d’abord votre mot de passe temporaire dans le Hub (sur le PC), puis reconnectez-vous ici.');
  }
  res.setHeader('Set-Cookie',
    `lg_session=${encodeURIComponent(body.token)}; Max-Age=${THIRTY_DAYS}; Path=/; HttpOnly; SameSite=Lax`);
  res.json({ ok: true });
}));

app.post('/m/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'lg_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
  res.json({ ok: true });
});

// ── Pages ────────────────────────────────────────────────
const stockPage = requireApp('stock', 'user', { html: true });
app.get('/stock', stockPage, (_req, res) => res.sendFile(path.join(pub, 'stock.html')));
app.get(['/m', '/m/article/:code', '/m/emplacement/:code'], stockPage, (_req, res) => res.sendFile(path.join(pub, 'm.html')));

const vehPage = requireApp('vehicules', 'user', { html: true });
app.get('/vehicules', vehPage, (_req, res) => res.sendFile(path.join(pub, 'vehicules.html')));
app.get(['/m/vehicules', '/m/vehicule/:code'], vehPage, (_req, res) => res.sendFile(path.join(pub, 'mv.html')));

const matPage = requireApp('matiere', 'user', { html: true });
app.get('/matiere', matPage, (_req, res) => res.sendFile(path.join(pub, 'matiere.html')));
app.get(['/m/matiere', '/m/piece/:code'], matPage, (_req, res) => res.sendFile(path.join(pub, 'mm.html')));

const pointagePage = requireApp('pointage', 'user', { html: true });
app.get('/pointage', pointagePage, (_req, res) => res.sendFile(path.join(pub, 'pointage.html')));
app.get('/m/habilitations', requireLogin({ html: true }), (_req, res) => res.sendFile(path.join(pub, 'mh.html')));
app.get('/m/pointage', pointagePage, (_req, res) => res.sendFile(path.join(pub, 'mp.html')));
const machinesPage = requireApp('machines', 'user', { html: true });
app.get('/machines', machinesPage, (_req, res) => res.sendFile(path.join(pub, 'machines.html')));
app.get(['/m/machines', '/m/machine/:code'], machinesPage, (_req, res) => res.sendFile(path.join(pub, 'mmach.html')));
const chantiersPage = requireApp('chantiers', 'user', { html: true });
app.get(['/m/chantiers', '/m/chantier/:id'], chantiersPage, (_req, res) => res.sendFile(path.join(pub, 'mc.html')));
app.get('/chantiers', chantiersPage, (_req, res) => res.sendFile(path.join(pub, 'chantiers.html')));

// What the QR codes hold: PUBLIC_URL/q/CODE. The first letter says what it is.
app.get('/q/:code', (req, res) => {
  // EPI (stock QHSE) : l'étiquette porte l'identifiant QHSE de l'article, « epi-<id> ».
  const epiId = /^epi-([a-z0-9]{6,30})$/.exec(req.params.code);
  if (epiId) return res.redirect(`/m/epi/${epiId[1]}`);
  const code = req.params.code.toUpperCase();
  const target = { C: 'article', E: 'emplacement', V: 'vehicule', B: 'piece', M: 'machine' }[code[0]];
  if (!target || !/^[A-Z]\d{5,}$/.test(code)) {
    return res.status(404).type('html').send(messagePage('Étiquette inconnue.'));
  }
  res.redirect(`/m/${target}/${code}`);
});

// Accueil téléphone : un seul raccourci pour toutes les applications de la personne.
const epiPage = requireApp('qhse', 'admin', { html: true });
app.get(['/m/epi', '/m/epi/:id'], epiPage, (_req, res) => res.sendFile(path.join(pub, 'me.html')));

const homePage = requireApp(['stock', 'vehicules', 'matiere', 'qhse', 'machines', 'chantiers', 'pointage'], 'user', { html: true });
app.get('/m/accueil', homePage, (_req, res) => res.sendFile(path.join(pub, 'accueil.html')));

app.get('/', (_req, res) => res.redirect('/m/accueil'));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') err = new HttpError(400, 'Requête illisible.');
  if (err.type === 'entity.too.large') err = new HttpError(413, 'Fichier trop volumineux.');
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Erreur interne du serveur', ...(err.status && typeof err.code === 'string' ? { code: err.code } : {}) });
});

export default app;
