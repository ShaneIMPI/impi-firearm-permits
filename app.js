// ============================================================
// IMPI Firearm Permit Register — main application
// ============================================================
(function () {
  'use strict';

  const CFG = window.IMPI_CONFIG || {};
  const db = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  const D = window.IMPI_DOCKET;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let issueMode = 'officer';
  const state = { people: [], user: null, issuer: null, sites: [], officers: [], firearms: [], permits: [], users: [] };
  const isAdmin = () => !!state.issuer && state.issuer.access_level === 'admin';
  const hoSite = () => state.sites.find((x) => x.is_head_office);
  const hoId = () => (hoSite() ? hoSite().id : null);
  const siteName = (id) => { const x = state.sites.find((y) => y.id === id); return x ? x.name : (id && id === hoId() ? 'Head Office' : 'Head Office'); };
  function scope() {
    if (!state.issuer) return 'all';
    if (!isAdmin()) return state.issuer.site_id;
    const v = $('scopeSelect').value;
    return v || 'all';
  }
  const inScope = (id) => scope() === 'all' || id === scope();
  function targetSite() { const sc = scope(); return sc === 'all' ? hoId() : sc; }
  const siteTag = (id) => (isAdmin() && scope() === 'all' ? `<br><span class="muted">${esc(siteName(id))}</span>` : '');
  const scopedPermits = () => state.permits.filter((p) => inScope(p.site_id) || inScope(p.dest_site_id));

  // ---------------- small UI helpers ----------------
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    $('toastHost').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }
  function notice(id, msg, kind) {
    $(id).innerHTML = msg ? `<div class="notice ${kind || 'err'}">${msg}</div>` : '';
  }
  function modal(html, opts) {
    closeModal();
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    bg.addEventListener('click', (e) => { if (e.target === bg && !(opts && opts.sticky)) closeModal(); });
    $('modalHost').appendChild(bg);
    return bg.firstChild;
  }
  function closeModal() { $('modalHost').innerHTML = ''; }
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.l = btn.textContent; btn.disabled = true; btn.textContent = label || 'Please wait…'; }
    else { btn.disabled = false; btn.textContent = btn.dataset.l || btn.textContent; }
  }
  const errText = (e) => (e && (e.message || e.error_description)) || 'Something went wrong';

  // ---------------- helpers ----------------
  function genToken() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
    const buf = new Uint32Array(6);
    crypto.getRandomValues(buf);
    return 'IMPI-' + Array.from(buf, (n) => abc[n % abc.length]).join('');
  }
  function normPhone(p) {
    let s = String(p || '').replace(/[^\d+]/g, '');
    if (s.startsWith('+')) s = s.slice(1);
    if (s.startsWith('00')) s = s.slice(2);
    if (s.startsWith('0')) s = '27' + s.slice(1);
    return s;
  }
  function verifyUrl(token) {
    return new URL('verify.html?token=' + encodeURIComponent(token), location.href).href;
  }
  function pStatus(p) {
    if (p.status === 'returned') return 'returned';
    if (p.status === 'revoked') return 'revoked';
    if (p.status === 'active' && new Date(p.valid_until) < new Date()) return 'expired';
    return p.status;
  }
  const STATUS_LABEL = { active: 'Active', expired: 'Expired – not booked in', returned: 'Returned', revoked: 'Revoked' };
  function localInput(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function compStatus(o) {
    if (!o.competency_expiry) return { cls: 'muted', txt: 'No expiry on file', block: false };
    const days = Math.floor((new Date(o.competency_expiry + 'T23:59:59') - new Date()) / 864e5);
    if (days < 0) return { cls: 'bad', txt: 'Competency EXPIRED', block: true };
    if (days <= 30) return { cls: 'warn', txt: `Expires in ${days + 1} day(s)`, block: false };
    return { cls: 'ok', txt: 'Valid', block: false };
  }

  // ---------------- auth ----------------
  async function init() {
    wire();
    const { data } = await db.auth.getSession();
    if (data && data.session) await enter(data.session.user);
    db.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') showLogin(); });
  }
  function showLogin() {
    $('app').hidden = true; $('loginScreen').hidden = false;
  }
  async function enter(user) {
    state.user = user;
    $('loginScreen').hidden = true; $('app').hidden = false;
    try {
      const ok = await loadIssuer();
      if (ok) await loadAll();
    } catch (e) { toast(errText(e), 'err'); }
  }
  async function doLogin(ev) {
    ev.preventDefault();
    notice('loginMsg', '');
    busy($('loginBtn'), true, 'Signing in…');
    const { data, error } = await db.auth.signInWithPassword({
      email: $('loginEmail').value.trim(), password: $('loginPassword').value,
    });
    busy($('loginBtn'), false);
    if (error) return notice('loginMsg', 'Login failed: ' + esc(error.message));
    $('loginPassword').value = '';
    await enter(data.user);
  }
  async function doLogout() { await db.auth.signOut(); showLogin(); }

  async function loadIssuer() {
    const get = () => db.from('issuers').select('*').eq('auth_user_id', state.user.id).eq('active', true).order('full_name');
    let r = await get();
    if (r.error) throw r.error;
    if (!r.data || !r.data.length) { await db.rpc('claim_issuer'); r = await get(); }   // first login: link the login to the issuer record(s) by email
    if (!r.data || !r.data.length) {
      await db.auth.signOut(); showLogin();
      notice('loginMsg', 'This login has not been set up for the permit register. Please contact the administrator.');
      return false;
    }
    state.people = r.data;
    let me = r.data[0];
    if (r.data.length > 1) {   // one shared login, several people: ask who is issuing
      me = await pickPerson(r.data);
      if (!me) { await db.auth.signOut(); showLogin(); return false; }
    }
    state.issuer = me;
    $('switchBtn').hidden = r.data.length < 2;
    r = { data: me };
    const sr = await db.from('sites').select('*').order('name');
    state.sites = sr.data || [];
    $('issuerLabel').textContent = r.data.full_name;
    setupRoleUi();
    if (!r.data.id_number) profileModal(true);
    return true;
  }
  function pickPerson(people) {
    return new Promise((resolve) => {
      const m = modal(`
        <h3>Who is issuing?</h3>
        <p class="muted-p">This login is shared. Choose your name — every permit you issue will carry your name and ID number.</p>
        <div class="people-list">${people.map((p) => `<button class="btn ghost person-btn" type="button" data-pid="${p.id}">${esc(p.full_name)}<span class="muted"> &middot; ${esc(p.role || '')}</span></button>`).join('')}</div>
        <div class="btn-row"><button class="btn ghost small" id="pkCancel" type="button">Cancel</button></div>`, { sticky: true });
      m.querySelectorAll('[data-pid]').forEach((b) => (b.onclick = () => { closeModal(); resolve(people.find((p) => p.id === b.dataset.pid)); }));
      m.querySelector('#pkCancel').onclick = () => { closeModal(); resolve(null); };
    });
  }
  async function switchPerson() {
    const me = await pickPerson(state.people);
    if (!me) return;
    state.issuer = me;
    $('issuerLabel').textContent = me.full_name;
    if (!me.id_number) profileModal(true);
    toast(`Now issuing as ${me.full_name}`, 'ok');
  }
  function setupRoleUi() {
    const admin = isAdmin();
    $('scopeWrap').hidden = !admin;
    $('siteBadge').hidden = admin;
    if (!admin) $('siteBadge').textContent = siteName(state.issuer.site_id);
    document.querySelectorAll('[data-admin]').forEach((e) => (e.hidden = !admin));
    $('scopeSelect').innerHTML = '<option value="all">All sites</option>' +
      state.sites.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    if (!admin && issueMode === 'site') setMode('officer');
  }

  function profileModal(isNew) {
    const i = state.issuer || {};
    const m = modal(`
      <h3>${isNew ? 'Set up your issuer details' : 'My issuer details'}</h3>
      <p class="muted-p">These details are printed on every permit you issue.</p>
      <div id="profMsg"></div>
      <div class="field"><label>Full name</label><input id="pfName" value="${esc(i.full_name || '')}"></div>
      <div class="field"><label>ID number</label><input id="pfId" value="${esc(i.id_number || '')}" inputmode="numeric"></div>
      <div class="field"><label>Designation</label><input id="pfRole" value="${esc(i.role || 'Senior Operations Manager')}"></div>
      <div class="btn-row"><button class="btn" id="pfSave">Save</button><button class="btn ghost" id="pfCancel">Later</button></div>`, { sticky: isNew });
    m.querySelector('#pfCancel').onclick = closeModal;
    m.querySelector('#pfSave').onclick = async () => {
      const row = {
        full_name: m.querySelector('#pfName').value.trim(),
        id_number: m.querySelector('#pfId').value.trim(),
        role: m.querySelector('#pfRole').value.trim(),
      };
      if (!row.full_name) return (m.querySelector('#profMsg').innerHTML = '<div class="notice err">Name is required.</div>');
      const res = await db.from('issuers').update(row).eq('id', state.issuer.id).select().single();
      if (res.error) return (m.querySelector('#profMsg').innerHTML = `<div class="notice err">${esc(res.error.message)}</div>`);
      state.issuer = res.data;
      $('issuerLabel').textContent = res.data.full_name;
      closeModal(); toast('Details saved', 'ok');
    };
  }

  // ---------------- data ----------------
  async function loadAll() {
    const sr = await db.from('sites').select('*').order('name');
    if (!sr.error) state.sites = sr.data || [];
    if (isAdmin()) {
      const keep = $('scopeSelect').value;
      $('scopeSelect').innerHTML = '<option value="all">All sites</option>' + state.sites.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
      if (keep) $('scopeSelect').value = keep;
      const ur = await db.from('issuers').select('*').order('full_name');
      state.users = ur.data || [];
    }
    const [o, f, p] = await Promise.all([
      db.from('officers').select('*').eq('active', true).order('full_name'),
      db.from('firearms').select('*').order('make'),
      db.from('permits').select('*, officer:officers(*), firearm:firearms(*), issuer:issuers(*)').order('issued_at', { ascending: false }).limit(1000),
    ]);
    const err = o.error || f.error || p.error;
    if (err) { toast(errText(err), 'err'); return; }
    state.officers = o.data || []; state.firearms = f.data || []; state.permits = p.data || [];
    renderAll();
  }
  function renderAll() {
    renderStats(); renderIssueSelects(); renderActive(); renderRegister(); renderOfficers(); renderFirearms(); renderSites();
  }

  // ---------------- renderers ----------------
  function renderStats() {
    const act = scopedPermits().filter((p) => p.status === 'active');
    const expired = act.filter((p) => new Date(p.valid_until) < new Date());
    const live = act.filter((p) => new Date(p.valid_until) >= new Date());
    const out = live.filter((p) => p.issue_type !== 'site').length;
    const atSites = live.filter((p) => p.issue_type === 'site').length;
    const inSafe = state.firearms.filter((f) => f.status === 'in_store' && inScope(f.site_id)).length;
    const cards = [
      ['Firearms out', out, ''],
      ['At client sites', atSites, ''],
      ['Overdue / expired', expired.length, expired.length ? 'bad' : ''],
      ['In the safe', inSafe, 'ok'],
    ];
    $('stats').innerHTML = cards.map((c) => `<div class="stat ${c[2]}"><div class="stat-num">${c[1]}</div><div class="stat-label">${c[0]}</div></div>`).join('');
    $('activeCount').textContent = act.length;
  }

  function destSites() { return state.sites.filter((x) => !x.is_head_office && x.active !== false); }
  function officerPool() {
    if (issueMode === 'site') { const d = $('issueDestSite').value; return state.officers.filter((o) => o.site_id === d); }
    return state.officers.filter((o) => inScope(o.site_id));
  }
  function firearmPool() {
    if (issueMode === 'site') return state.firearms.filter((f) => f.status === 'in_store' && f.site_id === hoId());
    return state.firearms.filter((f) => f.status === 'in_store' && inScope(f.site_id));
  }
  function renderIssueSelects() {
    const sd = $('issueDestSite').value, so = $('issueOfficer').value, sf = $('issueFirearm').value;
    $('issueDestSite').innerHTML = '<option value="">Select site…</option>' + destSites().map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    if (sd) $('issueDestSite').value = sd;
    const tag = (id) => (isAdmin() && scope() === 'all' && issueMode !== 'site' ? ' · ' + siteName(id) : '');
    $('issueOfficer').innerHTML = '<option value="">Select ' + (issueMode === 'site' ? 'custodian' : 'officer') + '…</option>' +
      officerPool().map((o) => `<option value="${o.id}">${esc(o.full_name)}${esc(tag(o.site_id))}</option>`).join('');
    $('issueFirearm').innerHTML = '<option value="">Select firearm…</option>' +
      firearmPool().map((f) => `<option value="${f.id}">${esc(f.make)} ${esc(f.model)} — ${esc(f.serial_number)}${esc(tag(f.site_id))}</option>`).join('');
    if (so) $('issueOfficer').value = so;
    if (sf) $('issueFirearm').value = sf;
    hints();
  }
  function hints() {
    const o = state.officers.find((x) => x.id === $('issueOfficer').value);
    if (o) {
      const c = compStatus(o);
      $('officerHint').innerHTML = `Competency ${esc(o.competency_number)} · <span class="badge ${c.cls}">${c.txt}</span>`;
    } else if (issueMode === 'site' && $('issueDestSite').value && !officerPool().length) {
      $('officerHint').textContent = 'No officers on file at that site yet. Add the custodian under Officers first (select the site at the top).';
    } else $('officerHint').textContent = '';
    const f = state.firearms.find((x) => x.id === $('issueFirearm').value);
    $('firearmHint').textContent = f ? `${f.calibre} · Licence ref: ${f.licence_reference || '—'}` : '';
    if (!f && !firearmPool().length) $('firearmHint').textContent = issueMode === 'site' ? 'No firearms are in the Head Office safe.' : 'No firearms are currently in the safe.';
  }

  function canBookIn(p) { return p.issue_type !== 'site' || isAdmin(); }
  function docketBtn(p) { return `<button class="btn ghost small" data-act="docket" data-id="${p.id}">Docket</button>`; }

  function renderActive() {
    const rows = scopedPermits().filter((p) => p.status === 'active');
    $('activeTable').querySelector('tbody').innerHTML = rows.length ? rows.map((p) => {
      const st = pStatus(p);
      return `<tr class="${st === 'expired' ? 'row-bad' : ''}">
        <td data-label="Officer"><b>${esc(p.officer?.full_name)}</b><br><span class="mono">${esc(p.token)}</span>${p.issue_type === 'site' || !isAdmin() || scope() !== 'all' ? '' : `<br><span class="muted">${esc(siteName(p.site_id))}</span>`}</td>
        <td data-label="Firearm">${esc(p.firearm?.make)} ${esc(p.firearm?.model)}<br><span class="mono">${esc(p.firearm?.serial_number)}</span></td>
        <td data-label="Duty">${p.issue_type === 'site' ? '<span class="badge site">Site custody</span> ' : ''}${esc(placeOf(p))}<br><span class="muted">${p.ammunition_qty ?? 0} rounds</span></td>
        <td data-label="Valid until">${esc(D.fmtDT(p.valid_until))}</td>
        <td data-label="Status"><span class="badge ${st}">${STATUS_LABEL[st]}</span></td>
        <td data-label=""><div class="row-actions">${docketBtn(p)}${canBookIn(p) ? `<button class="btn green small" data-act="bookin" data-id="${p.id}">${p.issue_type === 'site' ? 'Return to HO' : 'Book in'}</button>` : ''}</div></td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="empty">No firearms are currently booked out.</td></tr>';
  }

  function filteredRegister() {
    const q = $('regSearch').value.trim().toLowerCase(), s = $('regStatus').value;
    return scopedPermits().filter((p) => {
      if (s && pStatus(p) !== s) return false;
      if (!q) return true;
      return [p.token, p.officer?.full_name, p.firearm?.make, p.firearm?.model, p.firearm?.serial_number, p.duty_location]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }
  function renderRegister() {
    const rows = filteredRegister();
    $('registerTable').querySelector('tbody').innerHTML = rows.length ? rows.map((p) => {
      const st = pStatus(p);
      return `<tr class="${st === 'expired' ? 'row-bad' : ''}">
        <td data-label="Permit"><span class="mono">${esc(p.token)}</span>${p.issue_type === 'site' ? '<br><span class="badge site">Site custody</span>' : ''}${isAdmin() && scope() === 'all' ? `<br><span class="muted">${esc(siteName(p.site_id))}</span>` : ''}</td>
        <td data-label="Officer">${esc(p.officer?.full_name)}</td>
        <td data-label="Firearm">${esc(p.firearm?.make)} ${esc(p.firearm?.model)}<br><span class="mono">${esc(p.firearm?.serial_number)}</span></td>
        <td data-label="Issued">${esc(D.fmtDT(p.issued_at))}</td>
        <td data-label="Valid until">${esc(D.fmtDT(p.valid_until))}</td>
        <td data-label="Returned">${esc(D.fmtDT(p.returned_at))}${p.return_ammunition_qty != null ? `<br><span class="muted">${p.return_ammunition_qty} rds back</span>` : ''}</td>
        <td data-label="Status"><span class="badge ${st}">${STATUS_LABEL[st] || st}</span></td>
        <td data-label=""><div class="row-actions">${docketBtn(p)}</div></td>
      </tr>`;
    }).join('') : '<tr><td colspan="8" class="empty">No permits match.</td></tr>';
  }

  function renderOfficers() {
    const offs = state.officers.filter((o) => inScope(o.site_id));
    $('officersTable').querySelector('tbody').innerHTML = offs.length ? offs.map((o) => {
      const c = compStatus(o);
      return `<tr>
        <td data-label="Name"><b>${esc(o.full_name)}</b>${siteTag(o.site_id)}</td>
        <td data-label="ID number" class="mono">${esc(o.id_number)}</td>
        <td data-label="Competency no." class="mono">${esc(o.competency_number)}</td>
        <td data-label="Expiry">${esc(D.fmtD(o.competency_expiry))}<br><span class="badge ${c.cls}">${c.txt}</span></td>
        <td data-label="WhatsApp">${esc(D.phoneDisplay(o.phone_number))}</td>
        <td data-label="">${isAdmin() ? `<div class="row-actions"><button class="btn ghost small" data-act="editofficer" data-id="${o.id}">Edit</button></div>` : ''}</td></tr>`;
    }).join('') : '<tr><td colspan="6" class="empty">No officers added yet.</td></tr>';
  }
  function renderFirearms() {
    const L = { in_store: 'In the safe', issued: 'Issued', maintenance: 'Maintenance', decommissioned: 'Decommissioned' };
    const frs = state.firearms.filter((f) => inScope(f.site_id));
    $('firearmsTable').querySelector('tbody').innerHTML = frs.length ? frs.map((f) => `<tr>
      <td data-label="Make / model"><b>${esc(f.make)} ${esc(f.model)}</b>${siteTag(f.site_id)}</td>
      <td data-label="Calibre">${esc(f.calibre)}</td>
      <td data-label="Serial" class="mono">${esc(f.serial_number)}</td>
      <td data-label="Licence ref.">${esc(f.licence_reference || '—')}</td>
      <td data-label="Status"><span class="badge ${f.status}">${L[f.status] || esc(f.status)}</span></td>
      <td data-label="">${isAdmin() ? `<div class="row-actions"><button class="btn ghost small" data-act="editfirearm" data-id="${f.id}">Edit</button></div>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="6" class="empty">No firearms added yet.</td></tr>';
  }

  // ---------------- issue permit ----------------
  async function issuePermit(ev) {
    ev.preventDefault();
    notice('issueMsg', '');
    const site = issueMode === 'site';
    const o = state.officers.find((x) => x.id === $('issueOfficer').value);
    const f = state.firearms.find((x) => x.id === $('issueFirearm').value);
    const dest = site ? state.sites.find((x) => x.id === $('issueDestSite').value) : null;
    if (site && !dest) return notice('issueMsg', 'Select the site the firearm is going to.');
    if (!o || !f) return notice('issueMsg', 'Select ' + (site ? 'a custodian' : 'an officer') + ' and a firearm.');
    if (!state.issuer) return;
    if (site && !isAdmin()) return notice('issueMsg', 'Only an administrator can book a firearm out to a site.');
    if (compStatus(o).block) return notice('issueMsg', `${esc(o.full_name)}'s firearm competency certificate has expired. A permit cannot be issued.`);
    const until = new Date($('issueValidUntil').value);
    if (isNaN(until) || until <= new Date()) return notice('issueMsg', 'Valid-until must be in the future.');
    const ammo = parseInt($('issueAmmo').value, 10) || 0;

    const btn = $('issueBtn'); busy(btn, true, 'Issuing…');
    // re-check the firearm is still in the safe
    const chk = await db.from('firearms').select('status,site_id').eq('id', f.id).single();
    if (chk.error || chk.data.status !== 'in_store') {
      busy(btn, false); await loadAll();
      return notice('issueMsg', 'That firearm is no longer in the safe. The list has been refreshed.');
    }
    const row = {
      token: genToken(), officer_id: o.id, firearm_id: f.id, issuer_id: state.issuer.id,
      site_id: f.site_id, ammunition_qty: ammo,
      duty_location: site ? dest.name : ($('issueLocation').value.trim() || null),
      issue_type: issueMode, site_name: site ? dest.name : null,
      site_address: site ? (dest.address || null) : null, dest_site_id: site ? dest.id : null,
      purpose: $('issuePurpose').value.trim() || null,
      valid_until: until.toISOString(), status: 'active', whatsapp_sent: false,
    };
    const ins = await db.from('permits').insert(row).select('*, officer:officers(*), firearm:firearms(*), issuer:issuers(*)').single();
    if (ins.error) { busy(btn, false); return notice('issueMsg', esc(errText(ins.error))); }
    // officer permit: firearm goes out. Site permit: firearm moves to the site's own register/safe.
    const up = await db.from('firearms').update(site ? { site_id: dest.id, status: 'in_store' } : { status: 'issued' }).eq('id', f.id);
    busy(btn, false);
    if (up.error) toast('Permit saved, but the firearm record failed to update: ' + errText(up.error), 'err');
    $('issueForm').reset(); setMode(isAdmin() ? issueMode : 'officer');
    await loadAll();
    docketModal(ins.data, true);
  }
  function setMode(m) {
    issueMode = m;
    const site = m === 'site';
    document.querySelectorAll('#issueMode .chip').forEach((c) => c.classList.toggle('on', c.dataset.mode === m));
    $('locField').hidden = site;
    $('destField').hidden = !site;
    $('officerLabel').textContent = site ? 'Responsible person at site (custodian)' : 'Officer';
    $('modeHint').textContent = site
      ? 'The firearm moves to the site\'s own register and stays there until the site closes or the contract ends. The site manager then issues it to site officers.'
      : 'The firearm is carried by the named officer.';
    $('validLabel').textContent = site ? 'Contract end date (valid until)' : 'Valid until';
    document.querySelectorAll('.chip[data-for]').forEach((c) => (c.hidden = c.dataset.for !== m));
    setValid(site ? 8760 : 12);
    renderIssueSelects();
  }
  function placeOf(p) { return p.issue_type === 'site' ? (p.site_name || 'Site') : (p.duty_location || '—'); }
  function setValid(h) { $('issueValidUntil').value = localInput(new Date(Date.now() + h * 36e5)); }

  // ---------------- docket / WhatsApp ----------------
  function docketData(p) {
    return {
      token: p.token, verifyUrl: verifyUrl(p.token), ammo: p.ammunition_qty, location: p.duty_location,
      issue_type: p.issue_type, site_name: p.site_name, site_address: p.site_address,
      purpose: p.purpose, issued_at: p.issued_at, valid_until: p.valid_until,
      officer: p.officer, firearm: p.firearm, issuer: p.issuer,
    };
  }
  function waText(p) {
    return `*IMPI Protection Agency (Pty) Ltd*\nFirearm issue permit *${p.token}*\n\n${p.issue_type === 'site' ? 'Site: ' + (p.site_name || '') + '\nCustodian: ' : 'Officer: '}${p.officer.full_name}\nFirearm: ${p.firearm.make} ${p.firearm.model} (${p.firearm.serial_number})\nValid until: ${D.fmtDT(p.valid_until)}\n\nThe PDF permit is attached. ${p.issue_type === 'site' ? 'Keep it at the site with the firearm register, and carry your competency certificate and ID.' : 'Carry it, your competency certificate and your ID at all times.'}\nVerify live: ${verifyUrl(p.token)}`;
  }
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function markSent(p) {
    await db.from('permits').update({ whatsapp_sent: true }).eq('id', p.id);
    p.whatsapp_sent = true;
  }

  function docketModal(p, fresh) {
    const m = modal(`
      <h3>${fresh ? 'Permit issued' : 'Permit docket'}</h3>
      <div class="docket-ref">${esc(p.token)}</div>
      <p class="muted-p">${esc(p.officer.full_name)} · ${esc(p.firearm.make)} ${esc(p.firearm.model)}<br>Valid until ${esc(D.fmtDT(p.valid_until))}</p>
      <div id="dkMsg"></div>
      <div class="stack">
        <button class="btn green block" id="dkSend">Send PDF on WhatsApp</button>
        <button class="btn ghost block" id="dkDl">Download PDF</button>
        <button class="btn ghost block" id="dkCopy">Copy verification link</button>
        <button class="btn ghost block" id="dkClose">Close</button>
      </div>
      <p class="hint" style="margin-top:12px">On a phone, “Send PDF on WhatsApp” opens the share sheet — choose WhatsApp and the officer's chat. On a computer the PDF is downloaded and WhatsApp opens so you can attach it.</p>`);
    const msg = (t, k) => (m.querySelector('#dkMsg').innerHTML = t ? `<div class="notice ${k || 'err'}">${t}</div>` : '');
    m.querySelector('#dkClose').onclick = closeModal;
    m.querySelector('#dkCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(verifyUrl(p.token)); toast('Link copied', 'ok'); }
      catch { msg(esc(verifyUrl(p.token)), 'warn'); }
    };
    m.querySelector('#dkDl').onclick = async (e) => {
      busy(e.target, true, 'Building PDF…');
      try { const r = await D.build(docketData(p)); download(r.blob, r.filename); }
      catch (er) { msg('Could not build PDF: ' + esc(errText(er))); }
      busy(e.target, false);
    };
    m.querySelector('#dkSend').onclick = async (e) => {
      busy(e.target, true, 'Preparing PDF…');
      msg('');
      try {
        const r = await D.build(docketData(p));
        const file = new File([r.blob], r.filename, { type: 'application/pdf' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], text: waText(p), title: 'Firearm permit ' + p.token });
            await markSent(p); renderAll();
            msg('Shared. Confirm the message went to the correct officer.', 'ok');
          } catch (er) {
            if (er && er.name === 'AbortError') msg('Sharing cancelled.', 'warn');
            else throw er;
          }
        } else {
          download(r.blob, r.filename);
          const num = normPhone(p.officer.phone_number);
          window.open(`https://wa.me/${num}?text=${encodeURIComponent(waText(p))}`, '_blank');
          await markSent(p); renderAll();
          msg('PDF downloaded and WhatsApp opened. Tap the paperclip in the chat and attach the downloaded PDF.', 'ok');
        }
      } catch (er) { msg('Could not send: ' + esc(errText(er))); }
      busy(e.target, false);
    };
  }

  // ---------------- book in ----------------
  function bookInModal(p) {
    const sitePermit = p.issue_type === 'site';
    const m = modal(`
      <h3>${sitePermit ? 'Return firearm to Head Office' : 'Book firearm in'}</h3>
      <p class="muted-p"><b>${esc(p.officer.full_name)}</b> · ${esc(p.firearm.make)} ${esc(p.firearm.model)} (${esc(p.firearm.serial_number)})<br>
      Issued with <b>${p.ammunition_qty ?? 0}</b> rounds · Permit <span class="mono">${esc(p.token)}</span></p>
      <div id="biMsg"></div>
      <div class="field"><label>Rounds returned</label><input type="number" id="biAmmo" min="0" value="${p.ammunition_qty ?? 0}" inputmode="numeric"></div>
      <div class="field"><label>Notes (condition, discrepancies)</label><textarea id="biNotes" rows="2"></textarea></div>
      <div class="btn-row"><button class="btn green" id="biOk">Confirm book-in</button><button class="btn ghost" id="biNo">Cancel</button></div>`);
    m.querySelector('#biNo').onclick = closeModal;
    m.querySelector('#biOk').onclick = async (e) => {
      const back = parseInt(m.querySelector('#biAmmo').value, 10);
      if (isNaN(back) || back < 0) return (m.querySelector('#biMsg').innerHTML = '<div class="notice err">Enter the rounds returned.</div>');
      busy(e.target, true, 'Saving…');
      if (sitePermit) {
        const fc = await db.from('firearms').select('status,site_id').eq('id', p.firearm_id).single();
        if (fc.error || fc.data.status !== 'in_store' || fc.data.site_id !== p.dest_site_id) {
          busy(e.target, false);
          return (m.querySelector('#biMsg').innerHTML = '<div class="notice err">This firearm is currently issued out at the site. Ask the site manager to book it in at the site first, then return it to Head Office.</div>');
        }
      }
      const r1 = await db.from('permits').update({
        status: 'returned', returned_at: new Date().toISOString(),
        return_ammunition_qty: back, return_notes: m.querySelector('#biNotes').value.trim() || null,
      }).eq('id', p.id);
      if (r1.error) { busy(e.target, false); return (m.querySelector('#biMsg').innerHTML = `<div class="notice err">${esc(errText(r1.error))}</div>`); }
      await db.from('firearms').update(sitePermit ? { site_id: p.site_id, status: 'in_store' } : { status: 'in_store' }).eq('id', p.firearm_id);
      closeModal(); await loadAll();
      toast(back < (p.ammunition_qty ?? 0) ? `Booked in — ${(p.ammunition_qty ?? 0) - back} round(s) unaccounted for` : 'Booked in', back < (p.ammunition_qty ?? 0) ? 'err' : 'ok');
    };
  }

  // ---------------- officers & firearms ----------------
  async function addOfficer(ev) {
    ev.preventDefault(); notice('officerMsg', '');
    const phone = normPhone($('offPhone').value);
    if (phone.length < 10) return notice('officerMsg', 'Enter a valid WhatsApp number.');
    const row = {
      full_name: $('offName').value.trim(), id_number: $('offId').value.trim(),
      psira_number: $('offPsira').value.trim() || null, competency_number: $('offCompNo').value.trim(),
      competency_expiry: $('offCompExp').value || null, phone_number: phone, active: true, site_id: targetSite(),
    };
    const { error } = await db.from('officers').insert(row);
    if (error) return notice('officerMsg', esc(errText(error)));
    $('officerForm').reset(); toast('Officer added', 'ok'); await loadAll();
  }
  async function addFirearm(ev) {
    ev.preventDefault(); notice('firearmMsg', '');
    const row = {
      make: $('fMake').value.trim(), model: $('fModel').value.trim(), calibre: $('fCalibre').value.trim(),
      serial_number: $('fSerial').value.trim(), licence_reference: $('fLicenceRef').value.trim() || null, status: 'in_store', site_id: targetSite(),
    };
    const { error } = await db.from('firearms').insert(row);
    if (error) return notice('firearmMsg', /duplicate|unique/i.test(error.message) ? 'A firearm with that serial number already exists.' : esc(errText(error)));
    $('firearmForm').reset(); toast('Firearm added', 'ok'); await loadAll();
  }

  // ---------------- sites & users (administrator) ----------------
  function renderSites() {
    if (!isAdmin()) return;
    $('mgrSite').innerHTML = state.sites.filter((x) => x.active !== false).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    const cnt = (id) => state.firearms.filter((f) => f.site_id === id).length;
    $('sitesTable').querySelector('tbody').innerHTML = state.sites.map((x) => `<tr>
      <td data-label="Site"><b>${esc(x.name)}</b>${x.is_head_office ? ' <span class="badge ok">Main site</span>' : ''}</td>
      <td data-label="Address">${esc(x.address || '—')}</td>
      <td data-label="Firearms held">${cnt(x.id)}</td><td data-label=""></td></tr>`).join('');
    const siteOf = (id) => (id ? siteName(id) : 'All sites');
    $('usersTable').querySelector('tbody').innerHTML = state.users.map((u) => `<tr>
      <td data-label="Name"><b>${esc(u.full_name)}</b></td>
      <td data-label="Email">${esc(u.email || '—')}</td>
      <td data-label="Access">${u.active === false ? '<span class="badge revoked">Access removed</span>' : u.access_level === 'admin' ? '<span class="badge ok">Administrator</span>' : '<span class="badge site">Issuer</span>'}</td>
      <td data-label="Site">${esc(siteOf(u.site_id))}</td>
      <td data-label="Logged in">${u.auth_user_id ? 'Yes' : '<span class="muted">Not yet</span>'}</td>
      <td data-label="">${u.id === state.issuer.id ? '' : `<div class="row-actions"><button class="btn ghost small" data-act="userEdit" data-id="${u.id}">Edit</button><button class="btn ghost small" data-act="userToggle" data-id="${u.id}">${u.active === false ? 'Restore' : 'Remove access'}</button><button class="btn ghost small" data-act="userDelete" data-id="${u.id}">Delete</button></div>`}</td></tr>`).join('');
  }
  async function addSite(ev) {
    ev.preventDefault(); notice('siteMsg', '');
    const name = $('siteNameIn').value.trim();
    if (!name) return;
    const { error } = await db.from('sites').insert({ name, address: $('siteAddrIn').value.trim() || null, is_head_office: false, active: true });
    if (error) return notice('siteMsg', /duplicate|unique/i.test(error.message) ? 'A site with that name already exists.' : esc(errText(error)));
    $('siteForm').reset(); toast('Site added', 'ok'); await loadAll();
  }
  async function addManager(ev) {
    ev.preventDefault(); notice('mgrMsg', '');
    const email = $('mgrEmail').value.trim().toLowerCase();
    const admin = $('mgrAccess').value === 'admin';
    if (!admin && !$('mgrSite').value) return notice('mgrMsg', 'Choose a site.');
    // an email that is already in use is a SHARED login: the new person gets the same access and site as the others on it
    const same = state.users.filter((u) => (u.email || '').toLowerCase() === email);
    const base = same[0];
    const lvl = base ? base.access_level : (admin ? 'admin' : 'site_manager');
    const siteId = base ? base.site_id : (admin ? null : $('mgrSite').value);
    const { error } = await db.from('issuers').insert({
      full_name: $('mgrName').value.trim(), email, role: lvl === 'admin' ? 'Administrator' : 'Authorised Issuer',
      access_level: lvl, site_id: siteId, active: true, auth_user_id: base ? base.auth_user_id : null,
    });
    if (error) return notice('mgrMsg', esc(errText(error)));
    $('mgrForm').reset();
    if (base) { notice('mgrMsg', `Saved. <b>${esc(email)}</b> is already a login, so <b>no new Supabase login is needed</b>. This person now appears in the &ldquo;Who is issuing?&rdquo; list when anyone logs in with that email, with the same access and site (${esc(lvl === 'admin' ? 'all sites' : siteName(siteId))}).`, 'ok'); await loadAll(); return; }
    notice('mgrMsg', `Saved. <b>Last step:</b> create their login in Supabase &rarr; Authentication &rarr; Users &rarr; Add user &rarr; Create new user. Use <b>${esc(email)}</b>, set a password, and tick <b>Auto Confirm User</b>. Give them the password; they can log in straight away.`, 'ok');
    await loadAll();
  }

  async function toggleUser(id) {
    const u = state.users.find((x) => x.id === id);
    if (!u || u.id === state.issuer.id) return;
    const next = u.active === false;
    if (!next && !confirm(`Remove ${u.full_name}'s access? They will no longer be able to log in to the permit register.`)) return;
    const { error } = await db.rpc('admin_update_user', { p_id: id, p_full_name: u.full_name, p_email: u.email, p_access: u.access_level, p_site: u.site_id, p_active: next });
    if (error) return toast(errText(error), 'err');
    toast(next ? 'Access restored' : 'Access removed', 'ok'); await loadAll();
  }

  async function deleteUser(id) {
    const u = state.users.find((x) => x.id === id);
    if (!u || u.id === state.issuer.id) return;
    if (!confirm(`Delete ${u.full_name} completely? This cannot be undone. (If they have already issued permits, use "Remove access" instead.)`)) return;
    const { error } = await db.rpc('admin_delete_user', { p_id: id });
    if (error) return toast(errText(error), 'err');
    toast('User deleted', 'ok'); await loadAll();
  }

  function editUserModal(u) {
    if (!u) return;
    const siteSel = state.sites.filter((x) => x.active !== false || x.id === u.site_id)
      .map((x) => `<option value="${x.id}" ${x.id === u.site_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
    const m = modal(`
      <h3>Edit user</h3>
      <p class="muted-p">Correct the name, email or access. If you change the email, create a new login for it in Supabase (Authentication, Users, Add user, Auto Confirm) — the person then logs in with the new email.</p>
      <div id="euMsg"></div>
      <div class="grid2">
        <div class="field"><label>Full name</label><input id="euName" value="${esc(u.full_name)}"></div>
        <div class="field"><label>Login email</label><input type="email" id="euEmail" value="${esc(u.email || '')}"></div>
        <div class="field"><label>Access</label><select id="euAccess"><option value="site_manager" ${u.access_level !== 'admin' ? 'selected' : ''}>Issuer — one site only</option><option value="admin" ${u.access_level === 'admin' ? 'selected' : ''}>Administrator — all sites</option></select></div>
        <div class="field" id="euSiteField"><label>Site</label><select id="euSite">${siteSel}</select></div>
      </div>
      <div class="btn-row"><button class="btn" id="euSave">Save changes</button><button class="btn ghost" id="euCancel">Cancel</button></div>`);
    const sync = () => (m.querySelector('#euSiteField').hidden = m.querySelector('#euAccess').value === 'admin');
    m.querySelector('#euAccess').addEventListener('change', sync); sync();
    m.querySelector('#euCancel').onclick = closeModal;
    m.querySelector('#euSave').onclick = async (e) => {
      const admin = m.querySelector('#euAccess').value === 'admin';
      const name = m.querySelector('#euName').value.trim(), email = m.querySelector('#euEmail').value.trim().toLowerCase();
      if (!name || !email) return (m.querySelector('#euMsg').innerHTML = '<div class="notice err">Name and email are required.</div>');
      busy(e.target, true, 'Saving…');
      const { error } = await db.rpc('admin_update_user', { p_id: u.id, p_full_name: name, p_email: email, p_access: admin ? 'admin' : 'site_manager', p_site: admin ? null : m.querySelector('#euSite').value, p_active: u.active !== false });
      busy(e.target, false);
      if (error) return (m.querySelector('#euMsg').innerHTML = `<div class="notice err">${esc(errText(error))}</div>`);
      closeModal(); toast('User updated', 'ok'); await loadAll();
    };
  }

  const siteOpts = (cur) => state.sites.filter((x) => x.active !== false || x.id === cur)
    .map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

  function editOfficerModal(o) {
    if (!o) return;
    const m = modal(`
      <h3>Edit officer</h3>
      <p class="muted-p">Correct the officer's details${isAdmin() ? ' or move them to another site' : ''}. Permits already issued keep the site they were issued at.</p>
      <div id="eoMsg"></div>
      <div class="grid2">
        <div class="field"><label>Full name</label><input id="eoName" value="${esc(o.full_name)}"></div>
        <div class="field"><label>ID number</label><input id="eoId" inputmode="numeric" value="${esc(o.id_number)}"></div>
        <div class="field"><label>PSIRA number</label><input id="eoPsira" value="${esc(o.psira_number || '')}"></div>
        <div class="field"><label>Competency no.</label><input id="eoComp" value="${esc(o.competency_number)}"></div>
        <div class="field"><label>Competency expiry</label><input type="date" id="eoExp" value="${esc(o.competency_expiry || '')}"></div>
        <div class="field"><label>WhatsApp number</label><input type="tel" id="eoPhone" value="${esc(o.phone_number || '')}"></div>
        ${isAdmin() ? `<div class="field full"><label>Site</label><select id="eoSite">${siteOpts(o.site_id)}</select></div>` : ''}
      </div>
      <div class="btn-row"><button class="btn" id="eoSave">Save changes</button><button class="btn ghost" id="eoCancel">Cancel</button></div>`);
    m.querySelector('#eoCancel').onclick = closeModal;
    m.querySelector('#eoSave').onclick = async (e) => {
      const phone = normPhone(m.querySelector('#eoPhone').value);
      const row = {
        full_name: m.querySelector('#eoName').value.trim(), id_number: m.querySelector('#eoId').value.trim(),
        psira_number: m.querySelector('#eoPsira').value.trim() || null, competency_number: m.querySelector('#eoComp').value.trim(),
        competency_expiry: m.querySelector('#eoExp').value || null, phone_number: phone,
      };
      if (isAdmin() && m.querySelector('#eoSite')) row.site_id = m.querySelector('#eoSite').value;
      const bad = (t) => (m.querySelector('#eoMsg').innerHTML = `<div class="notice err">${t}</div>`);
      if (!row.full_name || !row.id_number || !row.competency_number) return bad('Name, ID number and competency number are required.');
      if (phone.length < 10) return bad('Enter a valid WhatsApp number.');
      busy(e.target, true, 'Saving…');
      const { error } = await db.from('officers').update(row).eq('id', o.id);
      busy(e.target, false);
      if (error) return bad(esc(errText(error)));
      closeModal(); toast('Officer updated', 'ok'); await loadAll();
    };
  }

  // ---------------- edit a firearm ----------------
  function editFirearmModal(f) {
    if (!f) return;
    const locked = f.status === 'issued';
    const opts = [['in_store', 'In the safe'], ['maintenance', 'Maintenance'], ['decommissioned', 'Decommissioned']]
      .map(([v, l]) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${l}</option>`).join('');
    const m = modal(`
      <h3>Edit firearm</h3>
      <p class="muted-p">Correct a mistake in the firearm details. Permits that have already been issued will show the corrected details when you open their docket again, but a PDF that was already sent stays as it was.</p>
      <div id="efMsg"></div>
      <div class="grid2">
        <div class="field"><label>Make</label><input id="efMake" value="${esc(f.make)}"></div>
        <div class="field"><label>Model</label><input id="efModel" value="${esc(f.model)}"></div>
        <div class="field"><label>Calibre</label><input id="efCalibre" value="${esc(f.calibre)}"></div>
        <div class="field"><label>Serial number</label><input id="efSerial" value="${esc(f.serial_number)}"></div>
        <div class="field full"><label>Licence reference</label><input id="efLic" value="${esc(f.licence_reference || '')}"></div>
        ${isAdmin() ? `<div class="field full"><label>Site / register</label>${locked ? `<input value="${esc(siteName(f.site_id))} — book it in before moving it" disabled>` : `<select id="efSite">${siteOpts(f.site_id)}</select>`}</div>` : ''}
        <div class="field full"><label>Status</label>
          ${locked ? '<input value="Issued — book it in before changing its status" disabled>' : `<select id="efStatus">${opts}</select>`}
        </div>
      </div>
      <div class="btn-row"><button class="btn" id="efSave">Save changes</button><button class="btn ghost" id="efCancel">Cancel</button></div>`);
    m.querySelector('#efCancel').onclick = closeModal;
    m.querySelector('#efSave').onclick = async (e) => {
      const row = {
        make: m.querySelector('#efMake').value.trim(), model: m.querySelector('#efModel').value.trim(),
        calibre: m.querySelector('#efCalibre').value.trim(), serial_number: m.querySelector('#efSerial').value.trim(),
        licence_reference: m.querySelector('#efLic').value.trim() || null,
      };
      if (!locked) row.status = m.querySelector('#efStatus').value;
      if (!locked && isAdmin() && m.querySelector('#efSite')) row.site_id = m.querySelector('#efSite').value;
      if (!row.make || !row.model || !row.calibre || !row.serial_number) return (m.querySelector('#efMsg').innerHTML = '<div class="notice err">Make, model, calibre and serial number are required.</div>');
      busy(e.target, true, 'Saving…');
      const { error } = await db.from('firearms').update(row).eq('id', f.id);
      busy(e.target, false);
      if (error) return (m.querySelector('#efMsg').innerHTML = `<div class="notice err">${/duplicate|unique/i.test(error.message) ? 'Another firearm already has that serial number.' : esc(errText(error))}</div>`);
      closeModal(); toast('Firearm updated', 'ok'); await loadAll();
    };
  }

  // ---------------- CSV ----------------
  function exportCsv() {
    const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const head = ['Register', 'Permit', 'Officer', 'ID number', 'Competency no.', 'Firearm', 'Calibre', 'Serial', 'Rounds issued', 'Duty location', 'Purpose', 'Issued by', 'Issued', 'Valid until', 'Returned', 'Rounds returned', 'Return notes', 'Status'];
    const lines = [head.map(q).join(',')];
    filteredRegister().forEach((p) => lines.push([
      siteName(p.site_id), p.token, p.officer?.full_name, p.officer?.id_number, p.officer?.competency_number,
      `${p.firearm?.make || ''} ${p.firearm?.model || ''}`.trim(), p.firearm?.calibre, p.firearm?.serial_number,
      p.ammunition_qty, p.issue_type === 'site' ? 'SITE: ' + (p.site_name || '') + (p.site_address ? ' — ' + p.site_address : '') : p.duty_location, p.purpose, p.issuer?.full_name,
      D.fmtDT(p.issued_at), D.fmtDT(p.valid_until), p.returned_at ? D.fmtDT(p.returned_at) : '',
      p.return_ammunition_qty ?? '', p.return_notes, STATUS_LABEL[pStatus(p)] || pStatus(p),
    ].map(q).join(',')));
    download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
      `IMPI-Permit-Register-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  // ---------------- wiring ----------------
  function setTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.id !== 'tab-' + name));
  }
  function wire() {
    $('loginForm').addEventListener('submit', doLogin);
    $('logoutBtn').addEventListener('click', doLogout);
    $('profileBtn').addEventListener('click', () => profileModal(false));
    $('switchBtn').addEventListener('click', switchPerson);
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
    $('issueForm').addEventListener('submit', issuePermit);
    $('issueOfficer').addEventListener('change', hints);
    $('issueFirearm').addEventListener('change', hints);
    document.querySelectorAll('.chip[data-hours]').forEach((c) => c.addEventListener('click', () => setValid(+c.dataset.hours)));
    document.querySelectorAll('#issueMode .chip').forEach((c) => c.addEventListener('click', () => setMode(c.dataset.mode)));
    setMode('officer');
    $('issueDestSite').addEventListener('change', renderIssueSelects);
    $('scopeSelect').addEventListener('change', renderAll);
    $('siteForm').addEventListener('submit', addSite);
    $('mgrForm').addEventListener('submit', addManager);
    $('mgrAccess').addEventListener('change', () => ($('mgrSiteField').hidden = $('mgrAccess').value === 'admin'));
    $('officerForm').addEventListener('submit', addOfficer);
    $('firearmForm').addEventListener('submit', addFirearm);
    $('csvBtn').addEventListener('click', exportCsv);
    $('regSearch').addEventListener('input', renderRegister);
    $('regStatus').addEventListener('change', renderRegister);
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'editofficer') return editOfficerModal(state.officers.find((x) => x.id === b.dataset.id));
      if (b.dataset.act === 'editfirearm') return editFirearmModal(state.firearms.find((x) => x.id === b.dataset.id));
      if (b.dataset.act === 'userToggle') return toggleUser(b.dataset.id);
      if (b.dataset.act === 'userEdit') return editUserModal(state.users.find((x) => x.id === b.dataset.id));
      if (b.dataset.act === 'userDelete') return deleteUser(b.dataset.id);
      const p = state.permits.find((x) => x.id === b.dataset.id);
      if (!p) return;
      if (b.dataset.act === 'bookin') bookInModal(p);
      if (b.dataset.act === 'docket') docketModal(p, false);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    setInterval(() => { if (state.user) { renderStats(); renderActive(); } }, 60000);
  }

  init();
})();
