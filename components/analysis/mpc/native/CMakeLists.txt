cmake_minimum_required(VERSION 3.16)
project(analysis_mpc_native LANGUAGES C CXX)

set(QPOASES_SOURCE "" CACHE PATH "Expanded qpOASES source directory")
if(NOT EXISTS "${QPOASES_SOURCE}/SRC/QProblem.cpp")
  message(FATAL_ERROR "Set QPOASES_SOURCE to the pinned qpOASES source directory")
endif()
file(GLOB qp_sources CONFIGURE_DEPENDS "${QPOASES_SOURCE}/SRC/*.cpp")
add_library(analysis_qpoases STATIC ${qp_sources})
target_include_directories(analysis_qpoases PUBLIC "${QPOASES_SOURCE}" "${QPOASES_SOURCE}/INCLUDE"
    "${QPOASES_SOURCE}/SRC" "${CMAKE_CURRENT_SOURCE_DIR}/generated")
add_library(analysis_mpc STATIC generated/acado_solver.c generated/acado_integrator.c
    generated/acado_qpoases_interface.cpp solver_bridge.cpp)
target_link_libraries(analysis_mpc PUBLIC analysis_qpoases)
