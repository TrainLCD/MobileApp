import ExpoModulesCore

#if DEBUG && TRAINLCD_IMU_RUST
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
#endif

public final class TrainLCDImuModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TrainLCDImu")
    #if DEBUG && TRAINLCD_IMU_RUST
    Constant("available") { true }
    AsyncFunction("profile") { (input: String) -> String? in
      ImuSession().send(input)
    }
    Class(ImuSession.self) {
      Constructor { ImuSession() }
      Function("send") { (session: ImuSession, event: String) -> String? in
        session.send(event)
      }
    }
    #else
    Constant("available") { false }
    #endif
  }
}
