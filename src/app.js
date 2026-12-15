import { firstUrl, analyze, buildNote, obsidianUri, isShortLink } from "./clip.js";

// ---------- 설정 (이 휴대폰 브라우저에만 저장) ----------
const DEFAULTS = {
  apiKey: "",
  model: "claude-opus-5-5",
  vault: "TP ObSyncV1",
  summaryLanguage: "한국어",
  tags: "clippings",
  includeOriginal: true,
  cleanOriginal: true,
  autoOpen: false,
  resolverUrl: "https://obsidian-scrap-vfm3.vercel.app/api/resolve",
  inboxEnabled: false,
  inboxUrl: "https://obsidian-scrap-vfm3.vercel.app/api/inbox",
  inboxToken: "",
  otherFolder: "00 Inbox",
  articleFolders: ["61 News Scrap/0 ITAD 및 환경", "61 News Scrap/1 정치 경제 사회", "61 News Scrap/2 과학 기술", "61 News Scrap/3 건강", "61 News Scrap/8 스포츠 예능", "61 News Scrap/9 기타"],
  youtubeFolders: ["45 Youtube Clipping/0 How to", "45 Youtube Clipping/1 Need to Study", "45 Youtube Clipping/2 Fun and Joy", "45 Youtube Clipping/3 Useful Info"],
};
const S_KEY = "clipper.settings", H_KEY = "clipper.history";
const getSettings = () => {
  const s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(S_KEY) || "{}") };
  if (!s.resolverUrl) s.resolverUrl = DEFAULTS.resolverUrl;
  if (!s.inboxUrl) s.inboxUrl = DEFAULTS.inboxUrl;
  if (!s.inboxToken) { // 보관함 코드: 처음 한 번 무작위로 만듦
    const b = crypto.getRandomValues(new Uint8Array(18));
    s.inboxToken = btoa(String.fromCharCode(...b)).replace(/[+/=]/g, c => ({ "+": "-", "/": "_", "=": "" }[c]));
    localStorage.setItem(S_KEY, JSON.stringify(s));
  }
  if (!s.v2) { s.autoOpen = false; s.v2 = true; localStorage.setItem(S_KEY, JSON.stringify(s)); } // 저장은 버튼을 눌렀을 때만 (한 번 정리)
  if (!s.otherFolder || s.otherFolder === "Inbox") s.otherFolder = DEFAULTS.otherFolder; // 예전 기본값 정리
  return s;
};
const setSettings = s => localStorage.setItem(S_KEY, JSON.stringify(s));
const getHistory = () => JSON.parse(localStorage.getItem(H_KEY) || "[]");
function setHistory(h) {
  // 용량 초과 시 오래된 항목부터 버림
  h = h.slice(0, 30);
  if (!h.length) { localStorage.setItem(H_KEY, "[]"); return; }
  while (h.length) { try { localStorage.setItem(H_KEY, JSON.stringify(h)); return; } catch { h.pop(); } }
}
function updateItem(id, patch) {
  const h = getHistory(), i = h.findIndex(x => x.id === id);
  if (i >= 0) { h[i] = { ...h[i], ...patch }; setHistory(h); }
  render();
}

const $ = sel => document.querySelector(sel);
const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KIND = { article: "뉴스·기사", youtube: "유튜브", other: "기타" };

// ---------- 처리 ----------
const active = new Map();   // 지금 처리 중인 항목 → 중단용 AbortController
const queue = [];           // 다시 처리할 차례를 기다리는 항목
const pendingOpen = [];     // 정리가 끝나 옵시디언에 저장할 차례를 기다리는 항목 (자동 저장)
const MAX_PARALLEL = 2, MAX_TRIES = 4;
let hiddenAt = 0;
let visibleSince = Date.now();
let flushTimer = 0;
const OPEN_GAP_MS = 4000; // 옵시디언에서 돌아온 뒤 다음 항목을 보내기까지 쉬는 시간 (연달아 보내면 옵시디언이 놓칠 수 있음)
// 다시 시도하면 될 실패: 연결 끊김(백그라운드 등), 요청이 몰림(429), 서버 혼잡(5xx)
const isConnErr = e => /connection|network|fetch|load failed|aborted|timed? ?out/i.test(`${e?.name} ${e?.message}`) || e?.constructor?.name === "APIConnectionError";
const isRetryable = e => isConnErr(e) || e?.status === 429 || e?.status >= 500 || /overloaded|rate.?limit/i.test(e?.message || "");

