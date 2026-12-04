// Phone pages for the EPI stock (data lives in QHSE): /m/epi (list), /m/epi/ID (opened by the QR stuck on the shelf):
// receive, take out, count (inventory). Only QHSE managers get here.
(() => {
  const { esc, api } = L;
  const app = document.getElementById('app');
  const when = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const PAGE = 60;

  const top = (title, back = '/m/epi') => `
    <div class="ph-top">
      <a href="${back}"><img src="/logo.png" alt="Tacquet"></a>
      <h2 class="grow" style="font-size:18px">${esc(title)}</h2>
      <a class="btn small" href="/m/accueil" aria-label="Accueil" style="text-decoration:none">🏠</a>
      <button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button>
      <button class="btn small" id="logout">Quitter</button>
    </div>`;
  function wireTop() {
    document.getElementById('theme')?.addEventListener('click', L.toggleTheme);
    document.getElementById('logout')?.addEventListener('click', async () => { await fetch('/m/logout', { method: 'POST' }); location.href = '/m/login'; });
  }
  const finish = (msg, sub) => {
    const overlay = document.createElement('div');
    overlay.className = 'done';
    overlay.innerHTML = `<div class="check">✓</div><div class="msg">${esc(msg)}</div><div class="sub">${esc(sub)}</div>`;
    document.body.appendChild(overlay);
    const go = () => location.reload();
    overlay.addEventListener('click', go);
    setTimeout(go, 2000);
  };
  const state = (a) => (a.quantite <= 0 ? ['Rupture', 'bad'] : a.quantite <= a.seuil ? ['Stock bas', 'warn'] : ['OK', 'ok']);
  const label = (a) => [a.taille && `taille ${a.taille}`, a.observation, a.ref].filter(Boolean).join(' · ');

  // ── List ───────────────────────────────────────────────
  async function list() {
    const all = await api('GET', '/epi/articles');
    const cats = [...new Set(all.map((a) => a.categorie))].sort();
    let q = '';
    let cat = '';
    let low = false;
    let shown = PAGE;
    app.innerHTML = `${top('Stock EPI')}
      <input type="search" id="q" placeholder="Rechercher (nom, taille, réf.)…" autocomplete="off" style="margin-top:10px">
      <div class="row" style="margin:8px 0"><select id="cat" class="grow"><option value="">Toutes les catégories</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select>
        <label class="row small"><input type="checkbox" id="low"> À réapprovisionner</label></div>
      <p class="muted small" id="count"></p><div id="rows"></div><button class="btn" id="more" hidden style="width:100%">Afficher la suite</button>`;
    wireTop();
    const draw = () => {
      const f = all.filter((a) => (!cat || a.categorie === cat) && (!low || a.quantite <= a.seuil)
        && (!q || norm(`${a.nom} ${a.taille || ''} ${a.observation || ''} ${a.ref || ''} ${a.categorie}`).includes(norm(q))));
      document.getElementById('count').textContent = `${f.length} EPI sur ${all.length}`;
      document.getElementById('rows').innerHTML = f.slice(0, shown).map((a) => {
        const [t, c] = state(a);
        return `<a class="card" href="/m/epi/${esc(a.id)}" style="display:block;text-decoration:none;color:inherit">
          <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><div><b>${esc(a.nom)}</b><div class="muted small">${esc(label(a)) || '&nbsp;'}</div><div class="muted small">${esc(a.categorie)}${a.localisation ? ' · ' + esc(a.localisation) : ''}</div></div>
          <div style="text-align:right"><div style="font-size:22px;font-weight:700">${a.quantite}</div><span class="badge ${c}">${t}</span></div></div></a>`;
      }).join('') || '<p class="muted">Aucun EPI.</p>';
      document.getElementById('more').hidden = f.length <= shown;
    };
    document.getElementById('q').oninput = (e) => { q = e.target.value; shown = PAGE; draw(); };
    document.getElementById('cat').onchange = (e) => { cat = e.target.value; shown = PAGE; draw(); };
    document.getElementById('low').onchange = (e) => { low = e.target.checked; shown = PAGE; draw(); };
    document.getElementById('more').onclick = () => { shown += PAGE; draw(); };
    draw();
  }

  // ── One article (QR) ───────────────────────────────────
  async function article(id) {
    const { article: a, historique } = await api('GET', `/epi/articles/${encodeURIComponent(id)}`);
    const [t, c] = state(a);
    const detail = (h) => {
      const ap = h.apres || {};
      const av = h.avant || {};
      const d = (ap.quantite ?? 0) - (av.quantite ?? 0);
      const base = h.action === 'INVENTAIRE' ? `Inventaire : ${av.quantite} → ${ap.quantite}` : h.action === 'ATTRIBUTION' ? `Attribué à ${esc(ap.personnel || '—')} (${d})` : h.action === 'RETOUR' ? `Retour de ${esc(ap.personnel || '—')} (+${d})`
        : h.action === 'CRÉATION' ? `Créé : ${ap.quantite}` : (av.quantite !== undefined && ap.quantite !== undefined) ? `${av.quantite} → ${ap.quantite} (${d > 0 ? '+' : ''}${d})` : esc(h.action);
      return `${base}${ap.par ? ` · ${esc(ap.par)}` : ''}${ap.note ? ` · ${esc(ap.note)}` : ''}`;
    };
    const page = () => {
      app.innerHTML = `${top('Stock EPI')}
        <div class="card"><div style="font-size:20px;font-weight:700">${esc(a.nom)}</div>
          <div class="muted">${esc(label(a))}</div><div class="muted small">${esc(a.categorie)}${a.localisation ? ' · ' + esc(a.localisation) : ''}</div>
          <div class="row" style="margin-top:10px;align-items:baseline"><span style="font-size:44px;font-weight:700">${a.quantite}</span><span class="muted">${esc(a.unite)}</span><span class="badge ${c}">${t}</span></div>
          <div class="muted small">Seuil d’alerte : ${a.seuil}</div></div>
        <button class="big put" id="in">＋ Entrée (réception)</button>
        <button class="big take" id="out">− Sortie</button>
        <button class="big inv" id="count">🔢 Inventaire : compter</button>
        <a class="btn" href="/m/epi" style="display:block;text-align:center;text-decoration:none;margin:8px 0">Voir tout le stock EPI</a>
        <p class="muted small" style="margin-top:16px">Derniers mouvements</p>
        ${historique.length ? historique.map((h) => `<div class="card small"><div>${detail(h)}</div><div class="muted">${esc(when(h.date))}</div></div>`).join('') : '<p class="muted small">Aucun.</p>'}`;
      wireTop();
      document.getElementById('in').onclick = () => sheet('in');
      document.getElementById('out').onclick = () => sheet('out');
      document.getElementById('count').onclick = () => sheet('count');
    };
    const CFG = {
      in: { type: 'entree', title: 'Entrée de stock', lab: 'Quantité reçue', ok: 'Valider l’entrée', cls: 'put', msg: 'Entrée enregistrée', noteLab: 'Commentaire (facultatif : n° de livraison…)' },
      out: { type: 'sortie', title: 'Sortie de stock', lab: 'Quantité sortie', ok: 'Valider la sortie', cls: 'take', msg: 'Sortie enregistrée', noteLab: 'Pour qui / pourquoi (facultatif)' },
      count: { type: 'inventaire', title: 'Inventaire', lab: 'Quantité réellement comptée', ok: 'Enregistrer le comptage', cls: 'inv', msg: 'Comptage enregistré', noteLab: 'Commentaire (facultatif)' },
    };
    function sheet(kind) {
      const k = CFG[kind];
      app.innerHTML = `${top(k.title, `/m/epi/${esc(a.id)}`)}<div class="sheet-title">${esc(k.title)}</div><div class="muted">${esc(a.nom)} ${esc(label(a))} · en stock : <b>${a.quantite}</b></div>
        <label class="f" style="margin-top:12px">${k.lab}<input id="q" type="text" inputmode="numeric" autocomplete="off" style="font-size:28px !important;font-weight:700;text-align:center"></label>
        <label class="f">${k.noteLab}<input type="text" id="note" autocomplete="off"></label>
        <p class="err" id="err" role="alert"></p><button class="big ${k.cls}" id="ok">${k.ok}</button><button class="big neutral" id="cancel">Annuler</button>`;
      wireTop();
      document.getElementById('cancel').onclick = page;
      document.getElementById('q').focus();
      document.getElementById('ok').onclick = async (ev) => {
        document.getElementById('err').textContent = '';
        ev.target.disabled = true;
        try {
          const r = await api('POST', `/epi/articles/${encodeURIComponent(a.id)}/mouvement`, { type: k.type, quantite: document.getElementById('q').value, note: document.getElementById('note').value });
          finish(k.msg, `${r.nom} : ${r.avant} → ${r.quantite}`);
        } catch (e) { document.getElementById('err').textContent = e.message; ev.target.disabled = false; }
      };
    }
    page();
  }

  const id = location.pathname.replace(/^\/m\/epi\/?/, '').split('/')[0];
  (id ? article(id) : list()).catch((e) => {
    if (e.status === 401) { location.href = `/m/login?next=${encodeURIComponent(location.pathname)}`; return; }
    app.innerHTML = `${top('Stock EPI')}<p class="err">${esc(e.message)}</p><a class="btn" href="/m/epi">Retour</a>`;
    wireTop();
  });
})();
