// Téléphone : /m/machines (liste) et /m/machine/CODE (ouvert par le QR collé sur la machine). Lecture seule.
(() => {
  const { esc, num, api } = L;
  const app = document.getElementById('app');
  const dayFr = (d) => new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR');
  const ETAT = { disponible: ['Disponible', 'ok'], en_maintenance: ['En maintenance', 'warn'], hors_service: ['Hors service', 'off'] };
  const top = (title) => `<div class="ph-top"><a href="/m/machines"><img src="/logo.png" alt="Tacquet"></a><h2 class="grow" style="font-size:18px">${esc(title)}</h2>
    <a class="btn small" href="/m/accueil" aria-label="Accueil" style="text-decoration:none">🏠</a><button class="btn small" id="theme" aria-label="Mode jour / sombre">◐</button></div>`;
  const wire = () => document.getElementById('theme')?.addEventListener('click', L.toggleTheme);
  const dims = (m) => ([m.longueur_mm, m.largeur_mm, m.hauteur_mm].some((x) => x != null) ? [m.longueur_mm, m.largeur_mm, m.hauteur_mm].map((x) => x ?? '?').join(' × ') + ' mm' : '—');
  const line = (label, value) => `<div class="row" style="justify-content:space-between;margin-top:6px"><span class="muted">${label}</span><b>${value}</b></div>`;

  async function liste() {
    const list = await api('GET', '/machines');
    app.innerHTML = `${top('Machines')}<input type="search" id="q" placeholder="Désignation, code, lieu…" autocomplete="off" aria-label="Rechercher une machine"><div id="list"></div>`;
    wire();
    const draw = () => {
      const q = document.getElementById('q').value.toLowerCase();
      const rows = list.filter((m) => `${m.code} ${m.designation} ${m.marque || ''} ${m.modele || ''} ${m.lieu || ''}`.toLowerCase().includes(q)).slice(0, 80);
      document.getElementById('list').innerHTML = rows.length ? rows.map((m) => `<a class="card row" href="/m/machine/${esc(m.code)}" style="flex-wrap:nowrap">
        <div class="grow" style="min-width:0"><div class="t">${esc(m.designation)}</div><div class="muted small">${esc(m.code)}${m.lieu ? ' · ' + esc(m.lieu) : ''}${m.poids_kg != null ? ' · ' + esc(num(Number(m.poids_kg))) + ' kg' : ''}</div></div>
        <span class="badge ${ETAT[m.etat][1]}">${ETAT[m.etat][0]}</span></a>`).join('') : '<p class="muted" style="margin-top:16px">Aucune machine trouvée.</p>';
    };
    document.getElementById('q').addEventListener('input', draw);
    draw();
  }

  async function fiche(code) {
    const d = await api('GET', `/machines/${encodeURIComponent(code)}`);
    const m = d.machine;
    const prevu = [
      ...d.indispos.map((i) => `<div class="card"><span class="badge warn">Indisponible</span> ${esc(dayFr(i.debut))} → ${esc(dayFr(i.fin))}${i.motif ? '<div class="muted small">' + esc(i.motif) + '</div>' : ''}</div>`),
      ...d.chantiers.map((c) => `<div class="card"><span class="badge info">Chantier</span> ${esc(dayFr(c.debut))} → ${esc(dayFr(c.fin))}<div class="small">${esc(c.nom)}${c.affaire ? ' · ' + esc(c.affaire) : ''}</div></div>`),
    ];
    app.innerHTML = `${top(m.designation)}
      <p class="sheet-title">${esc(m.designation)}</p><p class="muted">${esc(m.code)}${m.categorie ? ' · ' + esc(m.categorie) : ''}</p>
      <p><span class="badge ${ETAT[m.etat][1]}">${ETAT[m.etat][0]}</span></p>
      <div class="card">${line('Poids', m.poids_kg != null ? esc(num(Number(m.poids_kg))) + ' kg' : '—')}${line('Dimensions', esc(dims(m)))}${line('Lieu', esc(m.lieu || '—'))}
        ${m.marque || m.modele ? line('Marque / modèle', esc([m.marque, m.modele].filter(Boolean).join(' '))) : ''}${m.reference ? line('Référence', esc(m.reference)) : ''}</div>
      ${m.caracteristiques ? `<div class="card"><div class="muted small">Caractéristiques</div><div style="white-space:pre-wrap">${esc(m.caracteristiques)}</div></div>` : ''}
      ${m.notes ? `<div class="card"><div class="muted small">Notes</div><div style="white-space:pre-wrap">${esc(m.notes)}</div></div>` : ''}
      <p class="muted small" style="margin:16px 0 4px">Indisponibilités et chantiers</p>
      ${prevu.length ? prevu.join('') : '<p class="muted">Rien de prévu.</p>'}`;
    wire();
  }

  (async () => {
    try {
      const m = /^\/m\/machine\/([^/]+)/.exec(location.pathname);
      if (m) await fiche(decodeURIComponent(m[1])); else await liste();
    } catch (e) { app.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  })();
})();
