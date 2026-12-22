import {t} from '../../base/i18n/i18n';
import {finite, num, validInterval, wrap} from '../../base/util';
import {errorInputs, errorMethod} from '../../components/analysis/statistics/control-errors';
import {degrees} from '../../components/analysis/heading/display';
import type {Fields} from '../../ui/chart-readout';
import type {PageState} from './page-state';

/** Only request inputs for expanded rows, using the same physical message links as the sampler. */
export async function controlInputs(state:PageState,id:string,key:string,add:Fields) {
  const bindings=state.profile.bindings;
  const data=await state.readInputs?.(id);
  if (!data || bindings!==state.profile.bindings) return;
  const {control,chassis,previousControl,previousChassis}=data;
  const rate=key.endsWith('RateError');
  const side=key.startsWith('front')?'front':'rear';
  const axle=/^(front|rear)/.test(key);
  const sources=errorInputs(key);
  if (axle && key.endsWith('SpeedError')) sources.push('chassisWalkingMode','finalController');
  if (rate && key==='bodyRateError' && control.values.bodyRateError!=null) sources.splice(1);
  for (const [label,frame] of [[t('控制消息'),control],[t('底盘消息'),chassis],
      [t('上一控制帧'),rate && previousControl],[t('上一底盘帧'),rate && previousChassis]] as const) {
    if (!frame) continue;
    const keys=sources.filter(name=>frame.values[name]!=null && bindings[name]);
    if (!keys.length) continue;
    add(label,[frame.file,frame.topic,frame.seq==null?'':'#'+frame.seq,finite(frame.stamp)?frame.stamp.toFixed(9)+' s':''].filter(Boolean).join(' · '));
    for (const name of keys) add(bindings[name].path,frame.values[name],bindings[name].unit);
  }
  const si=(values:typeof control.values|undefined,name:string)=>num(values,{path:name,unit:bindings[name]?.unit ?? ''});
  if (axle && key.endsWith('Error') && chassis) {
    const avg=(values:typeof control.values)=>{
      const l=si(values,side+'LeftAngle'),r=si(values,side+'RightAngle');
      return finite(l)&&finite(r)?(l+r)*degrees/2:undefined;
    };
    if (!key.endsWith('SpeedError')) add(t('左右轮实测均角'),avg(chassis.values),'°');
    if (rate && previousChassis && finite(chassis.stamp) && finite(previousChassis.stamp)) {
      const a=avg(chassis.values),b=avg(previousChassis.values),dt=chassis.stamp-previousChassis.stamp;
      add(t('底盘采样间隔'),dt,'s');
      if (finite(a)&&finite(b)&&validInterval(chassis.stamp,previousChassis.stamp,state.profile.sources.chassis.maxAge)) add('Δδ / Δt',(a-b)/dt,'°/s');
    }
  }
  if (rate && previousControl && !(key==='bodyRateError' && control.values.bodyRateError!=null)) {
    const a=si(control.values,'solveTime'),b=si(previousControl.values,'solveTime');
    const dt=key==='bodyRateError' && finite(a)&&finite(b)?a-b:
      finite(control.stamp)&&finite(previousControl.stamp)?control.stamp-previousControl.stamp:undefined;
    add(t('控制采样间隔'),dt,'s');
    if (key==='bodyRateError') {
      const now=si(control.values,'bodyError'),old=si(previousControl.values,'bodyError');
      if (finite(now)&&finite(old)) add('wrap(Δψ)',wrap(now-old)*degrees,'°');
    }
  }
  if (key.endsWith('Error')) add(t('计算方法'),t(key.endsWith('TrackingRateError')?
    '控制参考转角变化率减左右轮实测均角的变化率。':errorMethod(key)));
}
