import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture, table, writeHeadingMcap } from '../../../testing/fixtures/travel-fixture.ts';

export async function checkMpcCostTable(page, result) {
  const iteration = page.locator('#mpcCostIteration'), sort = page.locator('#mpcCostSort');
  const rows = page.locator('#mpcCostBody tr');
  const readRows = () => rows.evaluateAll(elements => elements.map(tr => ({
    key: tr.querySelector('code').textContent,
    value: tr.querySelector('[data-cost=current]').title, change: tr.querySelector('[data-cost=previous]')?.title,
    displayed: tr.querySelector('[data-cost=current]').innerText,
  })));
  const chartTicks = () => page.locator('#solverChart text[data-zoom-axis]').allTextContents();
  const ticksBeforeSelection = await chartTicks();
  const costs = [result.initialCost, ...result.trace];
  assert.equal(await iteration.inputValue(), String(costs.length - 1));
  assert.deepEqual(await iteration.locator('option').evaluateAll(options => options.map(o => Number(o.value))), costs.map((_, i) => i));
  assert(await page.locator('#solverFigure').evaluate(figure => figure === figure.parentElement.lastElementChild &&
    figure.contains(document.querySelector('#solverChart')) && figure.contains(document.querySelector('#solverLegend')) &&
    document.querySelector('#mpcCostSection').getBoundingClientRect().bottom <= figure.getBoundingClientRect().top + 1));
  assert(await rows.first().locator('td').first().evaluate(cell => cell.closest('#mpcCostTable').className === document.querySelector('#cilqrCostTable').className));
  if (page.viewportSize().width < 650) {
    assert(await rows.first().locator('th').evaluate(cell => cell.clientWidth >= 110 &&
      cell.closest('.table-scroll').getBoundingClientRect().right <= innerWidth));
  }

  for (const [i, step] of costs.entries()) {
    await iteration.selectOption(String(i));
    assert.equal(await page.locator('#mpcCostTotal').getAttribute('title'), String(step.objective));
    assert(await page.locator('#mpcCostMismatch').isHidden(),JSON.stringify({
      iteration:i,objective:step.objective,sum:Object.values(step.costComponents).reduce((a,b)=>a+b,0)}));
    assert.equal(await page.locator('#mpcCostDeltaHeader').isVisible(), i > 0);
    await sort.selectOption('value');
    const values = await readRows();
    assert.equal(values.length, 13);
    for (const [j, row] of values.entries()) {
      assert.equal(row.value, String(step.costComponents[row.key]));
      if (Number(row.value) === 0) assert.equal(row.displayed, '0');
      if (j) assert(Number(values[j - 1].value) >= Number(row.value));
      if (i) assert.equal(row.change, String(step.costComponents[row.key] - costs[i - 1].costComponents[row.key]));
      else assert.equal(row.change, undefined);
    }
    assert(await rows.locator('td').evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)));
    if (i) {
      const totalDelta = step.objective - costs[i - 1].objective;
      assert.equal(Number(await page.locator('#mpcCostDelta').innerText()), Number(totalDelta.toPrecision(9)));
      await sort.selectOption('change');
      const changes = (await readRows()).map(row => Math.abs(Number(row.change)));
      assert.deepEqual(changes, [...changes].sort((a, b) => b - a));
    }
  }
  // Keyboard selection and retranslation use the same recorded solve.
  await iteration.press('Home');
  assert.equal(await iteration.inputValue(), '0');
  await iteration.press('ArrowDown');
  assert.equal(await iteration.inputValue(), '1');
  assert.deepEqual(await chartTicks(), ticksBeforeSelection);
  await chooseLanguage(page,'en');
  assert.equal(await iteration.inputValue(), '1');
  assert.equal(await page.locator('#mpcCostTitle').innerText(), 'Cost breakdown');
  assert.equal(await rows.filter({has:page.locator('code', {hasText:/^slip$/})}).locator('th span').innerText(), 'Slip angle');
  return { iterations: result.trace.length, components: 13, initial: result.initialCost.objective, final: result.summary.objective };
}

