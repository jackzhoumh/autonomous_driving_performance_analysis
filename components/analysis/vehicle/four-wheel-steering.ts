/** The signed speed is measured at the model reference point between the axles. */
export function fourWheelSteeringVelocity(speed: number, yaw: number, frontAngle: number, rearAngle: number,
  frontLength: number, rearLength: number): [number, number, number] {
  const {vx, vy, yawRate} = fourWheelSteeringMotion(speed, yaw, frontAngle, rearAngle, frontLength, rearLength);
  return [vx, vy, yawRate];
}

export function fourWheelSteeringMotion(speed: number, yaw: number, frontAngle: number, rearAngle: number,
  frontLength: number, rearLength: number) {
  const {slip, yawRate} = fourWheelSteeringTurn(speed, frontAngle, rearAngle, frontLength, rearLength);
  return {vx: speed * Math.cos(yaw + slip), vy: speed * Math.sin(yaw + slip), yawRate, slip};
}

export function fourWheelSteeringTurn(speed: number, frontAngle: number, rearAngle: number,
  frontLength: number, rearLength: number) {
  const front = Math.tan(frontAngle), rear = Math.tan(rearAngle);
  const wheelbase = frontLength + rearLength;
  const slip = Math.atan((rearLength * front + frontLength * rear) / wheelbase);
  return {slip, yawRate: speed * Math.cos(slip) * (front - rear) / wheelbase};
}
