# The weather agent and its in-memory model and tool, built like the core,
# since a device runs it.
add_library(intx_demo STATIC src/weather.cpp)
target_include_directories(intx_demo PUBLIC include)
target_link_libraries(intx_demo PUBLIC intx_core)
target_compile_options(intx_demo PRIVATE
  -fno-exceptions -fno-rtti
  -Wall -Wextra -Wpedantic -Werror -Wconversion -Wsign-conversion -Wshadow)
