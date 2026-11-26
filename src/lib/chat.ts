/**
 * Sohbet yürütücüsü: mesajı Gemini'ye gönderir, cevabı akarken gösterir, model bir araç
 * kullanmak isterse çalıştırıp sonucu geri verir (en fazla birkaç tur).
 */
import { aiErrorText, GeminiError, inlinePart, pickFallbackModel, pickQuickModel, streamChat, type Content, type Part } from "./ai";
import { modelsFor } from "../hooks/useGemini";
import { CLAUDE_DEFAULT, claudeChat, claudeErrorText, type ClaudeTurn } from "./anthropic";
import { functions, runTool, systemPrompt } from "./aiTools";
import { useNook, type ChatItem } from "../store/nook";
import { nookName } from "./look";
import { tt } from "./i18n";
import { emit, emitTo } from "@tauri-apps/api/event";
import { inTauri, isPrimary, subscribe } from "./bridge";

/** Modele gönderilen geçmiş (son N mesaj). */
const HISTORY = 20;
const MAX_ROUNDS = 5;
/** Yoğunlukta tekrar denemeden önce bekleme */
const RETRY_AFTER_MS = 1500;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(t);
      reject(new DOMException(tt("Durduruldu"), "AbortError"));
    });
  });

let controller: AbortController | null = null;

/**
 * Sohbet yalnızca ana adada yürür: Studio ya da öbür ekrandaki ada soruyu ona iletir. İki pencere
 * aynı anda cevap akıtınca birinin kaydı öbürünün sohbetini siliyordu.
 */
const SEND_EVENT = "nook://chat-send";
const STOP_EVENT = "nook://chat-stop";
const BUSY_EVENT = "nook://chat-busy";
const remote = inTauri && !isPrimary;
if (inTauri && isPrimary) {
  subscribe<{ text: string; opts: Parameters<typeof sendChat>[1] }>(SEND_EVENT, (m) => void sendChat(m.text, m.opts));
  subscribe(STOP_EVENT, () => stopChat());
  // "Cevap yazılıyor" durumu kaydedilmez; öbür pencereler durdur düğmesini bununla gösterir
  useNook.subscribe((st, prev) => st.chatBusy !== prev.chatBusy && void emit(BUSY_EVENT, st.chatBusy).catch(() => {}));
} else if (remote) subscribe<boolean>(BUSY_EVENT, (busy) => useNook.getState().setChatBusy(busy));

export function stopChat() {
  if (remote) return void emitTo("island", STOP_EVENT, null).catch(() => {});
  controller?.abort();
}

/**
 * `image`: "Ekrana sor" görüntüsü (data URL) — soruya eklenir.
 * `voice`: soru sesle soruldu (balonda mikrofon işareti).
 */
/** Sesli komutta yazıya dökme yanılmış olabilir: anlamsız bir isteği tahminle yapmasın */
const VOICE_RULES =
  "\n\nBu mesaj sesli komuttan yazıya döküldü; birkaç kelime yanlış duyulmuş olabilir. Bir ad yanlış duyulmuş gibiyse benzediği bilinen bir uygulama ya da site (Argus, Spotify, Discord, YouTube…) kastedilmiş olabilir; emin değilsen sor. İstek anlamsızsa ya da ne istendiğinden emin değilsen hiçbir araç çağırma; kısaca ne duyduğunu söyleyip ne demek istediğini sor. Asla rastgele bir şarkı ya da video açma.";

