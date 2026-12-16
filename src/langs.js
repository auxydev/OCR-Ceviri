// Desteklenen diller. `tess`: Tesseract veri adı, `space`: OCR.space dil kodu.
// Tesseract verisi pakette olmayan diller ilk kullanımda indirilir ve tarayıcıda saklanır.
export const LANGS = [
  { code: "tr", name: "Türkçe", tess: "tur", space: "tur" },
  { code: "en", name: "İngilizce", tess: "eng", space: "eng" },
  { code: "de", name: "Almanca", tess: "deu", space: "ger" },
  { code: "fr", name: "Fransızca", tess: "fra", space: "fre" },
  { code: "es", name: "İspanyolca", tess: "spa", space: "spa" },
  { code: "it", name: "İtalyanca", tess: "ita", space: "ita" },
  { code: "pt", name: "Portekizce", tess: "por", space: "por" },
  { code: "nl", name: "Felemenkçe", tess: "nld", space: "dut" },
  { code: "pl", name: "Lehçe", tess: "pol", space: "pol" },
  { code: "ru", name: "Rusça", tess: "rus", space: "rus" },
  { code: "uk", name: "Ukraynaca", tess: "ukr", space: "ukr" },
  { code: "ar", name: "Arapça", tess: "ara", space: "ara" },
  { code: "fa", name: "Farsça", tess: "fas", space: "per" },
  { code: "hi", name: "Hintçe", tess: "hin", space: "hin" },
  { code: "ja", name: "Japonca", tess: "jpn", space: "jpn" },
  { code: "ko", name: "Korece", tess: "kor", space: "kor" },
  { code: "zh-CN", name: "Çince (basit)", tess: "chi_sim", space: "chs" },
  { code: "zh-TW", name: "Çince (geleneksel)", tess: "chi_tra", space: "cht" }
];

export const BUNDLED_TESS = ["eng", "tur"];

// Latin alfabesi dışındakiler: OCR.space'te motor 1 gerekir.
export const NON_LATIN = new Set(["ru", "uk", "ar", "fa", "hi", "ja", "ko", "zh-CN", "zh-TW"]);

export function langByCode(code) {
  return LANGS.find((l) => l.code === code) || null;
}

export const DEFAULTS = {
  sourceLang: "auto",
  targetLang: "tr",
  mode: "area",
  ocrEngine: "local",
  ocrSpaceKey: "",
  history: []
};

// v1 ayarlarını yeni adlara taşır.
export function migrate(stored) {
  const out = {};
  const modeMap = { auto: "area", dictionary: "word", inpainting: "image", live: "live" };
  if (!stored.mode && stored.activeMode) out.mode = modeMap[stored.activeMode] || "area";
  for (const key of ["sourceLang", "targetLang"]) {
    if (stored[key] === "zh") out[key] = "zh-CN";
  }
  return out;
}
