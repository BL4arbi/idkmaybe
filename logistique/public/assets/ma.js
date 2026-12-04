// Phone home page (/m/accueil): one big button per app the person has, with what waits for them.
// A single shortcut on the phone is enough: this page leads to Stock, Véhicules and Stock matière.
(() => {
  const { esc, api } = L;
  const app = document.getElementById('app');
  const APPS = {
    vehicules: { nom: 'Véhicules', icone: '🚗', href: '/m/vehicules', classe: 'take', aide: 'Réserver, prendre, rendre' },
    stock: { nom: 'Stock', icone: '📦', href: '/m', classe: 'inv', aide: 'Consommables, scan des étiquettes' },
    qhse: { nom: 'Stock EPI', icone: '🦺', href: '/m/epi', classe: 'inv', aide: 'Équipements de protection, scan des étiquettes' },
    matiere: { nom: 'Stock matière', icone: '🧱', href: '/m/matiere', classe: 'put', aide: 'Matière brute, retraits, demandes' },
    machines: { nom: 'Machines', icone: '🏗️', href: '/m/machines', classe: 'inv', aide: 'Fiches, poids, disponibilités, scan' },
    chantiers: { nom: 'Chantiers', icone: '📋', href: '/m/chantiers', classe: 'take', aide: 'Journal, points ouverts, équipe' },
    habilitations: { nom: 'Mes habilitations', icone: '🪪', href: '/m/habilitations', classe: 'inv', aide: 'Mes justificatifs et mes échéances' },
    pointage: { nom: 'Pointage', icone: '⏱️', href: '/m/pointage', classe: 'put', aide: 'Mes heures de la semaine, absences, frais' },
  };
  const LINK = { vehicules: '/m/vehicules', stock: '/m', matiere: '/m/matiere', qhse: '/m/epi', machines: '/m/machines', chantiers: '/m/chantiers', pointage: '/m/pointage', habilitations: '/m/habilitations' };
  const ICON = { action: '⏳', info: 'ℹ️', ok: '✅', refus: '❌' };

  const top = () => `
    <div class="ph-top">
      <img src="/logo.png" alt="Tacquet">
      <h2 class="grow" style="font-size:18px">Accueil</h2>
      <button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button>
      <button class="btn small" id="logout">Quitter</button>
    </div>`;

  function render(d) {
    const items = d.items || [];
    const count = (key) => items.filter((i) => i.app === key).reduce((n, i) => n + (i.niveau === 'action' ? i.nombre : i.niveau === 'ok' || i.niveau === 'refus' ? 1 : 0), 0);
    const apps = [...(d.apps || []), 'habilitations'];   // chacun retrouve ses habilitations, quelles que soient ses applications
    const first = (d.nom || '').split(' ')[0];
    app.innerHTML = `${top()}
      <p style="font-size:20px;font-weight:700;margin:14px 0 4px">Bonjour ${esc(first)}</p>
      ${apps.map((k) => APPS[k]).filter(Boolean).map((a, i) => {
        const key = apps.filter((x) => APPS[x])[i];
        const n = count(key);
        return `<a class="big ${a.classe}" href="${a.href}" style="text-decoration:none;text-align:left;display:flex;align-items:center;gap:14px">
          <span style="font-size:32px">${a.icone}</span>
          <span class="grow">${esc(a.nom)}<span style="display:block;font-size:13px;font-weight:400;opacity:.9">${esc(a.aide)}</span></span>
          ${n ? `<span style="font-size:15px;font-weight:700;background:#fff;color:#c0362c;border-radius:99px;padding:2px 10px">${n}</span>` : ''}</a>`;
      }).join('')}
      ${items.length ? `<p class="muted small" style="margin:20px 0 6px">À voir</p>${items.map((i, n) => `
        <div class="card" style="border-left:4px solid var(${i.niveau === 'refus' ? '--danger' : i.niveau === 'ok' ? '--success' : i.niveau === 'action' ? '--warning' : '--info'})">
          <div class="row" style="justify-content:space-between;flex-wrap:nowrap;align-items:flex-start">
            <a href="${LINK[i.app] || '/m'}" style="color:inherit;text-decoration:none"><b>${ICON[i.niveau] || ''} ${esc(i.titre)}</b>
              ${(i.lignes || []).map((l) => `<div class="small muted">${esc(l)}</div>`).join('')}</a>
            ${i.vu ? `<button class="btn small" data-vu="${esc(i.vu)}" aria-label="${esc(i.vu_label || 'Fermer')}">${i.vu_label ? '✓ ' + esc(i.vu_label) : '✕'}</button>` : ''}</div></div>`).join('')}` : ''}`;
    document.getElementById('theme').addEventListener('click', L.toggleTheme);
    document.getElementById('logout').addEventListener('click', async () => { await fetch('/m/logout', { method: 'POST' }); location.href = '/m/login'; });
    app.querySelectorAll('[data-vu]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('POST', '/notifications/vu', { cle: b.dataset.vu }); load(); } catch (e) { L.toast(e.message, 4000); }
    }));
  }

  async function load() {
    try { render(await api('GET', '/notifications')); } catch (e) {
      if (e.status !== 401) app.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  }
  load();
  // Coming back to the page (phone unlocked, tab reopened) shows fresh information.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
})();
