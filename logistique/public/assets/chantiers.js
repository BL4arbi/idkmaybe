// Suivi de chantier (page affichée dans le Hub) : liste, puis fiche avec journal, points ouverts, équipe et machines.
// La fiche se rafraîchit seule toutes les 20 s : bureau, atelier et équipe sur site voient la même chose.
(() => {
  const { esc, api, toast, date } = L;
  const view = document.getElementById('view');
  const root = document.getElementById('modal-root');
  let me;
  let tous = false;
  let openId = null;
  let det = null;
  let timer = null;
  const isManager = () => me.role === 'gestionnaire';
  const fail = (e) => toast(e.message, 4500);
  const STATUT = { preparation: ['En préparation', 'info'], en_cours: ['En cours', 'ok'], pause: ['En pause', 'warn'], termine: ['Terminé', 'off'], annule: ['Annulé', 'off'] };
  const TYPE = { info: 'ℹ️ Info', fait: '✅ Fait', decision: '🔷 Décision', probleme: '⚠️ Problème', changement: '🔁 Changement' };
  const ROLE = { chef: 'Chef de chantier', technicien: 'Technicien', atelier: 'Atelier', bureau: 'Bureau', qhse: 'QHSE' };
  const dayFr = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  const period = (c) => (c.date_debut || c.date_fin ? `${dayFr(c.date_debut) || '?'} → ${dayFr(c.date_fin) || '?'}` : 'dates à définir');
  const late = (p) => p.statut === 'ouvert' && p.echeance && p.echeance < new Date().toLocaleDateString('sv-SE');

  function openModal(html) {
    root.innerHTML = `<div class="overlay"><div class="modal">${html}</div></div>`;
    root.querySelector('.overlay').addEventListener('mousedown', (e) => { if (e.target.classList.contains('overlay')) closeModal(); });
    return root.querySelector('.modal');
  }
  const closeModal = () => { root.innerHTML = ''; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  const stopTimer = () => { if (timer) clearInterval(timer); timer = null; };

  // ── Liste ──────────────────────────────────────────────
  async function liste() {
    stopTimer(); openId = null;
    const rows = await api('GET', `/chantiers${tous ? '?tous=1' : ''}`);
    view.innerHTML = `<div class="toolbar"><label><input type="checkbox" id="tous" ${tous ? 'checked' : ''}> Afficher les chantiers terminés et annulés</label><span class="grow"></span>
        ${isManager() ? '<button class="btn primary" id="new">Nouveau chantier</button>' : ''}</div>
      <div class="panel scroll-x"><table><thead><tr><th>Affaire</th><th>Chantier</th><th>Client / site</th><th>Dates</th><th>Statut</th><th>Points ouverts</th><th>Dernier événement</th></tr></thead>
      <tbody>${rows.length ? rows.map((c) => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.affaire || '—')}</b></td><td><b>${esc(c.nom)}</b><div class="muted small">${c.nb_membres} personne${c.nb_membres > 1 ? 's' : ''}${c.chef_nom ? ' · chef : ' + esc(c.chef_nom) : ''}</div></td>
        <td class="small">${esc(c.client || '')}<div class="muted">${esc(c.site || '')}</div></td><td class="small">${esc(period(c))}</td>
        <td><span class="badge ${STATUT[c.statut][1]}">${STATUT[c.statut][0]}</span></td>
        <td>${c.points_ouverts ? `<span class="badge warn">${c.points_ouverts}</span>` : '<span class="muted">0</span>'}</td>
        <td class="small">${c.dernier_evenement ? `${esc(c.dernier_evenement.texte.slice(0, 70))}${c.dernier_evenement.texte.length > 70 ? '…' : ''}<div class="muted">${esc(c.dernier_evenement.user_nom)} · ${esc(date(c.dernier_evenement.created_at))}</div>` : ''}</td></tr>`).join('')
        : `<tr><td colspan="7" class="empty">${isManager() ? 'Aucun chantier : créez le premier (vous pouvez reprendre un chantier de QHSE).' : 'Aucun chantier en cours.'}</td></tr>`}</tbody></table></div>`;
    view.querySelector('#tous').onchange = (e) => { tous = e.target.checked; liste().catch(fail); };
    const nw = view.querySelector('#new'); if (nw) nw.onclick = () => form(null);
    view.querySelector('tbody').onclick = (e) => { const tr = e.target.closest('[data-id]'); if (tr) { openId = Number(tr.dataset.id); fiche().catch(fail); } };
  }

  // ── Création / modification de la fiche (gestionnaire) ──
  const fld = (k, label, v, extra = '') => `<label class="f">${label}<input data-k="${k}" value="${esc(v ?? '')}" ${extra}></label>`;
  async function form(c) {
    let qhse = [];
    if (!c) { try { qhse = await api('GET', '/chantiers/qhse'); } catch { /* QHSE injoignable : saisie libre */ } }
    const box = openModal(`<h2>${c ? 'Modifier le chantier' : 'Nouveau chantier'}</h2>
      ${qhse.length ? `<label class="f">Reprendre un chantier de QHSE (facultatif)<select id="from"><option value="">— saisie libre —</option>${qhse.map((q, i) => `<option value="${i}">${esc(q.nom)}${q.affaire ? ' · ' + esc(q.affaire) : ''}</option>`).join('')}</select></label>` : ''}
      ${fld('nom', 'Nom du chantier *', c?.nom)}
      <div class="row">${fld('affaire', 'N° d’affaire', c?.affaire)}${fld('client', 'Client', c?.client)}</div>
      <div class="row">${fld('site', 'Site', c?.site)}${fld('chef_nom', 'Chef de chantier', c ? c.chef_nom : me.nom)}</div>
      <div class="row"><label class="f">Début<input type="date" data-k="date_debut" value="${esc(c?.date_debut || '')}"></label><label class="f">Fin<input type="date" data-k="date_fin" value="${esc(c?.date_fin || '')}"></label>
        <label class="f">Statut<select data-k="statut">${Object.entries(STATUT).map(([k, [n]]) => `<option value="${k}" ${(c?.statut || 'preparation') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
      <label class="f">Notes (liens vers les dossiers sur le réseau, accès au site…)<textarea data-k="notes" rows="3">${esc(c?.notes || '')}</textarea></label>
      <p class="muted small">Ne mettez ici aucun document client : seulement des informations et des chemins vers le dossier.</p>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`);
    const set = (k, v) => { const el = box.querySelector(`[data-k="${k}"]`); if (el) el.value = v ?? ''; };
    let qhseId = null;
    const from = box.querySelector('#from');
    if (from) from.onchange = () => {
      const q = qhse[Number(from.value)];
      qhseId = q ? q.qhse_id : null;
      if (q) for (const k of ['nom', 'affaire', 'client', 'site', 'chef_nom', 'date_debut', 'date_fin', 'statut']) set(k, q[k]);
    };
    box.querySelector('#no').onclick = closeModal;
    box.querySelector('#ok').onclick = async (ev) => {
      const body = {};
      box.querySelectorAll('[data-k]').forEach((el) => { body[el.dataset.k] = el.value; });
      ev.target.disabled = true;
      try {
        if (c) await api('PATCH', `/chantiers/${c.id}`, { ...body, version: c.version });
        else { const r = await api('POST', '/chantiers', { ...body, qhse_id: qhseId }); openId = r.id; }
        closeModal(); toast('Chantier enregistré.');
        if (openId) await fiche(); else await liste();
      } catch (e) { box.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Fiche ──────────────────────────────────────────────
  const kg = (n) => `${new Intl.NumberFormat('fr-FR').format(n)} kg`;
  function drawTransport(t) {
    const box = view.querySelector('#transport');
    if (!box || t.statut === 'aucune_machine') return;
    const note = t.incomplet ? `<div class="muted">Incomplet : ${t.machines_sans_poids.length ? 'poids inconnu pour ' + esc(t.machines_sans_poids.join(', ')) + '. ' : ''}${t.vehicules_sans_charge.length ? 'charge utile inconnue pour ' + esc(t.vehicules_sans_charge.join(', ')) + '.' : ''}</div>` : '';
    if (t.statut === 'sans_vehicule') box.innerHTML = `<span class="badge warn">Transport</span> ${kg(t.poids_machines_kg)} de machines. Aucun véhicule réservé sur l’affaire ${esc(t.affaire || '(non renseignée)')}.${note}`;
    else box.innerHTML = `<span class="badge ${t.statut === 'ok' ? 'ok' : 'bad'}">${t.statut === 'ok' ? 'Transport OK' : 'Charge dépassée'}</span> ${kg(t.poids_machines_kg)} de machines pour ${kg(t.capacite_kg)} de charge utile (${esc(t.vehicules.map((v) => v.plaque).join(', '))}) : ${t.marge_kg >= 0 ? 'marge' : 'dépassement'} ${kg(Math.abs(t.marge_kg))}.${note}`;
  }
  const evHtml = (e) => `<div class="ev ${esc(e.type)}"><div class="meta">${TYPE[e.type] || ''} · <b>${esc(e.user_nom)}</b> · ${esc(date(e.created_at))}</div><div style="white-space:pre-wrap">${esc(e.texte)}</div></div>`;
  const ptHtml = (p) => `<div class="pt-item ${p.statut === 'clos' ? 'clos' : ''}"><input type="checkbox" data-pt="${p.id}" ${p.statut === 'clos' ? 'checked' : ''} aria-label="Clore">
    <div class="grow">${esc(p.texte)}<div class="muted small">${p.responsable_nom ? esc(p.responsable_nom) : 'sans responsable'}${p.echeance ? ` · avant le ${esc(dayFr(p.echeance))}` : ''}${late(p) ? ' <span class="badge bad">en retard</span>' : ''}${p.statut === 'clos' ? ` · clos par ${esc(p.clos_par_nom || '')}` : ''}</div></div></div>`;

  async function fetchDet() { det = await api('GET', `/chantiers/${openId}`); }
  function refreshLists() {
    const j = view.querySelector('#j-list'); const p = view.querySelector('#p-list');
    if (j) j.innerHTML = det.evenements.length ? det.evenements.map(evHtml).join('') : '<div class="empty">Rien dans le journal pour l’instant.</div>';
    if (p) { p.innerHTML = det.points.length ? det.points.map(ptHtml).join('') : '<div class="muted small">Aucun point ouvert.</div>'; bindPoints(); }
    const n = view.querySelector('#p-count'); if (n) n.textContent = det.points.filter((x) => x.statut === 'ouvert').length;
  }
  function bindPoints() {
    view.querySelectorAll('[data-pt]').forEach((cb) => {
      cb.onchange = async () => {
        try { await api('PATCH', `/chantiers/${openId}/points/${cb.dataset.pt}`, { statut: cb.checked ? 'clos' : 'ouvert' }); await fetchDet(); refreshLists(); } catch (e) { fail(e); cb.checked = !cb.checked; }
      };
    });
  }

  async function fiche() {
    stopTimer();
    await fetchDet();
    const c = det.chantier;
    view.innerHTML = `<div class="toolbar"><button class="btn small" id="back">◀ Chantiers</button>
        <h2 style="margin:0 8px;font-size:18px">${esc(c.nom)}</h2><span class="badge ${STATUT[c.statut][1]}">${STATUT[c.statut][0]}</span><span class="grow"></span>
        ${isManager() ? '<button class="btn" id="edit">Modifier la fiche</button>' : ''}</div>
      <div class="panel sec"><div class="row" style="gap:24px;flex-wrap:wrap">
        <div><span class="muted small">Affaire</span><br><b>${esc(c.affaire || '—')}</b></div><div><span class="muted small">Client</span><br>${esc(c.client || '—')}</div>
        <div><span class="muted small">Site</span><br>${esc(c.site || '—')}</div><div><span class="muted small">Dates</span><br>${esc(period(c))}</div>
        <div><span class="muted small">Chef de chantier</span><br>${esc(c.chef_nom || '—')}</div></div>
        ${c.notes ? `<p style="white-space:pre-wrap;margin:10px 0 0">${esc(c.notes)}</p>` : ''}</div>
      <div class="grid2"><div>
        <div class="panel sec"><h3>Journal</h3>
          <div class="row" style="align-items:flex-end"><label class="f" style="width:150px">Type<select id="e-type">${Object.entries(TYPE).filter(([k]) => k !== 'changement').map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
            <label class="f grow">Message<textarea id="e-texte" rows="2" placeholder="Ce qui est fait, décidé, signalé…"></textarea></label><button class="btn primary" id="e-add">Publier</button></div>
          <div id="j-list" style="margin-top:10px"></div></div></div>
      <div>
        <div class="panel sec"><h3>Points ouverts <span class="badge warn" id="p-count"></span></h3>
          <div class="row" style="align-items:flex-end"><label class="f grow">À traiter<input id="p-texte" placeholder="Ex. commander les brides, valider le plan de levage"></label>
            <label class="f" style="width:150px">Responsable<input id="p-resp" list="membres"></label><label class="f">Avant le<input type="date" id="p-ech"></label><button class="btn" id="p-add">Ajouter</button></div>
          <datalist id="membres">${det.membres.map((m) => `<option value="${esc(m.nom)}">`).join('')}</datalist>
          <div id="p-list" style="margin-top:8px"></div></div>
        <div class="panel sec"><h3>Équipe</h3>
          ${det.membres.length ? det.membres.map((m) => `<div class="pt-item"><div class="grow"><b>${esc(m.nom)}</b> <span class="muted small">${ROLE[m.role]}</span></div>${isManager() ? `<button class="btn small" data-rm-m="${m.id}" aria-label="Retirer">✕</button>` : ''}</div>`).join('') : '<p class="muted small">Personne pour l’instant.</p>'}
          ${isManager() ? `<div class="row" style="margin-top:8px"><select id="m-pers" style="min-width:160px"><option value="">Choisir une personne…</option></select>
            <select id="m-role">${Object.entries(ROLE).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select><button class="btn" id="m-add">Ajouter</button></div>` : ''}</div>
        <div class="panel sec"><h3>Machines</h3>
          ${det.machines.length ? det.machines.map((m) => `<div class="pt-item"><div class="grow"><b>${esc(m.designation)}</b> <span class="muted small">${esc(m.code)}${m.poids_kg != null ? ' · ' + esc(String(m.poids_kg)) + ' kg' : ''}<br>${esc(dayFr(m.debut))} → ${esc(dayFr(m.fin))}</span></div>${isManager() ? `<button class="btn small" data-rm-x="${m.id}" aria-label="Retirer">✕</button>` : ''}</div>`).join('') : '<p class="muted small">Aucune machine affectée.</p>'}
          ${isManager() ? `<div class="row" style="margin-top:8px;align-items:end"><label class="f">Du<input type="date" id="x-du" value="${esc(c.date_debut || '')}"></label><label class="f">Au<input type="date" id="x-au" value="${esc(c.date_fin || '')}"></label>
            <button class="btn" id="x-find">Machines libres</button></div><div id="x-res"></div>` : ''}
          <div id="transport" class="small" style="margin-top:10px"></div></div>
      </div></div>`;
    refreshLists();
    api('GET', `/chantiers/${openId}/transport`).then(drawTransport).catch(() => {});
    view.querySelector('#back').onclick = () => liste().catch(fail);
    const edit = view.querySelector('#edit'); if (edit) edit.onclick = () => form(c);
    const guard = (fn) => async (ev) => { ev.target.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { ev.target.disabled = false; } };
    view.querySelector('#e-add').onclick = guard(async () => {
      await api('POST', `/chantiers/${openId}/evenements`, { type: view.querySelector('#e-type').value, texte: view.querySelector('#e-texte').value });
      view.querySelector('#e-texte').value = ''; await fetchDet(); refreshLists();
    });
    view.querySelector('#p-add').onclick = guard(async () => {
      await api('POST', `/chantiers/${openId}/points`, { texte: view.querySelector('#p-texte').value, responsable_nom: view.querySelector('#p-resp').value, echeance: view.querySelector('#p-ech').value });
      await fiche();
    });
    if (isManager()) {
      api('GET', '/chantiers/personnel').then((r) => {
        const sel = view.querySelector('#m-pers'); if (!sel) return;
        sel.innerHTML += r.personnel.map((p) => `<option value="${esc(p.nom)}">${esc(p.nom)}</option>`).join('');
      }).catch(() => {});
      view.querySelector('#m-add').onclick = guard(async () => {
        const nom = view.querySelector('#m-pers').value;
        if (!nom) return toast('Choisissez une personne.');
        await api('POST', `/chantiers/${openId}/membres`, { nom, role: view.querySelector('#m-role').value }); await fiche();
      });
      view.querySelectorAll('[data-rm-m]').forEach((b) => { b.onclick = guard(async () => { await api('DELETE', `/chantiers/${openId}/membres/${b.dataset.rmM}`); await fiche(); }); });
      view.querySelectorAll('[data-rm-x]').forEach((b) => { b.onclick = guard(async () => { await api('DELETE', `/chantiers/${openId}/machines/${b.dataset.rmX}`); await fiche(); }); });
      view.querySelector('#x-find').onclick = guard(async () => {
        const du = view.querySelector('#x-du').value; const au = view.querySelector('#x-au').value;
        const list = await api('GET', `/chantiers/${openId}/machines-disponibles?du=${du}&au=${au}`);
        const res = view.querySelector('#x-res');
        res.innerHTML = list.length ? `<table style="margin-top:6px"><tbody>${list.map((m) => `<tr><td><b>${esc(m.designation)}</b> <span class="muted small">${esc(m.code)}${m.categorie ? ' · ' + esc(m.categorie) : ''}${m.poids_kg != null ? ' · ' + esc(String(m.poids_kg)) + ' kg' : ''}</span></td>
          <td style="text-align:right"><button class="btn small" data-aff="${m.id}">Affecter</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Aucune machine libre sur cette période.</p>';
        res.querySelectorAll('[data-aff]').forEach((b) => { b.onclick = guard(async () => { await api('POST', `/chantiers/${openId}/machines`, { machine_id: b.dataset.aff, debut: du, fin: au }); await fiche(); }); });
      });
    }
    // Rafraîchissement du journal et des points, sans toucher aux champs en cours de saisie.
    timer = setInterval(async () => { if (document.hidden || !openId) return; try { await fetchDet(); refreshLists(); } catch { /* réessaie au prochain tour */ } }, 20000);
  }

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      me = (await api('GET', '/chantiers/me')).user;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      await liste();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
