import { request, browserSession } from './api.js';
import { FileTree } from './vendor/trees.js';
import { createSearch } from './search.js';
import { createQueue } from './proposals.js';

const $ = id => document.getElementById(id);
const main = document.querySelector('main');
const markdown = { name: 'markdown', highlightFormatting: true, strikethrough: true,
  taskLists: true, fencedCodeBlockHighlighting: true };
let cm;
new ResizeObserver(() => cm?.refresh()).observe($('source'));
let epoch = 0, pending = false, file, tree, reviewed, submitted, sessionRefresh;
const dirty = () => file && cm.getValue() !== file.body && cm.getValue() !== submitted;
const discard = () => !dirty() || confirm('Discard your unsubmitted changes?');
const search = createSearch({ $, run, button, element, highlight, openFile, markdown });
const queue = createQueue({ related: search.related, $, run, button, element, highlight, message, openFile,
  // Selecting a row changes the current entry, not the Back stack. A late
  // response must never rewrite a different section or a pending traversal.
  selectionChanged(id) {
    if (!proposalsPage() || routePending) return;
    const hash = id ? '#id=' + encodeURIComponent(id) : '';
    if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
  },
  afterPublish() {
    search.clear();
    if (!file) return;
    closePanel();
    file.stale = true;
    status();
  },
});

