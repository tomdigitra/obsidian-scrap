// 링크 하나를 받아 Claude로 읽고·요약·분류한 뒤 옵시디언 노트(마크다운)를 만듦
import Anthropic from "@anthropic-ai/sdk";

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

// ---------- 링크 ----------
export function firstUrl(...parts) {
  for (const p of parts) {
    const m = String(p || "").match(/https?:\/\/[^\s<>"'）)\]]+/);
    if (m) return m[0].replace(/[.,;:!?。，、]+$/, "");
  }
  return "";
}

const SHORT_HOSTS = /^(naver\.me|share\.google|han\.gl|me2\.do|vo\.la|bit\.ly|t\.co|goo\.gl|g\.co|url\.kr|tinyurl\.com|buly\.kr|link\.naver\.com|m\.site\.naver\.com|a\.co|amzn\.to)$/i;
export function isShortLink(href) { try { return SHORT_HOSTS.test(new URL(href).hostname); } catch { return false; } }

export function youtubeId(href) {
  try {
    const u = new URL(href);
    if (u.hostname === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    if (u.pathname === "/watch") return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{6,})/);
    return m ? m[2] : null;
  } catch { return null; }
}

// ---------- 시간 표시 (확장과 동일) ----------
export function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60, p = n => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}
export function ytLink(id, sec) {
  sec = Math.max(0, Math.floor(sec));
  return `https://www.youtube.com/watch?v=${id}&t=${sec}s#t=${sec}`;
}

// ---------- Claude ----------
function prompt(url, kindHint, s, shared, page) {
  const art = s.articleFolders, yt = s.youtubeFolders;
  const head = page ? `아래는 다음 링크의 페이지에서 뽑아낸 본문입니다. ${s.summaryLanguage}로 정리해 주세요.

링크: ${url}
<page title=${JSON.stringify(page.title || "")} site=${JSON.stringify(page.siteName || "")} author=${JSON.stringify(page.byline || "")} published=${JSON.stringify(page.published || "")}>
${page.markdown}
</page>
` : `다음 링크의 페이지를 web_fetch 도구로 한 번 읽은 뒤 ${s.summaryLanguage}로 정리해 주세요.

링크: ${url}
${shared ? `공유할 때 함께 온 글: ${JSON.stringify(shared.slice(0, 500))}
` : ""}
링크가 단축주소(naver.me, han.gl, bit.ly, t.co, me2.do, vo.la 등)이거나 web_fetch로 본문을 읽지 못하면:
 - 위 "함께 온 글"의 기사 제목(없으면 단축주소)으로 web_search 를 해서 원래 기사 주소를 찾고, 그 주소를 web_fetch로 읽으세요.
 - 네이버 뉴스면 n.news.naver.com 주소나 언론사 원래 주소 어느 쪽이든 좋습니다.
 - 실제로 읽은 원래 기사 주소를 JSON의 final_url 에 적으세요. (처음 링크를 그대로 읽었다면 비워 두세요.)
`;
  return `${head}
할 일:
1. 페이지 종류(kind)를 정하세요: ${kindHint === "youtube" ? '"youtube" (유튜브 영상입니다)' : '뉴스·기사·블로그 글이면 "article", 그 밖(쇼핑, 검색 결과, 서비스 소개 등)이면 "other"'}.
2. 저장할 폴더(folder)를 아래 목록에서 정확히 하나 고르세요 (글자 그대로 복사).
   - article 이면: ${art.map(f => JSON.stringify(f)).join(", ")}
   - youtube 이면: ${yt.map(f => JSON.stringify(f)).join(", ")}
   - other 이면: ${JSON.stringify(s.otherFolder)}
3. 요약을 만드세요.
   - one_line: 한 문장 요약
   - key_points: 핵심 내용 3~7개
   - keywords: 키워드 3~6개
   - youtube 이면 추가로 overview(3~5문장 개요), sections(설명란에 챕터 시간표가 있을 때만: start_seconds, title, summary; 없으면 빈 배열), channel(채널 이름), description(설명란 원문, 최대 1500자).

${page ? "" : "페이지를 읽지 못했다면 error 에 이유를 적고, "} ${page ? "" : "링크 주소만으로 알 수 있는 범위에서 나머지를 채우세요."}

출력 순서 (설명이나 인사말 없이):
1. 먼저 아래 형식의 JSON 코드 블록 하나:
\`\`\`json
{"kind":"", "folder":"", "title":"", "author":"", "site":"", "published":"", "one_line":"", "key_points":[], "keywords":[], "overview":"", "sections":[], "channel":"", "description":"", "final_url":"", "junk_lines":[], "error":""}
\`\`\`
${page && s.cleanOriginal ? `2. JSON의 junk_lines 에, 위 <page> 본문 중 기사 내용이 아닌 줄을 글자 그대로 최대 40개 적으세요: 광고·광고 문구, 메뉴, 로그인·구독·앱 설치 안내, 공유 버튼 글자, "관련 기사"·"많이 본 뉴스" 등 추천 목록, 댓글, 기자 이메일·연락처, 저작권·무단전재 금지 문구, "원본보기" 같은 버튼 글자. 기사 문장과 사진·사진 설명은 넣지 마세요. 없으면 빈 배열.` : ""}
${kindHint === "youtube" || !s.cleanOriginal || page ? "" : `2. 그다음 기사 본문을 <article> 와 </article> 사이에 마크다운으로 옮겨 적으세요.
   - 요약하거나 고쳐 쓰지 말고 본문 문장을 원래 순서대로 그대로 옮기세요. 본문 속 소제목·목록·표·인용은 마크다운으로 살리고, 본문 사진은 ![설명](이미지주소) 로 남기세요.
   - 빼야 할 것: 광고와 광고 문구, 사이트 메뉴·검색창, 로그인·구독·앱 설치 안내, 공유 버튼 글자, "관련 기사"·"많이 본 뉴스"·추천 목록, 댓글, 기자 이메일·연락처, 저작권·무단전재 금지 문구, 페이지 하단 정보.
   - 기사 제목은 다시 쓰지 마세요.
   - 본문을 찾지 못한 페이지(기사가 아닌 페이지)면 <article></article> 을 비워 두세요.`}`;
}

