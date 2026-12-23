# Portability checks, run by ctest.

# Every #include of the core and the demo is on an allowed list.
add_test(NAME core_includes
  COMMAND ${CMAKE_COMMAND} -DROOT=${PROJECT_SOURCE_DIR} -P ${CMAKE_CURRENT_SOURCE_DIR}/includes.cmake)

# Every public header compiles on its own, under the device's flags.
file(GLOB public_headers "${PROJECT_SOURCE_DIR}/core/include/corbits/*.hpp")
set(units "")
foreach(header IN LISTS public_headers)
  get_filename_component(name "${header}" NAME_WE)
  set(unit "${CMAKE_CURRENT_BINARY_DIR}/alone_${name}.cpp")
  file(WRITE "${unit}" "#include \"corbits/${name}.hpp\"\n")
  list(APPEND units "${unit}")
endforeach()
add_library(corbits_headers_alone OBJECT ${units})
target_include_directories(corbits_headers_alone PRIVATE ${PROJECT_SOURCE_DIR}/core/include)
target_compile_options(corbits_headers_alone PRIVATE
  -fno-exceptions -fno-rtti
  -Wall -Wextra -Wpedantic -Werror -Wconversion -Wsign-conversion -Wshadow)
