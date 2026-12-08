// The model builder supplies the generated solver header and symbol prefix.
#include "adpa_model.h"
#include <math.h>
#include <stddef.h>

#define JOIN_INNER(a, b) a##b
#define JOIN(a, b) JOIN_INNER(a,b)
#define MODEL(name) JOIN(MODEL_PREFIX, name)

typedef MODEL(_solver_capsule) Capsule;

Capsule* adpa_create(void) {
  Capsule* capsule = MODEL(_acados_create_capsule)();
  if (!capsule) return NULL;
  if (MODEL(_acados_create)(capsule) != 0) {
    MODEL(_acados_free_capsule)(capsule);
    return NULL;
  }
  return capsule;
}

void adpa_destroy(Capsule* capsule) {
  MODEL(_acados_free)(capsule);
  MODEL(_acados_free_capsule)(capsule);
}

int adpa_set(Capsule* capsule, int stage, int kind, double* values, int length) {
  const char* fields[] = {"x", "u", "p", "yref", "W", "lbx", "ubx", "lbu", "ubu", "lh", "uh"};
  if (!capsule || stage < 0 || stage > MODEL_N || kind < 0 || kind > 10) return -1;
  ocp_nlp_config* config = MODEL(_acados_get_nlp_config)(capsule);
  ocp_nlp_dims* dims = MODEL(_acados_get_nlp_dims)(capsule);
  ocp_nlp_out* out = MODEL(_acados_get_nlp_out)(capsule);
  ocp_nlp_in* in = MODEL(_acados_get_nlp_in)(capsule);
  const char* field = fields[kind];
  if (kind == 2) {
    return length == MODEL_NP ? MODEL(_acados_update_params)(capsule, stage, values, length) : -1;
  }
  int shape[2] = {0, 0};
  if (kind < 2) {
    if (length != ocp_nlp_dims_get_from_attr(config, dims, out, stage, field)) return -1;
    ocp_nlp_out_set(config, dims, out, in, stage, field, values);
    return 0;
  }
  if (kind < 5) {
    ocp_nlp_cost_dims_get_from_attr(config, dims, out, stage, field, shape);
    if (length != (kind == 4 ? shape[0] * shape[1] : shape[0])) return -1;
    return ocp_nlp_cost_model_set(config, dims, in, stage, field, values);
  }
  ocp_nlp_constraint_dims_get_from_attr(config, dims, out, stage, field, shape);
  if (length != shape[0]) return -1;
  return ocp_nlp_constraints_model_set(config, dims, in, out, stage, field, values);
}

int adpa_precompute(Capsule* capsule) {
  if (!capsule) return -1;
  return ocp_nlp_precompute(MODEL(_acados_get_nlp_solver)(capsule),
      MODEL(_acados_get_nlp_in)(capsule), MODEL(_acados_get_nlp_out)(capsule));
}

int adpa_step(Capsule* capsule, int phase) {
  if (!capsule || phase < 0 || phase > 2) return -1;
  ocp_nlp_solver_opts_set(MODEL(_acados_get_nlp_config)(capsule),
      MODEL(_acados_get_nlp_opts)(capsule), "rti_phase", &phase);
  return MODEL(_acados_solve)(capsule);
}

int adpa_get(Capsule* capsule, int stage, int control, double* values, int length) {
  if (!capsule || stage < 0 || stage > MODEL_N || (control && stage == MODEL_N)) return -1;
  const char* field = control ? "u" : "x";
  ocp_nlp_config* config = MODEL(_acados_get_nlp_config)(capsule);
  ocp_nlp_dims* dims = MODEL(_acados_get_nlp_dims)(capsule);
  ocp_nlp_out* out = MODEL(_acados_get_nlp_out)(capsule);
  if (length != ocp_nlp_dims_get_from_attr(config, dims, out, stage, field)) return -1;
  ocp_nlp_out_get(config, dims, out, stage, field, values);
  return 0;
}

double adpa_objective(Capsule* capsule) {
  double value = NAN;
  ocp_nlp_solver* solver = MODEL(_acados_get_nlp_solver)(capsule);
  ocp_nlp_eval_cost(solver, MODEL(_acados_get_nlp_in)(capsule), MODEL(_acados_get_nlp_out)(capsule));
  ocp_nlp_get(solver, "cost_value", &value);
  return value;
}

static double last_residuals[4];

double adpa_residual_value(int index) {
  return index >= 0 && index < 4 ? last_residuals[index] : NAN;
}

double adpa_residual(Capsule* capsule) {
  ocp_nlp_solver* solver = MODEL(_acados_get_nlp_solver)(capsule);
  const char* fields[] = {"res_stat", "res_eq", "res_ineq", "res_comp"};
  double norm = 0;
  ocp_nlp_eval_residuals(solver, MODEL(_acados_get_nlp_in)(capsule), MODEL(_acados_get_nlp_out)(capsule));
  for (int i = 0; i < 4; ++i) {
    double value = NAN;
    ocp_nlp_get(solver, fields[i], &value);
    last_residuals[i] = value;
    if (!isfinite(value)) return value;
    norm = fmax(norm, value);
  }
  return norm;
}
