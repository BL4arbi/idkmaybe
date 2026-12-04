// Parc machines (page affichée dans le Hub) : liste filtrable, disponibilité sur une période, fiche et indisponibilités.
(() => {
  const { esc, num, api, toast, download } = L;
  const view = document.getElementById('view');
  const root = document.getElementById('modal-root');
  let me;
  let machines = [];
  let libres = null;       // ids des machines libres sur la période demandée (null = pas de filtre)
  const f = { q: '', cat: '', etat: '', du: '', au: '' };
  const isManager = () => me.role === 'gestionnaire';
  const fail = (e) => toast(e.message, 4500);
  const ETAT = { disponible: ['Disponible', 'ok'], en_maintenance: ['En maintenance', 'warn'], hors_service: ['Hors service', 'off'] };
  const dayFr = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : '');
  const dims = (m) => [m.longueur_mm, m.largeur_mm, m.hauteur_mm].some((x) => x != null) ? [m.longueur_mm, m.largeur_mm, m.hauteur_mm].map((x) => x ?? '?').join(' × ') + ' mm' : '';

  function openModal(html) {
    root.innerHTML = `<div class="overlay"><div class="modal">${html}</div></div>`;
    root.querySelector('.overlay').addEventListener('mousedown', (e) => { if (e.target.classList.contains('overlay')) closeModal(); });
    return root.querySelector('.modal');
  }
  const closeModal = () => { root.innerHTML = ''; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  async function load() { machines = await api('GET', '/machines'); }

  function render() {
    const cats = [...new Set(machines.map((m) => m.categorie).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
    const q = f.q.toLowerCase();
    const rows = machines.filter((m) => (!f.cat || m.categorie === f.cat) && (!f.etat || m.etat === f.etat)
      && (!libres || libres.has(m.id)) && (!q || `${m.code} ${m.reference || ''} ${m.designation} ${m.marque || ''} ${m.modele || ''} ${m.lieu || ''}`.toLowerCase().includes(q)));
    const tot = rows.reduce((s, m) => s + (Number(m.poids_kg) || 0), 0);
    view.innerHTML = `<div class="toolbar">
        <input type="search" id="q" placeholder="Rechercher (code, désignation, marque, lieu)…" value="${esc(f.q)}" style="min-width:260px">
        <select id="cat"><option value="">Toutes catégories</option>${cats.map((c) => `<option ${f.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select id="etat"><option value="">Tous états</option>${Object.entries(ETAT).map(([k, [n]]) => `<option value="${k}" ${f.etat === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <span class="muted small">Libres du</span><input type="date" id="du" value="${esc(f.du)}"><span class="muted small">au</span><input type="date" id="au" value="${esc(f.au)}">
        <button class="btn small" id="go">Chercher</button>${libres ? '<button class="btn small" id="clr">✕ Période</button>' : ''}
        <span class="grow"></span>${isManager() ? `<button class="btn" id="imp">Importer (Excel)</button><button class="btn" id="lab" ${rows.length ? '' : 'disabled'}>Étiquettes QR (${rows.length})</button><button class="btn primary" id="add">Ajouter une machine</button>` : ''}
      </div>
      <div class="panel scroll-x"><table><thead><tr><th>Code</th><th>Désignation</th><th>Catégorie</th><th style="text-align:right">Poids</th><th>Dimensions</th><th>Lieu</th><th>État</th></tr></thead>
        <tbody>${rows.length ? rows.map((m) => {
          const ind = m.indispo_en_cours;
          const ch = m.prochain_chantier;
          return `<tr class="click" data-id="${m.id}"><td><b>${esc(m.code)}</b></td>
            <td><b>${esc(m.designation)}</b><div class="muted small">${esc([m.marque, m.modele, m.reference].filter(Boolean).join(' · '))}</div></td>
            <td>${esc(m.categorie || '')}</td><td style="text-align:right">${m.poids_kg != null ? esc(num(Number(m.poids_kg))) + ' kg' : '<span class="muted">—</span>'}</td>
            <td class="small">${esc(dims(m))}</td><td class="small">${esc(m.lieu || '')}</td>
            <td><span class="badge ${ETAT[m.etat][1]}">${ETAT[m.etat][0]}</span>
              ${ind ? `<div><span class="badge warn" title="${esc(ind.motif || '')}">Indisponible jusqu’au ${esc(dayFr(ind.fin))}</span></div>` : ''}
              ${ch ? `<div class="small muted">${new Date(ch.debut) <= new Date() ? 'Sur chantier' : 'Prévue'} : ${esc(ch.nom)} (${esc(dayFr(ch.debut))} → ${esc(dayFr(ch.fin))})</div>` : ''}</td></tr>`;
        }).join('') : `<tr><td colspan="7" class="empty">${machines.length ? 'Aucune machine ne correspond.' : isManager() ? 'Aucune machine : ajoutez la première.' : 'Aucune machine enregistrée.'}</td></tr>`}</tbody></table></div>
      <p class="muted small" style="margin-top:8px">${rows.length} machine${rows.length > 1 ? 's' : ''} · poids cumulé ${esc(num(Math.round(tot)))} kg${libres ? ` · libres du ${esc(dayFr(f.du))} au ${esc(dayFr(f.au))}` : ''}</p>`;
    const bind = (id, key) => { view.querySelector(id).onchange = (e) => { f[key] = e.target.value; render(); }; };
    view.querySelector('#q').oninput = (e) => { f.q = e.target.value; const pos = e.target.selectionStart; render(); const el = view.querySelector('#q'); el.focus(); el.setSelectionRange(pos, pos); };
    bind('#cat', 'cat'); bind('#etat', 'etat');
    view.querySelector('#du').onchange = (e) => { f.du = e.target.value; };
    view.querySelector('#au').onchange = (e) => { f.au = e.target.value; };
    view.querySelector('#go').onclick = async () => {
      if (!f.du || !f.au) return toast('Indiquez le début et la fin de la période.');
      try { libres = new Set((await api('GET', `/machines/disponibles?du=${f.du}&au=${f.au}`)).map((m) => m.id)); render(); } catch (e) { fail(e); }
    };
    const clr = view.querySelector('#clr'); if (clr) clr.onclick = () => { libres = null; f.du = f.au = ''; render(); };
    const add = view.querySelector('#add'); if (add) add.onclick = () => form(null);
    const imp = view.querySelector('#imp'); if (imp) imp.onclick = importDialog;
    const lab = view.querySelector('#lab'); if (lab) lab.onclick = () => labelsDialog(rows.slice(0, 500).map((m) => m.code));
    view.querySelector('tbody').onclick = (e) => { const tr = e.target.closest('[data-id]'); if (tr) fiche(Number(tr.dataset.id)); };
  }

  // Dernier lieu saisi sur ce poste : pré-rempli à la création d'une machine.
  function lastLieu(v) {
    try { if (v === undefined) return localStorage.getItem('tq.machines.lieu') || ''; if (String(v).trim()) localStorage.setItem('tq.machines.lieu', String(v).trim()); } catch { /* stockage indisponible */ }
    return '';
  }
  const field = (k, label, v, extra = '') => `<label class="f">${label}<input data-k="${k}" value="${esc(v ?? '')}" ${extra}></label>`;
  function form(m) {
    const box = openModal(`<h2>${m ? 'Modifier la machine' : 'Nouvelle machine'}</h2>
      ${field('designation', 'Désignation *', m?.designation)}
      <div class="row">${field('categorie', 'Catégorie', m?.categorie, 'list="cats"')}${field('reference', 'Référence / n° de série', m?.reference)}</div>
      <div class="row">${field('marque', 'Marque', m?.marque)}${field('modele', 'Modèle', m?.modele)}</div>
      <div class="row">${field('poids_kg', 'Poids (kg)', m?.poids_kg, 'inputmode="decimal"')}${field('longueur_mm', 'Long. (mm)', m?.longueur_mm, 'inputmode="numeric"')}${field('largeur_mm', 'Larg. (mm)', m?.largeur_mm, 'inputmode="numeric"')}${field('hauteur_mm', 'Haut. (mm)', m?.hauteur_mm, 'inputmode="numeric"')}</div>
      <div class="row">${field('lieu', 'Lieu (atelier, étagère…)', m ? m.lieu : lastLieu())}
        <label class="f">État<select data-k="etat">${Object.entries(ETAT).map(([k, [n]]) => `<option value="${k}" ${(m?.etat || 'disponible') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
      <label class="f">Caractéristiques clés (puissance, course, capacité…)<textarea data-k="caracteristiques" rows="2">${esc(m?.caracteristiques || '')}</textarea></label>
      <label class="f">Notes<textarea data-k="notes" rows="2">${esc(m?.notes || '')}</textarea></label>
      <datalist id="cats">${[...new Set(machines.map((x) => x.categorie).filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <p class="err" id="err"></p><div class="row"><button class="btn primary" id="ok">Enregistrer</button><button class="btn" id="no">Annuler</button></div>`);
    box.querySelector('#no').onclick = closeModal;
    box.querySelector('#ok').onclick = async (ev) => {
      const body = {};
      box.querySelectorAll('[data-k]').forEach((el) => { body[el.dataset.k] = el.value; });
      ev.target.disabled = true;
      try {
        if (m) await api('PATCH', `/machines/${m.id}`, { ...body, version: m.version }); else { await api('POST', '/machines', body); lastLieu(body.lieu); }
        closeModal(); await load(); render(); toast('Machine enregistrée.');
      } catch (e) { box.querySelector('#err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  async function fiche(id) {
    let d;
    try { d = await api('GET', `/machines/${id}`); } catch (e) { return fail(e); }
    const m = d.machine;
    const box = openModal(`<h2>${esc(m.designation)} <span class="muted small">${esc(m.code)}</span></h2>
      <p><span class="badge ${ETAT[m.etat][1]}">${ETAT[m.etat][0]}</span> ${esc([m.categorie, m.marque, m.modele].filter(Boolean).join(' · '))}</p>
      <table><tbody>
        <tr><td class="muted">Poids</td><td>${m.poids_kg != null ? esc(num(Number(m.poids_kg))) + ' kg' : '—'}</td></tr>
        <tr><td class="muted">Dimensions</td><td>${esc(dims(m)) || '—'}</td></tr>
        <tr><td class="muted">Lieu</td><td>${esc(m.lieu || '—')}</td></tr>
        <tr><td class="muted">Référence</td><td>${esc(m.reference || '—')}</td></tr>
        ${m.caracteristiques ? `<tr><td class="muted">Caractéristiques</td><td style="white-space:pre-wrap">${esc(m.caracteristiques)}</td></tr>` : ''}
        ${m.notes ? `<tr><td class="muted">Notes</td><td style="white-space:pre-wrap">${esc(m.notes)}</td></tr>` : ''}</tbody></table>
      <h3 style="margin:14px 0 6px;font-size:15px">Indisponibilités et chantiers</h3>
      ${d.indispos.length || d.chantiers.length ? `<table><tbody>
        ${d.indispos.map((i) => `<tr><td><span class="badge warn">Indisponible</span></td><td>${esc(dayFr(i.debut))} → ${esc(dayFr(i.fin))}</td><td class="small">${esc(i.motif || '')}</td>
          <td style="text-align:right">${isManager() ? `<button class="btn small" data-del="${i.id}" aria-label="Supprimer">✕</button>` : ''}</td></tr>`).join('')}
        ${d.chantiers.map((c) => `<tr><td><span class="badge info">Chantier</span></td><td>${esc(dayFr(c.debut))} → ${esc(dayFr(c.fin))}</td><td class="small" colspan="2">${esc(c.nom)}${c.affaire ? ' · ' + esc(c.affaire) : ''}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted small">Rien de prévu.</p>'}
      ${isManager() ? `<div class="row" style="margin-top:8px;align-items:end"><label class="f">Du<input type="date" id="i-du"></label><label class="f">Au<input type="date" id="i-au"></label><label class="f grow">Motif<input id="i-motif" placeholder="Maintenance, prêt…"></label><button class="btn" id="i-add">Déclarer</button></div>` : ''}
      <p class="err" id="err"></p>
      <div class="row" style="margin-top:12px">${isManager() ? '<button class="btn" id="edit">Modifier la fiche</button><button class="btn" id="qr">Étiquette QR</button><button class="btn" id="arch">Retirer du parc</button>' : ''}<span class="grow"></span><button class="btn" id="close">Fermer</button></div>`);
    const err = (t) => { box.querySelector('#err').textContent = t; };
    box.querySelector('#close').onclick = closeModal;
    const again = async () => { await load(); render(); await fiche(id); };
    box.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => { try { await api('DELETE', `/machines/${id}/indispos/${b.dataset.del}`); await again(); } catch (e) { err(e.message); } }; });
    const addI = box.querySelector('#i-add');
    if (addI) addI.onclick = async () => {
      try { await api('POST', `/machines/${id}/indispos`, { debut: box.querySelector('#i-du').value, fin: box.querySelector('#i-au').value, motif: box.querySelector('#i-motif').value }); await again(); } catch (e) { err(e.message); }
    };
    const edit = box.querySelector('#edit'); if (edit) edit.onclick = () => form(m);
    const qr = box.querySelector('#qr'); if (qr) qr.onclick = () => labelsDialog([m.code]);
    const arch = box.querySelector('#arch');
    if (arch) arch.onclick = async () => {
      if (!confirm(`Retirer ${m.designation} du parc ? Elle n’apparaîtra plus dans les listes.`)) return;
      try { await api('PATCH', `/machines/${id}`, { actif: false, version: m.version }); closeModal(); await load(); render(); } catch (e) { err(e.message); }
    };
  }

  // ── Import de l'inventaire (Excel) : on montre d'abord ce qui serait fait, puis on confirme ──
  function importDialog() {
    const box = openModal(`<h2>Importer l’inventaire des machines</h2>
      <p class="muted">Fichier Excel (.xlsx), première feuille. Les colonnes sont reconnues par leur titre : <b>Désignation</b> (obligatoire), Référence / n° de série, Catégorie, Marque, Modèle, Poids, Longueur, Largeur, Hauteur, Lieu, État, Caractéristiques, Notes.
      Une machine déjà présente (même référence) est ignorée, sauf si vous cochez la mise à jour.</p>
      <p><a href="#" id="tpl">Télécharger un fichier modèle</a></p>
      <input type="file" id="f" accept=".xlsx"><label class="row small" style="margin-top:8px"><input type="checkbox" id="maj"> Mettre à jour les machines déjà présentes (même référence)</label>
      <div id="res"></div>
      <div class="row" style="margin-top:10px"><button class="btn" id="prev">Vérifier le fichier</button><button class="btn primary" id="go" disabled>Importer</button><button class="btn" id="no">Fermer</button></div>`);
    box.querySelector('#no').onclick = closeModal;
    box.querySelector('#tpl').onclick = (e) => { e.preventDefault(); download('/machines/modele.xlsx', 'modele-inventaire-machines.xlsx').catch(fail); };
    const send = async (apercu) => {
      const file = box.querySelector('#f').files[0];
      if (!file) { toast('Choisissez d’abord le fichier.'); return null; }
      const q = [apercu ? 'apercu=1' : '', box.querySelector('#maj').checked ? 'maj=1' : ''].filter(Boolean).join('&');
      return api('POST', `/machines/import${q ? '?' + q : ''}`, undefined, { raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
    };
    const show = (r) => {
      box.querySelector('#res').innerHTML = `<p><b>${r.crees}</b> à créer${r.apercu ? '' : 'é(s)'}${r.mis_a_jour ? `, ${r.mis_a_jour} mise(s) à jour` : ''}, ${r.ignores} ignorée(s) (déjà présentes)${r.erreurs.length ? `, <span class="err">${r.erreurs.length} erreur(s)</span>` : ''}.
        ${r.apercu && r.exemples.length ? `<br><span class="muted small">Par exemple : ${r.exemples.map(esc).join(', ')}…</span>` : ''}</p>${r.erreurs.map((x) => `<div class="small err">Ligne ${x.ligne} (${esc(x.designation)}) : ${esc(x.message)}</div>`).join('')}`;
    };
    box.querySelector('#prev').onclick = async () => {
      try { const r = await send(true); if (!r) return; show(r); box.querySelector('#go').disabled = !(r.crees || r.mis_a_jour); } catch (e) { box.querySelector('#res').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };
    box.querySelector('#go').onclick = async (ev) => {
      ev.target.disabled = true;
      try { const r = await send(false); show(r); await load(); render(); } catch (e) { box.querySelector('#res').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };
  }

  // ── Étiquettes QR : coller sur la machine ; le QR ouvre sa fiche sur le téléphone ──
  async function labelsDialog(codes) {
    const formats = await api('GET', '/machines/etiquettes/formats').catch(() => []);
    const box = openModal(`<h2>Étiquettes QR des machines</h2><p class="muted">${codes.length} machine(s). En scannant l’étiquette avec l’appareil photo du téléphone, on ouvre la fiche de la machine (poids, lieu, disponibilités).</p>
      <label class="f">Taille<select id="fmt">${formats.map((x) => `<option value="${esc(x.key)}" ${x.key === 'a4_8' ? 'selected' : ''}>${esc(x.nom)}</option>`).join('')}</select></label>
      <div class="row"><label class="f">Exemplaires de chaque<input id="copies" type="number" min="1" max="50" value="1"></label><label class="f">Commencer à la case n°<input id="depart" type="number" min="1" value="1"></label></div>
      <label class="row small"><input type="checkbox" id="traits"> Tracer les traits de découpe (papier ordinaire)</label><p class="err" id="err"></p>
      <div class="row"><button class="btn primary" id="ok">Télécharger le PDF</button><button class="btn" id="no">Fermer</button></div>`);
    box.querySelector('#no').onclick = closeModal;
    box.querySelector('#ok').onclick = async () => {
      const q = `codes=${codes.join(',')}&format=${box.querySelector('#fmt').value}&copies=${box.querySelector('#copies').value}&depart=${box.querySelector('#depart').value}${box.querySelector('#traits').checked ? '&traits=1' : ''}`;
      try { await download(`/machines/etiquettes.pdf?${q}`, 'etiquettes-machines.pdf'); toast('PDF téléchargé : imprimez-le à 100 %.', 5000); } catch (e) { box.querySelector('#err').textContent = e.message; }
    };
  }

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      me = (await api('GET', '/machines/me')).user;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      await load(); render();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
