// Authentication = the Hub's. A token (Authorization header, `hub_token` cookie
// set by the Hub app, or `lg_session` cookie set by the phone login) is checked
// against GET {HUB_API_URL}/api/auth/me. The answer is kept 15 s per token so the
// Hub is not asked at every request; an access removed in the Hub therefore
// stops working within 15 s. No account of our own.

import { HttpError, parseCookies } from './utils.js';

const TTL_MS = 15_000;
const cache = new Map(); // token -> { until, identity | null }

// Roles of each app, weakest first (must match the Hub's schema.sql).
export const ROLES = {
  stock: ['user', 'achat', 'gestionnaire'],
  machines: ['user', 'gestionnaire'],
  vehicules: ['user', 'gestionnaire'],
  matiere: ['user', 'achat', 'gestionnaire'],
  pointage: ['user', 'planning', 'gestionnaire'],   // user : sa feuille et sa ligne du planning ; planning : + tout le planning ; gestionnaire : + valide et corrige
  chantiers: ['user', 'gestionnaire'],
  qhse: ['user', 'admin'],   // QHSE : « admin » = gestionnaire QHSE (stock EPI)
};

export function hubUrl() {
  return (process.env.HUB_API_URL || 'http://192.168.0.134:4100').replace(/\/+$/, '');
}

export function tokenFrom(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  const cookies = parseCookies(req.headers.cookie);
  return cookies.hub_token || cookies.lg_session || null;
}

async function fetchIdentity(token) {
  let res;
  try {
    res = await fetch(`${hubUrl()}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new HttpError(503, 'Le serveur du Hub ne répond pas. Réessayez dans un instant.');
  }
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new HttpError(503, 'Le serveur du Hub a répondu une erreur.');
  const { user, apps } = await res.json();
  return {
    id: user.id,
    nom: user.full_name,
    isAdmin: !!user.is_admin,
    mustChangePassword: !!user.must_change_password,
    roles: Object.fromEntries((apps || []).map((a) => [a.key, a.role])),
  };
}

export async function identify(token) {
  if (!token) return null;
  const hit = cache.get(token);
  if (hit && hit.until > Date.now()) return hit.identity;
  const identity = await fetchIdentity(token);
  cache.set(token, { until: Date.now() + TTL_MS, identity });
  if (cache.size > 500) for (const [k, v] of cache) if (v.until < Date.now()) cache.delete(k);
  return identity;
}

export function clearCache() {
  cache.clear();
}

// Express middleware. `appKey` = Hub app (e.g. 'stock'), `min` = weakest role allowed.
// html: true -> redirect to the phone login instead of answering 401 JSON.
// appKey may be a list (several apps share the same data, e.g. suppliers): the best access wins.
export function requireApp(appKey, min = 'user', { html = false } = {}) {
  const keys = [].concat(appKey);
  return async (req, res, next) => {
    try {
      const identity = await identify(tokenFrom(req));
      if (!identity) {
        if (html) return res.redirect(`/m/login?next=${encodeURIComponent(req.originalUrl)}`);
        throw new HttpError(401, 'Connexion requise');
      }
      const have = keys.filter((k) => identity.roles[k]);
      if (!have.length) throw new HttpError(403, `Vous n’avez pas accès à l’application ${keys.join(' / ')} dans le Hub.`);
      if (identity.mustChangePassword) {
        throw new HttpError(403, 'Changez d’abord votre mot de passe temporaire dans le Hub.');
      }
      const role = have.map((k) => identity.roles[k]).find((r, i) => ROLES[have[i]].indexOf(r) >= ROLES[have[i]].indexOf(min));
      if (!role) throw new HttpError(403, 'Droits insuffisants pour cette action.');
      req.user = { id: identity.id, nom: identity.nom, role, isAdmin: identity.isAdmin, apps: Object.keys(identity.roles) };
      next();
    } catch (err) {
      if (html && err.status && err.status !== 503) {
        return res.status(err.status).type('html').send(messagePage(err.message));
      }
      next(err);
    }
  };
}

export function messagePage(text) {
  const safe = String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font:16px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#16171d;color:#c9c8cf">
<div style="max-width:420px;padding:24px"><h2 style="color:#f3f4f6">Accès impossible</h2><p>${safe}</p></div></body>`;
}

// Toute personne connectée au Hub, sans application précise (ex. « Mes habilitations » : chacun ne voit que ses propres données).
export function requireLogin({ html = false } = {}) {
  return async (req, res, next) => {
    try {
      const identity = await identify(tokenFrom(req));
      if (!identity) {
        if (html) return res.redirect(`/m/login?next=${encodeURIComponent(req.originalUrl)}`);
        throw new HttpError(401, 'Connexion requise');
      }
      if (identity.mustChangePassword) throw new HttpError(403, 'Changez d’abord votre mot de passe temporaire dans le Hub.');
      req.user = { id: identity.id, nom: identity.nom, isAdmin: identity.isAdmin, apps: Object.keys(identity.roles) };
      next();
    } catch (err) {
      if (html && err.status && err.status !== 503) return res.status(err.status).type('html').send(messagePage(err.message));
      next(err);
    }
  };
}
