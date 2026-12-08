import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_PROFILE} from '../../common/profile';
import {chapters} from './manual';
import {signalArticle, signalDictionary} from './signals';

test('every configured binding and help chapter has a searchable bilingual entry',()=>{
  const entries=signalDictionary(DEFAULT_PROFILE);
  const ids=new Set(entries.map(item=>item.id));
  assert.equal(ids.size,entries.length);
  for(const key of Object.keys(DEFAULT_PROFILE.bindings)) assert(ids.has('binding.'+key),key);
  for(const entry of [...entries,...chapters,...chapters.flatMap(c=>c.entries)]) {
    assert(entry.title.every(Boolean) && entry.body.every(Boolean),entry.id);
    assert(!/[\u4e00-\u9fff]/.test(entry.title[1]+entry.body[1]),entry.id);
  }
  const articles=chapters.flatMap(c=>[c,...c.entries]);
  assert.equal(new Set(articles.map(a=>a.id)).size,articles.length);
});
test('dictionary follows applied parent paths, topics, raw units and custom timing fields',()=>{
  const profile=structuredClone(DEFAULT_PROFILE);
  profile.sources.planning.topics=['/test/plan'];
  profile.bindings.planningPoints.path='nodes';
  profile.bindings.planSpeed.path='signed_speed';
  profile.timingSignals=[{component:'Lab',group:'control',label:'Sensor delay',topic:'/lab',path:'delay_us',unit:'us'}];
  const speed=signalArticle(profile,'speed.planning')!;
  assert.match(speed.body[1],/\/test\/plan · nodes\[\]\.signed_speed \[m\/s\]/);
  const field=signalArticle(profile,'binding.planSpeed')!;
  assert.match(field.body[0],/nodes\[\]\.signed_speed/);
  assert(signalDictionary(profile).some(item=>item.body[1].includes('/lab · delay_us') && item.body[1].includes('us → ms')));
  assert.match(signalArticle(profile,'speed.integrated')!.body[0],/½jᵢΔt²/);
  assert.match(signalArticle(profile,'metric.frontCommandAngleError')!.body[1],/consumed left\/right/);
  assert.match(signalArticle(profile,'metric.frontTrackingError')!.body[1],/front_steering_angle_error_rad \[rad\]/);
});
