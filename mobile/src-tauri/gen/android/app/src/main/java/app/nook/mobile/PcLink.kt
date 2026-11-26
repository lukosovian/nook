package app.nook.mobile

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Uygulama kapalıyken de PC'ye istek gönderebilmek için (bildirimler, paylaşılan dosyalar) web tarafındaki
 * pc.ts'nin Kotlin karşılığı. Eşleşme bilgisini web tarafı setPairing ile buraya da yazar.
 * İmza aynı: hex(HMAC-SHA256(anahtar, "{ts}\n{METHOD}\n{yol}\n" + gövde)) — bkz. src-tauri/src/remote.rs
 * Başlık imzası da her istekte gider (PC gövdeyi okumadan doğrular; eski PC bu başlığı görmezden gelir).
 */
object PcLink {
    private const val PREFS = "nook"
    /** PC'ye ulaşılamayınca bekletilen bildirimler en çok bu kadar */
    private const val OUTBOX_MAX = 40
    /** Bundan eski bekleyen bildirim PC'ye gönderilmez */
    private const val OUTBOX_AGE_MS = 3 * 3600_000L

    val io = Executors.newSingleThreadExecutor()

    fun prefs(ctx: Context): SharedPreferences = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    data class Pairing(val hosts: List<String>, val port: Int, val key: String, val lastHost: String?)

