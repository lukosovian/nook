package app.nook.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var bridge: NookBridge? = null
  /** "Bilinmeyen uygulamaları yükle" izni verilince kaldığı yerden devam edecek güncelleme */
  var pendingApk: String? = null
  /** Başka uygulamadan "Nook'a gönder" ile gelenler (web tarafı peekShare ile okur) */
  var shared: JSONObject? = null
  var sharedUris: List<Uri> = emptyList()
  /** Simge kısayolundan ya da bildirimden istenen ekran/iş (nook-mobile://open/hum); web tarafı takeOpen ile alır */
  var openReq: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    readShare(intent)
    readOpen(intent)
  }

  private fun readOpen(intent: Intent?): Boolean {
    val d = intent?.data ?: return false
    if (d.scheme != "nook-mobile" || d.host != "open") return false
    openReq = d.lastPathSegment ?: return false
    return true
  }

  override fun onWebViewCreate(webView: WebView) {
    val b = NookBridge(this, webView)
    bridge = b
    webView.addJavascriptInterface(b, "NookNative")
    // Telefonda yazı büyütülmüşse uygulamadaki yazı da büyüsün (düzen bozulmasın diye en fazla %130)
    val scale = resources.configuration.fontScale
    if (scale > 1.01f) webView.settings.textZoom = (scale * 100).toInt().coerceAtMost(130)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (readShare(intent)) bridge?.emit("share")
    if (readOpen(intent)) bridge?.emit("open")
  }

  @Suppress("DEPRECATION")
  private fun readShare(intent: Intent?): Boolean {
    if (intent == null) return false
    val uris: List<Uri> = when (intent.action) {
      Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri)
      Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()
      else -> return false
    }
    if (uris.isNotEmpty()) {
      sharedUris = uris
      shared = JSONObject().put("files", NookBridge.describe(this, uris))
      return true
    }
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: return false
    sharedUris = emptyList()
    shared = JSONObject().put("text", text)
    return true
  }

  /** Raf › Telefondan ekle: seçilen dosyalar gönderme sayfasına (paylaşımla aynı yol) */
  @Deprecated("startActivityForResult")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != PICK_FILES || resultCode != RESULT_OK || data == null) return
    val uris = data.clipData?.let { c -> (0 until c.itemCount).map { c.getItemAt(it).uri } } ?: listOfNotNull(data.data)
    if (uris.isEmpty()) return
    sharedUris = uris
    shared = JSONObject().put("files", NookBridge.describe(this, uris))
    bridge?.emit("share")
  }

  companion object {
    const val PICK_FILES = 31
    /** İzin istekleri: bildirim (su hatırlatması), eski Android'de depolama */
    const val NOTIFY = 7
    const val STORAGE = 8
  }

  /** Bildirim izni cevaplandı: ana ekrandaki uyarı kartı tazelensin */
  @Deprecated("requestPermissions")
  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == NOTIFY) bridge?.emit("notifyperm")
  }

  override fun onStart() {
    super.onStart()
    alarm(false)
    if (androidx.core.app.NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)) NookNotifService.rebind(this)
    WaterReceiver.kick(this)
    // PC'den haberler (Claude onayı, pano, telefonu bul): bildirim erişimi yoksa yoklama uygulama açıkken başlar
    NookNotifService.startReplyPoller(applicationContext)
    askNotifyPermission()
    bridge?.emit("resume")
  }

  override fun onResume() {
    super.onResume()
    val apk = pendingApk
    if (apk != null && (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls())) {
      pendingApk = null
      bridge?.installApk(apk)
    }
  }

  override fun onStop() {
    super.onStop()
    // Nook'un açtığı Tailscale: uygulamadan çıkıldıktan bir süre sonra kapanır (geri dönülürse iptal)
    if (PcLink.prefs(this).getBoolean("tsOurs", false)) alarm(true)
  }

  override fun onDestroy() {
    if (isFinishing) NookBridge.tailscaleOff(this)
    super.onDestroy()
  }

  /** Android 13+: su hatırlatmasını telefonda gösterebilmek için bir kez izin iste (eşleştikten sonra) */
  private fun askNotifyPermission() {
    if (Build.VERSION.SDK_INT < 33 || PcLink.pairing(this) == null) return
    val p = PcLink.prefs(this)
    if (p.getBoolean("askedNotify", false)) return
    if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
    p.edit().putBoolean("askedNotify", true).apply()
    requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), NOTIFY)
  }

  private fun alarm(on: Boolean) {
    val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val pi = PendingIntent.getBroadcast(this, 0, Intent(this, TailscaleOffReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    if (on) am.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + 90_000, pi) else am.cancel(pi)
  }
}

/** Nook'tan çıkıldıktan sonra Nook'un açtığı Tailscale'i kapatır (uygulama o arada kapansa da çalışır) */
class TailscaleOffReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    NookBridge.tailscaleOff(context)
  }
}
