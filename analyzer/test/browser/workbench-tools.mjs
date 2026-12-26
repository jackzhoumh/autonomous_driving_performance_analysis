import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {headingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {useReleaseSelectors} from './direct-entry.mjs';
import {chooseLanguage} from './choose-option.mjs';
import {waitForSettingsRecord} from './settings-record.mjs';

useReleaseSelectors(import.meta.url);
const browser=await chromium.launch({channel:'msedge',headless:true});
const bytes=Buffer.from(await headingMcap());
const paths=process.argv.slice(2);
try {
  for (const [i,html] of (paths.length ? paths : ['index.html','dist/index.html']).entries()) {
    const p=await browser.newPage({offline:true,viewport:{width:1440,height:1000},hasTouch:!!i});
    const $=s=>p.locator(s), errors=[];
    p.on('pageerror',e=>{console.error(e.message); errors.push(e.message);});
    p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url());});
    p.setDefaultTimeout(6500);
    const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const ready=()=>p.waitForFunction(()=>document.querySelector('#cycleLoadStatus')?.dataset.state==='ready');
    await p.goto(pathToFileURL(resolve(html)).href);
    await $('#import').waitFor();
    if (i) {await chooseLanguage(p,'en');await $('#theme').click();}
    await $('#files').setInputFiles({name:'run.mcap',mimeType:'application/octet-stream',buffer:bytes});
    await ready();
    const source = $('#timelineSignalSource');
    assert.equal(await source.inputValue(), 'control');
    assert.equal(await source.locator('option:checked').textContent(), i ? 'Control message' : '控制消息');
    const card=$('#trajectoryPage');
    const filter=card.locator('[data-series-filter]');
    await filter.locator('input').fill('trajectory.target');
    assert.equal(await card.locator('[data-signal]:visible').filter({has:p.locator('input:not(#fullPlanning)')}).count(),1);
    await filter.locator('button').nth(1).click();
    assert(!await $('#trajTarget').isChecked());
    assert(await $('#trajReference').isChecked());
    await filter.locator('button').nth(2).click();
    assert(await $('#trajTarget').isChecked());
    console.log('filter passed');
    await $('[data-tab="trajectorySequence"]').click();
    await ready();
    const compare=$('#trajectorySequencePage [data-compare-toolbar]');
    const mode=compare.locator('select').first();
    await mode.selectOption('3');
    const tiles=$('#trajectorySequencePage [data-compare-tile]');
    assert.equal(await tiles.count(),2);
    const boxA=await tiles.first().boundingBox(),boxB=await tiles.last().boundingBox();
    assert(boxB.x>boxA.x && Math.abs(boxB.y-boxA.y)<1);
    await compare.locator('input').check();
    const graph=$('#trajectoryXChart');
    await tiles.first().locator('[data-measure=toggle]').click();
    await graph.press('Home');await graph.press('Enter');
    await graph.press('End');await graph.press('Enter');
    const measurement=tiles.first().locator('[data-measure=results] output');
    assert.match(await measurement.innerText(),/B − A/);
    assert.equal(await graph.locator('[data-probe]').count(),2);
    const axis=chart=>chart.locator('text[data-zoom-axis=x]').allTextContents();
    const y=$('#trajectoryYChart'), origin=await axis(y);
    await tiles.first().locator('[data-chart-action=zoom]').click();
    await graph.evaluate(g=>{
      const r=g.getBoundingClientRect();
      g.dispatchEvent(new WheelEvent('wheel',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,deltaY:-80,bubbles:true,cancelable:true}));
    });
    await settle();
    assert.notDeepEqual(await axis(y),origin);
    assert.deepEqual(await axis(y),await axis(graph));
    await mode.selectOption('0');
    assert.deepEqual(await axis(y),origin);
    await $('#next').click();await ready();
    assert.equal(await graph.locator('[data-probe]').count(),0);
    console.log('compare, A/B and restore passed');
    await $('#workspaceLayout').click();
    const menu=$('[data-layout-menu]');
    await menu.getByText(i?'Compact':'紧凑',{exact:true}).click();
    await menu.getByText(i?'Cycle info':'周期信息',{exact:true}).click();
    await $('#analysisInspector').filter({hasText:'42'}).waitFor();
    await waitForSettingsRecord(p,'appearance',r=>r?.workbench?.mode==='compact');
    await $('#workspaceLayout').click();
    await $('[data-tab="trajectory"]').click();
    for (const [width,height] of [[1920,1080],[1366,768],[1440,1000],[1024,768],[768,1024],[390,844],[375,667],[320,568],[844,390],[650,844],[651,844],[991,844],[992,844],[1199,844],[1200,844],[1439,844],[1440,844]]) {
      await p.setViewportSize({width,height});await settle();
      const info=await p.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-innerWidth,nav:document.querySelector('#analysisNavigation').offsetHeight,
        rail:document.querySelector('#tabs [role=tablist]').ariaOrientation,
      }));
      assert(info.overflow<=1,JSON.stringify({width,height,info}));
      assert.equal(info.rail,width>=992?'vertical':'horizontal');
      if (width<=650 || height<=540) {
        assert(info.nav<=height*.35+1,JSON.stringify({width,height,info}));
        await $('#toggleTools').click();
        await $('#toggleTools').click();
        console.log(width,height,info.nav);
      }
    }
    assert.deepEqual(errors,[]);
    await p.reload();
    await $('#import').waitFor();
    assert.equal(await $('#analysisWorkspace').getAttribute('data-mode'),'compact');
    await p.close();
    console.log(html,'workspace modes, breakpoints and offline checks passed');
  }
} finally {await browser.close();}
