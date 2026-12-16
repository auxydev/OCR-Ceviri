import { LANGS, DEFAULTS, migrate } from "./langs.js";

const $ = (id) => document.getElementById(id);

const START_TEXT = {
  area: "Alan seç",
  word: "Kelime seç",
  image: "Görsel alanı seç",
  live: "Altyazıyı çevir"
};

const sourceSel = $("sourceLang");
const targetSel = $("targetLang");

function fillSelects() {
  const auto = new Option("Dili algıla", "auto");
  sourceSel.add(auto);
  for (const l of LANGS) {
    sourceSel.add(new Option(l.name, l.code));
    targetSel.add(new Option(l.name, l.code));
  }
}

async function load() {
  const stored = await chrome.storage.local.get(null);
  const patch = migrate(stored);
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
  return { ...DEFAULTS, ...stored, ...patch };
}

function setMode(mode) {
  const input = document.querySelector(`input[name="mode"][value="${mode}"]`) || document.querySelector('input[name="mode"]');
  input.checked = true;
  $("startText").textContent = START_TEXT[input.value];
}

function updateSwap() {
  const disabled = sourceSel.value === "auto";
  $("swap").disabled = disabled;
  $("swap").title = disabled ? "Kaynak dil otomatikken yer değiştirilemez" : "Dilleri değiştir";
  $("swap").style.opacity = disabled ? "0.35" : "";
}

function setEngine(engine) {
  const input = document.querySelector(`input[name="engine"][value="${engine}"]`);
  if (input) input.checked = true;
  $("keyField").hidden = engine !== "ocrspace";
}

function renderHistory(items) {
  const list = $("historyList");
  list.textContent = "";
  const recent = (items || []).slice(0, 20);
  for (const item of recent) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "history-item";
    btn.title = "Çeviriyi kopyala";
    const tr = document.createElement("span");
    tr.className = "tr";
    tr.textContent = item.translated;
    const orig = document.createElement("span");
    orig.className = "orig";
    orig.textContent = item.original;
    btn.append(tr, orig);
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(item.translated);
        btn.classList.add("copied");
        setTimeout(() => btn.classList.remove("copied"), 1200);
      } catch (_) {}
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
  $("historyEmpty").hidden = recent.length > 0;
  $("clearHistory").hidden = recent.length === 0;
}

async function showShortcut() {
  try {
    const cmds = await chrome.commands.getAll();
    const c = cmds.find((x) => x.name === "start-selection");
    $("startKey").textContent = c && c.shortcut ? c.shortcut : "";
  } catch (_) {}
}

function showError(msg) {
  const e = $("error");
  e.textContent = msg;
  e.hidden = !msg;
}

async function init() {
  fillSelects();
  const s = await load();
  sourceSel.value = s.sourceLang;
  targetSel.value = s.targetLang;
  if (!sourceSel.value) sourceSel.value = "auto";
  if (!targetSel.value) targetSel.value = "tr";
  setMode(s.mode);
  setEngine(s.ocrEngine);
  $("ocrKey").value = s.ocrSpaceKey || "";
  renderHistory(s.history);
  updateSwap();
  showShortcut();
  $("version").textContent = chrome.runtime.getManifest().version;

  sourceSel.addEventListener("change", () => {
    chrome.storage.local.set({ sourceLang: sourceSel.value });
    updateSwap();
  });
  targetSel.addEventListener("change", () => chrome.storage.local.set({ targetLang: targetSel.value }));

  $("swap").addEventListener("click", () => {
    if (sourceSel.value === "auto") return;
    const a = sourceSel.value;
    sourceSel.value = targetSel.value;
    targetSel.value = a;
    chrome.storage.local.set({ sourceLang: sourceSel.value, targetLang: targetSel.value });
  });

  document.querySelectorAll('input[name="mode"]').forEach((input) =>
    input.addEventListener("change", () => {
      setMode(input.value);
      chrome.storage.local.set({ mode: input.value });
    })
  );

  document.querySelectorAll('input[name="engine"]').forEach((input) =>
    input.addEventListener("change", () => {
      setEngine(input.value);
      chrome.storage.local.set({ ocrEngine: input.value });
    })
  );

  $("ocrKey").addEventListener("input", () => chrome.storage.local.set({ ocrSpaceKey: $("ocrKey").value.trim() }));

  $("start").addEventListener("click", async () => {
    showError("");
    $("start").disabled = true;
    try {
      const mode = document.querySelector('input[name="mode"]:checked').value;
      const res = await chrome.runtime.sendMessage({ type: "start", mode });
      if (res && res.ok) window.close();
      else showError((res && res.error) || "Başlatılamadı.");
    } catch (err) {
      showError(err.message);
    } finally {
      $("start").disabled = false;
    }
  });

  $("clearHistory").addEventListener("click", async () => {
    await chrome.storage.local.set({ history: [] });
    renderHistory([]);
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.history) renderHistory(changes.history.newValue);
  });

  $("openSettings").addEventListener("click", () => {
    $("main").hidden = true;
    $("settings").hidden = false;
    $("closeSettings").focus();
  });
  $("closeSettings").addEventListener("click", () => {
    $("settings").hidden = true;
    $("main").hidden = false;
    $("openSettings").focus();
  });
  $("shortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

  // 1-4 tuşlarıyla mod seçimi, Enter ile başlat
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input[type=text], select")) return;
    const idx = ["1", "2", "3", "4"].indexOf(e.key);
    if (idx >= 0 && !$("main").hidden) {
      const input = document.querySelectorAll('input[name="mode"]')[idx];
      input.checked = true;
      input.dispatchEvent(new Event("change"));
    }
  });
}

init();
