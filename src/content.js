(() => {
  // Eklenti yeniden yüklendiğinde eski kopya sayfada "yetim" kalır: onu kaldırıp yerine geç.
  const previous = window.__ocrCeviri;
  if (previous) {
    let alive = false;
    try {
      alive = previous.alive();
    } catch (_) {}
    if (alive) return;
    try {
      previous.destroy();
    } catch (_) {}
  }

  const MODES = {
    area: { name: "Alan", hint: "Çevirmek istediğin alanı sürükle ya da bir paragrafa tıkla" },
    word: { name: "Sözlük", hint: "Bir kelimeye tıkla ya da sürükleyerek seç" },
    image: { name: "Görsel", hint: "Yazılı görsel alanını sürükle; çeviri yazının üstüne basılır" },
    live: { name: "Altyazı", hint: "Altyazının çıktığı alanı sürükle" }
  };

  const ICONS = {
    copy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"/></svg>',
    check: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3 3 7-7"/></svg>',
    close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    eye: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>',
    chevron: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>'
  };

  const langNames = new Intl.DisplayNames(["tr"], { type: "language" });
  function langName(code) {
    if (!code || code === "auto") return "Otomatik";
    try {
      const n = langNames.of(code);
      return n.charAt(0).toLocaleUpperCase("tr") + n.slice(1);
    } catch (_) {
      return code;
    }
  }
  function pairLabel(from, to) {
    return `${langName(from)} → ${langName(to)}`;
  }

  // ---------- Altyapı ----------

  let host = null;
  let root = null;
  let selecting = null; // etkin seçim oturumu
  let live = null; // etkin canlı altyazı oturumu
  const cleanups = new Set();

  const cssText = fetch(chrome.runtime.getURL("src/overlay.css")).then((r) => r.text());

  (function registerFonts() {
    const base = chrome.runtime.getURL("fonts/");
    const faces = [
      ["atkinson-next-latin.woff2", "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],
      ["atkinson-next-latin-ext.woff2", "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF"]
    ];
    try {
      for (const [file, range] of faces) {
        const face = new FontFace("OCRC Atkinson", `url("${base}${file}") format("woff2")`, { weight: "200 800", unicodeRange: range });
        document.fonts.add(face);
        cleanups.add(() => document.fonts.delete(face));
      }
    } catch (_) {
      /* yazı tipi yüklenemezse sistem yazı tipi kullanılır */
    }
  })();

  async function ensureRoot() {
    if (host && host.isConnected) return root;
    host = document.createElement("ocr-ceviri-root");
    host.style.cssText = "all: initial; position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; display: block;";
    root = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(await cssText);
    root.adoptedStyleSheets = [sheet];
    document.documentElement.appendChild(host);
    return root;
  }

  function el(tag, cls, html) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) return reject(new Error("Eklentiyle bağlantı koptu. Sayfayı yenileyip tekrar dene."));
          if (!res) return reject(new Error("Eklentiden yanıt gelmedi."));
          if (!res.ok) return reject(new Error(res.error || "Bilinmeyen hata."));
          resolve(res);
        });
      } catch (_) {
        reject(new Error("Eklenti güncellendi. Sayfayı yenileyip tekrar dene."));
      }
    });
  }

  function getSettings() {
    return chrome.storage.local.get(["sourceLang", "targetLang", "mode", "ocrEngine"]).then((s) => ({
      sourceLang: s.sourceLang || "auto",
      targetLang: s.targetLang || "tr",
      mode: s.mode || "area",
      ocrEngine: s.ocrEngine || "local"
    }));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  function viewportToDoc(r) {
    return { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.w, h: r.h };
  }

  function wordCount(text) {
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: "word" });
      let n = 0;
      for (const s of seg.segment(text)) if (s.isWordLike) n++;
      return n;
    } catch (_) {
      return text.split(/\s+/).filter(Boolean).length;
    }
  }

  function trimWord(text) {
    return text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  }

  function isSingleWord(text) {
    const t = trimWord(text);
    return t.length > 0 && t.length <= 40 && wordCount(t) === 1;
  }

  function saveHistory(original, translated, from, to) {
    send({ type: "historyAdd", original, translated, from, to }).catch(() => {});
  }

  // ---------- Mesajlar ----------

  function onMessage(msg, _sender, sendResponse) {
    if (!msg) return false;
    if (msg.type === "ping") {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "start") start(msg.mode);
    else if (msg.type === "translate-selection") translateSelection(msg.text);
    else if (msg.type === "translate-image") translateImage(msg.srcUrl);
    sendResponse({ ok: true });
    return false;
  }
  chrome.runtime.onMessage.addListener(onMessage);
  cleanups.add(() => {
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch (_) {}
  });

  function onKeyDown(e) {
    if (e.key !== "Escape") return;
    if (selecting) {
      e.preventDefault();
      e.stopPropagation();
      selecting.cancel();
    } else if (root && root.querySelector(".card, .inplace-group, .paint-group")) {
      root.querySelectorAll(".card, .inplace-group, .paint-group, .group-bar").forEach((n) => n.remove());
    }
  }
  window.addEventListener("keydown", onKeyDown, true);
  cleanups.add(() => window.removeEventListener("keydown", onKeyDown, true));

  // ---------- Başlatma ----------

  async function start(forcedMode) {
    const settings = await getSettings();
    const mode = forcedMode || settings.mode;
    if (selecting) selecting.cancel();

    if (mode === "live") {
      if (findCaptionNodes().length || document.querySelector(".ytp-caption-window-container, .player-timedtext")) {
        startLive({ kind: "captions" }, settings);
        return;
      }
    }

    const rect = await selectRegion(mode);
    if (!rect) return;
    if (mode === "live") startLive({ kind: "region", rect }, settings);
    else process(rect, mode, settings);
  }

  // ---------- Alan seçimi ----------

  async function selectRegion(mode) {
    const r = await ensureRoot();
    return new Promise((resolve) => {
      const layer = el("div", "sel-layer");
      const box = el("div", "sel-box");
      const size = el("div", "sel-size");
      box.appendChild(size);
      const hint = el(
        "div",
        "sel-hint",
        `<span class="mode">${esc(MODES[mode].name)}</span><span>${esc(MODES[mode].hint)}</span><span class="key">Esc</span>`
      );
      layer.append(box, hint);
      r.appendChild(layer);

      let sx = 0;
      let sy = 0;
      let dragging = false;
      let rect = null;

      const finish = (result) => {
        layer.remove();
        selecting = null;
        resolve(result);
      };

      selecting = { cancel: () => finish(null) };

      layer.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        layer.setPointerCapture(e.pointerId);
        sx = e.clientX;
        sy = e.clientY;
        dragging = true;
        rect = null;
      });

      layer.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const x = Math.min(sx, e.clientX);
        const y = Math.min(sy, e.clientY);
        const w = Math.abs(e.clientX - sx);
        const h = Math.abs(e.clientY - sy);
        if (w < 4 && h < 4) return;
        rect = { x, y, w, h };
        layer.classList.add("dragging");
        Object.assign(box.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
        size.textContent = `${Math.round(w)} × ${Math.round(h)}`;
      });

      layer.addEventListener("pointerup", (e) => {
        if (!dragging) return;
        dragging = false;
        if (rect && rect.w >= 8 && rect.h >= 8) return finish(rect);
        layer.classList.remove("dragging");
        // Tıklama: altındaki paragraf ya da kelime
        if (mode !== "image" && mode !== "live") {
          const picked = pickAtPoint(e.clientX, e.clientY, mode, layer);
          if (picked) finish(picked);
        }
      });

      layer.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        finish(null);
      });
    });
  }

  function caretAt(x, y, layer) {
    layer.style.pointerEvents = "none";
    if (host) host.style.pointerEvents = "none";
    let range = null;
    try {
      if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos && pos.offsetNode) {
          range = document.createRange();
          range.setStart(pos.offsetNode, pos.offset);
        }
      } else if (document.caretRangeFromPoint) {
        range = document.caretRangeFromPoint(x, y);
      }
    } finally {
      layer.style.pointerEvents = "";
      if (host) host.style.pointerEvents = "";
    }
    return range;
  }

  function pickAtPoint(x, y, mode, layer) {
    const range = caretAt(x, y, layer);
    const node = range && range.startContainer;
    if (!node || node.nodeType !== Node.TEXT_NODE || !node.nodeValue.trim()) return null;

    if (mode === "word") {
      const text = node.nodeValue;
      const offset = range.startOffset;
      try {
        const seg = new Intl.Segmenter(undefined, { granularity: "word" });
        for (const s of seg.segment(text)) {
          if (s.isWordLike && offset >= s.index && offset <= s.index + s.segment.length) {
            const wr = document.createRange();
            wr.setStart(node, s.index);
            wr.setEnd(node, s.index + s.segment.length);
            const b = wr.getBoundingClientRect();
            return { x: b.left, y: b.top, w: Math.max(b.width, 1), h: Math.max(b.height, 1), word: s.segment, anchor: b };
          }
        }
      } catch (_) {}
      return null;
    }

    const block = blockParent(node.parentElement);
    if (!block) return null;
    const b = block.getBoundingClientRect();
    const vx = Math.max(0, b.left);
    const vy = Math.max(0, b.top);
    return { x: vx, y: vy, w: Math.min(innerWidth, b.right) - vx, h: Math.min(innerHeight, b.bottom) - vy };
  }

  // ---------- İşleme ----------

  async function process(rect, mode, settings) {
    await ensureRoot();
    const { sourceLang: from, targetLang: to } = settings;
    const docRect = viewportToDoc(rect);
    let loader = null;

    try {
      // Tıklanan kelime: doğrudan sözlük
      if (rect.word) {
        loader = showLoader(docRect, "Aranıyor");
        const res = await send({ type: "lookup", word: rect.word, from, to });
        loader.remove();
        showDictionary(res, docRect, from, to);
        saveHistory(res.word, res.translation, res.detected, to);
        return;
      }

      if (mode !== "image") {
        const blocks = domBlocks(rect);
        const joined = blocks.map((b) => b.text).join(" ");
        if (blocks.length && joined.trim()) {
          loader = showLoader(docRect, mode === "word" ? "Aranıyor" : "Çevriliyor");
          if (mode === "word" || isSingleWord(joined)) {
            const word = mode === "word" && !isSingleWord(joined) ? joined.trim() : trimWord(joined);
            const res = isSingleWord(word) ? await send({ type: "lookup", word, from, to }) : await sentenceAsDict(word, from, to);
            loader.remove();
            showDictionary(res, docRect, from, to);
            saveHistory(res.word, res.translation, res.detected, to);
          } else {
            const res = await send({ type: "translateMany", texts: blocks.map((b) => b.text), from, to });
            loader.remove();
            showInPlace(blocks, res.texts, docRect, res.detected, to);
            saveHistory(joined, res.texts.join(" "), res.detected, to);
          }
          return;
        }
      }

      // Sayfada seçilebilir yazı yok: ekran görüntüsünden oku
      loader = showLoader(docRect, "Okunuyor");
      const shot = await captureRegion(rect, settings.ocrEngine);
      const ocr = await send({ type: "ocr", image: shot.dataUrl, scale: shot.scale, lang: from });
      const text = (ocr.text || "").replace(/[ \t]+/g, " ").trim();
      if (!text) {
        throw new Error(
          from === "auto"
            ? "Bu alanda okunabilir yazı bulunamadı. Alanı genişletmeyi ya da kaynak dili seçmeyi dene."
            : "Bu alanda okunabilir yazı bulunamadı. Alanı biraz genişletip tekrar dene."
        );
      }
      setLoaderText(loader, "Çevriliyor");

      if (mode === "word" || (mode !== "image" && isSingleWord(text))) {
        const word = isSingleWord(text) ? trimWord(text) : text;
        const res = isSingleWord(word) ? await send({ type: "lookup", word, from, to }) : await sentenceAsDict(word, from, to);
        loader.remove();
        showDictionary(res, docRect, from, to);
        saveHistory(res.word, res.translation, res.detected, to);
        return;
      }

      if (mode === "image") {
        const blocks = ocr.blocks && ocr.blocks.length ? ocr.blocks : [{ text, bbox: { x0: 0, y0: 0, x1: rect.w, y1: rect.h } }];
        const res = await send({ type: "translateMany", texts: blocks.map((b) => b.text), from, to });
        loader.remove();
        paintBlocks(blocks, res.texts, shot, docRect, res.detected, to);
        saveHistory(blocks.map((b) => b.text).join(" "), res.texts.join(" "), res.detected, to);
        return;
      }

      const res = await send({ type: "translate", text, from, to });
      loader.remove();
      showCard({ translation: res.text, original: text, from: res.detected, to }, docRect);
      saveHistory(text, res.text, res.detected, to);
    } catch (err) {
      if (loader) loader.remove();
      showError(err.message, docRect);
    }
  }

  async function sentenceAsDict(text, from, to) {
    const res = await send({ type: "translate", text, from, to });
    return { word: text, translation: res.text, detected: res.detected, alternatives: [], definitions: [], phonetic: "" };
  }

  // ---------- Sayfadaki metni bulma ----------

  const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "PRE", "BLOCKQUOTE", "TD", "TH", "DT", "DD", "FIGCAPTION", "CAPTION", "LABEL", "BUTTON", "SUMMARY", "LEGEND"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "SVG", "TEMPLATE", "OCR-CEVIRI-ROOT"]);

  function blockParent(node) {
    let cur = node;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (BLOCK_TAGS.has(cur.tagName)) return cur;
      const d = getComputedStyle(cur).display;
      if (d !== "inline" && d !== "contents" && !d.startsWith("inline") && d !== "ruby") return cur;
      cur = cur.parentElement;
    }
    return cur;
  }

  function intersects(a, r) {
    return a.width > 0 && a.height > 0 && a.left < r.x + r.w && a.right > r.x && a.top < r.y + r.h && a.bottom > r.y;
  }

  function domBlocks(rect) {
    const groups = new Map();
    const visibleCache = new Map();
    const isVisible = (elm) => {
      if (visibleCache.has(elm)) return visibleCache.get(elm);
      const cs = getComputedStyle(elm);
      const v = cs.visibility !== "hidden" && cs.opacity !== "0" && cs.display !== "none";
      visibleCache.set(elm, v);
      return v;
    };

    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if (SKIP_TAGS.has(n.tagName) || n.getAttribute("aria-hidden") === "true") return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_SKIP;
        }
        return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });

    const range = document.createRange();
    let node;
    let count = 0;
    while ((node = walker.nextNode())) {
      if (++count > 20000) break;
      const parent = node.parentElement;
      if (!parent) continue;
      const pr = parent.getBoundingClientRect();
      if (!intersects(pr, rect) && getComputedStyle(parent).overflow !== "visible") continue;
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects());
      if (!rects.some((r) => intersects(r, rect))) continue;
      if (!isVisible(parent)) continue;

      const block = blockParent(parent);
      let g = groups.get(block);
      if (!g) {
        g = { element: block, parts: [], left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        groups.set(block, g);
      }
      g.parts.push(node.nodeValue);
      for (const r of rects) {
        if (r.width === 0 || r.height === 0) continue;
        g.left = Math.min(g.left, r.left);
        g.top = Math.min(g.top, r.top);
        g.right = Math.max(g.right, r.right);
        g.bottom = Math.max(g.bottom, r.bottom);
      }
    }

    return Array.from(groups.values())
      .map((g) => ({
        text: g.parts.join("").replace(/\s+/g, " ").trim(),
        element: g.element,
        rect: { x: g.left, y: g.top, w: g.right - g.left, h: g.bottom - g.top }
      }))
      .filter((b) => b.text && /[\p{L}]/u.test(b.text) && b.rect.w > 0);
  }

  // ---------- Ekran görüntüsü ----------

  async function captureRegion(rect, engine) {
    // Kendi katmanımız görüntüye girmesin
    if (host) host.style.visibility = "hidden";
    await nextFrame();
    await nextFrame();
    await sleep(40);
    let res;
    try {
      res = await send({ type: "capture" });
    } finally {
      if (host) host.style.visibility = "";
    }
    const img = await loadImage(res.dataUrl);
    const ratio = img.naturalWidth / window.innerWidth;

    const sx = Math.max(0, Math.round(rect.x * ratio));
    const sy = Math.max(0, Math.round(rect.y * ratio));
    const sw = Math.min(img.naturalWidth - sx, Math.round(rect.w * ratio));
    const sh = Math.min(img.naturalHeight - sy, Math.round(rect.h * ratio));
    if (sw < 4 || sh < 4) throw new Error("Seçilen alan görünür sayfanın dışında kalıyor.");

    // Küçük yazılar için büyüt: OCR yaklaşık 2x çözünürlükte daha iyi okur.
    const maxSide = engine === "ocrspace" ? 2400 : 3600;
    let up = Math.max(1, Math.min(3, 2 / ratio));
    up = Math.min(up, maxSide / Math.max(sw, sh));
    up = Math.max(up, 0.5);

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw * up));
    canvas.height = Math.max(1, Math.round(sh * up));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

    let dataUrl;
    if (engine === "ocrspace") {
      // Ücretsiz katman 1 MB ile sınırlı
      let q = 0.9;
      dataUrl = canvas.toDataURL("image/jpeg", q);
      while (dataUrl.length * 0.75 > 950000 && q > 0.4) {
        q -= 0.15;
        dataUrl = canvas.toDataURL("image/jpeg", q);
      }
    } else {
      dataUrl = canvas.toDataURL("image/png");
    }
    return { dataUrl, scale: ratio * up, canvas, ctx };
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Ekran görüntüsü işlenemedi."));
      img.src = src;
    });
  }

  // ---------- Bekleme ve hata ----------

  function showLoader(docRect, text) {
    const loader = el("div", "loader", `<span class="loader-bar"></span><span class="loader-text">${esc(text)}</span>`);
    const top = docRect.y + docRect.h + 8;
    const fitsBelow = top + 40 < window.scrollY + window.innerHeight;
    loader.style.left = Math.max(window.scrollX + 8, docRect.x) + "px";
    loader.style.top = (fitsBelow ? top : Math.max(window.scrollY + 8, docRect.y - 44)) + "px";
    const pulse = el("div", "region-pulse");
    Object.assign(pulse.style, { left: docRect.x + "px", top: docRect.y + "px", width: docRect.w + "px", height: docRect.h + "px" });
    root.append(pulse, loader);
    const origRemove = loader.remove.bind(loader);
    loader.remove = () => {
      pulse.remove();
      origRemove();
    };
    return loader;
  }

  function setLoaderText(loader, text) {
    const t = loader.querySelector(".loader-text");
    if (t) t.textContent = text;
  }

  function showError(message, docRect) {
    const card = el("div", "card error");
    card.setAttribute("role", "alert");
    card.innerHTML = `
      <div class="card-head"><span class="pair">Çevrilemedi</span>
        <button class="icon-btn" data-act="close" title="Kapat" aria-label="Kapat">${ICONS.close}</button></div>
      <div class="card-body"><p class="translation">${esc(message)}</p></div>`;
    placeCard(card, docRect);
    wireCard(card);
    setTimeout(() => card.isConnected && card.remove(), 9000);
  }

  function toast(message, ms = 3200) {
    ensureRoot().then((r) => {
      r.querySelectorAll(".toast").forEach((t) => t.remove());
      const t = el("div", "toast");
      t.setAttribute("role", "status");
      t.textContent = message;
      r.appendChild(t);
      setTimeout(() => t.remove(), ms);
    });
  }

  // ---------- Kartlar ----------

  function placeCard(card, docRect) {
    card.style.visibility = "hidden";
    root.appendChild(card);
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const vx0 = window.scrollX + 12;
    const vy0 = window.scrollY + 12;
    const vx1 = window.scrollX + window.innerWidth - 12;
    const vy1 = window.scrollY + window.innerHeight - 12;

    let left = Math.min(Math.max(docRect.x, vx0), vx1 - cw);
    let top = docRect.y + docRect.h + 8;
    if (top + ch > vy1) {
      const above = docRect.y - ch - 8;
      top = above >= vy0 ? above : Math.max(vy0, vy1 - ch);
    }
    card.style.left = Math.max(vx0, left) + "px";
    card.style.top = top + "px";
    card.style.visibility = "";
  }

  function wireCard(card, copyText) {
    card.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === "close") card.remove();
      else if (act === "copy") copy(copyText, btn);
      else if (act === "toggle-original") btn.closest(".original").classList.toggle("open");
    });
    makeDraggable(card, card.querySelector(".card-head"));
  }

  function copy(text, btn) {
    navigator.clipboard.writeText(text).then(
      () => {
        const prev = btn.innerHTML;
        btn.innerHTML = ICONS.check;
        btn.classList.add("done");
        btn.title = "Kopyalandı";
        setTimeout(() => {
          btn.innerHTML = prev;
          btn.classList.remove("done");
          btn.title = "Kopyala";
        }, 1400);
      },
      () => toast("Kopyalanamadı: tarayıcı panoya erişime izin vermedi.")
    );
  }

  function makeDraggable(node, handle) {
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const left = node.offsetLeft;
      const top = node.offsetTop;
      const move = (ev) => {
        node.style.left = left + ev.clientX - startX + "px";
        node.style.top = top + ev.clientY - startY + "px";
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
  }

  function showCard({ translation, original, from, to }, docRect) {
    const card = el("div", "card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Çeviri");
    card.innerHTML = `
      <div class="card-head">
        <span class="pair">${esc(pairLabel(from, to))}</span>
        <button class="icon-btn" data-act="copy" title="Kopyala" aria-label="Çeviriyi kopyala">${ICONS.copy}</button>
        <button class="icon-btn" data-act="close" title="Kapat" aria-label="Kapat">${ICONS.close}</button>
      </div>
      <div class="card-body">
        <p class="translation">${esc(translation)}</p>
        ${
          original && original.trim() !== translation.trim()
            ? `<div class="original"><button class="text-btn" data-act="toggle-original">${ICONS.chevron}Orijinal metin</button><p class="original-text">${esc(original)}</p></div>`
            : ""
        }
      </div>`;
    placeCard(card, docRect);
    wireCard(card, translation);
    return card;
  }

  function showDictionary(res, docRect, from, to) {
    const card = el("div", "card dict");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Sözlük");
    const alts = (res.alternatives || [])
      .map((a) => `<dt>${esc(a.pos || "diğer")}</dt><dd>${esc(a.terms.join(", "))}</dd>`)
      .join("");
    const defs = (res.definitions || [])
      .map((d) => `<li>${esc(d.text)}${d.example ? `<em>“${esc(d.example)}”</em>` : ""}</li>`)
      .join("");
    card.innerHTML = `
      <div class="card-head">
        <span class="pair">${esc(pairLabel(res.detected || from, to))}</span>
        <button class="icon-btn" data-act="copy" title="Kopyala" aria-label="Çeviriyi kopyala">${ICONS.copy}</button>
        <button class="icon-btn" data-act="close" title="Kapat" aria-label="Kapat">${ICONS.close}</button>
      </div>
      <div class="card-body">
        <div class="word-row"><p class="word">${esc(res.word)}</p>${res.phonetic ? `<span class="phonetic">${esc(res.phonetic)}</span>` : ""}</div>
        <p class="translation"><span class="marked">${esc(res.translation)}</span></p>
        ${alts ? `<dl>${alts}</dl>` : ""}
        ${defs ? `<ul class="defs">${defs}</ul>` : ""}
      </div>`;
    placeCard(card, docRect);
    wireCard(card, res.translation);
    return card;
  }

  // ---------- Yerinde çeviri (sayfa metni) ----------

  function effectiveBackground(elm) {
    let cur = elm;
    while (cur && cur.nodeType === 1) {
      const bg = getComputedStyle(cur).backgroundColor;
      const m = bg.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        if (parts.length < 4 || parts[3] > 0.85) return bg;
      }
      cur = cur.parentElement;
    }
    return "rgb(255, 255, 255)";
  }

  function fitText(node, minScale = 0.72) {
    const base = parseFloat(getComputedStyle(node).fontSize) || 16;
    let size = base;
    const limit = base * minScale;
    while (node.scrollHeight > node.clientHeight + 1 && size > limit) {
      size -= 0.5;
      node.style.fontSize = size + "px";
    }
    if (node.scrollHeight > node.clientHeight + 1) {
      // Hâlâ sığmıyorsa aşağı doğru uzat
      node.style.height = "auto";
      node.style.minHeight = node.dataset.h + "px";
    }
  }

  function showInPlace(blocks, translations, docRect, from, to) {
    const group = el("div", "inplace-group");
    root.appendChild(group);

    blocks.forEach((b, i) => {
      const t = translations[i] || b.text;
      const cs = getComputedStyle(b.element);
      const node = el("div", "inplace");
      node.textContent = t;
      const bg = effectiveBackground(b.element);
      const pad = 1;
      Object.assign(node.style, {
        left: b.rect.x + window.scrollX - pad + "px",
        top: b.rect.y + window.scrollY + "px",
        width: b.rect.w + pad * 2 + "px",
        height: Math.max(b.rect.h, 12) + "px",
        background: bg,
        color: cs.color,
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        fontStyle: cs.fontStyle,
        lineHeight: cs.lineHeight,
        letterSpacing: cs.letterSpacing,
        textAlign: cs.textAlign,
        textTransform: cs.textTransform
      });
      node.style.setProperty("--inplace-bg", bg);
      node.dataset.h = Math.max(b.rect.h, 12);
      node.title = b.text.length > 400 ? b.text.slice(0, 400) + "…" : b.text;
      group.appendChild(node);
      fitText(node);
    });

    const all = translations.join("\n\n");
    const bar = groupBar(pairLabel(from, to), docRect, group, all);
    return { group, bar };
  }

  function groupBar(label, docRect, group, copyText) {
    const bar = el("div", "group-bar");
    bar.innerHTML = `
      <span class="pair">${esc(label)}</span>
      <button class="icon-btn" data-act="peek" aria-pressed="false" title="Orijinali göster" aria-label="Orijinali göster">${ICONS.eye}</button>
      <button class="icon-btn" data-act="copy" title="Kopyala" aria-label="Çeviriyi kopyala">${ICONS.copy}</button>
      <button class="icon-btn" data-act="close" title="Kapat" aria-label="Çeviriyi kaldır">${ICONS.close}</button>`;
    root.appendChild(bar);
    const bw = bar.offsetWidth;
    let top = docRect.y - bar.offsetHeight - 6;
    if (top < window.scrollY + 4) top = docRect.y + docRect.h + 6;
    bar.style.top = top + "px";
    bar.style.left = Math.max(window.scrollX + 8, docRect.x + docRect.w - bw) + "px";

    bar.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      e.stopPropagation();
      if (btn.dataset.act === "close") {
        group.remove();
        bar.remove();
      } else if (btn.dataset.act === "copy") {
        copy(copyText, btn);
      } else if (btn.dataset.act === "peek") {
        const on = group.classList.toggle("peek");
        btn.setAttribute("aria-pressed", String(on));
        btn.title = on ? "Çeviriyi göster" : "Orijinali göster";
      }
    });
    return bar;
  }

  // ---------- Görsel üzerine boyama ----------

  function sampleColors(shot, bbox) {
    const { ctx, canvas, scale } = shot;
    const pad = 3;
    const x0 = Math.max(0, Math.floor(bbox.x0 * scale) - pad);
    const y0 = Math.max(0, Math.floor(bbox.y0 * scale) - pad);
    const x1 = Math.min(canvas.width, Math.ceil(bbox.x1 * scale) + pad);
    const y1 = Math.min(canvas.height, Math.ceil(bbox.y1 * scale) + pad);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 2 || h < 2) return { bg: "rgb(255,255,255)", fg: "rgb(20,20,20)" };
    const data = ctx.getImageData(x0, y0, w, h).data;

    // Kenar çizgisindeki piksellerin en sık rengi: arka plan
    const counts = new Map();
    const at = (x, y) => {
      const i = (y * w + x) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const vote = (c) => {
      const key = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
      const v = counts.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      v.n++;
      v.r += c[0];
      v.g += c[1];
      v.b += c[2];
      counts.set(key, v);
    };
    for (let x = 0; x < w; x += 1) {
      vote(at(x, 0));
      vote(at(x, h - 1));
    }
    for (let y = 0; y < h; y += 1) {
      vote(at(0, y));
      vote(at(w - 1, y));
    }
    let best = null;
    for (const v of counts.values()) if (!best || v.n > best.n) best = v;
    const bg = [best.r / best.n, best.g / best.n, best.b / best.n].map(Math.round);

    // İç bölgede arka plandan en uzak pikseller: yazı rengi (kenar yumuşatmasını dışarıda bırak)
    const dist = (c) => Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
    let maxD = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) maxD = Math.max(maxD, dist(at(x, y)));
    let fr = 0, fg = 0, fb = 0, fn = 0;
    if (maxD > 120) {
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
          const c = at(x, y);
          if (dist(c) >= maxD * 0.8) {
            fr += c[0];
            fg += c[1];
            fb += c[2];
            fn++;
          }
        }
      }
    }
    const lum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
    let fgc = lum > 0.55 ? [20, 20, 24] : [250, 250, 250];
    if (fn > 10) fgc = [fr / fn, fg / fn, fb / fn].map(Math.round);
    return { bg: `rgb(${bg.join(",")})`, fg: `rgb(${fgc.join(",")})` };
  }

  function fitPaint(node, maxFont) {
    const overflow = () => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1;
    const shrink = (floor) => {
      while (overflow() && size > floor) {
        size -= 0.5;
        node.style.fontSize = size + "px";
      }
    };
    let size = Math.min(maxFont, 40);
    node.style.fontSize = size + "px";
    shrink(Math.max(10, maxFont * 0.7));
    if (overflow()) {
      // Çeviri uzunsa kutuyu iki yana biraz aç (balonun içinde kalacak kadar)
      const w = node.offsetWidth;
      const extra = Math.round(w * 0.3);
      node.style.width = w + extra + "px";
      node.style.left = parseFloat(node.style.left) - extra / 2 + "px";
      shrink(9);
    }
    if (overflow()) node.style.height = "auto";
  }

  function paintBlocks(blocks, translations, shot, docRect, from, to) {
    const group = el("div", "paint-group");
    root.appendChild(group);
    blocks.forEach((b, i) => {
      const { bg, fg } = sampleColors(shot, b.bbox);
      const pad = 4;
      const w = b.bbox.x1 - b.bbox.x0 + pad * 2;
      const h = b.bbox.y1 - b.bbox.y0 + pad * 2;
      const node = el("div", "paint");
      node.textContent = translations[i] || b.text;
      Object.assign(node.style, {
        left: docRect.x + b.bbox.x0 - pad + "px",
        top: docRect.y + b.bbox.y0 - pad + "px",
        width: Math.max(w, 24) + "px",
        height: Math.max(h, 16) + "px",
        background: bg,
        color: fg
      });
      node.title = b.text;
      group.appendChild(node);
      // Orijinal satır yüksekliğinden başlangıç puntosu
      const lines = b.lines || Math.max(1, Math.round((h - pad * 2) / 28));
      fitPaint(node, Math.max(12, ((h - pad * 2) / lines) * 0.82));
    });
    groupBar(pairLabel(from, to), docRect, group, translations.join("\n\n"));
  }

  // ---------- Sağ tık: seçili metin ----------

  async function translateSelection(text) {
    await ensureRoot();
    const settings = await getSettings();
    const sel = window.getSelection();
    let rect = null;
    if (sel && sel.rangeCount) {
      const b = sel.getRangeAt(0).getBoundingClientRect();
      if (b.width || b.height) rect = { x: b.left, y: b.top, w: b.width, h: b.height };
    }
    if (!rect) rect = { x: window.innerWidth / 2 - 150, y: 80, w: 300, h: 1 };
    const full = (sel && sel.toString().trim()) || text || "";
    if (!full) return;
    const docRect = viewportToDoc(rect);
    const loader = showLoader(docRect, "Çevriliyor");
    try {
      const { sourceLang: from, targetLang: to } = settings;
      if (isSingleWord(full)) {
        const res = await send({ type: "lookup", word: trimWord(full), from, to });
        loader.remove();
        showDictionary(res, docRect, from, to);
        saveHistory(res.word, res.translation, res.detected, to);
      } else {
        const res = await send({ type: "translate", text: full, from, to });
        loader.remove();
        showCard({ translation: res.text, original: full, from: res.detected, to }, docRect);
        saveHistory(full, res.text, res.detected, to);
      }
    } catch (err) {
      loader.remove();
      showError(err.message, docRect);
    }
  }

  // ---------- Sağ tık: görsel ----------

  async function translateImage(srcUrl) {
    const img = Array.from(document.images).find((i) => i.currentSrc === srcUrl || i.src === srcUrl);
    if (!img) {
      toast("Görsel sayfada bulunamadı. Görsel modunda alanı elle seç.");
      return;
    }
    img.scrollIntoView({ block: "nearest", inline: "nearest" });
    await sleep(120);
    const b = img.getBoundingClientRect();
    const x = Math.max(0, b.left);
    const y = Math.max(0, b.top);
    const rect = { x, y, w: Math.min(window.innerWidth, b.right) - x, h: Math.min(window.innerHeight, b.bottom) - y };
    if (rect.w < 8 || rect.h < 8) {
      toast("Görsel ekranda görünmüyor.");
      return;
    }
    process(rect, "image", await getSettings());
  }

  // ---------- Canlı altyazı ----------

  const CAPTION_SELECTORS = [
    ".ytp-caption-segment",
    ".player-timedtext-text-container",
    ".vjs-text-track-cue",
    ".shaka-text-container",
    ".atvwebplayersdk-captions-text",
    "[data-testid='cueBoxRowTextCue']",
    ".dss-subtitle-renderer-cue",
    ".ud-captions-cue, [class*='captions-display--captions-cue-text']",
    "[class*='caption-cue']",
    "[class*='subtitle-cue']"
  ];

  function findCaptionNodes() {
    const out = [];
    for (const sel of CAPTION_SELECTORS) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      nodes.forEach((n) => {
        if (!out.some((o) => o.contains(n) || n.contains(o))) out.push(n);
      });
      if (out.length) break;
    }
    return out;
  }

  function captionText() {
    return findCaptionNodes()
      .map((n) => (n.innerText || n.textContent || "").trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function startLive(source, settings) {
    stopLive();
    await ensureRoot();
    const { sourceLang: from, targetLang: to } = settings;
    const bar = el("div", "live");
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Canlı altyazı çevirisi");
    bar.innerHTML = `
      <div class="live-head">
        <span class="live-dot"></span>
        <span class="pair">${esc(pairLabel(from, to))}</span>
        <button class="live-btn" data-act="pause">Duraklat</button>
        <button class="live-btn" data-act="stop">Kapat</button>
      </div>
      <div class="live-body" aria-live="polite">
        <p class="live-orig"></p>
        <p class="live-text waiting">${source.kind === "captions" ? "Altyazı bekleniyor. Videoda altyazıların açık olduğundan emin ol." : "Alan okunuyor…"}</p>
      </div>`;
    root.appendChild(bar);
    makeDraggable(bar, bar.querySelector(".live-head"));

    let regionMark = null;
    if (source.kind === "region") {
      const r = source.rect;
      // Çubuk okunan alanla çakışmasın
      if (r.y + r.h > window.innerHeight - 150) bar.classList.add("top");
      regionMark = el("div", "live-region");
      const d = viewportToDoc(r);
      Object.assign(regionMark.style, { left: d.x + "px", top: d.y + "px", width: d.w + "px", height: d.h + "px" });
      root.appendChild(regionMark);
    }

    const origEl = bar.querySelector(".live-orig");
    const pairEl = bar.querySelector(".pair");
    const textEl = bar.querySelector(".live-text");
    const session = { stopped: false, paused: false, timer: null };
    live = session;

    let shown = "";
    let candidate = "";
    let lastTranslateAt = 0;
    let seq = 0;
    let failures = 0;

    async function translateNow(text) {
      const my = ++seq;
      lastTranslateAt = Date.now();
      shown = text;
      try {
        const res = await send({ type: "translate", text, from, to });
        if (my !== seq || session.stopped) return;
        if (res.detected && from === "auto") pairEl.textContent = pairLabel(res.detected, to);
        origEl.textContent = text;
        textEl.textContent = res.text;
        textEl.classList.remove("waiting");
        failures = 0;
      } catch (err) {
        if (++failures >= 3) {
          textEl.textContent = err.message;
          textEl.classList.add("waiting");
        }
      }
    }

    async function readRegion() {
      const r = source.rect;
      const dom = domBlocks(r).map((b) => b.text).join(" ").trim();
      if (dom) return dom;
      if (regionMark) regionMark.style.visibility = "hidden";
      const overlapsBar = (() => {
        const b = bar.getBoundingClientRect();
        return b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y;
      })();
      if (overlapsBar) bar.style.visibility = "hidden";
      try {
        const shot = await captureRegionLive(r, settings.ocrEngine);
        const ocr = await send({ type: "ocr", image: shot.dataUrl, scale: shot.scale, lang: from });
        return (ocr.text || "").replace(/\s+/g, " ").trim();
      } finally {
        if (regionMark) regionMark.style.visibility = "";
        bar.style.visibility = "";
      }
    }

    const interval = source.kind === "captions" ? 350 : 1400;

    async function tick() {
      if (session.stopped) return;
      if (!session.paused && !document.hidden) {
        try {
          const text = source.kind === "captions" ? captionText() : await readRegion();
          if (text && text !== shown) {
            // Kelime kelime akan altyazılarda metin oturana kadar bekle
            const stable = text === candidate;
            candidate = text;
            if (stable || Date.now() - lastTranslateAt > 1800 || source.kind === "region") await translateNow(text);
          }
        } catch (err) {
          textEl.textContent = err.message;
          textEl.classList.add("waiting");
          if (/izni sona erdi|bağlantı koptu|güncellendi/.test(err.message)) {
            session.stopped = true;
            return;
          }
        }
      }
      if (!session.stopped) session.timer = setTimeout(tick, interval);
    }

    bar.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      if (btn.dataset.act === "stop") stopLive();
      else if (btn.dataset.act === "pause") {
        session.paused = !session.paused;
        bar.classList.toggle("paused", session.paused);
        btn.textContent = session.paused ? "Sürdür" : "Duraklat";
      }
    });

    session.stop = () => {
      session.stopped = true;
      clearTimeout(session.timer);
      bar.remove();
      if (regionMark) regionMark.remove();
    };
    tick();
  }

  // Canlı modda katmanı gizlemeden yakala (titreme olmasın)
  async function captureRegionLive(rect, engine) {
    const res = await send({ type: "capture" });
    const img = await loadImage(res.dataUrl);
    const ratio = img.naturalWidth / window.innerWidth;
    const sx = Math.round(rect.x * ratio);
    const sy = Math.round(rect.y * ratio);
    const sw = Math.round(rect.w * ratio);
    const sh = Math.round(rect.h * ratio);
    const up = Math.max(1, Math.min(2.5, 2 / ratio));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sw * up);
    canvas.height = Math.round(sh * up);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const dataUrl = engine === "ocrspace" ? canvas.toDataURL("image/jpeg", 0.85) : canvas.toDataURL("image/png");
    return { dataUrl, scale: ratio * up };
  }

  function stopLive() {
    if (live && live.stop) live.stop();
    live = null;
  }

  // ---------- Temizlik ----------

  function destroy() {
    if (selecting) selecting.cancel();
    stopLive();
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch (_) {}
    });
    cleanups.clear();
    if (host) host.remove();
    document.querySelectorAll("ocr-ceviri-root").forEach((n) => n.remove());
  }

  window.__ocrCeviri = {
    alive() {
      return !!(chrome.runtime && chrome.runtime.id);
    },
    destroy
  };
})();
