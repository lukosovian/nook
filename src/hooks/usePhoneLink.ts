/**
 * Nook Mobil şu an neleri alabiliyor (pano, telefonu bul…) ve pili: açıkken birkaç saniyede bir sorulur.
 * Telefon eşleşmemişse ya da eski sürümse `can` boştur, ilgili düğmeler gizlenir.
 */
import { useEffect, useState } from "react";
import { remotePhone, type PhoneLink } from "../lib/bridge";

export function usePhoneLink(every = 10_000): PhoneLink | null {
  const [link, setLink] = useState<PhoneLink | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void remotePhone().then((l) => alive && setLink(l), () => {});
    load();
    const t = window.setInterval(load, every);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [every]);
  return link;
}
