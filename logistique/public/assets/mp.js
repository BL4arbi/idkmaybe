// Téléphone : /m/pointage. Même API et mêmes règles que la page bureau, écran pensé pour le pouce :
// une semaine, une carte par jour (on touche pour ouvrir), barre fixe en bas avec le total et « Enregistrer / Signer ».
(() => {
  const { esc, api, toast } = L;
  const app = document.getElementById('app');
  let avecVeh = true;
  let me; let data; let codes = []; let modeles = []; let compt = null;
  let rows = []; let fraisRows = []; let absRows = {};
  let forfaits = { repas: 20.7, hotel: 55.1, hotel_paris: 74.3 };
  let dirty = false; let openDay = -1; let note = '';
  const fail = (e) => toast(e.message, 4500);

  // ── Semaines ISO (mêmes règles que le serveur) ──
  const DAY = 86400000;
  const isoWeekOf = (d) => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return { annee: t.getUTCFullYear(), semaine: Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / DAY + 1) / 7) }; };
  const mondayOf = (a, s) => { const j4 = new Date(Date.UTC(a, 0, 4)); return new Date(j4.getTime() - ((j4.getUTCDay() + 6) % 7) * DAY + (s - 1) * 7 * DAY); };
  const shift = ({ annee, semaine }, n) => { const m = new Date(mondayOf(annee, semaine).getTime() + n * 7 * DAY); return isoWeekOf(new Date(m.getUTCFullYear(), m.getUTCMonth(), m.getUTCDate())); };
  let wk = isoWeekOf(new Date());
  const dayFr = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const todayIso = () => new Date().toLocaleDateString('sv-SE');

  // ── Heures (miroir du serveur : quart d'heure, nuit 22h-6h) ──
  const mins = (v) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
  const quart = (x) => Math.round(x * 4) / 4;
  const nuitMin = (a, b) => [[0, 360], [1320, 1800], [2760, 2880]].reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  function totauxJour(list) {
    let total = 0; let nuit = 0; let voyage = 0;
    for (const p of list) {
      const a = mins(p.debut); let b = mins(p.fin);
      if (a !== null && b !== null) { if (b <= a) b += 1440; total += (b - a) / 60; nuit += nuitMin(a, b) / 60; }
      voyage += Number(String(p.h_voyage || '0').replace(',', '.')) || 0;
    }
    if (voyage > total + 1e-9) return { erreur: 'Voyage supérieur aux heures du jour' };
    let jour = total - nuit;
    const surJour = Math.min(voyage, jour);
    jour -= surJour; nuit -= voyage - surJour;
    return { voyage: quart(voyage), jour: quart(jour), nuit: quart(nuit), total: quart(total) };
  }
  const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
  const hm = (v) => String(v || '').slice(0, 5).replace(/^0/, '');

  const ABS_OPTS = [['', 'Aucune absence'], ['cp:1', 'Congé payé'], ['cp:0.5', 'Congé payé ½ journée'], ['recup:1', 'Récupération'], ['recup:0.5', 'Récupération ½ journée'],
    ['maladie:1', 'Maladie'], ['maladie:0.5', 'Maladie ½ journée'], ['ferie:1', 'Jour férié'], ['autre:1', 'Autre absence'], ['autre:0.5', 'Autre absence ½ journée']];
  const ABS_COURT = { cp: 'Congé payé', recup: 'Récup', maladie: 'Maladie', ferie: 'Férié', autre: 'Absence' };
  const absList = () => Object.entries(absRows).filter(([, v]) => v).map(([jour, v]) => { const [type, duree] = v.split(':'); return { jour, type, duree: Number(duree) }; });

  const editable = () => data.statut === 'brouillon';
  const voirTout = () => me.role === 'gestionnaire' || me.role === 'planning';
  const STATUT = { brouillon: ['Brouillon', 'warn'], signe: ['Signé', 'info'], saisi: ['Saisi', 'ok'] };
  const COPIE = ['debut', 'fin', 'h_voyage', 'poste', 'vehicule', 'equipe', 'affaire'];
  const emptyRow = (jour, plage) => ({ jour, plage, debut: '', fin: '', h_voyage: '', poste: '', vehicule: '', equipe: '', affaire: '' });
  const lastAffaire = (v) => {
    const k = `tq.affaire.${me.id}`;
    try { if (v === undefined) return localStorage.getItem(k) || ''; if (String(v).trim()) localStorage.setItem(k, String(v).trim()); } catch { /* stockage indisponible */ }
    return '';
  };

  function buildRows() {
    rows = [];
    for (const j of data.jours) for (const plage of [1, 2]) {
      const l = data.lignes.find((x) => x.jour === j.jour && x.plage === plage) || {};
      rows.push({ jour: j.jour, plage, debut: l.debut || '', fin: l.fin || '', h_voyage: l.h_voyage ? String(l.h_voyage).replace('.', ',') : '', poste: l.poste || '', vehicule: l.vehicule || '', equipe: l.equipe || '', affaire: l.affaire || '' });
    }
    fraisRows = data.jours.map((j) => { const x = (data.frais || []).find((y) => y.jour === j.jour) || {}; return { jour: j.jour, pays: x.pays || '', pays_autre: x.pays_autre || '', repas: !!x.repas, hotel: x.hotel || '', divers_libelle: x.divers_libelle || '', divers_montant: x.divers_montant ? String(x.divers_montant).replace('.', ',') : '' }; });
    absRows = {};
    for (const a of data.absences || []) absRows[a.jour] = `${a.type}:${Number(a.duree)}`;
    dirty = false;
  }
  function appliquerModele(m) {
    for (const l of m.lignes) {
      const i = l.dow * 2 + (l.plage - 1);
      if (rows[i]) rows[i] = { ...rows[i], debut: l.debut || '', fin: l.fin || '', h_voyage: l.h_voyage ? String(l.h_voyage).replace('.', ',') : '', poste: l.poste || '', vehicule: l.vehicule || '', equipe: l.equipe || '', affaire: l.affaire || '' };
    }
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
    data = await api('GET', `/pointage/${wk.annee}/${wk.semaine}`);
    buildRows(); note = '';
    const [c, m] = await Promise.all([api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => null), api('GET', '/pointage/modeles').catch(() => [])]);
    compt = c; modeles = m;
    if (editable() && data.version === 0 && !data.lignes.length && !(data.absences || []).length) {
      const def = modeles.find((x) => x.defaut);
      if (def) { appliquerModele(def); note = `Semaine préremplie avec votre semaine type « ${def.nom} ». Vérifiez, puis enregistrez.`; }
    }
    await planningAuto();
    const t = todayIso();
    const i = data.jours.findIndex((j) => j.jour === t);
    openDay = i >= 0 ? i : -1;
  }

  // ── Affichage ──
  const dayTotals = (d) => totauxJour(rows.filter((r) => r.jour === data.jours[d].jour));
  function daySummary(d) {
    const j = data.jours[d].jour;
    const a = absRows[j];
    const plages = rows.filter((r) => r.jour === j && r.debut && r.fin).map((r) => `${hm(r.debut)}-${hm(r.fin)}`).join(' · ');
    const abs = a ? `${ABS_COURT[a.split(':')[0]]}${a.endsWith(':0.5') ? ' ½' : ''}` : '';
    const aff = rows.find((r) => r.jour === j && r.affaire)?.affaire;
    const t = dayTotals(d);
    return { txt: [abs, plages, aff].filter(Boolean).join(' · ') || 'Rien de saisi', tot: t.erreur ? '⚠' : (t.total ? `${num(t.total)} h` : '') };
  }
  function updateTotals() {
    let tv = 0; let tj = 0; let tn = 0;
    data.jours.forEach((j, d) => {
      const s = daySummary(d);
      const el = app.querySelector(`[data-sum="${d}"]`); if (el) el.textContent = s.txt;
      const tt = app.querySelector(`[data-tot="${d}"]`); if (tt) tt.textContent = s.tot;
      const t = dayTotals(d);
      if (!t.erreur) { tv += t.voyage; tj += t.jour; tn += t.nuit; }
      const err = app.querySelector(`[data-err="${d}"]`); if (err) err.textContent = t.erreur || '';
    });
    const total = tj + tn + tv;
    const contrat = compt ? compt.heures_hebdo : 35;
    const seuil = Math.max(0, contrat - absList().reduce((s, a) => s + a.duree * contrat / 5, 0));
    const hs = Math.max(0, quart(total - seuil));
    const el = app.querySelector('#bar-tt');
    if (el) el.innerHTML = `<b>${num(total)} h</b> sur ${num(seuil)} h${hs ? ` · <b>${num(hs)} h sup</b>` : ''}<br><span class="muted">jour ${num(tj)} · nuit ${num(tn)} · voyage ${num(tv)}</span>`;
    let f = 0;
    fraisRows.forEach((x, i) => {
      const t = (x.repas ? forfaits.repas : 0) + (x.hotel === 'paris' ? forfaits.hotel_paris : x.hotel === 'standard' ? forfaits.hotel : 0) + (Number(String(x.divers_montant).replace(',', '.')) || 0);
      f += t;
      const e = app.querySelector(`[data-fr="${i}"]`); if (e) e.textContent = t ? `${t.toFixed(2).replace('.', ',')} €` : '';
    });
    const ef = app.querySelector('#frais-tot'); if (ef) ef.textContent = f ? `Frais de la semaine : ${f.toFixed(2).replace('.', ',')} €` : '';
  }

  function dayBody(d) {
    const j = data.jours[d];
    const ro = editable() ? '' : 'disabled';
    const [r1, r2] = [rows[d * 2], rows[d * 2 + 1]];
    const fx = fraisRows[d];
    const sug = data.suggestions[j.jour];
    const affChips = [...new Set([...(sug?.affaire ? [sug.affaire] : []), lastAffaire(), ...codes.map((c) => c.code)].filter(Boolean))].slice(0, 12);
    const plage = (r, n) => `<div><span class="muted small">${n}</span><div class="plg"><label class="f">Début<input type="time" data-i="${r.plage - 1 + d * 2}" data-f="debut" value="${esc(r.debut)}" ${ro}></label><label class="f">Fin<input type="time" data-i="${r.plage - 1 + d * 2}" data-f="fin" value="${esc(r.fin)}" ${ro}></label></div></div>`;
    return `<div class="bd">
      <label class="f">Absence<select data-abs="${esc(j.jour)}" ${ro}>${ABS_OPTS.map(([v, n]) => `<option value="${v}" ${(absRows[j.jour] || '') === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div style="margin-top:10px">${plage(r1, 'Matin')}</div>
      <div style="margin-top:6px">${plage(r2, 'Après-midi ou soir')}</div>
      <p class="err small" data-err="${d}"></p>
      <label class="f">N° d’affaire ou code<input data-i="${d * 2}" data-f="affaire" data-aff="${d}" autocomplete="off" value="${esc(r1.affaire)}" ${ro}></label>
      ${editable() ? `<div class="chips">${affChips.map((c) => `<button type="button" class="chip ${r1.affaire === c ? 'on' : ''}" data-chip="${esc(c)}" data-d="${d}">${esc(c)}</button>`).join('')}</div>` : ''}
      <details><summary>${avecVeh ? 'Détails (voyage, poste, véhicule, équipe)' : 'Détails (voyage, poste)'}</summary>
        <label class="f">Heures de voyage (comprises dans les plages)<input data-i="${d * 2}" data-f="h_voyage" inputmode="decimal" placeholder="0" value="${esc(r1.h_voyage)}" ${ro}></label>
        <label class="f">Poste<select data-i="${d * 2}" data-f="poste" ${ro}><option value=""></option>${['Jour', 'Matin', 'Ap M', 'Nuit'].map((p) => `<option ${r1.poste === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        ${avecVeh ? `<label class="f">Véhicule<input data-i="${d * 2}" data-f="vehicule" value="${esc(r1.vehicule)}" ${ro}></label>
        <label class="f">Équipe avec…<input data-i="${d * 2}" data-f="equipe" value="${esc(r1.equipe)}" ${ro}></label>` : ''}
        ${avecVeh && sug && editable() ? `<p class="muted small">Réservation : ${esc(sug.vehicule)}${sug.equipe ? ' · ' + esc(sug.equipe) : ''} <button type="button" class="btn small" data-sug="${d}">Reprendre</button></p>` : ''}
      </details>
      <details><summary>Note de frais <span class="muted small" data-fr="${d}"></span></summary>
        <label class="f">Intervention à l’étranger<select data-g="pays" data-j="${d}" ${ro}><option value="">France</option>${['Suisse', 'Allemagne', 'Autre'].map((p) => `<option ${fx.pays === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="f" ${fx.pays === 'Autre' ? '' : 'hidden'} data-paysbox="${d}">Pays<input data-g="pays_autre" data-j="${d}" value="${esc(fx.pays_autre)}" ${ro}></label>
        <label class="card row" style="margin:10px 0 0"><input type="checkbox" data-g="repas" data-j="${d}" ${fx.repas ? 'checked' : ''} ${ro} style="width:24px;height:24px"> <span>Repas : ${num(forfaits.repas)} €</span></label>
        <label class="f">Hôtel<select data-g="hotel" data-j="${d}" ${ro}><option value="">Aucun</option><option value="standard" ${fx.hotel === 'standard' ? 'selected' : ''}>${num(forfaits.hotel)} €</option><option value="paris" ${fx.hotel === 'paris' ? 'selected' : ''}>Paris / 92-93-94 : ${num(forfaits.hotel_paris)} €</option></select></label>
        <label class="f">Divers (péage, parking…)<input data-g="divers_libelle" data-j="${d}" value="${esc(fx.divers_libelle)}" ${ro}></label>
        <label class="f">Montant divers (€)<input data-g="divers_montant" data-j="${d}" inputmode="decimal" value="${esc(fx.divers_montant)}" ${ro}></label>
      </details>
      ${editable() ? `<label class="f" style="margin-top:12px">Copier ce jour vers…<select data-dup="${d}"><option value="">Choisir</option>${d < 4 ? '<option value="suivants">les jours suivants (jusqu’à vendredi)</option>' : ''}<option value="ouvres">tous les jours ouvrés</option></select></label>` : ''}
    </div>`;
  }

  function render() {
    const [stTxt, stKind] = STATUT[data.statut];
    const t = todayIso();
    const notes = (data.notes || []).length ? `<div class="card"><b>Messages de la gestion</b>${data.notes.map((n) => `<div class="note2 ${n.lu_at ? '' : 'new'}"><span class="badge ${n.type === 'correction' ? 'warn' : 'info'}">${n.type === 'correction' ? 'Correction' : 'Commentaire'}</span> <b>${esc(n.auteur_nom)}</b><div>${esc(n.texte)}</div></div>`).join('')}</div>` : '';
    const c = compt;
    const cpt = c ? `<div class="card"><div class="cpt2"><div><span class="muted small">Congés payés restants</span><br><b>${num(c.cp.solde)} j</b><div class="muted small">acquis ${num(c.cp.acquis)} · pris ${num(c.cp.pris)}</div></div>
      <div><span class="muted small">Récupération</span><br><b>${num(c.recup.solde)} h</b><div class="muted small">soit ${num(c.recup.solde_jours)} j · heures sup ${num(c.recup.hs)}</div></div></div></div>` : '';
    app.innerHTML = `<div class="ph-top"><a href="/m/accueil" class="btn small" style="text-decoration:none" aria-label="Retour">◀</a><h2 class="grow" style="font-size:18px">Pointage</h2><button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button></div>
      ${vuesHtml('saisie')}
      <div class="wk"><button class="btn" id="prev" aria-label="Semaine précédente">◀</button>
        <div class="mid"><b>Semaine ${data.semaine}</b><div class="muted small">${esc(dayFr(data.jours[0].jour))} → ${esc(dayFr(data.jours[6].jour))} ${data.annee}</div></div>
        <button class="btn" id="next" aria-label="Semaine suivante">▶</button></div>
      <p style="text-align:center;margin:0 0 8px"><span class="badge ${stKind}">${stTxt}</span> <button class="btn small" id="now">Cette semaine</button></p>
      ${note ? `<div class="card" style="background:var(--info-bg)">${esc(note)}</div>` : ''}
      ${notes}${cpt}
      ${editable() ? `<div class="card"><div class="plg"><select id="mdl"><option value="">Semaine type…</option>${modeles.map((m) => `<option value="${m.id}">${esc(m.nom)}${m.defaut ? ' (défaut)' : ''}</option>`).join('')}</select><button class="btn" id="mprev">Recopier la semaine précédente</button></div><button class="btn" id="fillplan" style="width:100%;margin-top:8px">Reprendre mon planning</button></div>` : ''}
      ${data.jours.map((j, d) => { const s = daySummary(d); return `<div class="card day ${j.jour === t ? 'today' : ''}" data-day="${d}"><div class="hd" data-hd="${d}"><div class="nm">${esc(j.nom.slice(0, 3))}<small>${j.numero}/${j.jour.slice(5, 7)}</small></div><div class="sum" data-sum="${d}">${esc(s.txt)}</div><div class="tot" data-tot="${d}">${esc(s.tot)}</div></div>${openDay === d ? dayBody(d) : ''}</div>`; }).join('')}
      <p class="muted small" id="frais-tot" style="text-align:center"></p>
      <p class="muted small" style="text-align:center">Heures au quart d’heure. Nuit = 22h à 6h. <a href="/pointage">Version complète (historique, Excel)</a></p>
      <div class="bar"><div class="in"><div class="tt" id="bar-tt"></div>${editable() ? '<button class="btn" id="save">Enregistrer</button><button class="btn primary" id="sign">Signer</button>' : '<button class="btn" id="reopen">Rouvrir</button>'}</div></div>`;
    updateTotals();
    bind();
    if ((data.notes || []).some((n) => !n.lu_at && n.auteur_id !== me.id)) api('POST', `/pointage/${wk.annee}/${wk.semaine}/notes/lu`).catch(() => {});
  }

  // ── Planning de l'entreprise (Excel SharePoint, lecture seule) ──
  const vuesHtml = (on) => `<div class="plg" style="margin-bottom:10px"><button class="btn ${on === 'saisie' ? 'primary' : ''}" data-vue="saisie">Ma semaine</button><button class="btn ${on === 'plan' ? 'primary' : ''}" data-vue="plan">Planning</button></div>`;
  let planFiltre = ''; let planGroupe = ''; let planFormation = '';
  const JC = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  // Texte noir ou blanc selon la couleur de fond de la case (comme dans l'Excel).
  const encre = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return (0.299 * r + 0.587 * g + 0.114 * b) < 140 ? '#fff' : '#000'; };
  const blk = (txt, k, etiq) => `<div style="padding:3px 8px;border-radius:5px;margin:2px 0;font-weight:600;${k ? `background:${k};color:${encre(k)}` : ''}">${etiq ? `<span style="font-weight:400;font-size:11px;opacity:.7">${etiq}</span> ` : ''}${esc(txt)}</div>`;
  // Journée complète = une seule case ; sinon matin et après-midi séparés. Couleurs de l'Excel ; colonnes « nuit » = remarques.
  const jourPlan = (d) => {
    if (!d) return '<span class="muted">—</span>';
    const corps = d.plein ? blk(d.m, d.cm, 'Journée') : blk(d.m || '—', d.cm, 'Matin') + blk(d.a || '—', d.ca, 'Après-midi');
    return corps + (d.n || []).map((x, i) => blk(x, (d.nc || [])[i], '🌙')).join('');
  };
  async function renderPlanning() {
    const p = await api('GET', `/pointage/planning?annee=${wk.annee}&semaine=${wk.semaine}&semaines=${voirTout() ? 1 : 4}`);
    const f = planFiltre.trim().toLowerCase();
    // Gestionnaire et rôle « planning » : tout le monde par défaut (sa propre ligne d'abord), filtre par nom. Les autres : leur seule ligne.
    const lignes = p.lignes.filter((l) => !p.tous || ((!planGroupe || (l.groupe || '') === planGroupe) && (!planFormation || (l.formations || []).includes(planFormation)) && (!f || l.nom.toLowerCase().includes(f)))).sort((a, b) => Number(b.moi) - Number(a.moi));
    const groupes = [...new Set(p.lignes.map((l) => l.groupe || '').filter(Boolean))];
    const cpt = new Map();
    for (const l of p.lignes) for (const n of l.formations || []) cpt.set(n, (cpt.get(n) || 0) + 1);
    const lesFormations = [...cpt.entries()].sort((a, b) => a[0].localeCompare(b[0], 'fr'));
    const nonRetrouves = p.lignes.filter((l) => l.formations === null).map((l) => l.nom);
    // Un bloc par section (BE, Carvin, Le Havre...) avec son titre et son effectif ; ma propre ligne reste en tête, seule.
    const sections = [];
    for (const l of lignes.filter((x) => !x.moi)) {
      const g = l.groupe || '';
      let s = sections.find((x) => x.g === g);
      if (!s) { s = { g, lignes: [] }; sections.push(s); }
      s.lignes.push(l);
    }
    const blocsHtml = () => lignes.filter((l) => l.moi).map((l) => bloc(l)).join('') + sections.map((s) => `<section style="margin:16px 0;border:1px solid var(--border);border-radius:12px;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:baseline;padding:8px 12px;background:var(--neutral-bg);border-bottom:2px solid var(--border)"><b style="text-transform:uppercase;letter-spacing:.04em;font-size:13px">${esc(s.g || 'Sans section')}</b><span class="muted small">${s.lignes.length} personne${s.lignes.length > 1 ? 's' : ''}</span></div>
      <div style="padding:8px">${s.lignes.map((l) => bloc(l)).join('')}</div></section>`).join('');
    const bloc = (l) => `<div class="card"><b>${esc(l.nom)}</b>${l.groupe ? ` <span class="muted small">${esc(l.groupe)}</span>` : ''}
      ${p.semaines.map((w) => `<div style="margin-top:8px"><div class="muted small"><b>Semaine ${w.semaine}</b> · ${esc(dayFr(w.jours[0].jour))} → ${esc(dayFr(w.jours[6].jour))}</div>
        ${w.jours.map((j, i) => { const d = l.jours[j.jour]; if (!d && i > 4) return ''; return `<div style="display:flex;gap:8px;padding:4px 0;border-top:1px solid var(--border)"><span style="width:62px;color:var(--muted)">${JC[i]} ${j.numero}</span><span class="grow">${jourPlan(d)}</span></div>`; }).join('')}</div>`).join('')}</div>`;
    app.innerHTML = `<div class="ph-top"><a href="/m/accueil" class="btn small" style="text-decoration:none" aria-label="Retour">◀</a><h2 class="grow" style="font-size:18px">Planning</h2><button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button></div>
      ${vuesHtml('plan')}
      <div class="wk"><button class="btn" id="prev" aria-label="Semaines précédentes">◀</button><div class="mid"><b>${p.tous ? 'Semaine' : 'À partir de la semaine'} ${p.semaine}</b></div><button class="btn" id="next" aria-label="Semaines suivantes">▶</button></div>
      <p style="text-align:center;margin:0 0 8px"><button class="btn small" id="now">Cette semaine</button></p>
      ${p.tous ? `<select id="pg" style="margin-bottom:8px"><option value="">Toutes les sections</option>${groupes.map((g) => `<option ${g === planGroupe ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
      ${p.formations ? `<select id="pfm" style="margin-bottom:8px"><option value="">Toutes les formations</option>${lesFormations.map(([n, c]) => `<option value="${esc(n)}" ${n === planFormation ? 'selected' : ''}>${esc(n)} (${c})</option>`).join('')}</select>` : ''}
      <input type="search" id="pf" placeholder="Chercher une personne…" value="${esc(planFiltre)}" style="margin-bottom:8px">` : ''}
      ${p.tous && p.formations && planFormation && nonRetrouves.length ? `<p class="muted small">${nonRetrouves.length} personne${nonRetrouves.length > 1 ? 's' : ''} non retrouvée${nonRetrouves.length > 1 ? 's' : ''} dans QHSE, absente${nonRetrouves.length > 1 ? 's' : ''} de ce filtre : ${esc(nonRetrouves.join(', '))}.</p>` : ''}
      ${p.erreur ? `<div class="card" style="background:var(--warning-bg)">Planning non actualisé (${esc(p.erreur)}). Dernière version connue.</div>` : ''}
      ${lignes.length ? blocsHtml() : `<p class="muted">${esc(p.message || 'Rien dans le planning.')}</p>`}
      <p class="muted small" style="text-align:center">Lecture seule${p.maj ? ' · actualisé le ' + esc(new Date(p.maj).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : ''}</p>`;
    document.getElementById('theme').onclick = L.toggleTheme;
    app.querySelector('[data-vue="saisie"]').onclick = () => { load().then(render).catch(fail); };
    const go = (to) => { wk = to; renderPlanning().catch(fail); };
    app.querySelector('#prev').onclick = () => go(shift(wk, p.tous ? -1 : -4));
    app.querySelector('#next').onclick = () => go(shift(wk, p.tous ? 1 : 4));
    app.querySelector('#now').onclick = () => go(isoWeekOf(new Date()));
    const pg = app.querySelector('#pg');
    if (pg) pg.onchange = () => { planGroupe = pg.value; renderPlanning().catch(fail); };
    const pfm = app.querySelector('#pfm');
    if (pfm) pfm.onchange = () => { planFormation = pfm.value; renderPlanning().catch(fail); };
    const pf = app.querySelector('#pf');
    if (pf) pf.oninput = () => { planFiltre = pf.value; renderPlanning().then(() => { const e = app.querySelector('#pf'); e.focus(); e.setSelectionRange(e.value.length, e.value.length); }).catch(fail); };
  }

  const payload = () => rows.map((r) => ({ ...r, h_voyage: r.h_voyage.replace(',', '.') }));
  const payloadFrais = () => fraisRows.map((x) => ({ ...x, divers_montant: x.divers_montant.replace(',', '.'), repas: !!x.repas }));
  async function save() {
    const r = await api('PUT', `/pointage/${wk.annee}/${wk.semaine}`, { lignes: payload(), frais: payloadFrais(), absences: absList(), version: data.version });
    data = { ...data, ...r }; buildRows(); note = '';
    const a = rows.find((x) => x.affaire)?.affaire; if (a) lastAffaire(a);
    compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
  }
  const guard = (fn) => async (ev) => { ev.target.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { ev.target.disabled = false; } };

  // L'affaire, le voyage, le poste, le véhicule et l'équipe se saisissent une fois par jour : on les recopie sur les deux plages.
  function setField(i, f, v) {
    rows[i][f] = v;
    // Le voyage reste sur la plage 1 ; le reste vaut pour le jour entier.
    if (['affaire', 'poste', 'vehicule', 'equipe'].includes(f)) rows[i % 2 ? i - 1 : i + 1][f] = v;
    dirty = true;
  }

  function copierJour(src, cible) {
    const cibles = cible === 'suivants' ? [1, 2, 3, 4].map((k) => src + k).filter((k) => k <= 4) : [0, 1, 2, 3, 4].filter((k) => k !== src);
    const plein = cibles.filter((d) => [0, 1].some((p) => COPIE.some((k) => rows[d * 2 + p][k])));
    if (plein.length && !confirm(`Remplacer les horaires déjà saisis (${plein.map((d) => data.jours[d].nom.toLowerCase()).join(', ')}) ?`)) return;
    for (const d of cibles) for (const p of [0, 1]) rows[d * 2 + p] = { ...rows[d * 2 + p], ...Object.fromEntries(COPIE.map((k) => [k, rows[src * 2 + p][k]])) };
    dirty = true; toast(`Copié vers : ${cibles.map((d) => data.jours[d].nom.toLowerCase()).join(', ')}.`); render();
  }

  function bind() {
    document.getElementById('theme').onclick = L.toggleTheme;
    app.querySelector('[data-vue="plan"]').onclick = () => {
      if (dirty && !confirm('Modifications non enregistrées. Quitter quand même ?')) return;
      renderPlanning().catch((e) => { app.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
    };
    const go = async (to) => {
      if (dirty && !confirm('Modifications non enregistrées. Changer de semaine quand même ?')) return;
      wk = to; try { await load(); render(); window.scrollTo(0, 0); } catch (e) { fail(e); }
    };
    app.querySelector('#prev').onclick = () => go(shift(wk, -1));
    app.querySelector('#next').onclick = () => go(shift(wk, 1));
    app.querySelector('#now').onclick = () => go(isoWeekOf(new Date()));
    app.onclick = (e) => {
      const hd = e.target.closest('[data-hd]');
      if (hd) { const d = Number(hd.dataset.hd); openDay = openDay === d ? -1 : d; render(); if (openDay === d) hd.scrollIntoView({ block: 'start' }); return; }
      const chip = e.target.closest('[data-chip]');
      if (chip) { const d = Number(chip.dataset.d); setField(d * 2, 'affaire', chip.dataset.chip); render(); return; }
      const sg = e.target.closest('[data-sug]');
      if (sg) {
        const d = Number(sg.dataset.sug); const s = data.suggestions[data.jours[d].jour];
        for (const k of (avecVeh ? ['vehicule', 'equipe', 'affaire'] : ['affaire'])) if (s[k]) for (const p of [0, 1]) rows[d * 2 + p][k] = s[k];
        dirty = true; render(); return;
      }
    };
    app.oninput = (e) => {
      const t = e.target;
      if (t.dataset.f !== undefined) {
        setField(Number(t.dataset.i), t.dataset.f, t.value);
        if (t.dataset.f === 'affaire') app.querySelectorAll(`.chip`).forEach((c) => c.classList.toggle('on', c.dataset.chip === t.value));
        updateTotals(); return;
      }
      if (t.dataset.g) {
        const x = fraisRows[Number(t.dataset.j)];
        x[t.dataset.g] = t.type === 'checkbox' ? t.checked : t.value;
        if (t.dataset.g === 'pays') { const b = app.querySelector(`[data-paysbox="${t.dataset.j}"]`); if (b) b.hidden = x.pays !== 'Autre'; }
        dirty = true; updateTotals();
      }
    };
    app.onchange = (e) => {
      const t = e.target;
      if (t.dataset.dup !== undefined) { const v = t.value; t.value = ''; if (v) copierJour(Number(t.dataset.dup), v); return; }
      if (t.dataset.abs !== undefined) {
        const jour = t.dataset.abs;
        const plein = t.value.endsWith(':1') && rows.some((r) => r.jour === jour && r.debut);
        if (plein && !confirm('Journée d’absence : effacer les heures saisies ce jour-là ?')) { t.value = absRows[jour] || ''; return; }
        if (t.value) absRows[jour] = t.value; else delete absRows[jour];
        if (plein) rows = rows.map((r) => (r.jour === jour ? emptyRow(r.jour, r.plage) : r));
        dirty = true; render();
      }
    };
    const mdl = app.querySelector('#mdl');
    if (mdl) mdl.onchange = () => {
      const m = modeles.find((x) => String(x.id) === mdl.value); if (!m) return;
      if (aDesDonnees() && !confirm('Remplacer les horaires saisis par cette semaine type ?')) { mdl.value = ''; return; }
      rows = rows.map((r) => emptyRow(r.jour, r.plage)); appliquerModele(m); dirty = true; note = `Semaine type « ${m.nom} » appliquée.`; render();
    };
    const mprev = app.querySelector('#mprev');
    if (mprev) mprev.onclick = guard(async () => {
      const p = shift(wk, -1);
      const prev = await api('GET', `/pointage/${p.annee}/${p.semaine}`);
      const l = prev.lignes.filter((x) => x.debut);
      if (!l.length) { toast('La semaine précédente est vide.'); return; }
      if (aDesDonnees() && !confirm('Remplacer les horaires saisis par ceux de la semaine précédente ?')) return;
      rows = rows.map((r) => emptyRow(r.jour, r.plage));
      appliquerModele({ lignes: l.map((x) => ({ ...x, dow: prev.jours.findIndex((j) => j.jour === x.jour) })) });
      dirty = true; note = `Horaires recopiés de la semaine ${p.semaine}. Vérifiez, puis enregistrez.`; render();
    });
    const fp = app.querySelector('#fillplan');
    if (fp) fp.onclick = guard(async () => {
      const r = await appliquerPlanning();
      if (r.n) { dirty = true; render(); toast('Planning repris : vérifiez, ajoutez vos heures, puis enregistrez.'); }
      else toast(r.trouve ? 'Rien à reprendre : champs déjà remplis ou planning vide.' : 'Votre nom n’apparaît pas dans le planning.');
    });
    const sv = app.querySelector('#save');
    if (sv) sv.onclick = guard(async () => { await save(); render(); toast('Feuille enregistrée.'); });
    const sg = app.querySelector('#sign');
    if (sg) sg.onclick = guard(async () => {
      if (!confirm('Signer la feuille de cette semaine ? Vous ne pourrez plus la modifier sans la rouvrir.')) return;
      await save();
      data = { ...data, ...(await api('POST', `/pointage/${wk.annee}/${wk.semaine}/signer`)) }; buildRows();
      compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
      render(); toast('Feuille signée.');
    });
    const ro = app.querySelector('#reopen');
    if (ro) ro.onclick = guard(async () => {
      data = { ...data, ...(await api('POST', `/pointage/${wk.annee}/${wk.semaine}/rouvrir`)) }; buildRows();
      compt = await api('GET', `/pointage/soldes?annee=${wk.annee}`).catch(() => compt);
      render();
    });
  }
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  (async () => {
    try {
      const info = await api('GET', '/pointage/me');
      me = info.user;
      avecVeh = info.vehicule_equipe !== false;   // BE et administration : pas de véhicule ni d'équipe
      if (info.forfaits) forfaits = info.forfaits;
      codes = await api('GET', '/pointage/codes');
      await load();
      // /m/pointage?vue=plan (QR du planning) ouvre directement l'onglet Planning.
      if (new URLSearchParams(location.search).get('vue') === 'plan') await renderPlanning(); else render();
    } catch (e) { app.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
