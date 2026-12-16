// Search and preview are independent of both CodeMirror and the proposal
// queue. Only the explicit Open action can replace a draft, via openFile.
export function createSearch({ $, run, button, element, highlight, openFile, markdown }) {
  const query = $('query'), hits = $('hits'), report = $('searchReport'), panel = $('lookup');
  const mode = $('searchForm').elements.mode;
  let cursor, source, preview, opener;

  function configure(semantic) {
    $('modelOff').hidden = semantic;
    $('semantic').disabled = !semantic;
    if (!semantic) mode.value = 'lexical';
  }
  function back() {
    $('peek').hidden = true;
    $('searchList').hidden = false;
    $('saved').replaceChildren();
    preview = undefined;
  }
  function resetResults() {
    back();
    hits.replaceChildren();
    report.textContent = 'Search all readable files, not just the current folder.';
    $('nextHits').hidden = true;
    cursor = source = undefined;
  }
  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    back();
    opener?.focus({ preventScroll: true });
    opener = undefined;
  }
  function clear() {
    close(); resetResults();
    query.value = '';
    mode.value = 'lexical';
  }
  function open(event) {
    opener = event.currentTarget;
    panel.hidden = false;
    query.focus(); query.select();
  }
  function escape() {
    if (panel.hidden) return false;
    if (preview) { back(); query.focus(); } else close();
    return true;
  }
  async function inspect(call, path) {
    const { data, repo_revision } = await call('read', { path });
    preview = path;
    const saved = $('saved');
    saved.replaceChildren(element('small', 'SAVED COPY · ' + repo_revision.slice(0, 10)),
      element('h1', data.title), element('code', path));
    const meta = element('details', '');
    meta.append(element('summary', 'YAML'), highlight(data.yaml, 'yaml'));
    saved.append(meta, highlight(data.body, markdown));
    $('searchList').hidden = true;
    $('peek').hidden = false;
    saved.scrollTop = 0;
  }
  async function find(call) {
    report.textContent = 'Searching…';
    const payload = { query: query.value.trim(), mode: mode.value, cursor };
    let data;
    try { ({ data } = await call('search', payload)); }
    catch (error) {
      if (error.name !== 'AbortError') resetResults();
      throw error;
    }
    cursor = data.next_cursor;
    for (const hit of data.results) {
      if (hit.path === source) continue;
      const row = button('', call => inspect(call, hit.path));
      row.append(element('strong', hit.title), element('code', hit.path), element('span', hit.snippet));
      if (payload.mode === 'semantic') row.append(element('small', 'Similarity ' + hit.score.toFixed(3)));
      hits.append(row);
    }
    $('nextHits').hidden = !cursor;
    const n = hits.childElementCount;
    const count = n || cursor ? `${n} result${n === 1 ? '' : 's'}${cursor ? ' · more available' : ''}` :
      payload.mode === 'semantic' ? 'No other indexed files. Try full text while embeddings are being prepared.' : 'No matches. Try different words.';
    report.textContent = source ? `Related to ${source} · ${count}` : count;
  }
  async function related(call, path) {
    // Use current, readable saved metadata, never a draft, diff or review comment.
    const { data } = await call('read', { path });
    resetResults();
    source = path;
    panel.hidden = false;
    mode.value = $('semantic').disabled ? 'lexical' : 'semantic';
    query.value = Array.from([data.title, ...(data.tags || []), data.description].filter(Boolean).join(' ')).slice(0, 512).join('');
    await find(call);
  }
  for (const id of ['searchFiles', 'reviewSearch', 'queueSearch', 'detailSearch']) $(id).onclick = open;
  $('searchForm').onsubmit = run(call => { resetResults(); return find(call); });
  $('searchForm').oninput = resetResults;
  $('endSearch').onclick = close;
  $('nextHits').onclick = run(find);
  $('backHits').onclick = back;
  $('editHit').onclick = run(call => openFile(call, preview));
  clear();
  return { configure, clear, close, escape, related };
}
