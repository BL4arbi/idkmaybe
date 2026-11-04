// Desktop page (shown inside the Hub): articles, to-order list, journal, locations, suppliers.
(() => {
  const { esc, num, date, api, download, toast } = L;
  const view = document.getElementById('view');
  const tabsEl = document.getElementById('tabs');
  const root = document.getElementById('modal-root');
  let me;
  let emplacements = [];
  let fournisseurs = [];
  let unites = [];
  let tab = 'articles';
  let selected = new Set();
  const filters = { q: '', emplacement: '', a_commander: false, inactifs: false };
  const isManager = () => me.role === 'gestionnaire';

  const TYPES = { entree: 'Entrée', sortie: 'Sortie', transfert: 'Transfert', inventaire: 'Inventaire', correction: 'Correction' };
  const NEW = '__new__';
  const empOptions = (selectedId, { blank, create } = {}) =>
    (blank ? `<option value="">${esc(blank)}</option>` : '') +
    emplacements.filter((e) => e.actif || e.id === selectedId).map((e) =>
      `<option value="${e.id}" ${e.id === selectedId ? 'selected' : ''}>${esc(e.chemin)}${e.actif ? '' : ' (désactivé)'}</option>`).join('') +
    (create && isManager() ? `<option value="${NEW}">＋ Créer un emplacement…</option>` : '');
  const fourOptions = (selectedId, { create } = {}) =>
    '<option value="">— aucun —</option>' + fournisseurs.filter((f) => f.actif || f.id === selectedId).map((f) =>
      `<option value="${f.id}" ${f.id === selectedId ? 'selected' : ''}>${esc(f.nom)}</option>`).join('') +
    (create && isManager() ? `<option value="${NEW}">＋ Créer un fournisseur…</option>` : '');
  const fail = (e) => toast(e.message, 4500);
  const loadRefs = async () => { [emplacements, fournisseurs, unites] = await Promise.all([api('GET', '/emplacements'), api('GET', '/fournisseurs'), api('GET', '/unites')]); };
  const uniteOptions = (selected, { create } = {}) => {
    const names = unites.map((u) => u.nom);
    if (selected && !names.some((n) => n.toLowerCase() === selected.toLowerCase())) names.push(selected);
    return names.map((n) => `<option value="${esc(n)}" ${n.toLowerCase() === (selected || '').toLowerCase() ? 'selected' : ''}>${esc(n)}</option>`).join('') +
      (create && isManager() ? `<option value="${NEW}">＋ Créer une unité…</option>` : '');
  };
  const safeLink = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

  // A small dialog on top of the current one (the form underneath keeps what was typed).
  function layer(html) {
    const el = document.createElement('div');
    el.innerHTML = `<div class="overlay" style="z-index:1000"><div class="modal narrow">${html}</div></div>`;
    document.body.appendChild(el);
    const done = () => el.remove();
    return { box: el.querySelector('.modal'), done };
  }
  // Replacement for window.prompt (not available in the Hub window).
  function askText(title, { value = '', label = '', okLabel = 'Valider' } = {}) {
    return new Promise((resolve) => {
      const { box, done } = layer(`<h2>${esc(title)}</h2><label class="f">${esc(label)}<input id="t" value="${esc(value)}"></label>
        <div class="row"><button class="btn primary" id="ok">${esc(okLabel)}</button><button class="btn" id="no">Annuler</button></div>`);
      const input = box.querySelector('#t');
      input.focus();
      input.select();
      const end = (v) => { done(); resolve(v); };
      box.querySelector('#ok').onclick = () => end(input.value);
      box.querySelector('#no').onclick = () => end(null);
      input.onkeydown = (e) => { if (e.key === 'Enter') end(input.value); if (e.key === 'Escape') end(null); };
    });
  }
  // Create a place or a supplier without leaving the form. Resolves with the new row, or null.
  function quickCreate(kind) {
    return new Promise((resolve) => {
      const emp = kind === 'emplacement';
      const { box, done } = layer(kind === 'unite'
        ? `<h2>Nouvelle unité de stockage</h2>
           <label class="f">Nom * (ex. lot, carton, palette, bidon 5 L)<input id="n" maxlength="30"></label>
           <p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">Créer</button><button class="btn" id="no">Annuler</button></div>`
        : emp
        ? `<h2>Nouvel emplacement</h2>
           <label class="f">Nom *<input id="n" placeholder="ex. Étagère 2"></label>
           <label class="f">Placé dans<select id="p">${empOptions(null, { blank: '— tout en haut —' })}</select></label>
           <p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">Créer</button><button class="btn" id="no">Annuler</button></div>`
        : `<h2>Nouveau fournisseur</h2>
           <label class="f">Nom *<input id="n"></label>
           <label class="f">Lien (site, page de commande)<input id="l" placeholder="https://…"></label>
           <label class="f">Contact / téléphone / email (facultatif)<input id="c"></label>
           <p class="err" id="e"></p><div class="row"><button class="btn primary" id="ok">Créer</button><button class="btn" id="no">Annuler</button></div>`);
      const q = (s) => box.querySelector(s);
      q('#n').focus();
      q('#no').onclick = () => { done(); resolve(null); };
      q('#ok').onclick = async (ev) => {
        ev.target.disabled = true;
        try {
          const row = kind === 'unite'
            ? await api('POST', '/unites', { nom: q('#n').value })
            : emp
            ? await api('POST', '/emplacements', { nom: q('#n').value, parent_id: q('#p').value || null })
            : await api('POST', '/fournisseurs', { nom: q('#n').value, lien: q('#l').value, contact: q('#c').value });
          await loadRefs();
          done();
          resolve(row);
        } catch (e) { q('#e').textContent = e.message; ev.target.disabled = false; }
      };
    });
  }
  // Makes the "＋ Créer…" entry of a <select> work: create, refresh the list, select the new one.
  function attachCreate(sel, kind, { blank } = {}) {
    let last = sel.value;
    sel.addEventListener('change', async () => {
      if (sel.value !== NEW) { last = sel.value; return; }
      sel.value = last;
      const row = await quickCreate(kind);
      if (!row) return;
      sel.innerHTML = kind === 'unite' ? uniteOptions(row.nom, { create: true }) : kind === 'emplacement' ? empOptions(row.id, { blank, create: true }) : fourOptions(row.id, { create: true });
      sel.value = kind === 'unite' ? row.nom : String(row.id);
      last = sel.value;
    });
  }

  // ── Tabs ───────────────────────────────────────────────
  let toOrderCount = 0;
  function renderTabs() {
    const tabs = [['articles', 'Articles'], ['commander', 'À commander'], ['mouvements', 'Mouvements'], ['emplacements', 'Emplacements'], ['fournisseurs', 'Fournisseurs']];
    tabsEl.innerHTML = tabs.map(([k, n]) =>
      `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${n}${k === 'commander' && toOrderCount ? `<span class="badge warn">${toOrderCount}</span>` : ''}</button>`).join('');
  }
  tabsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) { tab = b.dataset.tab; show(); }
  });

  async function show() {
    renderTabs();
    view.onclick = null; // each tab sets its own click handling
    try {
      await ({ articles, commander, mouvements, emplacements: emplacementsTab, fournisseurs: fournisseursTab }[tab])();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  }

  // ── Articles ───────────────────────────────────────────
  async function articles() {
    if (!view.querySelector('#alist')) {
      view.innerHTML = `
        <div class="toolbar">
          <input type="search" id="q" placeholder="Rechercher (nom, code, référence)…" value="${esc(filters.q)}">
          <select id="fe">${empOptions(Number(filters.emplacement) || null, { blank: 'Tous les emplacements' })}</select>
          <label class="row small"><input type="checkbox" id="fc" ${filters.a_commander ? 'checked' : ''}> À commander</label>
          <label class="row small"><input type="checkbox" id="fi" ${filters.inactifs ? 'checked' : ''}> Désactivés</label>
          <span class="grow"></span>
          ${isManager() ? '<button class="btn" id="labels">Étiquettes QR</button><button class="btn" id="import">Import Excel</button><button class="btn primary" id="new">Nouvel article</button>' : ''}
          <button class="btn" id="export">Export Excel</button>
        </div>
        <div class="panel" id="alist"></div>`;
      const reload = () => { filters.q = view.querySelector('#q').value; filters.emplacement = view.querySelector('#fe').value; filters.a_commander = view.querySelector('#fc').checked; filters.inactifs = view.querySelector('#fi').checked; articles(); };
      let t;
      view.querySelector('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(reload, 250); });
      for (const id of ['#fe', '#fc', '#fi']) view.querySelector(id).addEventListener('change', reload);
      view.querySelector('#export').onclick = () => download('/export.xlsx', 'stock.xlsx').catch(fail);
      view.querySelector('#new')?.addEventListener('click', () => articleForm());
      view.querySelector('#labels')?.addEventListener('click', () => {
        if (!selected.size) return toast('Cochez d’abord les articles à étiqueter.');
        labelsDialog([...selected]);
      });
      view.querySelector('#import')?.addEventListener('click', importDialog);
    }
    const qs = new URLSearchParams();
    if (filters.q) qs.set('q', filters.q);
    if (filters.emplacement) qs.set('emplacement', filters.emplacement);
    if (filters.a_commander) qs.set('a_commander', '1');
    if (filters.inactifs) qs.set('inactifs', '1');
    const rows = await api('GET', '/articles?' + qs);
    const list = view.querySelector('#alist');
    list.innerHTML = rows.length ? `<table><thead><tr>
        ${isManager() ? '<th style="width:30px"><input type="checkbox" id="all"></th>' : ''}
        <th></th><th>Code</th><th>Article</th><th class="num">Stock</th><th class="num">Seuil</th><th>Emplacement habituel</th><th>Fournisseur</th><th></th></tr></thead><tbody>
      ${rows.map((a) => `<tr class="click" data-code="${esc(a.code)}">
        ${isManager() ? `<td><input type="checkbox" class="sel" data-code="${esc(a.code)}" ${selected.has(a.code) ? 'checked' : ''}></td>` : ''}
        <td>${L.thumb(a)}</td><td>${esc(a.code)}</td><td><b>${esc(a.nom)}</b>${a.ref_fournisseur ? `<div class="muted small">réf. ${esc(a.ref_fournisseur)}</div>` : ''}</td>
        <td class="num"><b>${num(a.total)}</b> ${esc(a.unite)}</td><td class="num">${a.seuil_alerte === null ? '' : num(a.seuil_alerte)}</td>
        <td class="small">${esc(a.emplacement_defaut_chemin || '')}</td><td class="small">${esc(a.fournisseur_nom || '')}</td>
        <td>${a.a_commander ? '<span class="badge warn">à commander</span>' : ''}${a.actif ? '' : '<span class="badge off">désactivé</span>'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Aucun article.</div>';
    list.onclick = (e) => {
      const cb = e.target.closest('.sel');
      if (cb) { cb.checked ? selected.add(cb.dataset.code) : selected.delete(cb.dataset.code); return; }
      if (e.target.id === 'all') {
        list.querySelectorAll('.sel').forEach((c) => { c.checked = e.target.checked; e.target.checked ? selected.add(c.dataset.code) : selected.delete(c.dataset.code); });
        return;
      }
      const tr = e.target.closest('tr[data-code]');
      if (tr) fiche(tr.dataset.code);
    };
    refreshBadge();
  }

  async function refreshBadge() {
    try { toOrderCount = (await api('GET', '/a-commander')).total; renderTabs(); } catch { /* badge only */ }
  }

  // ── Modal helpers ──────────────────────────────────────
  function openModal(html, { narrow } = {}) {
    closeModal();
    root.innerHTML = `<div class="overlay"><div class="modal ${narrow ? 'narrow' : ''}">${html}</div></div>`;
    root.querySelector('.overlay').addEventListener('mousedown', (e) => { if (e.target.classList.contains('overlay')) closeModal(); });
    return root.querySelector('.modal');
  }
  const closeModal = () => { root.innerHTML = ''; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // ── Article sheet ──────────────────────────────────────
  async function fiche(code) {
    const d = await api('GET', '/articles/' + code).catch((e) => { fail(e); });
    if (!d) return;
    const a = d.article;
    const m = openModal(`
      <div class="row" style="align-items:flex-start;flex-wrap:nowrap">
        ${a.photo ? `<img class="photo" src="/api/articles/${esc(a.code)}/photo?v=${encodeURIComponent(a.photo)}" alt="">` : ''}
        <div class="grow">
          <h2>${esc(a.nom)}</h2>
          <div class="muted">${esc(a.code)}${a.ref_fournisseur ? ' · réf. ' + esc(a.ref_fournisseur) : ''}${a.fournisseur_nom ? ' · ' + esc(a.fournisseur_nom) : ''}</div>
          ${a.description ? `<p>${esc(a.description)}</p>` : ''}
          <div style="margin-top:6px"><b style="font-size:24px">${num(d.total)}</b> ${esc(a.unite)} au total
            ${a.seuil_alerte !== null ? `<span class="muted small"> · seuil d’alerte ${num(a.seuil_alerte)}</span>` : ''}
            ${a.a_commander ? '<span class="badge warn">à commander</span>' : ''}${a.actif ? '' : '<span class="badge off">désactivé</span>'}</div>
        </div>
        <img class="qr" src="/api/qr/${esc(a.code)}.png" alt="QR ${esc(a.code)}">
        <button class="btn small" id="x" aria-label="Fermer">✕</button>
      </div>
      <div class="sect"><h3>Stock par emplacement</h3>
        ${d.par_emplacement.length ? `<table><tbody>${d.par_emplacement.map((p) => `<tr><td>${esc(p.chemin)}</td><td class="num"><b>${num(p.quantite)}</b> ${esc(a.unite)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun stock.</p>'}
      </div>
      ${a.actif ? `<div class="sect row">
        <button class="btn ok" data-mv="entree">Entrée / réception</button>
        <button class="btn primary" data-mv="sortie">Sortie</button>
        <button class="btn" data-mv="transfert">Transfert</button>
        ${isManager() ? '<button class="btn" data-mv="inventaire">Inventaire</button>' : ''}
        <span class="grow"></span>
        ${isManager() ? '<button class="btn" id="edit">Modifier</button><button class="btn" id="photo">Photo</button><button class="btn" id="lab">Étiquette</button>' : ''}
      </div><div id="mvform"></div>` : (isManager() ? '<div class="sect row"><button class="btn" id="edit">Modifier / réactiver</button></div>' : '')}
      <div class="sect"><h3>Journal (50 derniers mouvements)</h3>${journalTable(d.mouvements, { corrections: isManager(), unite: a.unite })}</div>
      <div class="sect"><h3>Historique de la fiche</h3><div id="hist" class="muted small">Chargement…</div></div>`);
    api('GET', '/historique/article/' + a.id).then((rows) => {
      const FIELDS = { nom: 'Nom', description: 'Description', unite: 'Unité', ref_fournisseur: 'Référence', fournisseur_id: 'Fournisseur', seuil_alerte: 'Seuil d’alerte', quantite_commande: 'Qté à commander', emplacement_defaut_id: 'Emplacement habituel', actif: 'Actif', photo: 'Photo' };
      const el = m.querySelector('#hist');
      if (!el) return;
      el.innerHTML = rows.length ? `<table><tbody>${rows.map((h) => `<tr><td class="small">${esc(date(h.created_at))}</td><td class="small">${esc(h.user_nom || '')}</td>
        <td class="small">${h.action === 'creation' ? 'Fiche créée' : Object.entries(h.changements).map(([k, c]) => k === 'photo' ? 'Photo changée' : `${esc(FIELDS[k] || k)} : ${esc(c.de ?? '—')} → ${esc(c.vers ?? '—')}`).join('<br>')}</td></tr>`).join('')}</tbody></table>` : 'Aucune modification.';
    }).catch(() => { const el = m.querySelector('#hist'); if (el) el.textContent = ''; });
    m.querySelector('#x').onclick = closeModal;
    m.querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', () => movementForm(m, d, b.dataset.mv)));
    m.querySelector('#edit')?.addEventListener('click', () => articleForm(a));
    m.querySelector('#lab')?.addEventListener('click', () => labelsDialog([a.code]));
    m.querySelector('#photo')?.addEventListener('click', () => photoDialog(a));
    m.querySelectorAll('[data-fix]').forEach((b) => b.addEventListener('click', async () => {
      const why = await askText('Corriger ce mouvement', { label: 'Pourquoi ? (facultatif)', okLabel: 'Corriger' });
      if (why === null) return;
      try { await api('POST', '/mouvements', { type: 'correction', corrige_id: Number(b.dataset.fix), commentaire: why, source: 'hub' }); toast('Correction enregistrée'); fiche(code); show(); } catch (e) { fail(e); }
    }));
  }

  function journalTable(rows, { corrections, unite } = {}) {
    if (!rows.length) return '<p class="muted">Aucun mouvement.</p>';
    return `<table><thead><tr><th>Date</th><th>Type</th><th class="num">Qté</th><th>De → vers</th><th>Par</th><th>Commentaire</th><th></th></tr></thead><tbody>
      ${rows.map((m) => `<tr>
        <td class="small">${esc(date(m.created_at))}</td>
        <td>${esc(TYPES[m.type])}${m.corrige_par_id ? ' <span class="badge off">corrigé</span>' : ''}${m.corrige_id ? ' <span class="badge">annule #' + m.corrige_id + '</span>' : ''}</td>
        <td class="num"><b>${num(m.quantite)}</b>${m.ecart !== null ? `<div class="muted small">écart ${m.ecart > 0 ? '+' : ''}${num(m.ecart)}</div>` : ''}</td>
        <td class="small">${esc([m.origine_chemin, m.dest_chemin].filter(Boolean).join(' → '))}</td>
        <td class="small">${esc(m.created_by_nom)}${m.source === 'telephone' ? ' 📱' : ''}</td>
        <td class="small">${esc(m.commentaire || '')}</td>
        <td>${corrections && m.type !== 'correction' && !m.corrige_par_id ? `<button class="btn small" data-fix="${m.id}">Corriger</button>` : ''}</td></tr>`).join('')}
    </tbody></table>`;
  }

  function movementForm(m, d, type) {
    const a = d.article;
    const here = (id) => d.par_emplacement.find((p) => p.emplacement_id === id)?.quantite;
    const withStock = d.par_emplacement.map((p) => `<option value="${p.emplacement_id}">${esc(p.chemin)} (${num(p.quantite)})</option>`).join('');
    const box = m.querySelector('#mvform');
    const dflt = a.emplacement_defaut_id;
    box.innerHTML = `<div class="panel" style="padding:12px;margin-top:10px"><h3 style="margin-bottom:8px">${esc(TYPES[type])}</h3>
      <div class="cols">
        <label class="f">${type === 'inventaire' ? 'Quantité comptée' : 'Quantité'} (${esc(a.unite)})<input id="mq" type="text" inputmode="decimal" autofocus></label>
        ${type === 'entree' ? `<label class="f">Dans l’emplacement<select id="mdest">${empOptions(dflt, { create: true })}</select></label>` : ''}
        ${type === 'sortie' ? `<label class="f">Prélevé dans<select id="morig">${withStock || '<option value="">Aucun stock</option>'}</select></label>` : ''}
        ${type === 'transfert' ? `<label class="f">De<select id="morig">${withStock || '<option value="">Aucun stock</option>'}</select></label><label class="f">Vers<select id="mdest">${empOptions(null, { create: true })}</select></label>` : ''}
        ${type === 'inventaire' ? `<label class="f">Emplacement compté<select id="mdest">${empOptions(d.par_emplacement[0]?.emplacement_id || dflt, { create: true })}</select></label>` : ''}
      </div>
      <label class="f">Commentaire<input id="mc" type="text" placeholder="${type === 'entree' ? 'n° de bon de livraison, commande…' : 'chantier 24-05-0339…'}"></label>
      <p class="err" id="merr"></p>
      <div class="row"><button class="btn primary" id="mok">Valider</button><button class="btn" id="mno">Annuler</button></div></div>`;
    const dest = box.querySelector('#mdest');
    if (dest) attachCreate(dest, 'emplacement');
    const q = box.querySelector('#mq');
    if (type === 'inventaire' && dest) {
      const fill = () => { q.value = String(here(Number(dest.value)) ?? 0).replace('.', ','); };
      dest.onchange = fill; fill();
    }
    q.focus();
    box.querySelector('#mno').onclick = () => { box.innerHTML = ''; };
    box.querySelector('#mok').onclick = async (ev) => {
      const err = box.querySelector('#merr');
      err.textContent = '';
      ev.target.disabled = true;
      try {
        await api('POST', '/mouvements', {
          article: a.code, type, quantite: q.value, commentaire: box.querySelector('#mc').value, source: 'hub', client_id: L.uuid(),
          origine: box.querySelector('#morig')?.value ? Number(box.querySelector('#morig').value) : undefined,
          dest: dest?.value ? Number(dest.value) : undefined,
        });
        toast('Mouvement enregistré');
        fiche(a.code);
        show();
      } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Create / edit article ──────────────────────────────
  function articleForm(a) {
    const m = openModal(`<h2>${a ? 'Modifier l’article' : 'Nouvel article'}</h2>
      <p class="muted small">${a ? esc(a.code) + ' · le stock ne se modifie pas ici : utilisez Entrée, Sortie ou Inventaire.' : 'Le code et le QR sont créés automatiquement.'}</p>
      <div class="cols">
        <label class="f">Nom *<input id="nom" value="${esc(a?.nom || '')}"></label>
        <label class="f">Unité de stockage<select id="unite">${uniteOptions(a?.unite || 'pièce', { create: true })}</select></label>
        <label class="f">Référence fournisseur<input id="ref" value="${esc(a?.ref_fournisseur || '')}"></label>
        <label class="f">Fournisseur<select id="four">${fourOptions(a?.fournisseur_id, { create: true })}</select></label>
        <label class="f">Seuil d’alerte (vide = pas d’alerte)<input id="seuil" type="text" inputmode="decimal" value="${a?.seuil_alerte ?? ''}"></label>
        <label class="f">Quantité habituelle à commander<input id="qcmd" type="text" inputmode="decimal" value="${a?.quantite_commande ?? ''}"></label>
        <label class="f">Emplacement habituel<select id="empd">${empOptions(a?.emplacement_defaut_id, { blank: '— choisir —', create: true })}</select></label>
        ${a ? '' : '<label class="f">Quantité en stock au départ<input id="init" type="text" inputmode="decimal" placeholder="0"></label>'}
      </div>
      <div class="f"><span>Photo (pour reconnaître l’article sur le téléphone)</span>
        <div class="row" style="flex-wrap:nowrap"><img id="ppre" class="photo" style="${a?.photo ? '' : 'display:none'}" ${a?.photo ? `src="/api/articles/${esc(a.code)}/photo?v=${encodeURIComponent(a.photo)}"` : ''} alt="">
        <input type="file" id="pfile" accept="image/*"></div></div>
      <label class="f">Description<textarea id="desc" rows="2">${esc(a?.description || '')}</textarea></label>
      ${a ? `<label class="row small"><input type="checkbox" id="actif" ${a.actif ? 'checked' : ''}> Article actif (décocher pour le retirer des listes ; l’historique est gardé)</label>` : ''}
      <p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`);
    const v = (id) => m.querySelector(id).value;
    attachCreate(m.querySelector('#four'), 'fournisseur');
    attachCreate(m.querySelector('#unite'), 'unite');
    const pf = m.querySelector('#pfile');
    pf.onchange = () => { const f = pf.files[0]; const img = m.querySelector('#ppre'); if (f) { img.src = URL.createObjectURL(f); img.style.display = ''; } };
    attachCreate(m.querySelector('#empd'), 'emplacement', { blank: '— choisir —' });
    m.querySelector('#no').onclick = () => (a ? fiche(a.code) : closeModal());
    m.querySelector('#ok').onclick = async (ev) => {
      const body = {
        nom: v('#nom'), unite: v('#unite'), ref_fournisseur: v('#ref'), fournisseur_id: v('#four') || null,
        seuil_alerte: v('#seuil'), quantite_commande: v('#qcmd'), emplacement_defaut_id: v('#empd') || null, description: v('#desc'),
      };
      if (a) { body.actif = m.querySelector('#actif').checked; body.version = a.version; } else body.quantite_initiale = v('#init');
      ev.target.disabled = true;
      try {
        const r = a ? await api('PATCH', '/articles/' + a.id, body) : await api('POST', '/articles', body);
        const pfile = m.querySelector('#pfile').files[0];
        if (pfile) {
          try { const blob = await L.shrink(pfile); await api('POST', `/articles/${r.id}/photo`, undefined, { raw: blob, headers: { 'Content-Type': blob.type } }); }
          catch (pe) { toast('Article enregistré, mais la photo n’a pas été envoyée : ' + pe.message, 6000); }
        }
        toast(a ? 'Article modifié' : `Article ${r.code} créé`);
        await show();
        if (!a) offerLabel(r.code); else fiche(r.code);
      } catch (e) { m.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  function offerLabel(code) {
    const m = openModal(`<h2>Article ${esc(code)} créé</h2><p>Voulez-vous imprimer son étiquette QR maintenant ?</p>
      <div class="row"><button class="btn primary" id="y">Étiquette QR</button><button class="btn" id="o">Ouvrir la fiche</button><button class="btn" id="n">Fermer</button></div>`, { narrow: true });
    m.querySelector('#y').onclick = () => labelsDialog([code]);
    m.querySelector('#o').onclick = () => fiche(code);
    m.querySelector('#n').onclick = closeModal;
  }

  async function labelsDialog(codes) {
    const formats = await api('GET', '/etiquettes/formats').catch(() => []);
    const m = openModal(`<h2>Étiquettes QR</h2><p class="muted">${codes.length} article(s) / emplacement(s) : ${esc(codes.slice(0, 6).join(', '))}${codes.length > 6 ? '…' : ''}</p>
      <label class="f">Taille<select id="fmt">${formats.map((f) => `<option value="${esc(f.key)}" data-per="${f.par_page}" ${f.key === 'a4_8' ? 'selected' : ''}>${esc(f.nom)}</option>`).join('')}</select></label>
      <div class="cols">
        <label class="f">Exemplaires de chaque<input id="copies" type="number" min="1" max="50" value="1"></label>
        <label class="f" id="dep-box">Commencer à la case n°<input id="depart" type="number" min="1" value="1"></label>
      </div>
      <p class="muted small" id="dep-help">Pour finir une planche déjà entamée, indiquez la première case libre (de gauche à droite, puis de haut en bas).</p>
      <label class="row small"><input type="checkbox" id="traits"> Tracer les traits de découpe (pour du papier ordinaire ; à laisser décoché sur des planches autocollantes)</label>
      <p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="go">Télécharger le PDF</button><button class="btn" id="no">Fermer</button></div>`, { narrow: true });
    const fmt = m.querySelector('#fmt');
    const sync = () => {
      const per = Number(fmt.selectedOptions[0]?.dataset.per || 1);
      m.querySelector('#depart').max = per;
      if (Number(m.querySelector('#depart').value) > per) m.querySelector('#depart').value = 1;
      m.querySelector('#dep-box').style.display = m.querySelector('#dep-help').style.display = per > 1 ? '' : 'none';
    };
    fmt.onchange = sync;
    sync();
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#go').onclick = async () => {
      const q = new URLSearchParams({ codes: codes.join(','), format: fmt.value, copies: m.querySelector('#copies').value || '1', depart: m.querySelector('#depart').value || '1' });
      if (m.querySelector('#traits').checked) q.set('traits', '1');
      try { await download('/etiquettes.pdf?' + q, 'etiquettes.pdf'); toast('PDF téléchargé : imprimez-le à 100 % (sans mise à l’échelle).', 5000); } catch (e) { m.querySelector('#err').textContent = e.message; }
    };
  }

  function photoDialog(a) {
    const m = openModal(`<h2>Photo de l’article</h2><p class="muted">${esc(a.nom)}</p>
      <input type="file" id="f" accept="image/*"><p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="go">Envoyer</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    m.querySelector('#no').onclick = () => fiche(a.code);
    m.querySelector('#go').onclick = async () => {
      const file = m.querySelector('#f').files[0];
      if (!file) return;
      try {
        const blob = await L.shrink(file);
        await api('POST', `/articles/${a.id}/photo`, undefined, { raw: blob, headers: { 'Content-Type': blob.type } });
        toast('Photo enregistrée');
        fiche(a.code);
      } catch (e) { m.querySelector('#err').textContent = e.message; }
    };
  }

  function importDialog() {
    const m = openModal(`<h2>Import Excel</h2>
      <p class="muted">Première ligne = titres de colonnes. Colonnes reconnues : <b>Désignation</b> (obligatoire), Unité, Référence, Fournisseur, Seuil, Quantité à commander, Emplacement (ex. « Atelier &gt; Armoire bleue »), Quantité, Description. Les articles déjà présents (même nom) sont ignorés.</p>
      <input type="file" id="f" accept=".xlsx"><div id="res"></div>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="go">Importer</button><button class="btn" id="no">Fermer</button></div>`, { narrow: true });
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#go').onclick = async () => {
      const file = m.querySelector('#f').files[0];
      if (!file) return;
      try {
        const r = await api('POST', '/import', undefined, { raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
        m.querySelector('#res').innerHTML = `<p><b>${r.crees}</b> créé(s), ${r.ignores} ignoré(s)${r.erreurs.length ? `, <span class="err">${r.erreurs.length} erreur(s)</span>` : ''}.</p>
          ${r.erreurs.map((x) => `<div class="small err">Ligne ${x.ligne} : ${esc(x.message)}</div>`).join('')}`;
        await loadRefs();
        show();
      } catch (e) { m.querySelector('#res').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };
  }

  // ── À commander ────────────────────────────────────────
  async function commander() {
    const r = await api('GET', '/a-commander');
    toOrderCount = r.total;
    renderTabs();
    view.innerHTML = r.groupes.length ? r.groupes.map((g) => `
      <div class="panel" style="margin-bottom:12px"><div style="padding:10px 12px;border-bottom:1px solid var(--border)"><b>${esc(g.fournisseur)}</b> <span class="muted small">${g.articles.length} article(s)</span></div>
      <table><thead><tr><th>Code</th><th>Article</th><th>Réf.</th><th class="num">En stock</th><th class="num">Seuil</th><th class="num">Quantité habituelle</th></tr></thead><tbody>
      ${g.articles.map((a) => `<tr class="click" data-code="${esc(a.code)}"><td>${esc(a.code)}</td><td><b>${esc(a.nom)}</b></td><td>${esc(a.ref_fournisseur || '')}</td>
        <td class="num">${num(a.total)} ${esc(a.unite)}</td><td class="num">${num(a.seuil_alerte)}</td><td class="num">${a.quantite_commande === null ? '' : num(a.quantite_commande) + ' ' + esc(a.unite)}</td></tr>`).join('')}
      </tbody></table></div>`).join('') : '<div class="panel empty">Rien à commander : tous les articles sont au-dessus de leur seuil.</div>';
    view.onclick = (e) => { const tr = e.target.closest('tr[data-code]'); if (tr) fiche(tr.dataset.code); };
  }

  // ── Journal ────────────────────────────────────────────
  async function mouvements() {
    view.innerHTML = `<div class="toolbar"><input type="search" id="u" placeholder="Utilisateur…"><label class="row small">Depuis <input type="date" id="d"></label></div><div class="panel" id="j"></div>`;
    const load = async () => {
      const qs = new URLSearchParams({ limit: '200' });
      if (view.querySelector('#u').value) qs.set('utilisateur', view.querySelector('#u').value);
      if (view.querySelector('#d').value) qs.set('depuis', view.querySelector('#d').value);
      const rows = await api('GET', '/mouvements?' + qs);
      view.querySelector('#j').innerHTML = rows.length ? `<table><thead><tr><th>Date</th><th>Article</th><th>Type</th><th class="num">Qté</th><th>De → vers</th><th>Par</th><th>Commentaire</th></tr></thead><tbody>
        ${rows.map((m) => `<tr class="click" data-code="${esc(m.article_code)}"><td class="small">${esc(date(m.created_at))}</td><td><b>${esc(m.article_nom)}</b><div class="muted small">${esc(m.article_code)}</div></td>
          <td>${esc(TYPES[m.type])}${m.corrige_par_id ? ' <span class="badge off">corrigé</span>' : ''}</td><td class="num">${num(m.quantite)} ${esc(m.unite)}</td>
          <td class="small">${esc([m.origine_chemin, m.dest_chemin].filter(Boolean).join(' → '))}</td><td class="small">${esc(m.created_by_nom)}${m.source === 'telephone' ? ' 📱' : ''}</td><td class="small">${esc(m.commentaire || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucun mouvement.</div>';
    };
    let t;
    view.querySelector('#u').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
    view.querySelector('#d').addEventListener('change', load);
    view.onclick = (e) => { const tr = e.target.closest('tr[data-code]'); if (tr) fiche(tr.dataset.code); };
    await load();
  }

  // ── Emplacements ───────────────────────────────────────
  async function emplacementsTab() {
    await loadRefs();
    view.innerHTML = `${isManager() ? `<div class="panel" style="padding:12px;margin-bottom:12px"><div class="row">
        <input id="nn" placeholder="Nom du nouvel emplacement (ex. Étagère 2)" style="min-width:280px"><select id="np">${empOptions(null, { blank: '— tout en haut —' })}</select>
        <button class="btn primary" id="add">Ajouter</button></div><p class="err" id="err"></p></div>` : ''}
      <div class="panel">${emplacements.length ? `<table><thead><tr><th>Emplacement</th><th>Code</th><th></th></tr></thead><tbody>
        ${emplacements.map((e) => `<tr><td>${esc(e.chemin)}${e.actif ? '' : ' <span class="badge off">désactivé</span>'}</td><td>${esc(e.code)}</td>
          <td class="row" style="justify-content:flex-end">${isManager() ? `<button class="btn small" data-lab="${esc(e.code)}">Étiquette QR</button><button class="btn small" data-ren="${e.id}">Renommer</button><button class="btn small" data-tog="${e.id}">${e.actif ? 'Désactiver' : 'Réactiver'}</button>` : ''}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">Aucun emplacement. Créez le premier (ex. « Atelier »).</div>'}</div>`;
    view.querySelector('#add')?.addEventListener('click', async () => {
      try { await api('POST', '/emplacements', { nom: view.querySelector('#nn').value, parent_id: view.querySelector('#np').value || null }); toast('Emplacement créé'); emplacementsTab(); } catch (e) { view.querySelector('#err').textContent = e.message; }
    });
    view.onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      try {
        if (b.dataset.lab) labelsDialog([b.dataset.lab]);
        if (b.dataset.ren) { const cur = emplacements.find((x) => x.id === Number(b.dataset.ren)); const nom = await askText('Renommer l’emplacement', { label: 'Nouveau nom', value: cur.nom, okLabel: 'Renommer' }); if (nom) { await api('PATCH', '/emplacements/' + cur.id, { nom, version: cur.version }); emplacementsTab(); } }
        if (b.dataset.tog) { const cur = emplacements.find((x) => x.id === Number(b.dataset.tog)); await api('PATCH', '/emplacements/' + cur.id, { actif: !cur.actif, version: cur.version }); emplacementsTab(); }
      } catch (ex) { fail(ex); }
    };
  }

  // ── Fournisseurs ───────────────────────────────────────
  async function fournisseursTab() {
    await loadRefs();
    view.innerHTML = `${isManager() ? '<div class="toolbar"><button class="btn primary" id="add">Nouveau fournisseur</button></div>' : ''}
      <div class="panel">${fournisseurs.length ? `<table><thead><tr><th>Nom</th><th>Lien</th><th>Contact</th><th>Email</th><th>Téléphone</th><th></th></tr></thead><tbody>
      ${fournisseurs.map((f) => `<tr><td><b>${esc(f.nom)}</b>${f.actif ? '' : ' <span class="badge off">désactivé</span>'}</td><td>${safeLink(f.lien) ? `<a href="${esc(f.lien)}" target="_blank" rel="noopener">${esc(f.lien.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : ''}</td><td>${esc(f.contact || '')}</td><td>${esc(f.email || '')}</td><td>${esc(f.tel || '')}</td>
        <td>${isManager() ? `<button class="btn small" data-f="${f.id}">Modifier</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucun fournisseur.</div>'}</div>`;
    const form = (f) => {
      const m = openModal(`<h2>${f ? 'Modifier' : 'Nouveau'} fournisseur</h2>
        <label class="f">Nom *<input id="nom" value="${esc(f?.nom || '')}"></label><label class="f">Contact<input id="contact" value="${esc(f?.contact || '')}"></label>
        <label class="f">Lien (site, page de commande)<input id="lien" value="${esc(f?.lien || '')}" placeholder="https://…"></label>
        <label class="f">Email<input id="email" value="${esc(f?.email || '')}"></label><label class="f">Téléphone<input id="tel" value="${esc(f?.tel || '')}"></label>
        <label class="f">Notes<textarea id="notes" rows="2">${esc(f?.notes || '')}</textarea></label>
        ${f ? `<label class="row small"><input type="checkbox" id="actif" ${f.actif ? 'checked' : ''}> Actif</label>` : ''}
        <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
      m.querySelector('#no').onclick = closeModal;
      m.querySelector('#ok').onclick = async () => {
        const v = (id) => m.querySelector('#' + id).value;
        const body = { nom: v('nom'), contact: v('contact'), email: v('email'), tel: v('tel'), lien: v('lien'), notes: v('notes') };
        if (f) { body.actif = m.querySelector('#actif').checked; body.version = f.version; }
        try { f ? await api('PATCH', '/fournisseurs/' + f.id, body) : await api('POST', '/fournisseurs', body); closeModal(); fournisseursTab(); } catch (e) { m.querySelector('#err').textContent = e.message; }
      };
    };
    view.querySelector('#add')?.addEventListener('click', () => form());
    view.onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) form(fournisseurs.find((x) => x.id === Number(b.dataset.f))); };
  }

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      me = (await api('GET', '/me')).user;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      await loadRefs();
      await show();
    } catch (e) {
      if (e.status !== 401) view.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  })();
})();
