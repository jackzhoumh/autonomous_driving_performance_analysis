import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { unlock } from './login.mjs';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { legacyMpcGuardRevision, mpcGuardRevision, mpcGuardRevision801d3b53f } from '../../../components/analysis/runtime_state/state-evidence.ts';

async function checkMpcDefinition(page, language) {
  const guards = page.locator('#stateMachineTransitions');
  const button = id => guards.locator('[data-guard-id="' + id + '"]');
  const moving = 'NORMAL.STOPPING.moving_endpoint_distance';
  const shift = 'STOPPING.STATIONARY.near_shift_standstill';
  const notes = page.locator('#stateTransitionNote');
  const texts = await notes.locator('p').allTextContents();
  assert.equal(texts.length, 3);
  assert(texts[0].includes(mpcGuardRevision.slice(0, 12)));
  assert.match(texts[1], /> 0\.01 m\/s/);
  assert.match(texts[2], /100 ms/);
  assert.match(await button('NORMAL.STOPPING.endpoint_distance').innerText(), /< 1\.5 m/);
  assert.match(await button(moving).innerText(), /< 0\.9 m/);
  for (const id of ['STATIONARY.STARTING', 'STOPPING.STARTING']) {
    const label = await button(id).innerText();
    assert.match(label, /≥ 1\.0 m/);
    assert.match(label, /≥ 1\.6 m/);
    assert.match(label, language === 'en' ? /two confirmed same-direction/ : /连续两帧同向规划/);
  }
  if (language === 'en') assert.doesNotMatch(texts.join(' ') + await guards.innerText(), /\p{Script=Han}/u);

  const decisions = [{}, {executed: moving}, {executed: shift}, {}]
    .map(row => ({revision: mpcGuardRevision, ...row}));
  const blob = await upgradeFixture(false, undefined, [3,4,1,2], {decisions});
  await page.locator('#files').setInputFiles({name: 'mpc-guards.mcap', mimeType: 'application/octet-stream',
    buffer: Buffer.from(await blob.arrayBuffer())});
  await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('mpc-guards.mcap'));
  const load = async (name, revision) => {
    const path = 'debug.simple_mpc_debug.decision.';
    const definition = {preset: 'control', evidence: {revision, revisionPath: path + 'revision', branchPath: path + 'executed'}};
    await page.locator('#stateMachineFile').setInputFiles({name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(definition))});
    await page.waitForFunction(name => document.querySelector('#stateMachinePath').value === name, name);
  };
  await load('current.json', mpcGuardRevision);
  const list = page.locator('#stateEventList');
  if (!await list.evaluate(el => el.open)) await list.locator('summary').click();
  for (const [id, seq] of [[moving, '2'], [shift, '3']]) {
    await button(id).press('Enter');
    await page.locator('#stateEventRows tr button').click();
    assert.equal(await page.locator('#seqInput').inputValue(), seq);
    assert.equal(await guards.locator('.is-confirmed-guard').getAttribute('data-guard-id'), id);
  }
  await load('801d3b53f.json', mpcGuardRevision801d3b53f);
  assert.match(await button('NORMAL.STOPPING.endpoint_distance').innerText(), /≤ 1\.5 m/);
  assert.match(await button('STOPPING.STARTING').innerText(), /> 1\.6 m/);
  assert((await notes.innerText()).includes(mpcGuardRevision801d3b53f.slice(0, 12)));
  await chooseLanguage(page, language === 'en' ? 'zh-CN' : 'en');
  assert.match(await button('NORMAL.STOPPING.endpoint_distance').innerText(), /≤ 1\.5 m/);
  assert.equal(await page.locator('#seqInput').inputValue(), '3');
  await chooseLanguage(page, language);
  await load('legacy.json', legacyMpcGuardRevision);
  assert.equal(await button(moving).count(), 0);
  assert.equal(await button(shift).count(), 0);
  assert.doesNotMatch(await button('NORMAL.STOPPING.endpoint_distance').innerText(), /1\.5 m/);
  assert(await notes.isHidden());
  await page.locator('#stateEventFilter').selectOption('');
  await page.waitForFunction(() => document.querySelector('#stateEventRows').children.length === 3);
  assert.match(await page.locator('#stateEventRows').innerText(), /具体条件未知|Specific condition unknown/);
  assert.doesNotMatch(await page.locator('#stateEventRows').innerText(), /录包确认|Confirmed by recording/);
  await page.locator('#clearStateMachine').click();
  await button(moving).waitFor();
  assert.equal(await page.locator('#seqInput').inputValue(), '3');
  await page.locator('#close').click();
}

