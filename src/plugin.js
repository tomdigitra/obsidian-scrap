// 옵시디언 플러그인: 휴대폰 "옵시디언 스크랩" 앱이 보관함에 넣은 링크를 가져와 정리하고 볼트에 저장
import { Plugin, PluginSettingTab, Setting, Notice, normalizePath, requestUrl, Platform } from "obsidian";
import { analyze, buildNote, safeFileName, isShortLink } from "./clip.js";

const DEFAULTS = {
  inboxUrl: "https://obsidian-scrap-vfm3.vercel.app/api/inbox",
  resolverUrl: "https://obsidian-scrap-vfm3.vercel.app/api/resolve",
  token: "",
  apiKey: "",
  model: "claude-opus-5-5",
  summaryLanguage: "한국어",
  tags: "clippings",
  includeOriginal: true,
  cleanOriginal: true,
  otherFolder: "00 Inbox",
  articleFolders: ["61 News Scrap/0 ITAD 및 환경", "61 News Scrap/1 정치 경제 사회", "61 News Scrap/2 과학 기술", "61 News Scrap/3 건강", "61 News Scrap/8 스포츠 예능", "61 News Scrap/9 기타"],
  youtubeFolders: ["45 Youtube Clipping/0 How to", "45 Youtube Clipping/1 Need to Study", "45 Youtube Clipping/2 Fun and Joy", "45 Youtube Clipping/3 Useful Info"],
  intervalSec: 60,
};
const MAX_TRIES = 5;
const isRetryable = e => /connection|network|fetch|timed? ?out|aborted|overloaded|rate.?limit/i.test(`${e?.name} ${e?.message}`) || e?.status === 429 || e?.status >= 500;

export default class ScrapInboxPlugin extends Plugin {
  busy = false;

  async onload() {
    this.settings = { ...DEFAULTS, ...(await this.loadData()) };
    this.addSettingTab(new ScrapSettingTab(this.app, this));
    this.addCommand({ id: "check-now", name: "보관함 지금 확인", callback: () => this.check(true) });
    this.addRibbonIcon("inbox", "스크랩 보관함 확인", () => this.check(true));
    this.status = this.addStatusBarItem();
    this.app.workspace.onLayoutReady(() => { this.schedule(); setTimeout(() => this.check(), 3000); });
    // 모바일에서 앱으로 돌아오면 바로 확인
    this.registerDomEvent(document, "visibilitychange", () => { if (!document.hidden) this.check(); });
  }

  onunload() { if (this.timer) window.clearInterval(this.timer); }

  schedule() {
    if (this.timer) window.clearInterval(this.timer);
    const sec = Math.max(20, Number(this.settings.intervalSec) || 60);
    this.timer = window.setInterval(() => this.check(), sec * 1000);
    this.registerInterval(this.timer);
  }

  async saveSettings() { await this.saveData(this.settings); this.schedule(); }

  // 이 기기의 이름 (기기마다 다르게, 동기화되지 않는 저장소에)
  get deviceName() {
    const saved = window.localStorage.getItem("scrap-inbox-device");
    if (saved) return saved;
    return Platform.isDesktopApp ? "PC" : Platform.isIosApp ? "아이패드·아이폰" : Platform.isAndroidApp ? "안드로이드" : "옵시디언";
  }

  async inbox(action, body = {}) {
    const r = await requestUrl({
      url: this.settings.inboxUrl, method: "POST", throw: false,
      contentType: "application/json",
      body: JSON.stringify({ t: this.settings.token, action, ...body }),
    });
    const j = r.json;
    if (r.status >= 400 || !j) throw new Error(`보관함 연결 오류 (${r.status})`);
    if (j.error) throw new Error(j.error);
    return j;
  }

  setStatus(t) { this.status?.setText(t); }

  async check(manual = false) {
    const s = this.settings;
    if (this.busy) { if (manual) new Notice("이미 보관함을 처리하는 중입니다."); return; }
    if (!s.token || !s.apiKey) { if (manual) new Notice("스크랩 보관함: 설정에서 보관함 코드와 Claude API 키를 넣어 주세요."); return; }
    this.busy = true;
    let saved = 0;
    try {
      for (let round = 0; round < 10; round++) {
        const { items } = await this.inbox("claim", { device: this.deviceName, count: 3 });
        if (!items?.length) break;
        for (const it of items) {
          this.setStatus(`스크랩 정리 중: ${it.title || it.url}`.slice(0, 60));
          if (await this.process(it)) saved++;
        }
      }
      if (manual && !saved) new Notice("스크랩 보관함이 비어 있습니다.");
    } catch (e) {
      if (manual) new Notice(`스크랩 보관함: ${e.message}`);
      console.warn("[scrap-inbox]", e);
    } finally {
      this.busy = false;
      this.setStatus("");
    }
  }

