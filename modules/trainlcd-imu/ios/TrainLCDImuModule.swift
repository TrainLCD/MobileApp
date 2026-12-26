import Darwin
import ExpoModulesCore

import TrainLCDImuCore

private final class ImuSession: SharedObject {
  private let handle = trainlcd_imu_new()

  func send(_ event: String) -> String? {
    guard let result = trainlcd_imu_send(handle, event) else { return nil }
    defer { trainlcd_imu_free_result(result) }
    return String(cString: result)
  }

  deinit {
    trainlcd_imu_free(handle)
  }
}

public final class TrainLCDImuModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TrainLCDImu")
    Constant("available") { true }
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
