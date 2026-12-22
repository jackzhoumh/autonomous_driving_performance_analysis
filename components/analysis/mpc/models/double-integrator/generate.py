"""Two-state integration fixture for the model build and validation interface."""
import os
from pathlib import Path

import casadi as ca
import numpy as np
from acados_template import AcadosModel, AcadosOcp, AcadosOcpSolver

output = Path(os.environ["ADPA_MODEL_OUTPUT"]).resolve()
ocp = AcadosOcp()
model = AcadosModel()
model.name = "double_integrator"
model.x = ca.SX.sym("x", 2)
model.xdot = ca.SX.sym("xdot", 2)
model.u = ca.SX.sym("u", 1)
model.f_expl_expr = ca.vertcat(model.x[1], model.u[0])
model.f_impl_expr = model.xdot - model.f_expl_expr
model.cost_y_expr = ca.vertcat(model.x, model.u)
model.cost_y_expr_e = model.x
ocp.model = model
ocp.cost.cost_type = ocp.cost.cost_type_e = "NONLINEAR_LS"
ocp.cost.W, ocp.cost.W_e = np.eye(3), np.eye(2)
ocp.cost.yref, ocp.cost.yref_e = np.zeros(3), np.zeros(2)
ocp.constraints.x0 = np.zeros(2)
ocp.constraints.idxbu = np.array([0])
ocp.constraints.lbu, ocp.constraints.ubu = np.array([-2.]), np.array([2.])
opts = ocp.solver_options
opts.N_horizon, opts.tf = 8, .8
opts.qp_solver, opts.nlp_solver_type = "FULL_CONDENSING_HPIPM", "SQP_RTI"
opts.cost_scaling = np.ones(9)
ocp.code_gen_options.code_export_directory = str(output)
ocp.code_gen_options.json_file = str(output / "model.json")
AcadosOcpSolver.generate(ocp, verbose=False)
