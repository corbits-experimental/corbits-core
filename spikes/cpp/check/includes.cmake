# What the core may include: freestanding-friendly containers and algorithms
# that ESP-IDF's newlib and libstdc++ build without an OS. Anything not on
# the list (iostream, filesystem, thread, regex, locale, chrono, ctime, the
# C stdio) fails, so a new dependency on the OS is a decision, not a slip.
set(allowed
  algorithm array charconv cmath coroutine cstddef cstdint cstdlib cstring deque functional
  iterator initializer_list limits map memory optional set span string string_view type_traits
  unordered_map unordered_set utility variant vector)

file(GLOB_RECURSE sources "${ROOT}/core/*.hpp" "${ROOT}/core/*.cpp" "${ROOT}/demo/*.hpp" "${ROOT}/demo/*.cpp")
set(failed "")
foreach(source IN LISTS sources)
  file(STRINGS "${source}" lines REGEX "^#include <")
  foreach(line IN LISTS lines)
    string(REGEX REPLACE "^#include <([^>]+)>.*" "\\1" header "${line}")
    if(NOT header IN_LIST allowed)
      list(APPEND failed "${source}: <${header}>")
    endif()
  endforeach()
endforeach()
if(failed)
  list(JOIN failed "\n  " text)
  message(FATAL_ERROR "headers the core may not include:\n  ${text}")
endif()
list(LENGTH sources n)
message(STATUS "includes: ${n} files of the core and the demo include only allowed headers")
