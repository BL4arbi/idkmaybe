// Pointage hebdomadaire (modèle CMP-FOR-05) : « Mon pointage », « Historique » et, pour la gestion, « Validation » et « Compteurs ».
// Les heures de jour / nuit se calculent seules à partir des plages ; le serveur refait le calcul à l'enregistrement.
(() => {
  const { esc, api, toast } = L;
  const view = document.getElementById('view');
  const tabsEl = document.getElementById('tabs');
  let me;
  let tab = 'mon';
  let codes = [];
  let data = null;          // réponse du serveur pour la semaine affichée
  let rows = [];            // 14 lignes de saisie (7 jours x 2 plages)
  let fraisRows = [];       // 7 lignes de note de frais (un jour chacune)
  let absRows = {};         // jour -> 'cp:1' | 'recup:0.5' ... (absence du jour)
  let modeles = [];         // semaines types de la personne
  let compt = null;         // compteurs de l'année affichée
  let note = '';            // bandeau « semaine préremplie »
  let cible = null;         // gestionnaire : { id, nom } de la feuille qu'il corrige (null = ma propre feuille)
  let commentFor = null;    // gestionnaire : id de la feuille pour laquelle un commentaire est en cours d'écriture
  let forfaits = { repas: 20.7, hotel: 55.1, hotel_paris: 74.3 };
  let dirty = false;
  let avecVeh = true;
  const isManager = () => me.role === 'gestionnaire';
  const voirTout = () => isManager() || me.role === 'planning';   // le rôle « planning » voit toutes les lignes sans gérer les pointages
  const fail = (e) => toast(e.message, 4500);

  // ── Semaines ISO (mêmes règles que le serveur) ──────────
  const DAY = 86400000;
  const isoWeekOf = (d) => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
    return { annee: t.getUTCFullYear(), semaine: Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / DAY + 1) / 7) };
  };
  const semainesDe = (a) => isoWeekOf(new Date(a, 11, 28)).semaine;
  const mondayOf = (annee, s) => { const j4 = new Date(Date.UTC(annee, 0, 4)); return new Date(j4.getTime() - ((j4.getUTCDay() + 6) % 7) * DAY + (s - 1) * 7 * DAY); };
  const shift = ({ annee, semaine }, n) => {
    const m = new Date(mondayOf(annee, semaine).getTime() + n * 7 * DAY);
    return isoWeekOf(new Date(m.getUTCFullYear(), m.getUTCMonth(), m.getUTCDate()));
  };
  let wk = isoWeekOf(new Date());
  const dayFr = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const dayShort = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const rangeLabel = (jours) => `${dayFr(jours[0].jour)} → ${dayFr(jours[6].jour)} ${jours[6].jour.slice(0, 4)}`;

  // ── Calcul des heures (miroir du serveur : au quart d'heure, nuit 22h-6h) ──
  const mins = (v) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
  const quart = (h) => Math.round(h * 4) / 4;
  const nuitMin = (a, b) => [[0, 360], [1320, 1800], [2760, 2880]].reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  function totauxJour(list) {
    let total = 0; let nuit = 0; let voyage = 0;
    for (const p of list) {
      const a = mins(p.debut); let b = mins(p.fin);
      if (a !== null && b !== null) { if (b <= a) b += 1440; total += (b - a) / 60; nuit += nuitMin(a, b) / 60; }
      voyage += Number(String(p.h_voyage || '0').replace(',', '.')) || 0;
    }
    if (voyage > total + 1e-9) return { erreur: 'Voyage > heures du jour' };
    let jour = total - nuit;
    const surJour = Math.min(voyage, jour);
    jour -= surJour; nuit -= voyage - surJour;
    return { voyage: quart(voyage), jour: quart(jour), nuit: quart(nuit), total: quart(total) };
  }
  const h = (n) => (n ? String(n).replace('.', ',') : '');
  const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');

  // ── Absences ───────────────────────────────────────────
  const ABS_OPTS = [['', '—'], ['cp:1', 'Congé payé'], ['cp:0.5', 'Congé payé ½ j'], ['recup:1', 'Récupération'], ['recup:0.5', 'Récupération ½ j'],
    ['maladie:1', 'Maladie'], ['maladie:0.5', 'Maladie ½ j'], ['ferie:1', 'Jour férié'], ['autre:1', 'Autre absence'], ['autre:0.5', 'Autre absence ½ j']];
  const ABS_COURT = { cp: 'CP', recup: 'Récup', maladie: 'Maladie', ferie: 'Férié', autre: 'Autre abs.' };
  const absList = () => Object.entries(absRows).filter(([, v]) => v).map(([jour, v]) => { const [type, duree] = v.split(':'); return { jour, type, duree: Number(duree) }; });
  const absResume = (list) => {
    const t = {};
    for (const a of list) t[a.type] = (t[a.type] || 0) + Number(a.duree);
    return Object.entries(t).map(([k, v]) => `${ABS_COURT[k] || k} ${num(v)} j`).join(' · ');
  };

  // ── Données ────────────────────────────────────────────
  const emptyRow = (jour, plage) => ({ jour, plage, debut: '', fin: '', h_voyage: '', poste: '', vehicule: '', equipe: '', affaire: '' });
  const buildRows = () => {
    rows = [];
    for (const j of data.jours) for (const plage of [1, 2]) {
      const l = data.lignes.find((x) => x.jour === j.jour && x.plage === plage) || {};
      rows.push({ jour: j.jour, plage, debut: l.debut || '', fin: l.fin || '', h_voyage: l.h_voyage ? String(l.h_voyage).replace('.', ',') : '', poste: l.poste || '', vehicule: l.vehicule || '', equipe: l.equipe || '', affaire: l.affaire || '' });
    }
    fraisRows = data.jours.map((j) => {
      const x = (data.frais || []).find((y) => y.jour === j.jour) || {};
      return { jour: j.jour, pays: x.pays || '', pays_autre: x.pays_autre || '', repas: !!x.repas, hotel: x.hotel || '', divers_libelle: x.divers_libelle || '', divers_montant: x.divers_montant ? String(x.divers_montant).replace('.', ',') : '' };
    });
    absRows = {};
    for (const a of data.absences || []) absRows[a.jour] = `${a.type}:${Number(a.duree)}`;
    dirty = false;
  };
  const COPIE = ['debut', 'fin', 'h_voyage', 'poste', 'vehicule', 'equipe', 'affaire'];
  const vider = () => { rows = rows.map((r) => emptyRow(r.jour, r.plage)); };

  // Semaine type -> lignes de saisie (dow 0 = lundi).
  function appliquerModele(m) {
    for (const l of m.lignes) {
      const i = l.dow * 2 + (l.plage - 1);
      if (!rows[i]) continue;
      rows[i] = { ...rows[i], debut: l.debut || '', fin: l.fin || '', h_voyage: l.h_voyage ? String(l.h_voyage).replace('.', ',') : '', poste: l.poste || '', vehicule: l.vehicule || '', equipe: l.equipe || '', affaire: l.affaire || '' };
    }
  }
  // Réservations de véhicule : propose véhicule / équipe / affaire sur les jours qui ont des heures (champs vides seulement).
  function suggestionsSurJoursPleins() {
    rows.forEach((r, i) => {
      const s = data.suggestions[r.jour];
      if (!s || !(r.debut || rows[i + (r.plage === 1 ? 1 : -1)].debut)) return;
      for (const k of (avecVeh ? ['vehicule', 'equipe', 'affaire'] : ['affaire'])) if (!r[k] && s[k]) r[k] = s[k];
    });
  }
  // Planning de l'entreprise -> n° d'affaire / code et absences de la semaine (champs vides seulement, jamais les heures).
  async function appliquerPlanning() {
    const r = await api('GET', `/pointage/planning/prefill?annee=${wk.annee}&semaine=${wk.semaine}`);
    let n = 0;
    data.jours.forEach((j, d) => {
      const x = r.jours[j.jour];
      if (!x) return;
      [1, 2].forEach((p) => { const row = rows[d * 2 + p - 1]; if (x['plage' + p] && !row.affaire) { row.affaire = x['plage' + p]; n++; } });
      if (x.absence && !absRows[j.jour] && !rows.some((q) => q.jour === j.jour && q.debut)) { absRows[j.jour] = x.absence; n++; }
    });
    return { n, trouve: r.trouve };
  }
  // Semaine neuve et vide : reprend le planning (rien n'est enregistré avant « Enregistrer »).
  async function planningAuto() {
    if (!editable() || data.version !== 0 || data.lignes.length || (data.absences || []).length) return;
    try {
      const r = await appliquerPlanning();
      if (r.n) { note = (note ? note + ' ' : '') + 'Affaires et absences repris du planning : vérifiez-les, ajoutez vos heures, puis enregistrez.'; }
    } catch { /* planning indisponible : saisie normale */ }
  }
  const aDesDonnees = () => rows.some((r) => COPIE.some((k) => r[k]));

  async function load() {
    if (cible) {   // la gestion ouvre la feuille de quelqu'un : pas de semaine type, pas de compteurs
      data = await api('GET', `/pointage/gestion/feuille/${cible.id}`);
      buildRows(); note = ''; compt = null; modeles = [];
      return;
    }
    data = await api('GET', `/pointage/${wk.annee}/${wk.semaine}`);
    buildRows();
    note = '';
    const [c, m] = await Promise.all([api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => null), api('GET', '/pointage/modeles').catch(() => [])]);
    compt = c; modeles = m;
    // Semaine jamais enregistrée : préremplie avec la semaine type par défaut (rien n'est enregistré avant « Enregistrer »).
    if (editable() && data.version === 0 && !data.lignes.length && !(data.absences || []).length) {
      const def = modeles.find((x) => x.defaut);
      if (def) { appliquerModele(def); suggestionsSurJoursPleins(); note = `Semaine préremplie avec votre semaine type « ${def.nom} ». Vérifiez les heures, puis enregistrez.`; }
    }
    await planningAuto();
  }
  const editable = () => Boolean(cible) || data.statut === 'brouillon';   // la gestion corrige même une feuille signée
  const STATUT = { brouillon: ['Brouillon', 'warn'], signe: ['Signé, en attente de saisie', 'info'], saisi: ['Saisi par la gestion', 'ok'] };

  // ── Compteurs (carte) ──────────────────────────────────
  function comptHtml(c) {
    if (!c) return '';
    const r = c.recup;
    return `<div class="panel cpt">
      <div><b>Compteurs ${c.annee}</b><span class="muted small"> · contrat ${num(c.heures_hebdo)} h par semaine (${num(c.heures_jour)} h par jour)${c.contrat_saisi ? '' : ' · valeur par défaut, la gestion peut la régler'}</span></div>
      <div class="cpt-grid">
        <div><span class="muted small">Congés payés</span><div>acquis <b>${num(c.cp.acquis)}</b> j · pris <b>${num(c.cp.pris)}</b> j</div><div class="cbig ${c.cp.solde < 0 ? 'neg' : ''}">${num(c.cp.solde)} j <small>restants</small></div></div>
        <div><span class="muted small">Heures supplémentaires à récupérer</span><div>report <b>${num(r.initial)}</b> h${r.report_auto ? ' (auto)' : ''} + heures sup <b>${num(r.hs)}</b> h − récup prise <b>${num(r.pris)}</b> h</div><div class="cbig ${r.solde < 0 ? 'neg' : ''}">${num(r.solde)} h <small>soit ${num(r.solde_jours)} j de récup</small></div></div>
      </div>
      <div class="muted small">Seules les semaines signées ou saisies comptent.${c.cp.acquis ? '' : ' Congés acquis non renseignés : la gestion les saisit dans l’onglet Compteurs.'}</div></div>`;
  }

  // Messages de la gestion sur la feuille (commentaires et corrections).
  const notesHtml = () => (data.notes && data.notes.length
    ? `<div class="panel notes"><b>Messages de la gestion</b>${data.notes.map((n) => `<div class="note ${n.lu_at || cible ? '' : 'new'}">
        <span class="badge ${n.type === 'correction' ? 'warn' : 'info'}">${n.type === 'correction' ? 'Correction' : 'Commentaire'}</span> <b>${esc(n.auteur_nom)}</b>
        <span class="muted small">${esc(new Date(n.created_at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>
        <div>${esc(n.texte)}</div></div>`).join('')}</div>`
    : '');

  // ── Mon pointage ───────────────────────────────────────
  function renderMon() {
    const ro = editable() ? '' : 'disabled';
    const [stTxt, stKind] = STATUT[data.statut];
    const dupOpts = (d) => `<option value="">⧉ Copier ce jour…</option>${d < 4 ? '<option value="suivants">→ jours suivants (jusqu’à vendredi)</option>' : ''}<option value="ouvres">→ tous les jours ouvrés</option>${data.jours.map((j, k) => (k === d ? '' : `<option value="${k}">→ ${j.nom.toLowerCase()}</option>`)).join('')}`;
    view.innerHTML = `${comptHtml(compt)}${cible ? `<div class="toolbar">
        <button class="btn small" id="back">◀ Retour à la validation</button>
        <b style="margin-left:8px">Correction de la feuille de ${esc(cible.nom)}</b>
        <span style="margin-left:8px">semaine n° ${data.semaine} · ${esc(rangeLabel(data.jours))}</span>
        <span class="grow"></span><span class="badge ${stKind}">${stTxt}</span>
      </div>
      <div class="hint">Vous modifiez la feuille de ${esc(cible.nom)}. Elle reçoit un message avec ce qui a changé et votre commentaire. Le statut de la feuille ne change pas.</div>` : `<div class="toolbar">
        <button class="btn small" id="prev">◀</button>
        <b style="margin:0 6px">Semaine n°</b><input id="wkn" type="number" min="1" max="${semainesDe(wk.annee)}" value="${wk.semaine}" style="width:64px">
        <input id="wky" type="number" min="2000" max="2100" value="${wk.annee}" style="width:76px">
        <button class="btn small" id="next">▶</button><button class="btn small" id="now">Cette semaine</button>
        <span style="margin-left:8px">${esc(rangeLabel(data.jours))}</span>
        <span class="grow"></span>
        <span class="badge ${stKind}">${stTxt}</span>
      </div>`}
      ${note ? `<div class="hint">${esc(note)}</div>` : ''}
      ${notesHtml()}
      ${editable() && !cible ? `<div class="toolbar" style="margin-top:6px">
        <select id="mdl" style="max-width:240px"><option value="">Semaine type…</option>${modeles.map((m) => `<option value="${m.id}">${esc(m.nom)}${m.defaut ? ' (par défaut)' : ''}</option>`).join('')}</select>
        <button class="btn small" id="mapply">Appliquer</button><button class="btn small" id="mdel">Supprimer</button>
        <button class="btn small" id="mprev">Recopier la semaine précédente</button>
        <span class="grow"></span><button class="btn small" id="msave">Enregistrer comme semaine type…</button></div>
        <div class="toolbar" id="msaveform" hidden style="margin-top:6px"><input id="mnom" placeholder="Nom (ex. Atelier, Déplacement)" maxlength="40" style="max-width:260px">
          <label class="small"><input type="checkbox" id="mdef" style="width:auto;height:auto"> Par défaut pour les nouvelles semaines</label><button class="btn small primary" id="mok">Enregistrer</button></div>` : ''}
      <div class="panel scroll-x" style="margin-top:8px"><table class="pt">
        <thead><tr><th>Jour</th><th>Plage horaire</th><th>Voyage (h)</th><th>Jour (h)</th><th>Nuit (h)</th><th>Poste</th>${avecVeh ? '<th>Véhicule / équipe</th>' : ''}<th>N° affaire / client / site / détail</th></tr></thead>
        <tbody>${rows.map((r, i) => {
          const first = r.plage === 1;
          const dIdx = Math.floor(i / 2);
          const j = data.jours.find((x) => x.jour === r.jour);
          const sug = data.suggestions[r.jour];
          return `<tr class="${first ? 'sep' : ''}" data-i="${i}">
            ${first ? `<td class="jour" rowspan="2">${esc(j.nom)}<small>${j.numero}/${r.jour.slice(5, 7)}</small>
              <select class="mini" data-abs="${esc(r.jour)}" title="Absence" ${ro}>${ABS_OPTS.map(([v, n]) => `<option value="${v}" ${(absRows[r.jour] || '') === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
              ${editable() ? `<select class="mini" data-dup="${dIdx}" title="Copier les horaires de ce jour">${dupOpts(dIdx)}</select>` : ''}</td>` : ''}
            <td><div class="plage"><input type="time" data-f="debut" value="${esc(r.debut)}" ${ro}> à <input type="time" data-f="fin" value="${esc(r.fin)}" ${ro}></div></td>
            <td><input class="num" data-f="h_voyage" inputmode="decimal" placeholder="0" value="${esc(r.h_voyage)}" ${ro}></td>
            ${first ? '<td class="calc" rowspan="2" data-calc="jour"></td><td class="calc" rowspan="2" data-calc="nuit"></td>' : ''}
            <td><select data-f="poste" ${ro}><option value=""></option>${['Jour', 'Matin', 'Ap M', 'Nuit'].map((p) => `<option ${r.poste === p ? 'selected' : ''}>${p}</option>`).join('')}</select></td>
            ${avecVeh ? `<td><div class="vq"><input data-f="vehicule" placeholder="Véhicule" value="${esc(r.vehicule)}" ${ro}><input data-f="equipe" placeholder="Équipe avec…" value="${esc(r.equipe)}" ${ro}></div>${first && sug && editable() ? `<div class="sug">Réservation : ${esc(sug.vehicule)}${sug.equipe ? ' · ' + esc(sug.equipe) : ''}</div>` : ''}</td>` : ''}
            <td><input data-f="affaire" list="codes" placeholder="N° d’affaire ou code (TT, R&D, Atelier…)" value="${esc(r.affaire)}" ${ro}></td></tr>`;
        }).join('')}</tbody>
        <tfoot><tr><td colspan="2">TOTAUX</td><td class="calc" id="t-voyage"></td><td class="calc" id="t-jour"></td><td class="calc" id="t-nuit"></td><td colspan="${avecVeh ? 3 : 2}" class="muted small" style="font-weight:400" id="t-note"></td></tr></tfoot>
      </table></div>
      <datalist id="codes">${codes.map((c) => `<option value="${esc(c.code)}">${esc(c.libelle)}</option>`).join('')}</datalist>
      <div class="toolbar" style="margin-top:12px">
        ${cible ? '<textarea id="ccom" rows="2" maxlength="1000" placeholder="Commentaire pour la personne (facultatif) : ce qui était faux, ce qu\'il faut faire la prochaine fois…" style="flex:1;min-width:260px"></textarea><button class="btn primary" id="csave">Enregistrer la correction</button>'
          : editable() ? '<button class="btn" id="fill">Préremplir depuis mes réservations de véhicule</button><button class="btn" id="fillplan">Reprendre mon planning</button><span class="grow"></span><button class="btn" id="save">Enregistrer</button><button class="btn primary" id="sign">Enregistrer et signer</button>'
          : `<span class="grow"></span><span class="muted small">${data.statut === 'saisi' ? `Saisi par ${esc(data.saisi_par_nom || 'la gestion')}.` : 'Signé : la gestion va la saisir.'}</span><button class="btn" id="reopen">Rouvrir la feuille</button>`}
      </div>
      <h3 style="margin:18px 0 6px;font-size:15px">Note de frais de la semaine</h3>
      <div class="panel scroll-x"><table class="pt" id="frais">
        <thead><tr><th>Jour</th><th>Intervention à l’étranger</th><th>Repas</th><th>Hôtel</th><th>Divers (libellé)</th><th>Divers (€)</th><th class="calc">Total</th></tr></thead>
        <tbody>${fraisRows.map((x, i) => {
          const j = data.jours[i];
          return `<tr data-j="${i}"><td class="jour">${esc(j.nom)}<small>${j.numero}/${x.jour.slice(5, 7)}</small></td>
            <td><div class="vq"><select data-g="pays" ${ro}><option value="">France</option>${['Suisse', 'Allemagne', 'Autre'].map((p) => `<option ${x.pays === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
              <input data-g="pays_autre" placeholder="Pays" value="${esc(x.pays_autre)}" ${x.pays === 'Autre' ? '' : 'hidden'} ${ro}></div></td>
            <td><label><input type="checkbox" data-g="repas" ${x.repas ? 'checked' : ''} ${ro} style="width:auto;height:auto"> ${esc(h(forfaits.repas))} €</label></td>
            <td><select data-g="hotel" ${ro}><option value="">—</option><option value="standard" ${x.hotel === 'standard' ? 'selected' : ''}>${esc(h(forfaits.hotel))} €</option><option value="paris" ${x.hotel === 'paris' ? 'selected' : ''}>Paris / 92-93-94 : ${esc(h(forfaits.hotel_paris))} €</option></select></td>
            <td><input data-g="divers_libelle" value="${esc(x.divers_libelle)}" placeholder="Péage, parking…" ${ro}></td>
            <td><input class="num" data-g="divers_montant" inputmode="decimal" value="${esc(x.divers_montant)}" placeholder="0" ${ro}></td>
            <td class="calc" data-ft></td></tr>`;
        }).join('')}</tbody>
        <tfoot><tr><td colspan="6">TOTAL DES FRAIS</td><td class="calc" id="t-frais"></td></tr></tfoot></table></div>
      <div class="toolbar" style="margin-top:12px"><button class="btn" id="xl">Exporter en Excel (pointage + note de frais)</button><span class="muted small">Même mise en page que le formulaire CMP-FOR-05. Enregistrez d’abord pour exporter la dernière saisie.</span></div>`;
    recalc();
    recalcFrais();
    bindMon();
    // La personne a ouvert sa feuille : ses messages sont lus.
    if (!cible && (data.notes || []).some((n) => !n.lu_at && n.auteur_id !== me.id)) api('POST', `/pointage/${wk.annee}/${wk.semaine}/notes/lu`).catch(() => {});
  }

  function recalc() {
    let tv = 0; let tj = 0; let tn = 0;
    data.jours.forEach((j, d) => {
      const list = rows.filter((r) => r.jour === j.jour);
      const t = totauxJour(list);
      const [cj, cn] = ['jour', 'nuit'].map((k) => view.querySelector(`tr[data-i="${d * 2}"] [data-calc="${k}"]`));
      if (t.erreur) { cj.innerHTML = `<span class="badge bad" title="${t.erreur}">⚠</span>`; cn.textContent = ''; return; }
      cj.textContent = h(t.jour); cn.textContent = h(t.nuit);
      tv += t.voyage; tj += t.jour; tn += t.nuit;
    });
    view.querySelector('#t-voyage').textContent = h(tv) || '0';
    view.querySelector('#t-jour').textContent = h(tj) || '0';
    view.querySelector('#t-nuit').textContent = h(tn) || '0';
    // Heures de la semaine par rapport au contrat (même règle que le serveur : seuil réduit des absences).
    const total = tv + tj + tn;
    if (cible) { view.querySelector('#t-note').innerHTML = `Semaine : <b>${num(total)} h</b> (jour, nuit et voyage).<br>Au quart d’heure : 1/4 h = 0,25 · 1/2 h = 0,50 · 3/4 h = 0,75. Nuit = 22h à 6h.`; return; }
    const contrat = compt ? compt.heures_hebdo : 35;
    const seuil = Math.max(0, contrat - absList().reduce((s, a) => s + a.duree * contrat / 5, 0));
    const hs = Math.max(0, quart(total - seuil));
    view.querySelector('#t-note').innerHTML = `Semaine : <b>${num(total)} h</b> pour un seuil de ${num(seuil)} h (contrat ${num(contrat)} h${absList().length ? ', absences déduites' : ''})${hs ? ` · <b>${num(hs)} h supplémentaires</b>` : ''}.<br>Au quart d’heure : 1/4 h = 0,25 · 1/2 h = 0,50 · 3/4 h = 0,75. Nuit = 22h à 6h. Voyage compris dans les plages.`;
  }

  const money = (n) => (n ? n.toFixed(2).replace('.', ',') + ' €' : '');
  function recalcFrais() {
    let total = 0;
    fraisRows.forEach((x, i) => {
      const t = (x.repas ? forfaits.repas : 0) + (x.hotel === 'paris' ? forfaits.hotel_paris : x.hotel === 'standard' ? forfaits.hotel : 0) + (Number(String(x.divers_montant).replace(',', '.')) || 0);
      total += t;
      const c = view.querySelector(`#frais tr[data-j="${i}"] [data-ft]`);
      if (c) c.textContent = money(t);
    });
    const tf = view.querySelector('#t-frais');
    if (tf) tf.textContent = money(total) || '0,00 €';
  }
  const payload = () => rows.map((r) => ({ ...r, h_voyage: r.h_voyage.replace(',', '.') }));
  const payloadFrais = () => fraisRows.map((x) => ({ ...x, divers_montant: x.divers_montant.replace(',', '.'), repas: !!x.repas }));
  async function save() {
    if (cible) {
      const r = await api('PUT', `/pointage/gestion/feuille/${cible.id}`, { lignes: payload(), frais: payloadFrais(), absences: absList(), version: data.version, commentaire: (view.querySelector('#ccom') || {}).value || '' });
      data = { ...data, ...r };
      buildRows();
      return r;
    }
    const r = await api('PUT', `/pointage/${wk.annee}/${wk.semaine}`, { lignes: payload(), frais: payloadFrais(), absences: absList(), version: data.version });
    data = { ...data, ...r };
    buildRows();
    note = '';
    compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
    return r;
  }

  // Copie les horaires d'un jour vers d'autres jours (le serveur ne voit que le résultat à l'enregistrement).
  function copierJour(src, cible) {
    const cibles = cible === 'suivants' ? [1, 2, 3, 4].map((k) => src + k).filter((k) => k <= 4)
      : cible === 'ouvres' ? [0, 1, 2, 3, 4].filter((k) => k !== src) : [Number(cible)];
    const plein = cibles.filter((d) => [0, 1].some((p) => COPIE.some((k) => rows[d * 2 + p][k])));
    if (plein.length && !confirm(`Remplacer les horaires déjà saisis (${plein.map((d) => data.jours[d].nom.toLowerCase()).join(', ')}) ?`)) return;
    for (const d of cibles) for (const p of [0, 1]) {
      const from = rows[src * 2 + p];
      rows[d * 2 + p] = { ...rows[d * 2 + p], ...Object.fromEntries(COPIE.map((k) => [k, from[k]])) };
    }
    dirty = true;
    toast(`Horaires copiés vers : ${cibles.map((d) => data.jours[d].nom.toLowerCase()).join(', ')}.`);
    renderMon();
  }
  // Ce que contient la saisie, au format d'une semaine type.
  const lignesModele = () => rows.map((r, i) => ({ dow: Math.floor(i / 2), plage: r.plage, debut: r.debut, fin: r.fin, h_voyage: r.h_voyage.replace(',', '.'), poste: r.poste, affaire: r.affaire, vehicule: r.vehicule, equipe: r.equipe }))
    .filter((l) => l.debut || l.fin || l.h_voyage);

  function bindMon() {
    const go = async (to) => {
      if (dirty && !confirm('Vous avez des modifications non enregistrées. Changer de semaine quand même ?')) return;
      wk = to; try { await load(); renderMon(); } catch (e) { fail(e); }
    };
    if (!cible) {
      view.querySelector('#prev').onclick = () => go(shift(wk, -1));
      view.querySelector('#next').onclick = () => go(shift(wk, 1));
      view.querySelector('#now').onclick = () => go(isoWeekOf(new Date()));
    }
    const goTyped = () => {
      const s = Number(view.querySelector('#wkn').value); const a = Number(view.querySelector('#wky').value);
      if (Number.isInteger(s) && Number.isInteger(a) && a >= 2000 && a <= 2100 && s >= 1 && s <= semainesDe(a)) go({ annee: a, semaine: s });
    };
    if (!cible) {
      view.querySelector('#wkn').onchange = goTyped;
      view.querySelector('#wky').onchange = goTyped;
    }
    view.querySelector('tbody').oninput = (e) => {
      const f = e.target.dataset.f; if (!f) return;
      rows[Number(e.target.closest('tr').dataset.i)][f] = e.target.value;
      dirty = true; recalc();
    };
    // Entrée = créneau suivant : début -> fin -> début de la plage d'après (Maj + Entrée : en arrière).
    view.querySelector('tbody').onkeydown = (e) => {
      if (e.key !== 'Enter' || !e.target.dataset.f) return;
      const champs = [...view.querySelectorAll('tbody input[data-f=debut], tbody input[data-f=fin]')].filter((x) => !x.disabled);
      const i = champs.indexOf(e.target);
      if (i < 0) return;
      e.preventDefault();
      const next = champs[i + (e.shiftKey ? -1 : 1)];
      if (next) { next.focus(); try { next.select(); } catch { /* champ heure : pas de sélection de texte */ } }
    };
    view.querySelector('tbody').onchange = (e) => {
      const t = e.target;
      if (t.dataset.dup !== undefined) { const v = t.value; t.value = ''; if (v) copierJour(Number(t.dataset.dup), v); return; }
      if (t.dataset.abs !== undefined) {
        const jour = t.dataset.abs;
        const plein = t.value.endsWith(':1') && rows.some((r) => r.jour === jour && r.debut);
        if (plein && !confirm('Journée d’absence : effacer les heures saisies ce jour-là ?')) { t.value = absRows[jour] || ''; return; }
        if (t.value) absRows[jour] = t.value; else delete absRows[jour];
        if (plein) rows = rows.map((r) => (r.jour === jour ? emptyRow(r.jour, r.plage) : r));
        dirty = true;
        if (plein) renderMon(); else recalc();
      }
    };
    const frais = view.querySelector('#frais');
    const onFrais = (e) => {
      const k = e.target.dataset.g;
      if (!k) return;
      const x = fraisRows[Number(e.target.closest('tr').dataset.j)];
      x[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      if (k === 'pays') e.target.closest('tr').querySelector('[data-g=pays_autre]').hidden = x.pays !== 'Autre';
      dirty = true;
      recalcFrais();
    };
    frais.oninput = onFrais;
    frais.onchange = onFrais;
    view.querySelector('#xl').onclick = async (ev) => {
      ev.target.disabled = true;
      try { await L.download(cible ? `/pointage/gestion/${cible.id}/export.xlsx` : `/pointage/${wk.annee}/${wk.semaine}/export.xlsx`, `pointage-${data.annee}-S${String(data.semaine).padStart(2, '0')}.xlsx`); } catch (e) { fail(e); }
      ev.target.disabled = false;
    };
    const fill = view.querySelector('#fill');
    if (fill) fill.onclick = () => {
      let n = 0;
      rows.forEach((r, i) => {
        const s = data.suggestions[r.jour];
        if (!s || r.plage !== 1) return;
        for (const k of (avecVeh ? ['vehicule', 'equipe', 'affaire'] : ['affaire'])) if (!r[k] && s[k]) { r[k] = s[k]; n++; rows[i + 1][k] = rows[i + 1][k] || s[k]; }
      });
      dirty = dirty || n > 0; renderMon();
      toast(n ? 'Champs préremplis : vérifiez-les, puis complétez les heures.' : 'Aucune réservation à reporter cette semaine.');
    };
    const fp = view.querySelector('#fillplan');
    if (fp) fp.onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        const r = await appliquerPlanning();
        if (r.n) { dirty = true; renderMon(); toast('Planning repris : vérifiez, ajoutez vos heures, puis enregistrez.'); }
        else toast(r.trouve ? 'Rien à reprendre : les champs sont déjà remplis ou le planning est vide cette semaine.' : 'Votre nom n’apparaît pas dans le planning.');
      } catch (e) { fail(e); }
      ev.target.disabled = false;
    };
    const guard = (fn) => async (ev) => { ev.target.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { ev.target.disabled = false; } };
    const back = view.querySelector('#back');
    if (back) back.onclick = async () => {
      if (dirty && !confirm('Vous avez des modifications non enregistrées. Revenir sans les enregistrer ?')) return;
      cible = null; dirty = false;
      try { await renderGestion(); } catch (e) { fail(e); }
    };
    const csave = view.querySelector('#csave');
    if (csave) csave.onclick = guard(async () => { await save(); renderMon(); toast('Correction enregistrée : la personne en est informée.'); });
    const saveBtn = view.querySelector('#save');
    if (saveBtn) saveBtn.onclick = guard(async () => { await save(); renderMon(); toast('Feuille enregistrée.'); });
    const signBtn = view.querySelector('#sign');
    if (signBtn) signBtn.onclick = guard(async () => {
      if (!confirm('Signer la feuille de cette semaine ? Vous ne pourrez plus la modifier sans la rouvrir.')) return;
      await save();
      data = { ...data, ...(await api('POST', `/pointage/${wk.annee}/${wk.semaine}/signer`)) };
      buildRows();
      compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
      renderMon(); toast('Feuille signée.');
    });
    const reopen = view.querySelector('#reopen');
    if (reopen) reopen.onclick = guard(async () => {
      data = { ...data, ...(await api('POST', `/pointage/${wk.annee}/${wk.semaine}/rouvrir`)) };
      buildRows();
      compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
      renderMon();
    });

    // Semaines types
    const mdl = view.querySelector('#mdl');
    if (!mdl) return;
    const choisi = () => modeles.find((m) => String(m.id) === mdl.value);
    view.querySelector('#mapply').onclick = () => {
      const m = choisi(); if (!m) { toast('Choisissez une semaine type.'); return; }
      if (aDesDonnees() && !confirm('Remplacer les horaires saisis par cette semaine type ?')) return;
      vider(); appliquerModele(m); suggestionsSurJoursPleins(); dirty = true; note = `Semaine type « ${m.nom} » appliquée.`; renderMon();
    };
    view.querySelector('#mdel').onclick = guard(async () => {
      const m = choisi(); if (!m) { toast('Choisissez une semaine type.'); return; }
      if (!confirm(`Supprimer la semaine type « ${m.nom} » ?`)) return;
      await api('DELETE', `/pointage/modeles/${m.id}`);
      modeles = await api('GET', '/pointage/modeles'); renderMon(); toast('Semaine type supprimée.');
    });
    view.querySelector('#mprev').onclick = guard(async () => {
      const p = shift(wk, -1);
      const prev = await api('GET', `/pointage/${p.annee}/${p.semaine}`);
      const l = prev.lignes.filter((x) => x.debut);
      if (!l.length) { toast('La semaine précédente est vide.'); return; }
      if (aDesDonnees() && !confirm('Remplacer les horaires saisis par ceux de la semaine précédente ?')) return;
      vider();
      appliquerModele({ lignes: l.map((x) => ({ ...x, dow: prev.jours.findIndex((j) => j.jour === x.jour) })) });
      dirty = true; note = `Horaires recopiés de la semaine ${p.semaine}. Vérifiez-les, puis enregistrez.`; renderMon();
    });
    const form = view.querySelector('#msaveform');
    view.querySelector('#msave').onclick = () => { form.hidden = !form.hidden; if (!form.hidden) view.querySelector('#mnom').focus(); };
    view.querySelector('#mok').onclick = guard(async () => {
      const lignes = lignesModele();
      if (!lignes.length) { toast('Remplissez des heures avant d’enregistrer une semaine type.'); return; }
      await api('POST', '/pointage/modeles', { nom: view.querySelector('#mnom').value, lignes, defaut: view.querySelector('#mdef').checked });
      modeles = await api('GET', '/pointage/modeles'); renderMon(); toast('Semaine type enregistrée.');
    });
  }

  // ── Historique (mes feuilles, année par année) ─────────
  let histAnnee;
  async function renderHist() {
    const hh = await api('GET', `/pointage/historique${histAnnee ? `?annee=${histAnnee}` : ''}`);
    histAnnee = hh.annee;
    const annees = [...new Set([...hh.annees, new Date().getFullYear(), hh.annee])].sort((a, b) => b - a);
    const cptAnnee = await api('GET', `/pointage/soldes?annee=${hh.annee}`).catch(() => null);
    const tot = hh.feuilles.reduce((t, f) => ({ v: t.v + f.totaux.voyage, j: t.j + f.totaux.jour, n: t.n + f.totaux.nuit, hs: t.hs + (f.heures_sup || 0), fr: t.fr + f.frais_total }), { v: 0, j: 0, n: 0, hs: 0, fr: 0 });
    view.innerHTML = `${comptHtml(cptAnnee)}<div class="toolbar">
        <b>Année</b><select id="hy" style="width:100px">${annees.map((a) => `<option ${a === hh.annee ? 'selected' : ''}>${a}</option>`).join('')}</select>
        <span class="muted small">Toutes vos feuilles sont conservées : rien n’est supprimé d’une année à l’autre.</span>
        <span class="grow"></span><button class="btn" id="hxl" ${hh.feuilles.length ? '' : 'disabled'}>Exporter l’année en Excel</button></div>
      <div class="panel scroll-x">${hh.feuilles.length ? `<table><thead><tr><th>Semaine</th><th>Dates</th><th>Statut</th><th style="text-align:right">Jour (h)</th><th style="text-align:right">Nuit (h)</th><th style="text-align:right">Voyage (h)</th><th style="text-align:right">Heures sup (h)</th><th>Absences</th><th style="text-align:right">Frais</th><th></th></tr></thead>
        <tbody>${hh.feuilles.map((f) => `<tr><td><b>S${f.semaine}</b></td><td>${esc(dayShort(f.du))} → ${esc(dayShort(f.au))}</td><td><span class="badge ${STATUT[f.statut][1]}">${STATUT[f.statut][0]}</span></td>
          <td style="text-align:right">${h(f.totaux.jour) || '0'}</td><td style="text-align:right">${h(f.totaux.nuit) || '0'}</td><td style="text-align:right">${h(f.totaux.voyage) || '0'}</td>
          <td style="text-align:right">${f.heures_sup === null ? '<span class="muted">à signer</span>' : (h(f.heures_sup) || '0')}</td><td>${esc(absResume(f.absences))}</td><td style="text-align:right">${money(f.frais_total)}</td>
          <td style="text-align:right;white-space:nowrap"><button class="btn small" data-open="${f.semaine}">Ouvrir</button> <button class="btn small" data-xls="${f.semaine}">Excel</button></td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="3">TOTAL ${hh.annee}</td><td style="text-align:right">${h(tot.j) || '0'}</td><td style="text-align:right">${h(tot.n) || '0'}</td><td style="text-align:right">${h(tot.v) || '0'}</td><td style="text-align:right">${h(tot.hs) || '0'}</td><td></td><td style="text-align:right">${money(tot.fr)}</td><td></td></tr></tfoot></table>`
        : `<div class="empty" style="padding:16px">Aucune feuille en ${hh.annee}.</div>`}</div>`;
    view.querySelector('#hy').onchange = (e) => { histAnnee = Number(e.target.value); renderHist().catch(fail); };
    view.querySelector('#hxl').onclick = async (ev) => { ev.target.disabled = true; try { await L.download(`/pointage/historique/${hh.annee}/export.xlsx`, `pointage-${hh.annee}-recapitulatif.xlsx`); } catch (e) { fail(e); } ev.target.disabled = false; };
    view.onclick = async (e) => {
      const o = e.target.closest('[data-open]'); const x = e.target.closest('[data-xls]');
      if (o) { wk = { annee: hh.annee, semaine: Number(o.dataset.open) }; tab = 'mon'; view.onclick = null; renderTabs(); try { await load(); renderMon(); } catch (err) { fail(err); } }
      if (x) { x.disabled = true; try { await L.download(`/pointage/${hh.annee}/${x.dataset.xls}/export.xlsx`, `pointage-${hh.annee}-S${String(x.dataset.xls).padStart(2, '0')}.xlsx`); } catch (err) { fail(err); } x.disabled = false; }
    };
  }

  // ── Validation (gestionnaire) ──────────────────────────
  async function renderGestion() {
    const [g, cds] = await Promise.all([api('GET', `/pointage/gestion?annee=${wk.annee}&semaine=${wk.semaine}`), api('GET', '/pointage/codes').catch(() => codes)]);
    codes = cds;
    view.innerHTML = `<div class="toolbar">
        <button class="btn small" id="prev">◀</button><b style="margin:0 8px">Semaine n° ${g.semaine} · ${esc(rangeLabel(g.jours))}</b><button class="btn small" id="next">▶</button><button class="btn small" id="now">Cette semaine</button>
      </div>
      <div class="panel">${g.feuilles.length ? `<table><thead><tr><th>Personne</th><th>Statut</th><th style="text-align:right">Jour (h)</th><th style="text-align:right">Nuit (h)</th><th style="text-align:right">Voyage (h)</th><th></th></tr></thead>
        <tbody>${g.feuilles.map((f) => `<tr><td><b>${esc(f.user_nom)}</b></td><td><span class="badge ${STATUT[f.statut][1]}">${STATUT[f.statut][0]}</span></td>
          <td style="text-align:right">${h(f.totaux.jour) || '0'}</td><td style="text-align:right">${h(f.totaux.nuit) || '0'}</td><td style="text-align:right">${h(f.totaux.voyage) || '0'}</td>
          <td style="text-align:right;white-space:nowrap"><button class="btn small" data-corr="${f.id}" data-nom="${esc(f.user_nom)}">Corriger</button> <button class="btn small" data-cmt="${f.id}">Commentaire</button> <button class="btn small" data-xl="${f.id}" data-nom="${esc(f.user_nom)}">Excel</button> ${f.statut === 'signe' ? `<button class="btn small primary" data-saisir="${f.id}">Marquer saisi</button>` : ''}</td></tr>
          ${commentFor === f.id ? `<tr><td colspan="6"><div class="toolbar"><textarea id="ctxt" rows="2" maxlength="1000" placeholder="Message pour ${esc(f.user_nom)} (il le verra sur sa feuille et dans ses notifications)" style="flex:1;min-width:260px"></textarea><button class="btn primary" id="csend">Envoyer</button><button class="btn" id="ccancel">Annuler</button></div></td></tr>` : ''}`).join('')}</tbody></table>`
        : '<div class="empty" style="padding:16px">Aucune feuille pour cette semaine.</div>'}</div>
      <h3 style="margin:18px 0 6px;font-size:15px">Codes d’activité proposés dans « N° affaire »</h3>
      <div class="panel" style="padding:10px 14px"><div id="codes-list">${codes.map((c) => `<span class="chip">${esc(c.code)}${c.libelle && c.libelle !== c.code ? ` <span class="muted small">${esc(c.libelle)}</span>` : ''} <button class="x" data-delcode="${esc(c.code)}" title="Retirer ce code" aria-label="Retirer ${esc(c.code)}">×</button></span>`).join('') || '<span class="muted">Aucun code.</span>'}</div>
        <div class="toolbar" style="margin-top:8px"><input id="ncode" placeholder="Code (ex. Bureau)" maxlength="30" style="max-width:180px"><input id="nlib" placeholder="Libellé (facultatif)" maxlength="80" style="max-width:240px"><button class="btn" id="addcode">Ajouter le code</button></div></div>`;
    const go = (to) => { wk = to; renderGestion().catch(fail); };
    view.querySelector('#prev').onclick = () => go(shift(wk, -1));
    view.querySelector('#next').onclick = () => go(shift(wk, 1));
    view.querySelector('#now').onclick = () => go(isoWeekOf(new Date()));
    view.onclick = async (e) => {
      const t = e.target;
      const x = t.closest('[data-xl]');
      if (x) {
        x.disabled = true;
        try { await L.download(`/pointage/gestion/${x.dataset.xl}/export.xlsx`, `pointage-${g.annee}-S${String(g.semaine).padStart(2, '0')}-${x.dataset.nom.replace(/[^A-Za-z0-9]+/g, '_')}.xlsx`); } catch (err) { fail(err); }
        x.disabled = false;
        return;
      }
      const c = t.closest('[data-corr]');
      if (c) { cible = { id: Number(c.dataset.corr), nom: c.dataset.nom }; commentFor = null; try { await load(); renderMon(); } catch (err) { cible = null; fail(err); } return; }
      const m = t.closest('[data-cmt]');
      if (m) { commentFor = Number(m.dataset.cmt); await renderGestion(); view.querySelector('#ctxt')?.focus(); return; }
      if (t.closest('#ccancel')) { commentFor = null; await renderGestion(); return; }
      if (t.closest('#csend')) {
        const texte = view.querySelector('#ctxt').value;
        try { await api('POST', `/pointage/gestion/${commentFor}/commentaire`, { texte }); commentFor = null; await renderGestion(); toast('Commentaire envoyé.'); } catch (err) { fail(err); }
        return;
      }
      const d = t.closest('[data-delcode]');
      if (d) { try { await api('DELETE', `/pointage/codes/${encodeURIComponent(d.dataset.delcode)}`); await renderGestion(); } catch (err) { fail(err); } return; }
      if (t.closest('#addcode')) {
        try { await api('POST', '/pointage/codes', { code: view.querySelector('#ncode').value, libelle: view.querySelector('#nlib').value }); await renderGestion(); toast('Code ajouté.'); } catch (err) { fail(err); }
        return;
      }
      const b = t.closest('[data-saisir]'); if (!b) return;
      b.disabled = true;
      try { await api('POST', `/pointage/gestion/${b.dataset.saisir}/saisir`); await renderGestion(); toast('Feuille marquée saisie.'); } catch (err) { fail(err); b.disabled = false; }
    };
  }

  // ── Planning de l'entreprise (fichier Excel SharePoint, lecture seule) ──
  // Une personne voit sa propre ligne sur 6 semaines ; la gestion voit tout le monde, semaine par semaine.
  let planFiltre = ''; let planGroupe = ''; let planFormation = '';
  const JOURS_COURTS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  // Texte noir ou blanc selon la couleur de fond de la case (comme dans l'Excel).
  const encre = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return (0.299 * r + 0.587 * g + 0.114 * b) < 140 ? '#fff' : '#000'; };
  const blk = (txt, k, etiq) => `<div class="blk" style="${k ? `background:${k};color:${encre(k)}` : ''}">${etiq ? `<i>${etiq}</i>` : ''}${esc(txt)}</div>`;
  // une seule case = journée complète ; sinon matin et après-midi séparés ; couleurs de l'Excel
  const cellPlan = (d) => {
    if (!d) return '';
    const corps = d.plein ? blk(d.m, d.cm) : blk(d.m || '—', d.cm, 'Matin') + blk(d.a || '—', d.ca, 'Après-midi');
    return corps + (d.n || []).map((x, i) => blk(x, (d.nc || [])[i], '🌙')).join('');
  };
  async function renderPlanning() {
    const mine = !voirTout();
    const p = await api('GET', `/pointage/planning?annee=${wk.annee}&semaine=${wk.semaine}&semaines=${mine ? 6 : 1}`);
    const tds = (w, l) => w.jours.map((j, i) => `<td class="${i > 4 ? 'we' : ''}">${cellPlan(l.jours[j.jour])}</td>`).join('');
    let corps;
    if (mine) {
      const l = p.lignes[0];
      corps = l ? `<table class="pl"><thead><tr><th>Semaine</th>${JOURS_COURTS.map((n) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${p.semaines.map((w) => `<tr><td class="nom"><b>S${w.semaine}</b><br><span class="muted small">${esc(dayShort(w.jours[0].jour))} → ${esc(dayShort(w.jours[6].jour))}</span></td>${tds(w, l)}</tr>`).join('')}</tbody></table>`
        : `<div class="empty" style="padding:16px">${esc(p.message || 'Rien dans le planning pour ces semaines.')}</div>`;
    } else {
      const w = p.semaines[0];
      const f = planFiltre.trim().toLowerCase();
      const lignes = p.lignes.filter((l) => (!planGroupe || (l.groupe || '') === planGroupe) && (!planFormation || (l.formations || []).includes(planFormation)) && (!f || l.nom.toLowerCase().includes(f) || (l.groupe || '').toLowerCase().includes(f)));
      // Un bloc par section (BE, Carvin, Le Havre, Le Sud...) comme dans l'Excel : titre, effectif, tableau.
      const sections = [];
      for (const l of lignes) {
        const g = l.groupe || '';
        let s = sections.find((x) => x.g === g);
        if (!s) { s = { g, lignes: [] }; sections.push(s); }
        s.lignes.push(l);
      }
      const entete = `<thead><tr><th>Personne</th>${w.jours.map((j, i) => `<th class="${i > 4 ? 'we' : ''}">${JOURS_COURTS[i]} ${j.numero}/${j.jour.slice(5, 7)}</th>`).join('')}</tr></thead>`;
      corps = sections.length ? `<div class="plwrap">${sections.map((s) => `<section class="plsec"><h4><span>${esc(s.g || 'Sans section')}</span><small>${s.lignes.length} personne${s.lignes.length > 1 ? 's' : ''}</small></h4>
        <table class="pl">${entete}<tbody>${s.lignes.map((l) => `<tr class="${l.moi ? 'moi' : ''}"><td class="nom"><b>${esc(l.nom)}</b></td>${tds(w, l)}</tr>`).join('')}</tbody></table></section>`).join('')}</div>`
        : '<div class="empty" style="padding:16px">Aucune ligne.</div>';
    }
    // Formations proposées : celles qu'au moins une personne du planning a à jour (avec l'effectif).
    const cpt = new Map();
    for (const l of p.lignes) for (const n of l.formations || []) cpt.set(n, (cpt.get(n) || 0) + 1);
    const lesFormations = [...cpt.entries()].sort((a, b) => a[0].localeCompare(b[0], 'fr'));
    const nonRetrouves = p.lignes.filter((l) => l.formations === null).map((l) => l.nom);
    const maj = p.maj ? ` · fichier actualisé le ${esc(new Date(p.maj).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}` : '';
    view.innerHTML = `<div class="toolbar"><button class="btn small" id="prev">◀</button><b style="margin:0 8px">${mine ? `À partir de la semaine ${p.semaine}` : `Semaine n° ${p.semaine} · ${esc(rangeLabel(p.semaines[0].jours))}`}</b><button class="btn small" id="next">▶</button><button class="btn small" id="now">Cette semaine</button>
        ${mine ? '' : `<select id="pg" style="max-width:170px;margin-left:12px"><option value="">Toutes les sections</option>${[...new Set(p.lignes.map((l) => l.groupe || '').filter(Boolean))].map((g) => `<option ${g === planGroupe ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
        ${p.formations ? `<select id="pfm" style="max-width:220px;margin-left:8px" title="Formations et habilitations à jour (QHSE)"><option value="">Toutes les formations</option>${lesFormations.map(([n, c]) => `<option value="${esc(n)}" ${n === planFormation ? 'selected' : ''}>${esc(n)} (${c})</option>`).join('')}</select>` : ''}
        <input id="pf" type="search" placeholder="Filtrer (nom, section)…" value="${esc(planFiltre)}" style="max-width:220px;margin-left:8px">`}</div>
      ${!mine && p.formations && planFormation && nonRetrouves.length ? `<div class="hint">${nonRetrouves.length} personne${nonRetrouves.length > 1 ? 's' : ''} du planning non retrouvée${nonRetrouves.length > 1 ? 's' : ''} dans QHSE (nom ou prénom écrit autrement), donc absente${nonRetrouves.length > 1 ? 's' : ''} de ce filtre : ${esc(nonRetrouves.join(', '))}.</div>` : ''}
      ${p.erreur ? `<div class="hint">Le fichier n’a pas pu être actualisé (${esc(p.erreur)}). Dernière version connue affichée.</div>` : ''}
      ${p.manquants.length ? `<div class="hint">Pas d’onglet planning pour ${esc(p.manquants.join(', '))}.</div>` : ''}
      <div class="panel scroll-x">${corps}</div>
      <p class="muted small">Planning de l’entreprise, en lecture seule${maj}. Pour le modifier, passez par le fichier Excel du planning.</p>`;
    const go = (to) => { wk = to; renderPlanning().catch(fail); };
    view.querySelector('#prev').onclick = () => go(shift(wk, mine ? -4 : -1));
    view.querySelector('#next').onclick = () => go(shift(wk, mine ? 4 : 1));
    view.querySelector('#now').onclick = () => go(isoWeekOf(new Date()));
    const pg = view.querySelector('#pg');
    if (pg) pg.onchange = () => { planGroupe = pg.value; renderPlanning().catch(fail); };
    const pfm = view.querySelector('#pfm');
    if (pfm) pfm.onchange = () => { planFormation = pfm.value; renderPlanning().catch(fail); };
    const pf = view.querySelector('#pf');
    if (pf) pf.oninput = () => { planFiltre = pf.value; renderPlanning().then(() => { const e = view.querySelector('#pf'); e.focus(); e.setSelectionRange(e.value.length, e.value.length); }).catch(fail); };
  }

  // ── Compteurs (gestionnaire) : contrat, congés acquis, report de récupération ──
  let cptAnnee = new Date().getFullYear();
  async function renderCompteurs() {
    const g = await api('GET', `/pointage/gestion/soldes?annee=${cptAnnee}`);
    view.innerHTML = `<div class="toolbar"><b>Année</b><input id="cy" type="number" min="2000" max="2100" value="${g.annee}" style="width:84px">
        <span class="muted small">Durée du contrat, congés payés acquis (en jours) et report des heures de récupération (en heures, au 1er janvier). Report vide = solde de fin d’année précédente, calculé tout seul.</span></div>
      <div class="panel scroll-x">${g.personnes.length ? `<table class="pt"><thead><tr><th>Personne</th><th>Contrat (h/sem)</th><th>CP acquis (j)</th><th>CP pris</th><th>CP solde</th><th>Report récup (h)</th><th>Heures sup</th><th>Récup prise (h)</th><th>Solde récup</th><th></th></tr></thead>
        <tbody>${g.personnes.map((p) => `<tr data-u="${p.user_id}" data-nom="${esc(p.user_nom)}"><td><b>${esc(p.user_nom)}</b></td>
          <td><input class="num" data-k="heures_hebdo" inputmode="decimal" value="${esc(num(p.heures_hebdo))}"></td>
          <td><input class="num" data-k="cp_acquis" inputmode="decimal" value="${esc(num(p.cp.acquis))}"></td>
          <td class="calc">${num(p.cp.pris)}</td><td class="calc"><b>${num(p.cp.solde)}</b></td>
          <td><input class="num" data-k="recup_initial" inputmode="decimal" value="${p.recup.report_auto ? '' : esc(num(p.recup.initial))}" placeholder="${esc(num(p.recup.initial))}"></td>
          <td class="calc">${num(p.recup.hs)}</td><td class="calc">${num(p.recup.pris)}</td><td class="calc"><b>${num(p.recup.solde)}</b> <span class="muted small">(${num(p.recup.solde_jours)} j)</span></td>
          <td><button class="btn small primary" data-save>Enregistrer</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty" style="padding:16px">Personne n’a encore de feuille. Les personnes apparaissent dès leur premier pointage.</div>'}</div>
      <p class="muted small" style="margin-top:8px">Règles : heures supplémentaires = heures de la semaine au-delà du contrat (les absences réduisent ce seuil de contrat ÷ 5 par jour) ; une récupération prise retire contrat ÷ 5 par jour. Seules les semaines signées ou saisies comptent.</p>`;
    view.querySelector('#cy').onchange = (e) => { const a = Number(e.target.value); if (Number.isInteger(a) && a >= 2000 && a <= 2100) { cptAnnee = a; renderCompteurs().catch(fail); } };
    view.onclick = async (e) => {
      const b = e.target.closest('[data-save]'); if (!b) return;
      const tr = b.closest('tr');
      const v = (k) => tr.querySelector(`[data-k="${k}"]`).value.trim();
      b.disabled = true;
      try {
        await api('PUT', `/pointage/gestion/soldes/${tr.dataset.u}`, { annee: g.annee, user_nom: tr.dataset.nom, heures_hebdo: v('heures_hebdo'), cp_acquis: v('cp_acquis') || '0', recup_initial: v('recup_initial') });
        await renderCompteurs(); toast('Compteurs enregistrés.');
      } catch (err) { fail(err); b.disabled = false; }
    };
  }

  // ── Onglets ────────────────────────────────────────────
  function renderTabs() {
    tabsEl.innerHTML = [['mon', 'Mon pointage'], ['hist', 'Historique'], ['plan', 'Planning'], ...(isManager() ? [['gestion', 'Validation'], ['compteurs', 'Compteurs']] : [])]
      .map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${n}</button>`).join('');
  }
  tabsEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    if (dirty && (tab === 'mon' || cible) && !confirm('Vous avez des modifications non enregistrées. Quitter quand même ?')) return;
    tab = b.dataset.tab; dirty = false; cible = null; commentFor = null; view.onclick = null; renderTabs();
    try {
      if (tab === 'mon') { await load(); renderMon(); }
      else if (tab === 'hist') await renderHist();
      else if (tab === 'plan') await renderPlanning();
      else if (tab === 'gestion') await renderGestion();
      else await renderCompteurs();
    } catch (err) { view.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  document.getElementById('theme').onclick = L.toggleTheme;
  (async () => {
    try {
      const meInfo = await api('GET', '/pointage/me');
      me = meInfo.user;
      avecVeh = meInfo.vehicule_equipe !== false;   // BE et administration : pas de véhicule ni d'équipe (heures de voyage conservées)
      if (meInfo.forfaits) forfaits = meInfo.forfaits;
      document.getElementById('who').textContent = `${me.nom} · ${me.role}`;
      codes = await api('GET', '/pointage/codes');
      renderTabs();
      await load();
      renderMon();
    } catch (e) { view.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
