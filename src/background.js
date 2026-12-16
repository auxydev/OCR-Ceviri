import { BUNDLED_TESS, NON_LATIN, langByCode, DEFAULTS, migrate } from "./langs.js";

const RESTRICTED = /^(chrome|edge|about|chrome-extension|devtools|view-source):|^https:\/\/chrome\.google\.com\/webstore|^https:\/\/chromewebstore\.google\.com/;

// ---------- Kurulum ----------

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(null);
  const patch = migrate(stored);
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (stored[k] === undefined && patch[k] === undefined) patch[k] = v;
  }
  if (stored.activeMode !== undefined) await chrome.storage.local.remove("activeMode");
  await chrome.storage.local.set(patch);

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "translate-selection", title: "Seçili metni çevir", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "translate-image", title: "Bu görseldeki yazıyı çevir", contexts: ["image"] });
  });
});

async function getSettings() {
  const s = await chrome.storage.local.get(["sourceLang", "targetLang", "mode", "ocrEngine", "ocrSpaceKey"]);
  return { ...DEFAULTS, ...s };
}

// ---------- Sekmeye script yerleştirme ----------

async function ensureContent(tab) {
  if (!tab || tab.id == null) throw new Error("Etkin sekme bulunamadı.");
  if (!tab.url || RESTRICTED.test(tab.url)) {
    throw new Error("Tarayıcının kendi sayfalarında ve Web Mağazası'nda çalışamaz. Normal bir web sayfasında dene.");
  }
  try {
    const pong = await chrome.tabs.sendMessage(tab.id, { type: "ping" });
    if (pong && pong.ok) return;
  } catch (_) {
    /* script yok ya da eski sürümden kalma: yeniden yükle */
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content.js"] });
  } catch (err) {
    if (tab.url.startsWith("file:")) {
      throw new Error("Yerel dosyalarda çalışması için eklenti ayarlarından \"Dosya URL'lerine erişime izin ver\" seçeneğini aç.");
    }
    throw new Error("Bu sayfaya erişilemedi: " + err.message);
  }
}

async function startOnTab(tab, payload) {
  await ensureContent(tab);
  await chrome.tabs.sendMessage(tab.id, payload);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab = tab || (await activeTab());
  const mode = command === "start-word" ? "word" : undefined;
  startOnTab(tab, { type: "start", mode }).catch((err) => console.warn(err.message));
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === "translate-selection") {
      await startOnTab(tab, { type: "translate-selection", text: info.selectionText });
    } else if (info.menuItemId === "translate-image") {
      await startOnTab(tab, { type: "translate-image", srcUrl: info.srcUrl });
    }
  } catch (err) {
    console.warn(err.message);
  }
});

// ---------- Mesajlar ----------

const handlers = {
  async start(msg) {
    const tab = await activeTab();
    await startOnTab(tab, { type: "start", mode: msg.mode });
    return {};
  },

  async capture(msg, sender) {
    const windowId = sender.tab ? sender.tab.windowId : chrome.windows.WINDOW_ID_CURRENT;
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      return { dataUrl };
    } catch (err) {
      const m = String(err.message || err);
      if (/permission|activeTab|<all_urls>/i.test(m)) {
        throw new Error("Ekran görüntüsü izni sona erdi. Kısayola ya da eklenti simgesine tekrar bas.");
      }
      if (/MAX_CAPTURE|quota/i.test(m)) throw new Error("Çok hızlı ekran görüntüsü istendi, birazdan tekrar dene.");
      throw new Error("Ekran görüntüsü alınamadı: " + m);
    }
  },

  async translate(msg) {
    const s = await getSettings();
    return translate(msg.text, msg.from || s.sourceLang, msg.to || s.targetLang);
  },

  async translateMany(msg) {
    const s = await getSettings();
    const from = msg.from || s.sourceLang;
    const to = msg.to || s.targetLang;
    const results = await mapLimit(msg.texts, 3, (t) => translate(t, from, to));
    return { texts: results.map((r) => r.text), detected: results.find((r) => r.detected)?.detected || from };
  },

  async lookup(msg) {
    const s = await getSettings();
    return lookup(msg.word, msg.from || s.sourceLang, msg.to || s.targetLang);
  },

  async ocr(msg) {
    const s = await getSettings();
    const lang = msg.lang || s.sourceLang;
    if (s.ocrEngine === "ocrspace") return ocrSpace(msg.image, lang, s.ocrSpaceKey, msg.scale || 1);
    return ocrLocal(msg.image, lang, msg.scale || 1);
  },

  async historyAdd(msg) {
    const { history = [] } = await chrome.storage.local.get("history");
    const original = String(msg.original || "").trim();
    const translated = String(msg.translated || "").trim();
    if (!original || !translated || original === translated) return {};
    const next = history.filter((h) => h.original !== original);
    next.unshift({ original: original.slice(0, 600), translated: translated.slice(0, 600), from: msg.from, to: msg.to, time: Date.now() });
    await chrome.storage.local.set({ history: next.slice(0, 50) });
    return {};
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === "offscreen") return false;
  const fn = handlers[msg.type];
  if (!fn) return false;
  fn(msg, sender)
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

