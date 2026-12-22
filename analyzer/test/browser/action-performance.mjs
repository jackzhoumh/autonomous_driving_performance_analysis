import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { projectDir } from '../../../build/paths.ts';

async function checkSources(page, language, evidence) {
  await page.locator('#settings-tab-sources').click();
  const roles = await page.locator('#sourceSettings .source-role').evaluateAll(labels => labels.map(label => {
    const style = getComputedStyle(label), canvas = document.createElement('canvas').getContext('2d');
    canvas.font = style.fontSize + ' ' + style.fontFamily;
    const rect = label.getBoundingClientRect();
    const parts = [...label.querySelectorAll('span')].flatMap(p => [...p.getClientRects()]);
    return { role: label.textContent, width: rect.width, five: canvas.measureText('WWWWW').width,
      lines: new Set(parts.map(p => Math.round(p.top))).size, fits: parts.every(p => p.left >= rect.left-1 && p.right <= rect.right+1) };
  }));
  assert(roles.some(r => r.role === 'cilqrMetrics') && roles.some(r => r.role === 'localization'));
  assert(roles.every(r => r.width + .5 >= r.five && r.lines > 0 && r.lines <= 2 && r.fits), JSON.stringify(roles));
  assert.equal(await page.locator('#src-control-type').inputValue(),'century.control.ControlCommand');
  await page.locator('#sourceSettings').evaluate(table=>table.scrollIntoView({block:'start'}));
  await page.locator('#settingsDialog').screenshot({ path:path.join(evidence,'source-role-width-' + language + '.png') });
  return { roles:roles.length, minWidth:Math.min(...roles.map(r => r.width)), fiveLetters:roles[0].five, maxLines:Math.max(...roles.map(r => r.lines)) };
}

async function checkLicenses(page, language, evidence) {
  await page.locator('#settings-tab-licenses').click();
  const licenses = page.locator('#thirdPartyLicenses');
  const entries = await licenses.locator('section').evaluateAll(sections => sections.map(s => ({
    name:s.querySelector('h3').dataset.jump, text:s.querySelector('pre').textContent,
  })));
  assert(entries.length > 10);
  assert.equal(new Set(entries.map(e=>e.name)).size,entries.length);
  const dividers = await licenses.locator('hr').evaluateAll(rules => rules.map(rule => {
    const st=getComputedStyle(rule);
    return rule.previousElementSibling?.tagName === 'SECTION' && rule.nextElementSibling?.tagName === 'SECTION' &&
      st.borderTopStyle === 'solid' && parseFloat(st.borderTopWidth) >= 3 && rule.getBoundingClientRect().width > 100;
  }));
  assert.equal(dividers.length, entries.length - 1); assert(dividers.every(Boolean));
  const manifest = JSON.parse(await fs.readFile(path.join(projectDir,'third_party/manifest.json'),'utf8'));
  const packages = JSON.parse(await fs.readFile(path.join(projectDir,'package-lock.json'),'utf8')).packages;
  // Standalone legal sections have their own source files. Their headings
  // are not npm package names, even when they contain spaces.
  const legal = new Map([
    ['Project · Apache-2.0', 'LICENSE'],
    ['Third-party notices & relinking', 'THIRD_PARTY_NOTICES.md'],
    ['GPL-3.0', 'LICENSES/GPL-3.0.txt'],
    ['LGPL-2.1', 'LICENSES/LGPL-2.1.txt'],
    ['LGPL-3.0', 'LICENSES/LGPL-3.0.txt'],
  ]);
  for (const label of legal.keys()) assert(entries.some(e => e.name === label), label);
  for (const entry of entries) {
    const split = entry.name.lastIndexOf(' ');
    let expected;
    if (legal.has(entry.name)) expected = await fs.readFile(path.join(projectDir,legal.get(entry.name)),'utf8');
    else if (split < 0) expected = await fs.readFile(path.join(projectDir,'third_party/notices',entry.name+'.txt'),'utf8');
    else {
      const name=entry.name.slice(0,split), version=entry.name.slice(split+1);
      const source=Object.keys(packages).find(key=>key.endsWith('/node_modules/'+name) && packages[key].version === version) ??
        Object.keys(packages).find(key=>key === 'node_modules/'+name && packages[key].version === version);
      assert(source,entry.name);
      const dir=path.join(projectDir,source), names=(await fs.readdir(dir,{withFileTypes:true})).filter(f=>f.isFile() && /^(?:licen[cs]e|copying|notice)(?:$|[.-])/i.test(f.name)).map(f=>f.name).sort();
      const texts=await Promise.all(names.map(file=>fs.readFile(path.join(dir,file),'utf8')));
      if (['lz4js','xz-decompress'].includes(name)) texts.push(await fs.readFile(path.join(projectDir,'third_party/notices',name+'.txt'),'utf8'));
      if (!texts.length) {
        const pinned=manifest.npm.find(item=>item.name===name && item.version===version);
        assert(pinned);
        texts.push(await fs.readFile(path.join(projectDir,'third_party',pinned.sourceDirectory,'../LICENSE'),'utf8'));
      }
      expected=texts.join('\n\n');
    }
    assert.equal(entry.text,expected.replace(/\r\n?/g,'\n'),entry.name);
  }
  const nav=page.locator('#settingsSectionNav');
  if (await nav.isVisible()) {
    const controls=await nav.getByRole('link').allTextContents();
    assert.deepEqual(controls.slice(1),entries.map(e=>e.name));
    await nav.getByRole('link',{name:'glog',exact:true}).press('Enter');
  }
  await licenses.locator('h3[data-jump="glog"]').evaluate(n=>n.scrollIntoView({block:'center'}));
  await page.locator('#settingsDialog').screenshot({path:path.join(evidence,'component-licenses-'+language+'.png')});
  return { components:entries.length, separators:dividers.length };
}

