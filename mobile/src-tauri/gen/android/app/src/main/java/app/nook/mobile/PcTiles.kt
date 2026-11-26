package app.nook.mobile

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import org.json.JSONObject

/**
 * Bildirim çekmecesindeki hızlı ayar kutucukları: PC'yi kilitle, kalkanı aç, PC'yi aç (Wake-on-LAN),
 * PC mikrofonunu sustur/aç. Tek dokunuş; sonucu kısa bir balon söyler.
 */
abstract class PcTile : TileService() {
    abstract val label: String

    override fun onStartListening() {
        qsTile?.let { t ->
            t.state = if (PcLink.pairing(this) == null) Tile.STATE_UNAVAILABLE else Tile.STATE_INACTIVE
            t.label = label
            t.updateTile()
        }
    }

    override fun onClick() {
        val ctx = applicationContext
        if (PcLink.pairing(ctx) == null) {
            PcPush.toast(ctx, "Önce Nook Mobil'i PC'yle eşleştir")
            return
        }
        run(ctx)
    }

    abstract fun run(ctx: android.content.Context)

    /** PC'ye istek; başarılıysa `ok`, değilse PC'nin Türkçe hatası */
    protected fun send(ctx: android.content.Context, path: String, body: JSONObject, ok: (String) -> String) {
        PcLink.io.execute {
            PcLink.send(ctx, path, body.toString().toByteArray())
                .onSuccess { PcPush.toast(ctx, ok(it)) }
                .onFailure { PcPush.toast(ctx, PcLink.tr(it, "PC'ye ulaşılamadı")) }
        }
    }
}

class LockTile : PcTile() {
    override val label = "PC'yi kilitle"
    override fun run(ctx: android.content.Context) = send(ctx, "/v1/power", JSONObject().put("action", "lock")) { "PC kilitlendi" }
}

class ShieldTile : PcTile() {
    override val label = "Kalkan"
    override fun run(ctx: android.content.Context) = send(ctx, "/v1/shield", JSONObject().put("on", true)) { "Gizlilik kalkanı açıldı" }
}

class MicTile : PcTile() {
    override val label = "PC mikrofonu"
    override fun run(ctx: android.content.Context) = send(ctx, "/v1/mic", JSONObject()) { res ->
        if (runCatching { JSONObject(res).optBoolean("muted", true) }.getOrDefault(true)) "PC mikrofonu kapatıldı" else "PC mikrofonu açıldı"
    }
}

class WakeTile : PcTile() {
    override val label = "PC'yi aç"
    override fun run(ctx: android.content.Context) {
        PcPush.toast(ctx, if (PcPush.wake(ctx)) "PC'ye açılma sinyali gönderildi" else "PC'nin ağ kartı bilinmiyor: PC açıkken uygulamayı bir kez aç")
    }
}
