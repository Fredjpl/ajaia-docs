/* global Quill */
(() => {
  'use strict';

  const SEED_ACCOUNTS = [
    { id: 1, name: 'Alice Chen', email: 'alice@ajaia.test', hint: 'owns the welcome doc' },
    { id: 2, name: 'Bob Rivera', email: 'bob@ajaia.test', hint: 'editor on a shared doc' },
    { id: 3, name: 'Carol Singh', email: 'carol@ajaia.test', hint: 'no access yet' },
  ];
  const DEMO_PASSWORD = 'password123';
  const ROLE_LABEL = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

  const $ = (sel, root = document) => root.querySelector(sel);
  const app = $('#app');
  let currentUser = null;
  let activeEditor = null; // { flush: () => Promise }

  // ---------- utilities ----------
  async function api(path, { method = 'GET', body, form } = {}) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (form) opts.body = form;
    else if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
      throw new Error('Network error — check your connection.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // Confirmations auto-dismiss (4 s); errors stay until dismissed or replaced, and are
  // announced assertively. Toasts never take focus.
  let toastTimer;
  function toast(msg, isError = false) {
    const el = $('#toast');
    $('#toast-text').textContent = msg;
    el.classList.toggle('error', isError);
    el.setAttribute('role', isError ? 'alert' : 'status');
    el.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    $('#toast-close').hidden = !isError;
    el.hidden = false;
    clearTimeout(toastTimer);
    if (!isError) toastTimer = setTimeout(() => (el.hidden = true), 4000);
  }
  $('#toast-close').onclick = () => ($('#toast').hidden = true);

  // Disable a button and show a spinner while its async action runs.
  async function busy(btn, fn) {
    if (!btn || btn.getAttribute('aria-busy') === 'true') return;
    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
    try {
      return await fn();
    } finally {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
    }
  }

  // Styled replacement for window.confirm(): focus lands on Cancel, Esc cancels,
  // focus returns to the opener (native <dialog> behaviour).
  function confirmDialog({ title, text, confirmLabel }) {
    const d = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#confirm-ok').textContent = confirmLabel;
    return new Promise((resolve) => {
      const done = (v) => {
        d.onclose = null;
        if (d.open) d.close();
        resolve(v);
      };
      $('#confirm-ok').onclick = () => done(true);
      $('#confirm-cancel').onclick = () => done(false);
      d.onclose = () => done(false);
      d.showModal();
      $('#confirm-cancel').focus();
    });
  }

  // After each route change, move focus to the new main content (WCAG: focus on route change).
  function focusMain() {
    app.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  $('#skip-link').onclick = (e) => {
    e.preventDefault();
    const target = app.querySelector('h1:not(.sr-only), .ql-editor, input, button');
    (target || app).focus();
  };
  // "/" focuses search on the dashboard (unless typing somewhere).
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t.closest && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
    if ($('#search-box').hidden) return;
    e.preventDefault();
    $('#search-input').focus();
  });

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // SQLite datetime('now') is UTC without a zone marker.
  const parseDate = (s) => new Date(String(s).replace(' ', 'T') + 'Z');
  function fmtDate(s) {
    const d = parseDate(s);
    return isNaN(d) ? s : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
  function timeAgo(s) {
    const d = parseDate(s);
    if (isNaN(d)) return s;
    const sec = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (sec < 45) return 'just now';
    if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
    if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
    if (sec < 7 * 86400) return `${Math.round(sec / 86400)} d ago`;
    return d.toLocaleDateString(undefined, { dateStyle: 'medium' });
  }

  const initials = (name) => String(name || '?').split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  const avatar = (user, size = '') =>
    `<span class="avatar ${size} av-${((Number(user.id) || 1) - 1) % 4}" title="${esc(user.name)}">${esc(initials(user.name))}</span>`;

  function mount(tplId, mode) {
    document.body.classList.toggle('editor-mode', mode === 'editor');
    $('#search-box').hidden = mode !== 'dashboard';
    app.replaceChildren($(tplId).content.cloneNode(true));
    focusMain();
  }

  function setUser(user) {
    currentUser = user;
    $('#userbox').hidden = !user;
    if (!user) return;
    $('#user-name').textContent = user.name;
    $('#user-email').textContent = user.email;
    const av = $('#user-avatar');
    av.className = `avatar av-${(user.id - 1) % 4}`;
    av.textContent = initials(user.name);
  }

  // ---------- routing ----------
  async function route() {
    if (activeEditor) {
      await activeEditor.flush().catch(() => {});
      activeEditor = null;
    }
    if (!currentUser) {
      try {
        setUser((await api('/api/auth/me')).user);
      } catch {
        setUser(null);
      }
    }
    if (!currentUser) return renderLogin();
    const m = location.hash.match(/^#\/doc\/(\d+)$/);
    if (m) return renderEditor(Number(m[1]));
    return renderDashboard();
  }
  window.addEventListener('hashchange', route);

  // ---------- login ----------
  function renderLogin() {
    mount('#tpl-login', 'login');
    const form = $('#login-form');
    const errEl = $('#login-error');
    const showError = (msg, field) => {
      errEl.textContent = msg;
      errEl.hidden = !msg;
      for (const input of [form.email, form.password]) input.setAttribute('aria-invalid', String(Boolean(msg) && (!field || input === field)));
    };

    async function signIn(email, password, btn) {
      showError('');
      await busy(btn, async () => {
        try {
          const { user } = await api('/api/auth/login', { method: 'POST', body: { email, password } });
          setUser(user);
          route(); // honours a deep link (#/doc/:id) the user arrived with
        } catch (err) {
          showError(err.message); // input is kept, never cleared
        }
      });
    }

    $('#reveal-btn').onclick = () => {
      const show = form.password.type === 'password';
      form.password.type = show ? 'text' : 'password';
      $('#reveal-btn').setAttribute('aria-pressed', String(show));
      $('#reveal-btn').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    };

    $('#account-list').innerHTML = SEED_ACCOUNTS.map(
      (a) => `<button type="button" class="account" data-email="${esc(a.email)}">
        ${avatar(a, 'lg')}
        <span class="account-text"><strong>${esc(a.name)}</strong><span>${esc(a.email)} · ${esc(a.hint)}</span></span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
      </button>`
    ).join('');
    $('#account-list').onclick = (e) => {
      const btn = e.target.closest('[data-email]');
      if (btn) signIn(btn.dataset.email, DEMO_PASSWORD, btn);
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      // Validate on submit; say exactly what's missing and focus that field.
      const email = form.email.value.trim();
      if (!email) return showError('Enter your email address.', form.email), form.email.focus();
      if (!form.password.value) return showError('Enter your password.', form.password), form.password.focus();
      signIn(email, form.password.value, form.querySelector('[type=submit]'));
    };
  }

  $('#logout-btn').onclick = async () => {
    if (activeEditor) await activeEditor.flush().catch(() => {});
    activeEditor = null;
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    dashState.tab = 'all';
    dashState.q = '';
    $('#search-input').value = '';
    history.replaceState(null, '', '#/');
    renderLogin();
  };

  // ---------- dashboard ----------
  async function importFile(file) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    const dz = $('#dropzone');
    dz?.classList.add('busy');
    dz?.setAttribute('aria-busy', 'true');
    try {
      const { document: doc } = await api('/api/documents/import', { method: 'POST', form });
      toast(`Imported "${doc.title}"`);
      location.hash = `#/doc/${doc.id}`;
    } catch (err) {
      toast(`Couldn't import ${file.name}: ${err.message}`, true);
    } finally {
      dz?.classList.remove('busy');
      dz?.removeAttribute('aria-busy');
    }
  }

  // Dashboard filter + search survive navigating into a doc and back.
  const dashState = { tab: 'all', q: '' };
  const skeletonCards = (n) =>
    Array.from({ length: n }, () => '<li class="doc-card skeleton" aria-hidden="true"><div class="doc-thumb"></div><div class="doc-body"><span class="sk-line w60"></span><span class="sk-line w40"></span></div></li>').join('');

  // Docs often open with their own title as a heading; don't repeat it in the preview.
  const stripTitle = (d) => { const sn = d.snippet || ''; return sn.toLowerCase().startsWith(d.title.toLowerCase()) ? sn.slice(d.title.length).trim() : sn; };

  function docCard(d, shared) {
    const chip = shared
      ? `<span class="chip ${esc(d.role)}">${esc(ROLE_LABEL[d.role])}</span>`
      : `<span class="chip owner">${d.share_count ? `Owner · shared with ${d.share_count}` : 'Owner · private'}</span>`;
    const meta = shared ? `${esc(d.owner_name)} · edited ${esc(timeAgo(d.updated_at))}` : `Edited ${esc(timeAgo(d.updated_at))}`;
    return `<li><a class="doc-card" href="#/doc/${d.id}">
      <div class="doc-thumb" aria-hidden="true"><div class="doc-thumb-page"><b>${esc(d.title)}</b>${esc(stripTitle(d))}</div></div>
      <div class="doc-body">
        <span class="doc-title" title="${esc(d.title)}">${esc(d.title)}</span>
        <span class="doc-meta" title="${esc(fmtDate(d.updated_at))}">${meta}</span>
        <span>${chip}</span>
      </div></a></li>`;
  }

  async function renderDashboard() {
    mount('#tpl-dashboard', 'dashboard');
    const input = $('#import-input');
    const newDoc = (btn) =>
      busy(btn, async () => {
        try {
          const { document: doc } = await api('/api/documents', { method: 'POST', body: {} });
          location.hash = `#/doc/${doc.id}`;
        } catch (err) {
          toast(err.message, true);
        }
      });
    $('#new-doc-btn').onclick = (e) => newDoc(e.currentTarget);
    // Empty-state buttons are rendered later; delegate (property, so it's replaced per render).
    app.onclick = (e) => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      if (b.dataset.action === 'new') newDoc(b);
      if (b.dataset.action === 'import') input.click();
      if (b.dataset.action === 'clear-search') {
        $('#search-input').value = '';
        $('#search-input').dispatchEvent(new Event('input'));
        $('#search-input').focus();
      }
    };
    input.onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      importFile(file);
    };
    $('#browse-btn').onclick = () => input.click();
    $('#import-label').onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.click());

    const dz = $('#dropzone');
    dz.ondragover = (e) => (e.preventDefault(), dz.classList.add('over'));
    dz.ondragleave = () => dz.classList.remove('over');
    dz.ondrop = (e) => {
      e.preventDefault();
      dz.classList.remove('over');
      importFile(e.dataTransfer.files[0]);
    };

    // Skeletons reserve the layout while loading (no jump, no blank page on a cold start).
    $('#owned-list').innerHTML = skeletonCards(3);
    $('#shared-list').innerHTML = skeletonCards(1);
    let data;
    try {
      data = await api('/api/documents');
    } catch (err) {
      $('#owned-list').innerHTML = `<li class="empty">Couldn't load your documents. <button type="button" class="link-btn" onclick="location.reload()">Try again</button></li>`;
      $('#shared-list').innerHTML = '';
      return toast(err.message, true);
    }

    const searchInput = $('#search-input');
    searchInput.value = dashState.q;
    const render = () => {
      dashState.q = searchInput.value;
      const q = searchInput.value.trim().toLowerCase();
      const match = (d) => !q || d.title.toLowerCase().includes(q) || (d.snippet || '').toLowerCase().includes(q);
      const owned = data.owned.filter(match);
      const shared = data.shared.filter(match);
      $('#count-all').textContent = owned.length + shared.length;
      $('#count-owned').textContent = owned.length;
      $('#count-shared').textContent = shared.length;
      $('#owned-section').hidden = dashState.tab === 'shared';
      $('#shared-section').hidden = dashState.tab === 'owned';
      const none = q
        ? `<li class="empty">No documents match “${esc(q)}”. <button type="button" class="link-btn" data-action="clear-search">Clear search</button></li>`
        : null;
      $('#owned-list').innerHTML = owned.length
        ? owned.map((d) => docCard(d, false)).join('')
        : none ||
          `<li class="empty"><strong>No documents yet</strong><span>Start from a blank page or import a .txt, .md or .docx file.</span>
            <span class="empty-actions"><button type="button" class="btn btn-primary" data-action="new">Create your first document</button>
            <button type="button" class="btn btn-secondary" data-action="import">Import file</button></span></li>`;
      $('#shared-list').innerHTML = shared.length
        ? shared.map((d) => docCard(d, true)).join('')
        : none || '<li class="empty">Nothing has been shared with you yet. When someone shares a document, it shows up here.</li>';
      document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.tab === dashState.tab)));
    };
    document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => ((dashState.tab = t.dataset.tab), render())));
    searchInput.oninput = render;
    render();
  }

  // ---------- editor ----------
  async function renderEditor(id) {
    mount('#tpl-editor', 'editor');
    let doc;
    try {
      doc = (await api(`/api/documents/${id}`)).document;
    } catch (err) {
      toast(err.message, true);
      location.hash = '#/';
      return;
    }

    const canEdit = doc.role === 'owner' || doc.role === 'editor';
    const isOwner = doc.role === 'owner';
    const titleEl = $('#doc-title');
    const statusEl = $('#save-status');
    titleEl.value = doc.title;
    $('#doc-heading').textContent = doc.title;
    titleEl.readOnly = !canEdit;
    document.title = `${doc.title} · Ajaia Docs`;
    $('#role-badge').textContent = ROLE_LABEL[doc.role];
    $('#role-badge').className = `chip ${doc.role}`;
    const banner = $('#readonly-banner');
    banner.hidden = canEdit;
    banner.textContent = `You have view-only access. Ask ${doc.owner.name} for edit access to make changes.`;
    $('#share-btn').hidden = !isOwner;
    $('#delete-btn').hidden = !isOwner;

    const renderPeople = (shares = []) => {
      const people = [doc.owner, ...shares.map((s) => ({ id: s.user_id, name: s.name }))];
      if (!isOwner && !people.some((p) => p.id === currentUser.id)) people.push(currentUser);
      $('#people').innerHTML = people.slice(0, 5).map((p) => avatar(p)).join('');
    };
    renderPeople();
    if (isOwner) api(`/api/documents/${id}/shares`).then((r) => renderPeople(r.shares)).catch(() => {});

    const quill = new Quill('#editor', {
      theme: 'snow',
      readOnly: !canEdit,
      placeholder: canEdit ? 'Start writing…' : '',
      modules: {
        toolbar: canEdit
          ? [
              [{ header: [1, 2, 3, false] }],
              ['bold', 'italic', 'underline', 'strike'],
              [{ list: 'ordered' }, { list: 'bullet' }],
              ['blockquote', 'link'],
              ['clean'],
            ]
          : false,
      },
    });
    // Pin the toolbar inside the sticky document header.
    if (canEdit) $('#editor-head').append(quill.getModule('toolbar').container);
    // ===== Live co-editing (server: src/collab.js) =====
    // Every local change is sent at once as a Quill Delta. The server orders all changes,
    // transforms concurrent ones, and streams them back over SSE (our own come back as acks).
    // Client state follows the classic OT client: at most one change in flight
    // (`outstanding`) plus everything typed since (`buffer`).
    const Delta = Quill.import('delta');
    const clientId = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');
    let revision = doc.revision;
    let based = false; // true once our content is exactly the server's Delta at `revision`
    let outstanding = null;
    let buffer = null;
    let initPromise = null;
    let resyncing = false;
    let streamOk = false;
    let lastSaved = doc.updated_at;
    let titleDirty = false;
    let titleTimer = null;
    let titleInflight = Promise.resolve();
    const remoteCursors = new Map(); // clientId -> { user, index, length }
    const lastEditAt = new Map(); // userId -> ms of their latest change
    let presence = [];

    // --- status line ---
    const setStatus = (state) => {
      statusEl.className = `save-status ${state === 'offline' ? 'failed' : state}`;
      const text = {
        saved: `Saved · edited ${timeAgo(lastSaved)}`,
        saving: 'Saving…',
        offline: 'Reconnecting — your changes will sync',
        readonly: `Edited ${timeAgo(lastSaved)} · updates live`,
      }[state];
      statusEl.innerHTML = `<span class="dot" aria-hidden="true"></span>${esc(text)}`;
      statusEl.dataset.state = state;
    };
    function updateStatus() {
      if (!canEdit) return setStatus('readonly');
      if (!streamOk) return setStatus('offline');
      if (outstanding || buffer || titleDirty) return setStatus('saving');
      setStatus('saved');
    }

    // --- loading / resync ---
    function loadDoc(d) {
      if (d.content_delta) quill.setContents(new Delta(d.content_delta), 'silent');
      else quill.setContents(quill.clipboard.convert({ html: d.content_html }), 'silent');
      quill.history.clear();
      revision = d.revision;
      based = Boolean(d.content_delta);
      outstanding = null;
      buffer = null;
      lastSaved = d.updated_at;
      if (document.activeElement !== titleEl) titleEl.value = d.title;
      remoteCursors.clear();
      renderCursors();
      updateStatus();
    }
    async function resync() {
      if (resyncing) return;
      resyncing = true;
      try {
        loadDoc((await api(`/api/documents/${id}`)).document);
        if (canEdit && !based) await ensureInit();
      } catch (err) {
        toast(err.message, true);
      } finally {
        resyncing = false;
      }
    }
    // Docs created before live editing (or replaced via restore) have no Delta yet;
    // the first editor to open one supplies it from what Quill parsed.
    function ensureInit() {
      if (based || !canEdit) return Promise.resolve();
      if (!initPromise) {
        initPromise = api(`/api/documents/${id}/init`, { method: 'POST', body: { rev: revision, ops: quill.getContents().ops } })
          .then((r) => {
            if (!r.adopted) {
              // Someone else initialised first: take theirs.
              quill.setContents(new Delta(r.delta), 'silent');
              buffer = null;
            }
            revision = r.rev;
            based = true;
          })
          .catch(() => resync())
          .finally(() => {
            initPromise = null;
            flushOps();
          });
      }
      return initPromise;
    }

    // --- sending ---
    async function flushOps() {
      if (outstanding || !buffer || !canEdit) return updateStatus();
      if (!based) return ensureInit();
      outstanding = buffer;
      buffer = null;
      updateStatus();
      try {
        await api(`/api/documents/${id}/ops`, { method: 'POST', body: { clientId, rev: revision, ops: outstanding.ops } });
        // The ack arrives on the event stream, in order with everyone else's changes.
      } catch (err) {
        if (err.status !== 409) toast(err.message, true);
        resync();
      }
    }
    function onLocalChange(delta) {
      buffer = buffer ? buffer.compose(delta) : delta;
      for (const c of remoteCursors.values()) shiftCursor(c, delta);
      flushOps();
      scheduleCursor();
    }

    // --- receiving ---
    function onRemoteOp(m) {
      if (m.rev <= revision) return; // already have it (e.g. after a resync)
      if (m.rev !== revision + 1 || !based) return resync(); // missed something
      revision = m.rev;
      lastSaved = new Date().toISOString().slice(0, 19).replace('T', ' ');
      if (m.clientId === clientId) {
        outstanding = null; // ack
        flushOps();
        scheduleCursor();
        return updateStatus();
      }
      let remote = new Delta(m.ops);
      // Transform their change past ours (ours are later in the server's order).
      if (outstanding) {
        const r = outstanding.transform(remote, false);
        outstanding = remote.transform(outstanding, true);
        remote = r;
      }
      if (buffer) {
        const r = buffer.transform(remote, false);
        buffer = remote.transform(buffer, true);
        remote = r;
      }
      quill.updateContents(remote, 'api'); // Quill shifts our own caret for us
      for (const c of remoteCursors.values()) shiftCursor(c, remote);
      lastEditAt.set(m.user.id, Date.now());
      renderLive();
      renderCursors();
      updateStatus();
    }

    // --- remote cursors ---
    const CURSOR_COLORS = ['#3046c5', '#1c8a5a', '#c46a0b', '#8e3aa0'];
    const cursorLayer = document.createElement('div');
    cursorLayer.className = 'cursor-layer';
    cursorLayer.setAttribute('aria-hidden', 'true');
    quill.container.append(cursorLayer);
    function shiftCursor(c, delta) {
      const end = delta.transformPosition(c.index + c.length);
      c.index = delta.transformPosition(c.index);
      c.length = Math.max(0, end - c.index);
    }
    function toLocal(cursor) {
      const c = { index: cursor.index, length: cursor.length };
      if (outstanding) shiftCursor(c, outstanding);
      if (buffer) shiftCursor(c, buffer);
      return c;
    }
    function renderCursors() {
      const max = Math.max(0, quill.getLength() - 1);
      cursorLayer.innerHTML = [...remoteCursors.values()]
        .map((c) => {
          const b = quill.getBounds(Math.min(c.index, max));
          if (!b) return '';
          const color = CURSOR_COLORS[(c.user.id - 1) % CURSOR_COLORS.length];
          return `<div class="remote-cursor" style="left:${b.left}px;top:${b.top}px;height:${b.height}px;--c:${color}">
            <span class="remote-cursor-flag">${esc(firstName(c.user.name))}</span></div>`;
        })
        .join('');
    }
    window.addEventListener('resize', renderCursors);

    let cursorTimer = null;
    function scheduleCursor() {
      if (!canEdit || cursorTimer) return;
      cursorTimer = setTimeout(() => {
        cursorTimer = null;
        const r = quill.getSelection();
        if (!r || !based || outstanding || buffer) return; // resent after the ack
        api(`/api/documents/${id}/cursor`, { method: 'POST', body: { clientId, rev: revision, index: r.index, length: r.length } }).catch(() => {});
      }, 60);
    }

    // --- presence ---
    const liveEl = $('#live');
    const firstName = (n) => String(n).split(' ')[0];
    function renderLive() {
      const others = [];
      const seen = new Set();
      for (const p of presence) {
        if (p.clientId === clientId || p.user.id === currentUser.id || seen.has(p.user.id)) continue;
        seen.add(p.user.id);
        others.push({ ...p.user, editing: Date.now() - (lastEditAt.get(p.user.id) || 0) < 2500 });
      }
      liveEl.hidden = others.length === 0;
      if (!others.length) return (liveEl.innerHTML = '');
      const editing = others.filter((v) => v.editing);
      const label = editing.length
        ? `${editing.map((v) => firstName(v.name)).join(', ')} ${editing.length > 1 ? 'are' : 'is'} editing`
        : others.length === 1
          ? `${firstName(others[0].name)} is viewing`
          : `${others.length} others are viewing`;
      liveEl.innerHTML = `<span class="live-stack">${others.slice(0, 3).map((v) => avatar(v)).join('')}</span><span>${esc(label)}</span>`;
    }
    const liveTick = setInterval(renderLive, 1000); // let "is editing" fade to "is viewing"

    // --- the event stream ---
    function onMessage(m) {
      switch (m.type) {
        case 'hello':
          streamOk = true;
          if (m.rev !== revision) resync(); // something happened while we were away
          else if (canEdit && !based) ensureInit();
          else flushOps();
          updateStatus();
          break;
        case 'op':
          onRemoteOp(m);
          break;
        case 'cursor':
          if (m.clientId === clientId) break;
          remoteCursors.set(m.clientId, { user: m.user, ...toLocal(m.cursor) });
          renderCursors();
          break;
        case 'presence':
          presence = m.clients;
          for (const cid of [...remoteCursors.keys()]) if (!presence.some((p) => p.clientId === cid)) remoteCursors.delete(cid);
          for (const p of presence) {
            if (p.clientId !== clientId && p.cursor && !remoteCursors.has(p.clientId)) {
              remoteCursors.set(p.clientId, { user: p.user, ...toLocal(p.cursor) });
            }
          }
          renderLive();
          renderCursors();
          break;
        case 'title':
          if (document.activeElement !== titleEl) titleEl.value = m.title;
          document.title = `${m.title} · Ajaia Docs`;
          break;
        case 'reset':
          if (m.user && m.user.id !== currentUser.id) {
            toast(`${m.user.name} ${m.reason === 'restore' ? 'restored an earlier version' : 'replaced the content'}`);
          }
          resync();
          break;
        case 'deleted':
          toast('This document was deleted by its owner', true);
          location.hash = '#/';
          break;
      }
    }
    const stream = new EventSource(`/api/documents/${id}/events?clientId=${clientId}`);
    stream.onmessage = (e) => onMessage(JSON.parse(e.data));
    stream.onerror = () => {
      streamOk = false; // EventSource reconnects by itself; 'hello' then resyncs if needed
      updateStatus();
    };

    loadDoc(doc);
    if (canEdit) ensureInit();

    // --- title (saved separately; never conflicts with text edits) ---
    function saveTitle() {
      clearTimeout(titleTimer);
      if (!titleDirty) return titleInflight;
      titleDirty = false;
      const title = titleEl.value.trim() || 'Untitled document';
      titleInflight = titleInflight
        .then(() => api(`/api/documents/${id}`, { method: 'PATCH', body: { title } }))
        .then(({ document: saved }) => {
          document.title = `${saved.title} · Ajaia Docs`;
          updateStatus();
        })
        .catch((err) => {
          titleDirty = true;
          toast(err.message, true);
          updateStatus();
        });
      return titleInflight;
    }
    const waitSynced = async (ms = 3000) => {
      await saveTitle();
      const until = Date.now() + ms;
      while ((outstanding || buffer || initPromise) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    };

    if (canEdit) {
      quill.on('text-change', (delta, _old, source) => source === 'user' && onLocalChange(delta));
      quill.on('selection-change', (range, _old, source) => range && source === 'user' && scheduleCursor());
      titleEl.addEventListener('input', () => {
        titleDirty = true;
        updateStatus();
        clearTimeout(titleTimer);
        titleTimer = setTimeout(saveTitle, 400);
      });
      titleEl.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), quill.focus()));
      document.onkeydown = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
          e.preventDefault(); // everything already saves live; just flush the title
          saveTitle();
        }
      };
    }
    const tick = setInterval(() => statusEl.dataset.state === 'saved' && setStatus('saved'), 30000);
    window.onbeforeunload = () => (outstanding || buffer || titleDirty ? true : undefined);
    activeEditor = {
      flush: async () => {
        clearInterval(tick);
        clearInterval(liveTick);
        window.removeEventListener('resize', renderCursors);
        window.onbeforeunload = null;
        document.onkeydown = null;
        document.title = 'Ajaia Docs';
        await waitSynced(2000);
        stream.close();
      },
    };

    // --- export ---
    const mdUrl = `/api/documents/${id}/export.md`;
    $('#export-md').href = mdUrl;
    $('#export-md').onclick = async (e) => {
      $('#export-menu').open = false;
      if (!outstanding && !buffer && !titleDirty) return; // in sync: normal download
      e.preventDefault();
      await waitSynced();
      location.href = mdUrl;
    };
    $('#export-pdf').onclick = async () => {
      $('#export-menu').open = false;
      await waitSynced();
      window.print();
    };

    $('#delete-btn').onclick = async () => {
      const ok = await confirmDialog({
        title: 'Delete this document?',
        text: `“${titleEl.value || doc.title}” will be removed for you and everyone it's shared with. This can't be undone.`,
        confirmLabel: 'Delete document',
      });
      if (!ok) return;
      try {
        await api(`/api/documents/${id}`, { method: 'DELETE' });
        toast('Document deleted');
        location.hash = '#/';
      } catch (err) {
        toast(err.message, true);
      }
    };
    $('#share-btn').onclick = () => openShareDialog(doc, renderPeople);
    $('#history-btn').onclick = async () => {
      await waitSynced(); // newest edits should be in the history list
      openHistoryDialog(doc, canEdit, () => resync());
    };
  }

  // Close the export menu when clicking elsewhere.
  document.addEventListener('click', (e) => {
    const m = document.querySelector('#export-menu[open]');
    if (m && !m.contains(e.target)) m.open = false;
  });

  // ---------- dialogs ----------
  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]') || e.target === d) d.close();
    });
  });

  async function openShareDialog(doc, onChange) {
    const dialog = $('#share-dialog');
    const list = $('#share-list');
    const errEl = $('#share-error');
    const emailEl = $('#share-email');
    const showError = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = !msg;
      emailEl.setAttribute('aria-invalid', String(Boolean(msg)));
    };
    $('#share-title').textContent = `Share “${$('#doc-title')?.value || doc.title}”`;
    showError('');
    emailEl.value = '';
    let users = [];

    const renderShares = (shares) => {
      onChange(shares);
      const sharedIds = new Set(shares.map((s) => s.user_id));
      const owner = `<li>${avatar(currentUser, 'md')}
        <span class="who">${esc(currentUser.name)} (you)<span>${esc(currentUser.email)}</span></span>
        <span class="fixed-role">Owner</span></li>`;
      list.innerHTML =
        owner +
        shares
          .map(
            (s) => `<li data-email="${esc(s.email)}">${avatar({ id: s.user_id, name: s.name }, 'md')}
              <span class="who">${esc(s.name)}<span>${esc(s.email)}</span></span>
              <select class="select quiet" data-user="${s.user_id}" data-email="${esc(s.email)}" aria-label="Access for ${esc(s.name)}">
                <option value="editor" ${s.role === 'editor' ? 'selected' : ''}>Can edit</option>
                <option value="viewer" ${s.role === 'viewer' ? 'selected' : ''}>Can view</option>
                <option value="remove">Remove access</option>
              </select></li>`
          )
          .join('');
      const remaining = users.filter((u) => !sharedIds.has(u.id));
      $('#suggestions').innerHTML = remaining.length
        ? `<span class="label">Suggestions</span>` +
          remaining
            .map((u) => `<button type="button" class="suggestion" data-suggest="${esc(u.email)}">${avatar(u)}${esc(u.name)}</button>`)
            .join('')
        : '';
    };

    try {
      const [sharesRes, usersRes] = await Promise.all([api(`/api/documents/${doc.id}/shares`), api('/api/users')]);
      users = usersRes.users;
      renderShares(sharesRes.shares);
    } catch (err) {
      return toast(err.message, true);
    }

    $('#suggestions').onclick = (e) => {
      const b = e.target.closest('[data-suggest]');
      if (!b) return;
      emailEl.value = b.dataset.suggest;
      emailEl.focus();
    };

    list.onchange = async (e) => {
      const sel = e.target.closest('select[data-user]');
      if (!sel) return;
      showError('');
      try {
        const res =
          sel.value === 'remove'
            ? await api(`/api/documents/${doc.id}/shares/${sel.dataset.user}`, { method: 'DELETE' })
            : await api(`/api/documents/${doc.id}/shares`, { method: 'POST', body: { email: sel.dataset.email, role: sel.value } });
        renderShares(res.shares);
        toast(sel.value === 'remove' ? 'Access removed' : 'Access updated');
      } catch (err) {
        showError(err.message);
      }
    };

    $('#share-form').onsubmit = async (e) => {
      e.preventDefault();
      showError('');
      const email = emailEl.value.trim();
      if (!email) return showError('Enter the email address of the person to invite.'), emailEl.focus();
      await busy(e.submitter || $('#share-form [type=submit]'), async () => {
        try {
          const { shares } = await api(`/api/documents/${doc.id}/shares`, {
            method: 'POST',
            body: { email, role: $('#share-role').value },
          });
          renderShares(shares);
          emailEl.value = '';
          toast(`Shared with ${email}`);
        } catch (err) {
          showError(err.message); // keep what they typed so they can fix it
          emailEl.focus();
        }
      });
    };
    dialog.showModal();
    emailEl.focus();
  }

  async function openHistoryDialog(doc, canEdit, onRestored) {
    const dialog = $('#history-dialog');
    const list = $('#version-list');
    const restoreBtn = $('#restore-btn');
    const label = $('#version-label');
    const content = $('#version-content .version-content');
    let selected = null;

    const KIND = { created: 'Created', imported: 'Imported', restore: 'Restored' };
    async function load() {
      const { versions } = await api(`/api/documents/${doc.id}/versions`);
      list.innerHTML = versions.length
        ? versions
            .map(
              (v, i) => `<li><button type="button" class="version" data-id="${v.id}" data-current="${i === 0}">
                ${avatar({ id: v.user_id, name: v.user_name })}
                <span class="version-text">
                  <strong>${esc(fmtDate(v.updated_at))}</strong>
                  <span>${esc(v.user_name)}</span>
                  ${i === 0 ? '<span class="version-tag">Current version</span>' : ''}
                  ${KIND[v.kind] ? `<span class="small">${KIND[v.kind]}${v.kind === 'restore' ? ' an earlier version' : ''}</span>` : ''}
                </span></button></li>`
            )
            .join('')
        : '<li class="muted small">No history yet — versions appear as you edit.</li>';
      const first = list.querySelector('.version');
      if (first) await select(first);
    }

    async function select(btn) {
      list.querySelectorAll('.version').forEach((b) => b.setAttribute('aria-current', String(b === btn)));
      try {
        const { version } = await api(`/api/documents/${doc.id}/versions/${btn.dataset.id}`);
        selected = version;
        // Stored HTML is sanitized server-side (allow-list) before it is ever saved.
        content.innerHTML = version.content_html || '<p class="muted">(empty)</p>';
        const isCurrent = btn.dataset.current === 'true';
        label.textContent = `${version.title} — ${version.user_name}, ${fmtDate(version.updated_at)}`;
        restoreBtn.hidden = !canEdit;
        restoreBtn.disabled = isCurrent;
        restoreBtn.textContent = isCurrent ? 'This is the current version' : 'Restore this version';
      } catch (err) {
        toast(err.message, true);
      }
    }

    list.onclick = (e) => {
      const btn = e.target.closest('.version');
      if (btn) select(btn);
    };
    restoreBtn.onclick = () =>
      busy(restoreBtn, async () => {
        if (!selected) return;
        try {
          const { document: restored } = await api(`/api/documents/${doc.id}/versions/${selected.id}/restore`, { method: 'POST' });
          onRestored(restored);
          toast('Version restored');
          dialog.close();
        } catch (err) {
          toast(err.message, true);
        }
      });

    content.innerHTML = '';
    restoreBtn.disabled = true;
    dialog.showModal();
    try {
      await load();
    } catch (err) {
      toast(err.message, true);
    }
  }

  route();
})();
