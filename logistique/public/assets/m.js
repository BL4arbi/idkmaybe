// Phone pages: /m (search), /m/article/CODE (opened by the QR), /m/emplacement/CODE.
(() => {
  const { esc, num, api, uuid } = L;
  const app = document.getElementById('app');
  let me;

  const top = (title) => `
    <div class="ph-top">
      <a href="/m"><img src="/logo.png" alt="Tacquet"></a>
      <h2 class="grow" style="font-size:18px">${esc(title)}</h2>
      <a class="btn small" href="/m/accueil" aria-label="Accueil" style="text-decoration:none">🏠</a>
      <button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button>
      <button class="btn small" id="logout">Quitter</button>
    </div>`;

  function wireTop() {
    document.getElementById('theme')?.addEventListener('click', L.toggleTheme);
    document.getElementById('logout')?.addEventListener('click', async () => {
      await fetch('/m/logout', { method: 'POST' });
      location.href = '/m/login';
    });
  }

  const articleCard = (a) => `
    <a class="card row" href="/m/article/${esc(a.code)}" style="flex-wrap:nowrap">
      ${L.thumb(a, 'lg')}
      <div class="grow" style="min-width:0">
        <div class="t">${esc(a.nom)}</div>
        <div class="muted small">${esc(a.code)}${a.emplacement_defaut_chemin ? ' · ' + esc(a.emplacement_defaut_chemin) : ''}</div>
      </div>
      <div style="text-align:right">
        <div class="q">${num(a.total)} <span class="muted small">${esc(a.unite)}</span></div>
        ${a.a_commander ? '<span class="badge warn">à commander</span>' : a.en_commande > 0 ? `<span class="badge info">${num(a.en_commande)} attendus</span>` : ''}
      </div>
    </a>`;

  // ── Home: tout le stock (recherche instantanée) + mes derniers articles ──
  async function home() {
    app.innerHTML = `${top('Stock')}
      <input type="search" id="q" placeholder="Nom, code (C00042)…" autocomplete="off" aria-label="Rechercher un article">
      <div id="list"><p class="muted" style="margin-top:16px">Chargement du stock…</p></div>
      ${me.apps?.includes('vehicules') ? '<a class="big neutral" href="/m/vehicules" style="text-align:center;text-decoration:none;margin-top:18px">🚗 Aller aux véhicules</a>' : ''}`;
    wireTop();
    const list = document.getElementById('list');
    const q = document.getElementById('q');
    // Tout le stock est chargé une fois, la recherche se fait ensuite sur le téléphone (rien à attendre).
    const [all, mine] = await Promise.all([api('GET', '/articles'), api('GET', '/mes-articles').catch(() => [])]);
    const PAGE = 60;
    let shown = PAGE;
    const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const draw = () => {
      const v = norm(q.value.trim());
      if (v) {
        const rows = all.filter((a) => `${norm(a.nom)} ${norm(a.code)} ${norm(a.ref_fournisseur)}`.includes(v));
        list.innerHTML = rows.length ? `<p class="muted small" style="margin:14px 0 0">${rows.length} article${rows.length > 1 ? 's' : ''} trouvé${rows.length > 1 ? 's' : ''}</p>${rows.slice(0, 200).map(articleCard).join('')}` : '<p class="muted" style="margin-top:16px">Aucun article trouvé.</p>';
        return;
      }
      const page = all.slice(0, shown);
      list.innerHTML = (mine.length ? `<p class="muted small" style="margin:14px 0 0">Mes derniers articles</p>${mine.slice(0, 5).map(articleCard).join('')}` : '')
        + `<p class="muted small" style="margin:18px 0 0">Tout le stock (${all.length} article${all.length > 1 ? 's' : ''})</p>`
        + (page.length ? page.map(articleCard).join('') : '<p class="muted" style="margin-top:16px">Le stock est vide.</p>')
        + (all.length > shown ? `<button class="big neutral" id="more" style="font-size:16px">Afficher la suite (${all.length - shown} de plus)</button>` : '');
      document.getElementById('more')?.addEventListener('click', () => { shown += PAGE; draw(); });
    };
    q.addEventListener('input', draw);
    draw();
  }

  // ── Article page ───────────────────────────────────────
  async function article(code) {
    const params = new URLSearchParams(location.search);
    let data;
    let emps;
    let waiting = [];
    try {
      [data, emps, waiting] = await Promise.all([api('GET', '/articles/' + encodeURIComponent(code)), api('GET', '/emplacements'), api('GET', '/commandes/en-attente/' + encodeURIComponent(code)).catch(() => [])]);
    } catch (e) {
      app.innerHTML = `${top('Stock')}<p class="err">${esc(e.message)}</p><a class="big neutral" href="/m" style="text-align:center;text-decoration:none">Rechercher un article</a>`;
      return wireTop();
    }
    emps = emps.filter((e) => e.actif);
    const a = data.article;
    const isManager = me.role === 'gestionnaire';
    const stockAt = (id) => data.par_emplacement.find((p) => p.emplacement_id === id)?.quantite || 0;
    // Place proposed: scanned location, else the one used last, else the default, else where there is some.
    let emp = Number(params.get('emp')) || data.dernier_emplacement_id || a.emplacement_defaut_id || data.par_emplacement[0]?.emplacement_id || emps[0]?.id;

    const render = () => {
      app.innerHTML = `${top(a.code)}
        <div class="hero">
          ${a.photo ? `<img class="photo" src="/api/articles/${esc(a.code)}/photo?v=${encodeURIComponent(a.photo)}" alt="${esc(a.nom)}">`
            : `<label class="photo-none" ${isManager ? '' : 'style="pointer-events:none"'}>${isManager ? '📷 Ajouter une photo<input type="file" accept="image/*" capture="environment" id="pic" hidden>' : 'Pas de photo'}</label>`}
          <div class="grow" style="min-width:0">
            <h1 style="font-size:22px">${esc(a.nom)}</h1>
            <div class="muted small">${esc(a.code)}${a.ref_fournisseur ? ' · réf. ' + esc(a.ref_fournisseur) : ''}</div>
            ${a.a_commander ? '<span class="badge warn">à commander</span>' : ''}
            ${a.actif ? '' : '<span class="badge off">désactivé</span>'}
          </div>
        </div>
        ${a.description ? `<p class="muted">${esc(a.description)}</p>` : ''}
        ${isManager && a.photo ? '<label class="muted small" style="display:inline-block;margin-bottom:8px;text-decoration:underline">📷 Changer la photo<input type="file" accept="image/*" capture="environment" id="pic" hidden></label>' : ''}
        <label class="f">Emplacement
          <select id="emp">${emps.map((e) => `<option value="${e.id}" ${e.id === emp ? 'selected' : ''}>${esc(e.chemin)}${stockAt(e.id) ? ' — ' + num(stockAt(e.id)) + ' ' + esc(a.unite) : ''}</option>`).join('')}</select>
        </label>
        <div class="stockbox">
          <div><b>${num(stockAt(emp))}</b><span class="muted small">ici (${esc(a.unite)})</span></div>
          <div><b>${num(data.total)}</b><span class="muted small">au total${a.seuil_alerte !== null ? ' · seuil ' + num(a.seuil_alerte) : ''}</span></div>
        </div>
        ${waiting.map((w) => `<div class="card" style="border-color:var(--info)"><span class="badge info">${num(w.quantite_commandee - w.quantite_recue)} ${esc(a.unite)} attendus</span> <span class="small">${esc(w.code)} chez ${esc(w.fournisseur_nom)}${w.date_attendue ? ', prévus le ' + new Date(String(w.date_attendue).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR') : ''}</span>
          ${a.actif ? `<button class="big put" data-recv="${w.ligne_id}" data-rest="${w.quantite_commandee - w.quantite_recue}" style="margin-bottom:0">Réceptionner ${num(w.quantite_commandee - w.quantite_recue)}</button>` : ''}</div>`).join('')}
        ${a.actif ? `
        <button class="big take" data-act="sortie">Prendre</button>
        <button class="big put" data-act="entree">Remettre</button>
        ${isManager ? '<button class="big inv" data-act="inventaire">Inventaire</button>' : ''}` : ''}
        ${data.mouvements.length ? `<p class="muted small" style="margin-top:18px">Derniers mouvements</p>` + data.mouvements.slice(0, 5).map((m) =>
          `<div class="small" style="padding:4px 0;border-bottom:1px solid var(--border)">${esc(L.date(m.created_at))} · ${esc(m.created_by_nom)} · <b>${esc(label(m))}</b> ${num(m.quantite)}${m.commentaire ? ' · ' + esc(m.commentaire) : ''}</div>`).join('') : ''}`;
      wireTop();
      document.getElementById('pic')?.addEventListener('change', async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        try {
          const blob = await L.shrink(f);
          const r = await api('POST', `/articles/${a.id}/photo`, undefined, { raw: blob, headers: { 'Content-Type': blob.type } });
          a.photo = r.photo;
          L.toast('Photo enregistrée');
          render();
        } catch (er) { L.toast(er.message, 4500); }
      });
      document.getElementById('emp').addEventListener('change', (e) => { emp = Number(e.target.value); render(); });
      app.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => sheet(b.dataset.act)));
      app.querySelectorAll('[data-recv]').forEach((b) => b.addEventListener('click', () => sheet('entree', { ligne: Number(b.dataset.recv), rest: Number(b.dataset.rest) })));
    };

    const label = (m) => ({ entree: 'Entrée', sortie: 'Sortie', transfert: 'Transfert', inventaire: 'Inventaire', correction: 'Correction' }[m.type]);

    // The action sheet: quantity, place, comment, Valider.
    const sheet = (type, recv) => {
      const titles = { sortie: 'Prendre', entree: recv ? 'Réceptionner la commande' : 'Remettre', inventaire: 'Inventaire' };
      const clientId = uuid(); // kept across retries: a resend never records twice
      let qty = type === 'inventaire' ? stockAt(emp) : recv ? recv.rest : 1;
      const step = a.unite === 'L' || a.unite === 'm' ? 0.5 : 1;
      app.innerHTML = `${top(a.code)}
        <div class="sheet-title">${titles[type]}</div>
        <div class="muted">${esc(a.nom)}</div>
        <label class="f" style="margin-top:12px">Emplacement
          <select id="semp">${(type === 'sortie' ? emps.filter((e) => stockAt(e.id) > 0) : emps).map((e) => `<option value="${e.id}" ${e.id === emp ? 'selected' : ''}>${esc(e.chemin)}${stockAt(e.id) ? ' — ' + num(stockAt(e.id)) + ' ' + esc(a.unite) : ''}</option>`).join('')}</select>
        </label>
        <div class="muted small">${type === 'inventaire' ? 'Quantité comptée :' : 'Quantité :'} (${esc(a.unite)})</div>
        <div class="stepper">
          <button id="minus" aria-label="Moins">−</button>
          <input id="qty" type="text" inputmode="decimal" value="${num(qty).replace(/ | /g, '')}" aria-label="Quantité">
          <button id="plus" aria-label="Plus">+</button>
        </div>
        <label class="f">Commentaire (facultatif)<input type="text" id="com" placeholder="chantier 24-05-0339" autocomplete="off"></label>
        <p class="err" id="err" role="alert"></p>
        <button class="big ${type === 'sortie' ? 'take' : type === 'entree' ? 'put' : 'inv'}" id="ok">Valider</button>
        <button class="big neutral" id="cancel">Annuler</button>`;
      wireTop();
      const input = document.getElementById('qty');
      const read = () => Number(input.value.replace(',', '.'));
      const set = (n) => { input.value = String(Math.max(0, Math.round(n * 1000) / 1000)).replace('.', ','); };
      document.getElementById('minus').onclick = () => set((read() || 0) - step);
      document.getElementById('plus').onclick = () => set((read() || 0) + step);
      document.getElementById('cancel').onclick = render;
      document.getElementById('semp').onchange = (e) => {
        emp = Number(e.target.value);
        if (type === 'inventaire') set(stockAt(emp));
      };
      const ok = document.getElementById('ok');
      const err = document.getElementById('err');
      ok.onclick = async () => {
        err.textContent = '';
        const q = read();
        const where = Number(document.getElementById('semp').value);
        if (!Number.isFinite(q) || q < 0 || (q === 0 && type !== 'inventaire')) { err.textContent = 'Indiquez une quantité.'; return; }
        if (!where) { err.textContent = 'Choisissez un emplacement.'; return; }
        ok.disabled = true;
        emp = where;
        try {
          const body = { article: a.code, type, quantite: q, commentaire: document.getElementById('com').value, source: 'telephone', client_id: clientId };
          if (type === 'sortie') body.origine = where; else body.dest = where;
          if (recv) body.commande_ligne_id = recv.ligne;
          const r = await api('POST', '/mouvements', body);
          lastRecv = !!recv;
          done(type, q, r);
        } catch (e) {
          err.textContent = e.message;
          ok.disabled = false;
        }
      };
    };

    let lastRecv = false;
    const done = (type, q, r) => {
      const verb = { sortie: 'Pris', entree: waiting.length && lastRecv ? 'Reçu' : 'Remis', inventaire: 'Inventaire' }[type];
      const msg = type === 'inventaire' ? `Inventaire : ${num(q)} ${a.unite}` : `${verb} : ${num(q)} ${a.unite}`;
      const left = r.par_emplacement.find((p) => p.emplacement_id === emp)?.quantite || 0;
      const overlay = document.createElement('div');
      overlay.className = 'done';
      overlay.innerHTML = `<div class="check">✓</div><div class="msg">${esc(msg)}</div>
        <div class="sub">${esc(a.nom)}<br>Il en reste ${num(left)} ici · ${num(r.total)} au total</div>`;
      document.body.appendChild(overlay);
      const finish = () => { location.href = `/m/article/${a.code}?emp=${emp}`; };
      overlay.addEventListener('click', finish);
      setTimeout(finish, 2200);
    };

    render();
  }

  // ── Location page (QR of a shelf/cabinet) ──────────────
  async function emplacement(code) {
    let page;
    try { page = await api('GET', '/emplacements/' + encodeURIComponent(code)); } catch (e) {
      app.innerHTML = `${top('Stock')}<p class="err">${esc(e.message)}</p>`;
      return wireTop();
    }
    const { emplacement: e, contenu } = page;
    const isManager = me.role === 'gestionnaire';
    const view = () => {
      app.innerHTML = `${top(e.code)}
        <h1 style="font-size:22px">${esc(e.chemin)}</h1>
        <p class="muted small">Touchez un article pour prendre ou remettre ici.</p>
        ${contenu.length ? contenu.map((c) => `
          <a class="card row" href="/m/article/${esc(c.code)}?emp=${e.id}" style="flex-wrap:nowrap">
            <div class="grow t">${esc(c.nom)}<div class="muted small">${esc(c.code)}</div></div>
            <div class="q">${num(c.quantite)} <span class="muted small">${esc(c.unite)}</span></div>
          </a>`).join('') : '<p class="muted">Rien en stock ici.</p>'}
        ${isManager ? '<button class="big inv" id="inv">Inventaire de cet emplacement</button>' : ''}`;
      wireTop();
      document.getElementById('inv')?.addEventListener('click', inventory);
    };

    const inventory = () => {
      app.innerHTML = `${top(e.code)}
        <div class="sheet-title">Inventaire</div><div class="muted">${esc(e.chemin)}</div>
        <p class="muted small">Indiquez la quantité comptée. Les lignes inchangées ne créent aucun mouvement.</p>
        ${contenu.map((c, i) => `<div class="invrow"><div class="grow"><b>${esc(c.nom)}</b><div class="muted small">${esc(c.code)} · attendu ${num(c.quantite)} ${esc(c.unite)}</div></div>
          <input type="text" inputmode="decimal" data-i="${i}" value="${num(c.quantite).replace(/ | /g, '')}" aria-label="Compté ${esc(c.nom)}"></div>`).join('')}
        <p class="err" id="err" role="alert"></p>
        <button class="big inv" id="save">Enregistrer l’inventaire</button>
        <button class="big neutral" id="cancel">Annuler</button>`;
      wireTop();
      document.getElementById('cancel').onclick = view;
      const ids = contenu.map(() => uuid());
      document.getElementById('save').onclick = async (ev) => {
        const err = document.getElementById('err');
        err.textContent = '';
        ev.target.disabled = true;
        let changed = 0;
        try {
          for (const input of app.querySelectorAll('[data-i]')) {
            const c = contenu[Number(input.dataset.i)];
            const q = Number(input.value.replace(',', '.'));
            if (!Number.isFinite(q) || q < 0) throw new Error(`Quantité invalide pour ${c.nom}.`);
            if (q === c.quantite) continue;
            await api('POST', '/mouvements', { article: c.code, type: 'inventaire', quantite: q, dest: e.id, source: 'telephone', client_id: ids[Number(input.dataset.i)], commentaire: 'Inventaire de l’emplacement' });
            c.quantite = q;
            changed++;
          }
          L.toast(changed ? `${changed} ligne(s) corrigée(s)` : 'Aucun écart : tout est conforme');
          setTimeout(() => location.reload(), 900);
        } catch (ex) {
          err.textContent = ex.message;
          ev.target.disabled = false;
        }
      };
    };
    view();
  }

  (async () => {
    try {
      me = (await api('GET', '/me')).user;
      const parts = location.pathname.split('/').filter(Boolean); // ['m', 'article', 'C00042']
      if (parts[1] === 'article') await article(parts[2]);
      else if (parts[1] === 'emplacement') await emplacement(parts[2]);
      else await home();
    } catch (e) {
      if (e.status !== 401) app.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  })();
})();
