#include <hermes/hermes.h>
#include <jni.h>
#include <jsi/jsi.h>
#include <time.h>
#include <fstream>
#include <iterator>

namespace {
using namespace facebook::jsi;
std::unique_ptr<Runtime> runtime;

double millis(clockid_t clock) {
  timespec t{};
  clock_gettime(clock, &t);
  return t.tv_sec * 1e3 + t.tv_nsec * 1e-6;
}
}

extern "C" JNIEXPORT jdouble JNICALL
Java_expo_modules_trainlcdimu_ImuSession_cpuMs(JNIEnv*, jclass, jboolean thread) {
  return millis(thread ? CLOCK_THREAD_CPUTIME_ID : CLOCK_PROCESS_CPUTIME_ID);
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_trainlcdimu_ImuSession_prepareHermes(JNIEnv* env, jclass) try {
  std::ifstream file("imu.hbc", std::ios::binary);
  std::string code{std::istreambuf_iterator<char>(file), {}};
  runtime = facebook::hermes::makeHermesRuntime();
  auto& rt = *runtime;
  auto now = Function::createFromHostFunction(rt, PropNameID::forAscii(rt, "now"), 0,
    [](Runtime&, const Value&, const Value*, size_t) {
      return Value(millis(CLOCK_MONOTONIC));
    });
  rt.global().setProperty(rt, "now", std::move(now));
  rt.evaluateJavaScript(std::make_unique<StringBuffer>(std::move(code)), "imu.js");
} catch (const std::exception& e) {
  runtime.reset();
  env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), e.what());
}

extern "C" JNIEXPORT jstring JNICALL
Java_expo_modules_trainlcdimu_ImuSession_runHermes(JNIEnv* env, jclass, jstring input) try {
  const char* json = env->GetStringUTFChars(input, nullptr);
  if (!json) return nullptr;
  std::string data(json);
  env->ReleaseStringUTFChars(input, json);
  auto& rt = *runtime;
  auto run = rt.global().getPropertyAsFunction(rt, "run");
  auto result = run.call(rt, String::createFromUtf8(rt, data)).getString(rt).utf8(rt);
  return env->NewStringUTF(result.c_str());
} catch (const std::exception& e) {
  env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), e.what());
  return nullptr;
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_trainlcdimu_ImuSession_releaseHermes(JNIEnv*, jclass) {
  runtime.reset();
}
