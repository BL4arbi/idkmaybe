// What waits for this person, from the logistics server (Véhicules, Stock matière, Stock):
//  - managers / buyers: reservations to confirm, material requests to handle, late orders;
//  - everybody: the answer to their own requests (confirmed, refused with the reason, delivery date…).
// Shown as a banner on the home page + a badge on the app's menu entry. Read-only, refreshed every
// couple of minutes; a desktop notification pops up when new work arrives.
const notifs = {
  data: null,
  timer: null,
  token: null,
  lastTodo: null,   // number of "to handle" items at the previous refresh (null = first load)

  eligible(session) {
    return !!session?.apps?.some((a) => ['vehicules', 'stock', 'matiere', 'chantiers', 'pointage'].includes(a.key));
  },

  start(session) {
    this.stop();
    if (!this.eligible(session)) return;
    this.token = session.token;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 2 * 60 * 1000);
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.data = null;
    this.token = null;
    this.lastTodo = null;
    window.hub.attention({ todo: 0 }).catch(() => {});
    this.paint();
  },

  async refresh() {
    if (!this.token) return;
    const token = this.token;
    const data = await window.hub.notifications(token); // null when the server cannot be reached
    if (token !== this.token) return; // logged out meanwhile
    if (data) {
      this.popup(data);
      this.data = data;
    }
    this.paint();
  },

  // Native side (Windows toast, taskbar counter, flashing): fires when MORE work arrives, and is
  // repeated every 20 min while work is left and the window is not in front. Resolved = it stops.
  popup(data) {
    const todo = data.a_traiter || 0;
    const first = data.items.find((i) => i.niveau === 'action') || data.items.find((i) => i.niveau !== 'info');
    const fresh = this.lastTodo !== null && todo > this.lastTodo;
    this.lastTodo = todo;
    window.hub.attention({
      todo, fresh,
      title: todo ? `Tacquet Hub · ${todo} à traiter` : 'Tacquet Hub',
      body: first ? [first.titre, ...(first.lignes || []).slice(0, 2)].join('\n') : '',
      page: first ? `app:${first.app}` : null,
      badge: todo ? this.badgeImage(todo) : null,
    }).catch(() => {});
  },

  badgeImage(n) {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    g.fillStyle = '#d93025';
    g.beginPath(); g.arc(16, 16, 15, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 20px sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(n > 99 ? '99+' : String(n), 16, 17, 28);
    return c.toDataURL('image/png');
  },

  // The cross: closes an answer (confirmed / refused / ordered…) for good, on the server too.
  async dismiss(item) {
    if (!item.vu || !this.token) return;
    this.data.items = this.data.items.filter((i) => i !== item);
    this.paint();
    await window.hub.notificationVue(this.token, item.vu);
  },

  ICON: { action: '⏳', info: 'ℹ️', ok: '✅', refus: '❌' },

  // Badge on the app's menu entry = what needs the person's attention there.
  badgeOf(appKey) {
    let n = 0;
    let bad = false;
    for (const i of this.data?.items || []) {
      if (i.app !== appKey) continue;
      if (i.niveau === 'action') n += i.nombre;
      else if (i.niveau === 'ok' || i.niveau === 'refus') n += 1;
      if (i.niveau === 'refus') bad = true;
    }
    return { n, bad };
  },

  paint() {
    for (const old of document.querySelectorAll('.nav-badge.notif')) old.remove();
    for (const key of ['vehicules', 'matiere', 'stock', 'chantiers', 'pointage']) {
      const { n, bad } = this.badgeOf(key);
      const item = document.querySelector(`.nav-item[data-page="app:${key}"]`);
      if (item && n) item.append(el('span', { class: `nav-badge notif ${bad ? 'late' : ''}`, title: 'À traiter ou nouvelle réponse' }, String(n)));
    }

    const box = $('notif-banner');
    if (!box) return;
    box.replaceChildren();
    const items = this.data?.items || [];
    if (!items.length) return;
    const shown = items.slice(0, 6);
    box.append(el('div', { class: 'notif-card' },
      el('div', { class: 'notif-title' }, this.data.a_traiter ? `🔔 ${this.data.a_traiter} à traiter` : '🔔 Mes demandes'),
      ...shown.map((i) => el('div', { class: `notif-row notif-${i.niveau}` },
        el('div', { class: 'notif-text' },
          el('b', {}, `${this.ICON[i.niveau] || ''} ${i.titre}`),
          i.lignes?.length ? el('ul', {}, i.lignes.map((l) => el('li', {}, l))) : null),
        el('div', { class: 'notif-actions' },
          el('button', { class: 'btn', onclick: () => app.go(`app:${i.app}`) }, 'Ouvrir'),
          i.vu ? el('button', { class: 'btn notif-close', title: i.vu_label || 'Fermer', 'aria-label': i.vu_label || 'Fermer', onclick: () => this.dismiss(i) }, i.vu_label ? `✓ ${i.vu_label}` : '✕') : null))),
      items.length > shown.length ? el('div', { class: 'muted' }, `… et ${items.length - shown.length} autre(s)`) : null));
  },
};

// Click on the Windows toast: bring the Hub forward on the right app.
window.hub.onGo?.((page) => { try { app.go(page); } catch { /* not logged in yet */ } });