    fun pairing(ctx: Context): Pairing? {
        val raw = prefs(ctx).getString("pairing", null) ?: return null
        return try {
            val j = JSONObject(raw)
            val hosts = j.getJSONArray("hosts")
            Pairing((0 until hosts.length()).map { hosts.getString(it) }, j.getInt("port"), j.getString("key"), j.optString("lastHost").ifEmpty { null })
        } catch (e: Exception) {
            null
        }
    }

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    private fun mac(key: String): Mac {
        val raw = Base64.decode(key, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        return Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(raw, "HmacSHA256")) }
    }

    fun sign(key: String, ts: String, method: String, path: String, body: ByteArray): String {
        val m = mac(key)
        m.update("$ts\n$method\n$path\n".toByteArray())
        m.update(body)
        return hex(m.doFinal())
    }

    /** x-nook-sig-head: hex(HMAC-SHA256(anahtar, "head\n{ts}\n{METHOD}\n{yol}\n{gövde uzunluğu}")) */
    fun signHead(key: String, ts: String, method: String, path: String, len: Long): String =
        hex(mac(key).doFinal("head\n$ts\n$method\n$path\n$len".toByteArray()))

    /** Kullanıcıya gösterilecek Türkçe hata (ham Java iletisi değil) */
    class NookError(message: String) : Exception(message)

    /** Hatayı anlaşılır Türkçeye çevirir; bilinmeyen hatada `fallback` */
    fun tr(e: Throwable, fallback: String): String = when (e) {
        is NookError -> e.message ?: fallback
        is java.net.SocketTimeoutException -> "PC yanıt vermedi: bağlantı çok yavaş ya da koptu. Yeniden dene."
        is java.net.UnknownHostException, is java.net.ConnectException, is java.net.NoRouteToHostException -> "PC'ye ulaşılamadı. PC açık mı, telefon aynı ağda ya da Tailscale açık mı?"
        is SecurityException -> "Dosyaya erişim izni yok"
        is java.io.FileNotFoundException -> "Dosya açılamadı"
        is java.io.IOException -> "$fallback: bağlantı yarıda kaldı. Yeniden dene."
        else -> fallback
    }

    /** Sırayla adresleri dener (son çalışan önce); başarılıysa yanıt gövdesi, olmazsa null */
    fun post(ctx: Context, path: String, body: ByteArray, type: String = "application/json", timeoutMs: Int = 3000): String? {
        val p = pairing(ctx) ?: return null
        val order = listOfNotNull(p.lastHost) + p.hosts.filter { it != p.lastHost }
        for (host in order) {
            try {
                val ts = System.currentTimeMillis().toString()
                val c = URL("http://$host:${p.port}$path").openConnection() as HttpURLConnection
                c.connectTimeout = timeoutMs
                c.readTimeout = 15000
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("content-type", type)
                c.setRequestProperty("x-nook-ts", ts)
                c.setRequestProperty("x-nook-sig", sign(p.key, ts, "POST", path, body))
                c.setRequestProperty("x-nook-sig-head", signHead(p.key, ts, "POST", path, body.size.toLong()))
                c.setFixedLengthStreamingMode(body.size)
                c.outputStream.use { it.write(body) }
                val code = c.responseCode
                val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                c.disconnect()
                if (code in 200..299) return text
                if (code == 401) return null
            } catch (e: Exception) {
                // bu adres ulaşılamıyor, sıradakini dene
            }
        }
        return null
    }

    /**
     * post gibi ama PC'nin hata iletisini de döner (kutucuklar, bildirim düğmeleri kullanıcıya söyleyebilsin):
     * başarılıysa yanıt gövdesi; PC yanıt verip reddettiyse onun Türkçe iletisi; hiçbir adres yanıt vermezse
     * "PC'ye ulaşılamadı". Eski PC'de olmayan uç (404) için "PC'deki Nook'u güncelle".
     */
    fun send(ctx: Context, path: String, body: ByteArray): Result<String> {
        val p = pairing(ctx) ?: return Result.failure(NookError("Önce Nook Mobil'i PC'yle eşleştir"))
        val order = listOfNotNull(p.lastHost) + p.hosts.filter { it != p.lastHost }
        for (host in order) {
            try {
                val ts = System.currentTimeMillis().toString()
                val c = URL("http://$host:${p.port}$path").openConnection() as HttpURLConnection
                c.connectTimeout = 3000
                c.readTimeout = 15000
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("content-type", "application/json")
                c.setRequestProperty("x-nook-ts", ts)
                c.setRequestProperty("x-nook-sig", sign(p.key, ts, "POST", path, body))
                c.setRequestProperty("x-nook-sig-head", signHead(p.key, ts, "POST", path, body.size.toLong()))
                c.setFixedLengthStreamingMode(body.size)
                c.outputStream.use { it.write(body) }
                val code = c.responseCode
                val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                c.disconnect()
                if (code in 200..299) return Result.success(text)
                val msg = when (code) {
                    401 -> "PC eşleşmeyi tanımadı: Nook Mobil'de PC'yi yeniden ekle"
                    404 -> "PC'deki Nook'u güncelle"
                    else -> runCatching { JSONObject(text).getString("error") }.getOrDefault("PC hata verdi ($code)")
                }
                return Result.failure(NookError(msg))
            } catch (e: Exception) {
                // bu adres ulaşılamıyor, sıradakini dene
            }
        }
        return Result.failure(NookError("PC'ye ulaşılamadı"))
    }

    /** İmzalı GET; yanıt gövdesi ya da ulaşılamazsa null */
    fun get(ctx: Context, path: String, timeoutMs: Int = 3000, readTimeoutMs: Int = 8000): String? {
        val p = pairing(ctx) ?: return null
        val order = listOfNotNull(p.lastHost) + p.hosts.filter { it != p.lastHost }
        for (host in order) {
            try {
                val ts = System.currentTimeMillis().toString()
                val c = URL("http://$host:${p.port}$path").openConnection() as HttpURLConnection
                c.connectTimeout = timeoutMs
                c.readTimeout = readTimeoutMs
                c.setRequestProperty("x-nook-ts", ts)
                c.setRequestProperty("x-nook-sig", sign(p.key, ts, "GET", path, ByteArray(0)))
                c.setRequestProperty("x-nook-sig-head", signHead(p.key, ts, "GET", path, 0))
                val code = c.responseCode
                val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                c.disconnect()
                if (code in 200..299) return text
                if (code == 401) return null
            } catch (e: Exception) {
                // sıradaki adres
            }
        }
        return null
    }

    /** İmzalı GET'in gövdesini akışla okur (raftaki dosyayı indirmek): read(akış, boyut) */
    fun getStream(ctx: Context, path: String, read: (InputStream, Long) -> Unit) {
        val p = pairing(ctx) ?: throw NookError("PC eşleşmemiş")
        val order = listOfNotNull(p.lastHost) + p.hosts.filter { it != p.lastHost }
        var last: Exception = NookError("PC'ye ulaşılamadı")
        for (host in order) {
            val c = try {
                val ts = System.currentTimeMillis().toString()
                (URL("http://$host:${p.port}$path").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 3000
                    readTimeout = 60000
                    setRequestProperty("x-nook-ts", ts)
                    setRequestProperty("x-nook-sig", sign(p.key, ts, "GET", path, ByteArray(0)))
                    setRequestProperty("x-nook-sig-head", signHead(p.key, ts, "GET", path, 0))
                    connect()
                }
            } catch (e: Exception) {
                continue
            }
            try {
                val code = c.responseCode
                if (code !in 200..299) {
                    last = NookError(runCatching { JSONObject(c.errorStream.bufferedReader().readText()).getString("error") }.getOrDefault("PC hata verdi ($code)"))
                    continue
                }
                c.inputStream.use { read(it, c.contentLengthLong) }
                return
            } finally {
                c.disconnect()
            }
        }
        throw last
    }

    /**
     * Büyük dosyayı akışla gönderir: imza için önce baştan sona okunur, sonra yeniden açılıp yollanır.
     * open() her çağrıda dosyayı yeniden açmalı. progress: gönderilen bayt.
     */
    fun postStream(ctx: Context, host: String, path: String, open: () -> InputStream, progress: (Long, Long) -> Unit): String? {
        val p = pairing(ctx) ?: return null
        val ts = System.currentTimeMillis().toString()
        val m = mac(p.key)
        m.update("$ts\nPOST\n$path\n".toByteArray())
        val buf = ByteArray(64 * 1024)
        // İlk okuma: imza ve boyut
        var size = 0L
        open().use { s ->
            while (true) {
                val n = s.read(buf)
                if (n < 0) break
                m.update(buf, 0, n)
                size += n
            }
        }
        val sig = hex(m.doFinal())
        val c = URL("http://$host:${p.port}$path").openConnection() as HttpURLConnection
        c.connectTimeout = 4000
        c.readTimeout = 60000
        c.requestMethod = "POST"
        c.doOutput = true
        c.setRequestProperty("content-type", "application/octet-stream")
        c.setRequestProperty("x-nook-ts", ts)
        c.setRequestProperty("x-nook-sig", sig)
        c.setRequestProperty("x-nook-sig-head", signHead(p.key, ts, "POST", path, size))
        c.setFixedLengthStreamingMode(size)
        var sent = 0L
        c.outputStream.use { out ->
            open().use { s ->
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    sent += n
                    progress(sent, size)
                }
            }
        }
        val code = c.responseCode
        val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        c.disconnect()
        if (code !in 200..299) throw NookError(runCatching { JSONObject(text).getString("error") }.getOrDefault("PC hata verdi ($code)"))
        return text
    }

    // ------------------------------------------------------------ Bildirimler

    /** Bildirimi gönderir; PC'ye ulaşılamazsa sıraya koyar (PC açılınca / Nook açılınca gider) */
    fun sendNotification(ctx: Context, n: JSONObject) {
        io.execute {
            if (post(ctx, "/v1/notify", n.toString().toByteArray()) != null) flushLocked(ctx)
            else {
                enqueue(ctx, n)
                retryLater(ctx.applicationContext)
            }
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var retryDelay = 0L

    /**
     * Gönderilemeyen bildirimler beklemede kalmasın: PC'ye ulaşılana kadar artan aralıklarla (1, 2, 4… en çok
     * 10 dk) yeniden dener. Eskiden yalnızca yeni bir bildirim gelince ya da uygulama açılınca deneniyordu.
     */
    private fun retryLater(ctx: Context) {
        main.post {
            if (retryDelay > 0) return@post
            retryDelay = 60_000L
            schedule(ctx)
        }
    }

    private fun schedule(ctx: Context) {
        main.postDelayed({
            io.execute {
                flushLocked(ctx)
                val left = runCatching { JSONArray(prefs(ctx).getString("outbox", "[]")).length() }.getOrDefault(0)
                main.post {
                    if (left == 0) retryDelay = 0L
                    else {
                        retryDelay = minOf(retryDelay * 2, 600_000L)
                        schedule(ctx)
                    }
                }
            }
        }, retryDelay)
    }

    fun flushOutbox(ctx: Context) {
        io.execute { flushLocked(ctx) }
    }

    private fun enqueue(ctx: Context, n: JSONObject) {
        val p = prefs(ctx)
        val arr = runCatching { JSONArray(p.getString("outbox", "[]")) }.getOrDefault(JSONArray())
        // İkon büyük: kuyrukta ikonsuz bekler
        n.remove("icon")
        arr.put(n)
        val keep = JSONArray()
        val start = maxOf(0, arr.length() - OUTBOX_MAX)
        for (i in start until arr.length()) keep.put(arr.get(i))
        p.edit().putString("outbox", keep.toString()).apply()
    }

    /** Telefonda görülüp kalkan bildirim kuyrukta bekliyorsa PC'ye hiç gitmesin */
    fun dropQueued(ctx: Context, key: String) {
        val p = prefs(ctx)
        val arr = runCatching { JSONArray(p.getString("outbox", "[]")) }.getOrDefault(JSONArray())
        val keep = JSONArray()
        for (i in 0 until arr.length()) {
            val n = arr.optJSONObject(i) ?: continue
            if (n.optString("key") != key) keep.put(n)
        }
        if (keep.length() != arr.length()) p.edit().putString("outbox", keep.toString()).apply()
    }

    private fun flushLocked(ctx: Context) {
        val p = prefs(ctx)
        val arr = runCatching { JSONArray(p.getString("outbox", "[]")) }.getOrDefault(JSONArray())
        if (arr.length() == 0) return
        val now = System.currentTimeMillis()
        val rest = JSONArray()
        var failed = false
        for (i in 0 until arr.length()) {
            val n = arr.getJSONObject(i)
            if (now - n.optLong("at", now) > OUTBOX_AGE_MS) continue
            if (failed || post(ctx, "/v1/notify", n.toString().toByteArray()) == null) {
                failed = true
                rest.put(n)
            }
        }
        p.edit().putString("outbox", rest.toString()).apply()
    }
}
