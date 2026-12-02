// Admin: users and who can open which app, with which role.
const adminUsersView = {
  async render(container, session) {
    const apps = session.allApps;
    const search = el('input', { type: 'search', placeholder: 'Rechercher un nom ou un email…', oninput: () => draw() });
    let users = [];

    const load = async () => {
      users = await api.get('/api/admin/users');
      draw();
    };

    // Avec beaucoup d'applications, un tableau à une colonne par app devient illisible. Deux vues :
    //  - « Par personne » : liste à gauche, applications de la personne à droite ;
    //  - « Par application » : tous les utilisateurs et leur rôle dans une application.
    let mode = 'person'; let selectedId = null; let appKey = apps[0]?.key || ''; let onlyAccess = '';
    const list = el('div', { class: 'ua-list' });
    const detail = el('div', { class: 'ua-detail panel' });
    const byApp = el('div', { class: 'table-wrap' });
    const shownUsers = () => {
      const q = search.value.toLowerCase().trim();
      return users.filter((u) => !q || u.full_name.toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q) || (u.company_email || '').toLowerCase().includes(q));
    };
    const nbApps = (u) => Object.keys(u.access).length;

    const roleSelect = (u, a) => selectEl(
      [['', '—'], ...a.roles.map((r) => [r, ROLE_LABELS[r] || r])],
      u.access[a.key] || '',
      { class: u.access[a.key] ? 'has-access' : '', onchange: (e) => setAccess(u, a, e.target) });

    const drawPerson = () => {
      const us = shownUsers();
      if (!us.some((u) => u.id === selectedId)) selectedId = us[0]?.id ?? null;
      list.replaceChildren(...us.map((u) => el('button', { class: `ua-item ${u.id === selectedId ? 'on' : ''} ${u.active ? '' : 'inactive'}`, onclick: () => { selectedId = u.id; draw(); } },
        el('span', { class: 'strong' }, u.full_name), el('span', { class: 'muted small' }, u.active ? `${nbApps(u)} app${nbApps(u) > 1 ? 's' : ''}` : 'Désactivé'))));
      if (!us.length) list.replaceChildren(el('p', { class: 'muted', style: 'padding:10px' }, 'Aucun utilisateur.'));
      const u = users.find((x) => x.id === selectedId);
      if (!u) { detail.replaceChildren(el('p', { class: 'muted' }, 'Choisissez une personne.')); return; }
      detail.replaceChildren(
        el('div', { class: 'page-head' },
          el('div', {}, el('h2', { style: 'margin:0' }, u.full_name),
            el('div', { class: 'muted small' }, u.company_email || `Identifiant : ${u.username}`),
            u.must_change_password && el('div', { class: 'muted small' }, 'Mot de passe temporaire'),
            el('div', { class: 'muted small' }, `Dernière connexion : ${formatDate(u.last_login_at)}`)),
          el('div', { class: 'row-actions' },
            el('label', { class: 'small' }, el('input', { type: 'checkbox', checked: u.active, disabled: u.id === session.user.id, onchange: (e) => patchUser(u, { active: e.target.checked }, e.target) }), ' Actif'),
            el('button', { class: 'btn small', onclick: () => editUser(u) }, 'Modifier'),
            el('button', { class: 'btn small', onclick: () => resetPassword(u) }, 'Réinit. mot de passe'))),
        el('div', { class: 'ua-apps' }, apps.map((a) => el('div', { class: `ua-app ${u.access[a.key] ? 'on' : ''}` },
          el('div', {}, el('div', { class: 'strong' }, a.name), a.description && el('div', { class: 'muted small' }, a.description)),
          roleSelect(u, a)))));
    };

    const drawByApp = () => {
      const a = apps.find((x) => x.key === appKey) || apps[0];
      if (!a) { byApp.replaceChildren(); return; }
      const us = shownUsers().filter((u) => (onlyAccess === 'with' ? u.access[a.key] : onlyAccess === 'without' ? !u.access[a.key] : true));
      byApp.replaceChildren(el('table', { class: 'grid' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Utilisateur'), el('th', {}, a.name), el('th', {}, 'Actif'))),
        el('tbody', {}, us.map((u) => el('tr', { class: u.active ? '' : 'inactive' },
          el('td', {}, el('div', { class: 'strong' }, u.full_name), el('div', { class: 'muted small' }, u.company_email || u.username)),
          el('td', {}, roleSelect(u, a)),
          el('td', { class: 'center' }, u.active ? '✓' : '—'))))));
    };

    const draw = () => {
      for (const x of [list, detail]) x.hidden = mode !== 'person';
      byApp.hidden = mode !== 'app';
      appBar.hidden = mode !== 'app';
      tabs.querySelectorAll('button').forEach((t) => t.classList.toggle('primary', t.dataset.m === mode));
      if (mode === 'person') drawPerson(); else drawByApp();
    };

    const tabs = el('div', { class: 'ua-tabs' },
      el('button', { class: 'btn', 'data-m': 'person', onclick: () => { mode = 'person'; draw(); } }, 'Par personne'),
      el('button', { class: 'btn', 'data-m': 'app', onclick: () => { mode = 'app'; draw(); } }, 'Par application'));
    const appBar = el('div', { class: 'filters' },
      selectEl(apps.map((a) => [a.key, a.name]), appKey, { onchange: (e) => { appKey = e.target.value; draw(); } }),
      selectEl([['', 'Tout le monde'], ['with', 'Avec accès'], ['without', 'Sans accès']], onlyAccess, { onchange: (e) => { onlyAccess = e.target.value; draw(); } }));

    // Name and company email. The email links the account to the same
    // person's account in the Tracker and QHSE.
    const editUser = (u) => {
      const name = el('input', { type: 'text', required: true, value: u.full_name });
      const email = el('input', { type: 'email', value: u.company_email || '' });
      const error = el('p', { class: 'error' });
      const form = el('form', { class: 'form' },
        el('label', {}, 'Nom complet'), name,
        el('label', {}, 'Email professionnel'), email,
        el('p', { class: 'muted small' }, u.username === u.company_email || !u.company_email
          ? 'Sert d’identifiant de connexion et relie ce compte à son compte Tracker et QHSE (même email).'
          : `L’identifiant de connexion reste « ${u.username} ». L’email relie ce compte à son compte Tracker et QHSE.`),
        error,
        el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'btn primary' }, 'Enregistrer')));
      const close = openModal(`Modifier ${u.full_name}`, form);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const changes = { full_name: name.value };
        if (email.value.trim() && email.value.trim().toLowerCase() !== (u.company_email || '')) changes.company_email = email.value;
        try {
          Object.assign(u, await api.patch(`/api/admin/users/${u.id}`, changes));
          close();
          draw();
          toast('Compte mis à jour', 'success');
          // Own account: the apps use the new email from the next login.
          if (u.id === session.user.id) toast('Reconnectez-vous pour que les applications utilisent ce nouvel email.');
        } catch (err) {
          error.textContent = err.message;
        }
      });
    };

    const setAccess = async (u, a, select) => {
      const role = select.value || null;
      try {
        await api.put(`/api/admin/users/${u.id}/access`, { access: { [a.key]: role } });
        if (role) u.access[a.key] = role;
        else delete u.access[a.key];
        select.className = role ? 'has-access' : '';
        toast(`${u.full_name} : ${a.name} → ${role ? ROLE_LABELS[role] || role : 'aucun accès'}`, 'success');
      } catch (err) {
        select.value = u.access[a.key] || '';
        toast(err.message, 'error');
      }
    };

    const patchUser = async (u, changes, input) => {
      try {
        Object.assign(u, await api.patch(`/api/admin/users/${u.id}`, changes));
        draw();
      } catch (err) {
        input.checked = !input.checked;
        toast(err.message, 'error');
      }
    };

    const showPassword = (u, password) => openModal('Mot de passe temporaire', el('div', { class: 'form' },
      el('p', {}, `Mot de passe temporaire de ${u.full_name} (identifiant : ${u.username}) :`),
      el('div', { class: 'temp-password' }, password),
      el('p', { class: 'muted small' }, 'Transmettez-le à la personne. Elle devra le changer à sa prochaine connexion. Il ne sera plus affiché ensuite.'),
      el('div', { class: 'actions' }, el('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(password); toast('Copié'); } }, 'Copier'))));

    // Temporary password typed by the admin, or generated when left empty.
    const passwordField = () => el('input', { type: 'text', minlength: '6', placeholder: 'Laisser vide pour en générer un', autocomplete: 'off' });

    const resetPassword = (u) => {
      const password = passwordField();
      const error = el('p', { class: 'error' });
      const form = el('form', { class: 'form' },
        el('p', {}, `Donner un nouveau mot de passe temporaire à ${u.full_name}. Son mot de passe actuel ne fonctionnera plus.`),
        el('label', {}, 'Mot de passe temporaire'), password,
        error,
        el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'btn primary' }, 'Réinitialiser')));
      const close = openModal('Réinitialiser le mot de passe', form);
      password.focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api.post(`/api/admin/users/${u.id}/reset-password`, { password: password.value });
          close();
          showPassword(res.user, res.temporary_password);
          load();
        } catch (err) {
          error.textContent = err.message;
        }
      });
    };

    const createUser = () => {
      const name = el('input', { type: 'text', required: true });
      const email = el('input', { type: 'email', required: true });
      const password = passwordField();
      const error = el('p', { class: 'error' });
      const form = el('form', { class: 'form' },
        el('label', {}, 'Nom complet'), name,
        el('label', {}, 'Email professionnel (servira d’identifiant)'), email,
        el('label', {}, 'Mot de passe temporaire'), password,
        el('p', { class: 'muted small' }, 'La personne devra changer ce mot de passe à sa première connexion. Vous choisirez ses applications dans le tableau.'),
        error,
        el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'btn primary' }, 'Créer')));
      const close = openModal('Nouvel utilisateur', form);
      name.focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api.post('/api/admin/users', {
            full_name: name.value, company_email: email.value, password: password.value,
          });
          close();
          await load();
          showPassword(res.user, res.temporary_password);
        } catch (err) {
          error.textContent = err.message;
        }
      });
    };

    container.append(
      el('div', { class: 'page-head' },
        el('h1', {}, 'Utilisateurs et accès'),
        el('button', { class: 'btn primary', onclick: createUser }, 'Nouvel utilisateur')),
      el('p', { class: 'muted' }, 'Choisissez pour chaque personne les applications qu’elle peut ouvrir et son rôle dans chacune. Les changements sont enregistrés immédiatement.'),
      el('div', { class: 'filters' }, search, tabs),
      appBar,
      el('div', { class: 'ua' }, list, detail, byApp));
    await load();
  },
};
