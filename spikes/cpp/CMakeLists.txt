cmake_minimum_required(VERSION 3.20)
project(intx_cpp LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(INTX_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
option(INTX_TESTS "Build the tests" ON)

# The fixtures are read in place, from the repository the spike lives in.
set(INTX_CONFORMANCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../packages/protocol/src/conformance"
    CACHE PATH "packages/protocol/src/conformance")

if(INTX_SANITIZE)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=all)
  add_link_options(-fsanitize=address,undefined)
endif()

add_subdirectory(core)
add_subdirectory(demo)

if(INTX_TESTS)
  enable_testing()
  add_subdirectory(tests)
  add_subdirectory(check)
endif()

add_subdirectory(worker)
