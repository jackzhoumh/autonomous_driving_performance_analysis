import assert from 'node:assert/strict';
import {chooseLanguage} from './choose-option.mjs';
import {unlock} from './login.mjs';

export async function checkStateBounds(diagram) {
  const result = await diagram.evaluate(host => {
    const svg = host.querySelector('svg'), viewport = host.parentElement;
    const bounds = svg.getBoundingClientRect();
    const outside = (inner, outer) => inner.left < outer.left - 1 || inner.right > outer.right + 1 ||
      inner.top < outer.top - 1 || inner.bottom > outer.bottom + 1;
    const nodes = [...svg.querySelectorAll('[data-state]')];
    const titles = [...svg.querySelectorAll('[data-state] text:first-of-type > tspan')];
    const geometry = [...svg.querySelectorAll('[data-state], text, [data-transition-label] rect, path[data-from]')];
    const clipped = geometry.filter(el => outside(el.getBoundingClientRect(), bounds)).map(el => el.tagName);
    const textOutsideNode = nodes.flatMap(node => [...node.querySelectorAll('text > tspan')].filter(line =>
      outside(line.getBoundingClientRect(), node.querySelector('rect').getBoundingClientRect())).map(line => line.textContent));
    const boxes = nodes.map(node => node.getBoundingClientRect());
    const svgs = [...svg.querySelectorAll('path[data-from]')];
    const arrows = svgs.every(path => {
      const id = path.getAttribute('marker-end')?.match(/#([^)"']+)/)?.[1];
      return id && [...svg.querySelectorAll('marker')].some(marker => marker.id === id && marker.querySelector('path'));
    });
    return {width: viewport.clientWidth, height: viewport.clientHeight,
      overflow: [viewport.scrollWidth - viewport.clientWidth, viewport.scrollHeight - viewport.clientHeight],
      svgWidth: svg.viewBox.baseVal.width, clipped, textOutsideNode,
      vertical: host.dataset.orientation === 'vertical' && boxes.every((box, i) =>
        Math.abs((box.left + box.right) / 2 - (bounds.left + bounds.right) / 2) < 1 &&
        (!i || box.top > boxes[i-1].bottom)),
      font: Math.round(Math.min(...titles.map(node => parseFloat(getComputedStyle(node).fontSize) * node.getScreenCTM().a)) * 100) / 100,
      density: host.dataset.density, nodes: nodes.length, edges: svgs.length,
      captions: svg.querySelectorAll('[data-transition-label]').length, arrows};
  });
  assert.deepEqual(result.overflow, [0, 0], JSON.stringify(result));
  assert.deepEqual(result.clipped, []);
  assert.deepEqual(result.textOutsideNode, []);
  assert.equal(result.width, result.svgWidth);
  assert(result.vertical && result.arrows && result.font >= 12 && Number.isFinite(result.font), JSON.stringify(result));
  assert.equal(result.edges, result.captions);
  return result;
}

export async function checkStateDiagramLayout(browser, url, {language, screenshot}) {
  const touch = language === 'en';
  const page = await browser.newPage({viewport: {width: 1440, height: 900}, hasTouch: touch, offline: true});
  const errors = [], network = [], sizes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
  try {
    await page.goto(url);
    await unlock(page, 'page');
    await chooseLanguage(page, language);
    if (touch) await page.locator('#theme').click();
    await page.locator('[data-tab="runtimeState"]').click();
    const summary = page.locator('#stateMachineComponent > summary');
    await summary.click();
    await page.locator('#stateComponentOptions input[value="planning"]').check();
    await summary.press('Escape');
    const control = page.locator('#runtimeStateDiagram');
    const planning = page.locator('[data-component="planning"] [data-part="runtimeStateDiagram"]');
    for (const width of [1440, 320, 390, 768, 1024, 2560, 390]) {
      await page.setViewportSize({width, height: 844});
      await page.waitForFunction(() => {
        const hosts = [...document.querySelectorAll('[data-part="runtimeStateDiagram"]')];
        return hosts.length === 2 && hosts.every(host => host.getAttribute('aria-busy') === 'false' &&
          host.clientWidth > 0 && host.querySelector('svg')?.viewBox.baseVal.width === host.clientWidth);
      });
      const a = await checkStateBounds(control), b = await checkStateBounds(planning);
      assert.deepEqual([a.nodes,a.edges,b.nodes,b.edges], [7,18,9,15]);
      assert.equal(await planning.locator('[data-transition-label]').filter({hasText:'[false]'}).count(),4);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (a.width < 900) assert.equal(a.density,'compact');
      if (width === 2560) assert.equal(a.density,'full');
      sizes.push({width, control: a, planning: b});
    }

    const off = control.locator('[data-state="OFF"]');
    const details = page.locator('[data-state-detail="OFF"]:visible');
    if (touch) {
      await off.tap();
      assert.equal(await page.locator('#stateEventFilter').inputValue(), JSON.stringify(['OFF']));
      assert(await details.isHidden());
      const session=await page.context().newCDPSession(page), r=await off.boundingBox();
      await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:r.x+r.width/2,y:r.y+r.height/2}]});
      await details.waitFor();
      await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await session.detach();
    } else {
      await off.hover();
    }
    await details.waitFor();
    assert.match(await details.innerText(), /MPC_CONTROLLER_STATE_OFF = 0/);
    await off.focus();
    await off.press('Escape');
    await details.waitFor({state:'hidden'});
    await off.press('Space');
    assert.equal(await page.locator('#stateEventFilter').inputValue(), JSON.stringify(['OFF']));
    await off.press('Escape');
    await details.waitFor({state:'hidden'});
    const lastState = planning.locator('[data-state="FAIL"]');
    await lastState.scrollIntoViewIfNeeded();
    assert(await lastState.evaluate(node => node.getBoundingClientRect().top < innerHeight && window.scrollY > 0));
    await page.locator('[data-component="planning"] [data-part="stateMachineEdgeTable"] > summary').scrollIntoViewIfNeeded();

    if (screenshot) {
      await page.setViewportSize({width: touch ? 390 : 1440, height: touch ? 844 : 1000});
      await control.locator('[data-state="OFF"]').scrollIntoViewIfNeeded();
      await page.mouse.move(0,0);
      await control.evaluate((host, top) => window.scrollBy(0, host.closest('figure').getBoundingClientRect().top - top), touch ? 116 : 76);
      await page.screenshot({path:screenshot, animations:'disabled'});
    }

    const title = '等待定位 ' + 'LocalizationCorrection_'.repeat(7) + '🚗';
    const actions = ['raw::ENUM = 0', 'entry / ReadLocalization', 'do / Confirm', 'exit / Reset'];
    const imported = {states: [{id:'A',label:title,values:[0],actions}, {id:'B',label:'跟踪'}],
      transitions: [{from:'[*]',to:'A'},{from:'A',to:'A',label:'hold'}, {from:'A',to:'B'}, {from:'B',to:'[*]'}]};
    await page.setViewportSize({width:320,height:844});
    await page.locator('#stateMachineFile').setInputFiles({name:'wrapped.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify(imported))});
    const state = control.locator('[data-state="A"]');
    await state.waitFor();
    const long = await checkStateBounds(control);
    assert.deepEqual([long.nodes,long.edges], [4,4]);
    assert.equal(await state.getAttribute('aria-label'), title);
    assert((await state.locator('text').first().locator('tspan').count()) > 1);
    assert.equal(await state.locator('[data-state-activity]').count(), 1);
    assert.doesNotMatch(await state.textContent(),/raw::ENUM|Confirm|Reset/);
    await state.focus();
    const info = page.locator('[data-state-detail="A"]:visible');
    await info.waitFor();
    for (const action of actions) assert((await info.innerText()).includes(action));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await state.press('Enter');
    assert.equal(await page.locator('#stateEventFilter').inputValue(),JSON.stringify(['A']));
    await state.press('Escape');
    await control.locator('[data-from="A"][data-to="A"]').press('Enter');
    for (const [width, density] of [[1440, 'compact'], [2560, 'full']]) {
      await page.setViewportSize({width, height:900});
      await page.waitForFunction(density => {
        const graph = document.querySelector('#runtimeStateDiagram');
        return graph.dataset.density === density && graph.querySelector('svg').viewBox.baseVal.width === graph.clientWidth;
      }, density);
      await checkStateBounds(control);
      assert.equal((await state.textContent()).includes('raw::ENUM = 0'), density === 'full');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(network, []);
    return {language, touch, sizes, wrappedTitle: long};
  } finally {
    await page.close();
  }
}
