import { useState } from "react";
import { motion } from "motion/react";
import { ChevronRight, ClipboardPaste, QrCode } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { getStatus, parsePairUrl, PcError, type Pairing } from "../lib/pc";
import { MyNook } from "../ui";

const STEPS = ["Studio", "Telefon", "Okut"];

/** İlk açılış: PC'deki Ayarlar › Telefon'daki QR kodu okut. */
export function PairScreen({ onPaired }: { onPaired: (p: Pairing) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const [text, setText] = useState("");

  const tryPair = async (raw: string) => {
    const p = parsePairUrl(raw);
    if (!p) {
      setError("Bu bir Nook eşleşme kodu değil.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const st = await getStatus(p);
      onPaired({ ...p, name: st.name || p.name, mac: st.mac || p.mac });
    } catch (e) {
      setError(
        e instanceof PcError && e.kind === "offline"
          ? "PC'ye ulaşamadım. Aynı Wi-Fi'de misin, ya da iki cihazda da Tailscale açık mı? Öyleyse PC'de Studio › Ayarlar › Telefon'daki güvenlik duvarı “İzin ver”e bas ve yeniden dene."
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const scanQr = async () => {
    setError(null);
    try {
      const { scan, Format, checkPermissions, requestPermissions } = await import("@tauri-apps/plugin-barcode-scanner");
      if ((await checkPermissions()) !== "granted" && (await requestPermissions()) !== "granted") {
        setError("Kodu okumak için kamera izni gerekiyor.");
        return;
      }
      const r = await scan({ windowed: false, formats: [Format.QRCode] });
      if (r?.content) await tryPair(r.content);
    } catch (e) {
      setError(`Kamera açılamadı: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="safe flex min-h-screen flex-col items-center px-6">
      <div className="flex flex-1 flex-col items-center justify-center gap-6 text-center">
        <ScanFrame busy={busy} />
        <div>
          <h1 className="font-round text-[28px] font-extrabold tracking-tight">Merhaba!</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-label-2">
            PC'deki Nook'ta <b className="text-label">Studio › Ayarlar › Telefon</b>'u aç,
            <br />
            köprüyü aç ve <b className="text-label">Eşleştirme kodu</b>'na bas.
          </p>
        </div>
        {/* Üç adım: PC'de Studio, Telefon sayfası, buradan okut */}
        <div className="flex items-center gap-1 text-[12.5px] font-semibold">
          {STEPS.map((t, i) => (
            <span key={t} className="flex items-center gap-1">
              {i > 0 && <ChevronRight size={14} className="text-label-3" />}
              <span className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 ${i === 2 ? "bg-white/12 text-label" : "bg-well text-label-3"}`}>
                <span className={`flex h-4 w-4 items-center justify-center rounded-full font-mono text-[10px] ${i === 2 ? "bg-label text-black" : "bg-well-hi"}`}>{i + 1}</span>
                {t}
              </span>
            </span>
          ))}
        </div>
      </div>

      <div className="flex w-full flex-col gap-2.5">
        {error && <p className="rounded-2xl bg-red/10 px-4 py-3 text-center text-[13px] text-red">{error}</p>}
        {manual || !isTauri() ? (
          <div className="flex gap-2">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="nook://pair?…"
              className="min-w-0 flex-1 rounded-2xl bg-card px-4 py-3.5 text-[14px] text-label outline-none placeholder:text-label-3"
            />
            <motion.button whileTap={{ scale: 0.95 }} disabled={busy} onClick={() => void tryPair(text)} className="rounded-2xl bg-label px-5 font-semibold text-[#111] disabled:opacity-50">
              Bağlan
            </motion.button>
          </div>
        ) : (
          <motion.button
            whileTap={{ scale: 0.97 }}
            disabled={busy}
            onClick={() => void scanQr()}
            className="flex items-center justify-center gap-2.5 rounded-3xl bg-label py-4 text-[16px] font-semibold text-[#111] disabled:opacity-50"
          >
            <QrCode size={20} strokeWidth={2.4} />
            {busy ? "Bağlanıyor…" : "Kamerayı aç"}
          </motion.button>
        )}
        {isTauri() && (
          <button onClick={() => setManual((v) => !v)} className="flex items-center justify-center gap-1.5 py-2 text-[13px] text-label-3">
            <ClipboardPaste size={14} />
            {manual ? "Kamerayla okut" : "Kodu elle yapıştır"}
          </button>
        )}
      </div>
    </div>
  );
}

/** Köşeli koyu tarama çerçevesi; Nook üst kenarından bakar */
function ScanFrame({ busy }: { busy: boolean }) {
  const corner = "absolute h-7 w-7 border-label";
  return (
    <div className="relative mt-12 h-[180px] w-[180px]">
      <div className="absolute -top-[52px] left-1/2 -ml-[38px]">
        <MyNook size={76} expression={busy ? "happy" : "idle"} />
      </div>
      <div
        className="absolute inset-0 overflow-hidden rounded-[28px] border border-edge"
        style={{ background: "repeating-linear-gradient(0deg, rgb(255 255 255 / 0.025) 0 6px, transparent 6px 12px), #0b0b0d" }}
      >
        <QrCode size={64} strokeWidth={1.3} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white/10" />
        <motion.span
          className="absolute inset-x-6 h-px"
          style={{ background: "linear-gradient(90deg, transparent, rgb(255 255 255 / 0.55), transparent)" }}
          animate={{ top: ["18%", "82%", "18%"] }}
          transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
        />
        <span className={`${corner} left-3 top-3 rounded-tl-[12px] border-l-2 border-t-2`} />
        <span className={`${corner} right-3 top-3 rounded-tr-[12px] border-r-2 border-t-2`} />
        <span className={`${corner} bottom-3 left-3 rounded-bl-[12px] border-b-2 border-l-2`} />
        <span className={`${corner} bottom-3 right-3 rounded-br-[12px] border-b-2 border-r-2`} />
      </div>
    </div>
  );
}
