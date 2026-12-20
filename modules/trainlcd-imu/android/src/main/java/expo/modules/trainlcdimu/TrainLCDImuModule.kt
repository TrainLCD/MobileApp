package expo.modules.trainlcdimu

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.sharedobjects.SharedObject

class TrainLCDImuModule : Module() {
  private val available by lazy {
    if (!BuildConfig.DEBUG) return@lazy false
    try {
      System.loadLibrary("trainlcd_imu")
      true
    } catch (_: UnsatisfiedLinkError) {
      false
    }
  }

  override fun definition() = ModuleDefinition {
    Name("TrainLCDImu")
    Constant("available") { available }
    if (available) {
      AsyncFunction("profile") { input: String ->
        val session = ImuSession()
        try {
          session.send(input)
        } finally {
          session.close()
        }
      }
      Class(ImuSession::class) {
        Constructor { ImuSession() }
        Function("send") { session: ImuSession, event: String -> session.send(event) }
      }
    }
  }
}

class ImuSession : SharedObject() {
  private external fun create(): Long
  private external fun process(handle: Long, event: String): String?
  private external fun destroy(handle: Long)

  private var handle = create()

  @Synchronized
  fun send(event: String): String? = if (handle == 0L) null else process(handle, event)

  @Synchronized
  fun close() {
    destroy(handle)
    handle = 0L
  }

  override fun sharedObjectDidRelease() {
    close()
    super.sharedObjectDidRelease()
  }
}
