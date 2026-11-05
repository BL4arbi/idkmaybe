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
  const isBuyer = () => me.role === 'gestionnaire' || me.role === 'achat';   // Achat : commandes et fournisseurs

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
    (create && isBuyer() ? `<option value="${NEW}">＋ Créer un fournisseur…</option>` : '');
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
    const tabs = [['articles', 'Articles'], ['commander', 'À commander'], ['commandes', 'Commandes'], ['mouvements', 'Mouvements'], ['emplacements', 'Emplacements'], ['fournisseurs', 'Fournisseurs']];
    tabsEl.innerHTML = tabs.map(([k, n]) =>
      `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${n}${k === 'commander' && toOrderCount ? `<span class="badge warn">${toOrderCount}</span>` : ''}</button>`).join('');
  }
  tabsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) { tab = b.dataset.tab; show(); }
  });

  // Refreshes run one after the other, each on the tab chosen at that moment: a slow answer for the
  // previous tab can never overwrite the one just opened.
  let chain = Promise.resolve();
  function show() {
    renderTabs();
    chain = chain.then(async () => {
      renderTabs();
      view.onclick = null; // each tab sets its own click handling
      try {
        await ({ articles, commander, commandes: commandesTab, mouvements, emplacements: emplacementsTab, fournisseurs: fournisseursTab }[tab])();
      } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    });
    return chain;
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
        <td>${a.a_commander ? '<span class="badge warn">à commander</span>' : a.en_commande > 0 ? `<span class="badge info">${num(a.en_commande)} attendus</span>` : ''}${a.actif ? '' : '<span class="badge off">désactivé</span>'}</td></tr>`).join('')}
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
          <div id="cmdinfo" class="small" style="margin-top:6px"></div>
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
    api('GET', '/commandes/en-attente/' + a.code).then((rows) => {
      const el = m.querySelector('#cmdinfo');
      if (el && rows.length) {
        el.innerHTML = rows.map((r) => `<a href="#" data-cmd="${esc(r.code)}"><span class="badge info">${num(r.quantite_commandee - r.quantite_recue)} ${esc(a.unite)} attendus</span> ${esc(r.code)} chez ${esc(r.fournisseur_nom)}${r.date_attendue ? ', prévus le ' + esc(dayFr(r.date_attendue)) : ''}</a>`).join('<br>');
        el.onclick = (ev) => { const l = ev.target.closest('[data-cmd]'); if (l) { ev.preventDefault(); commandeModal(l.dataset.cmd); } };
      }
    }).catch(() => {});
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
    const attente = r.deja_commandes?.length ? `<div class="panel" style="margin-bottom:12px"><div style="padding:10px 12px;border-bottom:1px solid var(--border)"><b>Déjà commandé, en attente de livraison</b> <span class="muted small">${r.deja_commandes.length} article(s) : stock bas mais une commande est en route</span></div>
      <table><tbody>${r.deja_commandes.map((a) => `<tr class="click" data-code="${esc(a.code)}"><td>${esc(a.code)}</td><td><b>${esc(a.nom)}</b></td><td class="num">${num(a.total)} ${esc(a.unite)} en stock</td><td class="num"><span class="badge info">${num(a.en_commande)} ${esc(a.unite)} attendus</span></td></tr>`).join('')}</tbody></table></div>` : '';
    const bar = isBuyer() && r.groupes.length ? '<div class="toolbar"><button class="btn primary" id="mk">Créer les bons de commande</button><span class="muted small">Un brouillon par fournisseur, avec les quantités habituelles ; vous validez ensuite.</span></div>' : '';
    view.innerHTML = bar + (r.groupes.length ? r.groupes.map((g) => `
      <div class="panel" style="margin-bottom:12px"><div style="padding:10px 12px;border-bottom:1px solid var(--border)"><b>${esc(g.fournisseur)}</b> <span class="muted small">${g.articles.length} article(s)</span></div>
      <table><thead><tr><th>Code</th><th>Article</th><th>Réf.</th><th class="num">En stock</th><th class="num">Seuil</th><th class="num">Quantité habituelle</th></tr></thead><tbody>
      ${g.articles.map((a) => `<tr class="click" data-code="${esc(a.code)}"><td>${esc(a.code)}</td><td><b>${esc(a.nom)}</b></td><td>${esc(a.ref_fournisseur || '')}</td>
        <td class="num">${num(a.total)} ${esc(a.unite)}</td><td class="num">${num(a.seuil_alerte)}</td><td class="num">${a.quantite_commande === null ? '' : num(a.quantite_commande) + ' ' + esc(a.unite)}</td></tr>`).join('')}
      </tbody></table></div>`).join('') : '<div class="panel empty">Rien à commander : tous les articles sont au-dessus de leur seuil ou déjà commandés.</div>') + attente;
    view.querySelector('#mk')?.addEventListener('click', generateOrders);
    view.onclick = (e) => { const tr = e.target.closest('tr[data-code]'); if (tr) fiche(tr.dataset.code); };
  }

  // ── Commandes fournisseurs ─────────────────────────────
  const STAT = { brouillon: ['Brouillon', 'off'], envoyee: ['Envoyée', 'info'], partielle: ['Reçue en partie', 'warn'], recue: ['Reçue', 'ok'], annulee: ['Annulée', 'off'] };
  const statBadge = (s) => `<span class="badge ${STAT[s][1]}">${STAT[s][0]}</span>`;
  const dayFr = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  let cmdFilter = 'ouvertes';

  function confirmBox(title, text, okLabel = 'Confirmer') {
    return new Promise((resolve) => {
      const { box, done } = layer(`<h2>${esc(title)}</h2><p>${esc(text)}</p>
        <div class="row"><button class="btn primary" id="ok">${esc(okLabel)}</button><button class="btn" id="no">Annuler</button></div>`);
      box.querySelector('#ok').onclick = () => { done(); resolve(true); };
      box.querySelector('#no').onclick = () => { done(); resolve(false); };
    });
  }

  async function commandesTab() {
    await loadRefs();
    view.innerHTML = `<div class="toolbar">
        <select id="cs">${[['ouvertes', 'Commandes en cours'], ['', 'Toutes'], ['brouillon', 'Brouillons'], ['envoyee', 'Envoyées'], ['partielle', 'Reçues en partie'], ['recue', 'Reçues'], ['annulee', 'Annulées']]
          .map(([v, n]) => `<option value="${v}" ${v === cmdFilter ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <span class="grow"></span>
        ${isBuyer() ? '<button class="btn" id="cexp">Export Excel</button><button class="btn" id="gen">Créer les bons depuis « À commander »</button><button class="btn primary" id="new">Nouvelle commande</button>' : ''}
      </div><div class="panel" id="clist"></div>`;
    const load = async () => {
      const rows = await api('GET', '/commandes?statut=' + encodeURIComponent(cmdFilter));
      view.querySelector('#clist').innerHTML = rows.length ? `<table><thead><tr><th>Commande</th><th>Fournisseur</th><th>État</th><th class="num">Articles</th><th class="num">Reçu</th><th>Envoyée</th><th>Attendue</th></tr></thead><tbody>
        ${rows.map((c) => `<tr class="click" data-cmd="${esc(c.code)}"><td><b>${esc(c.code)}</b>${c.reference ? `<div class="muted small">réf. ${esc(c.reference)}</div>` : ''}</td><td>${esc(c.fournisseur_nom)}</td><td>${statBadge(c.statut)}</td>
          <td class="num">${c.nb_lignes}</td><td class="num">${num(c.total_recu)} / ${num(c.total_commande)}</td><td class="small">${c.date_envoi ? esc(date(c.date_envoi)) : ''}</td><td class="small">${esc(dayFr(c.date_attendue))}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">Aucune commande. Elles se créent depuis « À commander » ou avec « Nouvelle commande ».</div>';
    };
    view.querySelector('#cs').onchange = (e) => { cmdFilter = e.target.value; load(); };
    view.onclick = (e) => { const tr = e.target.closest('tr[data-cmd]'); if (tr) commandeModal(tr.dataset.cmd); };
    view.querySelector('#gen')?.addEventListener('click', generateOrders);
    view.querySelector('#cexp')?.addEventListener('click', () => download('/commandes/export.xlsx', 'commandes.xlsx').catch(fail));
    view.querySelector('#new')?.addEventListener('click', newOrderDialog);
    await load();
  }

  async function generateOrders() {
    try {
      const r = await api('POST', '/commandes/generer', {});
      if (r.sans_fournisseur.length) {
        const { box, done } = layer(`<h2>${r.ajoutes ? `${r.ajoutes} article(s) ajouté(s)` : 'Rien à ajouter'}</h2>
          ${r.commandes.length ? `<p>Bons : <b>${esc(r.commandes.join(', '))}</b>.</p>` : ''}
          <p class="err">Ces articles n’ont pas de fournisseur, donc aucun bon n’a pu être fait pour eux :</p>
          <p class="small">${r.sans_fournisseur.map((a) => `${esc(a.code)} ${esc(a.nom)}`).join('<br>')}</p>
          <p class="muted small">Ouvrez l’article, « Modifier », choisissez son fournisseur.</p><div class="row"><button class="btn primary" id="ok">OK</button></div>`);
        box.querySelector('#ok').onclick = done;
      } else toast(r.ajoutes ? `${r.ajoutes} article(s) ajouté(s) dans ${r.commandes.join(', ')}` : 'Rien de nouveau à commander', 4000);
      tab = 'commandes';
      cmdFilter = 'brouillon';
      show();
    } catch (e) { fail(e); }
  }

  function newOrderDialog() {
    const m = openModal(`<h2>Nouvelle commande</h2>
      <label class="f">Fournisseur<select id="nf">${fourOptions(null, { create: true }).replace('— aucun —', '— choisir —')}</select></label>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Créer le brouillon</button><button class="btn" id="no">Annuler</button></div>`, { narrow: true });
    attachCreate(m.querySelector('#nf'), 'fournisseur');
    m.querySelector('#no').onclick = closeModal;
    m.querySelector('#ok').onclick = async () => {
      try {
        const r = await api('POST', '/commandes', { fournisseur_id: m.querySelector('#nf').value });
        commandeModal(r.commande.code);
        if (tab === 'commandes') commandesTab();
      } catch (e) { m.querySelector('#err').textContent = e.message; }
    };
  }

  async function commandeModal(code) {
    const d = await api('GET', '/commandes/' + code).catch((e) => fail(e));
    if (!d) return;
    const { commande: c, lignes, receptions } = d;
    const open = ['brouillon', 'envoyee', 'partielle'].includes(c.statut);
    const draft = c.statut === 'brouillon';
    const waiting = ['envoyee', 'partielle'].includes(c.statut);
    const mgr = isBuyer();
    const reload = () => commandeModal(code);
    const m = openModal(`
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap;align-items:flex-start">
        <div><h2>${esc(c.code)} · ${esc(c.fournisseur_nom)}</h2>
          <div class="muted small">${statBadge(c.statut)} créée par ${esc(c.created_by_nom || '')} le ${esc(date(c.created_at))}${c.date_envoi ? ` · envoyée le ${esc(date(c.date_envoi))} par ${esc(c.envoyee_par_nom || '')}` : ''}${c.updated_by_nom ? ` · dernière modification : ${esc(c.updated_by_nom)}` : ''}</div></div>
        <button class="btn small" id="x" aria-label="Fermer">✕</button></div>
      ${mgr && open ? `<div class="cols"><label class="f">Référence chez le fournisseur<input id="cref" value="${esc(c.reference || '')}"></label>
          <label class="f">Livraison attendue le<input type="date" id="cdate" value="${esc(String(c.date_attendue || '').slice(0, 10))}"></label></div>
        <label class="f">Remarque (apparaît sur le bon)<input id="ccom" value="${esc(c.commentaire || '')}"></label>
        <div class="row"><button class="btn small" id="chead">Enregistrer ces informations</button></div>`
        : `<p class="muted small">${c.reference ? 'Réf. ' + esc(c.reference) + ' · ' : ''}${c.date_attendue ? 'attendue le ' + esc(dayFr(c.date_attendue)) + ' · ' : ''}${esc(c.commentaire || '')}</p>`}
      <div class="sect"><h3>Articles</h3>
        ${lignes.length ? `<table><thead><tr><th>Article</th><th class="num">Commandé</th><th class="num">Reçu</th><th class="num">Reste</th><th></th></tr></thead><tbody>
          ${lignes.map((l) => `<tr><td><b>${esc(l.nom)}</b><div class="muted small">${esc(l.code)}${l.ref_fournisseur ? ' · réf. ' + esc(l.ref_fournisseur) : ''}</div></td>
            <td class="num">${draft && mgr ? `<input class="qline" data-l="${l.id}" type="text" inputmode="decimal" value="${num(l.quantite_commandee).replace(/\s| /g, '')}" style="width:80px;text-align:right"> ${esc(l.unite)}` : `${num(l.quantite_commandee)} ${esc(l.unite)}`}</td>
            <td class="num">${num(l.quantite_recue)}</td><td class="num"><b>${num(Math.max(0, l.quantite_commandee - l.quantite_recue))}</b></td>
            <td>${draft && mgr ? `<button class="btn small" data-del="${l.id}">Retirer</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun article. Ajoutez-en ci-dessous.</p>'}
        ${draft && mgr ? `<div class="row" style="margin-top:8px"><select id="aadd" style="max-width:340px"><option value="">— ajouter un article —</option></select>
          <input id="aq" type="text" inputmode="decimal" value="1" style="width:70px"><button class="btn small" id="aok">Ajouter</button></div>` : ''}
      </div>
      <p class="err" id="err"></p>
      <div id="recv"></div>
      <div class="sect row">
        ${waiting ? '<button class="btn ok" id="rec">Réceptionner</button>' : ''}
        ${draft && mgr ? '<button class="btn primary" id="send">Marquer comme envoyée…</button>' : ''}
        ${mgr ? '<button class="btn" id="pdf">Bon de commande (PDF)</button><button class="btn" id="mail">✉ Mail au fournisseur</button>' : ''}
        <span class="grow"></span>
        ${mgr && c.statut === 'partielle' ? '<button class="btn" id="close">Clore (solde annulé)…</button>' : ''}
        ${mgr && (draft || c.statut === 'envoyee') ? '<button class="btn" id="cancel">Annuler la commande…</button>' : ''}
      </div>
      ${receptions.length ? `<div class="sect"><h3>Réceptions</h3><table><tbody>${receptions.map((r) => `<tr><td class="small">${esc(date(r.created_at))}</td><td class="small">${esc(r.created_by_nom)}</td>
        <td>${esc(r.nom)}</td><td class="num"><b>${num(r.quantite)}</b> ${esc(r.unite)}</td><td class="small">${esc(r.dest_chemin || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <div class="sect"><h3>Historique</h3><div id="chist" class="muted small">Chargement…</div></div>`);
    const err = m.querySelector('#err');
    const run = async (fn) => { err.textContent = ''; try { await fn(); } catch (e) { err.textContent = e.message; if (e.status === 409) toast('Mise à jour : la commande a changé, elle est rechargée.', 4000), setTimeout(reload, 1200); } };
    m.querySelector('#x').onclick = () => { closeModal(); if (tab === 'commandes') commandesTab(); else if (tab === 'commander') commander(); };
    api('GET', `/commandes/${code}/historique`).then((rows) => {
      const el = m.querySelector('#chist');
      if (!el) return;
      const ACT = { creation: 'Créée', modification: 'Modifiée', envoi: 'Marquée envoyée', annulation: 'Annulée', cloture: 'Clôturée' };
      el.innerHTML = rows.length ? `<table><tbody>${rows.map((h) => `<tr><td class="small">${esc(date(h.created_at))}</td><td class="small">${esc(h.user_nom || '')}</td><td class="small">${esc(ACT[h.action] || h.action)}${Object.entries(h.changements || {}).map(([k, v]) => ` — ${esc(k === 'lignes' ? '' : k + ' : ')}${esc(v.de ?? '')}${v.de !== null && v.vers !== null ? ' → ' : ''}${esc(v.vers ?? '')}`).join('')}</td></tr>`).join('')}</tbody></table>` : '';
    }).catch(() => {});

    m.querySelector('#chead')?.addEventListener('click', () => run(async () => {
      await api('PATCH', '/commandes/' + c.id, { reference: m.querySelector('#cref').value, date_attendue: m.querySelector('#cdate').value, commentaire: m.querySelector('#ccom').value, version: c.version });
      toast('Enregistré'); reload();
    }));
    m.querySelectorAll('.qline').forEach((i) => i.addEventListener('change', () => run(async () => {
      await api('PATCH', `/commandes/${c.id}/lignes/${i.dataset.l}`, { quantite: i.value, version: c.version }); reload();
    })));
    m.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => run(async () => {
      await api('DELETE', `/commandes/${c.id}/lignes/${b.dataset.del}?version=${c.version}`); reload();
    })));
    if (draft && mgr) {
      api('GET', '/articles').then((all) => {
        const used = new Set(lignes.map((l) => l.article_id));
        const sel = m.querySelector('#aadd');
        if (!sel) return;
        const mine = all.filter((a) => !used.has(a.id) && a.fournisseur_id === c.fournisseur_id);
        const others = all.filter((a) => !used.has(a.id) && a.fournisseur_id !== c.fournisseur_id);
        const opt = (a) => `<option value="${a.id}" data-q="${a.quantite_commande ?? ''}">${esc(a.nom)} (${esc(a.code)})</option>`;
        sel.insertAdjacentHTML('beforeend', (mine.length ? `<optgroup label="Chez ${esc(c.fournisseur_nom)}">${mine.map(opt).join('')}</optgroup>` : '') + (others.length ? `<optgroup label="Autres articles">${others.map(opt).join('')}</optgroup>` : ''));
        sel.onchange = () => { const q = sel.selectedOptions[0]?.dataset.q; if (q) m.querySelector('#aq').value = String(q).replace('.', ','); };
      }).catch(() => {});
      m.querySelector('#aok').onclick = () => run(async () => {
        const id = m.querySelector('#aadd').value;
        if (!id) throw new Error('Choisissez un article.');
        await api('POST', `/commandes/${c.id}/lignes`, { article_id: id, quantite: m.querySelector('#aq').value, version: c.version }); reload();
      });
    }
    m.querySelector('#mail')?.addEventListener('click', () => {
      const to = d.fournisseur?.email || '';
      const body = ['Bonjour,', '', `Nous souhaitons passer la commande suivante (réf. interne ${c.code}) :`, '',
        ...lignes.map((l) => `- ${l.nom}${l.ref_fournisseur ? ` (réf. ${l.ref_fournisseur})` : ''} : ${num(l.quantite_commandee)} ${l.unite || ''}`.trim()), '',
        c.date_attendue ? `Livraison souhaitée avant le ${new Date(String(c.date_attendue).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR')}.` : '',
        'Merci de nous confirmer la disponibilité, le prix et le délai de livraison.', '', 'Cordialement,', me?.nom || '', 'Tacquet'].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
      if (!to) toast('Ce fournisseur n’a pas d’adresse mail : renseignez-la dans l’onglet Fournisseurs.', 4500);
      L.mailto(to, `Commande ${c.code} - Tacquet`, body);
    });
    m.querySelector('#pdf')?.addEventListener('click', () => run(() => download(`/commandes/${c.code}/bon.pdf`, `${c.code}.pdf`)));
    m.querySelector('#send')?.addEventListener('click', () => run(async () => {
      if (!lignes.length) throw new Error('La commande est vide.');
      if (!(await confirmBox('Marquer comme envoyée', `Confirmez que vous avez transmis ce bon de commande à ${c.fournisseur_nom}. Les quantités seront alors comptées comme « attendues » : l’article ne sera plus proposé dans « À commander ».`, 'Oui, elle est envoyée'))) return;
      await api('POST', `/commandes/${c.id}/envoyer`, { version: c.version }); toast('Commande marquée envoyée'); reload();
    }));
    m.querySelector('#cancel')?.addEventListener('click', () => run(async () => {
      if (!(await confirmBox('Annuler la commande', `Annuler ${c.code} ? Les articles pourront de nouveau apparaître dans « À commander ».`, 'Annuler la commande'))) return;
      await api('POST', `/commandes/${c.id}/annuler`, { version: c.version }); reload();
    }));
    m.querySelector('#close')?.addEventListener('click', () => run(async () => {
      if (!(await confirmBox('Clore la commande', 'Le reste ne viendra pas : la commande est soldée avec ce qui est déjà reçu.', 'Clore'))) return;
      await api('POST', `/commandes/${c.id}/clore`, { version: c.version }); reload();
    }));
    m.querySelector('#rec')?.addEventListener('click', () => {
      const todo = lignes.filter((l) => l.quantite_commandee - l.quantite_recue > 0);
      const ids = Object.fromEntries(todo.map((l) => [l.id, L.uuid()])); // kept if the form is resent
      m.querySelector('#recv').innerHTML = `<div class="panel" style="padding:12px;margin-top:10px"><h3 style="margin-bottom:8px">Réception : ce qui est arrivé</h3>
        <table><thead><tr><th>Article</th><th class="num">Reste</th><th>Reçu</th><th>Rangé dans</th></tr></thead><tbody>
        ${todo.map((l) => `<tr><td><b>${esc(l.nom)}</b></td><td class="num">${num(l.quantite_commandee - l.quantite_recue)} ${esc(l.unite)}</td>
          <td><input class="rq" data-l="${l.id}" type="text" inputmode="decimal" value="${num(l.quantite_commandee - l.quantite_recue).replace(/\s| /g, '')}" style="width:80px;text-align:right"></td>
          <td><select class="rd" data-l="${l.id}">${empOptions(l.emplacement_defaut_id, { create: true })}</select></td></tr>`).join('')}</tbody></table>
        <p class="muted small">Mettez 0 pour un article qui n’est pas arrivé. Le reste restera « attendu ».</p>
        <div class="row"><button class="btn ok" id="rok">Valider la réception</button><button class="btn" id="rno">Annuler</button></div></div>`;
      m.querySelectorAll('.rd').forEach((s) => attachCreate(s, 'emplacement'));
      m.querySelector('#rno').onclick = () => { m.querySelector('#recv').innerHTML = ''; };
      m.querySelector('#rok').onclick = (ev) => run(async () => {
        ev.target.disabled = true;
        const body = { lignes: todo.map((l) => ({ ligne_id: l.id, quantite: m.querySelector(`.rq[data-l="${l.id}"]`).value.replace(',', '.'), dest: m.querySelector(`.rd[data-l="${l.id}"]`).value, client_id: ids[l.id] })) };
        const r = await api('POST', `/commandes/${c.id}/reception`, body);
        if (r.erreurs.length) { ev.target.disabled = false; throw new Error(r.erreurs.map((x) => x.message).join(' · ')); }
        toast('Réception enregistrée : le stock est à jour'); reload(); show();
      }).finally(() => { ev.target.disabled = false; });
    });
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
    view.innerHTML = `${isBuyer() ? '<div class="toolbar"><button class="btn primary" id="add">Nouveau fournisseur</button></div>' : ''}
      <div class="panel">${fournisseurs.length ? `<table><thead><tr><th>Nom</th><th>Lien</th><th>Contact</th><th>Email</th><th>Téléphone</th><th></th></tr></thead><tbody>
      ${fournisseurs.map((f) => `<tr><td><b>${esc(f.nom)}</b>${f.actif ? '' : ' <span class="badge off">désactivé</span>'}</td><td>${safeLink(f.lien) ? `<a href="${esc(f.lien)}" target="_blank" rel="noopener">${esc(f.lien.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : ''}</td><td>${esc(f.contact || '')}</td><td>${esc(f.email || '')}</td><td>${esc(f.tel || '')}</td>
        <td>${isBuyer() ? `<button class="btn small" data-f="${f.id}">Modifier</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucun fournisseur.</div>'}</div>`;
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
