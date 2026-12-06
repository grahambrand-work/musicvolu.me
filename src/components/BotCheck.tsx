"use client";
// Cloudflare Turnstile box for the sign-up form (src/lib/turnstile.ts checks the answer on the server).
// Same as Noteworthy's src/components/account/BotCheck.tsx.
// Most people see a small "Verifying… Success" box and never have to click anything.
// It adds a hidden "cf-turnstile-response" field to the form. Remount it (change `key`) after a failed
// submit, because each answer can only be used once.
import { useEffect, useRef } from "react";

type Turnstile = { render: (el: HTMLElement, o: Record<string, unknown>) => string; remove: (id: string) => void };
declare global { interface Window { turnstile?: Turnstile } }

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<void> | null = null;
function load() {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { loading = null; reject(new Error("turnstile")); };
    document.head.appendChild(s);
  });
  return loading;
}

export default function BotCheck({ siteKey }: { siteKey: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!siteKey) return;
    let id: string | undefined;
    let gone = false;
    load().then(() => {
      if (!gone && box.current && window.turnstile) id = window.turnstile.render(box.current, { sitekey: siteKey, theme: "dark", size: "flexible" });
    }).catch(() => {});
    return () => { gone = true; if (id) window.turnstile?.remove(id); };
  }, [siteKey]);
  if (!siteKey) return null;
  return <div ref={box} className="min-h-[65px]" />;
}
