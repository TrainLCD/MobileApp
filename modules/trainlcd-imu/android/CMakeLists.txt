cmake_minimum_required(VERSION 3.22.1)
project(trainlcd_imu)
set(CMAKE_CXX_STANDARD 20)

find_package(ReactAndroid REQUIRED CONFIG)
find_package(react-native-nitro-modules REQUIRED CONFIG)

# Link Rust once. Both the existing Expo JNI session and the synchronous
# guidance object use the same library loaded by TrainLCDImuModule.
add_library(trainlcd_imu SHARED bridge.c Guidance.cpp)
target_include_directories(trainlcd_imu PRIVATE ../include)
target_link_options(trainlcd_imu PRIVATE
  -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,--no-undefined)
target_link_libraries(trainlcd_imu PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/build/rustStatic/${ANDROID_ABI}/libtrainlcd_imu.a"
  ReactAndroid::jsi react-native-nitro-modules::NitroModules dl m log)
