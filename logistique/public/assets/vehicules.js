// Desktop page (shown inside the Hub): planning calendar, vehicles, reminders.
(() => {
  const { esc, num, date, api, download, toast } = L;
  const view = document.getElementById('view');
  const tabsEl = document.getElementById('tabs');
  const root = document.getElementById('modal-root');
  let me;
  let vehicules = [];
  let tab = 'planning';
  let alertCount = 0;
  let pendingCount = 0;   // réservations à confirmer (gestionnaire)
  const isManager = () => me.role === 'gestionnaire';
  const fail = (e) => toast(e.message, 4500);
  const ETAT = { disponible: ['Disponible', 'ok'], en_maintenance: ['En maintenance', 'warn'], hors_service: ['Hors service', 'off'] };
  const NIVEAU = { retard: ['En retard', 'bad'], urgent: ['Sous 7 jours', 'warn'], bientot: ['Sous 30 jours', 'info'], ok: ['', ''], inconnue: ['À renseigner', 'off'] };
  const dayFr = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  const when = (d) => new Date(d).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const pad = (n) => String(n).padStart(2, '0');
  const toInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const loadVeh = async () => { vehicules = await api('GET', '/vehicules'); };
  const dateBadge = (e) => {
    if (!e || e.niveau === 'inconnue') return '<span class="muted small">—</span>';
    const [label, kind] = NIVEAU[e.niveau];
    return `${esc(dayFr(e.date))}${label ? ` <span class="badge ${kind}">${label}${e.niveau === 'retard' ? ` (${-e.jours} j)` : ` (${e.jours} j)`}</span>` : ''}`;
  };

  // ── Dialogs ────────────────────────────────────────────
  function openModal(html, { narrow } = {}) {
    closeModal();
    root.innerHTML = `<div class="overlay"><div class="modal ${narrow ? 'narrow' : ''}">${html}</div></div>`;
    root.querySelector('.overlay').addEventListener('mousedown', (e) => { if (e.target.classList.contains('overlay')) closeModal(); });
    return root.querySelector('.modal');
  }
  const closeModal = () => { root.innerHTML = ''; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  function layer(html) {
    const el = document.createElement('div');
    el.innerHTML = `<div class="overlay" style="z-index:1000"><div class="modal narrow">${html}</div></div>`;
    document.body.appendChild(el);
    return { box: el.querySelector('.modal'), done: () => el.remove() };
  }
  function confirmBox(title, text, okLabel = 'Confirmer') {
    return new Promise((resolve) => {
      const { box, done } = layer(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button class="btn primary" id="ok">${esc(okLabel)}</button><button class="btn" id="no">Annuler</button></div>`);
      box.querySelector('#ok').onclick = () => { done(); resolve(true); };
      box.querySelector('#no').onclick = () => { done(); resolve(false); };
    });
  }

  function askText(title, label, okLabel = 'Valider') {
    return new Promise((resolve) => {
      const { box, done } = layer(`<h2>${esc(title)}</h2><label class="f">${esc(label)}<input id="t" autocomplete="off"></label><p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">${esc(okLabel)}</button><button class="btn" id="no">Annuler</button></div>`);
      const input = box.querySelector('#t');
      input.focus();
      const go = () => { if (!input.value.trim()) { box.querySelector('#err').textContent = 'Ce champ est obligatoire.'; return; } done(); resolve(input.value.trim()); };
      box.querySelector('#ok').onclick = go;
      input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      box.querySelector('#no').onclick = () => { done(); resolve(null); };
    });
  }

  // ── Tabs ───────────────────────────────────────────────
  function renderTabs() {
    const tabs = [['planning', 'Planning'], ['parc', 'Parc'], ...(isManager() ? [['rappels', 'Rappels']] : [])];
    tabsEl.innerHTML = tabs.map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${n}${k === 'rappels' && alertCount ? `<span class="badge bad">${alertCount}</span>` : ''}${k === 'planning' && pendingCount ? `<span class="badge warn" title="Réservations à confirmer">${pendingCount}</span>` : ''}</button>`).join('');
  }
  tabsEl.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; show(); } });
  // Refreshes run one after the other, each on the tab chosen at that moment: a slow answer for the
  // previous tab can never overwrite the one just opened.
  let chain = Promise.resolve();
  function show() {
    renderTabs();
    chain = chain.then(async () => {
      renderTabs();
      view.onclick = null;
      try { await ({ planning, parc, rappels }[tab])(); } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    });
    return chain;
  }
  async function refreshAlertBadge() {
    if (!isManager()) return;
    try { alertCount = (await api('GET', '/vehicules/alertes')).total; renderTabs(); } catch { /* badge only */ }
  }

  // ── Planning (calendar) ────────────────────────────────
  const cal = { start: null, span: 7, q: '' };
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const monday = (d) => { const x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  cal.start = monday(new Date());

  async function planning() {
    await loadVeh();
    const from = cal.start;
    const to = addDays(from, cal.span);
    const resas = await api('GET', `/vehicules/reservations?du=${encodeURIComponent(from.toISOString())}&au=${encodeURIComponent(to.toISOString())}`);
    const aConfirmer = isManager() ? await api('GET', '/vehicules/reservations/a-confirmer') : [];
    const miennes = (await api('GET', `/vehicules/reservations?moi=1&du=${encodeURIComponent(new Date(Date.now() - 14 * 86400000).toISOString())}`)).filter((r) => r.statut === 'en_attente' || r.statut === 'refusee');
    pendingCount = aConfirmer.length;
    renderTabs();
    const panelAttente = aConfirmer.length ? `<div class="panel" style="padding:12px;margin-bottom:12px;border-left:4px solid var(--warning)"><b>⏳ ${aConfirmer.length} demande${aConfirmer.length > 1 ? 's' : ''} de réservation à confirmer</b>
        <table style="margin-top:8px"><tbody>${aConfirmer.map((r) => `<tr><td><b>${esc(r.user_nom)}</b><div class="muted small">demandé par ${esc(r.created_by_nom || r.user_nom)} le ${esc(date(r.created_at))}</div></td>
          <td class="small"><b>${esc(r.plaque)}</b> ${esc(r.modele || '')}<div>${esc(when(r.debut))} → ${esc(when(r.fin))}</div></td><td class="small">${esc(r.affaire || '')}${r.motif ? '<div class="muted">' + esc(r.motif) + '</div>' : ''}</td>
          <td style="text-align:right;white-space:nowrap"><button class="btn small primary" data-ok="${r.id}">Confirmer</button> <button class="btn small" data-ko="${r.id}">Refuser</button></td></tr>`).join('')}</tbody></table></div>` : '';
    const panelMiennes = miennes.length ? `<div class="panel" style="padding:12px;margin-bottom:12px"><b>Vos demandes</b>
        <table style="margin-top:8px"><tbody>${miennes.map((r) => `<tr><td class="small"><b>${esc(r.plaque)}</b> ${esc(r.modele || '')}<div>${esc(when(r.debut))} → ${esc(when(r.fin))}</div></td>
          <td>${r.statut === 'en_attente' ? '<span class="badge warn">En attente de confirmation</span>' : `<span class="badge bad">Refusée</span><div class="small" style="color:var(--danger,#c0392b)">${esc(r.motif_refus || '')}</div>`}</td>
          <td style="text-align:right;white-space:nowrap">${r.statut === 'en_attente' ? `<button class="btn small" data-cx="${r.id}">Annuler la demande</button>` : `<button class="btn small" data-vu="resa:${r.id}:refusee" title="Fermer" aria-label="Fermer">✕</button>`}</td></tr>`).join('')}</tbody></table></div>` : '';
    const days = Array.from({ length: cal.span }, (_, i) => addDays(from, i));
    const today = startOfDay(new Date()).getTime();
        const rows = vehicules.filter((v) => v.actif && (!cal.q || `${v.plaque} ${v.modele || ''} ${v.attribution || ''}`.toLowerCase().includes(cal.q.toLowerCase())));
    const rangeLabel = `${from.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} → ${addDays(to, -1).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;
    view.innerHTML = `${panelAttente}${panelMiennes}<div class="toolbar">
        <button class="btn small" id="prev">◀</button><button class="btn small" id="today">Aujourd’hui</button><button class="btn small" id="next">▶</button>
        <b style="margin:0 8px">${esc(rangeLabel)}</b>
        <select id="span"><option value="7" ${cal.span === 7 ? 'selected' : ''}>1 semaine</option><option value="14" ${cal.span === 14 ? 'selected' : ''}>2 semaines</option><option value="28" ${cal.span === 28 ? 'selected' : ''}>4 semaines</option></select>
        <input type="search" id="q" placeholder="Filtrer (plaque, modèle, personne)…" value="${esc(cal.q)}">
        <span class="grow"></span>
        <button class="btn primary" id="book">Réserver un véhicule</button>
      </div>
      <div class="cal panel">
        <div class="cal-row cal-headrow"><div class="cal-name"></div><div class="cal-track">${days.map((d) => `<div class="cal-day ${d.getTime() === today ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'we' : ''}"><b>${d.toLocaleDateString('fr-FR', { weekday: 'short' })}</b><span>${d.getDate()}/${d.getMonth() + 1}</span></div>`).join('')}</div></div>
        ${rows.length ? rows.map((v) => {
          const mine = resas.filter((r) => r.vehicule_id === v.id);
          const out = v.en_cours;
          return `<div class="cal-row"><div class="cal-name click" data-veh="${esc(v.code)}"><b>${esc(v.plaque)}</b><small>${esc(v.modele || '')}${v.attribution ? ' · ' + esc(v.attribution) : ''}</small>
            ${v.etat !== 'disponible' ? `<span class="badge ${ETAT[v.etat][1]}">${ETAT[v.etat][0]}</span>` : ''}${out ? `<span class="badge info" title="Sorti depuis le ${esc(when(out.debut))}">🚗 ${esc(out.user_nom)}</span>` : ''}</div>
            <div class="cal-track" data-v="${v.id}">${days.map((d) => `<div class="cal-day ${d.getTime() === today ? 'today' : ''} ${d.getDay() % 6 === 0 ? 'we' : ''}"></div>`).join('')}
              ${mine.map((r) => {
                // Bars are drawn by half-days (morning / afternoon) so a one-day booking stays readable.
                const pos = (d, end) => { const day0 = startOfDay(d); const idx = Math.round((day0 - from) / 86400000); const fr = (d - day0) / 86400000; return idx + (end ? (fr <= 0 ? 0 : fr <= 0.5 ? 0.5 : 1) : (fr < 0.5 ? 0 : 0.5)); };
                const a = Math.max(0, pos(new Date(r.debut), false));
                const b = Math.min(cal.span, pos(new Date(r.fin), true));
                return `<div class="cal-bar ${r.user_id === me.id ? 'mine' : ''} ${r.statut === 'en_attente' ? 'pending' : ''}" data-r="${r.id}" style="left:${(a / cal.span) * 100}%;width:${Math.max(((b - a) / cal.span) * 100, (0.5 / cal.span) * 100)}%" title="${r.statut === 'en_attente' ? '⏳ En attente de confirmation · ' : ''}${esc(r.user_nom)} · ${esc(when(r.debut))} → ${esc(when(r.fin))}${r.affaire ? ' · ' + esc(r.affaire) : ''}">${r.statut === 'en_attente' ? '⏳ ' : ''}${esc(r.user_nom)}${r.affaire ? ' · ' + esc(r.affaire) : ''}</div>`;
              }).join('')}</div></div>`;
        }).join('') : '<div class="empty">Aucun véhicule. Ajoutez-les dans l’onglet Parc.</div>'}
      </div>
      <p class="muted small" style="margin-top:8px">Cliquez sur un jour libre pour demander un véhicule, sur une réservation pour la modifier ou l’annuler. Vos réservations sont en rouge ; les barres hachurées ⏳ attendent la confirmation d’un gestionnaire (le créneau est déjà bloqué).</p>`;
    view.querySelector('#prev').onclick = () => { cal.start = addDays(cal.start, -cal.span); planning(); };
    view.querySelector('#next').onclick = () => { cal.start = addDays(cal.start, cal.span); planning(); };
    view.querySelector('#today').onclick = () => { cal.start = cal.span === 7 || cal.span === 14 ? monday(new Date()) : startOfDay(new Date()); planning(); };
    view.querySelector('#span').onchange = (e) => { cal.span = Number(e.target.value); planning(); };
    let t;
    view.querySelector('#q').oninput = (e) => { cal.q = e.target.value; clearTimeout(t); t = setTimeout(planning, 250); };
    view.querySelector('#book').onclick = () => reservationForm({});
    view.onclick = async (e) => {
      const okB = e.target.closest('[data-ok]');
      const koB = e.target.closest('[data-ko]');
      const cxB = e.target.closest('[data-cx]');
      const vuB = e.target.closest('[data-vu]');
      try {
        if (vuB) { await api('POST', '/notifications/vu', { cle: vuB.dataset.vu }); return show(); }
        if (okB) { await api('POST', `/vehicules/reservations/${okB.dataset.ok}/confirmer`, {}); toast('Réservation confirmée'); return show(); }
        if (koB) {
          const why = await askText('Refuser la demande', 'Raison du refus (le demandeur la verra)', 'Refuser');
          if (why === null) return;
          await api('POST', `/vehicules/reservations/${koB.dataset.ko}/refuser`, { motif: why }); toast('Demande refusée'); return show();
        }
        if (cxB) {
          if (!(await confirmBox('Annuler la demande', 'La demande de réservation sera annulée.', 'Annuler la demande'))) return;
          await api('POST', `/vehicules/reservations/${cxB.dataset.cx}/annuler`, {}); toast('Demande annulée'); return show();
        }
      } catch (er) { return fail(er); }
      const bar = e.target.closest('[data-r]');
      if (bar) return reservationDetail(resas.find((r) => r.id === Number(bar.dataset.r)));
      const name = e.target.closest('[data-veh]');
      if (name) return fiche(name.dataset.veh);
      const track = e.target.closest('.cal-track[data-v]');
      if (track) {
        const rect = track.getBoundingClientRect();
        const day = addDays(from, Math.min(cal.span - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * cal.span))));
        const s = new Date(day); s.setHours(8, 0, 0, 0);
        const f = new Date(day); f.setHours(18, 0, 0, 0);
        reservationForm({ vehicule_id: Number(track.dataset.v), debut: s, fin: f });
      }
    };
  }

  function reservationForm({ vehicule_id, debut, fin, resa }) {
    const s = resa ? new Date(resa.debut) : debut || (() => { const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0); return d; })();
    const f = resa ? new Date(resa.fin) : fin || new Date(s.getTime() + 8 * 3600000);
    const m = openModal(`<h2>${resa ? 'Modifier la réservation' : isManager() ? 'Réserver un véhicule' : 'Demander un véhicule'}</h2>${!resa && !isManager() ? '<p class="muted small">Votre demande sera confirmée par un gestionnaire. Le créneau est bloqué en attendant sa réponse.</p>' : ''}
      <label class="f">Véhicule<select id="rv" ${resa ? 'disabled' : ''}>${vehicules.filter((v) => v.actif && (v.etat === 'disponible' || (resa && v.id === resa.vehicule_id))).map((v) => `<option value="${v.id}" ${v.id === (vehicule_id || resa?.vehicule_id) ? 'selected' : ''}>${esc(v.plaque)} · ${esc(v.modele || '')}${v.attribution ? ' (' + esc(v.attribution) + ')' : ''}</option>`).join('')}</select></label>
      <div class="cols"><label class="f">Du<input type="datetime-local" id="rd" value="${toInput(s)}"></label><label class="f">Au<input type="datetime-local" id="rf" value="${toInput(f)}"></label></div>
      <div class="cols"><label class="f">N° d’affaire / intervention<input id="ra" value="${esc(resa?.affaire || '')}"></label><label class="f">Motif<input id="rm" value="${esc(resa?.motif || '')}"></label></div>
      ${resa ? '' : '<label class="f">Réservé pour<select id="rp"><option value="">Moi (' + esc(me.nom) + ')</option></select></label><label class="f" id="rpo" hidden>Nom de la personne<input id="rpt" placeholder="ex. intérimaire, sous-traitant"></label>'}
      <p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="ok">${resa ? 'Enregistrer' : isManager() ? 'Réserver' : 'Envoyer la demande'}</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    m.querySelector('#no').onclick = closeModal;
    const rp = m.querySelector('#rp');
    if (rp) {
      api('GET', '/vehicules/personnel').then((d) => {
        rp.insertAdjacentHTML('beforeend', d.personnel.filter((p) => p.nom !== me.nom).map((p) => `<option value="${esc(p.ref)}">${esc(p.nom)}</option>`).join('') + (isManager() ? '<option value="__autre">Autre personne (saisir un nom)…</option>' : ''));
      }).catch(() => {});
      rp.onchange = () => { m.querySelector('#rpo').hidden = rp.value !== '__autre'; };
    }
    m.querySelector('#ok').onclick = async (ev) => {
      const body = { debut: new Date(m.querySelector('#rd').value).toISOString(), fin: new Date(m.querySelector('#rf').value).toISOString(), affaire: m.querySelector('#ra').value, motif: m.querySelector('#rm').value };
      if (m.querySelector('#rd').value === '' || m.querySelector('#rf').value === '') { m.querySelector('#err').textContent = 'Indiquez le début et la fin.'; return; }
      ev.target.disabled = true;
      try {
        let saved;
        if (resa) saved = await api('PATCH', '/vehicules/reservations/' + resa.id, { ...body, version: resa.version });
        else { const w = m.querySelector('#rp')?.value; if (w === '__autre') body.pour = m.querySelector('#rpt').value; else if (w) body.pour_ref = w; saved = await api('POST', `/vehicules/${m.querySelector('#rv').value}/reservations`, body); }
        closeModal(); toast(resa ? (saved?.statut === 'en_attente' && resa.statut === 'active' ? 'Modifiée : à reconfirmer par un gestionnaire' : 'Réservation modifiée') : saved?.statut === 'en_attente' ? 'Demande envoyée : un gestionnaire doit la confirmer' : 'Réservation enregistrée');
        show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  function reservationDetail(r) {
    const can = isManager() || r.user_id === me.id || r.created_by_id === me.id;
    const m = openModal(`<h2>${esc(r.plaque)} · ${esc(r.modele || '')}</h2>
      <p><b>${esc(r.user_nom)}</b> ${r.statut === 'en_attente' ? '<span class="badge warn">En attente de confirmation</span>' : '<span class="badge ok">Confirmée</span>'}<br>${esc(when(r.debut))} → ${esc(when(r.fin))}</p>
      ${r.affaire ? `<p>Affaire : ${esc(r.affaire)}</p>` : ''}${r.motif ? `<p class="muted">${esc(r.motif)}</p>` : ''}
      <p class="muted small">Réservé par ${esc(r.created_by_nom || r.user_nom)} le ${esc(date(r.created_at))}</p><p class="err" id="err"></p>
      <div class="row">${isManager() && r.statut === 'en_attente' ? '<button class="btn primary" id="conf">Confirmer</button><button class="btn" id="refus">Refuser</button>' : ''}${can ? '<button class="btn" id="edit">Modifier</button><button class="btn" id="cancel">Annuler la réservation</button>' : '<span class="muted small">Seul ' + esc(r.user_nom) + ' ou un gestionnaire peut la modifier.</span>'}<button class="btn" id="no">Fermer</button></div>`, { narrow: true });
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#edit')?.addEventListener('click', () => reservationForm({ resa: r }));
    m.querySelector('#conf')?.addEventListener('click', async () => {
      try { await api('POST', `/vehicules/reservations/${r.id}/confirmer`, {}); closeModal(); toast('Réservation confirmée'); show(); } catch (e) { m.querySelector('#err').textContent = e.message; }
    });
    m.querySelector('#refus')?.addEventListener('click', async () => {
      const why = await askText('Refuser la demande', 'Raison du refus (le demandeur la verra)', 'Refuser');
      if (why === null) return;
      try { await api('POST', `/vehicules/reservations/${r.id}/refuser`, { motif: why }); closeModal(); toast('Demande refusée'); show(); } catch (e) { m.querySelector('#err').textContent = e.message; }
    });
    m.querySelector('#cancel')?.addEventListener('click', async () => {
      if (!(await confirmBox('Annuler la réservation', `${r.plaque} · ${r.user_nom} · ${when(r.debut)} → ${when(r.fin)}`, 'Annuler la réservation'))) return;
      try { await api('POST', `/vehicules/reservations/${r.id}/annuler`, {}); closeModal(); toast('Réservation annulée'); show(); } catch (e) { m.querySelector('#err').textContent = e.message; }
    });
  }

  // ── Parc ───────────────────────────────────────────────
  const selected = new Set();
  async function parc() {
    await loadVeh();
    const mgr = isManager();
    view.innerHTML = `<div class="toolbar">
        <input type="search" id="q" placeholder="Rechercher (plaque, modèle, personne)…">
        <span class="grow"></span>
        ${mgr ? '<button class="btn" id="lab" disabled>Étiquettes QR</button><button class="btn" id="exp">Export Excel</button><button class="btn" id="imp">Importer un Excel</button><button class="btn primary" id="new">Nouveau véhicule</button>' : ''}
      </div><div class="panel" id="vlist"></div>`;
    const draw = () => {
      const q = view.querySelector('#q').value.toLowerCase();
      const rows = vehicules.filter((v) => !q || `${v.plaque} ${v.modele || ''} ${v.attribution || ''} ${v.dernier_usage?.user_nom || ''}`.toLowerCase().includes(q));
      view.querySelector('#vlist').innerHTML = rows.length ? `<table><thead><tr>${mgr ? '<th style="width:30px"><input type="checkbox" id="all"></th>' : ''}<th>Plaque</th><th>Modèle</th><th>Attribué à</th><th>En ce moment</th><th>Dernier utilisateur</th><th class="num">Km</th>${mgr ? '<th>Contrôle technique</th><th>Pollution</th>' : ''}</tr></thead><tbody>
        ${rows.map((v) => {
          const ct = v.echeances?.find((e) => e.type === 'controle_technique');
          const po = v.echeances?.find((e) => e.type === 'pollution');
          const du = v.dernier_usage;
          return `<tr class="click" data-veh="${esc(v.code)}">${mgr ? `<td><input type="checkbox" class="sel" data-code="${esc(v.code)}" ${selected.has(v.code) ? 'checked' : ''}></td>` : ''}
            <td style="white-space:nowrap"><b>${esc(v.plaque)}</b><div class="muted small">${esc(v.code)}</div></td><td>${esc(v.modele || '')}${v.actif ? '' : ' <span class="badge off">retiré</span>'}${v.etat !== 'disponible' ? ` <span class="badge ${ETAT[v.etat][1]}">${ETAT[v.etat][0]}</span>` : ''}</td>
            <td class="small">${esc(v.attribution || '')}</td>
            <td class="small">${v.en_cours ? `<span class="badge info">🚗 ${esc(v.en_cours.user_nom)}</span><div class="muted">depuis le ${esc(when(v.en_cours.debut))}</div>` : v.etat === 'disponible' ? '<span class="badge ok">libre</span>' : ''}${v.prochaine_reservation ? `<div class="muted small">prochaine résa : ${esc(v.prochaine_reservation.user_nom)} ${esc(when(v.prochaine_reservation.debut))}</div>` : ''}</td>
            <td class="small">${du ? `<b>${esc(du.user_nom)}</b><div class="muted">${esc(when(du.debut))}${du.fin ? '' : ' (en cours)'}</div>` : '<span class="muted">jamais</span>'}</td>
            <td class="num">${v.kilometrage === null ? '' : num(v.kilometrage)}</td>${mgr ? `<td class="small">${dateBadge(ct)}</td><td class="small">${dateBadge(po)}</td>` : ''}</tr>`;
        }).join('')}</tbody></table>` : '<div class="empty">Aucun véhicule. Importez votre listing Excel ou créez-en un.</div>';
    };
    draw();
    view.querySelector('#q').oninput = draw;
    const refreshLab = () => { const b = view.querySelector('#lab'); if (b) { b.disabled = !selected.size; b.textContent = selected.size ? `Étiquettes QR (${selected.size})` : 'Étiquettes QR'; } };
    view.onclick = (e) => {
      const cb = e.target.closest('.sel');
      if (cb) { cb.checked ? selected.add(cb.dataset.code) : selected.delete(cb.dataset.code); refreshLab(); return; }
      if (e.target.id === 'all') { view.querySelectorAll('.sel').forEach((c) => { c.checked = e.target.checked; e.target.checked ? selected.add(c.dataset.code) : selected.delete(c.dataset.code); }); refreshLab(); return; }
      const tr = e.target.closest('tr[data-veh]');
      if (tr) fiche(tr.dataset.veh);
    };
    view.querySelector('#new')?.addEventListener('click', () => vehiculeForm());
    view.querySelector('#imp')?.addEventListener('click', importDialog);
    view.querySelector('#exp')?.addEventListener('click', () => download('/vehicules/export.xlsx', 'vehicules.xlsx').catch(fail));
    view.querySelector('#lab')?.addEventListener('click', () => labelsDialog([...selected]));
    refreshLab();
  }

  function importDialog() {
    const m = openModal(`<h2>Importer le listing des véhicules</h2>
      <p class="muted">Fichier Excel (.xlsx), première feuille. Colonnes reconnues : <b>N° d’immatriculation</b> (obligatoire), Modèle, Attribution, Date du prochain contrôle technique / pollution, Assurance, Entretien, Kilométrage. Les véhicules déjà présents (même plaque) sont ignorés, sauf si vous cochez la mise à jour des dates.</p>
      <input type="file" id="f" accept=".xlsx"><label class="row small" style="margin-top:8px"><input type="checkbox" id="maj"> Mettre aussi à jour les dates des véhicules déjà présents</label><div id="res"></div>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="go">Importer</button><button class="btn" id="no">Fermer</button></div>`, { narrow: true });
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#go').onclick = async () => {
      const file = m.querySelector('#f').files[0];
      if (!file) return;
      try {
        const r = await api('POST', '/vehicules/import' + (m.querySelector('#maj').checked ? '?maj=1' : ''), undefined, { raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
        m.querySelector('#res').innerHTML = `<p><b>${r.crees}</b> créé(s)${r.mis_a_jour ? `, ${r.mis_a_jour} mis à jour` : ''}, ${r.ignores} ignoré(s)${r.erreurs.length ? `, <span class="err">${r.erreurs.length} erreur(s)</span>` : ''}.</p>${r.erreurs.map((x) => `<div class="small err">Ligne ${x.ligne} (${esc(x.plaque)}) : ${esc(x.message)}</div>`).join('')}`;
        refreshAlertBadge();
        if (tab === 'parc') parc();
      } catch (e) { m.querySelector('#res').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };
  }

  async function labelsDialog(codes) {
    const formats = await api('GET', '/vehicules/etiquettes/formats').catch(() => []);
    const m = openModal(`<h2>Étiquettes QR des véhicules</h2><p class="muted">${codes.length} véhicule(s). À coller sur le pare-soleil : en la scannant, on prend ou on rend le véhicule.</p>
      <label class="f">Taille<select id="fmt">${formats.map((f) => `<option value="${esc(f.key)}" data-per="${f.par_page}" ${f.key === 'a4_8' ? 'selected' : ''}>${esc(f.nom)}</option>`).join('')}</select></label>
      <div class="cols"><label class="f">Exemplaires de chaque<input id="copies" type="number" min="1" max="50" value="1"></label><label class="f" id="dep-box">Commencer à la case n°<input id="depart" type="number" min="1" value="1"></label></div>
      <label class="row small"><input type="checkbox" id="traits"> Tracer les traits de découpe (papier ordinaire)</label><p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="go">Télécharger le PDF</button><button class="btn" id="no">Fermer</button></div>`, { narrow: true });
    const fmt = m.querySelector('#fmt');
    const sync = () => { const per = Number(fmt.selectedOptions[0]?.dataset.per || 1); m.querySelector('#depart').max = per; m.querySelector('#dep-box').style.display = per > 1 ? '' : 'none'; };
    fmt.onchange = sync; sync();
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#go').onclick = async () => {
      const q = new URLSearchParams({ codes: codes.join(','), format: fmt.value, copies: m.querySelector('#copies').value || '1', depart: m.querySelector('#depart').value || '1' });
      if (m.querySelector('#traits').checked) q.set('traits', '1');
      try { await download('/vehicules/etiquettes.pdf?' + q, 'etiquettes-vehicules.pdf'); toast('PDF téléchargé : imprimez-le à 100 %.', 5000); } catch (e) { m.querySelector('#err').textContent = e.message; }
    };
  }

  // ── Fiche véhicule ─────────────────────────────────────
  async function fiche(code) {
    const d = await api('GET', '/vehicules/' + code).catch(fail);
    if (!d) return;
    const v = d.vehicule;
    const mgr = isManager();
    const out = v.en_cours;
    const mineOut = out && out.user_nom === me.nom;
    const m = openModal(`
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap;align-items:flex-start">
        <div><h2>${esc(v.plaque)} · ${esc(v.modele || '')}</h2><div class="muted">${esc(v.code)}${v.attribution ? ' · attribué à ' + esc(v.attribution) : ''} ${v.etat !== 'disponible' ? `<span class="badge ${ETAT[v.etat][1]}">${ETAT[v.etat][0]}</span>` : ''}${v.actif ? '' : ' <span class="badge off">retiré du parc</span>'}</div></div>
        <img class="qr" src="/api/vehicules/qr/${esc(v.code)}.png" alt="QR ${esc(v.code)}"><button class="btn small" id="x" aria-label="Fermer">✕</button></div>
      <div class="stockbox" style="margin-top:10px">
        <div><b style="font-size:20px">${out ? '🚗 ' + esc(out.user_nom) : 'Libre'}</b><span class="muted small">${out ? 'depuis le ' + esc(when(out.debut)) + (out.affaire ? ' · ' + esc(out.affaire) : '') : 'en ce moment'}</span></div>
        <div><b style="font-size:20px">${v.dernier_usage ? esc(v.dernier_usage.user_nom) : '—'}</b><span class="muted small">${v.dernier_usage ? 'dernière personne à l’avoir utilisé (' + esc(when(v.dernier_usage.debut)) + ')' : 'dernier utilisateur : aucun'}</span></div>
        <div><b style="font-size:20px">${v.kilometrage === null ? '—' : num(v.kilometrage) + ' km'}</b><span class="muted small">dernier relevé</span></div></div>
      ${mgr ? `<div class="sect"><h3>Échéances</h3><table><tbody>${v.echeances.map((e) => `<tr><td>${esc(e.label)}</td><td>${e.date ? dateBadge(e) : '<span class="badge off">à renseigner</span>'}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <p class="err" id="err"></p>
      <div class="sect row">
        ${v.actif && v.etat === 'disponible' ? (out ? (mineOut || mgr ? '<button class="btn ok" id="ret">Rendre le véhicule</button>' : '') : '<button class="btn ok" id="take">Prendre le véhicule</button>') : ''}
        ${v.actif && v.etat === 'disponible' ? '<button class="btn primary" id="book">Réserver</button>' : ''}
        <span class="grow"></span>
        ${mgr ? '<button class="btn" id="edit">Modifier</button><button class="btn" id="lab">Étiquette QR</button>' : ''}
      </div>
      <div id="form"></div>
      <div class="sect"><h3>Prochaines réservations</h3>${d.reservations.length ? `<table><tbody>${d.reservations.map((r) => `<tr><td><b>${esc(r.user_nom)}</b></td><td class="small">${esc(when(r.debut))} → ${esc(when(r.fin))}</td><td class="small">${esc(r.affaire || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucune réservation à venir.</p>'}</div>
      <div class="sect"><h3>Historique des utilisations</h3>${d.usages.length ? `<table><thead><tr><th>Qui</th><th>Du</th><th>Au</th><th class="num">Km</th><th>Affaire</th></tr></thead><tbody>${d.usages.map((u) => `<tr><td><b>${esc(u.user_nom)}</b>${u.source === 'telephone' ? ' 📱' : ''}</td><td class="small">${esc(when(u.debut))}</td><td class="small">${u.fin ? esc(when(u.fin)) : '<span class="badge info">en cours</span>'}</td>
        <td class="num small">${u.km_debut === null ? '' : num(u.km_debut)}${u.km_fin !== null ? ' → ' + num(u.km_fin) + ' (' + num(u.km_fin - (u.km_debut || u.km_fin)) + ' km)' : ''}</td><td class="small">${esc(u.affaire || '')}${u.cloture_par_nom ? `<div class="muted">clôturé par ${esc(u.cloture_par_nom)}</div>` : ''}${u.commentaire ? `<div class="muted">${esc(u.commentaire)}</div>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucune utilisation enregistrée.</p>'}</div>
      ${mgr ? '<div class="sect"><h3>Historique de la fiche</h3><div id="hist" class="muted small">Chargement…</div></div>' : ''}`);
    const err = m.querySelector('#err');
    m.querySelector('#x').onclick = () => { closeModal(); show(); };
    m.querySelector('#edit')?.addEventListener('click', () => vehiculeForm(v));
    m.querySelector('#lab')?.addEventListener('click', () => labelsDialog([v.code]));
    m.querySelector('#book')?.addEventListener('click', () => { vehicules = vehicules.length ? vehicules : []; reservationForm({ vehicule_id: v.id }); });
    const kmForm = (kind) => {
      const box = m.querySelector('#form');
      box.innerHTML = `<div class="panel" style="padding:12px;margin-top:10px"><h3 style="margin-bottom:8px">${kind === 'prise' ? 'Prendre le véhicule' : 'Rendre le véhicule'}</h3>
        <div class="cols"><label class="f">Kilométrage au compteur${kind === 'prise' && v.kilometrage !== null ? ` (dernier relevé : ${num(v.kilometrage)})` : ''}<input id="km" type="text" inputmode="numeric" value="${kind === 'prise' && v.kilometrage !== null ? v.kilometrage : ''}"></label>
        ${kind === 'prise' ? '<label class="f">N° d’affaire / intervention<input id="aff"></label>' : '<label class="f">Commentaire (dégât, plein, remarque)<input id="com"></label>'}</div>
        <p class="err" id="ferr"></p><div class="row"><button class="btn ok" id="fok">Valider</button><button class="btn" id="fno">Annuler</button></div></div>`;
      m.querySelector('#fno').onclick = () => { box.innerHTML = ''; };
      m.querySelector('#fok').onclick = async (ev) => {
        ev.target.disabled = true;
        const send = async (forcer) => {
          const body = kind === 'prise' ? { km_debut: m.querySelector('#km').value, affaire: m.querySelector('#aff').value, forcer } : { km_fin: m.querySelector('#km').value, commentaire: m.querySelector('#com').value };
          await api('POST', `/vehicules/${v.id}/${kind}`, body);
        };
        try {
          try { await send(false); } catch (e) {
            if (e.status === 409 && (e.message.includes('Le prendre quand même') || e.message.includes('confirmez pour le prendre')) && await confirmBox('Confirmer', e.message, 'Oui, le prendre')) await send(true); else throw e;
          }
          toast(kind === 'prise' ? 'Véhicule pris : bonne route' : 'Véhicule rendu : merci');
          fiche(code);
        } catch (e) { m.querySelector('#ferr').textContent = e.message; ev.target.disabled = false; }
      };
    };
    m.querySelector('#take')?.addEventListener('click', () => kmForm('prise'));
    m.querySelector('#ret')?.addEventListener('click', () => kmForm('retour'));
    if (mgr) {
      api('GET', `/vehicules/${code}/historique`).then((rows) => {
        const el = m.querySelector('#hist');
        if (!el) return;
        const F = { plaque: 'Plaque', modele: 'Modèle', attribution: 'Attribution', etat: 'État', date_controle_technique: 'Contrôle technique', date_controle_pollution: 'Pollution', date_assurance: 'Assurance', date_entretien: 'Entretien', kilometrage: 'Km', charge_utile_kg: 'Charge utile (kg)', notes: 'Notes', actif: 'Actif' };
        el.innerHTML = rows.length ? `<table><tbody>${rows.map((h) => `<tr><td class="small">${esc(date(h.created_at))}</td><td class="small">${esc(h.user_nom || '')}</td><td class="small">${h.action === 'creation' ? 'Fiche créée' : Object.entries(h.changements).map(([k, c]) => `${esc(F[k] || k)} : ${esc(c.de ?? '—')} → ${esc(c.vers ?? '—')}`).join('<br>')}</td></tr>`).join('')}</tbody></table>` : 'Aucune modification.';
      }).catch(() => {});
    }
    void err;
  }

  function vehiculeForm(v) {
    const m = openModal(`<h2>${v ? 'Modifier le véhicule' : 'Nouveau véhicule'}</h2>
      <div class="cols">
        <label class="f">Plaque *<input id="plaque" value="${esc(v?.plaque || '')}" placeholder="AB-123-CD"></label>
        <label class="f">Modèle<input id="modele" value="${esc(v?.modele || '')}"></label>
        <label class="f">Attribué à (personne ou service)<input id="attr" value="${esc(v?.attribution || '')}"></label>
        <label class="f">État<select id="etat">${Object.entries(ETAT).map(([k, [n]]) => `<option value="${k}" ${(v?.etat || 'disponible') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="f">Prochain contrôle technique<input type="date" id="ct" value="${esc(String(v?.date_controle_technique || '').slice(0, 10))}"></label>
        <label class="f">Prochain contrôle pollution<input type="date" id="po" value="${esc(String(v?.date_controle_pollution || '').slice(0, 10))}"></label>
        <label class="f">Échéance assurance<input type="date" id="as" value="${esc(String(v?.date_assurance || '').slice(0, 10))}"></label>
        <label class="f">Prochain entretien<input type="date" id="en" value="${esc(String(v?.date_entretien || '').slice(0, 10))}"></label>
        <label class="f">Kilométrage<input id="km" type="text" inputmode="numeric" value="${v?.kilometrage ?? ''}"></label>
        <label class="f">Charge utile (kg)<input id="cu" type="text" inputmode="numeric" value="${v?.charge_utile_kg ?? ''}" placeholder="pour le transport des machines"></label>
      </div>
      <label class="f">Notes<textarea id="notes" rows="2">${esc(v?.notes || '')}</textarea></label>
      ${v ? `<label class="row small"><input type="checkbox" id="actif" ${v.actif ? 'checked' : ''}> Dans le parc (décocher pour le retirer des listes ; l’historique est gardé)</label>` : ''}
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`);
    const val = (id) => m.querySelector(id).value;
    m.querySelector('#no').onclick = () => (v ? fiche(v.code) : closeModal());
    m.querySelector('#ok').onclick = async (ev) => {
      const body = { plaque: val('#plaque'), modele: val('#modele'), attribution: val('#attr'), etat: val('#etat'), date_controle_technique: val('#ct'), date_controle_pollution: val('#po'), date_assurance: val('#as'), date_entretien: val('#en'), kilometrage: val('#km'), charge_utile_kg: val('#cu'), notes: val('#notes') };
      if (v) { body.actif = m.querySelector('#actif').checked; body.version = v.version; }
      ev.target.disabled = true;
      try {
        const r = v ? await api('PATCH', '/vehicules/' + v.id, body) : await api('POST', '/vehicules', body);
        toast(v ? 'Véhicule modifié' : `Véhicule ${r.code} créé`);
        refreshAlertBadge();
        await fiche(r.code);
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Rappels (gestionnaire du parc) ─────────────────────
  async function rappels() {
    const r = await api('GET', '/vehicules/alertes');
    alertCount = r.total;
    renderTabs();
    const groups = [['retard', 'En retard', 'bad'], ['urgent', 'Dans les 7 jours', 'warn'], ['bientot', `Dans les ${r.jours_alerte} jours`, 'info']];
    view.innerHTML = r.total || r.dates_a_renseigner.length ? groups.map(([lvl, title, kind]) => {
      const items = r.items.filter((i) => i.niveau === lvl);
      return items.length ? `<div class="panel" style="margin-bottom:12px"><div style="padding:10px 12px;border-bottom:1px solid var(--border)"><span class="badge ${kind}">${title}</span> <span class="muted small">${items.length}</span></div>
        <table><tbody>${items.map((i) => `<tr class="click" data-veh="${esc(i.code)}"><td><b>${esc(i.plaque)}</b></td><td>${esc(i.modele || '')}</td><td class="small">${esc(i.attribution || '')}</td><td>${esc(i.label)}</td><td>${esc(dayFr(i.date))}</td><td class="small">${i.jours < 0 ? `il y a ${-i.jours} j` : i.jours === 0 ? 'aujourd’hui' : `dans ${i.jours} j`}</td></tr>`).join('')}</tbody></table></div>` : '';
    }).join('') + (r.dates_a_renseigner.length ? `<div class="panel" style="padding:12px"><b>Dates à renseigner</b> <span class="muted small">(contrôle technique ou pollution manquant)</span><br>${r.dates_a_renseigner.map((x) => `<a href="#" data-veh="${esc(x.code)}" class="badge off">${esc(x.plaque)}</a>`).join(' ')}</div>` : '')
      : '<div class="panel empty">Aucune échéance dans les 30 prochains jours.</div>';
    view.onclick = (e) => { const t = e.target.closest('[data-veh]'); if (t) { e.preventDefault(); fiche(t.dataset.veh); } };
  }

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      me = (await api('GET', '/vehicules/me')).user;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      await show();
      refreshAlertBadge();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
