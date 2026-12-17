const $ = selector => document.querySelector(selector);
const content = $('#content');
const roles = ['reader', 'proposer', 'curator', 'admin'];
// This name is a UI convention. Only stored roles and grants confer access.
const human = 'human-admin';
const publicReads = ['/skills/', '/public/'];
const curated = ['/instances/', '/people/', '/projects/', '/services/', '/systems/', '/skills/'];
const presets = {
  reader: [roles.slice(0, 1), publicReads, []],
  scratch: [roles.slice(0, 3), publicReads, []],
  work: [roles.slice(0, 2), ['/work/', ...publicReads], ['/work/']],
  personal: [roles.slice(0, 2), ['/personal/', ...publicReads], ['/personal/']],
  infrastructure: [roles.slice(0, 2), ['/infrastructure/', ...publicReads], ['/infrastructure/']],
  curator: [roles.slice(0, 3), ['/'], curated],
  admin: [roles, ['/'], curated],
};

let session = null;
let sessionRefresh;
let busy = false;
let setupRequest = null;
let directory = null;
let policyDraft = null;
let returnTo = null;
let view = stateFromURL();

function stateFromURL() {
  const query = new URLSearchParams(location.search);
  return { name: location.pathname === '/admin/namespaces' ? 'namespaces' : ['create', 'activity'].includes(query.get('view')) ? query.get('view') : 'principals', principal: query.get('principal') || '', prefix: query.get('prefix') || '' };
}
function changeView(next, replace = false) {
  view = next;
  const params = new URLSearchParams();
  if (next.name === 'principals' && next.principal) params.set('principal', next.principal);
  if (next.name === 'namespaces' && next.prefix) params.set('prefix', next.prefix);
  if (next.name === 'create' || next.name === 'activity') params.set('view', next.name);
  history[replace ? 'replaceState' : 'pushState'](null, '', (next.name === 'namespaces' ? '/admin/namespaces' : '/admin') + (params.size ? '?' + params : ''));
}
function esc(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pills = values => values.length ? values.map(v => `<span class="pill">${esc(v)}</span>`).join('') : '<span class="muted">None</span>';
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

async function api(path, options = {}) {
  const owner = session;
  const response = await fetch('/admin/api/' + path, {
    ...options, cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: owner.abort.signal,
    headers: { 'Content-Type': 'application/json' },
  });
  if (session !== owner) throw new DOMException('Session changed', 'AbortError');
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    if (session !== owner) throw new DOMException('Session changed', 'AbortError');
    const error = new Error(result.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  const result = await response.json();
  if (session !== owner) throw new DOMException('Session changed', 'AbortError');
  return result;
}
function clearError() {
  $('#actionError').hidden = $('#reload').hidden = true;
  $('#actionError').textContent = '';
  $('#policyError').textContent = '';
}
function run(task) {
  return async event => {
    event?.preventDefault();
    if (!session || busy) return;
    const owner = session;
    busy = true;
    clearError();
    try {
      await task(event);
    } catch (error) {
      if (session !== owner || error.name === 'AbortError') return;
      if (error.status === 401) {
        lock(error.message);
      } else {
        const box = $('#policy').open ? $('#policyError') : $('#actionError');
        box.textContent = error.message + (error.status === 409 ? ' Reload access and review the current grants before saving again.' : '');
        box.hidden = false;
        $('#reload').hidden = error.status !== 409;
        if ($('#policy').open && error.status === 409) $('#savePolicy').disabled = true;
      }
    } finally {
      if (session === owner) busy = false;
    }
  };
}
function lock(message = '', logout = true) {
  clearInterval(sessionRefresh);
  sessionRefresh = undefined;
  setupRequest?.abort();
  setupRequest = null;
  session?.abort.abort();
  session = directory = policyDraft = returnTo = null;
  busy = false;
  $('#token').value = '';
  $('#login').disabled = $('#claimHumanToken').disabled = false;
  $('#lock').hidden = $('#app').hidden = true;
  $('#locked').hidden = false;
  $('#loginError').textContent = message;
  $('#policy').close();
  $('#policyBody').replaceChildren();
  $('#policyTitle').textContent = '';
  $('#secret').close();
  clearSecret();
  clearError();
  content.replaceChildren();
  if (logout) {
    $('#login').disabled = true;
    browserSession('DELETE').catch(() => {
      $('#loginError').textContent = 'Could not end the browser session. Reload to retry.';
    }).finally(() => { if (!session) $('#login').disabled = false; });
  }
}
$('#lock').onclick = () => lock();
window.addEventListener('pagehide', () => lock('', false));
async function browserSession(method = 'GET', credential = undefined) {
  const response = await fetch('/auth/session', {
    method, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
    body: method === 'POST' ? JSON.stringify(credential === undefined ? {} : { credential }) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Browser session unavailable.');
    error.status = response.status;
    throw error;
  }
  return result;
}
function scheduleSessionRefresh(owner) {
  clearInterval(sessionRefresh);
  sessionRefresh = setInterval(() => browserSession('GET').catch(error => {
    if (owner === session && error.status === 401) lock('', false);
  }), 60_000);
}
async function signInToken(credential) {
  if (session || setupRequest) return;
  const owner = { abort: new AbortController() };
  session = owner;
  $('#token').value = '';
  $('#login').disabled = true;
  $('#loginError').textContent = '';
  try {
    if (credential === undefined) {
      try { await browserSession(); } catch (error) {
        if (error.status !== 401) throw error;
        await browserSession('POST');
      }
    } else await browserSession('POST', credential);
    directory = await api('namespaces');
    await render(false);
    if (session !== owner) return;
    scheduleSessionRefresh(owner);
    $('#locked').hidden = true;
    $('#lock').hidden = $('#app').hidden = false;
  } catch (error) {
    if (session === owner) lock(credential === undefined && error.status === 401 ? '' : error.message, false);
  }
}
$('#signIn').onsubmit = event => {
  event.preventDefault();
  void signInToken($('#token').value.trim());
};
window.addEventListener('pageshow', event => { if (event.persisted) void signInToken(); });
void signInToken();

const setupForm = $('#humanSetup');
async function setupFetch(method, signal) {
  return fetch('/admin/api/setup', { method, signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
}
setupFetch('GET').then(async response => {
  if (response.ok && (await response.json()).available) setupForm.hidden = false;
}).catch(() => {}); // Normal bearer sign-in remains available if setup is off or unreachable.
setupForm.onsubmit = async event => {
  event.preventDefault();
  if (setupForm.hidden || setupRequest || session || !confirm('Claim the human admin token for this instance? Save it when it appears; it will only be shown once.')) return;
  const owner = new AbortController();
  setupRequest = owner;
  $('#login').disabled = $('#claimHumanToken').disabled = true;
  $('#loginError').textContent = '';
  try {
    const response = await setupFetch('POST', owner.signal);
    const data = await response.json().catch(() => ({}));
    if (setupRequest !== owner) return;
    if (response.status === 409 || response.status === 404) setupForm.hidden = true;
    if (!response.ok || !data.credential) throw new Error(data.error || 'Could not claim the human token. Reload Admin and check whether setup is still available.');
    setupForm.hidden = true;
    showSecret(human, data.credential, null);
  } catch (error) {
    if (setupRequest === owner) $('#loginError').textContent = error.message;
  } finally {
    if (setupRequest === owner) {
      setupRequest = null;
      $('#login').disabled = $('#claimHumanToken').disabled = false;
    }
  }
};

function graphLink(principal) {
  const link = $('.memento-nav [data-section="graph"]')?.getAttribute('href');
  if (!link || !active(principal)) return '';
  return `<a class="graph-link" href="${esc(link)}?as=${encodeURIComponent(principal.name)}">View scoped graph</a>`;
}
function active(p) { return p.enabled && !p.revoked && !p.deleted; }
function status(p) { return p.deleted ? 'Deleted' : p.revoked ? 'Revoked · disabled' : p.enabled ? 'Enabled' : 'Disabled'; }
function broadWarning(assignedRoles, reads) {
  return reads.includes('/') && !assignedRoles.includes('admin') && directory.protected_read_prefixes.some(prefix => !reads.includes(prefix))
    ? '<p class="warn">Broad / read access excludes protected prefixes unless granted explicitly.</p>' : '';
}
function principalList() {
  const selected = directory.principals.find(p => p.name === view.principal);
  const operator = directory.principals.find(p => p.name === human);
  content.innerHTML = `<div class="row spread"><h1>Principals</h1>
    <button id="humanToken">${operator ? 'Manage human token' : 'Create human token'}</button></div>
    <p class="muted">Manage credentials and inspect a principal's namespace grants.</p>
    <label id="principalChooser">Show principal<select id="principalFilter"><option value="">All principals</option>${directory.principals.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}</select></label>
    ${view.principal && !selected ? '<p class="warn">That principal no longer exists.</p>' : ''}
    ${(selected ? [selected] : directory.principals).map(p => `<article class="card" data-principal="${esc(p.name)}">
      <div class="row spread"><div class="row"><strong>${esc(p.name)}</strong><span class="pill ${active(p) ? '' : 'warn'}">${status(p)}</span></div>${graphLink(p)}</div>
      <p>${pills(p.roles)}</p>${broadWarning(p.roles, p.read_prefixes)}
      <div class="grid"><div><b>Read grants</b><br>${pills(p.read_prefixes)}</div><div><b>Write grants</b><br>${pills(p.write_prefixes)}</div></div>
      ${p.deleted ? '' : `<p class="muted">${p.revoked ? 'Issue a replacement credential, then enable the principal separately.' : p.enabled ? 'Rotating invalidates the previous credential immediately.' : 'The credential cannot be used until this principal is enabled.'}</p>
      <div class="row">
        <button data-action="policy">Edit access</button><button data-action="rename">Rename</button>
        <button data-action="rotate">${p.revoked ? 'Issue replacement' : 'Rotate credential'}</button>
        ${p.revoked ? '<button data-action="delete" class="danger">Delete</button>' : `<button data-action="${p.enabled ? 'disable' : 'enable'}">${p.enabled ? 'Disable' : 'Enable'}</button><button data-action="revoke" class="danger">Revoke credential</button>`}
      </div>`}
    </article>`).join('')}`;
  $('#humanToken').onclick = run(async () => {
    if (operator) {
      changeView({ name: 'principals', principal: human });
      return principalList();
    }
    if (!confirm('Create human-admin for Editor, Proposals and Admin? This token can manage access, read all files and review or publish changes under ' + curated.join(', ') + '.')) return;
    const [assigned, reads, writes] = presets.admin;
    const data = await post('principals', { name: human, roles: assigned, read_prefixes: reads, write_prefixes: writes });
    showSecret(human, data.credential, { name: 'principals', principal: human });
  });
  const filter = $('#principalFilter');
  filter.value = selected?.name || '';
  filter.onchange = run(async () => {
    changeView({ name: 'principals', principal: filter.value });
    principalList();
    $('#principalFilter').focus();
  });
  for (const button of content.querySelectorAll('[data-action]')) {
    const name = button.closest('[data-principal]').dataset.principal;
    button.onclick = run(() => principalAction(name, button.dataset.action));
  }
}

async function principalAction(name, action) {
  const p = directory.principals.find(p => p.name === name);
  const body = {};
  if (action === 'policy') return openPolicy(p);
  if (action === 'rename') {
    body.new_name = prompt('New principal name', name)?.trim();
    if (!body.new_name || body.new_name === name || !confirm(`Rename ${name} to ${body.new_name}?`)) return;
  } else if (action === 'rotate') {
    if (!confirm(p.revoked ? `Issue a replacement for ${name}? The principal stays disabled until you enable it.` : `Rotate ${name}'s credential? The old credential stops working.`)) return;
  } else if (action === 'revoke' || action === 'delete') {
    const detail = action === 'revoke' ? 'Revoking also disables this principal.' : 'Deleting keeps a tombstone and its audit history.';
    if (prompt(`${detail} Type ${name} to ${action}.`) !== name) return;
  } else if (!confirm(`${action === 'enable' ? 'Enable' : 'Disable'} ${name}?`)) return;
  const data = await post(`principals/${encodeURIComponent(name)}/${action}`, body);
  if (action === 'rotate') {
    showSecret(name, data.credential, view);
  } else {
    if (action === 'rename' && view.principal === name) changeView({ name: 'principals', principal: data.principal.name }, true);
    await render();
  }
}

function namespaces() {
  const prefix = directory.prefixes.includes(view.prefix) ? view.prefix : directory.prefixes[0];
  const protectedOverlap = directory.protected_read_prefixes.some(p => p.startsWith(prefix) || prefix?.startsWith(p));
  const nested = directory.prefixes.some(p => p !== '/' && p !== prefix && (p.startsWith(prefix) || prefix?.startsWith(p)));
  const movable = prefix && prefix !== '/' && !protectedOverlap && !nested;
  const users = directory.principals.filter(p => !p.deleted);
  content.innerHTML = `<div class="row spread"><h1>Namespaces</h1><button id="createNamespace">Create namespace</button></div>
    <p class="muted">Manage grants by prefix. Renaming or removing a namespace changes exact grants; it never moves or deletes files.</p>
    <label id="namespaceChooser">Namespace<select id="namespaceFilter">${directory.prefixes.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}</select></label>
    ${prefix ? `<section class="card"><div class="row spread"><h2>${esc(prefix)}</h2><div class="row">
    <button id="renameNamespace" ${movable ? '' : 'disabled'}>Rename namespace</button><button id="removeNamespace" class="danger" ${movable ? '' : 'disabled'}>Remove namespace</button></div></div>
    ${!movable ? '<p class="muted">Root, protected and overlapping prefixes cannot be moved or removed here.</p>' : ''}
    <p class="muted">Effective access is evaluated at this prefix. More specific grants and protected boundaries may change access deeper in the tree.</p>
    ${users.length ? `<form id="namespaceGrants"><div class="table-scroll"><table><thead><tr><th>Principal</th><th>Read grant</th><th>Write grant</th><th>Effective access</th></tr></thead><tbody>${users.map(p => `<tr data-grants="${esc(p.name)}"><th scope="row"><a href="/admin?principal=${encodeURIComponent(p.name)}">${esc(p.name)}</a></th>
      ${grantCheckbox('read', p.name, p.read_prefixes.includes(prefix))}${grantCheckbox('write', p.name, p.write_prefixes.includes(prefix))}<td>${effective(p, prefix)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted">Keep at least one read grant per principal. A write grant needs matching read access and does not add roles.</p>
      <button id="saveGrants" disabled>Save grants</button></form>` : '<p>No principals to grant access to.</p>'}</section>` : ''}`;
  $('#createNamespace').onclick = run(() => changeNamespace('create'));
  if (!prefix) return;
  const chooser = $('#namespaceFilter');
  chooser.value = prefix;
  const form = $('#namespaceGrants');
  let dirty = false;
  chooser.onchange = run(async () => {
    if (dirty && !confirm('Discard unsaved namespace grants?')) { chooser.value = prefix; return; }
    changeView({ name: 'namespaces', prefix: chooser.value });
    namespaces();
    $('#namespaceFilter').focus();
  });
  $('#renameNamespace').onclick = run(() => changeNamespace('rename', prefix, dirty));
  $('#removeNamespace').onclick = run(() => changeNamespace('remove', prefix, dirty));
  $('#createNamespace').onclick = run(() => changeNamespace('create', '', dirty));
  if (!form) return;
  const policies = () => [...form.querySelectorAll('[data-grants]')].flatMap(row => {
    const p = users.find(p => p.name === row.dataset.grants);
    const read = row.querySelector('[data-read]').checked;
    const write = row.querySelector('[data-write]').checked;
    if (read === p.read_prefixes.includes(prefix) && write === p.write_prefixes.includes(prefix)) return [];
    return [{ name: p.name, roles: p.roles, read_prefixes: replaceGrant(p.read_prefixes, prefix, read), write_prefixes: replaceGrant(p.write_prefixes, prefix, write) }];
  });
  form.onchange = () => { dirty = policies().length > 0; $('#saveGrants').disabled = !dirty; };
  form.onsubmit = run(async () => {
    const changes = policies();
    if (!changes.length) return;
    await saveDirectory({ action: 'grants', policies: changes });
    await render();
  });
}
function replaceGrant(grants, prefix, checked) {
  return checked ? [...new Set([...grants, prefix])] : grants.filter(grant => grant !== prefix);
}
function grantCheckbox(action, name, checked) {
  return `<td><input type="checkbox" aria-label="${action === 'read' ? 'Read' : 'Write'} grant for ${esc(name)}" data-${action} ${checked ? 'checked' : ''}></td>`;
}
function effective(p, prefix) {
  if (!active(p)) return status(p);
  const protectedHere = p.roles.includes('admin') ? [] : directory.protected_read_prefixes.filter(boundary => prefix.startsWith(boundary));
  const read = p.read_prefixes.some(grant => prefix.startsWith(grant)) && protectedHere.every(boundary => p.read_prefixes.some(grant => grant.startsWith(boundary) && prefix.startsWith(grant)));
  if (!read) return 'No read access';
  const allowed = [];
  if (p.roles.includes('reader')) allowed.push('Read');
  if (p.write_prefixes.some(grant => prefix.startsWith(grant))) {
    if (p.roles.includes('proposer')) allowed.push('Propose');
    if (p.roles.includes('curator')) allowed.push('Direct write');
  }
  return allowed.join(' · ') || 'No reader or writer role';
}
async function changeNamespace(action, prefix = '', dirty = false) {
  if (dirty && !confirm('Discard unsaved namespace grants?')) return;
  let next = '';
  if (action === 'remove') {
    if (!confirm(`Remove ${prefix} and its exact grants? Repository files will stay in place.`)) return;
  } else {
    next = prompt(`${action === 'create' ? 'New' : 'Replacement'} namespace prefix (start and end with /)`, prefix || '/scratch/')?.trim();
    if (!next || next === prefix) return;
    if (action === 'rename' && !confirm(`Move exact grants from ${prefix} to ${next}? Repository files will stay in place.`)) return;
  }
  await saveDirectory({ action, prefix, new_prefix: next });
  changeView({ name: 'namespaces', prefix: next }, true);
  await render();
}
function saveDirectory(edit) { return post('namespaces', { version: directory.version, ...edit }); }

function grantTable(prefixes, reads, writes) {
  return `<div class="table-scroll"><table><thead><tr><th>Namespace</th><th>Read grant</th><th>Write grant</th></tr></thead><tbody>${prefixes.map(prefix => `<tr data-prefix="${esc(prefix)}"><th scope="row">${esc(prefix)}</th>${grantCheckbox('read', prefix, reads.includes(prefix))}${grantCheckbox('write', prefix, writes.includes(prefix))}</tr>`).join('')}</tbody></table></div>`;
}
function openPolicy(p) {
  policyDraft = p;
  $('#policyTitle').textContent = 'Edit access for ' + p.name;
  $('#policyBody').innerHTML = `<fieldset><legend>Roles</legend><div class="row">${roles.map(role => `<label><input type="checkbox" name="role" value="${role}" ${p.roles.includes(role) ? 'checked' : ''}>${role}</label>`).join('')}</div></fieldset>
    <p class="muted">Roles are independent. Direct writes need the curator role and a write grant. Protected namespaces require explicit read grants for non-administrators.</p>
    ${grantTable(directory.prefixes, p.read_prefixes, p.write_prefixes)}`;
  $('#savePolicy').disabled = false;
  $('#policy').showModal();
}
$('#policyForm').onsubmit = run(async () => {
  const grid = [...$('#policyBody').querySelectorAll('[data-prefix]')];
  const form = new FormData($('#policyForm'));
  await saveDirectory({ action: 'grants', policies: [{ name: policyDraft.name, roles: form.getAll('role'), read_prefixes: grid.filter(row => row.querySelector('[data-read]').checked).map(row => row.dataset.prefix), write_prefixes: grid.filter(row => row.querySelector('[data-write]').checked).map(row => row.dataset.prefix) }] });
  $('#policy').close();
  await render();
});
$('#cancelPolicy').onclick = () => { if (!busy) $('#policy').close(); };
$('#policy').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
$('#policy').addEventListener('close', () => {
  if ($('#policy').open) return;
  $('#policyBody').replaceChildren();
  $('#policyTitle').textContent = '';
  if ($('#savePolicy').disabled && session) {
    $('#actionError').textContent = $('#policyError').textContent;
    $('#actionError').hidden = false;
    $('#reload').hidden = false;
  }
  $('#policyError').textContent = '';
  policyDraft = null;
});

function createForm() {
  content.innerHTML = `<h1>Create principal</h1><form class="card" id="createForm">
    <label>Preset<select id="preset">${Object.keys(presets).map(key => `<option value="${key}">${key === 'scratch' ? 'Scratch curator' : key[0].toUpperCase() + key.slice(1)}</option>`).join('')}</select></label>
    <label>Short name<input id="name" placeholder="gates" required maxlength="63" pattern="[a-z0-9][a-z0-9\\-]{0,62}"></label>
    <div id="summary"></div>
    <details><summary>Advanced access</summary><label>Roles (comma separated)<input id="roles"></label><label>Read prefixes (comma separated)<input id="reads"></label><label>Write prefixes (comma separated)<input id="writes"></label></details>
    <button id="create">Create and show credential once</button></form>`;
  const values = id => $('#' + id).value.split(',').map(s => s.trim()).filter(Boolean);
  const summary = () => {
    $('#summary').innerHTML = `<div class="grid"><div><b>Read grants</b><br>${pills(values('reads'))}</div><div><b>Write grants</b><br>${pills(values('writes'))}</div></div>
      ${values('roles').includes('admin') ? '<p class="warn">Administrator: can manage all principals.</p>' : ''}${broadWarning(values('roles'), values('reads'))}`;
  };
  const apply = () => {
    const key = $('#preset').value;
    const [selected, reads, writes] = presets[key];
    const name = $('#name').value.trim();
    const scratch = key === 'scratch' && /^[a-z0-9-]+$/.test(name) ? ['/scratch/' + name + '/'] : [];
    $('#roles').value = selected.join(', ');
    $('#reads').value = [...scratch, ...reads].join(', ');
    $('#writes').value = [...scratch, ...writes].join(', ');
    summary();
  };
  $('#preset').onchange = apply;
  $('#name').oninput = () => { if ($('#preset').value === 'scratch') apply(); };
  for (const id of ['roles', 'reads', 'writes']) $('#' + id).oninput = summary;
  apply();
  $('#createForm').onsubmit = run(async () => {
    const data = await post('principals', { name: $('#name').value.trim(), roles: values('roles'), read_prefixes: values('reads'), write_prefixes: values('writes') });
    showSecret(data.principal.name, data.credential, { name: 'principals', principal: data.principal.name });
  });
}
async function activity() {
  const { events } = await api('activity');
  content.innerHTML = '<h1>Activity</h1>' + (events.map(e => `<div class="card"><b>${esc(e.action)}</b> · ${esc(e.target)}<div class="muted">${esc(e.actor)} · ${esc(e.created_at)}</div></div>`).join('') || '<p>No recorded activity.</p>');
}
function secretText() {
  const token = $('#secretValue').value;
  const config = $('#configValue').value;
  return token + (config ? '\n\n' + config : '');
}
function selectSecret() {
  const field = $('#secretValue');
  field.focus();
  field.select();
  field.setSelectionRange(0, field.value.length);
}
function legacyCopy(value) {
  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  field.setSelectionRange(0, field.value.length);
  let copied = false;
  try { copied = document.execCommand?.('copy') === true; } catch {}
  field.remove();
  return copied;
}
function showSecret(name, token, next) {
  returnTo = next;
  const cfg = { mcpServers: { memento: { url: location.origin + '/mcp', auth: 'bearer', bearerTokenKeychain: 'memento/diskstation/' + name, bearerTokenEnv: 'PICLAW_MCP_MEMENTO_TOKEN', lifecycle: 'lazy', directTools: false } } };
  $('#secretValue').value = token;
  const personal = name === human;
  $('#secretTitle').textContent = personal ? 'Save your human token' : 'Save this credential now';
  $('#secretHelp').textContent = personal
    ? 'Use this token in Editor, Proposals and Admin. Copy or download it, then confirm that you saved it. Closing the page cannot recover a lost token.'
    : "It cannot be shown again. Copy or download it, then confirm that you saved it.";
  $('#configField').hidden = personal;
  $('#configValue').value = personal ? '' : JSON.stringify(cfg, null, 2);
  $('#copy').textContent = personal ? 'Copy token' : 'Copy bundle';
  $('#copyResult').textContent = 'Save the credential before closing this window.';
  $('#savedSecret').checked = false;
  $('#closeSecret').disabled = true;
  $('#secret').showModal();
  selectSecret();
}
function clearSecret() {
  $('#secretValue').value = $('#configValue').value = $('#copyResult').textContent = '';
  $('#savedSecret').checked = false;
  $('#closeSecret').disabled = true;
}
$('#savedSecret').onchange = () => { $('#closeSecret').disabled = !$('#savedSecret').checked; };
$('#closeSecret').onclick = () => {
  if (!$('#savedSecret').checked) {
    $('#copyResult').textContent = 'Confirm that you saved the credential before closing.';
    return;
  }
  clearSecret();
  $('#secret').close();
};
$('#secret').addEventListener('cancel', event => {
  event.preventDefault();
  if ($('#secret').open) $('#copyResult').textContent = 'This credential is still available. Save it, confirm below, then close.';
});
$('#secret').addEventListener('close', () => {
  if ($('#secret').open) return;
  clearSecret();
  const next = returnTo;
  returnTo = null;
  if (session && next) run(async () => { changeView(next, true); await render(); })();
});
$('#copy').onclick = async () => {
  const value = secretText();
  try {
    if (!navigator.clipboard?.writeText) throw new Error('modern clipboard unavailable');
    await navigator.clipboard.writeText(value);
    if ($('#secret').open) $('#copyResult').textContent = 'Copied.';
  } catch {
    const copied = legacyCopy(value);
    selectSecret();
    if ($('#secret').open) $('#copyResult').textContent = copied
      ? 'Copied.'
      : 'Clipboard blocked. The token is selected: press Ctrl/Cmd+C, or use Download text.';
  }
};
$('#selectSecret').onclick = () => {
  selectSecret();
  $('#copyResult').textContent = 'Token selected. Press Ctrl/Cmd+C, or use Copy token again.';
};
$('#downloadSecret').onclick = () => {
  const blob = new Blob([secretText() + '\n'], { type: 'text/plain;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = $('#secretTitle').textContent.includes('human') ? 'memento-human-admin-token.txt' : 'memento-credential.txt';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
  $('#copyResult').textContent = 'Download started. Confirm the file before closing.';
};

window.addEventListener('beforeunload', event => {
  if ($('#secret').open && $('#secretValue').value) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function render(refresh = true) {
  const requested = view;
  if (refresh && requested.name !== 'activity') directory = await api('namespaces');
  if (requested !== view) return;
  for (const button of document.querySelectorAll('[data-view]')) {
    if (button.dataset.view === view.name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  await ({ principals: principalList, namespaces, create: createForm, activity })[view.name]();
}
function discardGrants() {
  return !$('#saveGrants:not(:disabled)') || confirm('Discard unsaved namespace grants?');
}
for (const button of document.querySelectorAll('[data-view]')) button.onclick = run(async () => {
  if (button.dataset.view === view.name || !discardGrants()) return;
  changeView({ name: button.dataset.view });
  await render();
});
$('#reload').onclick = run(() => render());
window.addEventListener('popstate', () => {
  if (!session) { view = stateFromURL(); return; }
  // Keep the current view if navigation would interrupt an operation or draft.
  if (busy || $('#policy').open || $('#secret').open || !discardGrants()) {
    changeView(view, true);
    return;
  }
  view = stateFromURL();
  run(() => render())();
});
window.addEventListener('beforeunload', event => {
  if ($('#saveGrants:not(:disabled)') || $('#policy').open || $('#secret').open) event.preventDefault();
});
