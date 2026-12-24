# The spike as a testee of the shared, language-neutral rows: a library the
# scenario test runs too, and the program that answers them over stdio.
add_library(corbits_testee STATIC fixtures.cpp match.cpp world.cpp durable.cpp subjects.cpp)
target_include_directories(corbits_testee PUBLIC include)
target_link_libraries(corbits_testee PUBLIC corbits_core)
target_compile_definitions(corbits_testee PRIVATE CORBITS_CONFORMANCE_DIR="${CORBITS_CONFORMANCE_DIR}")
target_compile_options(corbits_testee PRIVATE -Wall -Wextra -Wpedantic -Werror)

add_executable(testee main.cpp)
target_link_libraries(testee PRIVATE corbits_testee)
target_compile_options(testee PRIVATE -Wall -Wextra -Wpedantic -Werror)
