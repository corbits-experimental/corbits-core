# NOT BUILT HERE.
idf_component_register(SRCS main.cpp REQUIRES corbits esp_timer)
target_compile_options(${COMPONENT_LIB} PRIVATE -std=gnu++20)
