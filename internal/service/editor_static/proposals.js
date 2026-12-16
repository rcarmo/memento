// The queue shares the editor's authenticated request guard, not the graph's
// simulated identity. A failed operation retains its exact request for retry.
const names = { submitted: 'Awaiting review', draft: 'Changes requested', approved: 'Approved',
  needs_rebase: 'Needs rebase', conflicted: 'Conflicted', applied: 'Applied', rejected: 'Rejected', expired: 'Expired' };
const label = status => names[status] || status;
const short = revision => revision.slice(0, 10);
const date = value => new Date(value).toLocaleString();
const key = () => 'editor-' + Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');

// Only carry forward an entire, clean body-only patch. Never discard changes
// to metadata, other files or assets, or overwrite newer content with an old body.
function correctable(p) {
  const [change] = p.changes;
  return ['draft', 'rejected'].includes(p.status) && p.changes.length === 1 &&
    change.kind === 'patch' && typeof change.body === 'string' &&
    Object.entries(change).every(([name, value]) => value == null || ['kind', 'path', 'body'].includes(name));
}

export function createQueue({ $, run, button, element, highlight, message, openFile, related, selectionChanged, afterPublish }) {
  const queue = $('queue'), items = $('items'), detail = $('detail'), decisions = $('decisions');
  let cursor, selected, status = 'pending';

  const hasComment = () => !!decisions.querySelector('textarea')?.value.trim();
  const discardComment = () => !hasComment() || confirm('Discard your unsent review comment?');
  function resume(id) {
    if (!selected && !items.childElementCount) return false;
    if (id && id !== selected && discardComment()) return false;
    queue.hidden = false;
    selectionChanged(selected);
    return true;
  }

  function clearDetail() {
    if (selected && !queue.hidden) selectionChanged(null);
    selected = null;
    queue.classList.remove('inspecting');
    $('again').hidden = true;
    decisions.replaceChildren();
    detail.replaceChildren(element('p', 'Select a proposal to inspect the changes and review history.'));
    for (const row of items.children) row.removeAttribute('aria-current');
  }
  function reset() {
    queue.hidden = true;
    clearDetail(); items.replaceChildren();
    $('find').value = $('matches').textContent = '';
    status = 'pending'; cursor = null;
    $('scope').value = status;
    $('none').hidden = $('older').hidden = true;
  }
  function badge(status) {
    const chip = element('span', label(status));
    chip.className = 'badge';
    chip.dataset.status = status;
    return chip;
  }
  function filter() {
    let visible = 0;
    const query = $('find').value.toLowerCase();
    for (const row of items.children) {
      row.hidden = !`${row.dataset.id} ${row.textContent}`.toLowerCase().includes(query);
      if (!row.hidden) visible++;
    }
    $('none').hidden = visible > 0;
    $('matches').textContent = `${visible} of ${items.childElementCount} loaded${cursor ? ' · more available' : ''}`;
    if (!hasComment() && items.querySelector('button[aria-current][hidden]')) clearDetail();
  }
  async function list(call, next = null) {
    const scope = $('scope').value;
    let data;
    try { ({ data } = await call('history', { status: scope, cursor: next })); }
    catch (error) {
      if (error.name !== 'AbortError') $('scope').value = status;
      throw error;
    }
    if (!next) { clearDetail(); items.replaceChildren(); }
    status = scope;
    cursor = data.next_cursor;
    $('older').hidden = !cursor;
    for (const p of data.proposals) {
      const row = button('', call => discardComment() && inspect(call, p.proposal_id));
      row.dataset.id = p.proposal_id;
      row.append(badge(p.status), element('strong', p.intent + (p.intent_truncated ? '…' : '')),
        element('p', `${p.author_principal} · ${date(p.created_at)}`),
        element('code', p.changes.map(change => change.new_path ? `${change.path} → ${change.new_path}` : change.path).join(', ') + (p.changes_truncated ? '…' : '')));
      items.append(row);
    }
    filter();
  }
  async function showList(call, id) {
    await list(call);
    if (id) return inspect(call, id);
    if (matchMedia('(min-width: 721px)').matches) {
      const row = items.querySelector('button:not([hidden])');
      if (row) await inspect(call, row.dataset.id);
    }
  }
  async function open(call, id) {
    reset();
    queue.hidden = false;
    if (id) $('scope').value = 'all';
    await showList(call, id);
  }
  function more(title, value) {
    const block = element('details', '');
    block.append(element('summary', title), element('pre', JSON.stringify(value, null, 2)));
    detail.append(block);
  }
  function note(text) {
    const node = element('p', text);
    node.className = 'notice';
    detail.append(node);
  }
  async function inspect(call, id, receipt = '') {
    clearDetail();
    const { data } = await call('proposal', { proposal_id: id });
    const p = data.proposal;
    selected = id;
    selectionChanged(id);
    queue.classList.add('inspecting');
    $('again').hidden = false;
    for (const row of items.children) if (row.dataset.id === id) row.setAttribute('aria-current', 'true');
    detail.replaceChildren(badge(p.status), element('h1', p.intent));
    if (receipt) note(receipt);
    const byline = element('p', `${p.author_principal} · ${date(p.created_at)} · `);
    const link = element('a', p.proposal_id);
    link.href = '/editor/proposals#id=' + encodeURIComponent(p.proposal_id);
    link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = 'Open proposal in a new tab';
    byline.append(link);
    detail.append(byline,
      element('code', `Base ${short(p.base_revision)} · Current ${short(p.current_revision)}`));
    if (p.rationale) detail.append(element('p', p.rationale));
    if (p.reviewed_by) note(`${p.reviewed_by}: ${p.review_comment || label(p.status)}`);
    if (p.applied_revision) detail.append(element('p', `Published revision: ${p.applied_revision}`));
    const closed = ['applied', 'expired'].includes(p.status);
    const stale = p.current_revision !== p.base_revision;
    const conflicts = p.conflicts.filter(change => change.status !== 'clean');
    const archival = p.changes.some(change => change.kind === 'trash');
    if (!closed && conflicts.length) {
      note('Conflicting changes. Open the current file and submit a corrected proposal.');
      for (const conflict of conflicts) detail.append(element('p',
        `${conflict.conflicting_paths.join(', ')} ${conflict.reason || ''}`));
    } else if (!closed && stale) {
      note(archival ? 'Submit a fresh archival proposal with a current impact report.' :
        'The repository advanced. A clean rebase clears approval and requires a new review.');
    }
    if (!stale && !conflicts.length && data.can_propose && correctable(p)) {
      const draft = button('Edit as new draft', call => openFile(call, p.changes[0].path, p));
      draft.className = 'primary';
      detail.append(draft);
    } else if (p.status === 'draft' && !conflicts.length) {
      note('Submit corrections as a new proposal against the current files. The original stays in the history.');
    }
    detail.append(element('h2', `Changes (${p.changes.length})`));
    for (const change of p.changes) {
      const path = change.kind === 'rename' ? `${change.path} → ${change.new_path}` : change.path;
      const target = element('div', '');
      target.className = 'row';
      target.append(element('code', `${change.kind} · ${path}`));
      if (change.kind === 'patch' || change.kind === 'attach_asset_pack') {
        target.append(button('Related files', call => related(call, change.path)),
          button('Open file', call => openFile(call, change.path)));
      }
      detail.append(target);
    }
    if (p.archival_impact?.length) more('Archival impact', p.archival_impact);
    if (p.contradictions?.length) more('Contradictions', p.contradictions);
    const stored = element('details', '');
    stored.append(element('summary', 'Stored changes and asset manifests'));
    stored.ontoggle = () => {
      if (stored.open && stored.childElementCount === 1) stored.append(element('pre', JSON.stringify(p.changes, null, 2)));
    };
    detail.append(stored);
    detail.append(element('h2', 'Diff against the current files'),
      highlight(p.diff || 'No current difference.', 'diff'));
    const history = element('details', '');
    history.open = true;
    history.append(element('summary', `Review history (${p.history.length === p.history_limit ? 'last ' : ''}${p.history.length})`));
    for (const event of p.history) {
      history.append(element('p', `${date(event.created_at)} · ${event.actor} · ${event.action} → ${label(event.to_status)}`));
      const comment = JSON.parse(event.details_json || '{}')?.comment;
      if (comment) history.append(element('p', comment));
    }
    detail.append(history);
    detail.scrollTop = 0;
    if (!closed) controls(data, stale, conflicts.length > 0, archival);
  }
  function controls(data, stale, conflict, archival) {
    const p = data.proposal;
    const actions = element('div', '');
    actions.className = 'row';
    function action(text, method, decision = '', style = '') {
      const node = button(text, async call => {
        const payload = { proposal_id: p.proposal_id, version: data.version, idempotency_key: key() };
        if (decision) {
          payload.decision = decision;
          payload.comment = comment.value.trim();
          if (decision !== 'approve' && !payload.comment) throw new Error('Add a comment explaining your decision.');
        }
        if (!decision && comment.value.trim()) throw new Error('Only review decisions record a comment. Clear the comment first.');
        const prompt = method === 'apply' ? `Publish ${p.changes.length} change(s) to Git at ${short(p.current_revision)}?` :
          decision === 'approve' ? 'Approve without publishing? Applying is a separate step.' : `${text}?`;
        if (confirm(`${prompt}\n\n${p.intent}`)) await send(call, method, payload);
      });
      node.className = style;
      actions.append(node);
    }
    const comment = element('textarea', '');
    if (data.can_review) {
      comment.rows = 2; comment.maxLength = 4000;
      comment.setAttribute('aria-label', 'Review comment');
      comment.placeholder = 'Comment required to reject or request changes';
      decisions.append(comment);
      action('Request changes', 'review', 'request_changes');
      action('Reject', 'review', 'reject', 'danger');
      if (!stale && !conflict && p.diff && !p.diff.startsWith('Preview unavailable')) {
        if (p.status === 'approved') action('Apply to Git', 'apply', '', 'primary');
        else action('Approve', 'review', 'approve', 'primary');
      }
    }
    if (p.status === 'needs_rebase' && data.can_rebase && !conflict && !archival) action('Rebase for review', 'rebase', '', 'primary');
    if (actions.children.length) decisions.append(actions);
  }
  async function send(call, method, payload) {
    let result;
    try { result = await call(method, payload); }
    catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.status === 409 || error.status === 403) decisions.replaceChildren();
      if (!error.status || error.status >= 500) {
        decisions.replaceChildren(element('p', `Outcome unknown. Operation key: ${payload.idempotency_key}`),
          button('Retry same request', call => send(call, method, payload)));
      }
      throw error;
    }
    const receipt = `Operation ${result.operation_id} · ${method === 'apply' ? 'Published' : 'Recorded'}`;
    decisions.replaceChildren(element('p', receipt));
    if (method === 'apply') afterPublish();
    try {
      await list(call);
      await inspect(call, payload.proposal_id, receipt);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error(`${receipt}. Refresh failed: ${error.message}`);
    }
  }
  $('scope').onchange = run(call => {
    if (!discardComment()) { $('scope').value = status; return; }
    return showList(call);
  });
  $('refresh').onclick = run(call => discardComment() && showList(call));
  $('again').onclick = run(call => discardComment() && inspect(call, selected));
  $('find').oninput = filter;
  $('older').onclick = run(call => list(call, cursor));
  $('return').onclick = () => { if (discardComment()) clearDetail(); };
  return { open, reset, resume, hasComment, discardComment };
}
