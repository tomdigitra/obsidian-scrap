// 페이지를 일반 브라우저처럼 열어 본문만 마크다운으로 뽑아 줌 (PC 파이어폭스 확장과 같은 Readability + Turndown)
// GET /api/read?url=…  →  { url, title, byline, siteName, published, excerpt, markdown }
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { cors, targetUrl, loadPage } from "./_page.js";

function meta(doc, name) {
  const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
  return el ? el.getAttribute("content") || "" : "";
}

export function extract(html, url) {
  const { document } = parseHTML(html);
  // 상대 주소를 절대 주소로
  for (const [sel, attr] of [["a[href]", "href"], ["img[src]", "src"]]) {
    for (const el of document.querySelectorAll(sel)) {
      try { el.setAttribute(attr, new URL(el.getAttribute(attr), url).href); } catch { /* 무시 */ }
    }
  }
  // 지연 로딩 이미지
  for (const img of document.querySelectorAll("img[data-src]")) if (!img.getAttribute("src") || /data:|blank|lazy/.test(img.getAttribute("src"))) {
    try { img.setAttribute("src", new URL(img.getAttribute("data-src"), url).href); } catch { /* 무시 */ }
  }
  const info = {
    byline: meta(document, "author") || meta(document, "article:author") || meta(document, "dable:author"),
    siteName: meta(document, "og:site_name"),
    published: meta(document, "article:published_time") || meta(document, "og:article:published_time") || meta(document, "date"),
    excerpt: meta(document, "og:description") || meta(document, "description"),
  };
  const art = new Readability(document, { charThreshold: 200 }).parse();
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  td.use(gfm);
  td.remove(["script", "style", "noscript", "iframe", "button", "form"]);
  const markdown = art?.content ? td.turndown(art.content).replace(/\n{3,}/g, "\n\n").trim() : "";
  return {
    title: (art?.title || meta(document, "og:title") || document.title || "").trim(),
    byline: (art?.byline || info.byline || "").trim(),
    siteName: (art?.siteName || info.siteName || "").trim(),
    published: info.published,
    excerpt: (art?.excerpt || info.excerpt || "").trim(),
    markdown,
  };
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const url = targetUrl(req);
  if (!url) return res.status(400).json({ error: "bad url" });
  try {
    const p = await loadPage(url);
    if (p.status >= 400) return res.status(200).json({ url: p.url, title: p.title, markdown: "", error: `HTTP ${p.status}` });
    if (!/html|xml/i.test(p.type)) return res.status(200).json({ url: p.url, title: p.title, markdown: "", error: `not html (${p.type})` });
    const a = extract(p.html, p.url);
    res.setHeader("Cache-Control", "s-maxage=3600");
    return res.status(200).json({ url: p.url, ...a, title: a.title || p.title });
  } catch (e) {
    return res.status(200).json({ error: String(e?.message || e), cause: String(e?.cause?.code || e?.cause?.message || "") });
  }
}
