"use client";
// A picture on the review page with its resolution underneath in small text ("1200 × 1200").
// The current picture's size is read from the image itself; a suggested one (shown through
// the site, shrunk) asks the server for the original's size (sizeOf).
import { useEffect, useRef, useState } from "react";

export default function SizedImage({ src, label, sizeOf }: { src: string; label: string; sizeOf?: string }) {
  const [size, setSize] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const measure = () => { const i = img.current; if (!sizeOf && i?.naturalWidth) setSize(`${i.naturalWidth} × ${i.naturalHeight}`); };
  // (An image already loaded before the page came alive never fires onLoad.)
  useEffect(() => { if (img.current?.complete) measure(); });
  useEffect(() => {
    if (!sizeOf) return;
    const ctl = new AbortController();
    fetch(sizeOf, { signal: ctl.signal })
      .then((r) => r.json() as Promise<{ ok: boolean; width?: number; height?: number }>)
      .then((r) => { if (r.ok && r.width && r.height) setSize(`${r.width} × ${r.height}`); })
      .catch(() => {});
    return () => ctl.abort();
  }, [sizeOf]);
  return (
    <span className="flex flex-col gap-1">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={img} src={src} alt={label} width={120} height={120} className="size-[120px] rounded-[2px] bg-[#1a1c1f] object-cover"
        onLoad={measure} />
      {size && <span className="font-mono text-[11px] text-white/50">{size}</span>}
    </span>
  );
}
