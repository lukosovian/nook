package app.nook.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.VolumeProvider
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/**
 * PC'den telefona gelen haberler (bildirim yanıtlarıyla aynı uzun yoklamadan, `push` alanıyla gelir):
 * - claude: Claude Code izin bekliyor → "İzin ver / Reddet" düğmeli bildirim; claude-gone → bildirim kalkar
 * - clip: PC'de "Telefona gönder" → "Kopyala" düğmeli bildirim (Android arka planda panoyu okumaya izin vermez,
 *   yazmaya verir; kullanıcı düğmeye basınca yazılır)
 * - find: "Telefonumu bul" → telefon sessizde bile alarm sesiyle tam sesle çalar
 * - media: PC'de çalan şarkı → kilit ekranında ve saatte kumanda (MediaSession); ses tuşları PC'nin sesini değiştirir
 *
 * Telefonda hangilerinin isteneceği Bildirimler ekranından seçilir (pushClaude, pushClip, lockMedia).
 */
object PcPush {
    private const val CH_CLAUDE = "claude"
    private const val CH_CLIP = "pcclip"
    private const val CH_FIND = "find"
    private const val CH_MEDIA = "pcmedia"

    private const val ID_CLIP = 7101
    private const val ID_FIND = 7102
    private const val ID_MEDIA = 7103
    private const val ID_CLAUDE = 7200

    const val ACTION_CLAUDE = "app.nook.mobile.CLAUDE"
    const val ACTION_COPY = "app.nook.mobile.COPY"
    const val ACTION_FIND_STOP = "app.nook.mobile.FIND_STOP"
    const val ACTION_MEDIA = "app.nook.mobile.MEDIA"

    private val main = Handler(Looper.getMainLooper())

    // ------------------------------------------------------------ Abonelik

    /** Telefonun PC'den istediği haberler: yoklamada ?push= ile gider */
    fun kinds(ctx: Context): String {
        if (PcLink.pairing(ctx) == null) return ""
        val p = PcLink.prefs(ctx)
        val list = mutableListOf("find")
        if (p.getBoolean("pushClaude", true)) list.add("claude")
        if (p.getBoolean("pushClip", true)) list.add("clip")
        if (p.getBoolean("lockMedia", false)) list.add("media")
        return list.joinToString(",")
    }

    /** Eşleşmiş telefonda yoklama hep sürsün (telefonu bul her zaman istenir) */
    fun wanted(ctx: Context): Boolean = PcLink.pairing(ctx) != null

    /** Yoklama adresine eklenecekler: istenen haberler ve telefonun pili */
    fun query(ctx: Context): String {
        val k = kinds(ctx)
        if (k.isEmpty()) return ""
        val sb = StringBuilder("&push=").append(k)
        runCatching {
            val bm = ctx.getSystemService(BatteryManager::class.java)
            val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
            if (pct in 0..100) sb.append("&bat=").append(pct).append("&chg=").append(if (bm.isCharging) "1" else "0")
        }
        return sb.toString()
    }

    /** Yoklamadan gelen bir haber; `push` alanı yoksa false (bildirim yanıtıdır, çağıran işler) */
    fun handle(ctx: Context, item: JSONObject): Boolean {
        val kind = item.optString("push")
        if (kind.isEmpty()) return false
        runCatching {
            when (kind) {
                "claude" -> claude(ctx, item)
                "claude-gone" -> NotificationManagerCompat.from(ctx).cancel(ID_CLAUDE + (item.optLong("id") % 1000).toInt())
                "clip" -> clip(ctx, item.optString("text"))
                "find" -> main.post { ring(ctx) }
                "media" -> main.post { media(ctx, item.optJSONObject("media")) }
            }
        }
        return true
    }

    private fun channel(ctx: Context, id: String, name: String, importance: Int) {
        if (Build.VERSION.SDK_INT < 26) return
        val m = ctx.getSystemService(NotificationManager::class.java)
        if (m.getNotificationChannel(id) == null) {
            m.createNotificationChannel(NotificationChannel(id, name, importance).apply {
                if (id == CH_MEDIA || id == CH_FIND) setSound(null, null)
            })
        }
    }

