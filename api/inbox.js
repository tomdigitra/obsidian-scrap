// 보관함: 휴대폰 앱이 링크를 넣고, 옵시디언 플러그인이 가져가 정리·저장한 뒤 결과를 기록
// 저장소: Upstash Redis (Vercel에서 연결하면 환경 변수가 자동으로 들어옴)
// 모든 요청에 보관함 코드(t)가 필요하고, 코드마다 서로 다른 보관함을 씀
import { createHash } from "node:crypto";

// 연결할 때 이름 앞에 접두어를 붙였어도 찾도록 끝부분으로 찾음
const envEnd = (...ends) => {
  for (const e of ends) if (process.env[e]) return process.env[e];
  const k = Object.keys(process.env).find(k => ends.some(e => k.endsWith("_" + e)) && !/READ_ONLY/.test(k));
  return k ? process.env[k] : "";
};
const R_URL = envEnd("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL");
const R_TOKEN = envEnd("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN");
const KEEP = 60 * 60 * 24 * 30;      // 결과 기록 보관 30일
const STALE_MS = 10 * 60 * 1000;     // 가져간 뒤 10분 넘게 끝나지 않으면 다시 보관함으로

async function redis(...cmds) {
  const r = await fetch(`${R_URL}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${R_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error(`저장소 오류 ${r.status}: ${await r.text()}`);
  const out = await r.json();
  const bad = out.find(x => x.error);
  if (bad) throw new Error(`저장소 오류: ${bad.error}`);
  return out.map(x => x.result);
}

const parse = s => { try { return JSON.parse(s); } catch { return null; } };

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!R_URL || !R_TOKEN) return res.status(200).json({ error: "보관함 저장소(Upstash)가 아직 연결되지 않았습니다.", envNames: Object.keys(process.env).filter(k => /KV|REDIS|UPSTASH/.test(k)), region: process.env.VERCEL_REGION || "", env: process.env.VERCEL_ENV || "" });

  const body = typeof req.body === "string" ? parse(req.body) || {} : req.body || {};
  const q = Object.fromEntries(new URL(req.url || "/", "http://x").searchParams);
  Object.assign(q, req.query || {});
  const t = String(q.t || body.t || "");
  if (t.length < 16) return res.status(200).json({ error: "보관함 코드가 없거나 너무 짧습니다.", got: Object.keys(q), len: t.length });
  const ns = createHash("sha256").update(t).digest("hex").slice(0, 24);
  const Q = `inbox:${ns}`, P = `proc:${ns}`, S = `status:${ns}`;
  const action = String(q.action || body.action || "");
  const now = Date.now();

  try {
    if (action === "add") {
      const url = String(body.url || "");
      if (!/^https?:\/\//.test(url)) return res.status(200).json({ error: "링크가 올바르지 않습니다." });
      const item = { id: String(body.id || now.toString(36)), url, shared: String(body.shared || "").slice(0, 1000), title: String(body.title || "").slice(0, 300), at: now };
      await redis(["RPUSH", Q, JSON.stringify(item)], ["HSET", S, item.id, JSON.stringify({ state: "queued", at: now })], ["EXPIRE", S, KEEP]);
      return res.status(200).json({ ok: true, id: item.id });
    }

    if (action === "claim") {
      const device = String(body.device || "옵시디언").slice(0, 60);
      // 오래 끝나지 않은 항목은 다시 보관함으로
      const [procAll] = await redis(["HGETALL", P]);
      const back = [];
      for (let i = 0; i + 1 < (procAll || []).length; i += 2) {
        const p = parse(procAll[i + 1]);
        if (p && now - p.claimedAt > STALE_MS) back.push(procAll[i], p.item);
      }
      for (let i = 0; i < back.length; i += 2) await redis(["HDEL", P, back[i]], ["LPUSH", Q, JSON.stringify(back[i + 1])]);
      const [popped] = await redis(["LPOP", Q, String(Math.min(Number(body.count) || 3, 10))]);
      const items = (popped || []).map(parse).filter(Boolean);
      if (items.length) {
        await redis(
          ...items.map(it => ["HSET", P, it.id, JSON.stringify({ item: it, claimedAt: now, device })]),
          ...items.map(it => ["HSET", S, it.id, JSON.stringify({ state: "working", device, at: now })]),
          ["EXPIRE", S, KEEP],
        );
      }
      return res.status(200).json({ ok: true, items });
    }

    if (action === "requeue") {
      const it = body.item;
      if (!it?.id) return res.status(200).json({ error: "항목이 없습니다." });
      it.tries = (it.tries || 0) + 1;
      await redis(["HDEL", P, it.id], ["RPUSH", Q, JSON.stringify(it)], ["HSET", S, it.id, JSON.stringify({ state: "queued", at: now, note: String(body.error || "").slice(0, 300) })]);
      return res.status(200).json({ ok: true });
    }

    if (action === "done") {
      const id = String(body.id || "");
      if (!id) return res.status(200).json({ error: "항목이 없습니다." });
      const st = { state: body.error ? "failed" : "saved", path: String(body.path || ""), title: String(body.title || "").slice(0, 300), device: String(body.device || "").slice(0, 60), error: String(body.error || "").slice(0, 500), warn: String(body.warn || "").slice(0, 300), at: now };
      await redis(["HDEL", P, id], ["HSET", S, id, JSON.stringify(st)], ["EXPIRE", S, KEEP]);
      return res.status(200).json({ ok: true });
    }

    if (action === "status") {
      const ids = String(q.ids || body.ids || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 50);
      if (!ids.length) return res.status(200).json({ ok: true, status: {} });
      const [vals, [len]] = [...(await redis(["HMGET", S, ...ids])).slice(0, 1), await redis(["LLEN", Q])];
      const status = {};
      ids.forEach((id, i) => { const v = parse(vals?.[i]); if (v) status[id] = v; });
      return res.status(200).json({ ok: true, status, waiting: len });
    }

    if (action === "ping") {
      const [len] = await redis(["LLEN", Q]);
      return res.status(200).json({ ok: true, waiting: len });
    }

    return res.status(200).json({ error: "알 수 없는 요청입니다." });
  } catch (e) {
    return res.status(200).json({ error: String(e?.message || e) });
  }
}
