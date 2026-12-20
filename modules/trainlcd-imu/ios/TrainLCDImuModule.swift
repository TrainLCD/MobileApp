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