function parseJson(text) {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]);
  const cands = blocks.length ? blocks.reverse() : [text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)];
  for (const c of cands) { try { return JSON.parse(c); } catch { /* 다음 후보 */ } }
  throw new Error("Claude 응답을 해석하지 못했습니다.");
}

// web_fetch 도구 버전: 원문을 그대로 돌려받는 기본 버전을 먼저 쓰고, 거절되면 최신 버전으로
const TOOL_VARIANTS = [
  { tools: [{ type: "web_fetch_20250910", name: "web_fetch", max_uses: 3, max_content_tokens: 60000 }, { type: "web_search_20250305", name: "web_search", max_uses: 2 }], betas: ["web-fetch-2025-09-10"] },
  { tools: [{ type: "web_fetch_20260318", name: "web_fetch", max_uses: 3, max_content_tokens: 60000 }, { type: "web_search_20260318", name: "web_search", max_uses: 2 }], betas: [] },
];

async function askClaude(s, url, kindHint, shared, page, signal) {
  const client = new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  const supportsFallback = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-opus-5", "claude-fable-5-1"].includes(s.model);
  let lastErr;
  for (const v of page ? [{ tools: [], betas: [] }] : TOOL_VARIANTS) {
    const messages = [{ role: "user", content: prompt(url, kindHint, s, shared, page) }];
    const content = [];
    try {
      for (let turn = 0; turn < 4; turn++) {
        const params = {
          model: s.model, max_tokens: 64000,
          output_config: { effort: "low" },
          tools: v.tools, messages,
          betas: [...v.betas, ...(supportsFallback ? [FALLBACK_BETA] : [])],
          ...(supportsFallback ? { fallbacks: "default" } : {}),
        };
        if (!params.betas.length) delete params.betas;
        if (!params.tools.length) delete params.tools;
        const res = await client.beta.messages.stream(params, { signal }).finalMessage();
        content.push(...res.content);
        if (res.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: res.content }); continue; }
        if (res.stop_reason === "refusal") throw new Error("모델이 이 페이지의 요약을 거절했습니다.");
        break;
      }
      return content;
    } catch (e) {
      lastErr = e;
      // 도구 버전·베타 이름이 거절된 경우에만 다음 버전으로 재시도
      if (!(e instanceof Anthropic.BadRequestError) || !/tool|beta|web_fetch/i.test(e.message)) throw e;
    }
  }
  throw lastErr;
}

