import {finite, lowerBound} from '../../../base/util';
import {multiplyPoseAttitudes, normalizedQuaternion, poseAttitude, poseAxes, poseEuler, poseSources, rotatePoseVector,
  type PoseAnchor, type PoseAxis, type PosePoint, type PoseSource, type PoseStream, type PoseValues, type Quaternion} from './pose';

export interface PoseOrigin {
  stream: PoseStream;
  position: [number, number, number];
  inverse: Quaternion;
}

export interface DisplayPosePoint {
  point: PosePoint;
  values: PoseValues;
  projected: boolean;
}

export interface DisplayPoseStream {
  stream: PoseStream;
  points: Record<PoseSource, DisplayPosePoint[]>;
}

export function poseDisplayOrigin(streams: readonly PoseStream[], topics: readonly string[], channel?: string) {
  const rank = (topic: string) => {
    const index = topics.indexOf(topic);
    return index < 0 ? topics.length : index;
  };
  const candidates = streams.filter(stream => channel === undefined || stream.channel === channel)
    .sort((a, b) => rank(a.topic) - rank(b.topic));
  let missing: PoseAxis[] | undefined;
  for (const stream of candidates) {
    const initial = stream.anchor?.values ?? {};
    const position = [initial.x, initial.y, initial.z] as const;
    const attitude = stream.anchor?.attitude ?? poseAttitude(initial);
    if (position.every(finite) && attitude) {
      const [x, y, z, w] = attitude;
      const origin: PoseOrigin = {stream, position: [...position] as PoseOrigin['position'], inverse: [-x, -y, -z, w]};
      return {origin, missing: []};
    }
    missing ??= poseAxes.filter(axis => {
      if (axis === 'x' || axis === 'y' || axis === 'z') return !finite(initial[axis]);
      return !attitude && !finite(initial[axis]);
    });
  }
  return {origin: undefined, missing: missing ?? [...poseAxes]};
}

export function projectPose(point: PosePoint, source: PoseSource, origin: PoseOrigin, anchor?: PoseAnchor): PoseValues {
  const state = point.values;
  const planar = source === 'chassis';
  const initialAngles = planar && anchor?.attitude ? poseEuler(anchor.attitude) : undefined;
  const nativeAttitude = planar ? poseAttitude({yaw: state.yaw, pitch: anchor?.values.pitch ?? initialAngles?.pitch,
    roll: anchor?.values.roll ?? initialAngles?.roll})
    : point.attitude ?? poseAttitude(state);
  const relative = nativeAttitude && normalizedQuaternion(multiplyPoseAttitudes(origin.inverse, nativeAttitude));
  const localAngles = relative ? poseEuler(relative) : {};
  const delta = (value: number | undefined, reference: number) => finite(value) ? value - reference : undefined;
  const [x, y, z] = rotatePoseVector(origin.inverse, [delta(state.x, origin.position[0]), delta(state.y, origin.position[1]),
    delta(planar ? anchor?.values.z : state.z, origin.position[2])]);
  return planar ? {x, y, yaw: localAngles.yaw} : {x, y, z, ...localAngles};
}

export function displayPoseStreams(streams: readonly PoseStream[], origin?: PoseOrigin): DisplayPoseStream[] {
  return streams.map(stream => ({stream, points: Object.fromEntries(poseSources.map(source =>
    [source, stream.curves[source].points.map(point => ({point, projected: !!origin,
      values: origin ? projectPose(point, source, origin, stream.anchor) : point.values}))])) as DisplayPoseStream['points']}));
}

/** An exact point retains its evidence even if its displayed quantity is missing. */
export function nearestPosePoint(points: readonly DisplayPosePoint[], t: number, axis?: PoseAxis, preferred?: PosePoint) {
  const index = lowerBound(points, t, sample => sample.point.t);
  const right = points[index], left = points[index - 1];
  if (right?.point.t === t) {
    for (let i = index; points[i]?.point.t === t; i++) if (points[i]!.point === preferred) return points[i];
    return right;
  }
  const valid = (sample: DisplayPosePoint) => axis === undefined ? Object.values(sample.values).some(finite) : finite(sample.values[axis]);
  if (!left || !right || right.point.breakBefore || !valid(left) || !valid(right)) return undefined;
  return Math.round((t - left.point.t) * 1e9) <= Math.round((right.point.t - t) * 1e9) ? left : right;
}
