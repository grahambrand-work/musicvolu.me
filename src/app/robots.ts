// robots.txt (Graham, 2026-12-08, before launch). Keeps well-behaved crawlers off the pages that
// are expensive or private (search, the review board, forms) and keeps AI-training crawlers out
// altogether, so the open site isn't loaded down by bots. Search engines may still read artist,
// release and song pages (they're not indexed until the "index: false" in layout.tsx is removed).
import type { MetadataRoute } from "next";

const AI_CRAWLERS = [
  "GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot", "anthropic-ai", "Claude-Web", "CCBot", "Google-Extended",
  "Applebot-Extended", "Bytespider", "PerplexityBot", "Amazonbot", "meta-externalagent", "FacebookBot", "cohere-ai",
  "Diffbot", "ImagesiftBot", "Omgilibot", "Timpibot", "YouBot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: AI_CRAWLERS, disallow: "/" },
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/search", "/api/", "/review", "/submission", "/members", "/contribute", "/activity", "/login", "/signup",
          "/forgot-password", "/reset-password", "/verify", "/gate", "/*?*edit="],
        crawlDelay: 2,
      },
    ],
  };
}
