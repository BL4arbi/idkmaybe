// Limite les essais de connexion : au plus 10 échecs par quart d'heure pour un même couple adresse IP + identifiant
// (et 60 par adresse IP), en mémoire. Un succès remet le compteur à zéro. Le blocage ne dit pas si le compte existe.
const FENETRE = 15 * 60_000;
const MAX_COUPLE = 10;
const MAX_IP = 60;
const echecs = new Map();   // clé -> [horodatages]

const purge = (cle, now) => {
  const l = (echecs.get(cle) || []).filter((t) => now - t < FENETRE);
  if (l.length) echecs.set(cle, l); else echecs.delete(cle);
  return l;
};
const cleCouple = (ip, login) => `c|${ip}|${login}`;
const cleIp = (ip) => `i|${ip}`;

// Minutes restantes avant de pouvoir réessayer, ou 0 si l'essai est permis.
export function attente(ip, login, now = Date.now()) {
  let max = 0;
  for (const [cle, plafond] of [[cleCouple(ip, login), MAX_COUPLE], [cleIp(ip), MAX_IP]]) {
    const l = purge(cle, now);
    if (l.length >= plafond) max = Math.max(max, Math.ceil((l[0] + FENETRE - now) / 60_000));
  }
  return max;
}
export function echec(ip, login, now = Date.now()) {
  for (const cle of [cleCouple(ip, login), cleIp(ip)]) echecs.set(cle, [...purge(cle, now), now]);
}
export function succes(ip, login) { echecs.delete(cleCouple(ip, login)); }
export function _reset() { echecs.clear(); }

// Ménage périodique pour que la table ne grossisse pas.
setInterval(() => { const now = Date.now(); for (const k of [...echecs.keys()]) purge(k, now); }, 10 * 60_000).unref();
