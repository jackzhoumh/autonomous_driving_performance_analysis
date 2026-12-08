// Replays the same twelve buffers that the browser sends to its ACADO instance.
#include <cmath>
#include <cstdio>

extern "C" {
#include "acado_common.h"
double* analysis_buffer(int index);
}

namespace {
constexpr int kSizes[] = {217, 90, 62, 390, 10, 5070, 100, 7, 90, 90, 300, 300};
void PrintVector(int slot) {
  const double* values = analysis_buffer(slot);
  std::putchar('[');
  for (int i = 0; i < kSizes[slot]; ++i) {
    if (i) std::putchar(',');
    std::printf("%.17g", values[i]);
  }
  std::putchar(']');
}

int ReadInputs(std::FILE* input) {
  if (acado_initializeSolver() != 0) return 4;
  for (int i = 0; i < 12; ++i) {
    const auto count = static_cast<std::size_t>(kSizes[i]);
    if (std::fread(analysis_buffer(i), sizeof(double), count, input) != count)
      return 5;
  }
  return std::fgetc(input) == EOF && !std::ferror(input) ? 0 : 6;
}
}  // namespace

int main(int argc, char** argv) {
  if (argc != 2 || sizeof(double) != 8) return 2;
  std::FILE* input = std::fopen(argv[1], "rb");
  if (!input) return 3;
  const int read_result = ReadInputs(input);
  const int close_result = std::fclose(input);
  if (read_result != 0) return read_result;
  if (close_result != 0) return 6;
  for (int i = 0; i < 7; ++i) analysis_buffer(0)[i] = analysis_buffer(7)[i];
  acado_initializeNodesByForwardSimulation();
  std::printf("ADPA_RESULT {\"initial\":%.17g,\"trace\":[",
              acado_getObjective());
  for (int i = 0; i < 8; ++i) {
    const int pre = acado_preparationStep();
    const int feedback = acado_feedbackStep();
    const double kkt = acado_getKKT();
    if (i) std::putchar(',');
    std::printf("[%d,%d,%d,%.17g,%.17g]", pre, feedback, acado_getNWSR(), kkt,
                acado_getObjective());
    if (pre || feedback || (i > 0 && kkt < 1e-12)) break;
  }
  std::printf("],\"states\":");
  PrintVector(0);
  std::printf(",\"controls\":");
  PrintVector(1);
  std::puts("}");
  return 0;
}
