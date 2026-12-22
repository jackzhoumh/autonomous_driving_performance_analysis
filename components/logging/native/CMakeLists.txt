cmake_minimum_required(VERSION 3.16)
project(browser_logging LANGUAGES C CXX)
add_subdirectory("${GLOG_SOURCE}" glog)
add_executable(browser_glog bridge.cpp)
target_link_libraries(browser_glog PRIVATE glog::glog)
set_target_properties(browser_glog PROPERTIES OUTPUT_NAME glog SUFFIX ".mjs")
target_link_options(browser_glog PRIVATE --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1
  -sENVIRONMENT=worker -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 -sDYNAMIC_EXECUTION=0
  -sEXPORTED_RUNTIME_METHODS=ccall -sINCOMING_MODULE_JS_API=wasmBinary,locateFile,printErr)
