# NOT BUILT HERE: no ESP-IDF toolchain on the machine this spike was written
# on. An ESP-IDF project that runs one weather run on the device, on the
# core's memory stores. Build with `idf.py set-target esp32s3 && idf.py build`.
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(corbits_device)
