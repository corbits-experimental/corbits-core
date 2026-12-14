# The core: what a device runs. Built as the ESP-IDF builds it, with
# neither exceptions nor RTTI, and every warning an error.
add_library(intx_core STATIC
  src/json.cpp
  src/names.cpp
  src/transport.cpp
  src/shape.cpp
  src/shapes.cpp
  src/kind.cpp
  src/event.cpp
  src/state.cpp
  src/transition.cpp
  src/director.cpp
  src/executor.cpp
  src/memory.cpp
)
target_include_directories(intx_core PUBLIC include)
target_compile_options(intx_core PRIVATE
  -fno-exceptions -fno-rtti
  -Wall -Wextra -Wpedantic -Werror -Wconversion -Wsign-conversion -Wshadow)