async function clip(url, sharedTitle = "", shared = "", retryId = null) {
  const s = getSettings();
  const id = retryId || Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  if (retryId) {
    const it = getHistory().find(x => x.id === id);
    updateItem(id, { status: "working", error: "", tries: (it?.tries || 0) + 1, at: new Date().toISOString() });
  } else {
    const h = getHistory();
    h.unshift({ id, url, shared, title: sharedTitle || url, status: "working", tries: 1, at: new Date().toISOString() });
    setHistory(h);
    render();
  }
  const ctl = new AbortController();
  active.set(id, ctl);
  try {
    // 보관함 방식: 링크만 넣고 끝 (정리·저장은 옵시디언 플러그인이 함)
    if (s.inboxEnabled) {
      const r = await (await fetch(s.inboxUrl, { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ t: s.inboxToken, action: "add", id, url, shared, title: sharedTitle && sharedTitle !== url ? sharedTitle : "" }) })).json();
      if (r.error) throw Object.assign(new Error(r.error), { status: 400 });
      updateItem(id, { status: "queued", remote: true, retry: false, error: "" });
      setTimeout(pollInbox, 15000);
      return;
    }
    // 단축주소면 먼저 실제 주소로 풀기 (도우미 서버가 설정된 경우)
    if (isShortLink(url) && s.resolverUrl) {
      try {
        const r = await (await fetch(`${s.resolverUrl}${s.resolverUrl.includes("?") ? "&" : "?"}url=${encodeURIComponent(url)}`, { signal: ctl.signal })).json();
        if (r.url && /^https?:/.test(r.url)) { url = r.url; if (r.title && !shared) shared = r.title; updateItem(id, { url, title: r.title || url }); }
      } catch { if (ctl.signal.aborted) return; /* 풀지 못하면 그대로 진행 */ }
    }
    const p = await analyze(url, s, shared, ctl.signal);
    if (ctl.signal.aborted) return;
    const failed = p.kind !== "youtube" && !p.original && (!!p.fetchError || isShortLink(p.url));
    if (failed) p.folder = s.otherFolder;
    const note = buildNote(p, s);
    updateItem(id, { status: "ready", url: p.url, title: p.title, kind: p.kind, folder: p.folder, note, oneLine: failed ? "" : p.one_line, warn: p.fetchError || "", failed, retry: false, autoSave: getSettings().autoOpen && !failed });
    if (getSettings().autoOpen && !failed) pendingOpen.push(id);
  } catch (e) {
    if (ctl.signal.aborted) return; // 다시 시작했으므로 무시
    const retry = isRetryable(e);
    updateItem(id, { status: "error", error: retry ? "연결이 끊겼거나 서버가 바빴습니다. 자동으로 다시 시도합니다." : (e?.message || String(e)), retry });
    if (retry && !document.hidden) setTimeout(resume, 3000);
  } finally {
    if (active.get(id) === ctl) active.delete(id);
    pump();
    flushOpen();
  }
}

// 대기 중인 항목을 동시에 MAX_PARALLEL개까지 처리
function pump() {
  if (document.hidden) return;
  while (active.size < MAX_PARALLEL && queue.length) {
    const next = queue.shift();
    const it = getHistory().find(x => x.id === next);
    if (it && !active.has(it.id)) clip(it.url, it.title, it.shared || "", it.id);
  }
}

// 처리 중인 것이 모두 끝나고 화면이 보일 때, 저장할 항목을 하나씩 옵시디언으로 (돌아오면 다음 것)
function flushOpen() {
  if (document.hidden || active.size || queue.length) return;
  if (getHistory().some(x => x.status === "saving")) return; // 앞의 저장이 끝날 때까지
  const wait = OPEN_GAP_MS - (Date.now() - visibleSince);
  if (wait > 0 && pendingOpen.length) { clearTimeout(flushTimer); flushTimer = setTimeout(flushOpen, wait); return; }
  while (pendingOpen.length) {
    const id = pendingOpen.shift();
    const it = getHistory().find(x => x.id === id);
    if (it?.status === "ready") { openInObsidian(id, true); return; }
  }
}

