export const cilqrLabels: Record<string, string> = {
  total_execute_ms: 'CILQR 执行总耗时', total_optimize_ms: 'CILQR 优化总耗时',
  warm_start_ms: '热启动', constraint_build_ms: '约束构建', backward_pass_ms: '反向递推',
  line_search_ms: '线搜索', rollout_ms: '前向展开', initial_constraint_build_ms: '初始约束构建',
  initial_rollout_ms: '初始前向展开', initial_cost_evaluate_ms: '初始代价评估',
  reference_build_ms: '参考构建', near_stability_build_ms: '近端稳定项构建', iteration_total_ms: '迭代总耗时',
  baseline_cost_evaluate_ms: '基线代价评估', candidate_rollout_ms: '候选前向展开',
  candidate_constraint_build_ms: '候选约束构建', candidate_cost_evaluate_ms: '候选代价评估',
  accepted_candidate_apply_ms: '应用接受的候选解', final_cost_evaluate_ms: '最终代价评估',
  output_finalize_ms: '输出整理', debug_output_ms: '调试输出',
};
export const solverLabels: Record<string, string> = {
  latest_preparation_time_ms: '最近一次 MPC 准备',
  latest_feedback_time_ms: '最近一次 MPC 反馈',
  latest_optimization_time_ms: '最近一次 MPC 优化',
  total_optimization_time_ms: 'MPC 优化累计（含重试）',
};
export const solverPath = 'debug.simple_mpc_debug.raw_input_debug.solver_status';
export const totalPath = 'latency_stats.total_time_ms';

/** Offline reference for timing signals that can be identified without a recording. */
export function timingDefinitions() {
  return [
    {label:'组件总耗时', path:totalPath, component:'component', unit:'ms', topic:''},
    {label:'控制器调用', path:'latency_stats.controller_time_ms[]', component:'control', unit:'ms', topic:''},
    {label:'初始化规划帧', path:'latency_stats.init_frame_time_ms', component:'planning', unit:'ms', topic:''},
    {label:'规划内部耗时', path:'latency_stats.task_stats[].time_ms', component:'planning', unit:'ms', topic:''},
    {label:'开放空间轨迹计算', path:'debug.planning_data.open_space.time_latency', component:'planning', unit:'ms', topic:''},
    {label:'组件计时', path:'latency_records[].end_time − begin_time', component:'component', unit:'ns', topic:''},
    {label:'计时报告均值', path:'modules_latency.latency_track[].latency_stat', component:'component', unit:'ns', topic:''},
    {label:'组件总耗时', path:'end_timestamp − start_timestamp', component:'prediction', unit:'s', topic:''},
    {label:'CILQR 预算已用耗时（调试）',path:'budget.budget_used_ms',component:'CiLQR',unit:'ms',topic:''},
    {label:'CILQR 规划耗时（指标）',path:'planning_time_ms',component:'CiLQR',unit:'ms',topic:''},
    {label:'CILQR 预算已用耗时（指标）',path:'budget_used_ms',component:'CiLQR',unit:'ms',topic:''},
    ...Object.entries(cilqrLabels).map(([key,label])=>({label,path:'timing.'+key,component:'CiLQR',unit:'ms',topic:''})),
    ...Object.entries(solverLabels).map(([key,label])=>({label,path:solverPath+'.'+key,component:'MPC',unit:'ms',topic:''})),
  ];
}

