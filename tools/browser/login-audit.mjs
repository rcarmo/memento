import assert from 'node:assert/strict';

// This is a managed bearer, not a second authentication or session path.
export async function auditLogin(page, base) {
  const signIn = async (path, token) => {
    await page.goto(base + path);
    assert.equal(await page.locator('input[type=password]').count(), 1);
    await page.locator('#token').fill(token);
    await page.locator(path === '/admin' ? '#login' : '#login button').click();
  };
  const reveal = async (copyWorks = true) => {
    await page.locator('#secret').waitFor();
    const value = await page.locator('#secretValue').inputValue();
    assert.ok(value.startsWith('memento_'));
    assert.equal(await page.locator('#configValue').inputValue(), '');
    assert.equal(await page.locator('#closeSecret').isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#secret').isVisible(), true);
    await page.getByRole('button', { name: 'Copy token' }).waitFor();
    await page.evaluate(success => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('blocked'); } } });
      window.__copied = '';
      document.execCommand = command => {
        if (command !== 'copy' || !success) return false;
        const selected = [...document.querySelectorAll('textarea')].find(field => field.selectionStart === 0 && field.selectionEnd === field.value.length);
        window.__copied = selected?.value || document.activeElement?.value || '';
        return true;
      };
    }, copyWorks);
    await page.getByRole('button', { name: 'Copy token' }).click();
    if (copyWorks) {
      await page.locator('#copyResult').filter({ hasText: 'Copied.' }).waitFor();
      assert.equal(await page.evaluate(() => window.__copied), value);
    } else {
      await page.locator('#copyResult').filter({ hasText: 'Clipboard blocked.' }).waitFor();
      assert.equal(await page.evaluate(() => {
        const field = document.querySelector('#secretValue');
        return field.selectionStart === 0 && field.selectionEnd === field.value.length;
      }), true);
    }
    assert.equal(await page.locator('#secret').isVisible(), true);
    await page.locator('#savedSecret').check();
    assert.equal(await page.locator('#closeSecret').isEnabled(), true);
    await page.click('#closeSecret');
    assert.equal(await page.locator('#secretValue').inputValue(), '');
    return value;
  };
  await page.goto(base + '/admin');
  assert.equal((await page.request.get(base + '/admin/api/principals')).status(), 401);
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Claim human token' }).click();
  const human = await reveal();
  assert.ok(await page.locator('#humanSetup').isHidden());
  // The token is not silently loaded into an authenticated session.
  assert.ok(await page.locator('#locked').isVisible());
  await page.reload();
  const setup = await page.request.get(base + '/admin/api/setup');
  assert.equal((await setup.json()).available, false);
  assert.ok(await page.locator('#humanSetup').isHidden());
  await signIn('/editor#path=%2Fprojects%2Fnode-003.md', human);
  await page.locator('#review').waitFor();
  assert.equal(await page.textContent('#identity'), 'human-admin');
  assert.equal(await page.textContent('#count'), '120');
  await page.click('[data-section=proposals]');
  await page.locator('#queue').waitFor();
  assert.equal((await page.context().cookies(base)).filter(cookie => cookie.name === 'memento_session').length, 1);
  await page.goto(base + '/admin');
  await page.locator('#app').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#locked').isVisible(), false);
  await page.reload();
  await page.locator('#app').waitFor({ state: 'visible' });
  await page.click('#lock');
  assert.equal((await page.context().cookies(base)).filter(cookie => cookie.name === 'memento_session').length, 0);
  await signIn('/admin', human);
  await page.getByRole('button', { name: 'Manage human token' }).click();
  const card = page.locator('[data-principal="human-admin"]');
  page.once('dialog', d => d.accept());
  await card.getByRole('button', { name: 'Rotate credential' }).click();
  const replacement = await reveal(false);
  assert.ok(human !== replacement);
  await signIn('/editor', human);
  await page.locator('#error').waitFor();
  assert.equal(await page.locator('#files *').count(), 0);
  await signIn('/editor/proposals', replacement);
  await page.locator('#queue').waitFor();
  await page.click('#lock');
  await signIn('/editor', 'ui-reader-token');
  await page.locator('#browser').waitFor();
  assert.equal(await page.textContent('#count'), '40');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  const cookies = (await page.context().cookies(base)).filter(cookie => cookie.name === 'memento_session');
  assert.equal(cookies.length, 1);
  assert.equal(cookies[0].httpOnly, true);
  assert.equal(cookies[0].sameSite, 'Strict');
  await page.click('#lock');
  assert.equal((await page.context().cookies(base)).filter(cookie => cookie.name === 'memento_session').length, 0);
}
