package expo.modules.trainlcdimu

import android.os.SystemClock
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.sharedobjects.SharedObject
import expo.modules.sensors.modules.RideMotionFeed

class TrainLCDImuModule : Module() {
  init {
    System.loadLibrary("trainlcd_imu")
  }

  private external fun cpuMs(thread: Boolean): Double

  private fun motionClock() = SystemClock.elapsedRealtimeNanos() / 1e6
  private val battery = RideBattery()
  private val lock = Any()
  private var active = ""
  private var sink: ((String, String, Boolean) -> Unit)? = null

  private fun stop() = synchronized(lock) {
    if (RideMotionFeed.receive === sink) RideMotionFeed.receive = null
    sink = null
    active = ""
  }

  override fun definition() = ModuleDefinition {
    Name("TrainLCDImu")
    Constant("available") { true }
    Constant("imuCheckpoint") { true }
    Events("rideDecision")
    Function("motionClock") { motionClock() }
    OnDestroy {
      stop()
      battery.stop()
    }
    Function("rideEnergy") { nextMode: String ->
      battery.sample(appContext.reactContext?.applicationContext, nextMode)
    }
    Function("stopRide") { id: String ->
      synchronized(lock) { if (active == id) stop() }
    }
    Function("startRide") { id: String, trial: ImuSession, distance: ImuSession? ->
      synchronized(lock) {
        active = id
        sink = listener@{ owner, data, field ->
          val receivedMs = motionClock()
          synchronized(lock) {
            if (active != id || owner != id) return@listener
            val input = if (field) data else """{"op":"motion","data":$data,"distance":false}"""
            val result = trial.send("""{"kind":"live","input":$input}""")
            val estimate = if (field || result == null || distance == null) "null" else
              distance.send("""{"kind":"live","input":{"op":"motion","data":$data,"distance":true}}""")
            if (result == null || estimate == null) {
              stop()
              val failure = mutableMapOf<String, Any>("id" to id, "failed" to true, "receivedMs" to receivedMs)
              if (field) failure["field"] = data else failure["retry"] = data
              if (result != null) failure["trial"] = result
              sendEvent("rideDecision", failure)
            } else if (result != "null" || estimate != "null") {
              sendEvent("rideDecision", mapOf(
                "id" to id, "trial" to result, "distance" to estimate, "receivedMs" to receivedMs
              ))
            }
          }
        }
        RideMotionFeed.receive = sink
      }
    }
    // A synchronous call samples the calling JS thread, including native work.
    Function("cpuTimes") {
      listOf(cpuMs(false), cpuMs(true), android.os.Process.myTid().toDouble())
    }
    if (BuildConfig.DEBUG) {
      AsyncFunction("profile") { input: String ->
        val session = ImuSession()
        try {
          session.send(input)
        } finally {
          session.close()
        }
      }
    }
    Class(ImuSession::class) {
      Constructor { ImuSession() }
      Function("send") { session: ImuSession, event: String -> session.send(event) }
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