export async function checkSnapshotMpcCosts(page, directory) {
  const file = path.join(directory,'mpc-full-snapshot.mcap'), f = fixture(54);
  const zeroRows = (n, width) => Array.from({length:n},()=>Array(width).fill(0));
  const raw = f.control.debug.simple_mpc_debug.raw_input_debug;
  raw.solver_status = { attempted:true, succeeded:true, objective:0, kkt:0, attempt_count:1, iterations:0 };
  const arrays = { x0:zeroRows(1,7), y:zeroRows(30,13), yN:zeroRows(1,10), x:zeroRows(31,7), u:zeroRows(30,3),
    od:Array.from({length:31},()=>[1.5,3.5]), W:zeroRows(30,13).map((r,i)=>r.fill(1+i/100)),
    WN:zeroRows(10,10).map((r,i)=>{r[i]=3;return r;}),
    lbValues:zeroRows(30,3).map(r=>r.fill(-1)), ubValues:zeroRows(30,3).map(r=>r.fill(1)),
    lbAValues:zeroRows(30,10).map(r=>r.fill(-2)), ubAValues:zeroRows(30,10).map(r=>r.fill(2)) };
  raw.acado_information = Object.entries(arrays).map(([k,rows])=>table('acadoVariables.'+k,rows));
  f.control.debug.simple_mpc_debug.optimized_trajectory = [];
  await writeHeadingMcap(file,[f]);
  await page.locator('#files').setInputFiles(file);
  await page.waitForFunction(()=>document.querySelector('#fileSummary').textContent.includes('mpc-full-snapshot.mcap'));
  await page.locator('[data-tab="solver"]').click();
  await page.waitForFunction(()=>document.querySelector('#mpcRecordedTotal').title==='0');
  assert.equal(await page.locator('#mpcCostBody [data-cost=recorded][title="0"]').count(),13);
  await page.locator('#solverRun').click();
  await page.waitForFunction(()=>document.querySelector('#mpcCostIteration').value==='2');
  assert.equal(await page.locator('#mpcCostBody [data-cost=cross][title="0"]').count(),13);
  await page.locator('#mpcParameterFields').evaluate(el=>{el.open=true;});
  await page.locator('#mpcParam-body').fill('0');
  await page.locator('#solverRun').click();
  const changed=page.locator('#mpcCostBody tr').filter({has:page.locator('code',{hasText:/^body$/})}).locator('[data-cost=cross]');
  await page.waitForFunction(()=>!document.querySelector('#solverRun').disabled);
  assert.equal(await changed.getAttribute('title'),'');assert.match(await changed.innerText(),/目标口径不同|Different objectives/);
  assert.equal(await page.locator('#mpcCostBody [data-cost=cross][title="0"]').count(),12);
  await page.locator('#solverReset').click();
  await page.locator('#mpcParam-frontRateUpper').fill('0.1');
  await page.locator('#solverRun').click();
  await page.waitForFunction(()=>document.querySelectorAll('#mpcCostBody [data-cost=cross]:not([title=""])').length===13);
  const deltas=await page.locator('#mpcCostBody tr').evaluateAll(rows=>rows.map(row=>
    ['recorded','current','cross'].map(column=>Number(row.querySelector('[data-cost="'+column+'"]').title))));
  for (const [recorded,current,cross] of deltas) {
    assert.equal(recorded,0);
    assert(Number.isFinite(current));
    assert.equal(cross,current-recorded);
  }
  await page.locator('#close').click();
  return {channels:13, perNodeInputs:true, changedWeightSuppressed:true, changedBoundComparable:true};
}

