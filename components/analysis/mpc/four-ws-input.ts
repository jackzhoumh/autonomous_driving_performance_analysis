import type {SolverInputs} from './recorded';
import type {RegisteredInputs} from './registered-solver';

/** The ACADO generator initializes all shooting nodes with zero controls and two RK4 steps. */
function propagate(state:number[], geometry:number[], duration:number) {
  const [lf,lr] = geometry as [number,number];
  function rhs(x:number[]) {
    const front = Math.tan(x[5]!), rear = Math.tan(x[6]!);
    const beta = Math.atan((lr*front+lf*rear)/(lf+lr));
    return [x[3]!*Math.cos(x[2]!+beta), x[3]!*Math.sin(x[2]!+beta),
      x[3]!*Math.cos(beta)*(front-rear)/(lf+lr), x[4]!, 0, 0, 0];
  }
  const dt = duration / 2;
  let x = state;
  for (let step = 0; step < 2; step++) {
    const k1 = rhs(x), k2 = rhs(x.map((v,i)=>v+dt*k1[i]!/2));
    const k3 = rhs(x.map((v,i)=>v+dt*k2[i]!/2)), k4 = rhs(x.map((v,i)=>v+dt*k3[i]!));
    x = x.map((v,i)=>v+dt*(k1[i]!+2*k2[i]!+2*k3[i]!+k4[i]!)/6);
  }
  return x;
}

export function fourWsInputs(input:SolverInputs, grid:number[]): RegisteredInputs {
  let state = [...input.x0];
  const last = grid.length - 1;
  const stages = grid.map((t,i) => {
    const previous = i-1, x = state;
    if (i < last) state = propagate(x,input.od[i]!,grid[i+1]!-t);
    return {x, p:input.od[i]!, yref:input.reference[i]!.slice(0, i === last ? 10 : 13), weights:input.weights[i]!.slice(0, i === last ? 10 : 13),
      ...(i > 0 ? {lbx:input.affineLower[previous]!.slice(0,4), ubx:input.affineUpper[previous]!.slice(0,4)} : {}),
      ...(i < last ? {lbu:input.lower[i], ubu:input.upper[i], lh:input.affineLower[i]!.slice(4),
        uh:input.affineUpper[i]!.slice(4)} : {})};
  });
  return {x0:input.x0, stages};
}
