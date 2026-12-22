#include <acado_code_generation.hpp>

USING_NAMESPACE_ACADO

int main() {
  DifferentialState position, velocity;
  Control acceleration;
  DifferentialEquation dynamics;
  dynamics << dot(position) == velocity;
  dynamics << dot(velocity) == acceleration;
  OCP problem(0.0, 0.8, 8);
  problem.setModel(dynamics);
  problem.subjectTo(-2.0 <= acceleration <= 2.0);
  Function stage, terminal;
  stage << position << velocity << acceleration;
  terminal << position << velocity;
  problem.minimizeLSQ(eye<bool>(3), stage);
  problem.minimizeLSQEndTerm(eye<bool>(2), terminal);
  OCPexport exporter(problem);
  exporter.set(HESSIAN_APPROXIMATION, GAUSS_NEWTON);
  exporter.set(DISCRETIZATION_TYPE, MULTIPLE_SHOOTING);
  exporter.set(INTEGRATOR_TYPE, INT_RK4);
  exporter.set(NUM_INTEGRATOR_STEPS, 8);
  exporter.set(SPARSE_QP_SOLUTION, FULL_CONDENSING);
  exporter.set(QP_SOLVER, QP_QPOASES);
  exporter.set(CG_USE_VARIABLE_WEIGHTING_MATRIX, YES);
  exporter.set(CG_HARDCODE_CONSTRAINT_VALUES, NO);
  return exporter.exportCode("export_reference") == SUCCESSFUL_RETURN ? 0 : 1;
}
