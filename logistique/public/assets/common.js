// Shared helpers for the desktop and phone pages. No framework.
const L = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // crypto.randomUUID needs https; getRandomValues works on plain http.
  const uuid = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  const num = (n) => (n === null || n === undefined ? '' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 }).format(n));
  const date = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  async function api(method, url, body, { raw, headers } = {}) {
    const opt = { method, headers: { ...(headers || {}) }, credentials: 'same-origin' };
    if (raw) opt.body = raw;
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let res;
    try {
      res = await fetch('/api' + url, opt);
    } catch {
      throw new ApiError(0, 'Pas de réseau : vérifiez le Wi-Fi puis réessayez.');
    }
    if (res.status === 401) {
      location.href = '/m/login?next=' + encodeURIComponent(location.pathname + location.search);
      throw new ApiError(401, 'Connexion requise');
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : null;
    if (!res.ok) throw new ApiError(res.status, data?.error || `Erreur ${res.status}`);
    return data;
  }

  // Cookies come with fetch (not with a new window), so files are fetched then saved.
  async function download(url, filename) {
    const res = await fetch('/api' + url, { credentials: 'same-origin' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error || `Erreur ${res.status}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function toast(text, ms = 2500) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  const THEME_KEY = 'lg_theme';
  function applyTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t) document.documentElement.dataset.theme = t;
    } catch { /* storage blocked: follow the system */ }
  }
  function toggleTheme() {
    const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  }
  applyTheme();

  // Phone photos are several MB: shrink to 1280 px (JPEG) before sending.
  async function shrink(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choisissez une image JPEG, PNG ou WebP.');
    const bmp = await createImageBitmap(file);
    const ratio = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * ratio);
    c.height = Math.round(bmp.height * ratio);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Image illisible'))), 'image/jpeg', 0.85));
  }

  // Small picture of an article (or a letter tile when there is no photo yet).
  const thumb = (a, cls = '') => a.photo
    ? `<img class="thumb ${cls}" loading="lazy" src="/api/articles/${esc(a.code)}/photo?v=${encodeURIComponent(a.photo)}" alt="">`
    : `<div class="thumb none ${cls}" aria-hidden="true">${esc((a.nom || '?').trim().charAt(0).toUpperCase())}</div>`;

  // Opens the person's mail client with a ready-to-send message (nothing is sent by the server).
  const mailto = (to, subject, body) => {
    const a = document.createElement('a');
    a.href = `mailto:${encodeURIComponent(to || '').replace(/%40/g, '@').replace(/%2C/g, ',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    document.body.append(a);
    a.click();
    a.remove();
  };

  return { esc, uuid, num, date, api, download, toast, toggleTheme, ApiError, shrink, thumb, mailto };
})();
