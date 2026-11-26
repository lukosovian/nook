/**
 * Kontrol › Pencere düzenleri: açık uygulama pencerelerinin yerini adıyla kaydet, tek tıkla geri koy.
 * Ada tıklayınca değişir; kalem yeniden kaydeder (şimdiki pencerelerle), çöp siler.
 */
import { useState } from "react";
import { motion } from "motion/react";
import { ChevronLeft, LayoutPanelLeft, Plus, RefreshCw, Trash2 } from "lucide-react";
import { MAX_LAYOUTS, nextLayoutName, restoreLayout, saveLayout, useWinLayouts } from "../../lib/winLayouts";
import { spring } from "../../lib/motion";
import { ACCENT, EmptyState, tintBg, tintText } from "../ui/primitives";
import { locale, tt } from "../../lib/i18n";

const COLOR = ACCENT.blue;

export function WinLayoutsView({ onBack }: { onBack: () => void }) {
  const layouts = useWinLayouts((s) => s.layouts);
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const save = async (id?: string) => {
    setNote(null);
    const n = await saveLayout(nextLayoutName(layouts), id).catch(() => 0);
    setNote(n ? tt("{0} pencere kaydedildi", n) : tt("Kaydedilecek açık pencere yok"));
  };

  return (
    <div className="flex h-full min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1">
        <button onClick={onBack} className="flex h-[22px] w-[22px] items-center justify-center rounded-full text-label-3 hover:bg-well-hi hover:text-label" title={tt("Geri")} aria-label={tt("Geri")}>
          <ChevronLeft size={13} strokeWidth={2.4} />
        </button>
        <span className="text-[11.5px] font-medium text-label-2">{tt("Pencere düzenleri")}</span>
        {note && <span className="ml-2 truncate text-[10px] text-label-3">{note}</span>}
        {layouts.length < MAX_LAYOUTS && (
          <motion.button
            whileTap={{ scale: 0.95 }}
            transition={spring.pop}
            onClick={() => void save()}
            className="ml-auto flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-[3px] text-[10.5px] font-semibold"
            style={{ background: tintBg(COLOR, 14), borderColor: tintBg(COLOR, 36), color: tintText(COLOR) }}
            title={tt("Açık pencerelerin şimdiki yerini yeni bir düzen olarak kaydet")}
          >
            <Plus size={11} strokeWidth={2.8} /> {tt("Şimdikini kaydet")}
          </motion.button>
        )}
      </div>

      {layouts.length === 0 ? (
        <EmptyState title={tt("Henüz düzen yok")} hint={tt("Pencereleri yerleştir, sonra Şimdikini kaydet'e bas. Geri koyarken açık olan pencereler yerine gider.")} color={COLOR} />
      ) : (
        <div className="-mr-1.5 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1.5">
          {layouts.map((l) => (
            <div key={l.id} className="flex h-[40px] items-center gap-2 rounded-row border px-2.5" style={{ background: tintBg(COLOR, 6), borderColor: tintBg(COLOR, 20) }}>
              <LayoutPanelLeft size={14} strokeWidth={2.3} className="shrink-0" style={{ color: tintText(COLOR) }} />
              <div className="min-w-0 flex-1 leading-tight">
                {editing === l.id ? (
                  <input
                    autoFocus
                    defaultValue={l.name}
                    maxLength={24}
                    className="w-full rounded bg-well px-1 text-[11.5px] font-bold text-label outline-none"
                    onBlur={(e) => {
                      const v = e.currentTarget.value.trim();
                      if (v) useWinLayouts.getState().rename(l.id, v);
                      setEditing(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setEditing(null);
                    }}
                  />
                ) : (
                  <button onClick={() => setEditing(l.id)} className="block max-w-full truncate text-left text-[11.5px] font-bold text-label" title={tt("Adını değiştir")}>
                    {l.name}
                  </button>
                )}
                <p className="truncate text-[9.5px] text-label-3">
                  {tt("{0} pencere", l.entries.length)} · {new Date(l.at).toLocaleDateString(locale(), { day: "numeric", month: "short" })}
                </p>
              </div>
              <IconButton label={tt("Şimdiki pencerelerle güncelle")} onClick={() => void save(l.id)}>
                <RefreshCw size={11} strokeWidth={2.5} />
              </IconButton>
              <IconButton label={tt("Sil")} onClick={() => useWinLayouts.getState().remove(l.id)}>
                <Trash2 size={11} strokeWidth={2.5} />
              </IconButton>
              <motion.button
                whileTap={{ scale: 0.95 }}
                transition={spring.pop}
                onClick={() => void restoreLayout(l.id)}
                className="shrink-0 rounded-full px-2.5 py-[3px] text-[10.5px] font-bold text-black"
                style={{ background: COLOR }}
                title={tt("Açık pencereleri bu düzene yerleştir")}
              >
                {tt("Yerleştir")}
              </motion.button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-label-3 hover:bg-white/10 hover:text-label">
      {children}
    </button>
  );
}
