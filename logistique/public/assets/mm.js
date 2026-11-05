// Phone pages for raw material: /m/matiere (list, requests), /m/piece/CODE (opened by the QR stuck on a bar or sheet).
(() => {
  const { esc, num, api, uuid } = L;
  const app = document.getElementById('app');
  let me;
  const when = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const STATUT = { demandee: ['À traiter', 'warn'], validee: ['Validée', 'info'], commandee: ['Commandée', 'info'], recue: ['Reçue', 'ok'], refusee: ['Refusée', 'bad'], annulee: ['Annulée', 'off'] };
  const isManager = () => me.role === 'gestionnaire';
  const isBuyer = () => me.role === 'gestionnaire' || me.role === 'achat';

  const top = (title, back = '/m/matiere') => `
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
  const finish = (msg, sub, next) => {
    const overlay = document.createElement('div');
    overlay.className = 'done';
    overlay.innerHTML = `<div class="check">✓</div><div class="msg">${esc(msg)}</div><div class="sub">${esc(sub)}</div>`;
    document.body.appendChild(overlay);
    const go = () => (next ? (location.href = next) : location.reload());
    overlay.addEventListener('click', go);
    setTimeout(go, 2200);
  };
  // Generic full-screen form: body, then an OK button that runs onOk (errors are shown, button re-enabled).
  function sheet(title, sub, body, onOk, okClass, okLabel, cancel) {
    app.innerHTML = `${top(title)}<div class="sheet-title">${esc(title)}</div><div class="muted">${sub}</div>${body}
      <p class="err" id="err" role="alert"></p><button class="big ${okClass}" id="ok">${esc(okLabel)}</button><button class="big neutral" id="cancel">Annuler</button>`;
    wireTop();
    document.getElementById('cancel').onclick = cancel;
    document.getElementById('ok').onclick = async (ev) => {
      document.getElementById('err').textContent = '';
      ev.target.disabled = true;
      try { await onOk(); } catch (e) { document.getElementById('err').textContent = e.message; ev.target.disabled = false; }
    };
  }

  // ── Liste des matières ─────────────────────────────────
  async function home() {
    const [list, resume] = await Promise.all([api('GET', '/matiere/matieres'), api('GET', '/matiere/resume')]);
    app.innerHTML = `${top('Stock matière')}
      <input type="search" id="q" placeholder="Rechercher une matière…" autocomplete="off" aria-label="Rechercher une matière">
      <div id="list"></div>
      <a class="big neutral" href="/m/matiere?demandes=1" style="text-align:center;text-decoration:none;margin-top:14px">📋 Mes demandes${resume.demandes_en_cours ? ` (${resume.demandes_en_cours} en cours)` : ''}${isBuyer() && resume.demandes_a_traiter ? ` · ${resume.demandes_a_traiter} à traiter` : ''}</a>
      <a class="big take" href="/m/matiere?demander=1" style="text-align:center;text-decoration:none">＋ Demander de la matière</a>`;
    wireTop();
    const draw = () => {
      const q = document.getElementById('q').value.toLowerCase();
      const rows = list.filter((x) => `${x.nom} ${x.nuance || ''} ${x.forme || ''} ${x.dimensions || ''}`.toLowerCase().includes(q));
      document.getElementById('list').innerHTML = rows.length ? rows.map((x) => `
        <a class="card row" href="/m/matiere?m=${x.id}" style="flex-wrap:nowrap">
          <div class="grow"><div class="t">${esc(x.nom)}</div><div class="muted small">${x.nb_pieces} morceau(x)${x.nb_chutes ? ` dont ${x.nb_chutes} chute(s)` : ''}</div></div>
          <div style="text-align:right"><div class="q">${num(x.total)} <span class="muted small">${esc(x.unite)}</span></div>${x.a_commander ? '<span class="badge bad">à commander</span>' : ''}</div>
        </a>`).join('') : '<p class="muted">Aucune matière trouvée.</p>';
    };
    draw();
    document.getElementById('q').oninput = draw;
  }

  // ── Une matière : ses morceaux ─────────────────────────
  async function matiere(id) {
    const d = await api('GET', `/matiere/matieres/${id}`);
    const x = d.matiere;
    app.innerHTML = `${top(x.nom)}
      <div class="card"><div class="muted small">${esc([x.nuance, x.forme, x.dimensions].filter(Boolean).join(' · '))}</div>
        <div style="font-size:26px;font-weight:700;color:var(--text-h)">${num(x.total)} <span class="muted small">${esc(x.unite)} en stock</span></div>${x.a_commander ? '<span class="badge bad">à commander</span>' : ''}</div>
      ${x.fournisseurs.length ? `<div class="card small"><b>Fournisseur(s)</b><br>${x.fournisseurs.map((f) => `${esc(f.nom)}${f.tel ? ` · <a href="tel:${esc(f.tel)}">${esc(f.tel)}</a>` : ''}`).join('<br>')}</div>` : ''}
      <h3 class="muted small" style="margin-top:14px">MORCEAUX EN STOCK</h3>
      ${d.pieces.length ? d.pieces.map((p) => `<a class="card row" href="/m/piece/${esc(p.code)}" style="flex-wrap:nowrap"><div class="grow"><div class="t">${esc(p.code)}${p.statut === 'chute' ? ' <span class="badge warn">chute</span>' : ''}</div><div class="muted small">${esc(p.emplacement || 'sans emplacement')}${p.n_coulee ? ' · coulée ' + esc(p.n_coulee) : ''}</div></div><div class="q">${num(p.restante)} <span class="muted small">${esc(p.unite)}</span></div></a>`).join('') : '<p class="muted">Plus rien en stock.</p>'}
      <a class="big take" href="/m/matiere?demander=1&m=${x.id}" style="text-align:center;text-decoration:none;margin-top:14px">＋ En demander</a>`;
    wireTop();
  }

  // ── Un morceau (QR) : retirer ──────────────────────────
  async function piece(code) {
    const d = await api('GET', `/matiere/pieces/${code}`);
    const p = d.piece;
    const render = () => {
      app.innerHTML = `${top(p.code)}
        <div class="card"><div class="t">${esc(p.matiere_nom)}${p.statut === 'chute' ? ' <span class="badge warn">chute</span>' : ''}</div>
          <div class="muted small">${esc([p.nuance, p.forme, p.dimensions].filter(Boolean).join(' · '))}</div>
          <div style="font-size:34px;font-weight:700;color:var(--text-h);margin:6px 0">${p.statut === 'epuise' ? 'Épuisé' : `${num(p.restante)} <span class="muted small">${esc(p.unite)} restant</span>`}</div>
          <div class="muted small">sur ${num(p.initiale)} · ${esc(p.emplacement || 'sans emplacement')}${p.n_coulee ? ' · coulée ' + esc(p.n_coulee) : ''}</div></div>
        ${p.statut !== 'epuise' ? '<button class="big take" id="take">✂️ J’ai retiré de la matière</button>' : ''}
        ${isManager() && p.statut !== 'epuise' ? '<button class="big neutral" id="fix">Corriger le reste (mesuré)</button>' : ''}
        <a class="big neutral" href="/m/matiere?m=${p.matiere_id}" style="text-align:center;text-decoration:none">Voir cette matière</a>
        <h3 class="muted small" style="margin-top:14px">DERNIERS MOUVEMENTS</h3>
        ${d.mouvements.slice(0, 8).map((x) => `<div class="card small"><b>${x.delta > 0 ? '+' : ''}${num(x.delta)} ${esc(p.unite)}</b> · ${esc(x.user_nom)}<br><span class="muted">${esc(when(x.created_at))}${x.affaire ? ' · ' + esc(x.affaire) : ''}${x.commentaire ? ' · ' + esc(x.commentaire) : ''}</span></div>`).join('')}`;
      wireTop();
      document.getElementById('take')?.addEventListener('click', takeSheet);
      document.getElementById('fix')?.addEventListener('click', fixSheet);
    };
    const takeSheet = () => {
      const clientId = uuid();
      sheet('Retirer de la matière', `${esc(p.code)} · ${esc(p.matiere_nom)} · il reste ${num(p.restante)} ${esc(p.unite)}`,
        `<label class="f" style="margin-top:12px">Quantité retirée (${esc(p.unite)})<input id="q" type="text" inputmode="decimal" autocomplete="off" style="font-size:28px !important;font-weight:700;text-align:center"></label>
         <button class="btn" id="all" style="margin-bottom:8px">Tout prendre (${num(p.restante)})</button>
         <label class="f">N° d’affaire / pour quoi (facultatif)<input type="text" id="aff" autocomplete="off"></label>
         <label class="f">Commentaire (facultatif)<input type="text" id="com" autocomplete="off"></label>`,
        async () => {
          const r = await api('POST', `/matiere/pieces/${p.code}/prelevement`, { quantite: document.getElementById('q').value, affaire: document.getElementById('aff').value, commentaire: document.getElementById('com').value, client_id: clientId, source: 'telephone' });
          const left = r.piece;
          finish('Retrait enregistré', left.statut === 'epuise' ? 'Morceau épuisé' : `Il reste ${num(left.restante)} ${left.unite}${left.statut === 'chute' ? ' (chute)' : ''}`);
        }, 'take', 'Valider le retrait', render);
      document.getElementById('all').onclick = () => { document.getElementById('q').value = String(p.restante).replace('.', ','); };
      document.getElementById('q').focus();
    };
    const fixSheet = () => sheet('Corriger le reste', `${esc(p.code)} · actuellement ${num(p.restante)} ${esc(p.unite)}`,
      `<label class="f" style="margin-top:12px">Reste réel mesuré (${esc(p.unite)})<input id="r" type="text" inputmode="decimal" autocomplete="off" style="font-size:28px !important;font-weight:700;text-align:center"></label>
       <label class="f">Pourquoi (obligatoire)<input type="text" id="why" autocomplete="off"></label>`,
      async () => {
        await api('POST', `/matiere/pieces/${p.code}/correction`, { restant: document.getElementById('r').value, commentaire: document.getElementById('why').value });
        finish('Reste corrigé', `${p.code}`);
      }, 'put', 'Corriger', render);
    render();
  }

  // ── Demandes ───────────────────────────────────────────
  async function mesDemandes() {
    const rows = await api('GET', '/matiere/demandes');
    app.innerHTML = `${top(isBuyer() ? 'Demandes' : 'Mes demandes')}
      ${rows.length ? rows.map((d) => `<div class="card"><div class="row" style="justify-content:space-between"><b>${esc(d.libelle)}</b><span class="badge ${STATUT[d.statut][1]}">${STATUT[d.statut][0]}</span></div>
        <div class="small">${num(d.qte)} ${esc(d.unite || '')}${d.urgence === 'urgente' ? ' · <span class="badge bad">urgent</span>' : ''}${d.affaire ? ' · ' + esc(d.affaire) : ''}</div>
        <div class="muted small">${esc(d.code)} · ${esc(when(d.created_at))}${isBuyer() ? ' · ' + esc(d.demandeur_nom) : ''}${d.fournisseur ? ' · ' + esc(d.fournisseur) : ''}${d.reference ? ' · réf. ' + esc(d.reference) : ''}</div>
        ${d.date_attendue && ['validee', 'commandee'].includes(d.statut) ? `<div class="small" style="color:var(--info)">🚚 Livraison prévue le ${esc(new Date(d.date_attendue + 'T12:00:00').toLocaleDateString('fr-FR'))}</div>` : ''}
        ${d.reponse ? `<div class="small" style="color:var(--info)">↳ ${esc(d.reponse)}</div>` : ''}
        ${['demandee', 'validee'].includes(d.statut) && (isBuyer() || d.demandeur_id === me.id) ? `<button class="btn small" data-cancel="${d.id}" style="margin-top:6px">Annuler la demande</button>` : ''}</div>`).join('') : '<p class="muted">Aucune demande.</p>'}
      <a class="big take" href="/m/matiere?demander=1" style="text-align:center;text-decoration:none">＋ Demander de la matière</a>`;
    wireTop();
    app.onclick = async (e) => {
      const b = e.target.closest('[data-cancel]');
      if (!b || !confirm('Annuler cette demande ?')) return;
      try { await api('POST', `/matiere/demandes/${b.dataset.cancel}/annuler`, {}); location.reload(); } catch (er) { L.toast(er.message, 4500); }
    };
  }

  async function demander(matiereId) {
    const list = await api('GET', '/matiere/matieres');
    sheet('Demander de la matière', 'Le gestionnaire reçoit votre demande et la commande.',
      `<label class="f" style="margin-top:12px">Matière<select id="mat"><option value="">— choisir —</option>${list.map((x) => `<option value="${x.id}" data-u="${esc(x.unite)}" ${x.id === matiereId ? 'selected' : ''}>${esc(x.nom)}</option>`).join('')}<option value="__free">Autre (pas dans la liste)</option></select></label>
       <label class="f" id="libbox" hidden>Décrivez la matière<input type="text" id="lib" autocomplete="off" placeholder="ex. Laiton plat 40x10"></label>
       <div class="cols"><label class="f">Quantité<input type="text" id="q" inputmode="decimal" autocomplete="off"></label><label class="f">Unité<input type="text" id="u" autocomplete="off" placeholder="barre, m, kg…"></label></div>
       <label class="f">N° d’affaire (facultatif)<input type="text" id="aff" autocomplete="off"></label>
       <label class="f">Urgence<select id="urg"><option value="normale">Normale</option><option value="urgente">Urgente</option></select></label>
       <label class="f">Commentaire (facultatif)<input type="text" id="com" autocomplete="off"></label>`,
      async () => {
        const sel = document.getElementById('mat');
        if (!sel.value) throw new Error('Choisissez une matière, ou « Autre » pour la décrire.');
        const free = sel.value === '__free';
        await api('POST', '/matiere/demandes', { matiere_id: free ? null : Number(sel.value), libelle: free ? document.getElementById('lib').value : undefined, quantite: document.getElementById('q').value, unite: document.getElementById('u').value, affaire: document.getElementById('aff').value, urgence: document.getElementById('urg').value, commentaire: document.getElementById('com').value });
        finish('Demande envoyée', 'Le gestionnaire va la traiter', '/m/matiere?demandes=1');
      }, 'take', 'Envoyer la demande', () => { location.href = '/m/matiere'; });
    const sel = document.getElementById('mat');
    const u = () => { document.getElementById('libbox').hidden = sel.value !== '__free'; const un = sel.selectedOptions[0]?.dataset.u; if (un && !document.getElementById('u').value) document.getElementById('u').value = un; };
    sel.onchange = u; u();
  }

  (async () => {
    try {
      me = (await api('GET', '/matiere/me')).user;
      const parts = location.pathname.split('/').filter(Boolean); // ['m', 'piece', 'B00001'] or ['m', 'matiere']
      const qs = new URLSearchParams(location.search);
      if (parts[1] === 'piece') await piece(parts[2]);
      else if (qs.get('demander')) await demander(qs.get('m') ? Number(qs.get('m')) : null);
      else if (qs.get('demandes')) await mesDemandes();
      else if (qs.get('m')) await matiere(Number(qs.get('m')));
      else await home();
    } catch (e) {
      if (e.status !== 401) app.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  })();
})();