    private fun broadcast(ctx: Context, action: String, code: Int, extras: (Intent) -> Unit = {}): PendingIntent {
        val i = Intent(ctx, PushReceiver::class.java).setAction(action)
        extras(i)
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** Uygulamayı açar; `screen` verilirse o ekran (nook-mobile://open/…) */
    fun openApp(ctx: Context, screen: String? = null, code: Int = 0): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (screen != null) i.setAction(Intent.ACTION_VIEW).setData(Uri.parse("nook-mobile://open/$screen"))
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun toast(ctx: Context, text: String) {
        main.post { runCatching { Toast.makeText(ctx.applicationContext, text, Toast.LENGTH_SHORT).show() } }
    }

    // ------------------------------------------------------------ Claude onayı

    private fun claude(ctx: Context, item: JSONObject) {
        val nm = NotificationManagerCompat.from(ctx)
        if (!nm.areNotificationsEnabled()) return
        channel(ctx, CH_CLAUDE, "Claude onayları", NotificationManager.IMPORTANCE_HIGH)
        val id = item.optLong("id")
        val nid = ID_CLAUDE + (id % 1000).toInt()
        val tool = item.optString("tool").ifEmpty { "Claude" }
        val project = item.optString("project")
        val title = item.optString("title").ifEmpty { item.optString("detail") }
        val question = item.optBoolean("question", false)
        val b = NotificationCompat.Builder(ctx, CH_CLAUDE)
            .setSmallIcon(R.drawable.ic_stat_nook)
            .setColor(0xFFD97757.toInt())
            .setContentTitle(if (question) "Claude soru soruyor" else "Claude izin istiyor · $tool")
            .setContentText(listOf(project, title).filter { it.isNotEmpty() }.joinToString(" · ").take(300))
            .setStyle(NotificationCompat.BigTextStyle().bigText(listOf(project, title, item.optString("detail")).filter { it.isNotEmpty() }.distinct().joinToString("\n").take(800)))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(openApp(ctx, "claude", nid))
            .setAutoCancel(true)
        // Soruların cevabı seçenekli: uygulamada cevaplanır
        if (!question) {
            b.addAction(0, "İzin ver", broadcast(ctx, ACTION_CLAUDE, nid * 2) { it.putExtra("id", id).putExtra("decision", "allow") })
            b.addAction(0, "Reddet", broadcast(ctx, ACTION_CLAUDE, nid * 2 + 1) { it.putExtra("id", id).putExtra("decision", "deny") })
        }
        runCatching { nm.notify(nid, b.build()) }
    }

    fun decide(ctx: Context, id: Long, decision: String) {
        NotificationManagerCompat.from(ctx).cancel(ID_CLAUDE + (id % 1000).toInt())
        PcLink.io.execute {
            val body = JSONObject().put("askId", id).put("decision", decision).toString().toByteArray()
            PcLink.send(ctx, "/v1/claude/decide", body)
                .onSuccess { toast(ctx, if (decision == "allow") "Claude'a izin verildi" else "Claude'un isteği reddedildi") }
                .onFailure { toast(ctx, PcLink.tr(it, "Gönderilemedi")) }
        }
    }

    // ------------------------------------------------------------ PC panosu

    private fun clip(ctx: Context, text: String) {
        if (text.isBlank()) return
        PcLink.prefs(ctx).edit().putString("pcClip", text).apply()
        val nm = NotificationManagerCompat.from(ctx)
        if (!nm.areNotificationsEnabled()) return
        channel(ctx, CH_CLIP, "PC'den gelen pano", NotificationManager.IMPORTANCE_DEFAULT)
        val copy = broadcast(ctx, ACTION_COPY, ID_CLIP)
        val n = NotificationCompat.Builder(ctx, CH_CLIP)
            .setSmallIcon(R.drawable.ic_stat_nook)
            .setColor(0xFF3D8BFF.toInt())
            .setContentTitle("PC'den kopyalandı")
            .setContentText(text.replace(Regex("\\s+"), " ").take(200))
            .setContentIntent(copy)
            .setAutoCancel(true)
            .addAction(0, "Kopyala", copy)
            .build()
        runCatching { nm.notify(ID_CLIP, n) }
    }

    fun copy(ctx: Context) {
        val text = PcLink.prefs(ctx).getString("pcClip", null) ?: return
        runCatching {
            ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Nook", text))
            // Android 13+ kendi "Kopyalandı" balonunu gösterir
            if (Build.VERSION.SDK_INT < 33) toast(ctx, "Kopyalandı")
        }.onFailure { toast(ctx, "Kopyalanamadı") }
        NotificationManagerCompat.from(ctx).cancel(ID_CLIP)
    }

    // ------------------------------------------------------------ Telefonumu bul

    private var player: MediaPlayer? = null
    private var savedAlarm = -1
    private val FIND_TOKEN = Any()

    /** Alarm sesiyle (sessiz modda da duyulur) en yüksek seste bir dakika çalar */
    private fun ring(ctx: Context) {
        stopRing(ctx)
        val app = ctx.applicationContext
        val am = app.getSystemService(AudioManager::class.java)
        runCatching {
            savedAlarm = am.getStreamVolume(AudioManager.STREAM_ALARM)
            am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
        }
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        player = runCatching {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(app, uri)
                isLooping = true
                prepare()
                start()
            }
        }.getOrNull()
        main.removeCallbacksAndMessages(FIND_TOKEN)
        main.postAtTime({ stopRing(app) }, FIND_TOKEN, android.os.SystemClock.uptimeMillis() + 60_000)
        val nm = NotificationManagerCompat.from(app)
        if (nm.areNotificationsEnabled()) {
            channel(app, CH_FIND, "Telefonumu bul", NotificationManager.IMPORTANCE_HIGH)
            val stop = broadcast(app, ACTION_FIND_STOP, ID_FIND)
            val n = NotificationCompat.Builder(app, CH_FIND)
                .setSmallIcon(R.drawable.ic_stat_nook)
                .setColor(0xFF2FD4C0.toInt())
                .setContentTitle("Buradayım!")
                .setContentText("PC'deki Nook telefonu arıyor")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(stop)
                .setDeleteIntent(stop)
                .addAction(0, "Durdur", stop)
                .build()
            runCatching { nm.notify(ID_FIND, n) }
        }
    }

    fun stopRing(ctx: Context) {
        main.removeCallbacksAndMessages(FIND_TOKEN)
        player?.let { p -> runCatching { p.stop() }; runCatching { p.release() } }
        player = null
        if (savedAlarm >= 0) {
            runCatching { ctx.getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_ALARM, savedAlarm, 0) }
            savedAlarm = -1
        }
        NotificationManagerCompat.from(ctx).cancel(ID_FIND)
    }

