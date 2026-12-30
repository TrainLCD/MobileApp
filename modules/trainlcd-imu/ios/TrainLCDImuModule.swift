import CoreMotion
import Darwin
import ExpoSensors
import Foundation
import os
import ExpoModulesCore

import TrainLCDImuCore

private final class ImuSession: SharedObject {
  private let lock = NSLock()
  private let handle = trainlcd_imu_new()

  func send(_ event: String) -> String? {
    lock.lock()
    defer { lock.unlock() }
    guard let result = trainlcd_imu_send(handle, event) else { return nil }
    defer { trainlcd_imu_free_result(result) }
    return String(cString: result)
  }

  deinit {
    trainlcd_imu_free(handle)
  }
}

public final class TrainLCDImuModule: Module {
  private let subscriber = UUID()
  private let lock = NSLock()
  private var active: String?
  private var handler: UUID?
  private let energyLock = NSLock()
  private let energyLog = OSSignposter(subsystem: "me.tinykitten.trainlcd", category: .pointsOfInterest)
  private var energyInterval: (StaticString, OSSignpostIntervalState)?

  // Mark exactly the live windows in Instruments. Power Impact is relative,
  // so it cannot populate the mWh or mAh fields.
  private func markEnergyWindow(_ nextMode: String) {
    energyLock.lock()
    defer { energyLock.unlock() }
    if let (name, state) = energyInterval {
      energyLog.endInterval(name, state)
      energyInterval = nil
    }
    let name: StaticString
    switch nextMode {
    case "rust": name = "Ride Rust"
    case "typescript": name = "Ride TypeScript"
    case "compare": name = "Ride Compare"
    default: return
    }
    energyInterval = (name, energyLog.beginInterval(name, id: energyLog.makeSignpostID()))
  }

  private func stop(_ id: String? = nil) {
    lock.lock()
    defer { lock.unlock() }
    guard id == nil || active == id else { return }
    detachLocked()
  }

  // Both callers already own lock. The hub invokes us outside its own lock.
  private func detachLocked() {
    active = nil
    SharedDeviceMotionHub.shared.removeSubscriber(id: subscriber, clearInterval: true)
  }

  private func start(_ id: String, _ trial: ImuSession, _ distance: ImuSession?, _ magnetic: Bool) {
    lock.lock()
    defer { lock.unlock() }
    active = id
    let handler = UUID()
    self.handler = handler
    let hub = SharedDeviceMotionHub.shared
    hub.setUpdateInterval(0.1, for: subscriber)
    hub.addSubscriber(id: subscriber) { [weak self] motion in
      let receivedMs = ProcessInfo.processInfo.systemUptime * 1000
      guard let self else { return }
      self.lock.lock()
      defer { self.lock.unlock() }
      guard self.active == id, self.handler == handler else { return }
      let t = motion.timestamp
      let a = motion.userAcceleration
      let g = motion.gravity
      let r = motion.rotationRate
      let attitude = motion.attitude
      let gravity = 9.80665
      var data: [String: [String: Double]] = [
        "acceleration": ["x": a.x * gravity, "y": a.y * gravity, "z": a.z * gravity, "timestamp": t],
        "accelerationIncludingGravity": ["x": (a.x + g.x) * gravity, "y": (a.y + g.y) * gravity, "z": (a.z + g.z) * gravity, "timestamp": t],
        "rotationRate": ["alpha": r.z * 180 / Double.pi, "beta": r.y * 180 / Double.pi, "gamma": r.x * 180 / Double.pi, "timestamp": t]
      ]
      // Attitude is optional. Do not lose valid acceleration and angular velocity.
      if attitude.yaw.isFinite && attitude.pitch.isFinite && attitude.roll.isFinite {
        data["rotation"] = ["alpha": attitude.yaw, "beta": attitude.pitch, "gamma": attitude.roll, "timestamp": t]
      }
      func fail(_ retry: String? = nil, trial: String? = nil, field: String? = nil) {
        self.detachLocked()
        var failure: [String: Any] = ["id": id, "failed": true, "receivedMs": receivedMs]
        if let retry { failure["retry"] = retry }
        if let trial { failure["trial"] = trial }
        if let field { failure["field"] = field }
        self.sendEvent("rideDecision", failure)
      }
      let packet = JSONSerialization.isValidJSONObject(data) ? data : [:]
      guard let bytes = try? JSONSerialization.data(withJSONObject: packet),
            let json = String(data: bytes, encoding: .utf8) else {
        fail()
        return
      }
      if magnetic {
        let field = motion.magneticField.field
        let magnitude = hypot(hypot(field.x, field.y), field.z)
        if magnitude.isFinite && t.isFinite {
          let input = #"{"op":"field","timeMs":\#(t * 1000),"magnitude":\#(magnitude)}"#
          guard trial.send(#"{"kind":"live","input":\#(input)}"#) != nil else {
            fail(json, field: input)
            return
          }
        }
      }
      func step(_ session: ImuSession, _ estimate: Bool) -> String? {
        session.send(#"{"kind":"live","input":{"op":"motion","data":\#(json),"distance":\#(estimate)}}"#)
      }
      guard let result = step(trial, false) else {
        fail(json)
        return
      }
      var estimate = "null"
      if let distance {
        guard let update = step(distance, true) else {
          fail(json, trial: result)
          return
        }
        estimate = update
      }
      if result != "null" || estimate != "null" {
        self.sendEvent("rideDecision", ["id": id, "trial": result, "distance": estimate, "receivedMs": receivedMs])
      }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("TrainLCDImu")
    Constant("available") { true }
    Constant("imuCheckpoint") { true }
    Events("rideDecision")
    Function("motionClock") { ProcessInfo.processInfo.systemUptime * 1000 }
    Function("startRide") { (id: String, trial: ImuSession, distance: ImuSession?, magnetic: Bool) in
      self.start(id, trial, distance, magnetic)
    }
    Function("pauseRide") { (id: String) in
      self.lock.lock()
      defer { self.lock.unlock() }
      if self.active == id { self.handler = nil }
    }
    Function("stopRide") { (id: String) in self.stop(id) }
    Function("rideEnergy") { (nextMode: String) in self.markEnergyWindow(nextMode) }
    OnDestroy {
      self.stop()
      self.markEnergyWindow("cancel")
    }
    // Synchronous Expo functions execute on the calling JS thread.
    Function("cpuTimes") { () -> [Double] in
      func millis(_ clock: clockid_t) -> Double {
        var t = timespec()
        guard clock_gettime(clock, &t) == 0 else { return -1 }
        return Double(t.tv_sec) * 1000 + Double(t.tv_nsec) / 1e6
      }
      return [millis(CLOCK_PROCESS_CPUTIME_ID), millis(CLOCK_THREAD_CPUTIME_ID),
              Double(pthread_mach_thread_np(pthread_self()))]
    }
    #if DEBUG
    AsyncFunction("profile") { (input: String) -> String? in
      ImuSession().send(input)
    }
    #endif
    Class(ImuSession.self) {
      Constructor { ImuSession() }
      Function("send") { (session: ImuSession, event: String) -> String? in
        session.send(event)
      }
    }
  }
}
