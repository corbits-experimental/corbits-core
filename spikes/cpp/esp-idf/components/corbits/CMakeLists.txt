# NOT BUILT HERE. The core and the demo agent as an ESP-IDF component,
# compiled from the spike's own sources in place.
set(root ${CMAKE_CURRENT_LIST_DIR}/../../..)
idf_component_register(
  SRCS
    ${root}/core/src/json.cpp
    ${root}/core/src/values.cpp
    ${root}/core/src/pointer.cpp
    ${root}/core/src/sha256.cpp
    ${root}/core/src/names.cpp
    ${root}/core/src/transport.cpp
    ${root}/core/src/shape.cpp
    ${root}/core/src/shapes.cpp
    ${root}/core/src/kind.cpp
    ${root}/core/src/event.cpp
    ${root}/core/src/state.cpp
    ${root}/core/src/blobs.cpp
    ${root}/core/src/modules.cpp
    ${root}/core/src/hydrate.cpp
    ${root}/core/src/ports.cpp
    ${root}/core/src/clock.cpp
    ${root}/core/src/refs.cpp
    ${root}/core/src/transition.cpp
    ${root}/core/src/director.cpp
    ${root}/core/src/durable_log.cpp
    ${root}/core/src/durable.cpp
    ${root}/core/src/executor.cpp
    ${root}/core/src/memory.cpp
    ${root}/demo/src/weather.cpp
  INCLUDE_DIRS ${root}/core/include ${root}/demo/include)
# ESP-IDF builds C++ without exceptions and RTTI by default
# (CONFIG_COMPILER_CXX_EXCEPTIONS, CONFIG_COMPILER_CXX_RTTI off); the core
# needs neither. It does need C++20.
target_compile_options(${COMPONENT_LIB} PRIVATE -std=gnu++20 -fno-exceptions -fno-rtti)
