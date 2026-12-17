import assert from 'node:assert/strict';

// Check the section bar independently of local controls (including the
// second navigation landmark on the admin page) and sign-in state.
export async function auditNavigation(page, base) {
  const sections = ['graph', 'editor', 'proposals', 'admin'];
  const paths = ['/graph', '/editor', '/editor/proposals', '/admin'];
  const bar = page.getByRole('navigation', { name: 'Memento', exact: true });
  const link = name => bar.locator(`[data-section=${name}]`);
  const geometry = new Map();
  const shaderErrors = [];
  page.on('console', message => {
    if (/THREE\.WebGLProgram: Shader Error/.test(message.text())) shaderErrors.push(message.text());
  });
  async function checkDraw() {
    // The navigation bar is server-rendered. Its presence alone doesn't mean
    // the canvas survived a history traversal or a graphics context reset.
    await page.waitForFunction(() => {
      const s = window.__mementoGraphScene;
      return s?.nodes.length === 120 && !s.disposed && !s.paused &&
        !s.renderer.getContext().isContextLost() && s.renderer.info.render.triangles > 0;
    });
    assert.equal(await page.evaluate(() => window.__mementoGraphScene.renderer.getContext().getError()), 0);
    assert.deepEqual(shaderErrors, []);
  }
  async function check(name) {
    await link(name).and(bar.locator('[aria-current=page]')).waitFor();
    const links = await bar.locator('a').evaluateAll(nodes => nodes.map(a => ({
      name: a.textContent.trim().toLowerCase(), path: a.pathname, current: a.ariaCurrent,
    })));
    assert.deepEqual(links, sections.map((key, i) => ({
      name: key, path: paths[i], current: key === name ? 'page' : null,
    })));
    assert.equal(new URL(page.url()).pathname, paths[sections.indexOf(name)]);
    const icons = await page.locator('head link[rel="icon"], head link[rel="apple-touch-icon"], head link[rel="manifest"]').evaluateAll(nodes =>
      nodes.map(node => ({ rel: node.rel, href: new URL(node.href).pathname, type: node.type })));
    assert.ok(icons.some(icon => icon.rel === 'icon' && icon.href.endsWith('/favicon.ico')));
    assert.ok(icons.some(icon => icon.rel === 'icon' && icon.type === 'image/svg+xml'));
    assert.ok(icons.some(icon => icon.rel === 'apple-touch-icon'));
    const manifestLink = icons.find(icon => icon.rel === 'manifest');
    assert.ok(manifestLink);
    for (const icon of [...icons, { href: '/assets/memento/icon-192.png' }, { href: '/assets/memento/icon-512.png' }]) {
      const response = await page.request.get(base + icon.href);
      assert.equal(response.status(), 200, icon.href);
    }
    const manifest = await (await page.request.get(base + manifestLink.href)).json();
    assert.equal(manifest.name, 'Memento');
    assert.equal(manifest.icons.length, 2);
    for (const width of [1440, 861, 641, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      const shape = await bar.evaluate(nav => {
        const box = nav.parentElement.getBoundingClientRect();
        const rects = Array.from(nav.children, a => {
          const {x,y,width,height} = a.getBoundingClientRect();
          const target = document.elementFromPoint(x + width / 2, y + height / 2);
          return { x, y, width, height, clickable: a.contains(target) };
        });
        return { top: box.top, height: box.height, rects, viewport: document.documentElement.clientWidth,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth ||
            nav.parentElement.scrollWidth > nav.parentElement.clientWidth };
      });
      assert.equal(shape.overflow, false, `${name} at ${width}px`);
      assert.equal(shape.top, 0);
      for (const rect of shape.rects) {
        assert.ok(rect.clickable && rect.x >= 0 && rect.x + rect.width <= shape.viewport + 1);
        assert.ok(rect.y >= 0 && rect.height >= 40 && rect.y + rect.height <= shape.height);
      }
      if (!geometry.has(width)) geometry.set(width, shape);
      const ref = geometry.get(width);
      assert.equal(shape.height, ref.height);
      for (const [i, rect] of shape.rects.entries()) {
        const tolerance = 1 + Math.abs(shape.viewport - ref.viewport);
        assert.ok(Math.abs(rect.x - ref.rects[i].x) <= tolerance && rect.y === ref.rects[i].y,
          `${name} at ${width}px: ${sections[i]} moved`);
      }
    }
  }
  await page.goto(base + '/graph');
  await page.locator('.graph-actions').waitFor();
  await checkDraw();
  await check('graph');
  await page.locator('.graph-actions .warning').filter({ hasText: 'Unauthenticated' }).waitFor();
  await page.getByLabel('Show Trash').waitFor();
  await page.getByRole('button', { name:'Overview', exact:true }).waitFor();
  await link('editor').click();
  await page.locator('#login button').waitFor();
  await check('editor');
  await link('proposals').focus();
  await page.keyboard.press('Enter');
  await page.locator('#welcome').filter({hasText:'Review proposals'}).waitFor();
  await check('proposals');
  await page.goBack();
  await page.locator('#welcome').filter({hasText:'Open your files'}).waitFor();
  await page.goForward();
  await page.locator('#welcome').filter({hasText:'Review proposals'}).waitFor();
  await link('admin').click();
  await page.locator('#locked').waitFor();
  await check('admin');
  await page.locator('#token').fill('ui-admin-token');
  await page.locator('#login').click();
  await page.locator('#content .card').first().waitFor();
  await page.locator('[data-view=create]').click();
  await page.locator('[data-view=create][aria-current=page]').waitFor();
  await check('admin');
  await link('graph').click();
  await page.locator('.graph-actions').waitFor();
  await checkDraw();
  await page.goBack();
  await page.locator('#app').waitFor({state:'visible'});
  assert.notEqual(await page.locator('#content').textContent(), '');
  assert.equal(await page.locator('#token').inputValue(), '');
  await page.goForward();
  await link('graph').and(bar.locator('[aria-current=page]')).waitFor();
  await checkDraw();
  await page.setViewportSize({ width: 1340, height: 820 });
  await link('editor').click();
  await page.locator('#browser').waitFor({state:'visible'});
  await page.goBack();
  await checkDraw();

  // Model a complete snapshot arriving while stopped, then test restoration
  // without any worker messages or pointer motion to trigger a redraw.
  const settled = await page.evaluate(async () => {
    const s = window.__mementoGraphScene;
    s.worker.postMessage({ type: 'stop' });
    const layoutId = ++s.layoutId;
    const positions = Float64Array.from(s.nodes.flatMap(({coarse_position:p})=>[p.x,p.y,p.z]));
    positions[0] += .125;
    const lines = s.edgeGroup.children[0];
    const position = lines.geometry.attributes.position;
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    const before = position.version;
    for (const done of [false, false, true]) {
      s.worker.onmessage({data: {type:'positions', layoutId, positions, settled:done}});
    }
    s.worker.onmessage({data:{type:'positions',layoutId:layoutId-1,positions:new Float64Array(positions.length),settled:false}});
    await next();
    const last = s.renderer.info.render.frame;
    await next(); await next();
    return { latest:Math.abs(s.nodes[0].coarse_position.x-positions[0])<1e-10, reused: s.edgeGroup.children[0] === lines && lines.geometry.attributes.position === position,
      updates: position.version - before, idle: s.layoutSettled && last === s.renderer.info.render.frame };
  });
  assert.deepEqual(settled, { latest:true, reused:true, updates:1, idle:true });
  const canReset = await page.evaluate(() => {
    const s = window.__mementoGraphScene;
    const extension = s.renderer.getContext().getExtension('WEBGL_lose_context');
    if (!extension) return false;
    window.restoreGraph = () => extension.restoreContext();
    extension.loseContext();
    return true;
  });
  if (canReset) {
    const warning = page.getByRole('status').filter({ hasText: 'Graphics context lost' });
    await warning.waitFor();
    assert.equal(await page.evaluate(() => window.__mementoGraphScene.paused), true);
    await page.evaluate(() => window.restoreGraph());
    await warning.waitFor({state:'hidden'});
    await checkDraw();
  } else {
    assert.notEqual(page.context().browser().browserType().name(), 'chromium', 'Chromium must exercise a real context reset');
  }
}