// ---------- Çeviri ----------

const cache = new Map();
function cacheGet(key) {
  if (!cache.has(key)) return null;
  const v = cache.get(key);
  cache.delete(key);
  cache.set(key, v);
  return v;
}
function cacheSet(key, v) {
  cache.set(key, v);
  if (cache.size > 300) cache.delete(cache.keys().next().value);
}

function gtCode(code) {
  return code || "auto";
}

// Uzun metni cümle/satır sınırlarından parçalar (GET URL sınırı için).
function chunkText(text, max = 1400) {
  if (text.length <= max) return [text];
  const parts = text.match(/[^.!?。！？\n]+[.!?。！？]*\s*|\n+/g) || [text];
  const chunks = [];
  let cur = "";
  for (const p of parts) {
    if ((cur + p).length > max && cur) {
      chunks.push(cur);
      cur = "";
    }
    if (p.length > max) {
      for (let i = 0; i < p.length; i += max) chunks.push(p.slice(i, i + max));
    } else {
      cur += p;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (_) {
    throw new Error("Çeviri servisine bağlanılamadı. İnternet bağlantını kontrol et.");
  }
  const body = await res.text();
  if (res.status === 429 || /google\.com\/sorry/.test(body)) {
    const e = new Error("Çeviri servisi çok fazla istek aldı. Bir dakika sonra tekrar dene.");
    e.rateLimited = true;
    throw e;
  }
  if (!res.ok) throw new Error("Çeviri servisi hata verdi (" + res.status + ").");
  try {
    return JSON.parse(body);
  } catch (_) {
    throw new Error("Çeviri servisinden beklenmeyen yanıt geldi.");
  }
}

async function gtxTranslate(text, from, to) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${gtCode(from)}&tl=${to}&dt=t&q=${encodeURIComponent(text)}`;
  const data = await fetchJson(url);
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error("Çeviri yapılamadı.");
  const out = data[0].filter((seg) => seg && typeof seg[0] === "string").map((seg) => seg[0]).join("");
  return { text: out, detected: typeof data[2] === "string" ? data[2] : from };
}

// Yedek uç nokta: ana servis sınırlama uygularsa devreye girer.
async function dictChromeTranslate(text, from, to) {
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${gtCode(from)}&tl=${to}&q=${encodeURIComponent(text)}`;
  const data = await fetchJson(url);
  let first = Array.isArray(data) ? data[0] : data;
  if (Array.isArray(first)) return { text: String(first[0] ?? ""), detected: first[1] || from };
  if (typeof first === "string") return { text: first, detected: from };
  if (data && data.sentences) {
    return { text: data.sentences.map((s) => s.trans || "").join(""), detected: data.src || from };
  }
  throw new Error("Çeviri yapılamadı.");
}

async function translateChunk(text, from, to) {
  try {
    return await gtxTranslate(text, from, to);
  } catch (err) {
    if (!err.rateLimited) throw err;
    return dictChromeTranslate(text, from, to);
  }
}

async function translate(text, from, to) {
  text = String(text || "").trim();
  if (!text) return { text: "", detected: from };
  const key = `${from}|${to}|${text}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const chunks = chunkText(text);
  const parts = [];
  for (const c of chunks) parts.push(await translateChunk(c, from, to));
  const result = { text: parts.map((p) => p.text).join(""), detected: parts[0].detected };
  cacheSet(key, result);
  return result;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------- Sözlük ----------

async function lookup(word, from, to) {
  word = String(word || "").trim();
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${gtCode(from)}&tl=${to}&hl=tr&dt=t&dt=bd&dt=md&dt=rm&q=${encodeURIComponent(word)}`;
  let data;
  try {
    data = await fetchJson(url);
  } catch (err) {
    if (!err.rateLimited) throw err;
    const t = await translate(word, from, to);
    return { word, translation: t.text, detected: t.detected, alternatives: [], definitions: [], phonetic: "" };
  }

  const translation = (data[0] || []).filter((s) => s && typeof s[0] === "string").map((s) => s[0]).join("");
  const translit = (data[0] || []).find((s) => s && s[0] == null && (s[2] || s[3]));
  const detected = typeof data[2] === "string" ? data[2] : from;

  const alternatives = [];
  if (Array.isArray(data[1])) {
    for (const group of data[1]) {
      if (!Array.isArray(group)) continue;
      const terms = Array.isArray(group[1]) ? group[1].slice(0, 6) : [];
      if (terms.length) alternatives.push({ pos: group[0] || "", terms });
    }
  }

  const definitions = [];
  if (Array.isArray(data[12])) {
    for (const group of data[12]) {
      if (!Array.isArray(group) || !Array.isArray(group[1])) continue;
      for (const d of group[1].slice(0, 2)) {
        if (d && d[0]) definitions.push({ pos: group[0] || "", text: d[0], example: d[2] || "" });
      }
      if (definitions.length >= 3) break;
    }
  }

  let phonetic = translit ? translit[3] || "" : "";
  if (detected === "en" && /^[a-z'-]+$/i.test(word)) {
    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
      if (res.ok) {
        const [entry] = await res.json();
        phonetic = entry.phonetic || (entry.phonetics || []).find((p) => p.text)?.text || phonetic;
        if (!definitions.length && entry.meanings) {
          for (const m of entry.meanings.slice(0, 2)) {
            const d = m.definitions && m.definitions[0];
            if (d) definitions.push({ pos: m.partOfSpeech, text: d.definition, example: d.example || "" });
          }
        }
      }
    } catch (_) {
      /* sözlük isteğe bağlı */
    }
  }

  return { word, translation, detected, alternatives, definitions, phonetic };
}

// ---------- OCR: cihaz içi (Tesseract, offscreen belge) ----------

let creatingOffscreen = null;

async function ensureOffscreen() {
  const url = chrome.runtime.getURL("src/offscreen.html");
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
  if (contexts.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({ url, reasons: ["WORKERS"], justification: "Metin tanıma (OCR) bir web worker içinde çalışır." })
      .finally(() => (creatingOffscreen = null));
  }
  await creatingOffscreen;
}

function tessLangs(code) {
  if (!code || code === "auto") return ["eng", "tur"];
  const l = langByCode(code);
  if (!l) return ["eng"];
  // Latin alfabeli dillerde İngilizce verisi rakam/işaret tanımayı iyileştirir.
  return NON_LATIN.has(code) || l.tess === "eng" ? [l.tess] : [l.tess, "eng"];
}

async function ocrLocal(image, lang, scale) {
  await ensureOffscreen();
  const langs = tessLangs(lang);
  const res = await chrome.runtime.sendMessage({ target: "offscreen", type: "ocr", image, langs, bundled: BUNDLED_TESS });
  if (!res) throw new Error("OCR motoru yanıt vermedi. Tekrar dene.");
  if (!res.ok) throw new Error(res.error || "OCR başarısız oldu.");
  const blocks = groupLines(res.blocks);
  const text = blocks.length ? blocks.map((b) => b.text).join("\n") : res.text;
  return { text, blocks: scaleBlocks(blocks, scale), engine: "local" };
}

function scaleBlocks(blocks, scale) {
  return (blocks || []).map((b) => ({
    text: b.text,
    confidence: b.confidence,
    lines: b.lines || 1,
    bbox: { x0: b.bbox.x0 / scale, y0: b.bbox.y0 / scale, x1: b.bbox.x1 / scale, y1: b.bbox.y1 / scale }
  }));
}

// ---------- OCR: OCR.space ----------

async function ocrSpace(image, lang, key, scale) {
  const l = lang && lang !== "auto" ? langByCode(lang) : null;
  const form = new FormData();
  form.append("apikey", key || "helloworld");
  form.append("base64Image", image);
  form.append("isOverlayRequired", "true");
  form.append("scale", "true");
  if (!l) {
    form.append("language", "auto");
    form.append("OCREngine", "2");
  } else {
    form.append("language", l.space);
    form.append("OCREngine", NON_LATIN.has(l.code) ? "1" : "2");
  }

  let res;
  try {
    res = await fetch("https://api.ocr.space/parse/image", { method: "POST", body: form });
  } catch (_) {
    throw new Error("OCR.space'e bağlanılamadı. Ayarlardan cihaz içi motora geçebilirsin.");
  }
  if (res.status === 403 || res.status === 429) {
    throw new Error("OCR.space istek sınırına ulaşıldı. Kendi ücretsiz anahtarını ayarlara gir ya da cihaz içi motora geç.");
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new Error("OCR.space'ten geçersiz yanıt geldi.");
  if (data.IsErroredOnProcessing) {
    const msg = [].concat(data.ErrorMessage || []).join(" ") || "bilinmeyen hata";
    throw new Error("OCR.space hatası: " + msg);
  }
  const result = data.ParsedResults && data.ParsedResults[0];
  if (!result) throw new Error("OCR.space metin döndürmedi.");

  const lines = (result.TextOverlay && result.TextOverlay.Lines) || [];
  const blocks = groupLines(
    lines.map((ln) => {
      const words = ln.Words || [];
      const x0 = Math.min(...words.map((w) => w.Left));
      const y0 = Math.min(...words.map((w) => w.Top));
      const x1 = Math.max(...words.map((w) => w.Left + w.Width));
      const y1 = Math.max(...words.map((w) => w.Top + w.Height));
      return { text: ln.LineText, bbox: { x0, y0, x1, y1 } };
    })
  );
  const text = blocks.length ? blocks.map((b) => b.text).join("\n") : result.ParsedText || "";
  return { text, blocks: scaleBlocks(blocks, scale), engine: "ocrspace" };
}

// Satırları yakınlığa göre paragraf bloklarına toplar (manga balonları gibi).
function groupLines(lines) {
  const blocks = [];
  for (const ln of lines) {
    if (!ln || !ln.bbox || !isFinite(ln.bbox.x0)) continue;
    const h = ln.bbox.y1 - ln.bbox.y0;
    const cx = (ln.bbox.x0 + ln.bbox.x1) / 2;
    const target = blocks.find((b) => {
      const gap = ln.bbox.y0 - b.last.y1;
      const overlapX = Math.min(b.last.x1, ln.bbox.x1) - Math.max(b.last.x0, ln.bbox.x0);
      const lastCx = (b.last.x0 + b.last.x1) / 2;
      const narrow = Math.min(b.last.x1 - b.last.x0, ln.bbox.x1 - ln.bbox.x0);
      const aligned = overlapX > narrow * 0.4 || Math.abs(cx - lastCx) < Math.max(h * 2, narrow * 0.5);
      return gap < h * 0.9 && gap > -h * 0.5 && aligned && Math.abs(h - b.lastH) < Math.max(b.lastH, h) * 0.6;
    });
    if (target) {
      target.text += " " + ln.text;
      target.lines += 1;
      target.bbox.x0 = Math.min(target.bbox.x0, ln.bbox.x0);
      target.bbox.y0 = Math.min(target.bbox.y0, ln.bbox.y0);
      target.bbox.x1 = Math.max(target.bbox.x1, ln.bbox.x1);
      target.bbox.y1 = Math.max(target.bbox.y1, ln.bbox.y1);
      target.last = { ...ln.bbox };
      target.lastH = h;
    } else {
      blocks.push({ text: ln.text, bbox: { ...ln.bbox }, lines: 1, last: { ...ln.bbox }, lastH: h });
    }
  }
  return blocks.map(({ text, bbox, lines }) => ({ text: text.replace(/(\w)- (\w)/g, "$1$2"), bbox, lines }));
}
