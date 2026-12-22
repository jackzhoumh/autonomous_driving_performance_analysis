import {finite, lowerBound, num} from '../../base/util';
import {yieldTask} from '../../base/yield-task';
import {controlDirection} from '../../components/analysis/heading/display';
import {associatedLocalization, publishedBody} from '../../components/analysis/localization/vehicle-poses';
import type {AnalysisProfile, CycleSnapshot, HeadingDirection, IndexedMessage} from '../../components/contracts/types';
import type {RecordedFile} from '../../components/recording/readers';
import {compareRecordingRefs, timeWindow} from '../../components/recording/time-index';

export interface LocalizationHeadingSample {
  id: string;
  seq?: number | string;
  time: number;
  clock: string;
  t: number;
  angle?: number;
  path?: string;
  unit?: string;
  breakBefore: boolean;
}

export interface LocalizationHeadingWindow {
  start?: number;
  direction?: HeadingDirection;
  file?: string;
  channel?: string;
  topic?: string;
  issue?: string;
  samples: LocalizationHeadingSample[];
}

type Entry = {ref: IndexedMessage; time: number; partition: number; order: number};

/** The sample clock is independent of MCAP arrival time. Keep each physical channel isolated. */
export class LocalizationHeadingIndex {
  private streams = new Map<number, Map<string, Entry[]>>();

  constructor(private profile: AnalysisProfile, private files: RecordedFile[], refs: IndexedMessage[]) {
    for (const ref of refs) {
      const time = ref.inspectionPose?.measured ? ref.inspectionPose.t : ref.stamp;
      if (!finite(time)) continue;
      let channels = this.streams.get(ref.file);
      if (!channels) this.streams.set(ref.file, channels = new Map());
      let samples = channels.get(ref.channel);
      if (!samples) channels.set(ref.channel, samples = []);
      const partition = lowerBound(files[ref.file].skippedBlocks, ref.chunk, block => block);
      samples.push({ref, time, partition, order: samples.length});
    }
    for (const channels of this.streams.values()) {
      for (const samples of channels.values()) {
        samples.sort((a, b) => a.time - b.time || compareRecordingRefs(a.ref, b.ref));
      }
    }
  }

  async read(cycle: CycleSnapshot, cancelled: () => boolean): Promise<LocalizationHeadingWindow | undefined> {
    // meta.solve can be the control publication timestamp. Only the recorded solve time is t = 0.
    const start = cycle.trajectorySources.target.timeBase;
    const b = this.profile.bindings, config = this.profile.sources.localization;
    const direction = controlDirection(cycle.headingDisplay.controlGear, num(cycle.raw, b.initialSpeed));
    const result: LocalizationHeadingWindow = {start, direction, samples: []};
    if (!finite(start)) return {...result, issue: '缺少求解时间，无法对齐实录航向。'};
    const association = associatedLocalization(cycle);
    const fileIndex = association?.fileIndex ?? cycle.meta.file;
    const file = this.files[fileIndex], channels = this.streams.get(fileIndex);
    const channel = association?.channel ?? (channels?.size === 1 ? channels.keys().next().value : undefined);
    const stream = channel && channels?.get(channel);
    if (!stream || !config) return {...result, issue: '没有可唯一确定的定位通道或有效采样时间。'};
    result.channel = channel;
    result.topic = file.channels.get(channel)?.topic;
    result.file = file.file.name;
    const [first, end] = timeWindow(stream, start, start + cycle.horizon, s => s.time);
    const mapping = b.localizationBodyHeading;
    const paths = [mapping.path, b.localizationPoseYaw.path].filter(Boolean);
    for (let i = first; i < end; i++) {
      if ((i - first) % 128 === 0) {
        if (i > first) await yieldTask();
        if (cancelled()) return;
      }
      const {ref, time, order, partition} = stream[i], prior = stream[i - 1];
      const cached = ref.inspectionPose?.heading;
      let value;
      if (mapping.path === 'pose.heading' && mapping.frame === 'map' && mapping.unit === 'rad' && finite(cached)) {
        value = {angle: cached, binding: mapping};
      } else {
        const raw = await file.projectedMessage(ref, paths).catch(() => undefined);
        value = publishedBody(raw, b);
      }
      result.samples.push({id: ref.id, seq: ref.seq, time, clock: ref.inspectionPose?.measured ? 'measurement_time' : config.timestamp,
        t: time - start, angle: value?.angle, path: value?.binding.path, unit: value?.binding.unit,
        breakBefore: i > first && (order !== prior.order + 1 || partition !== prior.partition ||
          time <= prior.time || time - prior.time > config.maxAge)});
    }
    if (!result.samples.some(p => finite(p.angle))) result.issue = '预测域内没有实录定位车身航向角。';
    return result;
  }
}
