# The HTTP binding's client over BSD sockets, which the companion's body
# also builds for lwIP, and a desktop worker on it; both stay out of the
# core.
find_package(Threads REQUIRED)
add_library(corbits_http STATIC http.cpp)
target_include_directories(corbits_http PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(corbits_http PUBLIC corbits_core Threads::Threads)
target_compile_options(corbits_http PRIVATE -Wall -Wextra -Wpedantic -Werror)

add_executable(corbits_worker main.cpp)
target_link_libraries(corbits_worker PRIVATE corbits_http corbits_demo)
target_compile_options(corbits_worker PRIVATE -Wall -Wextra -Wpedantic -Werror)