export async function checkStateNavigation(browser, url, { recording, width, language, screenshot }) {
  const page = await browser.newPage({ viewport: { width, height: width < 700 ? 844 : 1000 }, offline: true });
  const part = (role,key) => page.locator('[data-component="' + role + '"] [data-part="' + key + '"]');
  const waitForCount = n => page.waitForFunction(count => document.querySelector('#stateEventRows').children.length === count, n);
  const gotoSeq = async seq => {
    await page.locator('#seqInput').fill(String(seq)); await page.locator('#jumpSeq').click();
    await page.waitForFunction(n => document.querySelector('#seqInput').value === String(n),seq);
  };
  const capture = async () => {
    await page.waitForFunction(() => document.querySelector('#trajectoryModeSource').textContent.trim().length > 0);
    return page.evaluate(() => [document.querySelector('#cycleMeta').innerText, document.querySelector('#runtimeStateRaw').innerText,
    document.querySelector('#runtimeStateDiagram .state-node.is-current')?.getAttribute('data-state'),
    document.querySelector('#runtimeStateDiagram .state-edge.is-transition')?.getAttribute('data-from'),
    document.querySelector('#runtimeStateTransition').innerText, document.querySelector('#stateMachineTransitions .is-transition')?.innerText]);
  };
  const choose = async (key) => page.locator('#stateEventFilter').selectOption(JSON.stringify(key));
  const openList = async list => { if (!await list.evaluate(el => el.open)) await list.locator('summary').click(); };
  let readingShift = 0;
  try {
    await page.addInitScript(() => {
      const Original = Worker;
      window.heldStateReplies = [];
      window.Worker = class extends Original {
        constructor(...args) {
          super(...args);
          const requests = new Set();
          const send = this.postMessage.bind(this);
          this.postMessage = (request,...rest) => {
            if (request.kind === 'stateEvents') requests.add(request.id);
            return send(request,...rest);
          };
          this.addEventListener('message', event => {
            if (event.data.kind === 'result' && requests.delete(event.data.id) && window.holdStateReply) {
              event.stopImmediatePropagation(); window.heldStateReplies.push(() => this.onmessage(event));
            }
          });
        }
      };
    });
    await page.goto(url); await unlock(page,'page');
    await chooseLanguage(page,language); if (language === 'en') await page.locator('#theme').click();
    await page.locator('[data-tab="runtimeState"]').click();
    assert(await page.locator('#previousStateEvent').isDisabled() && await page.locator('#nextStateEvent').isDisabled());
    await checkMpcDefinition(page, language);
    const list = page.locator('#stateEventList');
    if (recording) {
      await page.locator('#files').setInputFiles(recording);
      await page.waitForFunction(()=>document.querySelector('#cycleMeta').textContent.includes('23405'),null,{ timeout:90000 });
      await openList(list); await waitForCount(5);
      assert.deepEqual(await page.locator('#stateEventRows tr td:nth-child(3)').allTextContents(), ['1106','1107','1119','1122','1248']);
      assert.equal(await page.locator('#stateEventRows tr:last-child td:nth-child(2)').innerText(),'4.526724730');
      const styles = await page.evaluate(() => {
        const values = id => { const s=getComputedStyle(document.getElementById(id)); return [s.fontFamily,s.fontSize,s.borderRadius,s.borderTopStyle]; };
        return [values('previousStateEvent'),values('prev'),values('stateEventFilter'),values('coordinate')];
      });
      assert.deepEqual(styles[0],styles[1]); assert.deepEqual(styles[2],styles[3]);
      await gotoSeq(1106); const first=await capture();
      await gotoSeq(1119); const second=await capture();
      await gotoSeq(1106);
      await page.evaluate(() => { const next=document.querySelector('#nextStateEvent'); next.click(); next.click(); });
      await page.waitForFunction(()=>document.querySelector('#seqInput').value==='1119' && !!document.querySelector('#trajectoryModeSource').textContent.trim());
      assert.deepEqual(await capture(),second);
      await page.locator('#runtimeStateDiagram [data-state="STATIONARY"]').press('Enter');
      assert.equal(await page.locator('#stateEventFilter').inputValue(),JSON.stringify(['STATIONARY']));
      await waitForCount(2); assert.equal(await page.locator('#seqInput').inputValue(),'1119');
      assert(!await page.locator('#stateGuardFilter').isVisible());
      const back = page.locator('#previousStateEvent');
      await back.scrollIntoViewIfNeeded(); await back.focus();
      const top = (await back.boundingBox()).y;
      await back.press('Enter');
      await page.waitForFunction(()=>document.querySelector('#trajectoryModeSource').textContent.trim().length > 0);
      readingShift = Math.abs((await back.boundingBox()).y-top);
      assert(readingShift <= 2, 'reading position moved ' + readingShift);
      assert.deepEqual(await capture(),first); assert(await page.locator('#previousStateEvent').isDisabled());
      await page.locator('#nextStateEvent').click();
      assert.deepEqual(await capture(),second); assert(await page.locator('#nextStateEvent').isDisabled());
      if (screenshot) { await part('control','stateJump').scrollIntoViewIfNeeded(); await page.screenshot({path:screenshot}); }
      await choose(['NORMAL']); await page.locator('#nextStateEvent').click();
      assert.equal(await page.locator('#seqInput').inputValue(),'1248');
      assert.match(await page.locator('#stateEventRows').innerText(),/具体条件未知|Specific condition unknown/);

      await page.locator('[data-tab="trajectory"]').click();
      await page.locator('#pin').click(); await page.locator('#trajReference').uncheck();
      const chart = page.locator('#trajectoryChart'), axes = () => chart.locator('text[data-zoom-axis]').allTextContents();
      await chart.locator('g[data-series] path').first().waitFor();
      const original=await axes();
      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      await chart.evaluate(svg => {
        const p = new DOMPoint(500,360).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-320,clientX:p.x,clientY:p.y}));
      });
      const zoomed=await axes(); assert.notDeepEqual(zoomed,original);
      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      await page.locator('[data-tab="runtimeState"]').click();
      await choose(['STATIONARY']); await page.locator('#previousStateEvent').click();
      await page.waitForFunction(()=>document.querySelector('#trajectoryModeSource').textContent.trim().length > 0);
      await page.locator('[data-tab="trajectory"]').click();
      const fitted = await axes();
      assert.notDeepEqual(fitted,zoomed);
      await page.locator('button[aria-controls="trajectoryChart"][data-fit-axis="both"]').click();
      assert.deepEqual(await axes(),fitted);
      assert(!await page.locator('#trajReference').isChecked());
      assert(await page.locator('#pinList').innerText().then(s=>s.includes('1248')));
      await page.locator('[data-tab="runtimeState"]').click();
    }

    const blob=await upgradeFixture(false,undefined,[0,1,1,0],{chassis:[0,1,2,0],decisions:[{},{executed:'start'},{executed:'stay'},{}]});
    await page.locator('#files').setInputFiles({name:'events.mcap',mimeType:'application/octet-stream',buffer:Buffer.from(await blob.arrayBuffer())});
    const states=[{id:'A',values:[0]},{id:'B',values:[1]}];
    const transitions=[{from:'A',to:'B',label:'guard two',guardId:'other'}, {from:'A',to:'B',label:'guard one',guardId:'start'},
      {from:'B',to:'B',label:'self dispatch',guardId:'stay'}, {from:'B',to:'A',label:'return'}];
    const definition={states,transitions,evidence:{revision:'fixture',recordings:[{name:'events.mcap',size:blob.size}],branchPath:'debug.simple_mpc_debug.decision.executed'}};
    await page.waitForFunction(()=>document.querySelector('#cycleMeta').textContent.includes('events.mcap'));
    await page.locator('#stateMachineFile').setInputFiles({name:'guards.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(definition))});
    await page.waitForFunction(()=>document.querySelector('#stateMachinePath').value==='guards.json');
    const arrow=page.locator('#runtimeStateDiagram .state-edge[data-from="A"][data-to="B"]');
    await arrow.press('Enter');
    assert.equal(await page.locator('#stateGuardFilter').inputValue(),'');
    assert(await page.locator('#stateGuardFilter').isVisible());
    await page.locator('#stateMachineTransitions [data-guard-id="start"]').click();
    await openList(list); await waitForCount(1);
    assert.match(await page.locator('#stateEventRows').innerText(),/录包确认|Confirmed by recording/);
    await page.locator('#stateEventRows tr button').click();
    assert.equal(await page.locator('#seqInput').inputValue(),'2');
    assert.equal(await page.locator('#stateMachineTransitions .is-confirmed-guard').getAttribute('data-guard-id'),'start');
    await page.locator('#stateMachineTransitions [data-guard-id="stay"]').press('Enter');
    await page.locator('#nextStateEvent').click();
    assert.equal(await page.locator('#seqInput').inputValue(),'3');
    assert.equal(await page.locator('#stateMachineTransitions .is-confirmed-guard').getAttribute('data-guard-id'),'stay');
    assert.equal(await page.locator('#runtimeStateDiagram .state-edge.is-transition').getAttribute('data-to'),'B');
    const controlSelection=await page.locator('#stateEventFilter').inputValue();
    const menu=page.locator('#stateMachineComponent'); await menu.locator('summary').click();
    await menu.locator('input[value="chassis"]').check(); await menu.locator('summary').press('Escape');
    await openList(part('chassis','stateEventList'));
    await part('chassis','stateEventRows').locator('tr:nth-child(3)').waitFor();
    assert.match(await part('chassis','stateEventRows').locator('tr').first().innerText(),/无关联控制周期|No associated control cycle/);
    assert.equal(await part('chassis','stateEventRows').locator('tr').first().locator('button').count(),0);
    await part('chassis','stateEventRows').locator('tr:nth-child(2) button').click();
    assert.equal(await page.locator('#seqInput').inputValue(),'2');
    assert.equal(await page.locator('#stateEventFilter').inputValue(),controlSelection);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    await page.evaluate(()=>{ window.holdStateReply=true; });
    await page.locator('#clearStateMachine').click();
    await page.waitForFunction(()=>window.heldStateReplies.length>0);
    await page.evaluate(()=>{ window.holdStateReply=false; });
    await page.locator('#stateMachineFile').setInputFiles({name:'latest.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(definition))});
    await page.waitForFunction(()=>document.querySelector('#stateMachinePath').value==='latest.json');
    await openList(page.locator('#stateMachineEdgeTable'));
    await page.locator('#stateMachineTransitions [data-guard-id="start"]').click();
    await waitForCount(1); await page.evaluate(()=>window.heldStateReplies.shift()());
    assert.match(await page.locator('#stateEventRows').innerText(),/录包确认|Confirmed by recording/);
    if (screenshot && !recording) { await part('control','stateJump').scrollIntoViewIfNeeded(); await page.screenshot({path:screenshot}); }
    await page.locator('#close').click();
    assert(await page.locator('#nextStateEvent').isDisabled());
    return { width,language, realEntries:recording?5:undefined, readingShift, recordedGuard:true, unassociated:true };
  } finally { await page.close(); }
}

