import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {upgradeFixture} from '../../../testing/fixtures/upgrade-fixture.ts';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {unlock} from './login.mjs';

const workbench = process.argv.includes('--workbench');
const workspace = workbench || process.argv.includes('--workspace');
const migration = workspace || process.argv.includes('--migration');
const evidenceDirectory = path.join(projectDir, 'artifacts', workspace ? 'antd-workspace-validation' :
    migration ? 'ant-design-validation' : 'refactor');
const [baseline, candidate = path.join(projectDir,releaseFilename)] = process.argv.slice(2)
    .filter(arg => !['--migration', '--workspace', '--workbench'].includes(arg));
if (!baseline) throw Error('Supply the pre-refactor release HTML');
const hash = item => createHash('sha256').update(JSON.stringify(item)).digest('hex');
const input = Buffer.from(await (await upgradeFixture(true)).arrayBuffer());
async function inspect(browser, file, locale, viewport) {
  const context = await browser.newContext({viewport, offline:true});
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.resolve(file)).href);
    await unlock(page,'page');
    if (locale==='en') {
      await chooseLanguage(page,'en');
      await page.locator('#theme').click();
    }
    const recording = migration && samples.resolve('sample-c.'+(locale==='en'?'record':'mcap'));
    const real = Boolean(recording && await fs.stat(recording).then(()=>true,()=>false));
    if (workspace && !real) throw Error('Configure the paired sample-c recordings in the local sample map.');
    await page.locator('#files').setInputFiles(real ? recording :
        {name:'comparison.mcap',mimeType:'application/octet-stream',buffer:input});
    const ready = () => page.waitForFunction(() => document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready',undefined,{timeout:120000});
    await ready();
    if (real) {
      await page.locator('#seqInput').fill('727'); await page.locator('#jumpSeq').click();
      await page.waitForFunction(()=>document.querySelector('#cycleSequence').textContent.includes('727'));
      await ready();
    }
    const exported = {};
    let mpc;
    const selection = await page.locator('#cycleSequence').innerText();
    const analysis = {};
    for (const tab of await page.locator('#tabs [data-tab]').all()) {
      const key=await tab.getAttribute('data-tab');
      await tab.click();
      await page.waitForFunction(() => document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready');
      if (migration && ['trajectory','heading','speed'].includes(key)) {
        const button = page.locator('#'+key+'Page .exports button').filter({hasText:'CSV'}).first();
        if (await button.count() && await button.isEnabled()) {
          const next = page.waitForEvent('download');
          await button.click();
          const bytes = await fs.readFile(await (await next).path());
          exported[key] = {bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
        }
      }
      if (workspace && real && key === 'solver') {
        await page.locator('#compareAcado').check();
        await page.locator('#solverRun').click();
        await page.waitForFunction(() => document.querySelector('#mpcReferenceStatus').textContent.includes('ACADO/qpOASES'));
        const download = page.waitForEvent('download');
        await page.locator('#solverExport').click();
        const run = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
        mpc = {sequence:run.cycle.seq, backend:run.backend, objective:run.summary.objective,
          referenceObjective:run.validation.reference.objective, iterations:run.summary.iterations,
          states:hash(run.states), controls:hash(run.controls), recorded:hash(run.recorded)};
      }
      analysis[key]=await page.evaluate(async id => {
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        const view=document.getElementById(id+'Page');
        return {text:view.innerText, controls:[...view.querySelectorAll('input,select')].map(c=>[c.value,c.checked,c.disabled]),
          geometry:[...view.querySelectorAll('svg')].map(svg=>[svg.getAttribute('viewBox'),[...svg.querySelectorAll('path,polyline')].map(p=>
            [p.getAttribute('d'),p.getAttribute('points'),getComputedStyle(p).stroke])])};
      },key);
      if (migration && key==='trajectorySequence') {
        const evidence=evidenceDirectory;
        await fs.mkdir(evidence,{recursive:true});
        const release=path.resolve(file)===path.resolve(baseline)?'baseline':'candidate';
        await page.screenshot({path:path.join(evidence,release+'-'+locale+'-trajectory.png'),animations:'disabled'});
      }
    }
    await page.locator('#settings').click();
    await unlock(page,'settings');
    const settings={};
    for (const key of ['profile','sources','signals','display','advanced','logs','licenses']) {
      const tab=page.locator('#settings-tab-'+key);
      await tab.click();
      if (key === 'signals') {
        await page.waitForFunction(() => document.querySelector('#bindingPreview')?.textContent.trim().length > 0);
      }
      if (key === 'logs') await page.waitForFunction(() => document.querySelector('#logScope').options.length > 0);
      settings[key]=await tab.evaluate((button,key)=>{
        const panel=document.getElementById(button.getAttribute('aria-controls'));
        // Log rows, live memory usage and event times are specific to the running session.
        const text=key==='logs'?[...panel.querySelectorAll('h2,h3,label,button')].map(el=>el.innerText):panel.innerText;
        return {text,controls:[...panel.querySelectorAll('input,select,textarea')].map(c=>[
          key === 'logs' && c === panel.querySelector('#logScope') ? c.selectedOptions[0]?.text : c.value, c.checked, c.disabled])};
      },key);
    }
    assert.deepEqual(errors,[]);
    if (workbench) {
      assert.deepEqual(Object.keys(analysis).sort(), ['trajectory','localizationPose','trajectorySequence','heading',
        'speed','controlErrors','faults','obstacles','statistics','runtimeState','timing','cilqrCost','solver'].sort());
    } else if (path.resolve(file) === path.resolve(baseline)) assert([10,11].includes(Object.keys(analysis).length));
    else assert.equal(Object.keys(analysis).length,12);
    return {analysis,settings,exported,mpc,selection,input:real ? path.basename(recording) : 'comparison.mcap'};
  } finally {await context.close();}
}

const temp=await fs.mkdtemp(path.join(os.tmpdir(),'adpa-equivalence-'));
let browser;
const result={};
let comparedPanels=0;
try {
  const executable = process.env.ANALYSIS_BROWSER_EXECUTABLE;
  const browserOptions = executable ? {executablePath: executable} : {channel:'msedge'};
  browser=await chromium.launch({...browserOptions,
    headless:true,env:{...process.env,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp}});
  for (const [locale,viewport] of [['zh-CN',{width:1440,height:1000}],['en',{width:390,height:844}]]) {
    const old=await inspect(browser,baseline,locale,viewport);
    const updated=await inspect(browser,candidate,locale,viewport);
    const digests={},changes={};
    for(const area of ['analysis','settings']) {
      for(const key of Object.keys(old[area])) {
        comparedPanels++;
        if (hash(updated[area][key]) !== hash(old[area][key])) {
          if (migration) {
            changes[area+'/'+key]=Object.keys(old[area][key]).filter(field=>
              hash(updated[area][key][field])!==hash(old[area][key][field]));
            continue;
          }
          const folder = path.join(projectDir,'artifacts/refactor');
          await fs.mkdir(folder,{recursive:true});
          await fs.writeFile(path.join(folder,'comparison-difference.json'),JSON.stringify({locale,area,key,before:old[area][key],after:updated[area][key]},null,2));
          assert.fail(locale+' '+area+'/'+key+' differs');
        }
        digests[area+'/'+key]=hash(updated[area][key]);
      }
    }
    if (migration) {
      assert.deepEqual(updated.selection,old.selection);
      assert.deepEqual(updated.exported,old.exported,'CSV from the same cycle and locale');
      assert(Object.keys(old.exported).length>=2,'No comparable CSV exports');
      if (workspace) {
        assert.equal(old.mpc?.sequence, 727);
        assert.deepEqual(updated.mpc, old.mpc);
        assert.deepEqual(Object.keys(updated.exported).sort(), ['heading','speed','trajectory']);
      }
    }
    result[locale]=migration ? {viewport,input:old.input,cycle:old.selection,identicalPanels:digests,
      changedPresentation:changes,identicalCsv:old.exported,identicalMpc:old.mpc} : {viewport,digests};
  }
  const out=evidenceDirectory;
  await fs.mkdir(out,{recursive:true});
  await fs.writeFile(path.join(out,'browser-equivalence.json'),JSON.stringify(result,null,2)+'\n');
  console.log(migration ? `Compared ${comparedPanels} baseline panels across both viewports, including selection and byte-identical CSV output.` :
    `Matched ${comparedPanels} baseline panels across both viewports.`);
} finally {await browser?.close(); await fs.rm(temp,{recursive:true,force:true});}
