cmake_minimum_required(VERSION 3.16)
project(record_codec LANGUAGES C CXX)

# Use Protobuf's own link interface for Abseil and utf8_range. All sources
# come from the pinned archives, including on a machine with a system Abseil.
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(BUILD_SHARED_LIBS OFF)
set(protobuf_BUILD_TESTS OFF CACHE BOOL "")
set(protobuf_BUILD_PROTOC_BINARIES OFF CACHE BOOL "")
set(protobuf_BUILD_LIBUPB OFF CACHE BOOL "")
set(protobuf_WITH_ZLIB OFF CACHE BOOL "")
set(protobuf_INSTALL OFF CACHE BOOL "")
set(protobuf_LOCAL_DEPENDENCIES_ONLY ON CACHE BOOL "")
add_subdirectory("${PROTOBUF_ROOT}/third_party/abseil-cpp" absl EXCLUDE_FROM_ALL)
add_subdirectory("${PROTOBUF_ROOT}" protobuf EXCLUDE_FROM_ALL)

add_executable(record_codec record_codec.cc)
target_link_libraries(record_codec PRIVATE protobuf::libprotobuf)
target_link_options(record_codec PRIVATE
  --no-entry -O2 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker
  -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 -sDYNAMIC_EXECUTION=0
  -sINCOMING_MODULE_JS_API=wasmBinary,print,printErr
  -sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAPU32
  -sEXPORTED_FUNCTIONS=_malloc,_free,_adpa_zstd_frame,_adpa_read_chunk,_adpa_spans,_adpa_begin_chunk,_adpa_add_message,_adpa_chunk_bytes,_adpa_chunk_size,_adpa_schema,_adpa_free_schema,_adpa_validate)
set_target_properties(record_codec PROPERTIES SUFFIX ".mjs")
