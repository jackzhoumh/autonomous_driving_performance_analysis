import {finite, get, lowerBound, num} from '../../base/util';
import {yieldTask} from '../../base/yield-task';
import {gearDirection} from '../../components/analysis/heading/display';
import {buildPoseCurves, fluFromRfu, normalizedQuaternion, poseAngularKeys, poseAttitude, poseAxes, poseBinding, poseEuler,
  poseSteeringKeys, poseVelocityKeys, validPoseDuration, type ChassisPoseFrame, type LocalizationPoseFrame,
  type LocalizationPoseWindow, type MotionFrame, type PoseField, type PosePoint} from '../../components/analysis/localization/pose';
import type {AnalysisProfile, Binding, IndexedMessage, Message, TimelineFrame} from '../../components/contracts/types';
import type {RecordedFile} from '../../components/recording/readers';
import {compareRecordingRefs, timeWindow} from '../../components/recording/time-index';
import {message, UiError} from '../../base/i18n/i18n';

const orientationFields = ['pose.orientation.qx', 'pose.orientation.qy', 'pose.orientation.qz', 'pose.orientation.qw'];
const mapOmegaFields = ['pose.angular_velocity.x', 'pose.angular_velocity.y', 'pose.angular_velocity.z'];
const stockOmegaFields = ['pose.angular_velocity_vrf.x', 'pose.angular_velocity_vrf.y', 'pose.angular_velocity_vrf.z'];
const headerModule = 'header.module_name';
const measurementClock = 'measurement_time';
const chassisKeys = [...poseSteeringKeys, 'localizationChassisSpeed', 'localizationChassisGear'];
const vectorFrame = (bindings: readonly Binding[]) => {
  const frame = bindings[0]?.frame;
  if ((frame === 'ego' || frame === 'map') && bindings.every(binding => binding.frame === frame)) return frame;
};

function finiteField(raw: Message, path: string): number | undefined {
  const value = get(raw, path);
  return finite(value) ? value : undefined;
}

function field(raw: Message, path: string, unit = ''): PoseField {
  const value = get(raw, path);
  return {path, unit, value: finite(value) || typeof value === 'string' && value.trim() ? value : undefined};
}

function readPose(raw: Message, profile: AnalysisProfile, motion: MotionFrame, simControl: boolean) {
  const pose: PosePoint = {t: motion.t, sample: motion, values: {}, evidence: {}};
  const nativeQuaternion = normalizedQuaternion(orientationFields.map(path => finiteField(raw, path)));
  const quaternion = nativeQuaternion && (simControl ? fluFromRfu(nativeQuaternion) : nativeQuaternion);
  const angles = quaternion && poseEuler(quaternion);
  for (const axis of poseAxes) {
    const binding = profile.bindings[poseBinding[axis]]!;
    const value = num(raw, binding);
    if (finite(value)) {
      pose.values[axis] = value;
      pose.evidence![axis] = {path: binding.path, unit: binding.unit, value: Number(get(raw, binding.path))};
      continue;
    }
    if (!binding.path || axis === 'x' || axis === 'y' || axis === 'z') continue;
    const heading = axis === 'yaw' ? finiteField(raw, 'pose.heading') : undefined;
    const fallback = heading ?? angles?.[axis];
    if (!finite(fallback)) continue;
    pose.values[axis] = fallback;
    pose.evidence![axis] = {path: heading === undefined ? 'pose.orientation (qx, qy, qz, qw)' : 'pose.heading',
      unit: 'rad', value: fallback, converted: true,
      inputs: heading === undefined ? orientationFields.map(path => field(raw, path)) : undefined};
  }
  const publishedAttitude = poseAttitude(pose.values);
  pose.attitude = publishedAttitude ?? quaternion;
  if (!publishedAttitude && quaternion) pose.attitudeInputs = orientationFields.map(path => field(raw, path));
  return {pose, attitude: pose.attitude};
}

