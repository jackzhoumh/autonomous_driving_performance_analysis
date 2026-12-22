import meta0 from './models/century-4ws/model.json' with { type:'json' };
import meta1 from './models/double-integrator/model.json' with { type:'json' };
export const registeredModels = [
  {model:meta0.model,backends:{acados:{digest:meta0.backends.acados.wasmSha256,tolerances:meta0.backends.acados.tolerances,load:async()=>({factory:(await import('./models/century-4ws/acados/solver.mjs')).default,bytes:require('./models/century-4ws/acados/solver.wasm')})}}},
  {model:meta1.model,backends:{acados:{digest:meta1.backends.acados.wasmSha256,tolerances:meta1.backends.acados.tolerances,load:async()=>({factory:(await import('./models/double-integrator/acados/solver.mjs')).default,bytes:require('./models/double-integrator/acados/solver.wasm')})},acado:{digest:meta1.backends.acado.wasmSha256,tolerances:meta1.backends.acado.tolerances,load:async()=>({factory:(await import('./models/double-integrator/acado/acado.mjs')).default,bytes:require('./models/double-integrator/acado/acado.wasm')})}}}
];
