// Mes habilitations (téléphone) : justificatifs déposés dans QHSE + formations avec leur échéance. Lecture seule.
(() => {
  const { esc, api } = L;
  const app = document.getElementById('app');
  const fmt = (d) => { if (!d) return '—'; const x = new Date(d); return isNaN(x) ? esc(d) : x.toLocaleDateString('fr-FR'); };
  const taille = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' Mo' : Math.max(1, Math.round(n / 1024)) + ' Ko');
  const jours = (d) => Math.round((new Date(d) - new Date(new Date().toDateString())) / 86400000);
  // Échéance : rouge si dépassée ou sous 30 jours, sinon vert ; sans date de validité : neutre.
  const etat = (f) => {
    if (f.sous_type === 'visite_medicale' && !f.validite) return ['', 'Visite médicale'];
    if (!f.validite) return ['', 'Sans échéance'];
    const j = jours(f.validite);
    if (Number.isNaN(j)) return ['', esc(f.validite)];
    if (j < 0) return ['var(--danger)', 'Expirée'];
    if (j <= 30) return ['var(--warning)', `Expire dans ${j} j`];
    return ['var(--success)', 'Valide'];
  };

  async function load() {
    const top = `<div class="ph-top"><a href="/m/accueil" class="btn small" style="text-decoration:none" aria-label="Retour">◀</a><h2 class="grow" style="font-size:18px">Mes habilitations</h2><button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button></div>`;
    let d;
    try { d = await api('GET', '/habilitations/mes'); } catch (e) { app.innerHTML = `${top}<p class="err">${esc(e.message)}</p>`; document.getElementById('theme').onclick = L.toggleTheme; return; }
    if (!d.person) {
      app.innerHTML = `${top}<div class="card">Aucune fiche personnel ne correspond à votre nom. Demandez au service QHSE de vérifier l’écriture de votre nom et prénom.</div>`;
    } else {
      const docHtml = (x) => `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border)"><b>${esc(x.titre)}</b><div class="muted small">${esc(x.nom_fichier)} · ${taille(x.taille)} · ajouté le ${fmt(x.created_at)}</div>
            <div class="row" style="margin-top:8px"><a class="btn primary" style="text-decoration:none" target="_blank" rel="noopener" href="/api/habilitations/doc/${encodeURIComponent(x.id)}">Ouvrir</a>
            <a class="btn" style="text-decoration:none" download="${esc(x.nom_fichier)}" href="/api/habilitations/doc/${encodeURIComponent(x.id)}">Enregistrer</a></div></div>`;
      const ids = new Set(d.formations.map((f) => f.id));
      const libres = d.docs.filter((x) => !x.formation_id || !ids.has(x.formation_id));
      app.innerHTML = `${top}
        <p style="margin:6px 0 12px"><b style="font-size:18px">${esc(d.person.nom)}</b><br><span class="muted">${esc([d.person.poste, d.person.lieu].filter(Boolean).join(' · '))}</span></p>
        <h3 style="margin:14px 0 6px">Formations et habilitations</h3>
        ${d.formations.length ? d.formations.map((f) => { const [c, t] = etat(f); const mes = d.docs.filter((x) => x.formation_id === f.id); return `<div class="card" ${c ? `style="border-left:4px solid ${c}"` : ''}><b>${esc(f.nom)}</b>
            <div class="muted small">Date : ${fmt(f.date_fin || f.date)} · valable jusqu’au ${fmt(f.validite)}</div><div class="small" ${c ? `style="color:${c};font-weight:700"` : ''}>${t}</div>
            ${mes.length ? mes.map(docHtml).join('') : '<div class="muted small" style="margin-top:6px">Aucun justificatif déposé.</div>'}</div>`; }).join('')
          : '<p class="muted">Aucune formation enregistrée.</p>'}
        <h3 style="margin:18px 0 6px">Autres documents</h3>
        ${libres.length ? libres.map((x) => `<div class="card">${docHtml(x).replace('margin-top:8px;padding-top:8px;border-top:1px solid var(--border)', '')}</div>`).join('')
          : '<p class="muted">Aucun autre document. Le service QHSE ajoute vos justificatifs sur votre fiche.</p>'}`;
    }
    document.getElementById('theme').onclick = L.toggleTheme;
  }
  load();
})();
