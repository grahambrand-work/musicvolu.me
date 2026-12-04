// Runs once when the server starts. Starts the daily review digest email (src/lib/digest.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startDigestTimer } = await import("./lib/digest");
  startDigestTimer();
}
