#include <jni.h>
#include "../cpp/Guidance.hpp"

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM*, void*) {
  trainlcd::registerGuidance();
  return JNI_VERSION_1_6;
}
