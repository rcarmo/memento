import assert from 'node:assert/strict';

// Exercise the real Go route and locally embedded highlighters, not a mock API.
export async function auditEditor(page, base) {
  const login = async (token, selector = '#source', tab = page) => {
    if (!(await tab.locator('#token').isVisible())) {
      await tab.locator('#lock').click();
      await tab.locator('#token').waitFor({state:'visible'});
    }
    await tab.locator('#token').fill(token);
    await tab.locator('#login button').click();
    await tab.locator(selector).waitFor();
    assert.equal(await tab.locator('#token').inputValue(), '');
  };
  const clickDecision = async (tab, name, comment) => {
    await tab.getByLabel('Review comment').fill(comment);
    tab.once('dialog', dialog => dialog.accept());
    await tab.getByRole('button', { name, exact: true }).click();
  };
  const status = (name, tab = page) => tab.locator(`#detail .badge[data-status=${name}]`).waitFor();
  const text = () => page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getValue());
  const link = () => page.locator('#detail a').getAttribute('href');
  const origins = new Set();
  page.on('request', request => origins.add(new URL(request.url()).origin));
  await page.goto(base + '/editor#path=%2Fprojects%2Fnode-003.md');
  await login('ui-reader-token');
  assert.equal(await page.textContent('#count'), '40');
  assert.equal(await page.locator('#review').isVisible(), false);
  assert.equal(await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getOption('readOnly')), true);
  await page.locator('#lock').click();
  await login('ui-admin-token');
  assert.equal(await page.textContent('#count'), '120');
  await page.locator('#files [aria-selected=true][data-item-path="projects/node-003.md"]').waitFor();
  await page.locator('#metadata').click();
  await page.locator('#panel .cm-atom').first().waitFor();
  await page.locator('#close').click();
  await page.locator('#audit').click();
  await page.locator('#panel').filter({ hasText: 'excludes draft edits' }).waitFor();
  await page.locator('#close').click();
  await page.locator('#lock').click();
  await login('ui-writer-token');
  await page.locator('.CodeMirror-lines').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('\n# Editor test\n\n**bold** and [link](/projects/node-000.md)\n\n```go\nfunc hello() {}\n```\n\n<img src=x onerror=alert(1)>');
  for (const token of ['header', 'strong', 'link', 'keyword']) {
    await page.locator(`#source .cm-${token}`).first().waitFor();
  }
  await page.locator('#review').click();
  await page.locator('#panel .cm-positive').filter({ hasText: 'Editor test' }).waitFor();
  assert.equal(await page.locator('img').count(), 0);
  await page.locator('#intent').fill('Test Markdown edits');
  const draft = await text();
  const related = page.waitForRequest(r => r.url().endsWith('/editor/api/search'));
  await page.click('#related');
  assert.deepEqual((await related).postDataJSON(), { mode: 'semantic', query: 'Node 003 audit group3' });
  await page.locator('#hits button').first().click();
  await page.locator('#saved').filter({ hasText:'WAL' }).waitFor();
  assert.equal(await page.isVisible('#submit'), true);
  page.once('dialog', dialog => dialog.dismiss());
  await page.click('#editHit');
  await page.click('#endSearch');
  assert.equal(await text(), draft);
  assert.equal(await page.inputValue('#intent'), 'Test Markdown edits');
  await page.locator('[data-section=proposals]').click();
  await page.locator('#queue').waitFor();
  await page.goBack();
  await page.locator('#submit button').waitFor();
  assert.equal(await text(), draft);
  assert.equal(await page.locator('#intent').inputValue(), 'Test Markdown edits');
  await page.goForward();
  await page.locator('#queue').waitFor();
  await page.locator('[data-section=editor]').click();
  assert.equal(await text(), draft);
  await page.locator('#submit button').click();
  await page.locator('#heading').filter({ hasText: 'Proposal submitted' }).waitFor();
  assert.match(await page.locator('#panel').innerText(), /projects-writer · submitted/);
  await page.getByRole('button', { name: 'Open proposal' }).click();
  await status('submitted');
  await page.locator('#detail .cm-positive').filter({ hasText: 'Editor test' }).waitFor();
  assert.equal(await page.locator('#decisions button').count(), 0);
  const original = await link();
  assert.match(original, /^\/editor\/proposals#id=.+/);
  await page.locator('[data-section=editor]').click();
  await page.locator('#reload').click();
  await page.waitForFunction(() => !document.querySelector('.CodeMirror').CodeMirror.getValue().includes('Editor test'));
  await page.goto(base + original);
  await login('ui-reader-token', '#restricted');
  assert.match(await page.locator('#restricted').innerText(), /proposer role/);
  assert.equal(await page.locator('#queue').isVisible(), false);
  await page.locator('[data-section=editor]').click();
  await page.locator('#files [role=treeitem]').first().waitFor();
  await page.goBack();
  await page.locator('#restricted').waitFor();
  assert.doesNotMatch(await page.locator('body').textContent(), /Test Markdown edits/);
  await page.locator('#lock').click();
  await login('ui-admin-token', '#detail .badge');
  assert.equal(await link(), original);
  await page.getByLabel('Review comment').fill('Unsent review');
  await page.locator('[data-section=editor]').click();
  await page.goBack();
  await page.locator('#decisions textarea').waitFor();
  assert.equal(await page.getByLabel('Review comment').inputValue(), 'Unsent review');
  await page.getByLabel('Review comment').fill('');
  await page.locator('#scope').selectOption('submitted');
  // The list and the automatic first selection both finish before typing.
  const search = page.locator('main:not([inert]) #find');
  await search.fill('no-such-file');
  await page.locator('#none').waitFor();
  assert.equal(page.url(), base + '/editor/proposals');
  await search.fill('node-003');
  await page.locator('#items button').filter({ hasText: 'Test Markdown edits' }).click();
  await status('submitted');
  assert.equal(await search.inputValue(), 'node-003');
  await page.locator('#items button[aria-current]').filter({ hasText: 'Test Markdown edits' }).waitFor();
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await page.locator('#error').filter({ hasText: 'Add a comment' }).waitFor();

  // A second tab changes the record while the first is displaying its old version.
  const otherContext = await page.context().browser().newContext({viewport:{width:1440,height:1000},acceptDownloads:true,locale:'en-GB',timezoneId:'UTC',colorScheme:'dark'});
  const other = await otherContext.newPage();
  try {
    await other.goto(base + original);
    await login('ui-admin-token', '#detail .badge', other);
    await clickDecision(other, 'Request changes', 'Add a citation');
    await status('draft', other);
    const stale = page.waitForResponse(r => r.url().endsWith('/editor/api/review'));
    await clickDecision(page, 'Approve', 'Obsolete decision');
    assert.equal((await stale).status(), 409);
    await page.locator('#error').filter({ hasText: 'Refresh' }).waitFor();
    assert.equal(await page.locator('#decisions button').count(), 0);
    await page.locator('#again').click();
    await status('draft');
    assert.match(await page.locator('#detail').innerText(), /Add a citation/);
    // A Lock must finish its server-side DELETE before accepting new input.
    // Hold that response so this re-login tests the ordering on fast runners too.
    let releaseLogout, logoutArrived;
    const logoutHeld = new Promise(resolve => { releaseLogout = resolve; });
    const logoutSent = new Promise(resolve => { logoutArrived = resolve; });
    await other.route('**/auth/session', async route => {
      if (route.request().method() !== 'DELETE') return route.continue();
      logoutArrived();
      await logoutHeld;
      await route.continue();
    });
    try {
      await other.locator('#lock').click();
      await logoutSent;
      assert.equal(await other.locator('#token').isDisabled(), true);
      assert.equal(await other.locator('#login button').isDisabled(), true);
    } finally { releaseLogout(); }
    await login('ui-writer-token', '#detail .badge', other);
    await other.getByRole('button', { name: 'Edit as new draft' }).click();
    await other.locator('#correction').filter({ hasText: 'Add a citation' }).waitFor();
    await other.locator('.CodeMirror-lines').click();
    await other.keyboard.press('Control+End');
    await other.keyboard.insertText('\n\nSource: [reference](/projects/node-006.md)');
    await other.locator('#review').click();
    await other.locator('#panel .cm-positive').filter({ hasText: 'Editor test' }).waitFor();
    await other.locator('#panel .cm-positive').filter({ hasText: 'Source:' }).waitFor();
    const prefix = await other.locator('#intent').inputValue();
    assert.equal(prefix, 'Corrects ' + decodeURIComponent(original.split('=')[1]) + ': ');
    await other.locator('#intent').fill(prefix + 'Added citation');
    await other.locator('#submit button').click();
    await other.getByRole('button', { name: 'Open proposal' }).click();
    await status('submitted', other);
    assert.notEqual(await other.locator('#detail a').getAttribute('href'), original);
    assert.equal(await other.locator('#decisions button').count(), 0);
  } finally { await otherContext.close(); }
  await clickDecision(page, 'Reject', 'Replaced by the corrected proposal');
  await status('rejected');
  assert.equal(await link(), original);
  await page.locator('#items button').filter({ hasText: 'Added citation' }).click();
  await status('submitted');
  // The original deep link no longer describes the selected row. Back from
  // Editor must restore the correction and its comment without a new fetch.
  const correction = await link();
  assert.notEqual(correction, original);
  assert.equal(page.url(), base + correction);
  const comment = 'Unsent review of the correction';
  await page.getByLabel('Review comment').fill(comment);
  await page.getByRole('button', { name: 'Related files', exact: true }).click();
  await page.locator('#hits button').first().click();
  await page.locator('#saved').filter({ hasText:'Confidential' }).waitFor();
  assert.equal(await page.isVisible('#detail'), true);
  await page.click('#endSearch');
  assert.equal(await link(), correction);
  assert.equal(await page.inputValue('#find'), 'node-003');
  assert.equal(await page.getByLabel('Review comment').inputValue(), comment);
  await page.locator('[data-section=editor]').click();
  await page.locator('#browser').waitFor();
  await page.goBack();
  await status('submitted');
  assert.equal(page.url(), base + correction);
  assert.equal(await link(), correction);
  assert.equal(await page.getByLabel('Review comment').inputValue(), comment);
  assert.equal(await page.locator('#find').inputValue(), 'node-003');
  assert.equal(await page.getByText('Apply to Git').count(), 0);
  await clickDecision(page, 'Approve', 'Reviewed the source');
  await status('approved');
  const saved = () => page.evaluate(async () => {
    const response = await fetch('/editor/api/read', {method:'POST', headers:{Authorization:'Bearer ui-admin-token', 'Content-Type':'application/json'},body:JSON.stringify({path:'/projects/node-003.md'})});
    return (await response.json()).data.body;
  });
  assert.doesNotMatch(await saved(), /Editor test/);
  // Lose the response after the real service commits. The retry must not publish twice.
  const attempts = [];
  await page.route('**/editor/api/apply', async route => {
    attempts.push(route.request().postDataJSON().idempotency_key);
    if (attempts.length === 1) {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    } else await route.continue();
  });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'Apply to Git'}).click();
  await page.getByRole('button', {name:'Retry same request'}).click();
  await page.locator('#detail .badge[data-status=applied]').waitFor();
  assert.ok(attempts[0] && attempts.length === 2 && attempts[0] === attempts[1]);
  assert.match(await saved(), /Editor test[\s\S]*Source: \[reference\]/);
  assert.equal(await page.locator('#decisions button').count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#return').click();
  assert.equal(page.url(), base + '/editor/proposals');
  await page.locator('#scope').selectOption('applied');
  await page.locator('#items [data-status=applied]').first().click();
  await page.locator('#detail .badge[data-status=applied]').waitFor();
  await page.getByRole('button', { name: 'Open file' }).click();
  await page.locator('#source').waitFor();
  assert.match(await text(), /Added citation|Source: /);

  await page.locator('#browse').click();
  await page.locator('#dismiss').click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('[data-section=proposals]').click();
  await page.locator('#return').click();
  await page.locator('#scope').selectOption('rejected');
  await page.locator('#items [data-status=rejected]').first().click();
  await status('rejected');
  assert.equal(await link(), original);
  assert.equal(await page.getByText('Edit as new draft').count(), 0);
  assert.equal(await page.locator('#decisions .primary').count(), 0);
  // Hold a real, authorised response until a different user has signed in.
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; });
  const fetched = new Promise(resolve => { arrived = resolve; });
  await page.route('**/editor/api/proposal', async route => {
    const response = await route.fetch();
    arrived(response.status());
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  const returned = page.waitForResponse(r => r.url().endsWith('/editor/api/proposal'));
  await page.locator('#again').click();
  assert.equal(await fetched, 200);
  await page.locator('#lock').click();
  assert.equal(await page.locator('#source *').count(), 0);
  assert.equal(await page.locator('#intent').inputValue(), '');
  assert.doesNotMatch(await page.locator('body').textContent(), /Editor test|Add a citation|Obsolete decision/);
  await login('ui-reader-token', '#restricted');
  release();
  await (await returned).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#queue').isVisible(), false);
  assert.equal(await page.locator('#detail .badge, #items button, #decisions button').count(), 0);
  assert.doesNotMatch(await page.locator('body').textContent(), /Editor test|Add a citation|Obsolete decision/);
  assert.match(await page.locator('#restricted').innerText(), /proposer role/);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.deepEqual([...origins], [base]);
}
