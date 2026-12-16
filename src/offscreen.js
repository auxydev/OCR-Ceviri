// Tesseract.js'i bir web worker içinde çalıştırır. Servis çalışanı worker açamadığı için bu belge gerekli.

const BASE = chrome.runtime.getURL("");
let worker = null;
let workerLangs = "";
let idleTimer = null;
let queue = Promise.resolve();

// Paketteki dil verisini Tesseract'ın IndexedDB önbelleğine (idb-keyval) bir kez yazar;
// böylece Türkçe ve İngilizce internet olmadan yüklenir. Diğer diller CDN'den iner ve aynı yere önbelleklenir.
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("keyval-store");
    req.onupgradeneeded = () => req.result.createObjectStore("keyval");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbRequest(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("keyval", mode);
    const req = fn(tx.objectStore("keyval"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}

const seeded = new Set();
async function seedBundled(langs, bundled) {
  const todo = langs.filter((l) => bundled.includes(l) && !seeded.has(l));
  if (!todo.length) return;
  const db = await idb();
  try {
    for (const code of todo) {
      const key = `./${code}.traineddata`;
      const has = await idbRequest(db, "readonly", (st) => st.getKey(key));
      if (has === undefined) {
        const res = await fetch(`${BASE}vendor/lang/${code}.traineddata.gz`);
        const data = new Uint8Array(await res.arrayBuffer()); // gzip'li hâli de okunur
        await idbRequest(db, "readwrite", (st) => st.put(data, key));
      }
      seeded.add(code);
    }
  } finally {
    db.close();
  }
}

function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(message)), ms)))]).finally(() =>
    clearTimeout(t)
  );
}

async function resetWorker() {
  const w = worker;
  worker = null;
  workerLangs = "";
  if (w) await w.terminate().catch(() => {});
}

async function getWorker(langs, bundled) {
  const key = langs.join("+");
  if (worker && workerLangs === key) return worker;
  await seedBundled(langs, bundled);
  await resetWorker();
  worker = await withTimeout(
    Tesseract.createWorker(langs, 1, {
      workerPath: `${BASE}vendor/tesseract/worker.min.js`,
      corePath: `${BASE}vendor/tesseract/tesseract-core-simd-lstm.wasm.js`,
      workerBlobURL: false,
      errorHandler: (e) => console.warn("tesseract", e)
    }),
    90000,
    "Network error: dil verisi yüklenemedi"
  );
  workerLangs = key;
  return worker;
}

function scheduleIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    await resetWorker();
  }, 3 * 60 * 1000);
}

// Sık görülen OCR karışıklıkları: tek başına "|" çoğu zaman büyük "I" harfidir.
function fixGlyphs(t) {
  return t.replace(/(^|\s)\|(?=\s|$|['’])/g, "$1I");
}

// Aynı satırda büyük boşlukla ayrılmış kelimeler (yan yana iki balon) ayrı parçalara bölünür.
function splitLine(line) {
  const words = (line.words || []).filter((w) => w.text && w.text.trim());
  if (!words.length) {
    const t = fixGlyphs(line.text.trim());
    return t ? [{ text: t, bbox: line.bbox, confidence: line.confidence }] : [];
  }
  const h = line.bbox.y1 - line.bbox.y0;
  const segs = [];
  let cur = null;
  for (const w of words) {
    const text = w.text.trim() === "|" ? "I" : w.text.trim();
    if (cur && w.bbox.x0 - cur.bbox.x1 <= h * 1.3) {
      cur.words.push(text);
      cur.bbox.x1 = Math.max(cur.bbox.x1, w.bbox.x1);
      cur.bbox.y0 = Math.min(cur.bbox.y0, w.bbox.y0);
      cur.bbox.y1 = Math.max(cur.bbox.y1, w.bbox.y1);
    } else {
      cur = { words: [text], bbox: { ...w.bbox } };
      segs.push(cur);
    }
  }
  return segs.map((sg) => ({ text: fixGlyphs(sg.words.join(" ")), bbox: sg.bbox, confidence: line.confidence }));
}

async function recognize({ image, langs, bundled }) {
  clearTimeout(idleTimer);
  try {
    const w = await getWorker(langs, bundled);
    const { data } = await withTimeout(w.recognize(image, {}, { text: true, blocks: true }), 45000, "Okuma çok uzun sürdü, daha küçük bir alan seç.");
    // Satırları döndür; balonlara/paragraflara gruplama arka planda yapılır.
    // (Tesseract yan yana duran konuşma balonlarını tek paragrafta birleştirebiliyor.)
    const lines = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          if (line.confidence <= 30) continue;
          for (const seg of splitLine(line)) lines.push(seg);
        }
      }
    }
    const text = lines.length ? lines.map((l) => l.text).join("\n") : fixGlyphs((data.text || "").trim());
    const blocks = lines;
    return { ok: true, text, blocks };
  } catch (err) {
    await resetWorker();
    throw err;
  } finally {
    scheduleIdle();
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "ocr") return false;
  // İşleri sıraya koy: aynı worker'da eşzamanlı yeniden başlatma olmasın.
  queue = queue
    .then(() => recognize(msg))
    .then(sendResponse)
    .catch((err) => {
      const m = String((err && err.message) || err);
      const friendly = /Network error|Failed to fetch/i.test(m)
        ? "Bu dilin OCR verisi indirilemedi. İnternet bağlantını kontrol et."
        : "OCR hatası: " + m;
      sendResponse({ ok: false, error: friendly });
    });
  return true;
});
