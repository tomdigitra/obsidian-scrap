// 단축주소(naver.me, share.google 등)를 실제 주소로 풀어 줌
// GET /api/resolve?url=…  →  { url, title }
import { cors, targetUrl, loadPage } from "./_page.js";

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const url = targetUrl(req);
  if (!url) return res.status(400).json({ error: "bad url" });
  try {
    const p = await loadPage(url);
    res.setHeader("Cache-Control", "s-maxage=86400");
    return res.status(200).json({ url: p.url, title: p.title });
  } catch (e) {
    return res.status(200).json({ error: String(e?.message || e), cause: String(e?.cause?.code || e?.cause?.message || "") });
  }
}