// 화면이 다시 보이면: 멈춘 요청과 실패한 항목을 모두 다시 처리하고, 끝난 항목은 차례로 저장
function resume() {
  if (document.hidden) { if (!hiddenAt) hiddenAt = Date.now(); return; }
  visibleSince = Date.now();
  // 백그라운드에 있던 동안 멈춰 버린 요청은 끊고 처음부터 다시
  if (hiddenAt && Date.now() - hiddenAt > 5000) {
    for (const [id, ctl] of [...active]) {
      active.delete(id); ctl.abort();
      updateItem(id, { status: "error", error: "다시 시도하는 중…", retry: true });
    }
  }
  hiddenAt = 0;
  for (const it of getHistory()) {
    if (it.status === "ready" && it.autoSave && !pendingOpen.includes(it.id)) pendingOpen.push(it.id); // 앱이 닫혀 저장 못 한 것
    if (active.has(it.id) || queue.includes(it.id)) continue;
    const stuck = it.status === "working"; // 앱이 닫히며 멈춘 항목
    const failed = it.status === "error" && (it.retry || (it.retry === undefined && /connection|network|fetch/i.test(it.error || "")));
    if (!stuck && !failed) continue;
    if ((it.tries || 1) >= MAX_TRIES) { updateItem(it.id, { status: "error", error: "여러 번 시도했지만 실패했습니다. 다시 시도를 눌러 주세요.", retry: false }); continue; }
    queue.push(it.id);
  }
  pump();
  flushOpen();
}
document.addEventListener("visibilitychange", resume);

// 보관함에 넣은 항목이 옵시디언에 저장됐는지 확인
let polling = false;
async function pollInbox() {
  const s = getSettings();
  const ids = getHistory().filter(x => x.remote && ["queued", "remoteWorking"].includes(x.status)).map(x => x.id);
  if (!ids.length || polling || document.hidden) return;
  polling = true;
  try {
    const r = await (await fetch(`${s.inboxUrl}?t=${encodeURIComponent(s.inboxToken)}&action=status&ids=${ids.join(",")}`)).json();
    for (const [id, st] of Object.entries(r.status || {})) {
      if (st.state === "working") updateItem(id, { status: "remoteWorking", device: st.device });
      else if (st.state === "saved") updateItem(id, { status: "saved", savedAt: new Date(st.at).toISOString(), path: st.path, device: st.device, title: st.title || undefined, warn: st.warn || "" });
      else if (st.state === "failed") updateItem(id, { status: "error", error: `옵시디언(${st.device})에서 실패: ${st.error}`, retry: false });
      else if (st.state === "queued" && st.note) updateItem(id, { status: "queued", note: st.note });
    }
  } catch { /* 다음에 다시 */ }
  polling = false;
}
setInterval(pollInbox, 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollInbox(); });

function openInObsidian(id, auto = false) {
  const i = pendingOpen.indexOf(id); if (i >= 0) pendingOpen.splice(i, 1);
  const it = getHistory().find(x => x.id === id);
  if (!it?.note) return;
  const uri = obsidianUri(it.folder, it.title, it.note, getSettings());
  const token = Date.now();
  updateItem(id, { status: "saving", saveFailed: false, saveToken: token });
  // 옵시디언 앱이 실제로 열려 이 화면이 가려지면 저장된 것으로 표시.
  // 크롬이 "옵시디언으로 이동할까요?" 확인 창을 띄울 수 있으므로 넉넉히 90초 기다리고, 그동안 다음 항목은 열지 않음
  const onHide = () => {
    if (!document.hidden) return;
    clearTimeout(timer); document.removeEventListener("visibilitychange", onHide);
    updateItem(id, { status: "saved", savedAt: new Date().toISOString(), autoSave: false });
  };
  const timer = setTimeout(() => {
    document.removeEventListener("visibilitychange", onHide);
    const cur = getHistory().find(x => x.id === id);
    if (cur?.status === "saving" && cur.saveToken === token) updateItem(id, { status: "ready", saveFailed: true, autoSave: false });
    flushOpen(); // 다음 항목
  }, auto ? 90000 : 8000);
  document.addEventListener("visibilitychange", onHide);
  window.location.href = uri;
}