export async function sendChat(text: string, opts: { image?: string | null; voice?: boolean; quick?: boolean } = {}) {
  const image = opts.image ?? undefined;
  // Görüntü varsa boş soru da olur: "bu ne?"
  const q = text.trim() || (image ? tt("Ekranımda ne görüyorsun? Kısaca anlat, bir sorun varsa nasıl çözeceğimi söyle.") : "");
  const s = useNook.getState();
  if (!q || s.chatBusy) return;
  const claude = s.settings.aiProvider === "claude";
  const key = (claude ? s.settings.claudeKey : s.settings.geminiKey).trim();
  // Anahtar yoksa soruyu gönderip sonra hata vermek yerine baştan söyle (aramadan, sesli komuttan gelince de)
  if (!key) {
    s.pushToast(
      claude
        ? { kind: "chat", title: tt("Önce Claude anahtarı lazım"), detail: tt("Ayarlar › Sohbet ve asistan'da nasıl alınacağı yazıyor"), ms: 6000, force: true }
        : { kind: "chat", title: tt("Önce Gemini anahtarı lazım"), detail: tt("Ücretsiz alınır; Ayarlar › Sohbet ve asistan'da nasıl alınacağı yazıyor"), ms: 6000, force: true },
    );
    return;
  }
  if (remote) return void emitTo("island", SEND_EVENT, { text, opts }).catch(() => {});
  let model = claude ? s.settings.claudeModel || CLAUDE_DEFAULT : s.settings.aiModel;
  // Sesli komut: hızlı model (Flash) — Pro uzun uzun düşünüp bekletmesin
  if (!claude && opts.quick && key) model = pickQuickModel(await modelsFor(key).catch(() => [])) ?? model;
  /** Bu cevapta yoğunluk yüzünden yedek modele geçildi mi */
  let fellBack = false;

  // Geçmiş: art arda aynı rol gelmesin diye boş/hatalı mesajlar atlanır
  const contents: Content[] = [];
  for (const m of s.chat.slice(-HISTORY)) {
    if (!m.text.trim() || m.error) continue;
    const parts: Part[] = [{ text: m.text }];
    // Bu oturumda eklenen ekran görüntüleri sonraki sorularda da görülsün
    if (m.image) parts.unshift(inlinePart(m.image));
    contents.push({ role: m.role === "user" ? "user" : "model", parts });
  }
  contents.push({ role: "user", parts: image ? [inlinePart(image), { text: q }] : [{ text: q }] });

  s.pushChat({ id: crypto.randomUUID(), role: "user", text: text.trim() || (image ? tt("Ekranıma bak") : q), image, voice: opts.voice });
  const replyId = crypto.randomUUID();
  s.pushChat({ id: replyId, role: "nook", text: "" });
  s.setChatBusy(true);
  s.setBusy("ai", true); // ilk kelime gelene kadar Nook "düşünür"
  s.care(1);

  controller = new AbortController();
  const ctl = controller;
  let reply = "";
  try {
    if (!model) throw new Error(tt("Ayarlar'dan bir model seç"));

    if (claude) {
      const turns: ClaudeTurn[] = contents.map((c) => ({
        role: c.role === "user" ? "user" : "assistant",
        text: c.parts.map((p) => p.text ?? "").join(""),
        image: undefined,
      }));
      // Ekran görüntüleri: geçmiştekiler ve bu sorudaki
      const shots = [...s.chat.slice(-HISTORY).filter((m) => m.text.trim() && !m.error), { image }];
      turns.forEach((t, i) => (t.image = shots[i]?.image));
      await claudeChat({
        key,
        model,
        system: opts.voice ? systemPrompt() + VOICE_RULES : systemPrompt(),
        turns,
        functions: functions(),
        quick: opts.quick,
        signal: controller.signal,
        onText: (delta) => {
          if (!reply) {
            if (!delta.trim()) return;
            useNook.getState().setBusy("ai", false);
            useNook.getState().setTalking(true);
          }
          reply += delta;
          useNook.getState().patchChat(replyId, { text: reply });
        },
        runTool: async (name, args) => {
          const { result, note } = await runTool(name, args);
          const item = useNook.getState().chat.find((m) => m.id === replyId);
          useNook.getState().patchChat(replyId, { notes: [...(item?.notes ?? []), note] });
          return result;
        },
        onRefusal: () => {
          if (!reply.trim()) reply = tt("Buna yardımcı olamıyorum.");
          useNook.getState().patchChat(replyId, { text: reply });
        },
      });
    } else
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const parts: Part[] = [];
      const turnStart = reply.length;
      // Yoğunluk/kota: önce aynı modelle bir kez daha, sonra yedek modelle (Flash)
      for (let attempt = 0; ; attempt++) {
        parts.length = 0;
        reply = reply.slice(0, turnStart);
        try {
          for await (const ev of streamChat(key, model, opts.voice ? systemPrompt() + VOICE_RULES : systemPrompt(), contents, functions(), controller.signal)) {
            if (ev.type === "part") {
              parts.push(ev.part);
              continue;
            }
            if (!reply) {
              useNook.getState().setBusy("ai", false);
              useNook.getState().setTalking(true);
            }
            reply += ev.text;
            useNook.getState().patchChat(replyId, { text: reply });
          }
          break;
        } catch (e) {
          // Kelimeler akmaya başladıktan sonra kesilirse baştan denemek metni bozar
          const streamed = reply.length > turnStart;
          if (!(e instanceof GeminiError) || !e.busy || streamed || attempt >= 2) throw e;
          if (attempt === 0) {
            await sleep(RETRY_AFTER_MS, controller.signal);
            continue;
          }
          const fallback = pickFallbackModel(await modelsFor(key), model);
          if (!fallback) throw e;
          // Pro'nun kotası dolduysa (ücretsiz anahtarda çok düşük) her soruda önce onu denemesin:
          // seçili model kalıcı olarak yedeğe geçer, Ayarlar'dan geri alınabilir.
          const quotaOut = e.quota && /pro/i.test(model) && model === useNook.getState().settings.aiModel;
          if (quotaOut) useNook.getState().updateSettings({ aiModel: fallback });
          model = fallback;
          if (!fellBack) {
            fellBack = true;
            const item = useNook.getState().chat.find((m) => m.id === replyId);
            useNook.getState().patchChat(replyId, {
              notes: [
                ...(item?.notes ?? []),
                { icon: "error", text: quotaOut ? tt("Pro'nun kotası doldu; artık {0} ile konuşuyorum (Ayarlar › Sohbet ve asistan)", fallback) : tt("Pro meşguldü, {0} cevapladı", fallback) },
              ],
            });
          }
        }
      }

      const calls = parts.filter((p) => p.functionCall);
      if (!calls.length) break;

      // Modelin turunu (düşünce imzalarıyla birlikte) aynen geri ver, araç sonuçlarını ekle
      contents.push({ role: "model", parts });
      const responses: Part[] = [];
      for (const p of calls) {
        const { name, args } = p.functionCall!;
        const { result, note } = await runTool(name, args ?? {});
        const item = useNook.getState().chat.find((m) => m.id === replyId);
        useNook.getState().patchChat(replyId, { notes: [...(item?.notes ?? []), note] });
        responses.push({ functionResponse: { name, response: { result } } });
      }
      contents.push({ role: "user", parts: responses });
      if (reply && !reply.endsWith(" ")) reply += " ";
    }
  } catch (e) {
    // Durdurulan cevap hata sayılmasın (Claude SDK'sı durdurmada AbortError değil kendi hatasını atar)
    if ((e as Error).name !== "AbortError" && !ctl.signal.aborted) {
      reply = reply || tt("Bir sorun çıktı: {0}", claude ? await claudeErrorText(e) : aiErrorText(e));
      useNook.getState().patchChat(replyId, { text: reply, error: true });
    }
  } finally {
    const st = useNook.getState();
    st.setBusy("ai", false);
    st.setTalking(false);
    st.setChatBusy(false);
    controller = null;
    const final = reply.trim();
    if (!final && !st.chat.find((m) => m.id === replyId)?.notes?.length) st.patchChat(replyId, { text: "…" });
    // Ada kapalıyken cevap bittiyse küçük bir kartla haber ver
    if (!st.hovered && final) {
      st.pushToast({ kind: "chat", title: nookName(), detail: final.length > 70 ? `${final.slice(0, 70)}…` : final, force: true });
    }
  }
}

export type { ChatItem };
