// Desktop page (shown inside the Hub): raw-material stock. Everybody looks, takes material and asks
// for some; the manager creates materials, receives, corrects and handles the requests.
(() => {
  const { esc, num, date, api, download, toast, uuid } = L;
  const view = document.getElementById('view');
  const tabsEl = document.getElementById('tabs');
  const root = document.getElementById('modal-root');
  const NEW = '__new';
  let me;
  let tab = 'stock';
  let badge = { demandes: 0, a_commander: 0 };
  let emplacements = [];
  let fournisseurs = [];
  const isManager = () => me.role === 'gestionnaire';
  const isBuyer = () => me.role === 'gestionnaire' || me.role === 'achat';   // Achat : traite les demandes et passe les commandes
  const fail = (e) => toast(e.message, 4500);
  const STATUT = { demandee: ['À traiter', 'warn'], validee: ['Validée', 'info'], commandee: ['Commandée', 'info'], recue: ['Reçue', 'ok'], refusee: ['Refusée', 'bad'], annulee: ['Annulée', 'off'] };
  const loadRefs = async () => { [emplacements, fournisseurs] = await Promise.all([api('GET', '/emplacements'), api('GET', '/fournisseurs')]); };
  const qte = (n, u) => `${num(n)}${u ? ' ' + esc(u) : ''}`;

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
  function askText(title, label, { required = true, okLabel = 'Valider' } = {}) {
    return new Promise((resolve) => {
      const { box, done } = layer(`<h2>${esc(title)}</h2><label class="f">${esc(label)}<input id="t"></label><p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">${esc(okLabel)}</button><button class="btn" id="no">Annuler</button></div>`);
      const t = box.querySelector('#t');
      t.focus();
      box.querySelector('#no').onclick = () => { done(); resolve(null); };
      const ok = () => { if (required && !t.value.trim()) { box.querySelector('#e').textContent = 'Ce champ est obligatoire.'; return; } done(); resolve(t.value.trim()); };
      box.querySelector('#ok').onclick = ok;
      t.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    });
  }

  // Create a place or a supplier without leaving the form.
  const empOptions = (sel, blank = '— choisir —') => `<option value="">${esc(blank)}</option>${emplacements.filter((e) => e.actif || e.id === sel).map((e) => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${esc(e.chemin)}</option>`).join('')}${isManager() ? `<option value="${NEW}">＋ Créer un emplacement…</option>` : ''}`;
  const fourOptions = (sel, blank = '— choisir —') => `<option value="">${esc(blank)}</option>${fournisseurs.filter((f) => f.actif || f.id === sel).map((f) => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(f.nom)}</option>`).join('')}${isBuyer() ? `<option value="${NEW}">＋ Créer un fournisseur…</option>` : ''}`;
  function quickCreate(kind) {
    return new Promise((resolve) => {
      const emp = kind === 'emplacement';
      const { box, done } = layer(emp
        ? `<h2>Nouvel emplacement</h2><label class="f">Nom *<input id="n" placeholder="ex. Rack barres, Allée 2"></label>
           <label class="f">Placé dans<select id="p"><option value="">— tout en haut —</option>${emplacements.map((e) => `<option value="${e.id}">${esc(e.chemin)}</option>`).join('')}</select></label>
           <p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">Créer</button><button class="btn" id="no">Annuler</button></div>`
        : `<h2>Nouveau fournisseur</h2><label class="f">Nom *<input id="n"></label>
           <div class="cols"><label class="f">Contact<input id="c"></label><label class="f">Téléphone<input id="t"></label></div>
           <div class="cols"><label class="f">Email<input id="m"></label><label class="f">Lien (site, page de commande)<input id="l" placeholder="https://…"></label></div>
           <p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">Créer</button><button class="btn" id="no">Annuler</button></div>`);
      const q = (s) => box.querySelector(s);
      q('#n').focus();
      q('#no').onclick = () => { done(); resolve(null); };
      q('#ok').onclick = async (ev) => {
        ev.target.disabled = true;
        try {
          const row = emp ? await api('POST', '/emplacements', { nom: q('#n').value, parent_id: q('#p').value || null })
            : await api('POST', '/fournisseurs', { nom: q('#n').value, contact: q('#c').value, tel: q('#t').value, email: q('#m').value, lien: q('#l').value });
          await loadRefs();
          done();
          resolve(row);
        } catch (e) { q('#e').textContent = e.message; ev.target.disabled = false; }
      };
    });
  }
  // Makes the "＋ Créer…" entry of a <select> work: create, refresh the list, select the new one.
  function attachCreate(sel, kind, blank) {
    let last = sel.value;
    sel.addEventListener('change', async () => {
      if (sel.value !== NEW) { last = sel.value; return; }
      sel.value = last;
      const row = await quickCreate(kind);
      if (!row) return;
      sel.innerHTML = kind === 'emplacement' ? empOptions(row.id, blank) : fourOptions(row.id, blank);
      sel.value = String(row.id);
      last = sel.value;
    });
  }

  // ── Tabs ───────────────────────────────────────────────
  function renderTabs() {
    const tabs = [['stock', 'Stock'], ['matieres', 'Matières'], ['demandes', 'Demandes'], ['fournisseurs', 'Fournisseurs'], ['retraits', 'Retraits']];
    tabsEl.innerHTML = tabs.map(([k, n]) => {
      const b = k === 'demandes' && isBuyer() ? badge.demandes : k === 'matieres' && isManager() ? badge.a_commander : 0;
      return `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${n}${b ? `<span class="badge ${k === 'demandes' ? 'warn' : 'bad'}">${b}</span>` : ''}</button>`;
    }).join('');
  }
  tabsEl.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; show(); } });
  // One refresh at a time, each on the tab chosen at that moment (a slow answer never overwrites a newer tab).
  let chain = Promise.resolve();
  function show() {
    renderTabs();
    chain = chain.then(async () => {
      renderTabs();
      view.onclick = null;
      try { await ({ stock, matieres, demandes, fournisseurs: fournisseursTab, retraits }[tab])(); } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
      refreshBadges();
    });
    return chain;
  }
  async function refreshBadges() {
    try {
      const r = await api('GET', '/matiere/resume');
      badge = { demandes: r.demandes_a_traiter, a_commander: r.a_commander };
      renderTabs();
    } catch { /* badges only */ }
  }

  // ── Stock : les morceaux ───────────────────────────────
  const selected = new Set();
  async function stock() {
    const pieces = await api('GET', '/matiere/pieces');
    const mgr = isManager();
    view.innerHTML = `<div class="toolbar">
        <input type="search" id="q" placeholder="Rechercher (matière, code, n° de coulée, emplacement)…">
        <label class="row small"><input type="checkbox" id="chutes"> Seulement les chutes</label>
        <span class="grow"></span>
        ${mgr ? '<button class="btn" id="lab" disabled>Étiquettes QR</button><button class="btn" id="exp">Export Excel</button><button class="btn primary" id="rec">Réceptionner de la matière</button>' : ''}
      </div><div class="panel" id="list"></div>`;
    const draw = () => {
      const q = view.querySelector('#q').value.toLowerCase();
      const onlyChutes = view.querySelector('#chutes').checked;
      const rows = pieces.filter((p) => (!onlyChutes || p.statut === 'chute') && (!q || `${p.code} ${p.matiere_nom} ${p.n_coulee || ''} ${p.emplacement || ''}`.toLowerCase().includes(q)));
      view.querySelector('#list').innerHTML = rows.length ? `<table><thead><tr>${mgr ? '<th style="width:30px"><input type="checkbox" id="all"></th>' : ''}<th>Morceau</th><th>Matière</th><th class="num">Reste</th><th>Emplacement</th><th>N° de coulée</th><th></th></tr></thead><tbody>
        ${rows.map((p) => `<tr class="click" data-p="${esc(p.code)}">${mgr ? `<td><input type="checkbox" class="sel" data-code="${esc(p.code)}" ${selected.has(p.code) ? 'checked' : ''}></td>` : ''}
          <td><b>${esc(p.code)}</b></td>
          <td>${esc(p.matiere_nom)}${p.statut === 'chute' ? ' <span class="badge warn">chute</span>' : ''}</td>
          <td class="num"><b>${qte(p.restante, p.unite)}</b><div class="muted small">sur ${num(p.initiale)}</div></td>
          <td class="small">${esc(p.emplacement || '')}</td><td class="small">${esc(p.n_coulee || '')}</td>
          <td style="text-align:right"><button class="btn small primary" data-take="${esc(p.code)}">Retirer</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">Aucun morceau en stock. Le gestionnaire réceptionne la matière avec « Réceptionner de la matière ».</div>';
    };
    draw();
    view.querySelector('#q').oninput = draw;
    view.querySelector('#chutes').onchange = draw;
    const refreshLab = () => { const b = view.querySelector('#lab'); if (b) { b.disabled = !selected.size; b.textContent = selected.size ? `Étiquettes QR (${selected.size})` : 'Étiquettes QR'; } };
    view.onclick = (e) => {
      const cb = e.target.closest('.sel');
      if (cb) { cb.checked ? selected.add(cb.dataset.code) : selected.delete(cb.dataset.code); refreshLab(); return; }
      if (e.target.id === 'all') { view.querySelectorAll('.sel').forEach((c) => { c.checked = e.target.checked; e.target.checked ? selected.add(c.dataset.code) : selected.delete(c.dataset.code); }); refreshLab(); return; }
      const take = e.target.closest('[data-take]');
      if (take) { retirer(pieces.find((p) => p.code === take.dataset.take)); return; }
      const tr = e.target.closest('tr[data-p]');
      if (tr) pieceFiche(tr.dataset.p);
    };
    view.querySelector('#rec')?.addEventListener('click', () => recevoirForm({}));
    view.querySelector('#exp')?.addEventListener('click', () => download('/matiere/export.xlsx', 'stock-matiere.xlsx').catch(fail));
    view.querySelector('#lab')?.addEventListener('click', () => labelsDialog([...selected]));
    refreshLab();
  }

  // Dernière affaire saisie par cette personne sur ce poste : pré-remplie dans les formulaires.
  function lastAffaire(v) {
    const k = `tq.affaire.${me.id}`;
    try { if (v === undefined) return localStorage.getItem(k) || ''; if (String(v).trim()) localStorage.setItem(k, String(v).trim()); } catch { /* stockage indisponible */ }
    return '';
  }

  // « J'ai pris 350 mm dans ce morceau pour l'affaire X »
  function retirer(p) {
    const m = openModal(`<h2>Retirer de la matière</h2>
      <p><b>${esc(p.code)}</b> · ${esc(p.matiere_nom)}<br><span class="muted">Il reste ${qte(p.restante, p.unite)}${p.emplacement ? ' · ' + esc(p.emplacement) : ''}</span></p>
      <label class="f">Quantité retirée (${esc(p.unite)}) *<input id="q" inputmode="decimal" autocomplete="off" autofocus></label>
      <label class="f">N° d’affaire / pour quoi (facultatif)<input id="a" autocomplete="off" value="${esc(lastAffaire())}"></label>
      <label class="f">Commentaire (facultatif)<input id="c" autocomplete="off"></label>
      <p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="ok">Valider le retrait</button><button class="btn" id="all">Tout prendre (${qte(p.restante, p.unite)})</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    m.querySelector('#q').focus();
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#all').onclick = () => { m.querySelector('#q').value = String(p.restante).replace('.', ','); };
    const clientId = uuid();
    m.querySelector('#ok').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        const r = await api('POST', `/matiere/pieces/${p.code}/prelevement`, { quantite: m.querySelector('#q').value, affaire: m.querySelector('#a').value, commentaire: m.querySelector('#c').value, client_id: clientId });
        lastAffaire(m.querySelector('#a').value);
        closeModal();
        const left = r.piece;
        toast(left.statut === 'epuise' ? `${p.code} : épuisé` : `Retrait enregistré · il reste ${num(left.restante)} ${left.unite}${left.statut === 'chute' ? ' (chute)' : ''}`, 5000);
        show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  async function pieceFiche(code) {
    let d;
    try { d = await api('GET', `/matiere/pieces/${code}`); } catch (e) { fail(e); return; }
    const p = d.piece;
    const mgr = isManager();
    const TYPE = { reception: 'Entrée', prelevement: 'Retrait', correction: 'Correction', rebut: 'Rebut' };
    const m = openModal(`<h2>${esc(p.code)} · ${esc(p.matiere_nom)} ${p.statut === 'chute' ? '<span class="badge warn">chute</span>' : p.statut === 'epuise' ? '<span class="badge off">épuisé</span>' : ''}</h2>
      <div class="cols"><div><div class="muted small">Il reste</div><b style="font-size:22px">${qte(p.restante, p.unite)}</b> <span class="muted small">sur ${num(p.initiale)}</span></div>
        <div><div class="muted small">Emplacement</div><b>${esc(p.emplacement || '—')}</b></div></div>
      <p class="small" style="margin-top:8px">${[p.nuance && 'Nuance ' + esc(p.nuance), p.forme && esc(p.forme), p.dimensions && esc(p.dimensions), p.n_coulee && 'Coulée ' + esc(p.n_coulee), p.certificat && 'Certificat ' + esc(p.certificat), p.fournisseur && 'Fournisseur ' + esc(p.fournisseur)].filter(Boolean).join(' · ')}</p>
      ${p.notes ? `<p class="small muted">${esc(p.notes)}</p>` : ''}
      <div class="sect"><h3>Mouvements</h3><table><tbody>${d.mouvements.map((x) => `<tr><td class="small">${esc(date(x.created_at))}</td><td class="small">${esc(x.user_nom)}${x.source === 'telephone' ? ' 📱' : ''}</td><td class="small"><b>${TYPE[x.type]}</b></td><td class="num"><b>${x.delta > 0 ? '+' : ''}${num(x.delta)}</b> <span class="muted small">→ ${num(x.restant_apres)}</span></td><td class="small">${esc([x.affaire, x.commentaire].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table></div>
      <div class="row" style="margin-top:12px">
        ${p.statut !== 'epuise' ? '<button class="btn primary" id="take">Retirer</button>' : ''}
        ${mgr && p.statut !== 'epuise' ? '<button class="btn" id="fix">Corriger le reste</button><button class="btn" id="scrap">Mettre au rebut</button>' : ''}
        ${mgr ? '<button class="btn" id="edit">Modifier</button><button class="btn" id="lab">Étiquette</button>' : ''}
        <button class="btn" id="no">Fermer</button></div>`);
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#take')?.addEventListener('click', () => retirer(p));
    m.querySelector('#lab')?.addEventListener('click', () => labelsDialog([p.code]));
    m.querySelector('#edit')?.addEventListener('click', () => pieceEdit(p));
    m.querySelector('#fix')?.addEventListener('click', async () => {
      const v = await askText('Corriger le reste', `Longueur réellement restante (${p.unite}), mesurée`, { okLabel: 'Suivant' });
      if (v === null) return;
      const why = await askText('Pourquoi ?', 'Raison de la correction (mesure, erreur de saisie…)', { okLabel: 'Corriger' });
      if (why === null) return;
      try { await api('POST', `/matiere/pieces/${p.code}/correction`, { restant: v, commentaire: why }); toast('Reste corrigé'); closeModal(); show(); } catch (e) { fail(e); }
    });
    m.querySelector('#scrap')?.addEventListener('click', async () => {
      if (!(await confirmBox('Mettre au rebut', `${p.code} · ${p.matiere_nom} : il ne sera plus compté dans le stock.`, 'Mettre au rebut'))) return;
      try { await api('POST', `/matiere/pieces/${p.code}/rebut`, {}); toast('Mis au rebut'); closeModal(); show(); } catch (e) { fail(e); }
    });
  }

  function pieceEdit(p) {
    const m = openModal(`<h2>Modifier ${esc(p.code)}</h2>
      <label class="f">Emplacement<select id="emp">${empOptions(p.emplacement_id)}</select></label>
      <div class="cols"><label class="f">N° de coulée<input id="cou" value="${esc(p.n_coulee || '')}"></label><label class="f">Certificat<input id="cer" value="${esc(p.certificat || '')}"></label></div>
      <label class="f">Fournisseur<select id="four">${fourOptions(p.fournisseur_id)}</select></label>
      <label class="f">Remarque<input id="not" value="${esc(p.notes || '')}"></label>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    attachCreate(m.querySelector('#emp'), 'emplacement');
    attachCreate(m.querySelector('#four'), 'fournisseur');
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ok').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        await api('PATCH', `/matiere/pieces/${p.code}`, { emplacement_id: m.querySelector('#emp').value || null, fournisseur_id: m.querySelector('#four').value || null, n_coulee: m.querySelector('#cou').value, certificat: m.querySelector('#cer').value, notes: m.querySelector('#not').value, version: p.version });
        toast('Morceau modifié'); closeModal(); show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // Réception : les morceaux arrivés (avec emplacement, n° de coulée…), éventuellement pour solder une demande.
  async function recevoirForm({ matiere_id, demande }) {
    const list = await api('GET', '/matiere/matieres');
    const dm = demande ? list.find((x) => x.id === demande.matiere_id) : null;
    const selId = matiere_id || demande?.matiere_id || '';
    const lotRow = (q = '', n = 1, c = '') => `<div class="cols lot" style="grid-template-columns:1fr 90px 1fr auto;align-items:end"><label class="f">Quantité d’un morceau<input class="lq" inputmode="decimal" value="${esc(q)}"></label><label class="f">Nombre<input class="ln" type="number" min="1" max="100" value="${n}"></label><label class="f">N° de coulée<input class="lc" value="${esc(c)}"></label><button class="btn small" type="button" data-del title="Retirer cette ligne">✕</button></div>`;
    const m = openModal(`<h2>${demande ? `Réception de la demande ${esc(demande.code)}` : 'Réceptionner de la matière'}</h2>
      ${demande ? `<p class="muted">${esc(demande.libelle)} · ${qte(demande.qte, demande.unite)} demandés</p>` : ''}
      <label class="f">Matière *<select id="mat"><option value="">— choisir dans la liste —</option>${list.map((x) => `<option value="${x.id}" data-u="${esc(x.unite)}" ${x.id === Number(selId) ? 'selected' : ''}>${esc(x.nom)}</option>`).join('')}<option value="${NEW}">＋ Créer une matière…</option></select></label>
      <div id="lots">${lotRow()}</div>
      <p><button class="btn small" id="addlot" type="button">＋ Autre longueur</button> <span class="muted small" id="unit"></span></p>
      <div class="cols"><label class="f">Emplacement<select id="emp">${empOptions(null)}</select></label><label class="f">Fournisseur<select id="four">${fourOptions(demande?.fournisseur_id || null)}</select></label></div>
      <div class="cols"><label class="f">Certificat / n° de lot<input id="cer"></label><label class="f">Remarque<input id="com"></label></div>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer l’entrée en stock</button><button class="btn" id="no">Annuler</button></div>`);
    const mat = m.querySelector('#mat');
    const unit = () => { m.querySelector('#unit').textContent = mat.selectedOptions[0]?.dataset.u ? `Unité : ${mat.selectedOptions[0].dataset.u}` : ''; };
    unit();
    let last = mat.value;
    mat.onchange = async () => {
      if (mat.value !== NEW) { last = mat.value; unit(); return; }
      mat.value = last;
      const created = await matiereForm(null, { returnRow: true });
      if (!created) return;
      mat.insertAdjacentHTML('beforeend', `<option value="${created.id}" data-u="${esc(created.unite)}">${esc(created.nom)}</option>`);
      mat.value = String(created.id); last = mat.value; unit();
    };
    attachCreate(m.querySelector('#emp'), 'emplacement');
    attachCreate(m.querySelector('#four'), 'fournisseur');
    m.querySelector('#addlot').onclick = () => m.querySelector('#lots').insertAdjacentHTML('beforeend', lotRow());
    m.querySelector('#lots').onclick = (e) => { if (e.target.dataset.del !== undefined && m.querySelectorAll('.lot').length > 1) e.target.closest('.lot').remove(); };
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ok').onclick = async (ev) => {
      const pieces = [...m.querySelectorAll('.lot')].map((r) => ({ quantite: r.querySelector('.lq').value, nombre: r.querySelector('.ln').value, n_coulee: r.querySelector('.lc').value }))
        .map((x) => ({ ...x, emplacement_id: m.querySelector('#emp').value || null, fournisseur_id: m.querySelector('#four').value || null, certificat: m.querySelector('#cer').value, commentaire: m.querySelector('#com').value }));
      if (!mat.value) { m.querySelector('#err').textContent = 'Choisissez la matière.'; return; }
      ev.target.disabled = true;
      try {
        let made;
        if (demande) made = (await api('POST', `/matiere/demandes/${demande.id}/recevoir`, { matiere_id: Number(mat.value), pieces })).pieces;
        else {
          made = [];
          for (const lot of pieces) made.push(...(await api('POST', '/matiere/pieces', { ...lot, matiere_id: Number(mat.value) })).map((x) => x.code));
        }
        closeModal();
        toast(`${made.length} morceau(x) en stock : ${made.slice(0, 4).join(', ')}${made.length > 4 ? '…' : ''}`, 6000);
        if (made.length && await confirmBox('Étiquettes', 'Imprimer les étiquettes QR de ces morceaux maintenant ?', 'Oui, imprimer')) labelsDialog(made);
        show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  async function labelsDialog(codes) {
    const formats = await api('GET', '/etiquettes/formats').catch(() => []);
    const m = openModal(`<h2>Étiquettes QR des morceaux</h2><p class="muted">${codes.length} morceau(x). À coller sur la barre ou la tôle : en la scannant au téléphone, on déclare ce qu’on retire.</p>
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
      try { await download('/etiquettes.pdf?' + q, 'etiquettes-matiere.pdf'); toast('PDF téléchargé : imprimez-le à 100 %.', 5000); } catch (e) { m.querySelector('#err').textContent = e.message; }
    };
  }

  // ── Matières : le catalogue ────────────────────────────
  async function matieres() {
    const list = await api('GET', '/matiere/matieres');
    const mgr = isManager();
    view.innerHTML = `<div class="toolbar"><input type="search" id="q" placeholder="Rechercher une matière…"><span class="grow"></span>
        <button class="btn" id="ask">Demander de la matière</button>${mgr ? '<button class="btn primary" id="new">Nouvelle matière</button>' : ''}</div><div class="panel" id="list"></div>`;
    const draw = () => {
      const q = view.querySelector('#q').value.toLowerCase();
      const rows = list.filter((x) => !q || `${x.nom} ${x.nuance || ''} ${x.forme || ''} ${x.dimensions || ''} ${x.fournisseurs.map((f) => f.nom).join(' ')}`.toLowerCase().includes(q));
      view.querySelector('#list').innerHTML = rows.length ? `<table><thead><tr><th>Matière</th><th>Forme · dimensions</th><th class="num">En stock</th><th>Morceaux</th><th>Fournisseurs</th><th></th></tr></thead><tbody>
        ${rows.map((x) => `<tr class="click" data-m="${x.id}"><td><b>${esc(x.nom)}</b>${x.nuance ? `<div class="muted small">${esc(x.nuance)}</div>` : ''}</td><td class="small">${esc([x.forme, x.dimensions].filter(Boolean).join(' · '))}</td>
          <td class="num"><b>${qte(x.total, x.unite)}</b>${x.a_commander ? '<div><span class="badge bad">à commander</span></div>' : ''}</td>
          <td class="small">${x.nb_pieces}${x.nb_chutes ? ` <span class="badge warn">${x.nb_chutes} chute(s)</span>` : ''}${x.nb_demandes ? `<div><span class="badge info">${x.nb_demandes} demande(s)</span></div>` : ''}</td>
          <td class="small">${x.fournisseurs.map((f) => esc(f.nom)).join(', ') || '<span class="muted">—</span>'}</td>
          <td style="text-align:right"><button class="btn small" data-ask="${x.id}">Demander</button></td></tr>`).join('')}</tbody></table>`
        : `<div class="empty">Aucune matière dans la liste.${mgr ? ' Créez la première avec « Nouvelle matière » : elle restera dans la liste pour la suite.' : ''}</div>`;
    };
    draw();
    view.querySelector('#q').oninput = draw;
    view.querySelector('#new')?.addEventListener('click', () => matiereForm(null));
    view.querySelector('#ask').onclick = () => demandeForm({});
    view.onclick = (e) => {
      const a = e.target.closest('[data-ask]');
      if (a) { demandeForm({ matiere_id: Number(a.dataset.ask) }); return; }
      const tr = e.target.closest('tr[data-m]');
      if (tr) matiereFiche(Number(tr.dataset.m));
    };
  }

  async function matiereFiche(id) {
    let d;
    try { d = await api('GET', `/matiere/matieres/${id}`); } catch (e) { fail(e); return; }
    const x = d.matiere;
    const mgr = isManager();
    const m = openModal(`<h2>${esc(x.nom)} ${x.a_commander ? '<span class="badge bad">à commander</span>' : ''}</h2>
      <p class="small">${[x.nuance && 'Nuance ' + esc(x.nuance), x.forme && esc(x.forme), x.dimensions && esc(x.dimensions)].filter(Boolean).join(' · ')}</p>
      <div class="cols"><div><div class="muted small">En stock</div><b style="font-size:22px">${qte(x.total, x.unite)}</b> <span class="muted small">dans ${x.nb_pieces} morceau(x)</span></div>
        <div><div class="muted small">Seuil d’alerte · chute sous</div><b>${x.stock_mini > 0 ? qte(Number(x.stock_mini), x.unite) : '—'}</b> · <b>${Number(x.longueur_mini) > 0 ? qte(Number(x.longueur_mini), x.unite) : '—'}</b></div></div>
      ${x.notes ? `<p class="small muted">${esc(x.notes)}</p>` : ''}
      <div class="sect"><h3>Fournisseurs de cette matière</h3>${x.fournisseurs.length ? `<table><tbody>${x.fournisseurs.map((f) => `<tr><td><b>${esc(f.nom)}</b></td><td class="small">${esc([f.contact, f.tel, f.email].filter(Boolean).join(' · '))}</td><td class="small">${f.reference ? 'Réf. ' + esc(f.reference) : ''}</td><td class="small">${f.delai_jours != null ? f.delai_jours + ' j' : ''}</td>${mgr ? `<td class="num small">${f.prix != null ? num(Number(f.prix)) + ' €' : ''}</td>` : ''}<td class="small">${f.lien ? `<a href="${esc(f.lien)}" target="_blank" rel="noopener">site</a>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Aucun fournisseur renseigné.</p>'}</div>
      <div class="sect"><h3>Morceaux en stock</h3>${d.pieces.length ? `<table><tbody>${d.pieces.map((p) => `<tr class="click" data-p="${esc(p.code)}"><td><b>${esc(p.code)}</b></td><td class="num"><b>${qte(p.restante, p.unite)}</b>${p.statut === 'chute' ? ' <span class="badge warn">chute</span>' : ''}</td><td class="small">${esc(p.emplacement || '')}</td><td class="small">${esc(p.n_coulee || '')}</td><td style="text-align:right"><button class="btn small primary" data-take="${esc(p.code)}">Retirer</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Plus rien en stock.</p>'}</div>
      ${mgr && d.historique.length ? `<div class="sect"><h3>Modifications de la fiche</h3><table><tbody>${d.historique.slice(0, 8).map((h) => `<tr><td class="small">${esc(date(h.created_at))}</td><td class="small">${esc(h.user_nom || '')}</td><td class="small">${h.action === 'creation' ? 'Fiche créée' : Object.entries(h.changements).map(([k, c]) => `${esc(k)} : ${esc(c.de ?? '—')} → ${esc(c.vers ?? '—')}`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <div class="row" style="margin-top:12px"><button class="btn primary" id="ask">Demander</button>${mgr ? '<button class="btn" id="rec">Réceptionner</button><button class="btn" id="edit">Modifier</button>' : ''}<button class="btn" id="no">Fermer</button></div>`);
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ask').onclick = () => demandeForm({ matiere_id: x.id });
    m.querySelector('#rec')?.addEventListener('click', () => recevoirForm({ matiere_id: x.id }));
    m.querySelector('#edit')?.addEventListener('click', () => matiereForm(x));
    m.onclick = (e) => {
      const take = e.target.closest('[data-take]');
      if (take) { retirer(d.pieces.find((p) => p.code === take.dataset.take)); return; }
      const tr = e.target.closest('tr[data-p]');
      if (tr) pieceFiche(tr.dataset.p);
    };
  }

  // Create or edit a material (the list grows with every addition). returnRow: resolve with the created row.
  function matiereForm(x, { returnRow = false } = {}) {
    return new Promise((resolve) => {
      const formes = ['Barre ronde', 'Barre carrée', 'Barre hexagonale', 'Plat', 'Tube rond', 'Tube carré / rectangulaire', 'Tôle', 'Cornière', 'Profilé (IPE, HEA, UPN…)', 'Plaque'];
      const supRow = (f = {}) => `<div class="cols sup" style="grid-template-columns:1.4fr 1fr 70px 80px auto;align-items:end"><label class="f">Fournisseur<select class="sf">${fourOptions(f.fournisseur_id)}</select></label><label class="f">Référence chez lui<input class="sr" value="${esc(f.reference || '')}"></label><label class="f">Délai (j)<input class="sd" type="number" min="0" value="${f.delai_jours ?? ''}"></label><label class="f">Prix €<input class="sp" inputmode="decimal" value="${f.prix ?? ''}"></label><button class="btn small" type="button" data-del title="Retirer ce fournisseur">✕</button></div>`;
      const html = `<h2>${x ? 'Modifier la matière' : 'Nouvelle matière'}</h2>
        <datalist id="formes">${formes.map((f) => `<option value="${esc(f)}">`).join('')}</datalist>
        <div class="cols"><label class="f">Nuance / qualité<input id="nu" value="${esc(x?.nuance || '')}" placeholder="ex. Inox 304L, S355, 2017A"></label><label class="f">Forme<input id="fo" list="formes" value="${esc(x?.forme || '')}" placeholder="ex. Barre ronde"></label></div>
        <div class="cols"><label class="f">Dimensions<input id="di" value="${esc(x?.dimensions || '')}" placeholder="ex. Ø30, 40x10, ép. 5"></label><label class="f">Unité suivie<input id="un" list="unites" value="${esc(x?.unite || 'mm')}"><datalist id="unites"><option value="mm"><option value="m"><option value="kg"><option value="pièce"><option value="m²"></datalist></label></div>
        <label class="f">Désignation complète (le nom dans la liste) *<input id="no" value="${esc(x?.nom || '')}" placeholder="laisser vide pour la composer avec les champs ci-dessus"></label>
        <div class="cols"><label class="f">Considérer comme chute sous<input id="lm" inputmode="decimal" value="${x ? Number(x.longueur_mini) || '' : ''}" placeholder="ex. 200"></label><label class="f">Alerte « à commander » sous (total)<input id="sm" inputmode="decimal" value="${x ? Number(x.stock_mini) || '' : ''}" placeholder="ex. 3000"></label></div>
        <label class="f">Remarque<input id="nt" value="${esc(x?.notes || '')}"></label>
        <div class="sect"><h3>Fournisseurs de cette matière</h3><div id="sups">${(x?.fournisseurs || []).map(supRow).join('') || supRow()}</div><button class="btn small" id="addsup" type="button">＋ Autre fournisseur</button></div>
        <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">${x ? 'Enregistrer' : 'Créer la matière'}</button><button class="btn" id="cancel">Annuler</button></div>`;
      // Opened from the receiving form: stack on top of it instead of replacing it.
      const host = returnRow ? layer(html) : null;
      const m = host ? host.box : openModal(html);
      const close = host ? host.done : closeModal;
      const wire = (scope) => scope.querySelectorAll('.sf').forEach((s) => attachCreate(s, 'fournisseur'));
      wire(m);
      m.querySelector('#addsup').onclick = () => { m.querySelector('#sups').insertAdjacentHTML('beforeend', supRow()); wire(m.querySelector('#sups').lastElementChild); };
      m.querySelector('#sups').onclick = (e) => { if (e.target.dataset.del !== undefined) { const rows = m.querySelectorAll('.sup'); if (rows.length > 1) e.target.closest('.sup').remove(); else e.target.closest('.sup').querySelector('.sf').value = ''; } };
      m.querySelector('#cancel').onclick = () => { close(); resolve(null); };
      m.querySelector('#ok').onclick = async (ev) => {
        const v = (s) => m.querySelector(s).value;
        const composed = [v('#fo'), v('#nu'), v('#di')].map((s) => s.trim()).filter(Boolean).join(' ');
        const body = { nom: v('#no').trim() || composed, nuance: v('#nu'), forme: v('#fo'), dimensions: v('#di'), unite: v('#un'), longueur_mini: v('#lm'), stock_mini: v('#sm'), notes: v('#nt'),
          fournisseurs: [...m.querySelectorAll('.sup')].filter((r) => r.querySelector('.sf').value && r.querySelector('.sf').value !== NEW).map((r) => ({ fournisseur_id: Number(r.querySelector('.sf').value), reference: r.querySelector('.sr').value, delai_jours: r.querySelector('.sd').value, prix: r.querySelector('.sp').value })) };
        if (x) body.version = x.version;
        ev.target.disabled = true;
        try {
          const row = x ? await api('PATCH', `/matiere/matieres/${x.id}`, body) : await api('POST', '/matiere/matieres', body);
          toast(x ? 'Matière modifiée' : `Matière « ${row.nom} » ajoutée à la liste`);
          close(); resolve(row);
          if (!returnRow) show();
        } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
      };
    });
  }

  // ── Demandes ───────────────────────────────────────────
  async function demandes() {
    const rows = await api('GET', '/matiere/demandes');
    const mgr = isBuyer();
    view.innerHTML = `<div class="toolbar"><label class="row small"><input type="checkbox" id="open" checked> Seulement les demandes en cours</label><span class="grow"></span>
        <button class="btn primary" id="new">Demander de la matière</button></div><div class="panel" id="list"></div>`;
    const draw = () => {
      const open = view.querySelector('#open').checked;
      const list = rows.filter((d) => !open || ['demandee', 'validee', 'commandee'].includes(d.statut));
      view.querySelector('#list').innerHTML = list.length ? `<table><thead><tr><th>Demande</th>${mgr ? '<th>Demandeur</th>' : ''}<th>Matière</th><th class="num">Quantité</th><th>Affaire</th><th>État</th><th></th></tr></thead><tbody>
        ${list.map((d) => `<tr data-d="${d.id}"><td class="small"><b>${esc(d.code)}</b><div class="muted">${esc(date(d.created_at))}</div></td>${mgr ? `<td class="small">${esc(d.demandeur_nom)}</td>` : ''}
          <td>${esc(d.libelle)}${d.urgence === 'urgente' ? ' <span class="badge bad">urgent</span>' : ''}${d.commentaire ? `<div class="muted small">${esc(d.commentaire)}</div>` : ''}${d.reponse ? `<div class="small" style="color:var(--info)">↳ ${esc(d.reponse)}</div>` : ''}</td>
          <td class="num">${qte(d.qte, d.unite)}</td><td class="small">${esc(d.affaire || '')}</td>
          <td><span class="badge ${STATUT[d.statut][1]}">${STATUT[d.statut][0]}</span>${d.fournisseur ? `<div class="muted small">${esc(d.fournisseur)}${d.reference ? ' · réf. ' + esc(d.reference) : ''}</div>` : ''}${d.date_attendue && ['commandee', 'validee'].includes(d.statut) ? `<div class="small" style="color:var(--info)">🚚 livraison prévue le ${esc(new Date(d.date_attendue + 'T12:00:00').toLocaleDateString('fr-FR'))}</div>` : ''}${d.traite_par_nom && d.statut !== 'demandee' ? `<div class="muted small">par ${esc(d.traite_par_nom)}</div>` : ''}</td>
          <td style="text-align:right;white-space:nowrap">${actionsFor(d, mgr)}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">Aucune demande.</div>';
    };
    const actionsFor = (d, mgr) => {
      const openS = ['demandee', 'validee', 'commandee'].includes(d.statut);
      if (!openS) return '';
      const b = [];
      if (mgr && d.statut === 'demandee') b.push(`<button class="btn small" data-act="valider" data-id="${d.id}">Valider</button>`);
      if (mgr && d.statut !== 'commandee') b.push(`<button class="btn small" data-act="commander" data-id="${d.id}">Commandée</button>`);
      if (mgr) b.push(`<button class="btn small" data-act="mail" data-id="${d.id}" title="Écrire au fournisseur">✉</button>`);
      if (mgr) b.push(`<button class="btn small primary" data-act="recevoir" data-id="${d.id}">Réceptionner</button><button class="btn small" data-act="refuser" data-id="${d.id}">Refuser</button>`);
      if (!mgr || d.demandeur_id === me.id) if (!(d.statut === 'commandee' && !mgr)) b.push(`<button class="btn small" data-act="annuler" data-id="${d.id}">Annuler</button>`);
      return b.join(' ');
    };
    draw();
    view.querySelector('#open').onchange = draw;
    view.querySelector('#new').onclick = () => demandeForm({});
    view.onclick = async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const d = rows.find((x) => x.id === Number(b.dataset.id));
      try {
        if (b.dataset.act === 'recevoir') return recevoirForm({ demande: d });
        if (b.dataset.act === 'mail') return mailForm(d);
        if (b.dataset.act === 'valider') await api('POST', `/matiere/demandes/${d.id}/traiter`, { action: 'valider', version: d.version });
        if (b.dataset.act === 'commander') {
          const m = openModal(`<h2>Confirmer la commande</h2><p class="muted">${esc(d.libelle)} · ${qte(d.qte, d.unite)}</p><label class="f">Chez quel fournisseur ?<select id="four">${fourOptions(d.fournisseur_id)}</select></label><div class="cols"><label class="f">Livraison prévue le<input type="date" id="dl" value="${esc(d.date_attendue || '')}"></label><label class="f">N° de commande chez le fournisseur<input id="rf" value="${esc(d.reference || '')}"></label></div><label class="f">Remarque pour le demandeur<input id="rep"></label><p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Valider</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
          attachCreate(m.querySelector('#four'), 'fournisseur');
          m.querySelector('#no').onclick = closeModal;
          m.querySelector('#ok').onclick = async () => {
            try { await api('POST', `/matiere/demandes/${d.id}/traiter`, { action: 'commander', fournisseur_id: m.querySelector('#four').value || null, reponse: m.querySelector('#rep').value, date_attendue: m.querySelector('#dl').value || null, reference: m.querySelector('#rf').value || null, version: d.version }); closeModal(); toast('Demande marquée commandée'); show(); } catch (er) { m.querySelector('#err').textContent = er.message; }
          };
          return;
        }
        if (b.dataset.act === 'refuser') {
          const why = await askText('Refuser la demande', 'Raison du refus (le demandeur la verra)', { okLabel: 'Refuser' });
          if (why === null) return;
          await api('POST', `/matiere/demandes/${d.id}/traiter`, { action: 'refuser', reponse: why, version: d.version });
        }
        if (b.dataset.act === 'annuler') {
          if (!(await confirmBox('Annuler la demande', `${d.code} · ${d.libelle}`, 'Annuler la demande'))) return;
          await api('POST', `/matiere/demandes/${d.id}/annuler`, {});
        }
        show();
      } catch (er) { fail(er); }
    };
  }

  // Mail to the supplier for a request: pick the supplier, the message is prepared (reference from the catalogue).
  async function mailForm(d) {
    let sups = [];
    if (d.matiere_id) { try { sups = (await api('GET', `/matiere/matieres/${d.matiere_id}`)).matiere.fournisseurs || []; } catch { /* catalogue unreachable: plain list */ } }
    const first = d.fournisseur_id || sups[0]?.fournisseur_id || null;
    const m = openModal(`<h2>Mail au fournisseur</h2><p class="muted">${esc(d.libelle)} · ${qte(d.qte, d.unite)}</p>
      <label class="f">Fournisseur<select id="four">${fourOptions(first)}</select></label><p class="small muted" id="to"></p>
      <div class="row"><button class="btn primary" id="ok">Ouvrir le mail</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    const sel = m.querySelector('#four');
    const cur = () => fournisseurs.find((f) => String(f.id) === sel.value);
    const showTo = () => { m.querySelector('#to').textContent = cur() ? (cur().email ? 'À : ' + cur().email : 'Ce fournisseur n’a pas d’adresse mail (renseignez-la dans l’onglet Fournisseurs).') : ''; };
    sel.onchange = showTo; showTo();
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ok').onclick = () => {
      const f = cur();
      if (!f) { m.querySelector('#to').textContent = 'Choisissez un fournisseur.'; return; }
      const ref = sups.find((s) => s.fournisseur_id === f.id)?.reference;
      const body = ['Bonjour,', '', 'Nous souhaitons commander :', '',
        `- ${d.libelle}${ref ? ` (votre réf. ${ref})` : ''} : ${qte(d.qte, d.unite)}`, '',
        d.affaire ? `Affaire : ${d.affaire}` : '', d.urgence === 'urgente' ? 'Commande URGENTE.' : '', d.commentaire ? `Précisions : ${d.commentaire}` : '',
        'Merci de nous confirmer la disponibilité, le prix et le délai de livraison.', '', 'Cordialement,', me.nom || '', 'Tacquet'].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
      L.mailto(f.email || '', `Demande de prix / commande - ${d.libelle}`, body);
      closeModal();
    };
  }

  async function demandeForm({ matiere_id }) {
    const list = await api('GET', '/matiere/matieres');
    const m = openModal(`<h2>Demander de la matière</h2><p class="muted">Le gestionnaire reçoit votre demande, la valide et la commande. Vous suivez où elle en est dans l’onglet « Demandes ».</p>
      <label class="f">Matière *<select id="mat"><option value="">— choisir dans la liste —</option>${list.map((x) => `<option value="${x.id}" data-u="${esc(x.unite)}" ${x.id === matiere_id ? 'selected' : ''}>${esc(x.nom)}</option>`).join('')}<option value="${NEW}">Autre (pas dans la liste) : je la décris</option></select></label>
      <label class="f" id="lib-box" hidden>Description de la matière *<input id="lib" placeholder="ex. Laiton CuZn39 plat 40x10"></label>
      <div class="cols"><label class="f">Quantité *<input id="q" inputmode="decimal" autocomplete="off"></label><label class="f">En quelle unité<input id="u" placeholder="ex. barre, m, kg, mm" value="${esc(list.find((x) => x.id === matiere_id)?.unite || '')}"></label></div>
      <div class="cols"><label class="f">N° d’affaire (facultatif)<input id="a" value="${esc(lastAffaire())}"></label><label class="f">Urgence<select id="urg"><option value="normale">Normale</option><option value="urgente">Urgente</option></select></label></div>
      <label class="f">Commentaire (longueur, certificat exigé…)<input id="c"></label>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Envoyer la demande</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    const mat = m.querySelector('#mat');
    mat.onchange = () => {
      m.querySelector('#lib-box').hidden = mat.value !== NEW;
      const u = mat.selectedOptions[0]?.dataset.u;
      if (u && !m.querySelector('#u').value) m.querySelector('#u').value = u;
    };
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ok').onclick = async (ev) => {
      const free = mat.value === NEW;
      if (!mat.value) { m.querySelector('#err').textContent = 'Choisissez une matière, ou « Autre » pour la décrire.'; return; }
      ev.target.disabled = true;
      try {
        await api('POST', '/matiere/demandes', { matiere_id: free ? null : Number(mat.value), libelle: free ? m.querySelector('#lib').value : undefined, quantite: m.querySelector('#q').value, unite: m.querySelector('#u').value, affaire: m.querySelector('#a').value, urgence: m.querySelector('#urg').value, commentaire: m.querySelector('#c').value });
        lastAffaire(m.querySelector('#a').value);
        closeModal(); toast('Demande envoyée au gestionnaire');
        tab = 'demandes'; show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Fournisseurs ───────────────────────────────────────
  async function fournisseursTab() {
    await loadRefs();
    const mats = await api('GET', '/matiere/matieres');
    const mgr = isManager();
    const by = new Map();
    for (const x of mats) for (const f of x.fournisseurs) (by.get(f.fournisseur_id) || by.set(f.fournisseur_id, []).get(f.fournisseur_id)).push(x.nom);
    view.innerHTML = `<div class="toolbar"><input type="search" id="q" placeholder="Rechercher un fournisseur ou une matière fournie…"><span class="grow"></span>${mgr ? '<button class="btn primary" id="new">Nouveau fournisseur</button>' : ''}</div><div class="panel" id="list"></div>`;
    const draw = () => {
      const q = view.querySelector('#q').value.toLowerCase();
      const rows = fournisseurs.filter((f) => f.actif && (!q || `${f.nom} ${f.contact || ''} ${(by.get(f.id) || []).join(' ')}`.toLowerCase().includes(q)));
      view.querySelector('#list').innerHTML = rows.length ? `<table><thead><tr><th>Fournisseur</th><th>Contact</th><th>Matières qu’il fournit</th><th></th></tr></thead><tbody>
        ${rows.map((f) => `<tr class="click" data-f="${f.id}"><td><b>${esc(f.nom)}</b></td><td class="small">${esc([f.contact, f.tel, f.email].filter(Boolean).join(' · '))}${f.lien ? `<div><a href="${esc(f.lien)}" target="_blank" rel="noopener">${esc(f.lien.replace(/^https?:\/\//, ''))}</a></div>` : ''}</td><td class="small">${(by.get(f.id) || []).map(esc).join('<br>') || '<span class="muted">—</span>'}</td><td></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucun fournisseur.</div>';
    };
    draw();
    view.querySelector('#q').oninput = draw;
    view.querySelector('#new')?.addEventListener('click', async () => { if (await quickCreate('fournisseur')) show(); });
    view.onclick = (e) => {
      const tr = e.target.closest('tr[data-f]');
      if (tr && mgr) fournisseurForm(fournisseurs.find((f) => f.id === Number(tr.dataset.f)));
    };
  }
  function fournisseurForm(f) {
    const m = openModal(`<h2>${esc(f.nom)}</h2>
      <label class="f">Nom<input id="n" value="${esc(f.nom)}"></label>
      <div class="cols"><label class="f">Contact<input id="c" value="${esc(f.contact || '')}"></label><label class="f">Téléphone<input id="t" value="${esc(f.tel || '')}"></label></div>
      <div class="cols"><label class="f">Email<input id="m" value="${esc(f.email || '')}"></label><label class="f">Lien<input id="l" value="${esc(f.lien || '')}"></label></div>
      <label class="f">Remarque<input id="no" value="${esc(f.notes || '')}"></label>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="cancel">Annuler</button></div>`, { narrow: true });
    m.querySelector('#cancel').onclick = closeModal;
    m.querySelector('#ok').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        await api('PATCH', `/fournisseurs/${f.id}`, { nom: m.querySelector('#n').value, contact: m.querySelector('#c').value, tel: m.querySelector('#t').value, email: m.querySelector('#m').value, lien: m.querySelector('#l').value, notes: m.querySelector('#no').value, version: f.version });
        toast('Fournisseur modifié'); closeModal(); show();
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Retraits : qui a pris quoi ─────────────────────────
  async function retraits() {
    const rows = await api('GET', '/matiere/mouvements?limit=300');
    const TYPE = { reception: ['Entrée', 'ok'], prelevement: ['Retrait', 'info'], correction: ['Correction', 'warn'], rebut: ['Rebut', 'bad'] };
    view.innerHTML = `<div class="panel">${rows.length ? `<table><thead><tr><th>Date</th><th>Qui</th><th>Matière</th><th>Morceau</th><th></th><th class="num">Quantité</th><th>Affaire / commentaire</th></tr></thead><tbody>
      ${rows.map((x) => `<tr class="click" data-p="${esc(x.code)}"><td class="small">${esc(date(x.created_at))}</td><td class="small">${esc(x.user_nom)}${x.source === 'telephone' ? ' 📱' : ''}</td><td>${esc(x.matiere_nom)}</td><td><b>${esc(x.code)}</b></td><td><span class="badge ${TYPE[x.type][1]}">${TYPE[x.type][0]}</span></td><td class="num"><b>${x.delta > 0 ? '+' : ''}${num(x.delta)}</b> <span class="muted small">${esc(x.unite)} → ${num(x.restant_apres)}</span></td><td class="small">${esc([x.affaire, x.commentaire].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucun mouvement pour l’instant.</div>'}</div>`;
    view.onclick = (e) => { const tr = e.target.closest('tr[data-p]'); if (tr) pieceFiche(tr.dataset.p); };
  }

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      me = (await api('GET', '/matiere/me')).user;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      await loadRefs();
      await show();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
