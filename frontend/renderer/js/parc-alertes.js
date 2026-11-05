// Reminders for the fleet manager (contrôle technique, pollution, assurance, entretien).
// Only people who are "gestionnaire" of the Véhicules app get them: the logistics server refuses
// everyone else, and we do not even ask unless the account has that role.
const parcAlerts = {
  data: null,
  timer: null,
  token: null,

  eligible(session) {
    return !!session?.apps?.some((a) => a.key === 'vehicules' && a.role === 'gestionnaire');
  },

  start(session) {
    this.stop();
    if (!this.eligible(session)) return;
    this.token = session.token;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 30 * 60 * 1000);
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.data = null;
    this.token = null;
    this.paint();
  },

  async refresh() {
    if (!this.token) return;
    const token = this.token;
    const data = await window.hub.vehiculeAlertes(token); // null when the server cannot be reached
    if (token !== this.token) return; // logged out meanwhile
    this.data = data;
    this.paint();
  },

  // Red dot on the "Véhicules" menu entry + the banner on the home page.
  paint() {
    const total = this.data?.total || 0;
    for (const old of document.querySelectorAll('.nav-badge:not(.notif)')) old.remove();
    const item = document.querySelector('.nav-item[data-page="app:vehicules"]');
    if (item && total) {
      item.append(el('span', { class: `nav-badge ${this.data.retard ? 'late' : ''}`, title: `${total} échéance(s) à traiter` }, String(total)));
    }
    const box = $('parc-banner');
    if (!box) return;
    box.replaceChildren();
    if (!total) return;
    const d = this.data;
    const lines = d.items.slice(0, 4).map((i) => el('li', {},
      el('b', {}, i.plaque), ` : ${i.label.toLowerCase()} `,
      el('span', { class: i.niveau === 'retard' ? 'late-text' : 'soon-text' },
        i.jours < 0 ? `en retard de ${-i.jours} j` : i.jours === 0 ? "aujourd'hui" : `dans ${i.jours} j`)));
    box.append(el('div', { class: `banner ${d.retard ? 'banner-late' : 'banner-soon'}` },
      el('div', { class: 'banner-text' },
        el('b', {}, `Parc de véhicules : ${d.retard ? `${d.retard} échéance(s) dépassée(s)` : ''}${d.retard && d.bientot ? ', ' : ''}${d.bientot ? `${d.bientot} à prévoir sous ${d.jours_alerte} jours` : ''}`),
        el('ul', {}, lines),
        d.total > lines.length ? el('div', { class: 'muted' }, `… et ${d.total - lines.length} autre(s)`) : null),
      el('button', { class: 'btn primary', onclick: () => app.go('app:vehicules') }, 'Voir les rappels')));
  },
};
