# The HTTP binding's client over BSD sockets, which the companion's body
# also builds for lwIP, and a desktop worker on it; both stay out of the
# core.
find_package(Threads REQUIRED)
add_library(intx_http STATIC http.cpp)
target_include_directories(intx_http PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(intx_http PUBLIC intx_core Threads::Threads)
target_compile_options(intx_http PRIVATE -Wall -Wextra -Wpedantic -Werror)

add_executable(intx_worker main.cpp)
target_link_libraries(intx_worker PRIVATE intx_http intx_demo)
target_compile_options(intx_worker PRIVATE -Wall -Wextra -Wpedantic -Werror)
