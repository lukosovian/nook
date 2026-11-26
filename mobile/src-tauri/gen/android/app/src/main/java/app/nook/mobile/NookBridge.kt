package app.nook.mobile

import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL

/**
 * Web tarafının (React) yapamadığı Android işleri: window.NookNative. Uzun işler sonucu
 * window.__nookNative(olay, json) ile bildirir.
 */
class NookBridge(private val act: MainActivity, private val web: WebView) {
    private val ctx: Context = act.applicationContext

    fun emit(event: String, data: JSONObject = JSONObject()) {
        val js = "window.__nookNative && window.__nookNative(${JSONObject.quote(event)}, $data)"
        web.post { web.evaluateJavascript(js, null) }
    }

    // ------------------------------------------------------------ Eşleşme

    /** Bildirim servisi ve paylaşım uygulama kapalıyken de PC'ye ulaşabilsin */
    @JavascriptInterface
    fun setPairing(json: String) {
        val p = PcLink.prefs(ctx).edit()
        if (json.isEmpty()) p.remove("pairing") else p.putString("pairing", json)
        p.apply()
    }

    @JavascriptInterface
    fun flushOutbox() = PcLink.flushOutbox(ctx)

    // ------------------------------------------------------------ Ağ ve Tailscale

    /** { online, wifi, cell, vpn, ips: [telefonun Wi-Fi adresleri] } */
    @Suppress("DEPRECATION")
    @JavascriptInterface
    fun netInfo(): String {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        var wifi = false
        var cell = false
        var vpn = false
        val ips = JSONArray()
        for (n in cm.allNetworks) {
            val caps = cm.getNetworkCapabilities(n) ?: continue
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                vpn = true
                continue
            }
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                wifi = true
                cm.getLinkProperties(n)?.linkAddresses?.forEach { a -> if (a.address is Inet4Address) ips.put(a.address.hostAddress) }
            }
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) cell = true
        }
        return JSONObject().put("online", wifi || cell).put("wifi", wifi).put("cell", cell).put("vpn", vpn).put("ips", ips).toString()
    }

    @JavascriptInterface
    fun tailscaleInstalled(): Boolean = runCatching { ctx.packageManager.getPackageInfo(TS, 0); true }.getOrDefault(false)

    /** Tailscale'i bağlar (kapalıysa). Biz açtıysak Nook kapanınca kapatılır. */
    @JavascriptInterface
    fun tailscaleUp(): Boolean {
        if (!tailscaleInstalled()) return false
        val vpnOn = JSONObject(netInfo()).optBoolean("vpn")
        if (vpnOn) return true
        PcLink.prefs(ctx).edit().putBoolean("tsOurs", true).apply()
        ctx.sendBroadcast(Intent("com.tailscale.ipn.CONNECT_VPN").setComponent(ComponentName(TS, "$TS.IPNReceiver")))
        return true
    }

    /** Yalnızca Nook açtıysa kapatır */
    @JavascriptInterface
    fun tailscaleDown(): Boolean = tailscaleOff(ctx)

    @JavascriptInterface
    fun openTailscale() {
        val i = ctx.packageManager.getLaunchIntentForPackage(TS)
            ?: Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$TS"))
        act.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // ------------------------------------------------------------ Güncelleme

    /** APK'yı indirip Android'in kurulum ekranını açar: olaylar "apk" {phase: progress|install|permission|error} */
    @JavascriptInterface
    fun installApk(url: String) {
        if (Build.VERSION.SDK_INT >= 26 && !ctx.packageManager.canRequestPackageInstalls()) {
            // Önce "bu kaynaktan uygulama yükle" izni; dönünce MainActivity.onResume kaldığı yerden devam eder
            act.pendingApk = url
            emit("apk", JSONObject().put("phase", "permission"))
            act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}")))
            return
        }
        Thread {
            try {
                val dir = File(ctx.cacheDir, "update").apply { mkdirs() }
                dir.listFiles()?.forEach { it.delete() }
                val file = File(dir, "NookMobil.apk")
                // Yavaş ya da kopan bağlantıda süresiz takılmasın: 20 sn bağlanamaz, 30 sn hiç veri gelmezse vazgeç
                fun open(u: URL) = (u.openConnection() as HttpURLConnection).apply {
                    connectTimeout = 20_000
                    readTimeout = 30_000
                }
                var c = open(URL(url))
                // GitHub başka bir alan adına yönlendirir
                var hops = 0
                while (c.responseCode in 300..399 && hops++ < 5) {
                    val next = c.getHeaderField("Location")
                    c.disconnect()
                    c = open(URL(URL(url), next))
                }
                if (c.responseCode != 200) throw Exception("İndirilemedi (${c.responseCode})")
                val total = c.contentLengthLong
                var got = 0L
                var lastPct = -1
                c.inputStream.use { inp ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = inp.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            got += n
                            val pct = if (total > 0) (got * 100 / total).toInt() else -1
                            if (pct != lastPct) {
                                lastPct = pct
                                emit("apk", JSONObject().put("phase", "progress").put("pct", pct))
                            }
                        }
                    }
                }
                c.disconnect()
                val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
                val i = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                act.startActivity(i)
                emit("apk", JSONObject().put("phase", "install"))
            } catch (e: Exception) {
                // Ham Java iletisi yerine anlaşılır Türkçe
                val msg = when (e) {
                    is java.net.SocketTimeoutException -> "İndirme durdu: bağlantı çok yavaş ya da koptu. Yeniden dene."
                    is java.net.UnknownHostException, is java.net.ConnectException -> "İnternete ulaşılamadı. Bağlantını kontrol edip yeniden dene."
                    is java.io.IOException -> if (e.message?.startsWith("İndirilemedi") == true) e.message!! else "İndirme yarıda kaldı. Yeniden dene."
                    else -> e.message?.takeIf { it.startsWith("İndirilemedi") } ?: "İndirilemedi. Yeniden dene."
                }
                emit("apk", JSONObject().put("phase", "error").put("message", msg))
            }
        }.start()
    }

    // ------------------------------------------------------------ Görseller

    /**
     * Android 9 ve öncesi: Resimler / İndirilenler'e yazmak depolama izni ister. İzin yoksa sorar ve false
     * döner (kullanıcı izin verip yeniden dener).
     */
    private fun storageOk(): Boolean {
        if (Build.VERSION.SDK_INT >= 29) return true
        val perm = android.Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (act.checkSelfPermission(perm) == android.content.pm.PackageManager.PERMISSION_GRANTED) return true
        act.runOnUiThread { act.requestPermissions(arrayOf(perm), MainActivity.STORAGE) }
        return false
    }

    /** Galeriye kaydeder (Resimler/Nook). Boş dönerse tamam, değilse hata metni. */
    @JavascriptInterface
    fun saveImage(b64: String, name: String): String = try {
        if (!storageOk()) throw PcLink.NookError(STORAGE_MSG)
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val mime = if (name.endsWith(".png", true)) "image/png" else "image/jpeg"
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, name)
                put(MediaStore.Images.Media.MIME_TYPE, mime)
                put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Nook")
            }
            val uri = ctx.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: throw PcLink.NookError("Galeriye yazılamadı")
            ctx.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
        } else {
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Nook").apply { mkdirs() }
            val file = File(dir, name)
            file.writeBytes(bytes)
            // Eski Android'de galeri dosyayı ancak taranınca görür
            android.media.MediaScannerConnection.scanFile(ctx, arrayOf(file.absolutePath), arrayOf(mime), null)
        }
        ""
    } catch (e: Exception) {
        PcLink.tr(e, "Kaydedilemedi")
    }

    /** Android'in paylaş menüsü (WhatsApp'a gönder vb.) */
    @JavascriptInterface
    fun shareImage(b64: String, name: String) {
        val dir = File(ctx.cacheDir, "share").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, name)
        file.writeBytes(Base64.decode(b64, Base64.DEFAULT))
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND).setType("image/*").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        act.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // ------------------------------------------------------------ Uzaktan kontrol

    /** Uzaktan kontrol ekranı: yatay döner, tam ekran olur ve ekran kapanmaz; çıkınca eski hâline */
    @JavascriptInterface
    fun remoteMode(on: Boolean) {
        act.runOnUiThread {
            act.requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            val bars = WindowCompat.getInsetsController(act.window, act.window.decorView)
            if (on) {
                bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                bars.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                bars.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    // ------------------------------------------------------------ Raf

    /**
     * Raftaki dosyayı indirir (İndirilenler › Nook) ve açar: olaylar "download" {id, sent, size} / {id, done} /
     * {id, error}. Açacak uygulama yoksa yalnızca kaydedilir.
     */
    @JavascriptInterface
    fun downloadShelf(id: String, name: String) {
        Thread {
            // Yarıda kalırsa yarım dosya kalmasın
            var pending: Uri? = null
            var file: File? = null
            try {
                if (!storageOk()) throw PcLink.NookError(STORAGE_MSG)
                val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
                val uri: Uri
                if (Build.VERSION.SDK_INT >= 29) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, mime)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Nook")
                        // İnerken başka uygulamalar görmesin; bitince açılır
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw PcLink.NookError("İndirilenler'e yazılamadı")
                    pending = uri
                } else {
                    @Suppress("DEPRECATION")
                    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Nook").apply { mkdirs() }
                    val f = File(dir, name)
                    file = f
                    uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
                }
                PcLink.getStream(ctx, "/v1/shelf/file?id=" + Uri.encode(id)) { input, size ->
                    val out = file?.outputStream() ?: ctx.contentResolver.openOutputStream(uri) ?: throw PcLink.NookError("Dosya yazılamadı")
                    out.use {
                        val buf = ByteArray(64 * 1024)
                        var sent = 0L
                        var last = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            it.write(buf, 0, n)
                            sent += n
                            if (sent - last > 256 * 1024) {
                                last = sent
                                emit("download", JSONObject().put("id", id).put("sent", sent).put("size", size))
                            }
                        }
                    }
                }
                pending?.let { ctx.contentResolver.update(it, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null) }
                pending = null
                file?.let { android.media.MediaScannerConnection.scanFile(ctx, arrayOf(it.absolutePath), arrayOf(mime), null) }
                file = null
                emit("download", JSONObject().put("id", id).put("done", true))
                val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { act.startActivity(view) }
            } catch (e: Exception) {
                pending?.let { u -> runCatching { ctx.contentResolver.delete(u, null, null) } }
                file?.let { f -> runCatching { f.delete() } }
                emit("download", JSONObject().put("id", id).put("error", PcLink.tr(e, "İndirilemedi")))
            }
        }.start()
    }

    /** Telefondan dosya seç: seçilenler "Paylaş › Nook" gibi gönderme sayfasına gelir (PC'de rafa düşer) */
    @JavascriptInterface
    fun pickFiles() {
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        act.runOnUiThread { act.startActivityForResult(i, MainActivity.PICK_FILES) }
    }

    // ------------------------------------------------------------ Bildirimler

    @JavascriptInterface
    fun notifAccess(): Boolean = NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)

    @JavascriptInterface
    fun openNotifAccess() {
        act.startActivity(Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Nook Mobil'in kendi bildirimleri (su hatırlatması) gösterilebiliyor mu */
    @JavascriptInterface
    fun notifyEnabled(): Boolean = NotificationManagerCompat.from(ctx).areNotificationsEnabled()

    /** Bildirim iznini sor (Android 13+); sorulamıyorsa (önceden reddedildi, eski Android) uygulamanın bildirim ayarları */
    @JavascriptInterface
    fun askNotify() {
        act.runOnUiThread {
            val perm = "android.permission.POST_NOTIFICATIONS"
            val asked = PcLink.prefs(ctx).getBoolean("askedNotify", false)
            if (Build.VERSION.SDK_INT >= 33 && act.checkSelfPermission(perm) != android.content.pm.PackageManager.PERMISSION_GRANTED && (!asked || act.shouldShowRequestPermissionRationale(perm))) {
                PcLink.prefs(ctx).edit().putBoolean("askedNotify", true).apply()
                act.requestPermissions(arrayOf(perm), MainActivity.NOTIFY)
            } else {
                openNotifySettings()
            }
        }
    }

    @JavascriptInterface
    fun openNotifySettings() {
        val i = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
        else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
        act.runOnUiThread { runCatching { act.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
    }

    /** Gelen aramayı PC'den sessize alma izni (Rahatsız Etmeyin erişimi) */
    @JavascriptInterface
    fun callMuteAccess(): Boolean = NookNotifService.canMute(ctx)

    @JavascriptInterface
    fun openCallMuteAccess() {
        act.startActivity(Intent(android.provider.Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** { on, muted: [paket], apps: {paket: ad} } */
    @JavascriptInterface
    fun notifPrefs(): String {
        val p = PcLink.prefs(ctx)
        return JSONObject()
            .put("on", p.getBoolean("notifOn", true))
            .put("muted", runCatching { JSONArray(p.getString("notifMuted", "[]")) }.getOrDefault(JSONArray()))
            .put("apps", runCatching { JSONObject(p.getString("notifApps", null) ?: "{}") }.getOrDefault(JSONObject()))
            .put("queued", runCatching { JSONArray(p.getString("outbox", "[]")).length() }.getOrDefault(0))
            .put("bound", p.getBoolean("notifBound", false))
            .put("water", p.getBoolean("waterOn", true))
            .put("pushClaude", p.getBoolean("pushClaude", true))
            .put("pushClip", p.getBoolean("pushClip", true))
            .put("lockMedia", p.getBoolean("lockMedia", false))
            .toString()
    }

    /** Uygulamanın simgesi (Bildirimler › Uygulamalar listesi): "data:image/png;base64,…" ya da "" */
    @JavascriptInterface
    fun appIcon(pkg: String): String = runCatching {
        val d = ctx.packageManager.getApplicationIcon(pkg)
        val size = 64
        val bmp = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888)
        d.setBounds(0, 0, size, size)
        d.draw(android.graphics.Canvas(bmp))
        val out = java.io.ByteArrayOutputStream()
        bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
        "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }.getOrDefault("")

    /** Deneme bildirimi PC'ye: sonuç "notiftest" {ok} olayıyla */
    @JavascriptInterface
    fun testNotif() {
        NookNotifService.rebind(ctx)
        PcLink.io.execute {
            val body = JSONObject()
                .put("app", "Nook Mobil")
                .put("pkg", ctx.packageName)
                .put("title", "Deneme bildirimi")
                .put("text", "Telefondan gelen bildirimler burada görünecek")
                .put("at", System.currentTimeMillis())
            emit("notiftest", JSONObject().put("ok", PcLink.post(ctx, "/v1/notify", body.toString().toByteArray()) != null))
        }
    }

    /** Android pil tasarrufu Nook'u arka planda kısıtlamıyor mu (kısıtlarsa bildirimler PC'ye gidemez) */
    @JavascriptInterface
    fun batteryFree(): Boolean = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(ctx.packageName)

    /** "Pil kısıtlamasını kaldır" sorusu; olmazsa uygulamanın pil ayarları */
    @JavascriptInterface
    fun askBatteryFree() {
        val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        act.runOnUiThread { runCatching { act.startActivity(ask) }.onFailure { runCatching { act.startActivity(details) } } }
    }

    /** Xiaomi/HyperOS gibi telefonlarda "Otomatik başlatma" izni; yoksa uygulama bilgisi sayfası */
    @JavascriptInterface
    fun openAutostart() {
        val tries = listOf(
            Intent().setComponent(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")),
            Intent().setComponent(ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity")),
            Intent().setComponent(ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")),
        )
        act.runOnUiThread {
            for (i in tries) {
                if (runCatching { act.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess) break
            }
        }
    }

    /** Otomatik başlatma ayarı olan bir telefon mu (Xiaomi, Oppo, Huawei…) */
    @JavascriptInterface
    fun hasAutostart(): Boolean = Build.MANUFACTURER.lowercase() in setOf("xiaomi", "redmi", "poco", "oppo", "realme", "oneplus", "huawei", "honor", "vivo")

    @JavascriptInterface
    fun setNotifPrefs(json: String) {
        val j = JSONObject(json)
        PcLink.prefs(ctx).edit()
            .putBoolean("notifOn", j.optBoolean("on", true))
            .putString("notifMuted", (j.optJSONArray("muted") ?: JSONArray()).toString())
            .putBoolean("waterOn", j.optBoolean("water", true))
            .putBoolean("pushClaude", j.optBoolean("pushClaude", true))
            .putBoolean("pushClip", j.optBoolean("pushClip", true))
            .putBoolean("lockMedia", j.optBoolean("lockMedia", false))
            .apply()
        WaterReceiver.kick(ctx)
        if (!j.optBoolean("lockMedia", false)) act.runOnUiThread { PcPush.mediaOff(ctx) }
        NookNotifService.startReplyPoller(ctx)
    }

    // ------------------------------------------------------------ Paylaşım (başka uygulamadan "Nook'a gönder")

    /** Bekleyen paylaşım: { text } ya da { files: [{ name, size, mime }] }; yoksa "" */
    /** Simge kısayolu / bildirimden istenen ekran ya da iş (hum, paste, shot, wake, claude, media); yoksa "" */
    @JavascriptInterface
    fun takeOpen(): String {
        val o = act.openReq ?: return ""
        act.openReq = null
        return o
    }

    @JavascriptInterface
    fun peekShare(): String = act.shared?.toString() ?: ""

    @JavascriptInterface
    fun clearShare() {
        act.shared = null
        act.sharedUris = emptyList()
    }

    /** Paylaşılan dosyaları PC'ye yollar: olaylar "upload" {i, sent, size} / {done} / {error} */
    @JavascriptInterface
    fun uploadShared(host: String) {
        val uris = act.sharedUris
        val files = act.shared?.optJSONArray("files") ?: return
        Thread {
            try {
                for (i in uris.indices) {
                    val f = files.getJSONObject(i)
                    val name = f.getString("name")
                    val path = "/v1/file?name=" + Uri.encode(name)
                    var last = 0L
                    PcLink.postStream(ctx, host, path, { ctx.contentResolver.openInputStream(uris[i]) ?: throw PcLink.NookError("Dosya açılamadı") }) { sent, size ->
                        if (sent == size || sent - last > 512 * 1024) {
                            last = sent
                            emit("upload", JSONObject().put("i", i).put("sent", sent).put("size", size))
                        }
                    }
                }
                emit("upload", JSONObject().put("done", true))
            } catch (e: Exception) {
                emit("upload", JSONObject().put("error", PcLink.tr(e, "Gönderilemedi")))
            }
        }.start()
    }

    companion object {
        const val TS = "com.tailscale.ipn"
        const val STORAGE_MSG = "Kaydetmek için depolama iznini ver, sonra yeniden dene."

        /** Nook'un açtığı Tailscale'i kapatır (kullanıcı kendisi açtıysa dokunmaz) */
        fun tailscaleOff(ctx: Context): Boolean {
            val p = PcLink.prefs(ctx)
            if (!p.getBoolean("tsOurs", false)) return false
            p.edit().putBoolean("tsOurs", false).apply()
            ctx.sendBroadcast(Intent("com.tailscale.ipn.DISCONNECT_VPN").setComponent(ComponentName(TS, "$TS.IPNReceiver")))
            return true
        }

        /** Paylaşım niyetindeki dosyaların adı ve boyutu */
        fun describe(ctx: Context, uris: List<Uri>): JSONArray {
            val arr = JSONArray()
            for (u in uris) {
                var name = u.lastPathSegment ?: "dosya"
                var size = -1L
                runCatching {
                    ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                            c.getString(0)?.let { name = it }
                            if (!c.isNull(1)) size = c.getLong(1)
                        }
                    }
                }
                if (size < 0) size = runCatching { ctx.contentResolver.openAssetFileDescriptor(u, "r")?.use { it.length } ?: -1L }.getOrDefault(-1L)
                arr.put(JSONObject().put("name", name).put("size", size).put("mime", ctx.contentResolver.getType(u) ?: ""))
            }
            return arr
        }
    }
}
