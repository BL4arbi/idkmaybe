export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Liste envoyée par un écran (lignes d'une commande...) : absente = vide ; autre chose qu'une liste d'objets = refus 400 (et non une erreur 500).
export function listOf(value, nom = 'lignes') {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 500 || value.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) {
    throw new HttpError(400, `Liste « ${nom} » invalide.`);
  }
  return value;
}

// Quantity from user input: a finite number, at most 3 decimals.
export function toQuantity(value, { allowZero = false } = {}) {
  const n = typeof value === 'string' ? Number(value.replace(',', '.')) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new HttpError(400, 'Quantité invalide');
  if (n < 0 || (n === 0 && !allowZero)) throw new HttpError(400, 'La quantité doit être supérieure à zéro');
  if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6) throw new HttpError(400, 'Trois décimales au maximum');
  if (n > 1e9) throw new HttpError(400, 'Quantité trop grande');
  return Math.round(n * 1000) / 1000;
}