// Hold a real response after the Worker finishes. Other buttons must finish independently.
export async function checkActionPerformance(page, language, evidence, openLogs, readLogs) {
  await page.locator('#logDockButton').click();
  await page.locator('[data-tab="statistics"]').click();
  const label=await page.locator('#statsRun').innerText();
  await page.evaluate(()=>{window.holdActionStats=true;});
  await page.locator('#statsRun').press('Enter');
  await page.waitForFunction(()=>typeof window.releaseActionStats === 'function',undefined,{timeout:60000});
  const id=await page.evaluate(()=>window.heldActionId);
  assert(Number.isSafeInteger(id));
  await openLogs(page);
  const before=await readLogs(page);
  const worker=before.find(r=>r.context?.operation==='statistics' && r.context.actionId===id && r.notice.key==='分析任务完成。');
  assert(Number.isFinite(worker?.context.durationMs));
  assert(!before.some(r=>r.context?.operation==='button' && r.context.actionId===id));
  const sourceLayout=await checkSources(page,language,evidence);
  const licenseLayout=await checkLicenses(page,language,evidence);
  await page.locator('#settings-tab-logs').click();
  const actions=(await readLogs(page)).filter(r=>r.context?.operation==='button');
  assert(actions.some(r=>r.context.actionId>id && r.context.trigger==='pointer'));
  const heldMs=await page.evaluate(()=>window.releaseActionStats());
  await page.waitForFunction(id=>[...document.querySelectorAll('#logRows tr')].some(r=>r.textContent.includes('operation=button actionId='+id+' ')),id);
  const completed=(await readLogs(page)).filter(r=>r.context?.operation==='button' && r.context.actionId===id);
  assert.equal(completed.length,1);
  const sampleRow=page.locator('#logRows tr').filter({hasText:'operation=button actionId='+id+' '});
  await sampleRow.scrollIntoViewIfNeeded();
  await sampleRow.screenshot({path:path.join(evidence,'button-performance-'+language+'.png')});
  const result=completed[0].context;
  assert.equal(result.button,label);
  assert.equal(result.trigger,'keyboard'); assert.equal(result.key,'Enter'); assert.equal(result.outcome,'finished');
  assert(result.durationMs + 1 >= heldMs + worker.context.durationMs,JSON.stringify({result,heldMs,worker}));
  await page.locator('#profileCancel').click();
  await page.evaluate(()=>{window.holdActionStats=true;});
  await page.locator('#statsRun').click();
  await page.waitForFunction(()=>typeof window.releaseActionStats === 'function',undefined,{timeout:60000});
  const cancelledId=await page.evaluate(()=>window.heldActionId);
  await page.locator('#statsCancel').click();
  await page.evaluate(()=>window.releaseActionStats());
  await openLogs(page);
  const cancelled=(await readLogs(page)).filter(row=>row.context?.operation==='button' && row.context.actionId===cancelledId);
  assert.equal(cancelled.length,1);
  assert.equal(cancelled[0].context.outcome,'cancelled');
  await page.locator('#profileCancel').click();
  await page.locator('[data-tab="trajectory"]').click();
  await openLogs(page); await page.locator('#logFloatButton').click();
  return { action:label, durationMs:result.durationMs, heldMs, workerMs:worker.context.durationMs, ...sourceLayout,...licenseLayout };
}
