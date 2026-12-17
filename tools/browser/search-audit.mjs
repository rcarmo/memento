import assert from 'node:assert/strict';
import { signIn } from './sign-in.mjs';

// Exercise the real scoped index. The test encoder ranks one permitted and
// one protected document equally for 'recovery'; only administrators see both.
export async function auditSearch(page, base) {
  const origins = new Set();
  page.on('request', request => origins.add(new URL(request.url()).origin));
  const login = async (role, n) => {
    await signIn(page, `ui-${role}-token`);
    await page.locator('#files file-tree-container').waitFor();
    assert.equal(await page.textContent('#count'), String(n));
  };
  const query = async (text, mode = 'lexical') => {
    await page.check(`#searchForm [value=${mode}]`);
    await page.fill('#query', text);
    const reply = page.waitForResponse(r => r.url().endsWith('/editor/api/search'));
    await page.click('#searchForm button');
    const response = await reply;
    assert.equal(response.status(), 200);
    await page.locator('main:not([inert]) #searchList').waitFor();
    return (await response.json()).data;
  };
  const hits = page.locator('#hits button');
  const file = path => page.locator(`#files [role=treeitem][data-item-path="${path}"]`).first();
  await page.goto(base + '/editor');
  await login('reader', 40);
  await file('projects/').click();
  await file('projects/node-003.md').waitFor({ state: 'hidden' });
  await file('projects/').click();
  await file('projects/node-003.md').waitFor();
  await page.fill('#filter', 'private');
  await page.locator('#noFiles').waitFor();
  await page.fill('#filter', 'node-117');
  await file('projects/node-117.md').click();
  await page.locator('#title').filter({ hasText: '117' }).waitFor();
  await page.click('#searchFiles');
  assert.equal((await query('Confidential')).results.length, 0);
  assert.match(await page.innerText('#searchReport'), /No matches/);
  const wal = await query('WAL');
  assert.deepEqual(wal.results.map(x => x.path), ['/projects/node-117.md']);
  assert.match(await hits.first().innerText(), /Restore transactions/);
  assert.equal((await query('recovery')).results.length, 0);
  const semantic = await query('recovery', 'semantic');
  assert.equal(semantic.results.length, 20);
  assert.equal(semantic.results[0].path, '/projects/node-117.md');
  assert.ok(semantic.results.every(hit => hit.path.startsWith('/projects/')));
  await page.click('#nextHits');
  await hits.nth(39).waitFor({ state: 'attached' });
  assert.equal(await page.isVisible('#nextHits'), false);
  assert.equal(new Set(await page.locator('#hits code').allTextContents()).size, 40);
  assert.doesNotMatch(await page.innerText('#hits'), /private|skills|Confidential|trash/);
  await hits.first().click();
  await page.locator('#saved').filter({ hasText: 'WAL' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#searchList').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#browser').waitFor();
  assert.equal(await page.inputValue('#filter'), 'node-117');
  await page.click('#lock');
  assert.equal(await page.locator('#files *, #saved *, #hits *').count(), 0);
  assert.equal(await page.inputValue('#query'), '');
  await login('admin', 120);
  await page.fill('#filter', 'node-118'); // Last inventory page, virtualised.
  await file('skills/node-118.md').click();
  await page.locator('#title').filter({ hasText: '118' }).waitFor();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.click('#browse');
  await page.click('#searchFiles');
  assert.equal((await query('recovery', 'semantic')).results[0].path, '/private/node-002.md');
  await hits.first().click();
  await page.locator('#saved').filter({ hasText: 'Confidential' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('#backHits');
  // Model-off capability without a second service. The real 503 response is
  // covered by TestEditorSearch. Full-text reads still go through SQLite.
  await page.route('**/editor/api/tree', async route => {
    const response = await route.fetch(), json = await response.json();
    json.data.semantic = false;
    await route.fulfill({ response, json });
  });
  let release, arrived, completed;
  const delivered = new Promise(resolve => { completed = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const fetched = new Promise(resolve => { arrived = resolve; });
  await page.route('**/editor/api/search', async route => {
    const response = await route.fetch();
    arrived((await response.json()).data.results[0].path);
    await gate;
    await route.fulfill({ response }).catch(() => {}); // The prior document may have been discarded.
    completed();
  });
  await page.check('#searchForm [value=lexical]');
  await page.fill('#query', 'Confidential');
  await page.click('#searchForm button');
  assert.equal(await fetched, '/private/node-002.md');
  await page.click('#lock');
  await login('reader', 40);
  release(); await delivered;
  await page.unroute('**/editor/api/search');
  await page.unroute('**/editor/api/tree');
  await page.click('#searchFiles');
  await page.locator('#modelOff').waitFor();
  assert.equal(await page.isDisabled('#semantic'), true);
  assert.equal(await hits.count(), 0);
  assert.equal(await page.inputValue('#query'), '');
  assert.doesNotMatch(await page.textContent('body'), /Confidential|private\/node|Node 118/);
  assert.equal((await query('WAL')).results.length, 1);
  await hits.first().click();
  await page.click('#editHit');
  await page.locator('#title').filter({ hasText: '117' }).waitFor();
  await page.click('#related');
  await page.locator('#searchReport').filter({ hasText: 'Related to' }).waitFor();
  assert.equal(await page.isChecked('#searchForm [value=lexical]'), true);
  assert.doesNotMatch(await page.innerText('#hits'), /node-117\.md/);
  assert.deepEqual([...origins], [base]);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
}
