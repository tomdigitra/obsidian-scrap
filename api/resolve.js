// 단축주소(naver.me, share.google 등)를 실제 기사 주소로 풀어 주는 함수 (Vercel)
// GET /api/resolve?url=https://naver.me/xxxx  →  { url: "최종 주소", title: "페이지 제목" }
const ALLOW_ORIGINS = ["https://tomdigitra.github.io"];

const pick = (html, re) => (html.match(re) || [])[1] || "";
const decode = s => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  if (ALLOW_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") return res.status(204).end();

  let target;
  try { target = new URL(String(req.query.url || "")); } catch { return res.status(400).json({ error: "bad url" }); }
  if (!/^https?:$/.test(target.protocol)) return res.status(400).json({ error: "bad url" });

  try {
    let url = target.href, title = "";
    // 최대 3번: HTTP 리다이렉트는 fetch가 따라가고, meta refresh / 자바스크립트 이동은 직접 따라감
    for (let i = 0; i < 3; i++) {
      const r = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36", "Accept-Language": "ko-KR,ko;q=0.9" },
        signal: AbortSignal.timeout(8000),
      });
      url = r.url;
      const html = (await r.text()).slice(0, 300000);
      title = decode(pick(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || pick(html, /<title[^>]*>([^<]+)/i));
      const next = pick(html, /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'>\s]+)/i)
        || pick(html, /(?:location\.replace|location\.href\s*=|window\.location\s*=)\s*\(?\s*["'](https?:\/\/[^"']+)/i);
      if (!next) break;
      url = new URL(decode(next), url).href;
    }
    // 네이버 중계 주소(link.naver.com/bridge?url=…)는 안쪽 실제 주소로
    try {
      const u = new URL(url);
      if (/(^|\.)link\.naver\.com$/.test(u.hostname) && u.searchParams.get("url")) url = u.searchParams.get("url");
    } catch { /* 그대로 */ }
    res.setHeader("Cache-Control", "s-maxage=86400");
    return res.status(200).json({ url, title });
  } catch (e) {
    return res.status(502).json({ error: String(e?.message || e) });
  }
}
