// Bot check on sign-up (Cloudflare Turnstile, Graham 2026-12-06). Server only.
// Settings (Coolify > the site > Environment Variables), from Cloudflare > Turnstile:
//   TURNSTILE_SITE_KEY    the public site key (shown to browsers)
//   TURNSTILE_SECRET_KEY  the secret key (checks the answer)
// Without both, there's no check and sign-up works as before.
import "server-only";

export const turnstileSiteKey = () => (process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY ? process.env.TURNSTILE_SITE_KEY : null);

/** True when the check passed (or isn't switched on). The form sends Cloudflare's answer as "cf-turnstile-response". */
export async function passedBotCheck(form: FormData, ip?: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || !process.env.TURNSTILE_SITE_KEY) return true;
  const token = String(form.get("cf-turnstile-response") ?? "");
  if (!token || token.length > 2048) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip && ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8000) });
    const out = (await res.json()) as { success?: boolean };
    return out.success === true;
  } catch {
    // Cloudflare unreachable: let the person through rather than block every sign-up.
    console.error("[turnstile] couldn't reach Cloudflare");
    return true;
  }
}
