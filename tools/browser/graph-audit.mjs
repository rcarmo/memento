import assert from 'node:assert/strict';

// Measure actual projected centres against whichever rectangles the responsive
// UI currently occupies, not an assumed canvas midpoint.
async function checkFit(page) {
  const hidden = await page.evaluate(async () => {
    const s = window.__mementoGraphScene;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r = s.canvas.getBoundingClientRect();
    const panels = Array.from(document.querySelectorAll('.controls,.legend,.inspector'), el=>el.getBoundingClientRect());
    return s.nodes.filter(n => {
      const p = s.target.clone().copy(n.coarse_position).project(s.camera);
      const x = r.x+(p.x+1)*r.width/2, y = r.y+(1-p.y)*r.height/2;
      return Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)) > 1 ||
        panels.some(rect => x>rect.left && x<rect.right && y>rect.top && y<rect.bottom);
    }).map(n => n.title);
  });
  assert.deepEqual(hidden, []);
}

export async function auditFiltering(page) {
  const input = page.getByPlaceholder('title, tags, full text');
  const button = name => page.getByRole('button',{name,exact:true});
  const generation = () => page.evaluate(() => window.__mementoGraphScene.layoutId);
  const id = await generation();
  // Self-references and hidden metadata must not pull on the real graph.
  const springs = () => page.evaluate(() => window.__mementoGraphScene.settings.layoutEdges.map(e=>e.kind));
  assert.deepEqual(await springs(), Array(119).fill('explicit'));
  await checkFit(page);
  await input.pressSequentially('/skills/');
  await page.waitForFunction(()=>window.__mementoGraphScene.matches.size===40);
  assert.equal(await page.evaluate(()=>window.__mementoGraphScene.nodes.length),120);
  await button('Fit matches').click();
  await page.getByLabel('Shared metadata',{exact:true}).check();
  await page.waitForFunction(()=>window.__mementoGraphScene.edges.some(e=>e.kind.startsWith('shared_')));
  await page.getByLabel('Explicit links',{exact:true}).uncheck();
  await page.waitForFunction(()=>window.__mementoGraphScene.edges.every(e=>e.kind!=='explicit'));
  await page.locator('.controls label').filter({hasText:/^Size/}).locator('select').selectOption('explicit_out_degree');
  await page.evaluate(()=>{const s=window.__mementoGraphScene;s.callbacks.select(s.nodes[1])});
  await page.locator('.metadata-links li').first().waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__mementoGraphScene.selectedEdgeGroup.userData),{incoming:0,outgoing:0,semantic:0});
  assert.equal(await generation(),id);
  assert.deepEqual(await springs(), Array(119).fill('explicit'));
  await page.getByText('Forces',{exact:true}).click();
  const tags = page.locator('label.slider').filter({hasText:/^shared tag /}).locator('input');
  await tags.fill('0.015');
  await tags.dispatchEvent('input');
  await page.waitForFunction(() => window.__mementoGraphScene.settings.layoutEdges.some(e=>e.kind==='shared_tag'));
  await page.getByLabel('Shared metadata',{exact:true}).uncheck();
  await page.waitForFunction(() => window.__mementoGraphScene.settings.layoutEdges.every(e=>e.kind==='explicit'));
  await button('Reset forces').click();
  await page.getByText('Forces',{exact:true}).click();
  await button('Filter').click();
  await page.waitForFunction(()=>window.__mementoGraphScene.nodes.length===40);
  await page.locator('.inspector h2').waitFor({state:'hidden'});
  await checkFit(page);
  await page.setViewportSize({width:390,height:820});
  await button('Fit view').click();
  await checkFit(page);
  await button('Hide controls').click();
  await checkFit(page);
  await button('Show controls').click();
  await button('Back').click();
  await page.waitForFunction(()=>window.__mementoGraphScene.nodes.length===120 && window.__mementoGraphScene.selectedId);
  await page.locator('.inspector h2').waitFor();
  assert.equal(await input.inputValue(),'/skills/');
  await input.fill('not-in-this-snapshot');
  await input.press('Enter');
  await page.locator('.empty-view').waitFor();
  await page.getByLabel('View as',{exact:false}).selectOption('projects-reader');
  await page.waitForFunction(()=>window.__mementoGraphScene.nodes.length===40);
  assert(await button('Back').isDisabled());
  await page.locator('canvas').press('Escape');
  assert(await page.evaluate(()=>window.__mementoGraphScene.nodes.every(n=>n.path.startsWith('/projects/'))));
}

export async function auditDense(page) {
  const result = await page.evaluate(async () => {
    const s = window.__mementoGraphScene;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const nodes = Array.from({length:2000},(_,i)=>({id:`dense-${i}`,title:`Large ${i}`,type:'project',
      coarse_position:{x:(i%50-24.5)*.24,y:(Math.floor(i/50)-19.5)*.24,z:(i%3)*.035}}));
    const edges = Array.from({length:3000},(_,i)=>({source:nodes[i<100?0:i%1999+1].id,
      target:nodes[(i+1)%1999+1].id,kind:'explicit'}));
    edges.push({source:nodes[0].id,target:nodes[10].id,kind:'shared_type'},
      {source:nodes[0].id,target:nodes[11].id,kind:'semantic_similarity',similarity:.95});
    s.setGraph(nodes,edges,{fit:true});
    s.worker.postMessage({type:'stop'});
    s.layoutId++;
    s.pendingPositions=null;
    s.yaw=s.pitch=0;
    await frame(); await frame();
    const rect=s.canvas.getBoundingClientRect();
    const screen=n=>{
      const p=s.target.clone().copy(n.coarse_position).project(s.camera);
      return {clientX:rect.left+(p.x+1)*rect.width/2,clientY:rect.top+(1-p.y)*rect.height/2};
    };
    const wrong=nodes.filter(n=>s.hit(screen(n))?.id!==n.id).length;
    const before=s.renderer.info.render.calls;
    s.setDiagnosticMarkers(new Map(nodes.slice(0,100).map(n=>[n.id,{primary:{severity:'warning'},count:1}])));
    await frame();
    const marked=s.renderer.info.render.calls;
    s.select(nodes[0].id);
    await frame();
    const arrowCount=s.selectedEdgeGroup.children.reduce((sum,m)=>sum+(m.userData.arrows?.count||0),0);
    const kinds=s.edgeGroup.children.flatMap(m=>m.userData.items.map(item=>item.edge.kind));
    return {wrong, marked:marked-before, selected:s.renderer.info.render.calls-marked, arrowCount,
      total:kinds.length, kinds:[...new Set(kinds)].sort(),counts:s.selectedEdgeGroup.userData,point:screen(nodes[0])};
  });
  assert.equal(result.wrong,0);
  assert.equal(result.marked,1);
  assert.ok(result.selected>=3 && result.selected<=4);
  assert.equal(result.arrowCount,100);
  assert.deepEqual(result.counts,{incoming:0,outgoing:100,semantic:1});
  assert.equal(result.total,2600);
  assert.deepEqual(result.kinds,['explicit','semantic_similarity','shared_type']);
  return result.point;
}