function fetchedDocument(content) {
  let text = "", title = "", error = "";
  for (const b of content) {
    if (b.type !== "web_fetch_tool_result") continue;
    const c = b.content;
    if (c?.type === "web_fetch_result") {
      const d = c.content;
      if (d?.source?.type === "text" && d.source.data && d.source.data.length > text.length) { text = d.source.data; title = d.title || title; }
    } else if (c?.error_code) error = c.error_code;
  }
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), title, error };
}

// Vercel 도우미가 일반 브라우저처럼 페이지를 열어 본문만 뽑아 줌 (PC 확장과 같은 방식)
async function readPage(url, s, signal) {
  if (!s.resolverUrl) return null;
  const api = s.resolverUrl.replace(/\/resolve\/?$/, "/read");
  try {
    const r = await (await fetch(`${api}?url=${encodeURIComponent(url)}`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) })).json();
    if (!r.markdown || r.markdown.replace(/\s+/g, "").length < 200) return null;
    // 본문 맨 앞에 제목이 또 있으면 뺌
    r.markdown = r.markdown.replace(/^#{1,3} (.+)\n+/, (m, t) => (t.trim() === String(r.title).trim() ? "" : m));
    return r;
  } catch (e) { if (signal?.aborted) throw e; return null; }
}

export async function analyze(url, s, shared = "", signal) {
  if (!s.apiKey) throw new Error("설정에 Claude API 키를 넣어 주세요.");
  const ytId = youtubeId(url);
  const page = ytId ? null : await readPage(url, s, signal);
  if (page?.url) url = page.url;
  const content = await askClaude(s, url, ytId ? "youtube" : "", shared, page, signal);
  const text = content.filter(b => b.type === "text").map(b => b.text).join("\n");
  const r = parseJson(text.replace(/<article>[\s\S]*$/, ""));
  const am = text.match(/<article>([\s\S]*?)(<\/article>|$)/);
  const clean = am && am[2] ? am[1].replace(/\n{3,}/g, "\n\n").trim() : ""; // 잘린 본문은 쓰지 않음
  const doc = fetchedDocument(content);
  const kind = ytId ? "youtube" : r.kind === "article" ? "article" : "other";
  const allowed = kind === "youtube" ? s.youtubeFolders : kind === "article" ? s.articleFolders : [s.otherFolder];
  const folder = allowed.includes(r.folder) ? r.folder : (allowed.find(f => /9 기타|기타/.test(f)) || allowed[0] || s.otherFolder);
  return {
    url: ytId ? `https://www.youtube.com/watch?v=${ytId}` : (/^https?:\/\//.test(r.final_url || "") ? r.final_url : url),
    videoId: ytId, kind, folder,
    title: (r.title || page?.title || doc.title || url).trim(),
    author: r.author || page?.byline || r.channel || "", site: ytId ? "YouTube" : (r.site || page?.siteName || safeHost(url)), published: r.published || page?.published || "",
    one_line: r.one_line || "", overview: r.overview || "",
    key_points: arr(r.key_points), keywords: arr(r.keywords),
    sections: arr(r.sections).filter(x => Number.isFinite(x?.start_seconds) && x.start_seconds >= 0).sort((a, b) => a.start_seconds - b.start_seconds),
    channel: r.channel || "", description: r.description || "",
    original: kind === "youtube" ? "" : (clean || (page ? dropJunk(page.markdown, r.junk_lines) : doc.text)),
    fetchError: page ? "" : (r.error || doc.error || ""),
  };
}
const arr = v => (Array.isArray(v) ? v : []);
// Claude가 고른 "기사 아닌 줄"을 본문에서 뺌 (줄 전체가 같을 때만)
const norm = t => String(t).replace(/[\s*_#>\-|]+/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
function dropJunk(md, junk) {
  const set = new Set(arr(junk).map(norm).filter(x => x.length >= 2));
  if (!set.size) return md;
  return md.split("\n").filter(l => !set.has(norm(l))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
const safeHost = u => { try { return new URL(u).hostname; } catch { return ""; } };

// ---------- 노트 (확장과 같은 모양) ----------
function yamlStr(v) { return JSON.stringify(String(v ?? "")); }
function today() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function safeFileName(title) {
  return (title || "Untitled").replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled";
}
const linkText = t => String(t).replace(/[\[\]]/g, "");

function frontmatter(p, s, extraTags, extra = []) {
  const tags = [...String(s.tags || "").split(/[,\s]+/).filter(Boolean), ...extraTags];
  return [
    "---",
    `title: ${yamlStr(p.title)}`,
    `source: ${yamlStr(p.url)}`,
    p.author ? `author: ${yamlStr(p.author)}` : null,
    p.site ? `site: ${yamlStr(p.site)}` : null,
    p.published ? `published: ${yamlStr(p.published)}` : null,
    ...extra,
    `created: ${today()}`,
    tags.length ? `tags:\n${[...new Set(tags)].map(t => `  - ${t}`).join("\n")}` : null,
    "---",
  ].filter(Boolean).join("\n");
}

function summaryBlock(p) {
  let b = `**한 줄 요약:** ${p.one_line}\n`;
  if (p.key_points.length) b += `\n**핵심 내용**\n${p.key_points.map(k => `- ${k}`).join("\n")}\n`;
  if (p.keywords.length) b += `\n**키워드:** ${p.keywords.join(", ")}\n`;
  return b;
}

export function buildNote(p, s) {
  if (p.kind === "youtube") return buildYoutubeNote(p, s);
  let b = `${frontmatter(p, s, p.kind === "article" ? ["news"] : [])}\n\n# ${p.title}\n\n> 출처: [${linkText(p.title)}](${p.url})\n`;
  b += `\n## 요약\n\n${summaryBlock(p)}`;
  if (s.includeOriginal) {
    b += p.original ? `\n## 원문\n\n${p.original}\n`
      : `\n## 원문\n\n> [!info] 원문을 가져오지 못했습니다${p.fetchError ? ` (${p.fetchError})` : ""}. 출처 링크에서 확인하세요.\n`;
  }
  return b;
}

function buildYoutubeNote(p, s) {
  const id = p.videoId;
  let b = `${frontmatter(p, s, ["youtube"], [p.channel ? `channel: ${yamlStr(p.channel)}` : null].filter(Boolean))}\n\n# ${p.title}\n\n![](https://www.youtube.com/watch?v=${id})\n\n`;
  b += (p.channel ? `> 채널: ${p.channel}\n` : "") + `> 출처: [${linkText(p.title)}](${p.url})\n`;
  b += `\n## 요약\n\n**한 줄 요약:** ${p.one_line}\n\n${p.overview || "> [!info] 휴대폰에서는 자막을 가져올 수 없어 제목·설명란 기준으로 정리했습니다."}\n`;
  if (p.sections.length) {
    b += `\n## 타임라인\n\n` + p.sections.map(x => `- [${clock(x.start_seconds)}](${ytLink(id, x.start_seconds)}) **${x.title}**  \n  ${x.summary || ""}`).join("\n") + "\n";
  }
  if (p.key_points.length) b += `\n## 핵심 내용\n\n${p.key_points.map(k => `- ${k}`).join("\n")}\n`;
  if (p.keywords.length) b += `\n**키워드:** ${p.keywords.join(", ")}\n`;
  if (s.includeOriginal && p.description) b += `\n## 영상 설명\n\n> [!note]- 설명란 (펼치기)\n> ${p.description.replace(/\n/g, "\n> ")}\n`;
  return b;
}

// ---------- 옵시디언 URI ----------
export function obsidianUri(folder, title, note, s) {
  const file = (folder ? `${folder.replace(/^\/+|\/+$/g, "")}/` : "") + safeFileName(title);
  let u = "obsidian://new?";
  if (s.vault) u += `vault=${encodeURIComponent(s.vault)}&`;
  return u + `file=${encodeURIComponent(file)}&content=${encodeURIComponent(note)}`;
}
