// Phone pages for vehicles: /m/vehicules (list), /m/vehicule/CODE (opened by the QR on the sun visor).
(() => {
  const { esc, num, api } = L;
  const app = document.getElementById('app');
  let me;
  const when = (d) => new Date(d).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const dayFr = (d) => new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR');
  const pad = (n) => String(n).padStart(2, '0');
  const toInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const NIVEAU = { retard: ['En retard', 'bad'], urgent: ['Sous 7 jours', 'warn'], bientot: ['Sous 30 jours', 'info'] };

  const top = (title) => `
    <div class="ph-top">
      <a href="/m/vehicules"><img src="/logo.png" alt="Tacquet"></a>
      <h2 class="grow" style="font-size:18px">${esc(title)}</h2>
      <a class="btn small" href="/m/accueil" aria-label="Accueil" style="text-decoration:none">🏠</a>
      <button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button>
      <button class="btn small" id="logout">Quitter</button>
    </div>`;
  function wireTop() {
    document.getElementById('theme')?.addEventListener('click', L.toggleTheme);
    document.getElementById('logout')?.addEventListener('click', async () => { await fetch('/m/logout', { method: 'POST' }); location.href = '/m/login'; });
  }
  const isManager = () => me.role === 'gestionnaire';

  // ── List ───────────────────────────────────────────────
  async function home() {
    const list = await api('GET', '/vehicules');
    const aConfirmer = isManager() ? await api('GET', '/vehicules/reservations/a-confirmer').catch(() => []) : [];
    const miennes = (await api('GET', '/vehicules/reservations?moi=1').catch(() => [])).filter((r) => r.statut === 'en_attente' || r.statut === 'refusee');
    const attente = aConfirmer.length ? `<div class="card" style="border-color:var(--warning)"><b>⏳ ${aConfirmer.length} demande${aConfirmer.length > 1 ? 's' : ''} à confirmer</b>
        ${aConfirmer.map((r) => `<div class="small" style="margin-top:10px"><b>${esc(r.user_nom)}</b> · ${esc(r.plaque)}<br>${esc(when(r.debut))} → ${esc(when(r.fin))}${r.affaire ? '<br>' + esc(r.affaire) : ''}
          <div class="row" style="margin-top:6px"><button class="btn small primary" data-ok="${r.id}">Confirmer</button><button class="btn small" data-ko="${r.id}">Refuser</button></div></div>`).join('')}</div>` : '';
    const mes = miennes.length ? `<div class="card"><b>Vos demandes</b>${miennes.map((r) => `<div class="small" style="margin-top:8px">${esc(r.plaque)} · ${esc(when(r.debut))} → ${esc(when(r.fin))}<br>${r.statut === 'en_attente' ? '<span class="badge warn">En attente de confirmation</span>' : `<span class="badge bad">Refusée</span> ${esc(r.motif_refus || '')} <button class="btn small" data-vu="resa:${r.id}:refusee" aria-label="Fermer">✕</button>`}</div>`).join('')}</div>` : '';
    app.innerHTML = `${top('Véhicules')}${attente}${mes}
      <input type="search" id="q" placeholder="Plaque, modèle, personne…" autocomplete="off" aria-label="Rechercher un véhicule">
      <div id="list"></div>
      ${me.apps?.includes('stock') ? '<a class="big neutral" href="/m" style="text-align:center;text-decoration:none;margin-top:18px">📦 Aller au stock</a>' : ''}`;
    wireTop();
    app.querySelectorAll('[data-vu]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('POST', '/notifications/vu', { cle: b.dataset.vu }); location.reload(); } catch (e) { L.toast(e.message, 4500); }
    }));
    app.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('POST', `/vehicules/reservations/${b.dataset.ok}/confirmer`, {}); location.reload(); } catch (e) { L.toast(e.message, 4500); }
    }));
    app.querySelectorAll('[data-ko]').forEach((b) => b.addEventListener('click', async () => {
      const why = (prompt('Raison du refus (le demandeur la verra) :') || '').trim();
      if (!why) return;
      try { await api('POST', `/vehicules/reservations/${b.dataset.ko}/refuser`, { motif: why }); location.reload(); } catch (e) { L.toast(e.message, 4500); }
    }));
    const draw = () => {
      const q = document.getElementById('q').value.toLowerCase();
      const rows = list.filter((v) => `${v.plaque} ${v.modele || ''} ${v.attribution || ''}`.toLowerCase().includes(q));
      document.getElementById('list').innerHTML = rows.length ? rows.map((v) => {
        const late = v.echeances?.some((e) => e.niveau === 'retard');
        return `<a class="card row" href="/m/vehicule/${esc(v.code)}" style="flex-wrap:nowrap">
          <div class="grow" style="min-width:0"><div class="t">${esc(v.plaque)}</div><div class="muted small">${esc(v.modele || '')}${v.attribution ? ' · ' + esc(v.attribution) : ''}</div></div>
          <div style="text-align:right">${v.en_cours ? `<span class="badge info">🚗 ${esc(v.en_cours.user_nom)}</span>` : v.etat === 'disponible' ? '<span class="badge ok">libre</span>' : '<span class="badge warn">indisponible</span>'}
          ${late ? '<div><span class="badge bad">échéance dépassée</span></div>' : ''}</div></a>`;
      }).join('') : '<p class="muted" style="margin-top:16px">Aucun véhicule trouvé.</p>';
    };
    document.getElementById('q').addEventListener('input', draw);
    draw();
  }

  // ── Vehicle page ───────────────────────────────────────
  async function vehicule(code) {
    let d;
    try { d = await api('GET', '/vehicules/' + encodeURIComponent(code)); } catch (e) {
      app.innerHTML = `${top('Véhicules')}<p class="err">${esc(e.message)}</p><a class="big neutral" href="/m/vehicules" style="text-align:center;text-decoration:none">Voir les véhicules</a>`;
      return wireTop();
    }
    const v = d.vehicule;
    const out = v.en_cours;
    const mineOut = out && out.user_nom === me.nom;
    const free = v.actif && v.etat === 'disponible';
    const canReturn = out && (mineOut || isManager());

    const render = () => {
      app.innerHTML = `${top(v.plaque)}
        <div class="hero" style="align-items:flex-start"><div class="grow">
          <div style="font-size:30px;font-weight:800;letter-spacing:.02em;color:var(--text-h)">${esc(v.plaque)}</div>
          <div>${esc(v.modele || '')}</div>${v.attribution ? `<div class="muted small">Attribué à ${esc(v.attribution)}</div>` : ''}</div></div>
        <div class="card" style="${out ? 'border-color:var(--info)' : free ? 'border-color:var(--success)' : 'border-color:var(--warning)'}">
          ${out ? `<b>🚗 Sorti par ${esc(out.user_nom)}</b><div class="muted small">depuis le ${esc(when(out.debut))}${out.affaire ? ' · ' + esc(out.affaire) : ''}${out.km_debut !== null ? ' · départ ' + num(out.km_debut) + ' km' : ''}</div>`
            : free ? '<b style="color:var(--success)">✓ Libre</b>' : `<b>${v.actif ? v.etat === 'en_maintenance' ? 'En maintenance' : 'Hors service' : 'Retiré du parc'}</b>`}
          <div class="small" style="margin-top:6px">Dernière personne à l’avoir utilisé : <b>${v.dernier_usage ? esc(v.dernier_usage.user_nom) : 'personne encore'}</b>${v.dernier_usage ? `<span class="muted"> · ${esc(when(v.dernier_usage.debut))}${v.dernier_usage.fin ? ' → ' + esc(when(v.dernier_usage.fin)) : ' (en cours)'}</span>` : ''}</div>
          ${v.kilometrage !== null ? `<div class="muted small">Dernier relevé : ${num(v.kilometrage)} km</div>` : ''}
        </div>
        ${isManager() && v.echeances.some((e) => NIVEAU[e.niveau] || e.niveau === 'inconnue') ? `<div class="card"><b class="small">Échéances</b>${v.echeances.filter((e) => NIVEAU[e.niveau]).map((e) => `<div class="small" style="margin-top:4px"><span class="badge ${NIVEAU[e.niveau][1]}">${NIVEAU[e.niveau][0]}</span> ${esc(e.label)} : ${esc(dayFr(e.date))}</div>`).join('')}</div>` : ''}
        ${free && !out ? '<button class="big take" data-act="prise">Je prends le véhicule</button>' : ''}
        ${canReturn ? '<button class="big put" data-act="retour">Je rends le véhicule</button>' : ''}
        ${out && !canReturn && free ? `<button class="big neutral" data-act="prise" style="font-size:16px">${esc(out.user_nom)} est rentré : prendre le véhicule</button>` : ''}
        ${free ? `<button class="big neutral" data-act="resa">${isManager() ? 'Réserver' : 'Demander ce véhicule'}</button>` : ''}
        <p class="muted small" style="margin-top:18px">Prochaines réservations</p>
        ${d.reservations.length ? d.reservations.map((r) => `<div class="card small" style="display:flex;gap:8px;align-items:center"><div class="grow"><b>${esc(r.user_nom)}</b>${r.statut === 'en_attente' ? ' <span class="badge warn">⏳ en attente</span>' : ''}<br>${esc(when(r.debut))} → ${esc(when(r.fin))}${r.affaire ? '<br>' + esc(r.affaire) : ''}</div>
          ${isManager() && r.statut === 'en_attente' ? `<button class="btn small primary" data-ok="${r.id}">Confirmer</button><button class="btn small" data-ko="${r.id}">Refuser</button>` : ''}${isManager() || r.user_id === d.moi || r.created_by_id === d.moi ? `<button class="btn small" data-cancel="${r.id}">Annuler</button>` : ''}</div>`).join('') : '<p class="muted small">Aucune.</p>'}
        <a class="big neutral" href="/m/vehicules" style="text-align:center;text-decoration:none;font-size:16px;margin-top:18px">Tous les véhicules</a>`;
      wireTop();
      app.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => ({ prise: takeSheet, retour: returnSheet, resa: bookSheet }[b.dataset.act])()));
      app.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', async () => {
        try { await api('POST', `/vehicules/reservations/${b.dataset.ok}/confirmer`, {}); location.reload(); } catch (e) { L.toast(e.message, 4500); }
      }));
      app.querySelectorAll('[data-ko]').forEach((b) => b.addEventListener('click', async () => {
        const why = (prompt('Raison du refus (le demandeur la verra) :') || '').trim();
        if (!why) return;
        try { await api('POST', `/vehicules/reservations/${b.dataset.ko}/refuser`, { motif: why }); location.reload(); } catch (e) { L.toast(e.message, 4500); }
      }));
      app.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Annuler cette réservation ?')) return;
        try { await api('POST', `/vehicules/reservations/${b.dataset.cancel}/annuler`, {}); location.reload(); } catch (e) { L.toast(e.message, 4500); }
      }));
    };

    const finish = (msg, sub) => {
      const overlay = document.createElement('div');
      overlay.className = 'done';
      overlay.innerHTML = `<div class="check">✓</div><div class="msg">${esc(msg)}</div><div class="sub">${esc(sub)}</div>`;
      document.body.appendChild(overlay);
      const go = () => location.reload();
      overlay.addEventListener('click', go);
      setTimeout(go, 2200);
    };

    const sheet = (title, body, onOk, okClass, okLabel) => {
      app.innerHTML = `${top(v.plaque)}<div class="sheet-title">${esc(title)}</div><div class="muted">${esc(v.plaque)} · ${esc(v.modele || '')}</div>${body}
        <p class="err" id="err" role="alert"></p><div id="warn"></div>
        <button class="big ${okClass}" id="ok">${esc(okLabel)}</button><button class="big neutral" id="cancel">Annuler</button>`;
      wireTop();
      document.getElementById('cancel').onclick = render;
      document.getElementById('ok').onclick = async (ev) => {
        const err = document.getElementById('err');
        err.textContent = '';
        ev.target.disabled = true;
        try { await onOk(false); } catch (e) {
          if (e.status === 409 && /Le prendre quand même|confirmez pour le prendre/.test(e.message)) {
            document.getElementById('warn').innerHTML = `<div class="card" style="border-color:var(--warning)"><b>${esc(e.message)}</b><button class="big take" id="force" style="margin-bottom:0">Oui, je le prends</button></div>`;
            document.getElementById('force').onclick = async (fe) => { fe.target.disabled = true; try { await onOk(true); } catch (e2) { err.textContent = e2.message; fe.target.disabled = false; } };
          } else err.textContent = e.message;
          ev.target.disabled = false;
        }
      };
    };

    const kmField = (label, value) => `<label class="f" style="margin-top:12px">${esc(label)}<input id="km" type="text" inputmode="numeric" value="${value ?? ''}" style="font-size:28px !important;font-weight:700;text-align:center" autocomplete="off"></label>`;

    const takeSheet = () => sheet('Prendre le véhicule',
      `${kmField(`Kilométrage au compteur${v.kilometrage !== null ? ' (dernier relevé ' + num(v.kilometrage) + ')' : ''}`, v.kilometrage)}
       <label class="f">N° d’affaire / intervention (facultatif)<input type="text" id="aff" placeholder="24-05-0339" autocomplete="off"></label>`,
      async (forcer) => {
        await api('POST', `/vehicules/${v.id}/prise`, { km_debut: document.getElementById('km').value, affaire: document.getElementById('aff').value, forcer, source: 'telephone' });
        finish('Véhicule pris', `${v.plaque} · bonne route`);
      }, 'take', 'Valider');

    const returnSheet = () => sheet('Rendre le véhicule',
      `${kmField('Kilométrage au compteur', '')}
       <label class="f">Commentaire (plein, dégât, remarque)<input type="text" id="com" autocomplete="off"></label>`,
      async () => {
        const km = document.getElementById('km').value;
        await api('POST', `/vehicules/${v.id}/retour`, { km_fin: km, commentaire: document.getElementById('com').value });
        finish('Véhicule rendu', `${v.plaque} · merci`);
      }, 'put', 'Valider le retour');

    const bookSheet = () => {
      const s = new Date(); s.setHours(s.getHours() + 1, 0, 0, 0);
      const f = new Date(s.getTime() + 8 * 3600000);
      sheet(isManager() ? 'Réserver' : 'Demander ce véhicule',
        `<label class="f" style="margin-top:12px">Du<input type="datetime-local" id="rd" value="${toInput(s)}"></label>
         <label class="f">Au<input type="datetime-local" id="rf" value="${toInput(f)}"></label>
         <label class="f">Réservé pour<select id="rp"><option value="">Moi (${esc(me.nom)})</option></select></label>
         <label class="f">N° d’affaire / intervention (facultatif)<input type="text" id="ra" autocomplete="off"></label>`,
        async () => {
          const rd = document.getElementById('rd').value;
          const rf = document.getElementById('rf').value;
          if (!rd || !rf) throw new Error('Indiquez le début et la fin.');
          const saved = await api('POST', `/vehicules/${v.id}/reservations`, { debut: new Date(rd).toISOString(), fin: new Date(rf).toISOString(), affaire: document.getElementById('ra').value, pour_ref: document.getElementById('rp').value || undefined });
          if (saved.statut === 'en_attente') finish('Demande envoyée', 'Un gestionnaire doit la confirmer · ' + v.plaque);
          else finish('Réservation enregistrée', `${v.plaque} · ${when(new Date(rd))}`);
        }, 'put', isManager() ? 'Réserver' : 'Envoyer la demande');
      api('GET', '/vehicules/personnel').then((d) => {
        document.getElementById('rp')?.insertAdjacentHTML('beforeend', d.personnel.filter((p) => p.nom !== me.nom).map((p) => `<option value="${esc(p.ref)}">${esc(p.nom)}</option>`).join(''));
      }).catch(() => {});
    };

    render();
  }

  (async () => {
    try {
      me = (await api('GET', '/vehicules/me')).user;
      const parts = location.pathname.split('/').filter(Boolean); // ['m', 'vehicule', 'V00001']
      if (parts[1] === 'vehicule') await vehicule(parts[2]);
      else await home();
    } catch (e) {
      if (e.status !== 401) app.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  })();
})();