function readChassisFrame(raw: Message, profile: AnalysisProfile, frame: MotionFrame): ChassisPoseFrame {
  const [fl, fr, rl, rr] = poseSteeringKeys.map(key => num(raw, profile.bindings[key]));
  const measured = num(raw, profile.bindings.localizationChassisSpeed);
  const direction = gearDirection(get(raw, profile.bindings.localizationChassisGear!.path));
  const speed = measured === undefined || measured === 0 ? measured
    : direction === 'reverse' ? -Math.abs(measured) : measured;
  const fields = chassisKeys.map(key => {
    const {path, unit} = profile.bindings[key]!;
    return field(raw, path, unit);
  });
  return {...frame, fields, speed, front: finite(fl) && finite(fr) ? (fl + fr) / 2 : undefined,
    rear: finite(rl) && finite(rr) ? (rl + rr) / 2 : undefined};
}

export class LocalizationPoseSession {
  private readonly localization: Map<number, Map<string, IndexedMessage[]>>;
  private readonly chassis: Map<number, Map<string, IndexedMessage[]>>;
  private readonly localizationPaths: readonly string[];
  private readonly chassisPaths: readonly string[];

  constructor(private readonly files: RecordedFile[], private readonly profile: AnalysisProfile,
    private readonly origin: bigint, roles: ReadonlyMap<string, IndexedMessage[]>) {
    this.localization = this.streams(roles.get('localization') ?? []);
    this.chassis = this.streams(roles.get('chassis') ?? []);
    const paths = (keys: readonly string[], more: readonly string[] = []) => Object.freeze([...new Set([
      ...keys.map(key => this.profile.bindings[key]?.path), ...more,
    ].filter((value): value is string => !!value))]);
    this.localizationPaths = paths([...Object.values(poseBinding), ...poseVelocityKeys, ...poseAngularKeys],
      [...orientationFields, ...mapOmegaFields, measurementClock, headerModule, 'pose.heading']);
    this.chassisPaths = paths(chassisKeys);
  }

  private streams(refs: IndexedMessage[]) {
    const files = new Map<number, Map<string, IndexedMessage[]>>();
    for (const ref of refs) {
      let streams = files.get(ref.file);
      if (!streams) files.set(ref.file, streams = new Map());
      let stream = streams.get(ref.channel);
      if (!stream) streams.set(ref.channel, stream = []);
      stream.push(ref);
    }
    for (const streams of files.values()) for (const stream of streams.values()) stream.sort(compareRecordingRefs);
    return files;
  }

  private time(ref: IndexedMessage) { return Number(ref.time - this.origin) / 1e9; }

  private async frames(refs: IndexedMessage[], role: 'localization' | 'chassis', start: number, end: number,
    cancelled: () => boolean) {
    const paths = role === 'localization' ? this.localizationPaths : this.chassisPaths;
    const [first, after] = timeWindow(refs, start, end, ref => this.time(ref));
    const file = this.files[refs[0]!.file]!;
    const frames: {raw: Message; motion: MotionFrame}[] = [];
    // A predecessor and a successor support interpolation at the window bounds.
    for (let i = Math.max(0, first - 1); i < Math.min(refs.length, after + 1); i++) {
      if ((i - Math.max(0, first - 1)) % 128 === 0) {
        await yieldTask();
        if (cancelled()) return [];
      }
      const ref = refs[i]!;
      let raw: Message;
      try { raw = await file.projectedMessage(ref, paths); } catch { raw = {}; }
      const measured = role === 'localization' ? finiteField(raw, measurementClock) : undefined;
      const t = this.time(ref);
      const clock = measured ?? ref.stamp ?? t;
      const clockPath = measured !== undefined ? measurementClock : ref.stamp !== undefined
        ? this.profile.sources[role]!.timestamp : 'log_time';
      frames.push({raw, motion: {t, clock, clockPath, id: ref.id, seq: ref.seq,
        partition: lowerBound(file.skippedBlocks, ref.chunk, block => block)}});
    }
    return frames;
  }

