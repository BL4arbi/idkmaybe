// Téléphone : /m/chantiers (liste) et /m/chantier/N : l'équipe sur site lit le chantier, écrit au journal, clôt des points.
(() => {
  const { esc, api, toast, date } = L;
  const app = document.getElementById('app');
  const STATUT = { preparation: ['En préparation', 'info'], en_cours: ['En cours', 'ok'], pause: ['En pause', 'warn'], termine: ['Terminé', 'off'], annule: ['Annulé', 'off'] };
  const TYPE = { info: 'ℹ️ Info', fait: '✅ Fait', decision: '🔷 Décision', probleme: '⚠️ Problème', changement: '🔁 Changement' };
  const COULEUR = { probleme: 'danger', fait: 'success', decision: 'info' };
  const dayFr = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  const top = (title, back) => `<div class="ph-top"><a href="${back || '/m/accueil'}" class="btn small" style="text-decoration:none" aria-label="Retour">◀</a><h2 class="grow" style="font-size:18px">${esc(title)}</h2>
    <button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button></div>`;
  const wire = () => document.getElementById('theme')?.addEventListener('click', L.toggleTheme);
  const late = (p) => p.statut === 'ouvert' && p.echeance && p.echeance < new Date().toLocaleDateString('sv-SE');
  const sub = (c) => esc([c.affaire, c.client, c.site].filter(Boolean).join(' · '));

  async function liste() {
    const rows = await api('GET', '/chantiers');
    app.innerHTML = `${top('Chantiers')}${rows.length ? rows.map((c) => `<a class="card" href="/m/chantier/${c.id}">
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><div class="t">${esc(c.nom)}</div><span class="badge ${STATUT[c.statut][1]}">${STATUT[c.statut][0]}</span></div>
      <div class="muted small">${sub(c)}</div>
      ${c.points_ouverts ? `<div style="margin-top:6px"><span class="badge warn">${c.points_ouverts} point${c.points_ouverts > 1 ? 's' : ''} ouvert${c.points_ouverts > 1 ? 's' : ''}</span></div>` : ''}</a>`).join('') : '<p class="muted">Aucun chantier en cours.</p>'}`;
    wire();
  }

  async function fiche(id) {
    const d = await api('GET', `/chantiers/${id}`);
    const c = d.chantier;
    const draw = (x) => {
      document.getElementById('pts').innerHTML = x.points.length ? x.points.map((p) => `<label class="card row" style="flex-wrap:nowrap;${p.statut === 'clos' ? 'opacity:.55' : ''}"><input type="checkbox" data-pt="${p.id}" ${p.statut === 'clos' ? 'checked' : ''} style="width:22px;height:22px">
        <div class="grow">${esc(p.texte)}<div class="muted small">${esc(p.responsable_nom || 'sans responsable')}${p.echeance ? ' · avant le ' + esc(dayFr(p.echeance)) : ''}${late(p) ? ' <span class="badge bad">en retard</span>' : ''}</div></div></label>`).join('') : '<p class="muted small">Aucun point ouvert.</p>';
      document.getElementById('npts').textContent = x.points.filter((p) => p.statut === 'ouvert').length;
      document.getElementById('jr').innerHTML = x.evenements.map((e) => `<div class="card" style="border-left:4px solid var(--${COULEUR[e.type] || 'border'})">
        <div class="muted small">${TYPE[e.type] || ''} · <b>${esc(e.user_nom)}</b> · ${esc(date(e.created_at))}</div><div style="white-space:pre-wrap">${esc(e.texte)}</div></div>`).join('') || '<p class="muted small">Rien pour l’instant.</p>';
      document.querySelectorAll('[data-pt]').forEach((cb) => {
        cb.onchange = async () => {
          try { await api('PATCH', `/chantiers/${id}/points/${cb.dataset.pt}`, { statut: cb.checked ? 'clos' : 'ouvert' }); draw(await api('GET', `/chantiers/${id}`)); } catch (e) { toast(e.message, 4500); cb.checked = !cb.checked; }
        };
      });
    };
    app.innerHTML = `${top(c.nom, '/m/chantiers')}
      <p><span class="badge ${STATUT[c.statut][1]}">${STATUT[c.statut][0]}</span> <span class="muted small">${sub(c)}</span></p>
      <p class="muted small">${esc(dayFr(c.date_debut) || '?')} → ${esc(dayFr(c.date_fin) || '?')}${c.chef_nom ? ' · chef : ' + esc(c.chef_nom) : ''}</p>
      ${d.membres.length ? `<p class="small"><b>Équipe</b> : ${d.membres.map((m) => esc(m.nom)).join(', ')}</p>` : ''}
      ${d.machines.length ? `<p class="small"><b>Machines</b> : ${d.machines.map((m) => esc(m.designation)).join(', ')}</p>` : ''}
      <h3 style="font-size:16px;margin:14px 0 4px">Points ouverts (<span id="npts"></span>)</h3><div id="pts"></div>
      <h3 style="font-size:16px;margin:14px 0 4px">Écrire au journal</h3>
      <select id="e-type" style="width:100%;margin-bottom:6px">${Object.entries(TYPE).filter(([k]) => k !== 'changement').map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select>
      <textarea id="e-texte" rows="3" placeholder="Ce qui est fait, décidé, signalé…" style="width:100%"></textarea>
      <button class="big take" id="e-add" style="font-size:17px;padding:14px">Publier</button>
      <h3 style="font-size:16px;margin:14px 0 4px">Journal</h3><div id="jr"></div>`;
    wire();
    draw(d);
    document.getElementById('e-add').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        await api('POST', `/chantiers/${id}/evenements`, { type: document.getElementById('e-type').value, texte: document.getElementById('e-texte').value });
        document.getElementById('e-texte').value = '';
        draw(await api('GET', `/chantiers/${id}`));
        toast('Publié.');
      } catch (e) { toast(e.message, 4500); }
      ev.target.disabled = false;
    };
    setInterval(async () => { if (document.hidden) return; try { draw(await api('GET', `/chantiers/${id}`)); } catch { /* prochain tour */ } }, 30000);
  }

  (async () => {
    try {
      const m = /^\/m\/chantier\/(\d+)/.exec(location.pathname);
      if (m) await fiche(m[1]); else await liste();
    } catch (e) { app.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
