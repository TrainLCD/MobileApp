#pragma once

#include <NitroModules/HybridObject.hpp>
#include <NitroModules/HybridObjectRegistry.hpp>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>
#include "../include/trainlcd_imu.h"

namespace trainlcd {
namespace jsi = facebook::jsi;

// A ride and a replay each own their Rust state. The FFI requires exclusive
// access even when the object is shared between runtimes.
class Guidance final : public margelo::nitro::HybridObject {
 public:
  static constexpr auto tag = "TrainLCDGuidance";
  Guidance() : HybridObject(tag) {}

  std::string send(const std::string& event) {
    std::lock_guard lock(mutex);
    Result output(trainlcd_imu_send(session.get(), event.c_str()), trainlcd_imu_free_result);
    if (!output) throw std::runtime_error("Invalid ride event");
    return output.get();
  }

  // Consume the JSI arguments synchronously. Do not retain a JS value or
  // invoke JS (e.g. a targets getter) while holding the session lock.
  jsi::Value update(jsi::Runtime& runtime, const jsi::Value&,
                    const jsi::Value* args, size_t count) {
    if (count < 6) throw jsi::JSError(runtime, "Incomplete ride update");
    const auto op = args[0].asString(runtime).utf8(runtime);
    if (op.find('\0') != std::string::npos)
      throw jsi::JSError(runtime, "Invalid ride operation");
    std::optional<std::string> text;
    if (!args[1].isNull()) text = args[1].asString(runtime).utf8(runtime);
    std::vector<double> fields;
    fields.reserve(count);
    for (size_t i = 3; i < count; ++i) {
      const auto& value = args[i];
      if (value.isNull() || value.isUndefined()) {
        fields.push_back(std::numeric_limits<double>::quiet_NaN());
      } else if (value.isBool()) {
        fields.push_back(value.getBool() ? 1.0 : 0.0);
      } else {
        fields.push_back(value.asNumber());
      }
    }
    if (!args[2].isNull()) {
      const auto targets = args[2].asObject(runtime).asArray(runtime);
      const auto length = targets.size(runtime);
      fields.push_back(length);
      for (size_t i = 0; i < length; ++i)
        fields.push_back(targets.getValueAtIndex(runtime, i).asNumber());
    }
    Result output(nullptr, trainlcd_imu_free_result);
    {
      std::lock_guard lock(mutex);
      output.reset(trainlcd_imu_update(
          session.get(), op.c_str(), text ? text->data() : nullptr,
          text ? text->size() : 0, fields.data(), fields.size()));
    }
    if (!output) throw jsi::JSError(runtime, "Invalid ride update");
    const auto bytes = reinterpret_cast<const uint8_t*>(output.get());
    return jsi::String::createFromUtf8(runtime, bytes, std::char_traits<char>::length(output.get()));
  }

 protected:
  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod("send", &Guidance::send);
      // op, text, targets, epoch, at, base, followed by operation-specific fields.
      prototype.registerRawHybridMethod("update", 6, &Guidance::update);
    });
  }

 private:
  using Result = std::unique_ptr<char, decltype(&trainlcd_imu_free_result)>;
  std::mutex mutex;
  std::unique_ptr<TrainLCDImuSession, decltype(&trainlcd_imu_free)> session{
      trainlcd_imu_new(), trainlcd_imu_free};
};

inline void registerGuidance() {
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      Guidance::tag, [] { return std::make_shared<Guidance>(); });
}

}  // namespace trainlcd
