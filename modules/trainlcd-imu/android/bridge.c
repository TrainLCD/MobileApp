#include <jni.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>
#include "trainlcd_imu.h"

JNIEXPORT jlong JNICALL
Java_expo_modules_trainlcdimu_ImuSession_create(JNIEnv *env, jobject self) {
  return (jlong)(intptr_t)trainlcd_imu_new();
}

JNIEXPORT jstring JNICALL
Java_expo_modules_trainlcdimu_ImuSession_process(JNIEnv *env, jobject self, jlong handle, jstring input) {
  const char *json = (*env)->GetStringUTFChars(env, input, NULL);
  if (!json) return NULL;
  char *output = trainlcd_imu_send((TrainLCDImuSession *)(intptr_t)handle, json);
  (*env)->ReleaseStringUTFChars(env, input, json);
  if (!output) return NULL;
  jstring result = (*env)->NewStringUTF(env, output);
  trainlcd_imu_free_result(output);
  return result;
}

JNIEXPORT void JNICALL
Java_expo_modules_trainlcdimu_ImuSession_destroy(JNIEnv *env, jobject self, jlong handle) {
  trainlcd_imu_free((TrainLCDImuSession *)(intptr_t)handle);
}

JNIEXPORT jdouble JNICALL
Java_expo_modules_trainlcdimu_TrainLCDImuModule_cpuMs(JNIEnv *env, jobject self, jboolean thread) {
  struct timespec t;
  if (clock_gettime(thread ? CLOCK_THREAD_CPUTIME_ID : CLOCK_PROCESS_CPUTIME_ID, &t)) return -1;
  return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}