    // ------------------------------------------------------------ PC müziği kilit ekranında

    private var session: MediaSession? = null
    private var volume: VolumeProvider? = null
    private var artKey: String? = null
    private var art: Bitmap? = null
    private var last: JSONObject? = null

    private fun media(ctx: Context, m: JSONObject?) {
        val app = ctx.applicationContext
        if (m == null || !PcLink.prefs(app).getBoolean("lockMedia", false)) {
            mediaOff(app)
            return
        }
        last = m
        val s = session ?: MediaSession(app, "NookPcMedia").also { s ->
            s.setCallback(object : MediaSession.Callback() {
                override fun onPlay() = mediaAction(app, JSONObject().put("action", "toggle"))
                override fun onPause() = mediaAction(app, JSONObject().put("action", "toggle"))
                override fun onSkipToNext() = mediaAction(app, JSONObject().put("action", "next"))
                override fun onSkipToPrevious() = mediaAction(app, JSONObject().put("action", "prev"))
            })
            // Ses tuşları ve kilit ekranındaki ses çubuğu PC'nin sesini değiştirir
            val vp = object : VolumeProvider(VOLUME_CONTROL_ABSOLUTE, 100, 50) {
                override fun onSetVolumeTo(v: Int) {
                    currentVolume = v.coerceIn(0, 100)
                    mediaAction(app, JSONObject().put("volume", currentVolume / 100.0))
                }

                override fun onAdjustVolume(direction: Int) {
                    if (direction == 0) return
                    currentVolume = (currentVolume + direction * 5).coerceIn(0, 100)
                    mediaAction(app, JSONObject().put("volume", currentVolume / 100.0))
                }
            }
            s.setPlaybackToRemote(vp)
            volume = vp
            s.isActive = true
            session = s
            // PC'nin şu anki sesi
            PcLink.io.execute {
                val v = runCatching { JSONObject(PcLink.get(app, "/v1/media") ?: "{}").optDouble("volume", Double.NaN) }.getOrDefault(Double.NaN)
                if (!v.isNaN()) main.post { volume?.currentVolume = (v * 100).toInt().coerceIn(0, 100) }
            }
        }
        val playing = m.optBoolean("playing", false)
        val meta = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, m.optString("title"))
            .putString(MediaMetadata.METADATA_KEY_ARTIST, m.optString("artist"))
            .putString(MediaMetadata.METADATA_KEY_ALBUM, m.optString("album"))
            .putLong(MediaMetadata.METADATA_KEY_DURATION, m.optLong("durationMs", 0))
        art?.let { meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
        s.setMetadata(meta.build())
        s.setPlaybackState(
            PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, m.optLong("positionMs", 0), if (playing) 1f else 0f)
                .build(),
        )
        notifyMedia(app, s, m, playing)
        // Kapak değişince PC'den indir, gelince bildirimi tazele
        val key = m.optString("trackKey") + "|" + m.optBoolean("hasArt")
        if (key != artKey) {
            artKey = key
            art = null
            if (m.optBoolean("hasArt")) {
                PcLink.io.execute {
                    val bmp = runCatching {
                        var out: Bitmap? = null
                        PcLink.getStream(app, "/v1/media/art") { input, _ -> out = BitmapFactory.decodeStream(input) }
                        out
                    }.getOrNull()
                    main.post {
                        if (artKey == key && bmp != null) {
                            art = bmp
                            last?.let { media(app, it) }
                        }
                    }
                }
            }
        }
    }

    private fun notifyMedia(ctx: Context, s: MediaSession, m: JSONObject, playing: Boolean) {
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return
        channel(ctx, CH_MEDIA, "PC'de çalan müzik", NotificationManager.IMPORTANCE_LOW)
        fun act(icon: Int, label: String, op: String, code: Int) =
            Notification.Action.Builder(Icon.createWithResource(ctx, icon), label, broadcast(ctx, ACTION_MEDIA, ID_MEDIA * 10 + code) { it.putExtra("op", op) }).build()
        @Suppress("DEPRECATION")
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, CH_MEDIA) else Notification.Builder(ctx)
        b.setSmallIcon(R.drawable.ic_stat_nook)
            .setContentTitle(m.optString("title").ifEmpty { "PC'de çalıyor" })
            .setContentText(listOf(m.optString("artist"), m.optString("app")).filter { it.isNotEmpty() }.joinToString(" · "))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setShowWhen(false)
            .setContentIntent(openApp(ctx, "media", ID_MEDIA))
            .addAction(act(R.drawable.ic_media_prev, "Önceki", "prev", 0))
            .addAction(if (playing) act(R.drawable.ic_media_pause, "Duraklat", "toggle", 1) else act(R.drawable.ic_media_play, "Oynat", "toggle", 1))
            .addAction(act(R.drawable.ic_media_next, "Sonraki", "next", 2))
            .setStyle(Notification.MediaStyle().setMediaSession(s.sessionToken).setShowActionsInCompactView(0, 1, 2))
        art?.let { b.setLargeIcon(it) }
        runCatching { ctx.getSystemService(NotificationManager::class.java).notify(ID_MEDIA, b.build()) }
    }

    fun mediaOff(ctx: Context) {
        session?.let { s -> runCatching { s.isActive = false; s.release() } }
        session = null
        volume = null
        last = null
        artKey = null
        art = null
        NotificationManagerCompat.from(ctx).cancel(ID_MEDIA)
    }

    fun mediaAction(ctx: Context, body: JSONObject) {
        PcLink.io.execute { PcLink.send(ctx, "/v1/media", body.toString().toByteArray()).onFailure { toast(ctx, PcLink.tr(it, "PC'ye ulaşılamadı")) } }
    }

    // ------------------------------------------------------------ PC'yi aç (Wake-on-LAN)

    /** Ev ağına sihirli paket (kutucuk ve kısayol için; uygulamadaki gibi birkaç kez); MAC bilinmiyorsa false */
    fun wake(ctx: Context): Boolean {
        val raw = PcLink.prefs(ctx).getString("pairing", null) ?: return false
        val j = runCatching { JSONObject(raw) }.getOrNull() ?: return false
        val bytes = j.optString("mac").split(':', '-').mapNotNull { it.toIntOrNull(16)?.toByte() }
        if (bytes.size != 6) return false
        val packet = ByteArray(6) { 0xFF.toByte() } + ByteArray(96) { bytes[it % 6] }
        val targets = mutableSetOf("255.255.255.255")
        j.optJSONArray("hosts")?.let { hs ->
            for (i in 0 until hs.length()) {
                val o = hs.optString(i).split('.').mapNotNull { it.toIntOrNull() }
                if (o.size == 4 && (o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && o[1] in 16..31))) targets.add("${o[0]}.${o[1]}.${o[2]}.255")
            }
        }
        Thread {
            for (wait in longArrayOf(0, 2500, 4500, 8000)) {
                Thread.sleep(wait)
                runCatching {
                    DatagramSocket().use { s ->
                        s.broadcast = true
                        for (t in targets) for (port in intArrayOf(9, 7)) {
                            runCatching { s.send(DatagramPacket(packet, packet.size, InetAddress.getByName(t), port)) }
                        }
                    }
                }
            }
        }.apply { isDaemon = true; start() }
        return true
    }
}

/** Bildirim düğmeleri: Claude'a izin ver / reddet, PC panosunu kopyala, çalmayı durdur, müzik kumandası */
class PushReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            PcPush.ACTION_CLAUDE -> PcPush.decide(ctx.applicationContext, intent.getLongExtra("id", -1), intent.getStringExtra("decision") ?: "deny")
            PcPush.ACTION_COPY -> PcPush.copy(ctx.applicationContext)
            PcPush.ACTION_FIND_STOP -> PcPush.stopRing(ctx.applicationContext)
            PcPush.ACTION_MEDIA -> PcPush.mediaAction(ctx.applicationContext, JSONObject().put("action", intent.getStringExtra("op") ?: "toggle"))
        }
    }
}
