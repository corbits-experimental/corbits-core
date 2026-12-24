# The core: what a device runs. Built as the ESP-IDF builds it, with
# neither exceptions nor RTTI, and every warning an error.
add_library(corbits_core STATIC
  src/json.cpp
  src/values.cpp
  src/pointer.cpp
  src/sha256.cpp
  src/names.cpp
  src/transport.cpp
  src/shape.cpp
  src/shapes.cpp
  src/kind.cpp
  src/event.cpp
  src/state.cpp
  src/blobs.cpp
  src/modules.cpp
  src/hydrate.cpp
  src/ports.cpp
  src/clock.cpp
  src/refs.cpp
  src/transition.cpp
  src/director.cpp
  src/durable_log.cpp
  src/durable.cpp
  src/executor.cpp
  src/memory.cpp
)
target_include_directories(corbits_core PUBLIC include)
target_compile_options(corbits_core PRIVATE
  -fno-exceptions -fno-rtti
  -Wall -Wextra -Wpedantic -Werror -Wconversion -Wsign-conversion -Wshadow)