  async process(it) {
    const s = { ...this.settings };
    try {
      const p = await analyze(it.url, s, it.shared || it.title || "");
      const failed = p.kind !== "youtube" && !p.original && (!!p.fetchError || isShortLink(p.url));
      if (failed) p.folder = s.otherFolder;
      const note = buildNote(p, s);
      const path = await this.write(p.folder, p.title, note);
      await this.inbox("done", { id: it.id, path, title: p.title, device: this.deviceName, warn: failed ? "본문을 읽지 못해 링크와 요약만 저장" : p.fetchError || "" });
      new Notice(`스크랩 저장: ${path}`);
      return true;
    } catch (e) {
      const msg = e?.message || String(e);
      console.warn("[scrap-inbox] 처리 실패", it.url, e);
      if (isRetryable(e) && (it.tries || 0) < MAX_TRIES) await this.inbox("requeue", { item: it, error: msg }).catch(() => {});
      else {
        await this.inbox("done", { id: it.id, title: it.title, device: this.deviceName, error: msg }).catch(() => {});
        new Notice(`스크랩 실패: ${it.url}\n${msg}`);
      }
      return false;
    }
  }

  async write(folder, title, note) {
    const vault = this.app.vault;
    const dir = normalizePath(folder || this.settings.otherFolder || "/");
    // 폴더가 없으면 만듦
    let cur = "";
    for (const seg of dir.split("/").filter(Boolean)) {
      cur = cur ? `${cur}/${seg}` : seg;
      if (!vault.getAbstractFileByPath(cur)) await vault.createFolder(cur).catch(() => {});
    }
    const base = safeFileName(title);
    let path = normalizePath(`${dir}/${base}.md`);
    for (let n = 2; vault.getAbstractFileByPath(path); n++) path = normalizePath(`${dir}/${base} (${n}).md`);
    await vault.create(path, note);
    return path;
  }
}

class ScrapSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl } = this;
    const p = this.plugin, s = p.settings;
    containerEl.empty();
    containerEl.createEl("h2", { text: "스크랩 보관함" });
    containerEl.createEl("p", { text: "휴대폰 '옵시디언 스크랩' 앱이 보관함에 넣은 링크를 가져와 Claude로 정리하고 이 볼트에 저장합니다. 옵시디언이 켜진 기기 중 하나가 처리합니다." });

    const text = (name, desc, key, opts = {}) => new Setting(containerEl).setName(name).setDesc(desc).addText(t => {
      t.setValue(String(s[key] ?? "")).onChange(async v => { s[key] = opts.number ? Number(v) || DEFAULTS[key] : v.trim(); await p.saveSettings(); });
      if (opts.password) t.inputEl.type = "password";
      t.inputEl.style.width = "100%";
    });
    const area = (name, desc, key) => new Setting(containerEl).setName(name).setDesc(desc).addTextArea(t => {
      t.setValue(s[key].join("\n")).onChange(async v => { s[key] = v.split("\n").map(x => x.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean); await p.saveSettings(); });
      t.inputEl.rows = 6; t.inputEl.style.width = "100%";
    });
    const toggle = (name, desc, key) => new Setting(containerEl).setName(name).setDesc(desc).addToggle(t => t.setValue(!!s[key]).onChange(async v => { s[key] = v; await p.saveSettings(); }));

    text("보관함 코드", "휴대폰 앱 설정에 보이는 보관함 코드를 그대로 붙여 넣으세요.", "token", { password: true });
    text("Claude API 키", "sk-ant-… (볼트 설정과 함께 Obsidian Sync로 다른 기기에도 동기화됩니다)", "apiKey", { password: true });
    new Setting(containerEl).setName("이 기기 이름").setDesc("휴대폰 앱에 '어느 기기에서 저장했는지' 표시할 이름 (이 기기에만 저장)").addText(t => t.setValue(p.deviceName).onChange(v => window.localStorage.setItem("scrap-inbox-device", v.trim())));
    text("확인 간격(초)", "보관함을 몇 초마다 확인할지 (최소 20)", "intervalSec", { number: true });
    text("모델", "", "model");
    text("태그 (쉼표로 구분)", "", "tags");
    text("기타 페이지 폴더", "기사가 아니거나 내용을 못 읽은 페이지", "otherFolder");
    area("뉴스·기사 폴더", "한 줄에 하나, AI가 이 중에서 고름", "articleFolders");
    area("유튜브 폴더", "한 줄에 하나", "youtubeFolders");
    toggle("원문도 함께 저장", "", "includeOriginal");
    toggle("원문은 광고·메뉴를 빼고 본문만", "", "cleanOriginal");
    text("보관함 주소", "", "inboxUrl");
    text("본문 읽기 도우미 주소", "", "resolverUrl");
    new Setting(containerEl).setName("지금 확인").addButton(b => b.setButtonText("보관함 확인").setCta().onClick(() => p.check(true)));
  }
}
