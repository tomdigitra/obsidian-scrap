// 페이지를 일반 휴대폰 브라우저처럼 열어 HTML을 가져옴 (리다이렉트·meta refresh·네이버 중계 주소 처리, EUC-KR 등 문자셋 처리)
export const ALLOW_ORIGINS = ["https://tomdigitra.github.io"];

const UA = "Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const pick = (html, re) => (html.match(re) || [])[1] || "";
export const decode = s => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

export function cors(req, res) {
  const origin = req.headers.origin || "";
  if (ALLOW_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
}

export function targetUrl(req) {
  try {
    const u = new URL(String(req.query.url || ""));
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

function unwrap(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)link\.naver\.com$/.test(u.hostname) && u.searchParams.get("url")) return u.searchParams.get("url");
  } catch { /* 그대로 */ }
  return url;
}

async function getHtml(url) {
  const r = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8" },
    signal: AbortSignal.timeout(10000),
  });
  const buf = Buffer.from(await r.arrayBuffer()).subarray(0, 3_000_000);
  let charset = pick(r.headers.get("content-type") || "", /charset=([\w-]+)/i);
  if (!charset) charset = pick(buf.subarray(0, 4000).toString("latin1"), /<meta[^>]+charset=["']?([\w-]+)/i);
  let html;
  try { html = new TextDecoder(charset || "utf-8").decode(buf); } catch { html = new TextDecoder("utf-8").decode(buf); }
  return { url: r.url, status: r.status, html, type: r.headers.get("content-type") || "" };
}

export async function loadPage(start) {
  let url = start, page;
  for (let i = 0; i < 4; i++) {
    page = await getHtml(url);
    url = unwrap(page.url);
    if (url !== page.url) continue; // 중계 주소였으면 안쪽 주소를 다시 열기
    const next = pick(page.html.slice(0, 20000), /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'>\s]+)/i)
      || (page.html.length < 5000 ? pick(page.html, /(?:location\.replace|location\.href\s*=|window\.location\s*=)\s*\(?\s*["'](https?:\/\/[^"']+)/i) : "");
    if (!next) break;
    url = unwrap(new URL(decode(next), url).href);
  }
  const title = decode(pick(page.html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || pick(page.html, /<title[^>]*>([^<]+)/i));
  return { ...page, url, title };
}
