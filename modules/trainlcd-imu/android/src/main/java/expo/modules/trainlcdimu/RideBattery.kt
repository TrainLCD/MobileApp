package expo.modules.trainlcdimu

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import java.util.concurrent.atomic.AtomicInteger

// A discharge counter belongs to the whole device. Invalidate even a brief
// power connection between two otherwise unplugged samples.
internal class RideBattery : BroadcastReceiver() {
  private val generation = AtomicInteger()
  private var owner: Context? = null

  override fun onReceive(context: Context, intent: Intent) {
    generation.incrementAndGet()
  }

  @Synchronized
  fun stop() {
    val context = owner ?: return
    owner = null
    context.unregisterReceiver(this)
  }

  @Synchronized
  fun sample(context: Context?, nextMode: String): Map<String, Any>? {
    try {
      if (context == null || nextMode == "cancel") return null
      if (owner == null) {
        if (nextMode == "end") return null
        context.registerReceiver(this, IntentFilter().apply {
          addAction(Intent.ACTION_POWER_CONNECTED)
          addAction(Intent.ACTION_POWER_DISCONNECTED)
        })
        owner = context
        generation.incrementAndGet()
      }
      val epoch = generation.get()
      val state = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        ?: return null
      if (state.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) != 0 ||
          state.getIntExtra(BatteryManager.EXTRA_STATUS, -1) != BatteryManager.BATTERY_STATUS_DISCHARGING) {
        return null
      }
      val battery = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager ?: return null
      val nWh = battery.getLongProperty(BatteryManager.BATTERY_PROPERTY_ENERGY_COUNTER)
      if (nWh > 0) return mapOf("remaining" to nWh.toDouble(), "unit" to "mWh", "generation" to epoch)
      val uAh = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
      if (uAh <= 0) return null
      return mapOf("remaining" to uAh.toDouble(), "unit" to "mAh", "generation" to epoch)
    } finally {
      if (nextMode == "end" || nextMode == "cancel") stop()
    }
  }
}