export async function checkRecordedMpcCosts(page, recording) {
  const exported = async () => {
    const download = page.waitForEvent('download'); await page.locator('#solverExport').click();
    return JSON.parse(await readFile(await (await download).path(),'utf8'));
  };
  const jump = async seq => {
    await page.locator('#seqInput').fill(String(seq)); await page.locator('#jumpSeq').click();
  };
  await page.evaluate(() => {
    window.solveCalls = 0;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      kinds = new Map();
      postMessage(request, ...rest) {
        if (request.kind === 'solve') window.solveCalls++;
        if (request.kind === 'solve' || request.kind === 'mpcRecorded') this.kinds.set(request.id,request.kind);
        return super.postMessage(request,...rest);
      }
      set onmessage(listener) {
        super.onmessage = event => {
          const kind = this.kinds.get(event.data.id);
          if (event.data.kind === 'result' && kind && kind === window.holdMpcKind) {
            window.holdMpcKind = null;
            window.releaseMpc = () => { delete window.releaseMpc; listener.call(this,event); };
          } else listener.call(this,event);
        };
      }
    };
  });
  await page.locator('#files').setInputFiles(recording);
  await page.waitForFunction(name => document.querySelector('#fileSummary').textContent.includes(name), path.basename(recording), { timeout: 120000 });
  await page.locator('#seqInput').fill('727');
  await page.locator('#jumpSeq').click();
  await page.waitForFunction(() => document.querySelector('#seqInput').value === '727' && document.querySelector('#trajectoryModeSource').textContent.trim());
  await page.locator('[data-tab="solver"]').click();
  await page.waitForFunction(() => document.querySelector('#mpcRecordedTotal').title === String(.0006375194443112016));
  const recorded = (await exported()).recorded;
  assert.equal(await page.evaluate(()=>window.solveCalls),0);
  assert.equal(recorded.summary.workingSetRecalculations, 0); assert.equal(recorded.summary.attemptCount, 1);
  assert.equal(recorded.trajectory.length,31); assert.deepEqual(recorded.costComponents,{});
  assert(await page.locator('#solverResult table').evaluate(el=>el.getBoundingClientRect().right <= innerWidth));
  assert.equal(await page.locator('#mpcCostIteration').inputValue(), 'recorded');
  assert(await page.locator('#solverSvg').isEnabled());
  await page.locator('#compareAcado').check();
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => Number(document.querySelector('#mpcCostIteration').value)>0 &&
      document.querySelector('#mpcReferenceStatus').textContent.includes('ACADO/qpOASES'));
  const result = await exported();
  assert.deepEqual(result.recorded,recorded);
  assert.equal(result.comparison.reason,'口径未核实');
  const verification = await checkMpcCostTable(page, result);
  assert(await page.locator('#solverResult table').evaluate(el=>el.getBoundingClientRect().right <= innerWidth));
  assert.equal(Number(result.cycle.seq), 727);
  assert.equal(verification.iterations,result.summary.iterations);
  assert.equal(result.backend,'acados');
  assert.equal(result.validation.comparison.status,'unverified');
  assert.equal(result.validation.trace.length,4);
  assert(Math.abs(result.validation.reference.objective-.0006375201662712781)<1e-13);

  await page.locator('#solverIterations').fill('1');
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => document.querySelector('#mpcCostState').textContent === 'Iteration limit reached');
  assert.equal(await page.locator('#mpcCostIteration').inputValue(), '1');
  assert.equal(await page.locator('#mpcCostIteration option').count(), 2);
  const bounds = page.locator('#solverBounds');
  await page.locator('#mpcParameterFields > summary').click();
  await page.locator('#mpcParam-jerk').fill('0');
  assert.equal(JSON.parse(await bounds.inputValue()).r[0],0);
  assert.match(await page.locator('#mpcRunStatus').innerText(),/Parameters changed/);
  await page.locator('#mpcAdvanced > summary').click();
  await bounds.fill('{');
  assert(await page.locator('#mpcParamError').isVisible());
  assert.equal((await exported()).recorded.summary.objective,recorded.summary.objective);
  await bounds.fill('{"q":null,"r":null}');
  await bounds.fill(JSON.stringify({ ...JSON.parse(await bounds.inputValue()), jerkLower: 10, jerkUpper: 10 }));
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => document.querySelector('#mpcCostState').textContent.includes('Feedback failed'));
  assert.equal(await page.locator('#mpcCostBody tr').count(), 13);
  await jump(1510);
  await page.waitForFunction(() => document.querySelector('#mpcRecordedTotal').title === String(.0001109940332718514));
  assert.equal(await page.locator('#mpcCostIteration').inputValue(),'recorded');
  assert.equal(await page.locator('#mpcParam-jerkLower').inputValue(),'10');
  await page.locator('#solverReset').click();
  assert.equal(await page.locator('#mpcParam-jerkLower').inputValue(),'');
  assert.deepEqual(JSON.parse(await bounds.inputValue()),{q:null,r:null});
  await page.locator('#compareAcado').check();
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => Number(document.querySelector('#mpcCostIteration').value)>0 &&
      document.querySelector('#mpcReferenceStatus').textContent.includes('ACADO/qpOASES'));
  const second = await exported();
  assert(second.summary.success && second.backend==='acados');
  assert.equal(second.validation.trace.length,4);
  assert(Math.abs(second.validation.reference.objective-.013597919350884273)<1e-11);
  assert.equal(second.recorded.summary.objective,.0001109940332718514);
  assert.equal(second.comparison.reason,'口径未核实');
  await page.evaluate(()=>{window.holdMpcKind='solve';});
  await page.locator('#solverRun').click();
  await page.waitForFunction(()=>typeof window.releaseMpc==='function');
  await jump(727);
  await page.waitForFunction(()=>document.querySelector('#mpcRecordedTotal').title===String(.0006375194443112016));
  await page.evaluate(()=>window.releaseMpc());
  assert.equal(await page.locator('#mpcCostIteration').inputValue(),'recorded');
  await page.evaluate(()=>{window.holdMpcKind='mpcRecorded';});
  await jump(1510); await page.waitForFunction(()=>typeof window.releaseMpc==='function');
  await jump(727); await page.waitForFunction(()=>document.querySelector('#mpcRecordedTotal').title===String(.0006375194443112016));
  await page.evaluate(()=>window.releaseMpc());
  assert.equal(Number((await exported()).recorded.cycle.seq),727);
  await page.locator('#mpcParam-speed').fill('0'); await page.locator('#close').click();
  assert.equal(await page.locator('#mpcParam-speed').inputValue(),'');
  assert(await page.locator('#solverExport').isDisabled());
  return verification;
}
