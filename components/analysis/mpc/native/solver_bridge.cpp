extern "C" {
#include "acado_common.h"
ACADOvariables acadoVariables;
ACADOworkspace acadoWorkspace;

enum class AnalysisBufferId {
  kStates, kControls, kOnlineData, kReferences, kTerminalReference,
  kWeights, kTerminalWeights, kInitialState, kControlLower, kControlUpper,
  kAffineLower, kAffineUpper,
};

/**
 * @brief Exposes a mutable solver buffer without relying on structure padding.
 * @param index Numeric AnalysisBufferId shared with the browser adapter.
 * @return Solver-owned storage, or nullptr for an unsupported identifier.
 */
double* analysis_buffer(int index) {
  switch (static_cast<AnalysisBufferId>(index)) {
    case AnalysisBufferId::kStates: return acadoVariables.x;
    case AnalysisBufferId::kControls: return acadoVariables.u;
    case AnalysisBufferId::kOnlineData: return acadoVariables.od;
    case AnalysisBufferId::kReferences: return acadoVariables.y;
    case AnalysisBufferId::kTerminalReference: return acadoVariables.yN;
    case AnalysisBufferId::kWeights: return acadoVariables.W;
    case AnalysisBufferId::kTerminalWeights: return acadoVariables.WN;
    case AnalysisBufferId::kInitialState: return acadoVariables.x0;
    case AnalysisBufferId::kControlLower: return acadoVariables.lbValues;
    case AnalysisBufferId::kControlUpper: return acadoVariables.ubValues;
    case AnalysisBufferId::kAffineLower: return acadoVariables.lbAValues;
    case AnalysisBufferId::kAffineUpper: return acadoVariables.ubAValues;
    default: return nullptr;
  }
}
}
