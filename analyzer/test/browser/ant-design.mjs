import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {projectDir,releaseFilename} from '../../../build/paths.ts';
import {chooseLanguage,chooseOption} from './choose-option.mjs';
import {unlock} from './login.mjs';
import {upgradeFixture} from '../../../testing/fixtures/upgrade-fixture.ts';
import {checkWorkbenchLayout} from './workbench-layout.mjs';

const results=[], evidence=path.join(projectDir,'artifacts/antd-workspace-validation');
const {dependencies} = JSON.parse(await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'));
const shots=path.join(projectDir,'output/playwright');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'adpa-migration-browser-'));
const browser=await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp}});
try {
  await Promise.all([fs.mkdir(evidence,{recursive:true}),fs.mkdir(shots,{recursive:true})]);
  for (const [directory,locale,width,height,format] of [['','zh-CN',1440,1000,'mcap'],['dist','en',390,844,'record']]) {
    const context=await browser.newContext({viewport:{width,height},offline:true,hasTouch:width<600});
    try {
      const page=await context.newPage(),errors=[],network=[];
      page.on('pageerror',error=>errors.push(error.message));
      context.on('request',req=>{if (/^https?:/.test(req.url())) network.push(req.url());});
      await page.goto(pathToFileURL(path.join(projectDir,directory,releaseFilename)).href);
      await unlock(page,'page');
      if (locale==='en') {await chooseLanguage(page,'en');await page.locator('#theme').click();}
      const layout = await checkWorkbenchLayout(page, {width, height, locale, shots});
      const basename='sample-c.'+format;
      const capture=samples.resolve(basename);
      const real=capture && await fs.stat(capture).then(()=>true,()=>false);
      if (real) await page.locator('#files').setInputFiles(capture);
      else await page.locator('#files').setInputFiles({name:'selectors.mcap',mimeType:'application/octet-stream',buffer:Buffer.from(await (await upgradeFixture(true)).arrayBuffer())});
      async function ready() {
        await page.waitForFunction(()=>['ready','failed'].includes(document.querySelector('#cycleLoadStatus')?.dataset.state),
          undefined,{timeout:150000});
        assert.equal(await page.locator('#cycleLoadStatus').getAttribute('data-state'),'ready',await page.locator('#error').getAttribute('title')??'');
      }
      await ready();
      const inputWidths=await page.locator('#cycleControls input').evaluateAll(inputs=>inputs.map(input=>{
        const box=input.getBoundingClientRect();
        return {em:box.width/parseFloat(getComputedStyle(input).fontSize),right:box.right};
      }));
      assert(inputWidths.length===2 && inputWidths.every(i=>i.em<=8.1 && i.right<=width),JSON.stringify(inputWidths));
      if (real) {
        await page.locator('#seqInput').fill('727');await page.locator('#jumpSeq').click();
        await page.waitForFunction(()=>document.querySelector('#cycleSequence').textContent.includes('727'));
        await ready();
      }
      const cycleBeforeNavigation = await page.locator('#cycleSequence').innerText();
      await page.locator('#analysis-tab-trajectory').press(width < 600 ? 'ArrowRight' : 'ArrowDown');
      await page.locator('#localizationPosePage').waitFor();
      assert.equal(await page.locator('#cycleSequence').innerText(), cycleBeforeNavigation);
      const tabs=[],panels=[];
      for (const tab of await page.locator('#tabs [data-tab]').all()) {
        const key=await tab.getAttribute('data-tab');
        await tab.click();await ready();
        const panel=page.locator('#'+key+'Page');
        assert(await panel.isVisible());
        tabs.push(await tab.textContent());
        if (key==='trajectorySequence' && real) {
          assert((await page.locator('#trajectorySequenceChart svg path').count())>0);
          await page.screenshot({path:path.join(shots,'ant-trajectories-'+width+'.png')});
        }
        if (key==='runtimeState') {
          await panel.locator('[data-part="runtimeStateDiagram"] svg [data-state]').first().waitFor();
          assert(await panel.locator('[data-part="runtimeStateDiagram"] [data-state][tabindex="0"]').count());
          await page.locator('#stateMachineComponent > summary').click();
          await page.locator('#stateComponentOptions input[value="planning"]').check();
          const planning=panel.locator('[data-component="planning"] [data-part="runtimeStateDiagram"]');
          await planning.locator('[data-state="DEFAULT"]').waitFor();
          assert.equal(await planning.locator('[data-state]').count(),9);
          assert.equal(await planning.locator('.state-edge.disabled-guard').count(),4);
          const defaultState = planning.locator('[data-state="DEFAULT"]');
          await defaultState.focus();
          const details = panel.locator('[data-state-detail="DEFAULT"]:visible');
          await details.waitFor();
          assert((await details.innerText()).includes('ADCTrajectory::DEFAULT'));
          await defaultState.press('Escape');
          const smallest=await planning.locator('[data-state] text > tspan:first-child').evaluateAll(titles=>
            Math.min(...titles.map(title=>parseFloat(getComputedStyle(title).fontSize)*title.getScreenCTM().a)));
          assert(smallest>=11.995,'Rendered state text in CSS pixels: '+smallest);
          await page.locator('#stateComponentOptions input[value="planning"]').uncheck();
          await page.locator('#stateMachineComponent > summary').press('Escape');
        }
        if(key==='faults') assert(await page.locator('#faultBody table').count());
      }
      assert.equal(tabs.length,13);
      let solver;
      if(real) {
        await page.locator('#compareAcado').check();
        await page.locator('#solverRun').click();
        await page.waitForFunction(()=>document.querySelector('#mpcReferenceStatus').textContent.includes('ACADO/qpOASES'));
        const pending=page.waitForEvent('download');await page.locator('#solverExport').click();
        const data=JSON.parse(await fs.readFile(await (await pending).path(),'utf8'));
        assert.equal(data.backend,'acados');assert(data.summary.success);
        assert.equal(data.validation.comparison.status,'unverified');
        solver={sequence:data.cycle.seq,acados:data.summary.objective,acado:data.validation.reference.objective,
          iterations:data.summary.iterations,comparison:data.validation.comparison};
        assert.equal(String(solver.sequence),'727');
      }
      await chooseOption(page,page.locator('#registeredModel'),'double-integrator','double-integrator');
      const model=page.locator('#modelRegistration');
      await page.waitForFunction(()=>document.querySelector('#modelRegistration textarea')?.value.includes('weights'));
      const parameters=model.locator('textarea');
      const stages=JSON.parse(await parameters.inputValue());
      stages.slice(0,-1).forEach(stage=>Object.assign(stage,{lbu:[-2],ubu:[2]}));
      await parameters.fill(JSON.stringify(stages));
      for(const name of ['position','velocity']) await model.getByRole('spinbutton',{name,exact:true}).fill('0');
      await page.locator('#compareAcado').check();
      assert.deepEqual(JSON.parse(await parameters.inputValue()),stages);
      await model.getByRole('button',{name:locale==='en'?'Recalculate':'重新计算'}).click();
      await model.getByText(locale==='en'?'Solve succeeded':'求解成功',{exact:true}).first().waitFor({timeout:30000});
      const downloaded=page.waitForEvent('download');
      await model.getByRole('button',{name:/JSON/}).click();
      const custom=JSON.parse(await fs.readFile(await (await downloaded).path(),'utf8'));
      assert.equal(custom.run.final.objective,0);assert.equal(custom.reference.objective,0);
      assert.equal(custom.reference.trace.at(-1).feedback,0);
      assert.equal(custom.comparison.status,'unverified');
      await page.locator('#settings').click();await unlock(page,'settings');
      const hasMascot = (await page.locator('#settings-tab-mascot').count()) > 0;
      const settingsTabKeys = hasMascot
        ? ['profile','sources','signals','display','mascot','advanced','logs','licenses']
        : ['profile','sources','signals','display','advanced','logs','licenses'];
      for (const key of settingsTabKeys) {
        const tab=page.locator('#settings-tab-'+key);await tab.click();
        const panel=page.locator('#'+await tab.getAttribute('aria-controls'));
        assert(await panel.isVisible());panels.push(await tab.innerText());
        if (key==='display') assert.equal(await page.locator('#tabVisibility tbody tr[data-row-key]').count(),13);
        if (key === 'licenses') {
          const notices = await panel.innerText();
          for (const name of ['antd ' + dependencies.antd, 'acados', 'libzip', 'protocompile', 'Abseil', 'utf8_range']) {
            assert(notices.includes(name), 'Missing release notice for ' + name);
          }
          assert.equal(notices.includes('Live2D Cubism SDK for Web · Framework'), hasMascot);
        }
      }
      await page.keyboard.press('Escape');
      assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
      results.push({directory,locale,width,height,layout,input:real?basename:'fixture',browser:browser.version(),cycles:await page.locator('#cycleCount').innerText(),tabs,panels,solver,
        custom:{model:custom.model.id,acados:custom.run.final.objective,acado:custom.reference.objective,status:custom.comparison.status},
        externalRequests:network.length,pageErrors:errors.length});
      await fs.writeFile(path.join(evidence,'browser.json'),JSON.stringify(results,null,2)+'\n');
      console.log(locale,width,`13 analysis + ${settingsTabKeys.length} settings; solver and offline resources checked`);
    } finally {await context.close();}
  }
} finally {await browser.close();await fs.rm(temp,{recursive:true,force:true});}