// ---------- 화면 ----------
function folderOptions(it, s) {
  const list = it.kind === "youtube" ? s.youtubeFolders : it.kind === "article" ? s.articleFolders : [];
  const all = [...new Set([it.folder, ...list, s.otherFolder, ...s.articleFolders, ...s.youtubeFolders])].filter(Boolean);
  return all.map(f => `<option ${f === it.folder ? "selected" : ""}>${esc(f)}</option>`).join("");
}

function render() {
  const s = getSettings();
  $("#nokey").hidden = !!s.apiKey || s.inboxEnabled;
  const h = getHistory();
  $("#list").innerHTML = h.length ? h.map(it => `
    <li class="item ${it.status}" data-id="${it.id}">
      <div class="title">${esc(it.title)}</div>
      <div class="url">${esc(it.url)}</div>
      ${it.status === "working" ? `<div class="state"><span class="spin"></span> ${getSettings().inboxEnabled ? "보관함에 넣는 중…" : "읽고 정리하는 중… (20~30초)"}</div>` : ""}
      ${it.status === "queued" ? `<div class="state">📥 보관함에 넣었습니다. 옵시디언이 켜진 기기가 가져가 저장합니다. 이 앱은 닫아도 됩니다.</div><button class="del ghost">삭제</button>` : ""}
      ${it.status === "remoteWorking" ? `<div class="state"><span class="spin"></span> ${esc(it.device || "옵시디언")}에서 정리하는 중…</div>` : ""}
      ${it.status === "saved" && it.remote ? `<div class="state ok">✓ ${esc(it.device || "옵시디언")}에서 저장됨${it.savedAt ? ` (${new Date(it.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })})` : ""}<br><small>${esc(it.path || "")}</small>${it.warn ? `<br><span class="err">${esc(it.warn)}</span>` : ""}</div><button class="del ghost">삭제</button>` : ""}
      ${it.status === "error" ? `<div class="state err">실패: ${esc(it.error)}</div><button class="retry">다시 시도</button> <button class="del ghost">삭제</button>` : ""}
      ${["ready", "saved", "saving"].includes(it.status) && !it.remote ? `
        <div class="meta">${esc(KIND[it.kind] || "")}${it.failed ? "" : it.warn ? ` · <span class="err">원문 일부 못 가져옴</span>` : ""}</div>
        ${it.failed ? `<div class="state err">이 페이지 내용을 읽지 못했습니다. 크롬에서 기사를 열어 크롬의 공유 버튼으로 다시 보내 보세요. (그래도 링크만 저장하려면 아래 버튼)</div>` : ""}
        ${it.oneLine ? `<div class="one">${esc(it.oneLine)}</div>` : ""}
        <label class="fl">저장 폴더 <select class="folder">${folderOptions(it, s)}</select></label>
        ${it.status === "ready" && !it.saveFailed ? `<div class="state ok">${it.autoSave ? "정리 끝. 곧 옵시디언에 저장합니다." : "정리가 끝났습니다. 폴더를 확인하고 저장을 누르세요."}</div>` : ""}
        <div class="row">
          <button class="save">${it.status === "saved" ? "다시 저장" : it.saveFailed ? "다시 저장 시도" : "옵시디언에 저장"}</button>
          <button class="preview ghost">미리보기</button>
          <button class="del ghost">삭제</button>
        </div>
        ${it.status === "saving" ? `<div class="state"><span class="spin"></span> 옵시디언 여는 중… "옵시디언으로 이동" 확인 창이 뜨면 <b>계속</b>을 눌러 주세요.</div>` : ""}
        ${it.status === "saved" ? `<div class="state ok">✓ 옵시디언으로 보냄${it.savedAt ? ` (${new Date(it.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })})` : ""}</div>` : ""}
        ${it.saveFailed && it.status === "ready" ? `<div class="state err">✗ 옵시디언이 열리지 않아 저장하지 못했습니다. 버튼을 눌러 다시 저장하세요.</div>` : ""}
        <pre class="pv" hidden>${esc(it.note)}</pre>` : ""}
    </li>`).join("") : `<li class="empty">아직 스크랩한 글이 없습니다.<br>크롬에서 기사를 보다가 <b>공유 → 옵시디언 스크랩</b>을 눌러 보세요.</li>`;
}

