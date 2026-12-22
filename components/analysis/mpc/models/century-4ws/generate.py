"""Generate the four-wheel-steering acados model corresponding to mpc_4ws.cpp."""
import os
from pathlib import Path

import casadi as ca
import numpy as np
from acados_template import AcadosModel, AcadosOcp, AcadosOcpSolver


def generate(output):
    ocp = AcadosOcp()
    model = AcadosModel()
    model.name = "century_4ws"
    model.x = ca.SX.sym("x", 7)
    model.xdot = ca.SX.sym("xdot", 7)
    model.u = ca.SX.sym("u", 3)
    model.p = ca.SX.sym("p", 2)
    x, y, yaw, speed, acceleration, front, rear = ca.vertsplit(model.x)
    jerk, front_rate, rear_rate = ca.vertsplit(model.u)
    lf, lr = ca.vertsplit(model.p)
    slip = ca.atan((lr * ca.tan(front) + lf * ca.tan(rear)) / (lf + lr))
    common, differential = (front + rear) / 2, (front - rear) / 2
    model.f_expl_expr = ca.vertcat(
        speed * ca.cos(yaw + slip), speed * ca.sin(yaw + slip),
        speed * ca.cos(slip) * (ca.tan(front) - ca.tan(rear)) / (lf + lr),
        acceleration, jerk, front_rate, rear_rate)
    model.f_impl_expr = model.xdot - model.f_expl_expr
    model.cost_y_expr_e = ca.vertcat(x, y, yaw, slip, speed, acceleration,
                                     front, rear, common, differential)
    model.cost_y_expr = ca.vertcat(model.cost_y_expr_e, model.u)
    path = ca.vertcat(slip, speed * ca.sin(slip), common, differential,
                      (front_rate + rear_rate) / 2, (front_rate - rear_rate) / 2)
    model.con_h_expr = path
    model.con_h_expr_0 = path
    ocp.model = model
    ocp.parameter_values = np.array([4.65, 4.65])
    ocp.cost.cost_type = "NONLINEAR_LS"
    ocp.cost.cost_type_e = "NONLINEAR_LS"
    ocp.cost.W, ocp.cost.W_e = np.eye(13), np.eye(10)
    ocp.cost.yref, ocp.cost.yref_e = np.zeros(13), np.zeros(10)
    ocp.constraints.x0 = np.zeros(7)
    ocp.constraints.idxbu = np.arange(3)
    ocp.constraints.ubu = np.array([5., 1.30, 1.28])
    ocp.constraints.lbu = -ocp.constraints.ubu
    for suffix in ("", "_e"):
        setattr(ocp.constraints, "idxbx" + suffix, np.arange(3, 7))
        upper = np.array([10., 3., .65, .64])
        setattr(ocp.constraints, "ubx" + suffix, upper)
        setattr(ocp.constraints, "lbx" + suffix, -upper)
    for suffix in ("", "_0"):
        upper = np.array([.30, 1.10, .61, .60, 1.22, 1.20])
        setattr(ocp.constraints, "uh" + suffix, upper)
        setattr(ocp.constraints, "lh" + suffix, -upper)
    options = ocp.solver_options
    options.N_horizon = 30
    options.tf = 3.
    options.integrator_type = "ERK"
    options.sim_method_num_stages = 4
    options.sim_method_num_steps = 2
    options.hessian_approx = "GAUSS_NEWTON"
    options.qp_solver = "FULL_CONDENSING_HPIPM"
    options.nlp_solver_type = "SQP_RTI"
    options.cost_scaling = np.ones(31)
    ocp.code_gen_options.code_export_directory = str(output)
    ocp.code_gen_options.json_file = str(output / "model.json")
    AcadosOcpSolver.generate(ocp, verbose=False)


if __name__ == "__main__":
    generate(Path(os.environ["ADPA_MODEL_OUTPUT"]).resolve())
