export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": url.origin, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS" } });

    if (url.pathname.startsWith("/api/")) {
      if (!env.JWT_SECRET) return bad("JWT_SECRET não configurado", 500);
      return handleApi(request, env, url);
    }

    const slugMatch = url.pathname.match(/^\/([a-z0-9-]+)(\/.*)?$/);
    if (slugMatch) {
      const slug = slugMatch[1];
      const skip = ["admin", "api", "static", "uploads", "favicon.ico", "logo192.png", "logo512.png", "manifest.json", "app.webmanifest", "robots.txt"];
      const hasExt = url.pathname.includes(".");
      if (!skip.includes(slug) && !hasExt) {
        const agenda = await env.DB.prepare("SELECT * FROM agendas WHERE slug=?").bind(slug).first();
        if (agenda) {
          const assetRes = await env.ASSETS.fetch(new Request(url.origin + "/index.html", { headers: request.headers }));
          let html = await assetRes.text();
          const origin = url.origin;
          const logoUrl = agenda.logo_url ? (agenda.logo_url.startsWith("http") ? agenda.logo_url : origin + agenda.logo_url) : origin + "/logo192.png";
          const manifest = JSON.stringify({
            short_name: agenda.name, name: agenda.name,
            icons: [{ src: logoUrl, sizes: "192x192", type: "image/png", purpose: "any maskable" }, { src: logoUrl, sizes: "512x512", type: "image/png", purpose: "any maskable" }],
            start_url: origin + "/" + slug + "/login",
            scope: origin + "/", display: "standalone", theme_color: "#1a1a1a", background_color: "#111111"
          });
          const manifestUri = "data:application/manifest+json," + encodeURIComponent(manifest);
          html = html.replace(/<link rel="manifest"[^>]*>/, '<link rel="manifest" href="' + manifestUri + '">');
          html = html.replace(/<link rel="apple-touch-icon"[^>]*>/, '<link rel="apple-touch-icon" href="' + logoUrl + '">');
          html = html.replace(/<title>[^<]*<\/title>/, "<title>" + agenda.name + "</title>");
          return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
        }
      }
    }

    return env.ASSETS.fetch(request);
  },
  async scheduled(_controller, env, ctx) { ctx.waitUntil(syncAll(env)); }
};
