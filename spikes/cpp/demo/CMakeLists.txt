# The weather agent and its in-memory model and tool, built like the core,
# since a device runs it.
add_library(corbits_demo STATIC src/weather.cpp)
target_include_directories(corbits_demo PUBLIC include)
target_link_libraries(corbits_demo PUBLIC corbits_core)
target_compile_options(corbits_demo PRIVATE
  -fno-exceptions -fno-rtti
  -Wall -Wextra -Wpedantic -Werror -Wconversion -Wsign-conversion -Wshadow)
