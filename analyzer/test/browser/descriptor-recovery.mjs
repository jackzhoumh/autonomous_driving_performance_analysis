import assert from 'node:assert/strict';
import {useReleaseSelectors} from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);

export async function readResolutionReport(page, keyboard = false) {
  const section = page.locator('#conversionResolutions');
  if (!await section.isVisible()) return [];
  assert.equal(await section.evaluate(el => el.open), false);
  const styles = await page.evaluate(() => ['#conversionAdvanced > summary', '#conversionResolutionSummary'].map(selector => {
    const style = getComputedStyle(document.querySelector(selector));
    return [style.fontFamily, style.fontSize, style.fontWeight, style.color, style.cursor];
  }));
  assert.deepEqual(styles[0], styles[1]);
  const toggle = async summary => keyboard ? summary.press('Enter') : summary.click();
  await toggle(page.locator('#conversionResolutionSummary'));
  const summaries = page.locator('#conversionResolutionRows details > summary');
  for (const summary of await summaries.all()) await toggle(summary);
  return page.locator('#conversionResolutionRows').evaluate(container => {
    let source, output;
    const rows = [];
    for (const node of container.children) {
      if (node.tagName === 'STRONG') output = node.textContent;
      if (node.tagName === 'P') source = node.textContent;
      if (node.tagName !== 'DETAILS') continue;
      const lists = [...node.querySelectorAll('ul')].map(list => [...list.children].map(item => item.textContent));
      rows.push({source, output, summary: node.querySelector('summary').textContent,
        text: node.innerText, witnesses: lists[0], candidates: lists[1]});
    }
    return rows;
  });
}

export function compareResolutionReport(rows, entries) {
  assert.equal(rows.length, entries.length);
  for (const entry of entries) {
    const row = rows.find(r => r.source.endsWith((entry.inputIndex + 1) + ' · ' + entry.source) &&
      r.output.endsWith(' ' + entry.output) && r.summary.startsWith(entry.topic + ' · '));
    assert(row, JSON.stringify(entry));
    const proof = entry.evidence;
    assert(row.text.includes(entry.type));
    assert(row.text.includes('SHA-256 · ' + proof.schema_sha256));
    assert.match(row.summary, proof.method === 'payload' ? /自身消息判定|Matched its own messages/ : /同类型话题复用|Confirmed by same-type topics/);
    assert(row.summary.includes(' · ' + proof.message_count + ' '));
    assert.deepEqual(row.candidates, Object.entries(proof.candidates).map(([digest, topics]) => digest + ' · ' + topics.join(', ')));
    assert.equal(row.witnesses.length, Object.keys(proof.evidence_topics).length);
    for (const [topic, n] of Object.entries(proof.evidence_topics)) assert(row.witnesses.some(w => w.startsWith(topic + ' · ' + n + ' ')));
  }
}