function message(text = '') {
  $('error').hidden = !text;
  $('error').textContent = text;
}
function showFiles(open) {
  $('browser').classList.toggle('open', open);
  $('browse').setAttribute('aria-expanded', String(open));
}
function closePanel() {
  $('reviewer').hidden = $('submit').hidden = true;
  $('panel').replaceChildren();
  reviewed = undefined;
}
function setLoginEnabled(enabled) {
  $('token').disabled = $('login').querySelector('button').disabled = !enabled;
}
function lock(logout = true) {
  clearInterval(sessionRefresh);
  sessionRefresh = undefined;
  epoch++;
  $('token').value = $('intent').value = $('filter').value = '';
  file = submitted = undefined;
  tree?.cleanUp(); tree = undefined;
  search.clear(); search.configure(false);
  main.inert = pending = false;
  main.hidden = $('lock').hidden = $('source').hidden = $('status').hidden = true;
  canPropose = false; routePending = false;
  for (const id of ['related', 'metadata', 'review', 'reload', 'audit', 'restricted']) $(id).hidden = true;
  $('login').hidden = $('empty').hidden = false;
  setLoginEnabled(!logout);
  $('title').textContent = 'Select a Markdown file';
  $('path').value = '/';
  for (const id of ['identity', 'files', 'filepath', 'state', 'revision', 'count']) $(id).replaceChildren();
  queue.reset(); closePanel(); showFiles(false); message();
  $('revision').removeAttribute('title');
  $('heading').textContent = $('position').textContent = '';
  $('correction').hidden = true; $('correction').replaceChildren();
  // A hidden CodeMirror skips drawing; swapDoc alone leaves old lines in
  // the DOM. Remove its rendered text, hidden input and undo state as well.
  if (cm) {
    cm.swapDoc(new CodeMirror.Doc('', markdown));
    $('source').replaceChildren();
    cm = undefined;
  }
  if (logout) {
    const locked = epoch;
    browserSession('DELETE').catch(() => {
      if (locked === epoch) message('Could not end the browser session. Retry before leaving.');
    }).finally(() => { if (locked === epoch) setLoginEnabled(true); });
  }
}
// One in-flight action per tab. Lock remains available and invalidates replies,
// including failures, so they cannot display data in the next session.
function run(fn) {
  return async event => {
    event?.preventDefault();
    if (pending) return;
    const session = epoch;
    main.inert = pending = true;
    setLoginEnabled(false);
    message();
    try {
      await fn(async (action, data) => {
        if (session !== epoch) throw new DOMException('Session changed', 'AbortError');
        let result;
        try { result = await request(action, data || {}); }
        catch (error) {
          if (session !== epoch) throw new DOMException('Session changed', 'AbortError');
          throw error;
        }
        if (session !== epoch) throw new DOMException('Session changed', 'AbortError');
        return result;
      });
    } catch (error) {
      if (session !== epoch) return;
      if (error.status === 401) lock(false);
      message(error.message);
    } finally {
      if (session === epoch) {
        main.inert = pending = false;
        setLoginEnabled(true);
        if (routePending) restoreSection();
      }
    }
  };
}
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function button(text, fn) {
  const node = element('button', text);
  node.onclick = run(fn);
  return node;
}
function panel(title) {
  closePanel(); showFiles(false);
  $('reviewer').hidden = false;
  $('heading').textContent = title;
  $('panel').scrollTop = 0;
  return $('panel');
}
function highlight(source, mode) {
  const pre = element('pre', '');
  CodeMirror.runMode(source, mode, pre);
  return pre;
}
function status() {
  if (!file) return;
  const changed = dirty();
  $('state').textContent = file.stale ? 'Repository changed · reload before proposing' : !file.editable ? 'Read only' : changed ? 'Unsubmitted changes' :
    submitted !== undefined && cm.getValue() === submitted ? 'Proposed · not applied' : 'Markdown';
  $('state').classList.toggle('dirty', !!changed);
  $('review').disabled = file.stale || !changed;
}
function createEditor() {
  cm = CodeMirror($('source'), {
    mode: markdown, theme: 'memento', lineNumbers: true, lineWrapping: true,
    readOnly: true, tabSize: 4, indentUnit: 2, screenReaderLabel: 'Markdown body',
    extraKeys: { Enter: 'newlineAndIndentContinueMarkdownList', Tab: false, 'Shift-Tab': false },
  });
  cm.on('change', () => {
    if (reviewed !== undefined) closePanel();
    status();
  });
  cm.on('cursorActivity', () => {
    const { line, ch } = cm.getCursor();
    $('position').textContent = `Ln ${line + 1}, Col ${ch + 1}`;
  });
}
function selectFile() {
  const path = file?.path.slice(1);
  for (const previous of tree.getSelectedPaths()) {
    if (previous !== path) tree.getItem(previous)?.deselect();
  }
  const item = path && tree.getItem(path);
  if (!item) return;
  item.select();
  if (!tree.isSearchOpen()) tree.scrollToPath(path, { focus: false });
}
async function openFile(call, path, correction) {
  const fromQueue = !queueElement.hidden;
  if (!discard()) return false;
  const { data, repo_revision } = await call('read', { path });
  if (correction && (!data.editable || repo_revision !== correction.current_revision)) {
    throw new Error('Access or the repository changed. Refresh the proposal before correcting it.');
  }
  search.close(); closePanel(); showFiles(false);
  file = { ...data, base_revision: repo_revision };
  submitted = undefined;
  $('intent').value = correction ? `Corrects ${correction.proposal_id}: ` : '';
  $('correction').hidden = !correction;
  $('correction').textContent = correction ? `New draft from ${correction.proposal_id} · ${correction.review_comment || 'Review changes before submitting a new proposal.'}` : '';
  $('empty').hidden = true;
  $('related').hidden = $('source').hidden = $('status').hidden = $('metadata').hidden = $('reload').hidden = false;
  $('title').textContent = data.title;
  $('filepath').textContent = data.path;
  $('revision').textContent = repo_revision.slice(0, 10);
  $('revision').title = repo_revision;
  $('review').hidden = !file.editable;
  $('audit').hidden = !file.auditable;
  if (!cm) createEditor();
  cm.swapDoc(new CodeMirror.Doc(data.body, markdown));
  cm.setOption('readOnly', !file.editable);
  if (correction) cm.setValue(correction.changes[0].body);
  if (fromQueue && !routePending) pushSection('/editor');
  if (!proposalsPage() && location.hash && new URLSearchParams(location.hash.slice(1)).get('path') !== path) {
    history.replaceState(null, '', '/editor');
  }
  queueElement.hidden = true;
  cm.refresh(); selectFile(); status();
  return true;
}
async function list(call, path) {
  const { data } = await call('tree', { path });
  tree?.cleanUp();
  $('files').replaceChildren();
  $('identity').textContent = data.principal;
  canPropose = data.proposer;
  search.configure(data.semantic);
  $('path').value = path;
  $('filter').value = '';
  $('count').textContent = data.paths.length;
  $('files').hidden = !data.paths.length;
  $('noFiles').hidden = data.paths.length > 0;
  tree = new FileTree({
    paths: data.paths.map(path => path.slice(1)), initialExpansion: 'open', itemHeight: 31, stickyFolders: true,
    onSearchChange(value) {
      if (!value) $('filter').value = '';
      const matches = value ? tree.getSearchMatchingPaths().length : data.paths.length;
      $('noFiles').hidden = matches > 0;
      $('files').hidden = !matches;
    },
    onSelectionChange(paths) {
      if (paths.length !== 1 || !paths[0].endsWith('.md') || '/' + paths[0] === file?.path) return;
      const model = tree;
      run(async call => {
        try { await openFile(call, '/' + paths[0]); }
        finally { if (tree === model && '/' + paths[0] !== file?.path) selectFile(); }
      })();
    },
  });
  tree.render({ containerWrapper: $('files') });
  selectFile();
}
// These two sections share one tab-local session. The URL records the section,
// never the credential, review comment, Markdown text or operation key.
const bar = document.querySelector('.memento-nav');
const queueElement = $('queue');
const proposalsPage = () => location.pathname === '/editor/proposals';
let canPropose = false, routePending = false;
function markSection() {
  const proposals = proposalsPage();
  const active = proposals ? 'proposals' : 'editor';
  for (const link of bar.querySelectorAll('a')) {
    if (link.dataset.section === active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = proposals ? 'Memento · Proposals' : 'Memento · Markdown editor';
  $('area').textContent = proposals ? 'PROPOSALS' : 'MARKDOWN EDITOR';
  $('welcome').textContent = proposals ? 'Review proposals' : 'Open your files';
  $('login').querySelector('button').textContent = proposals ? 'Open proposals' : 'Open editor';
}
function pushSection(url) {
  history.pushState(null, '', url);
  markSection();
}
async function showSection(call, initial = false) {
  search.close();
  const fragment = new URLSearchParams(location.hash.slice(1));
  $('restricted').hidden = true;
  if (proposalsPage()) {
    if (!canPropose) {
      $('restricted').hidden = false;
      return;
    }
    const id = fragment.get('id');
    if (!initial && queue.resume(id)) return;
    return queue.open(call, id);
  }
  queueElement.hidden = true;
  if (file) {
    if (fragment.has('path') && fragment.get('path') !== file.path) history.replaceState(null, '', '/editor');
    cm.refresh();
    return;
  }
  const path = fragment.get('path');
  if (path) await openFile(call, path);
  else showFiles(true);
}
function restoreSection() {
  markSection();
  routePending = pending;
  if (!pending && !main.hidden) run(showSection)();
  else if (!pending) message();
}
window.addEventListener('popstate', restoreSection);
bar.addEventListener('click', event => {
  const link = event.target.closest('a[data-section]');
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!['editor', 'proposals'].includes(link.dataset.section)) return;
  event.preventDefault();
  if (link.hasAttribute('aria-current')) return;
  history.pushState(null, '', link.pathname);
  restoreSection();
});
markSection();
async function openSession(call, credential) {
  $('token').value = '';
  if (credential === undefined) {
    try { await browserSession(); } catch (error) {
      if (error.status !== 401) throw error;
      try { await browserSession('POST'); } catch (proxyError) {
        if (proxyError.status === 401) return;
        throw proxyError;
      }
    }
  } else await browserSession('POST', credential);
  await list(call, '/');
  $('login').hidden = true;
  main.hidden = $('lock').hidden = false;
  await showSection(call, true);
  clearInterval(sessionRefresh);
  const owner = epoch;
  sessionRefresh = setInterval(() => browserSession().catch(error => {
    if (owner === epoch && error.status === 401) lock(false);
  }), 60_000);
}
$('login').onsubmit = run(call => openSession(call, $('token').value.trim()));
const resume = () => run(call => openSession(call))();
void resume();
window.addEventListener('pageshow', event => { if (event.persisted) void resume(); });
$('filter').oninput = () => tree.setSearch($('filter').value || null);
$('related').onclick = run(call => search.related(call, file.path));
$('location').onsubmit = run(call => {
  const path = $('path').value;
  return path.endsWith('.md') ? openFile(call, path) : list(call, path);
});
$('reload').onclick = run(call => openFile(call, file.path));
$('browse').onclick = () => { closePanel(); showFiles(true); };
$('dismiss').onclick = () => showFiles(false);
$('lock').onclick = () => { if (discard() && queue.discardComment()) lock(); };
$('close').onclick = closePanel;
$('metadata').onclick = () => panel('YAML frontmatter').append(
  element('p', 'Read only · canonical metadata for the saved file.'), highlight(file.yaml, 'yaml'));
const target = () => ({ path: file.path, base_revision: file.base_revision });
async function audit(call, cursor) {
  const { data } = await call('audit', { ...target(), cursor });
  const view = panel('Saved file audit');
  view.append(element('p', `Revision ${file.base_revision.slice(0, 10)} · excludes draft edits.`));
  for (const issue of data.issues) view.append(element('h2', issue.code), element('p', issue.message));
  if (!data.issues.length) view.append(element('p', 'No repository issues found in your writable scope.'));
  const graph = data.graph_diagnostics;
  if (!graph.available) view.append(element('p', `Graph checks unavailable: ${graph.reason.replaceAll('_', ' ')}.`));
  for (const item of graph.diagnostics) view.append(element('h2', item.rule), element('p', item.message));
  if (graph.next_cursor) view.append(button('More findings', call => audit(call, graph.next_cursor)));
}
$('audit').onclick = run(call => audit(call));
function submittedProposal(item) {
  const view = panel('Proposal submitted');
  view.append(element('p', 'Awaiting curator review. The saved file has not changed.'),
    element('h2', item.intent), element('p', item.proposal_id),
    element('p', `${item.author_principal} · ${item.status}`),
    button('Open proposal', call => {
      if (!queue.discardComment()) return;
      pushSection('/editor/proposals#id=' + encodeURIComponent(item.proposal_id));
      return queue.open(call, item.proposal_id);
    }),
    highlight(item.diff, 'diff'));
}
$('review').onclick = run(async call => {
  const body = cm.getValue();
  const { data } = await call('diff', { ...target(), body });
  panel('Review changes').append(element('p', 'Saved file → proposed Markdown'), highlight(data.diff, 'diff'));
  reviewed = body;
  $('submit').hidden = false;
});
$('submit').onsubmit = run(async call => {
  if (reviewed === undefined || reviewed !== cm.getValue()) throw new Error('Review the current diff first.');
  if (!queue.discardComment()) return;
  const body = reviewed;
  try {
    const { data } = await call('propose', { ...target(), body, intent: $('intent').value });
    queue.reset();
    submitted = body;
    $('correction').hidden = true; $('correction').replaceChildren();
    $('intent').value = '';
    submittedProposal(data.proposal); status();
  } catch (error) {
    if (error.name !== 'AbortError' && (!error.status || error.status >= 500)) {
      closePanel();
      throw new Error('Submission not confirmed. Check Proposals before retrying.');
    }
    throw error;
  }
});
window.addEventListener('beforeunload', event => {
  if (dirty() || queue.hasComment()) { event.preventDefault(); event.returnValue = true; }
});
window.addEventListener('pagehide', () => lock(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !pending) {
    if (search.escape()) return;
    if (proposalsPage()) {
      if (queueElement.classList.contains('inspecting')) $('return').click();
    } else { closePanel(); showFiles(false); }
  }
});