$("#list").addEventListener("click", e => {
  const li = e.target.closest("li.item"); if (!li) return;
  const id = li.dataset.id;
  if (e.target.matches(".save")) openInObsidian(id);
  else if (e.target.matches(".preview")) { const pv = li.querySelector(".pv"); pv.hidden = !pv.hidden; }
  else if (e.target.matches(".del")) { setHistory(getHistory().filter(x => x.id !== id)); render(); }
  else if (e.target.matches(".retry")) { const it = getHistory().find(x => x.id === id); updateItem(id, { tries: 0 }); clip(it.url, it.title, it.shared || "", id); }
});
$("#list").addEventListener("change", e => {
  if (e.target.matches(".folder")) updateItem(e.target.closest("li.item").dataset.id, { folder: e.target.value });
});

$("#manual").addEventListener("submit", e => {
  e.preventDefault();
  const raw = $("#manualUrl").value, url = firstUrl(raw);
  if (!url) { alert("링크(https://…)를 넣어 주세요."); return; }
  $("#manualUrl").value = "";
  const shared = raw.replace(url, "").trim();
  clip(url, shared.split("\n")[0].slice(0, 120), shared);
});

// ---------- 설정 화면 ----------
const F = ["apiKey", "model", "vault", "tags", "otherFolder", "resolverUrl"];
function openSettings() {
  const s = getSettings();
  for (const k of F) $(`#s_${k}`).value = s[k];
  $("#s_articleFolders").value = s.articleFolders.join("\n");
  $("#s_youtubeFolders").value = s.youtubeFolders.join("\n");
  $("#s_includeOriginal").checked = s.includeOriginal;
  $("#s_autoOpen").checked = s.autoOpen;
  $("#s_cleanOriginal").checked = s.cleanOriginal;
  $("#s_inboxEnabled").checked = s.inboxEnabled;
  $("#s_inboxToken").value = s.inboxToken;
  $("#settings").hidden = false; $("#main").hidden = true;
}
$("#openSettings").onclick = openSettings;
$("#copyToken").onclick = async e => { e.preventDefault(); try { await navigator.clipboard.writeText(getSettings().inboxToken); $("#copyToken").textContent = "복사됨"; } catch { $("#s_inboxToken").select(); } };
$("#nokeyBtn").onclick = openSettings;
$("#closeSettings").onclick = () => { $("#settings").hidden = true; $("#main").hidden = false; };
$("#settingsForm").addEventListener("submit", e => {
  e.preventDefault();
  const s = getSettings();
  for (const k of F) s[k] = $(`#s_${k}`).value.trim();
  const lines = v => v.split("\n").map(x => x.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean);
  s.articleFolders = lines($("#s_articleFolders").value);
  s.youtubeFolders = lines($("#s_youtubeFolders").value);
  s.includeOriginal = $("#s_includeOriginal").checked;
  s.autoOpen = $("#s_autoOpen").checked;
  s.cleanOriginal = $("#s_cleanOriginal").checked;
  s.inboxEnabled = $("#s_inboxEnabled").checked;
  if (!s.model) s.model = DEFAULTS.model;
  setSettings(s);
  $("#settings").hidden = true; $("#main").hidden = false;
  render();
});

// ---------- 공유로 열렸을 때 ----------
function handleShare() {
  const q = new URLSearchParams(location.search);
  if (!q.has("url") && !q.has("text") && !q.has("title")) return;
  const url = firstUrl(q.get("url"), q.get("text"), q.get("title"));
  const title = (q.get("title") || "").trim();
  history.replaceState(null, "", location.pathname); // 새로고침해도 다시 처리하지 않도록
  const shared = [q.get("title"), q.get("text")].filter(Boolean).join("\n").replace(url, "").trim();
  if (url) clip(url, title || shared.split("\n")[0].slice(0, 120), shared);
  else alert("공유된 내용에서 링크를 찾지 못했습니다.");
}

// 저장 중에 앱이 닫힌 항목은 저장 여부를 알 수 없으므로 실패로 표시
setHistory(getHistory().map(x => (x.status === "saving" ? { ...x, status: "ready", saveFailed: true, autoSave: false } : x)));
render();
handleShare();
resume(); // 앱이 닫혀 멈췄거나 연결이 끊긴 항목 이어서 처리
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  // 새 버전이 올라오면 처리 중인 것이 없을 때 자동으로 새로 고침
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloading && !active.size) { reloading = true; location.reload(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {}); });
}
