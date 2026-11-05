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
    return !!session?.apps?.some((a) => ['vehicules', 'stock', 'matiere'].includes(a.key));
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

  // A desktop notification only when MORE work than before arrives (never on the first load).
  popup(data) {
    const todo = data.a_traiter || 0;
    if (this.lastTodo !== null && todo > this.lastTodo) {
      const first = data.items.find((i) => i.niveau === 'action');
      try { new Notification('Tacquet Hub', { body: first ? first.titre : 'Du nouveau à traiter' }); } catch { /* notifications blocked */ }
    }
    this.lastTodo = todo;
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
    for (const key of ['vehicules', 'matiere', 'stock']) {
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
        el('button', { class: 'btn', onclick: () => app.go(`app:${i.app}`) }, 'Ouvrir'))),
      items.length > shown.length ? el('div', { class: 'muted' }, `… et ${items.length - shown.length} autre(s)`) : null));
  },
};