  async read(cursor: TimelineFrame, role: string, duration: number, cancelled: () => boolean): Promise<LocalizationPoseWindow> {
    const start = cursor.t;
    const end = validPoseDuration(duration) ? Number(BigInt(cursor.logNs) + BigInt(Math.round(duration * 1e9)) - this.origin) / 1e9 : NaN;
    if (!finite(end) || end <= start) throw new UiError(message('请输入有效的正数时长（秒）。'));
    const file = this.files[cursor.file];
    const result: LocalizationPoseWindow = {start, end, file: file?.file.name ?? '', streams: []};
    const localization = this.localization.get(cursor.file);
    if (!file || !localization) return result;
    const chassis = this.chassis.get(cursor.file);
    const topic = (channel: string) => file.channels.get(channel)?.topic ?? channel;
    // Never splice overlapping messages from separate physical channels into one integration.
    const configuredChassis = this.profile.sources.chassis?.topics ?? [];
    const chassisChoices = [...(chassis?.keys() ?? [])].filter(channel => {
      const stream = chassis!.get(channel)!;
      return this.time(stream[0]!) <= end && this.time(stream.at(-1)!) >= start;
    });
    const chassisChannel = role === 'chassis' && cursor.channel && chassis?.has(cursor.channel) ? cursor.channel
      : configuredChassis.map(name => chassisChoices.find(channel => topic(channel) === name)).find(Boolean) ?? chassisChoices[0];
    const chassisFrames = chassisChannel ? (await this.frames(chassis!.get(chassisChannel)!, 'chassis', start, end, cancelled))
      .map(({raw, motion}) => readChassisFrame(raw, this.profile, motion)) : [];
    const velocityBindings = poseVelocityKeys.map(key => this.profile.bindings[key]!);
    const omegaBindings = poseAngularKeys.map(key => this.profile.bindings[key]!);
    const defaultOmega = omegaBindings.every((binding, i) => binding.path === stockOmegaFields[i] && binding.frame === 'ego' && binding.unit === 'rad/s');
    for (const [channel, refs] of localization) {
      if (cancelled()) return result;
      if (role === 'localization' && cursor.channel && channel !== cursor.channel) continue;
      const decoded = await this.frames(refs, 'localization', start, end, cancelled);
      const frames = decoded.map(({raw, motion}): LocalizationPoseFrame => {
        const simControl = get(raw, headerModule) === 'SimControl';
        const simulatedOmega = simControl && defaultOmega;
        const fields = velocityBindings.map(binding => field(raw, binding.path, binding.unit)).concat(simulatedOmega
          ? mapOmegaFields.map(path => field(raw, path, 'rad/s'))
          : omegaBindings.map(binding => field(raw, binding.path, binding.unit)));
        return {...motion, ...readPose(raw, this.profile, motion, simControl), fields,
          velocity: velocityBindings.map(binding => num(raw, binding)) as LocalizationPoseFrame['velocity'],
          velocityFrame: vectorFrame(velocityBindings),
          omega: (simulatedOmega ? mapOmegaFields.map(path => finiteField(raw, path))
            : omegaBindings.map(binding => num(raw, binding))) as LocalizationPoseFrame['omega'],
          omegaFrame: simulatedOmega ? 'map' : vectorFrame(omegaBindings),
          omegaPaths: simulatedOmega ? mapOmegaFields : omegaBindings.map(binding => binding.path),
        };
      });
      const built = buildPoseCurves(frames, chassisFrames, start, end, cursor.id, {
        localizationGap: this.profile.sources.localization!.maxAge,
        chassisGap: this.profile.sources.chassis?.maxAge ?? 0,
        frontLength: this.profile.defaults.frontLength, rearLength: this.profile.defaults.rearLength,
      });
      result.streams.push({...built, channel, topic: topic(channel), chassisTopic: chassisChannel ? topic(chassisChannel) : undefined,
        localizationClocks: [...new Set(frames.map(frame => frame.clockPath))],
        chassisClocks: [...new Set(chassisFrames.map(frame => frame.clockPath))],
        angularPaths: [...new Set(frames.flatMap(frame => frame.omegaPaths))],
      });
    }
    return result;
  }
}
