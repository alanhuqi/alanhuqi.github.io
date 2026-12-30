#!/usr/bin/env node
/**
 * Regenerate crawlable per-work pages and X share cards from works.js.
 *
 *   npm install
 *   node scripts/build-shares.js          # write pages, share cards, and cache-bust URLs
 *   node scripts/build-shares.js --pages  # rewrite pages and cache-bust URLs; leave img/og bytes alone
 *   node scripts/build-shares.js --check  # fail if pages, cards, or cache-bust URLs are stale
 *
 * Each page's meta line includes a view-count slot. viewcount.js fills it
 * from the canonical share URL. Regenerating pages keeps that markup.
 *
 * Each page is static HTML. Open Graph and Twitter Card tags are in the
 * initial document so X can preview the work without running the gallery.
 * Share URLs look like https://alanhuqi.github.io/w/001/
 *
 * og:image, og:image:secure_url, and twitter:image point at a 1200×630 card
 * (about 1.91:1). The card fits the whole primary portrait inside that frame
 * and fills the leftover space with a blurred enlargement of the same
 * picture, so X's wide card does not crop the artwork. The work page and the
 * gallery still show the files under img/.
 *
 * An unchanged card stays at img/og/wNNN.jpg. When the rendered bytes differ,
 * the card is written to img/og/wNNN-<8 hex sha256>.jpg and the previous file
 * for that work is removed. The new filename is the URL X will fetch; a query
 * string on the old name is not used.
 *
 * index.html and every share page get ?v=<12 hex sha256> on the static assets
 * they load (style.css, and works.js / viewcount.js / app.js where referenced).
 * Re-running this script after one of those files changes refreshes the URLs.
 *
 * SITE_ORIGIN must match the constant in app.js.
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SITE_ORIGIN = "https://alanhuqi.github.io";
const OUT_DIR = path.join(ROOT, "w");
const CARD_DIR = path.join(ROOT, "img", "og");
const CHECK = process.argv.includes("--check");
const PAGES_ONLY = process.argv.includes("--pages");

// X's summary_large_image card is about 1.91:1 (1200×630). Clients that
// paint it nearer 2:1 trim roughly 15px from the top and bottom, so the
// portrait is inset by padY and the blur fills that margin.
const CARD = {
  width: 1200,
  height: 630,
  padX: 36,
  padY: 22,
  washAlpha: 0.16,
  washRgb: [28, 42, 51],
  brightness: 0.86,
  saturation: 0.75,
  quality: 88,
  blurW: 96,
  blurH: 50,
  blurSigma: 3,
};
const CARD_MAX_BYTES = 5 * 1024 * 1024;
const CARD_HASH_LEN = 8;
const ASSET_HASH_LEN = 12;
const BUST_ASSETS = ["style.css", "works.js", "viewcount.js", "app.js"];

const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect x='4' y='4' width='56' height='56' fill='none' stroke='%232a4a52' stroke-width='2'/%3E%3Ctext x='32' y='44' text-anchor='middle' font-size='32' font-family='serif' fill='%232a4a52'%3E兰%3C/text%3E%3C/svg%3E";

function loadWorks() {
  const source = fs.readFileSync(path.join(ROOT, "works.js"), "utf8");
  if (!/window\.WORKS\s*=/.test(source)) {
    throw new Error("works.js must assign window.WORKS (do not switch it to const WORKS)");
  }
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "works.js" });
  const works = sandbox.window.WORKS;
  if (!Array.isArray(works) || works.length === 0) {
    throw new Error("window.WORKS is empty");
  }
  return works;
}

function assertGalleryWired() {
  const appJs = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const originLine = `const SITE_ORIGIN = "${SITE_ORIGIN}";`;
  if (!appJs.includes(originLine)) {
    throw new Error(`app.js must contain ${originLine}`);
  }
  if (!appJs.includes("const ok = await copyText(workShareUrl(lbWork))")) {
    throw new Error("gallery copy-link must copy workShareUrl");
  }
  if (!appJs.includes("lbShare.href = xIntentUrl(w)")) {
    throw new Error("gallery share control must point at xIntentUrl");
  }
  if (!indexHtml.includes('id="lb-share"')) {
    throw new Error('index.html is missing the share control (id="lb-share")');
  }
  const worksSrc = scriptTagIndex(indexHtml, "works.js");
  const viewSrc = scriptTagIndex(indexHtml, "viewcount.js");
  const appSrc = scriptTagIndex(indexHtml, "app.js");
  if (worksSrc < 0 || viewSrc < 0 || appSrc < 0 || !(worksSrc < viewSrc && viewSrc < appSrc)) {
    throw new Error("index.html must load works.js, then viewcount.js, then app.js");
  }
  if (!/href="style\.css(?:\?v=[a-f0-9]+)?"/.test(indexHtml)) {
    throw new Error("index.html must link style.css");
  }
  if (!appJs.includes("LanyingViews.show(countEl, workShareUrl(w))")) {
    throw new Error("lightbox must count workShareUrl through LanyingViews.show");
  }
  const counter = fs.readFileSync(path.join(ROOT, "viewcount.js"), "utf8");
  if (!counter.includes("https://events.vercount.one/api/v2/log")) {
    throw new Error("viewcount.js must post to the Vercount v2 log API");
  }
  if (!counter.includes("vercount_uv_")) {
    throw new Error("viewcount.js must use the Vercount UV cookie name");
  }
  if (!counter.includes("page_pv")) {
    throw new Error("viewcount.js must display page_pv");
  }
  if (counter.includes("events.vercount.one/js") && counter.includes("createElement(\"script\")")) {
    throw new Error("viewcount.js must not load the official drop-in script");
  }
}

function pad(n) {
  return String(n).padStart(3, "0");
}

function scriptTagIndex(html, file) {
  const re = new RegExp(
    `<script src="(?:\\./)?${file.replace(/\./g, "\\.")}(?:\\?v=[a-f0-9]+)?"></script>`
  );
  const match = re.exec(html);
  return match ? match.index : -1;
}

function legacyCardName(n) {
  return `w${pad(n)}.jpg`;
}

function hashedCardName(n, buf) {
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, CARD_HASH_LEN);
  return `w${pad(n)}-${hash}.jpg`;
}

function cardNamesOnDisk(n) {
  if (!fs.existsSync(CARD_DIR)) return [];
  const slug = `w${pad(n)}`;
  const hashed = new RegExp(`^${slug}-[a-f0-9]{${CARD_HASH_LEN}}\\.jpg$`);
  return fs.readdirSync(CARD_DIR)
    .filter((name) => name === `${slug}.jpg` || hashed.test(name))
    .sort();
}

function shareCardRel(n) {
  const names = cardNamesOnDisk(n);
  if (names.length !== 1) {
    throw new Error(
      `work ${n} needs exactly one share card in img/og/ (${legacyCardName(n)} or ${legacyCardName(n).replace(".jpg", "-<hash>.jpg")}), found ${names.length}`
    );
  }
  const name = names[0];
  if (name !== legacyCardName(n)) {
    const hash = fileSha256(path.join(CARD_DIR, name)).slice(0, CARD_HASH_LEN);
    if (name !== `w${pad(n)}-${hash}.jpg`) {
      throw new Error(`img/og/${name} is not named for its contents`);
    }
  }
  return `img/og/${name}`;
}

const assetVersionCache = new Map();

function assetVersion(rel) {
  if (!assetVersionCache.has(rel)) {
    const digest = crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(ROOT, rel)))
      .digest("hex")
      .slice(0, ASSET_HASH_LEN);
    assetVersionCache.set(rel, digest);
  }
  return assetVersionCache.get(rel);
}

function bustHtmlAssets(html) {
  let out = html;
  for (const rel of BUST_ASSETS) {
    const re = new RegExp(
      `((?:src|href)=["'])((?:\\.\\.\\/)+|\\.\\/)?${rel.replace(/\./g, "\\.")}(?:\\?v=[a-f0-9]+)?(["'])`,
      "g"
    );
    out = out.replace(re, (_, attr, prefix, quote) => {
      return `${attr}${prefix || ""}${rel}?v=${assetVersion(rel)}${quote}`;
    });
  }
  return out;
}

function cardStamp() {
  return [
    "v1",
    `${CARD.width}x${CARD.height}`,
    `pad${CARD.padX}x${CARD.padY}`,
    `wash${CARD.washAlpha}`,
    `b${CARD.brightness}`,
    `s${CARD.saturation}`,
    `blur${CARD.blurW}x${CARD.blurH}s${CARD.blurSigma}`,
    `q${CARD.quality}`,
  ].join(" ");
}

function fileSha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function cardComment(rel, srcSha, cardSha) {
  return `share-card: ${rel} ${cardStamp()} src:${srcSha} card:${cardSha}`;
}

function loadSharp() {
  try {
    return require("sharp");
  } catch (err) {
    throw new Error("Building share cards needs sharp. From the repo root, run: npm install");
  }
}

function orientedSize(meta) {
  const orientation = meta.orientation || 1;
  const swap = orientation >= 5 && orientation <= 8;
  return {
    width: swap ? meta.height : meta.width,
    height: swap ? meta.width : meta.height,
  };
}

function containBox(srcW, srcH) {
  const maxW = CARD.width - CARD.padX * 2;
  const maxH = CARD.height - CARD.padY * 2;
  if (!(srcW > 0) || !(srcH > 0)) throw new Error("image has no pixels");
  const scale = Math.min(maxW / srcW, maxH / srcH);
  const dw = Math.max(1, Math.floor(srcW * scale));
  const dh = Math.max(1, Math.floor(srcH * scale));
  const left = Math.floor((CARD.width - dw) / 2);
  const top = Math.floor((CARD.height - dh) / 2);
  return { dw, dh, left, top };
}

async function renderShareCard(sharp, srcPath) {
  const meta = await sharp(srcPath).metadata();
  const { width: srcW, height: srcH } = orientedSize(meta);
  const { dw, dh, left, top } = containBox(srcW, srcH);
  if (Math.abs(dw * srcH - dh * srcW) > srcW + srcH) {
    throw new Error(`share card changed the aspect of ${srcPath}`);
  }
  // A 2:1 center crop of this 1.91:1 card hides about 15px top and bottom.
  const cropY = Math.floor((CARD.height - Math.round(CARD.width / 2)) / 2);
  if (top < cropY || top + dh > CARD.height - cropY) {
    throw new Error(`portrait in ${srcPath} would be clipped by a 2:1 card crop`);
  }

  const background = await sharp(srcPath)
    .rotate()
    .resize(CARD.width, CARD.height, { fit: "cover", position: "centre", kernel: "lanczos3" })
    .resize(CARD.blurW, CARD.blurH, { fit: "fill", kernel: "lanczos3" })
    .blur(CARD.blurSigma)
    .resize(CARD.width, CARD.height, { fit: "fill", kernel: "lanczos3" })
    .modulate({ brightness: CARD.brightness, saturation: CARD.saturation })
    .removeAlpha()
    .toBuffer();

  const [wr, wg, wb] = CARD.washRgb;
  const wash = await sharp({
    create: {
      width: CARD.width,
      height: CARD.height,
      channels: 4,
      background: { r: wr, g: wg, b: wb, alpha: CARD.washAlpha },
    },
  })
    .png()
    .toBuffer();

  const foreground = await sharp(srcPath)
    .rotate()
    .resize(dw, dh, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .png()
    .toBuffer();

  const card = await sharp(background)
    .composite([
      { input: wash },
      { input: foreground, left, top },
    ])
    .jpeg({
      quality: CARD.quality,
      mozjpeg: true,
      chromaSubsampling: "4:2:0",
      progressive: false,
      optimizeCoding: true,
    })
    .toBuffer();

  const dims = imageSize(card);
  if (!dims || dims.width !== CARD.width || dims.height !== CARD.height) {
    throw new Error(`share card for ${srcPath} is not ${CARD.width}x${CARD.height}`);
  }
  if (card.length >= CARD_MAX_BYTES) {
    throw new Error(`share card for ${srcPath} is over 5MB`);
  }
  await assertCardContainsSource(sharp, card, srcPath, { dw, dh, left, top });
  return card;
}

async function assertCardContainsSource(sharp, card, srcPath, box) {
  const fitted = await sharp(srcPath)
    .rotate()
    .resize(box.dw, box.dh, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .raw()
    .toBuffer();
  const decoded = await sharp(card).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const channels = decoded.info.channels;
  let sum = 0;
  let n = 0;
  const step = 5;
  for (let y = 3; y < box.dh - 3; y += step) {
    for (let x = 3; x < box.dw - 3; x += step) {
      const si = (y * box.dw + x) * 3;
      const di = ((box.top + y) * CARD.width + (box.left + x)) * channels;
      for (let k = 0; k < 3; k++) {
        sum += Math.abs(fitted[si + k] - decoded.data[di + k]);
        n += 1;
      }
    }
  }
  const mad = n ? sum / n : Infinity;
  if (mad > 8) {
    throw new Error(`share card does not contain the full portrait of ${srcPath} (mean difference ${mad.toFixed(2)})`);
  }
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}


async function renderPromptOnlyCard(sharp) {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.width}" height="${CARD.height}">
    <rect width="100%" height="100%" fill="#e7e1d6"/>
    <rect x="36" y="28" width="1128" height="574" fill="none" stroke="#2a4a52" stroke-width="2"/>
    <text x="600" y="340" text-anchor="middle" font-size="92" font-family="Noto Serif CJK SC, Noto Serif SC, serif" fill="#2a4a52">仅提示词</text>
  </svg>`);
  return sharp(svg).jpeg({ quality: CARD.quality }).toBuffer();
}

async function buildCards(works) {
  const sharp = loadSharp();
  fs.mkdirSync(CARD_DIR, { recursive: true });
  const expected = new Set();
  const addressed = [];
  let written = 0;
  let unchanged = 0;
  await mapPool(works, 3, async (w) => {
    const buf = (w.srcs && w.srcs.length)
      ? await renderShareCard(sharp, path.join(ROOT, w.srcs[0]))
      : await renderPromptOnlyCard(sharp);
    const legacyName = legacyCardName(w.n);
    const hashedName = hashedCardName(w.n, buf);
    const legacyPath = path.join(CARD_DIR, legacyName);
    const hashedPath = path.join(CARD_DIR, hashedName);
    const legacyBuf = fs.existsSync(legacyPath) ? fs.readFileSync(legacyPath) : null;
    const hashedBuf = fs.existsSync(hashedPath) ? fs.readFileSync(hashedPath) : null;
    // Keep the historical wNNN.jpg name while the bytes still match, so
    // unrelated cards are not renamed. A new rendering gets a content hash
    // in the filename; X will not recrawl a query string on the old URL.
    let keep = hashedName;
    if (legacyBuf && legacyBuf.equals(buf)) keep = legacyName;
    else if (hashedBuf && hashedBuf.equals(buf)) keep = hashedName;
    expected.add(keep);
    if (keep !== legacyName) addressed.push(keep);
    const dest = path.join(CARD_DIR, keep);
    const prev = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
    if (prev && prev.equals(buf)) {
      unchanged += 1;
      return;
    }
    fs.writeFileSync(dest, buf);
    written += 1;
  });
  for (const name of fs.readdirSync(CARD_DIR)) {
    if (!expected.has(name)) fs.rmSync(path.join(CARD_DIR, name), { force: true });
  }
  console.log(`Share cards in img/og/: ${written} written, ${unchanged} unchanged`);
  if (addressed.length) {
    console.log(`Content-addressed cards: ${addressed.sort().join(", ")}`);
  }
}

function assertCardsOnDisk(works) {
  const problems = [];
  if (!fs.existsSync(CARD_DIR)) {
    problems.push("missing img/og/");
    return problems;
  }
  const expected = new Set();
  for (const w of works) {
    const names = cardNamesOnDisk(w.n);
    if (names.length !== 1) {
      problems.push(`work ${w.n} has ${names.length} share cards (${names.join(", ") || "none"})`);
      continue;
    }
    const name = names[0];
    expected.add(name);
    const rel = `img/og/${name}`;
    const file = path.join(CARD_DIR, name);
    if (name !== legacyCardName(w.n)) {
      const hash = fileSha256(file).slice(0, CARD_HASH_LEN);
      if (name !== `w${pad(w.n)}-${hash}.jpg`) problems.push(`${rel} is not named for its contents`);
    }
    const size = fs.statSync(file).size;
    if (size < 8000) problems.push(`${rel} is unexpectedly small`);
    if (size >= CARD_MAX_BYTES) problems.push(`${rel} is over 5MB`);
    const dims = imageSize(file);
    if (!dims || dims.width !== CARD.width || dims.height !== CARD.height) {
      problems.push(`${rel} is not ${CARD.width}x${CARD.height}`);
    }
  }
  for (const name of fs.readdirSync(CARD_DIR)) {
    if (!expected.has(name)) problems.push(`extra img/og/${name}`);
  }
  return problems;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function assetParts(rel) {
  return String(rel || "")
    .replace(/^\.\//, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent);
}

function absAsset(rel) {
  return `${SITE_ORIGIN}/${assetParts(rel).join("/")}`;
}

function relAsset(rel) {
  return `../../${assetParts(rel).join("/")}`;
}

function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("-");
  if (!d) return String(iso);
  return `${y}年${Number(m)}月${Number(d)}日`;
}

function metaDesc(w) {
  let raw = String(w.desc || "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) {
    const cat = w.category ? `${w.category} · ` : "";
    raw = `${cat}${w.title}。收录于兰影馆。`;
  }
  if (raw.length > 180) raw = `${raw.slice(0, 179)}…`;
  return raw;
}

function imageSize(filePath) {
  const buf = Buffer.isBuffer(filePath) ? filePath : fs.readFileSync(filePath);
  if (buf.length > 24 && buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) break;
    const seglen = buf.readUInt16BE(i + 2);
    if (seglen < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && i + 9 < buf.length) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + seglen;
  }
  return null;
}

function originalPostUrl(w) {
  const url = String(w.url || "").trim();
  return /^https?:\/\//i.test(url) ? url : "";
}

function xIntentUrl(w, canonical) {
  const params = new URLSearchParams({
    text: `「${w.title}」· 兰影馆`,
    url: canonical,
    via: "alanhuqi",
  });
  return `https://x.com/intent/tweet?${params.toString()}`;
}

function metaName(name, content) {
  return `  <meta name="${escapeHtml(name)}" content="${escapeHtml(content)}" />`;
}

function metaProp(prop, content) {
  return `  <meta property="${escapeHtml(prop)}" content="${escapeHtml(content)}" />`;
}

function preflight(works) {
  const seen = new Set();
  for (const w of works) {
    if (!Number.isInteger(w.n) || w.n < 1 || w.n > 999) {
      throw new Error(`work number must be an integer from 1 to 999, got ${w.n}`);
    }
    if (seen.has(w.n)) throw new Error(`duplicate work number ${w.n}`);
    seen.add(w.n);
    if (!String(w.title || "").trim()) throw new Error(`work ${w.n} is missing a title`);
    const srcs = w.srcs || [];
    // A work may be published with a prompt and no image.
    if (!srcs.length && !String(w.prompt || "").trim()) throw new Error(`work ${w.n} is missing srcs`);
    for (const src of srcs) {
      if (typeof src !== "string" || src.includes("..")) {
        throw new Error(`work ${w.n} has an unsafe image path`);
      }
      const abs = path.join(ROOT, src);
      if (!abs.startsWith(`${ROOT}${path.sep}`)) {
        throw new Error(`work ${w.n} image escapes the repo: ${src}`);
      }
      if (!fs.existsSync(abs)) throw new Error(`work ${w.n} is missing file ${src}`);
    }
  }
}

function pageHtml(w, prev, next) {
  const n = w.n;
  const slug = pad(n);
  const canonical = `${SITE_ORIGIN}/w/${slug}/`;
  const title = String(w.title).trim();
  const desc = metaDesc(w);
  const srcs = w.srcs || [];
  const primary = srcs[0];
  const promptOnly = !primary;
  const cardRel = shareCardRel(n);
  const imageUrl = absAsset(cardRel);
  const alt0 = promptOnly ? "仅提示词" : ((w.alts && w.alts[0]) || title);
  const cardNote = cardComment(
    cardRel,
    promptOnly ? fileSha256(path.join(ROOT, cardRel)) : fileSha256(path.join(ROOT, primary)),
    fileSha256(path.join(ROOT, cardRel))
  );
  const dateLabel = fmtDate(w.date);
  const metaBits = [w.category, dateLabel, srcs.length > 1 ? `${srcs.length} 图` : ""]
    .filter(Boolean)
    .join(" · ");
  const viewCount = `<span class="view-count" data-view-url="${escapeHtml(canonical)}" hidden></span>`;
  const original = originalPostUrl(w);
  const prompt = String(w.prompt || "").trim();
  const intent = xIntentUrl(w, canonical);
  const downloadName = `lanying-w${slug}-1${promptOnly ? ".jpg" : (path.extname(primary) || ".jpg")}`;

  const headMeta = [
    metaName("description", desc),
    `  <link rel="canonical" href="${escapeHtml(canonical)}" />`,
    metaProp("og:type", "article"),
    metaProp("og:site_name", "兰影馆"),
    metaProp("og:locale", "zh_CN"),
    metaProp("og:title", title),
    metaProp("og:description", desc),
    metaProp("og:url", canonical),
    metaProp("og:image", imageUrl),
    metaProp("og:image:secure_url", imageUrl),
    metaProp("og:image:type", "image/jpeg"),
    metaProp("og:image:alt", alt0),
    metaProp("og:image:width", String(CARD.width)),
    metaProp("og:image:height", String(CARD.height)),
    metaName("twitter:card", "summary_large_image"),
    metaName("twitter:site", "@alanhuqi"),
    metaName("twitter:creator", "@alanhuqi"),
    metaName("twitter:title", title),
    metaName("twitter:description", desc),
    metaName("twitter:image", imageUrl),
    metaName("twitter:image:alt", alt0),
  ]
    .filter(Boolean)
    .join("\n");

  const figures = promptOnly
    ? `    <div class="share-photo prompt-only" role="img" aria-label="仅提示词"><p>仅提示词</p></div>`
    : srcs
    .map((src, i) => {
      const alt = (w.alts && w.alts[i]) || `${title}（图${i + 1}）`;
      const size = imageSize(path.join(ROOT, src));
      const dimAttr = size ? ` width="${size.width}" height="${size.height}"` : "";
      const caption =
        srcs.length > 1 ? `\n      <figcaption>图 ${i + 1} / ${srcs.length}</figcaption>` : "";
      return `    <figure class="share-photo">
      <img src="${relAsset(src)}" alt="${escapeHtml(alt)}"${dimAttr}${i === 0 ? "" : ' loading="lazy"'} />${caption}
    </figure>`;
    })
    .join("\n");

  const originalLink = original
    ? `\n      <a href="${escapeHtml(original)}" target="_blank" rel="noopener noreferrer">查看原帖</a>`
    : "";

  const prevLink = prev
    ? `<a class="prev" href="../${pad(prev.n)}/"><span>上一幅</span>${escapeHtml(prev.title)}</a>`
    : "";
  const nextLink = next
    ? `<a class="next" href="../${pad(next.n)}/"><span>下一幅</span>${escapeHtml(next.title)}</a>`
    : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · 兰影馆</title>
${headMeta}
  <!-- ${cardNote} -->
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;600&amp;family=Noto+Serif+SC:wght@500;600;700&amp;display=swap" rel="stylesheet" />
  <link rel="icon" href="${FAVICON}" />
  <link rel="stylesheet" href="../../style.css" />
</head>
<body>
  <!-- 由 scripts/build-shares.js 根据 works.js 生成。请勿手改；更新作品后重新运行脚本。 -->
  <a class="skip-link" href="#work">跳到作品</a>

  <header class="site-header">
    <div class="header-inner">
      <a class="brand" href="../../">
        <span class="monogram" aria-hidden="true">兰</span>
        <span class="brand-text">
          <span class="brand-name">兰影馆</span>
          <span class="brand-sub">@alanhuqi 的 AI 人像展厅</span>
        </span>
      </a>
      <nav class="nav" aria-label="页面导航">
        <a href="../../#gallery">作品</a>
        <a href="../../#about">关于</a>
        <a href="https://x.com/alanhuqi" target="_blank" rel="noopener noreferrer">关注</a>
      </nav>
    </div>
  </header>

  <main id="work" class="share-wrap">
    <p class="share-back"><a href="../../">返回展厅</a></p>
    <article class="share-layout">
      <div class="share-photos">
${figures}
      </div>
      <div class="share-main">
        <div class="share-copy">
          <p class="card-num">No.${slug}</p>
          <h1>${escapeHtml(title)}</h1>
          <p class="share-meta">${escapeHtml(metaBits)}${viewCount}</p>
          <p class="share-desc">${escapeHtml(w.desc || "")}</p>
          <div class="share-actions">
            <a class="share-x" href="${escapeHtml(intent)}" target="_blank" rel="noopener noreferrer">分享到 X</a>
            <button type="button" id="copy-link" data-url="${escapeHtml(canonical)}">复制链接</button>
            <button type="button" id="copy-prompt"${prompt ? "" : " disabled"}>复制提示词</button>
            ${promptOnly ? "" : `<a href="${relAsset(primary)}" download="${escapeHtml(downloadName)}">下载图片</a>`}
            <a href="../../#${n}">在展厅中查看</a>${originalLink}
          </div>
          <p class="share-permalink">固定链接 <a href="${escapeHtml(canonical)}">${escapeHtml(canonical)}</a></p>
        </div>
        <div class="share-extra">
          <section class="share-prompt" aria-labelledby="prompt-heading">
            <h2 id="prompt-heading">提示词</h2>
            <pre id="prompt">${prompt ? escapeHtml(prompt) : "暂未取到提示词"}</pre>
          </section>
        </div>
      </div>
    </article>
    <nav class="share-pager" aria-label="相邻作品">
      ${prevLink}
      ${nextLink}
    </nav>
  </main>

  <footer class="site-footer">
    <p>兰影馆 · 作品与提示词版权归 <a href="https://x.com/alanhuqi" target="_blank" rel="noopener noreferrer">@alanhuqi</a> 所有</p>
  </footer>

  <script src="../../viewcount.js"></script>
  <script>
    (() => {
      const copyBtn = document.getElementById("copy-link");
      const promptBtn = document.getElementById("copy-prompt");
      async function copyText(text) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (err) {
          try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return ok;
          } catch (err2) {
            return false;
          }
        }
      }
      function toast(btn, ok, done) {
        const prev = btn.dataset.label || btn.textContent;
        btn.dataset.label = prev;
        btn.textContent = ok ? done : "复制失败";
        window.clearTimeout(btn._t);
        btn._t = window.setTimeout(() => {
          btn.textContent = prev;
        }, 1400);
      }
      if (copyBtn) {
        copyBtn.addEventListener("click", async () => {
          const ok = await copyText(copyBtn.dataset.url || "");
          toast(copyBtn, ok, "已复制链接");
        });
      }
      if (promptBtn) {
        promptBtn.addEventListener("click", async () => {
          if (promptBtn.disabled) return;
          const pre = document.getElementById("prompt");
          const text = pre ? pre.textContent : "";
          if (!text) return;
          const ok = await copyText(text);
          toast(promptBtn, ok, "已复制提示词");
        });
      }
    })();
  </script>
</body>
</html>
`;
}

function assertStaticPreview(file, html, expected) {
  const headEnd = html.indexOf("</head>");
  const bodyStart = html.indexOf("<body");
  if (headEnd < 0 || bodyStart < 0 || headEnd > bodyStart) {
    throw new Error(`${file} is missing a head section`);
  }
  const head = html.slice(0, headEnd);
  if (head.includes("<script")) throw new Error(`${file} puts a script in head`);
  const required = [
    'name="twitter:card" content="summary_large_image"',
    `property="og:title" content="${escapeHtml(expected.title)}"`,
    `name="twitter:title" content="${escapeHtml(expected.title)}"`,
    `property="og:description" content="${escapeHtml(expected.desc)}"`,
    `name="twitter:description" content="${escapeHtml(expected.desc)}"`,
    `name="description" content="${escapeHtml(expected.desc)}"`,
    `property="og:image" content="${expected.imageUrl}"`,
    `property="og:image:secure_url" content="${expected.imageUrl}"`,
    `property="og:image:width" content="${CARD.width}"`,
    `property="og:image:height" content="${CARD.height}"`,
    `property="og:image:type" content="image/jpeg"`,
    `name="twitter:image" content="${expected.imageUrl}"`,
    `property="og:url" content="${expected.canonical}"`,
    `<!-- ${expected.cardNote} -->`,
  ];
  for (const s of required) {
    if (!head.includes(s)) throw new Error(`${file} missing ${s}`);
  }
  const cardUrl = `${SITE_ORIGIN}/${expected.cardRel}`;
  if (expected.imageUrl !== cardUrl) {
    throw new Error(`${file} og:image is not the share card`);
  }
  if (!cardUrl.startsWith("https://alanhuqi.github.io/img/og/")) {
    throw new Error(`${file} og:image is not an absolute share card on this site`);
  }
  const body = html.slice(bodyStart);
  if (body.includes("img/og/")) {
    throw new Error(`${file} shows the share card instead of the artwork`);
  }
  if (!expected.primary) {
    if (!body.includes("仅提示词")) throw new Error(`${file} is missing 仅提示词`);
    if (/<img\b/i.test(body)) throw new Error(`${file} prompt-only page should not include an image`);
  } else if (!body.includes(`src="${relAsset(expected.primary)}"`)) {
    throw new Error(`${file} is missing the original artwork`);
  }
  if (expected.postUrl) {
    if (!body.includes(`href="${escapeHtml(expected.postUrl)}"`) || !body.includes(">查看原帖</a>")) {
      throw new Error(`${file} is missing 查看原帖`);
    }
  } else if (body.includes(">查看原帖</a>") || body.includes("x.com/alanhuqi/status/")) {
    throw new Error(`${file} invents an X post link`);
  }
  const amp = html.replace(/&(?:amp|quot|lt|gt|#\d+|#x[\da-fA-F]+);/g, "");
  if (amp.includes("&")) throw new Error(`${file} has a raw ampersand`);
  if (!html.includes(">分享到 X</a>")) throw new Error(`${file} is missing 分享到 X`);
  const countMarkup = `<span class="view-count" data-view-url="${escapeHtml(expected.canonical)}" hidden></span>`;
  const metaLine = body.match(/<p class="share-meta">([\s\S]*?)<\/p>/);
  if (!metaLine || !metaLine[1].includes(countMarkup)) {
    throw new Error(`${file} view count must sit in the meta line`);
  }
  const viewTag = `<script src="${relAsset("viewcount.js")}?v=${assetVersion("viewcount.js")}"></script>`;
  if (!body.includes(viewTag)) {
    throw new Error(`${file} is missing cache-busted viewcount.js`);
  }
  const cssHref = `href="${relAsset("style.css")}?v=${assetVersion("style.css")}"`;
  if (!html.includes(cssHref)) {
    throw new Error(`${file} is missing cache-busted style.css`);
  }
  if (body.includes("events.vercount.one") || /<img\b[^>]*vercount/i.test(body)) {
    throw new Error(`${file} must count from viewcount.js, not a drop-in script or pixel`);
  }
  if (html.indexOf('name="twitter:card"') > headEnd) {
    throw new Error(`${file} twitter card is outside head`);
  }
}

function pagesFor(works) {
  const ordered = works.slice().sort((a, b) => a.n - b.n);
  const pages = new Map();
  ordered.forEach((w, i) => {
    const prev = i > 0 ? ordered[i - 1] : null;
    const next = i < ordered.length - 1 ? ordered[i + 1] : null;
    const slug = pad(w.n);
    const html = bustHtmlAssets(pageHtml(w, prev, next));
    const cardRel = shareCardRel(w.n);
    assertStaticPreview(slug, html, {
      title: String(w.title).trim(),
      desc: metaDesc(w),
      imageUrl: absAsset(cardRel),
      cardRel,
      cardNote: cardComment(
        cardRel,
        (w.srcs && w.srcs[0]) ? fileSha256(path.join(ROOT, w.srcs[0])) : fileSha256(path.join(ROOT, cardRel)),
        fileSha256(path.join(ROOT, cardRel))
      ),
      primary: (w.srcs && w.srcs[0]) || "",
      postUrl: originalPostUrl(w),
      canonical: `${SITE_ORIGIN}/w/${slug}/`,
    });
    pages.set(slug, html);
  });
  return pages;
}

function cleanStale() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (/^\d{3}$/.test(name)) {
      fs.rmSync(path.join(OUT_DIR, name), { recursive: true, force: true });
    }
  }
}

async function main() {
  assertGalleryWired();
  const works = loadWorks();
  preflight(works);
  if (!CHECK && !PAGES_ONLY) await buildCards(works);
  const cardProblems = assertCardsOnDisk(works);
  if (cardProblems.length) {
    console.error(cardProblems.slice(0, 20).join("\n"));
    if (cardProblems.length > 20) console.error(`…and ${cardProblems.length - 20} more`);
    throw new Error(
      CHECK
        ? `${cardProblems.length} share card(s) are missing or the wrong size. Run: node scripts/build-shares.js`
        : `${cardProblems.length} share card(s) failed to write`
    );
  }
  const pages = pagesFor(works);

  if (CHECK) {
    const problems = [];
    for (const [slug, html] of pages) {
      const file = path.join(OUT_DIR, slug, "index.html");
      if (!fs.existsSync(file)) {
        problems.push(`missing w/${slug}/index.html`);
        continue;
      }
      const disk = fs.readFileSync(file, "utf8");
      if (disk !== html) problems.push(`stale w/${slug}/index.html`);
    }
    if (fs.existsSync(OUT_DIR)) {
      for (const name of fs.readdirSync(OUT_DIR)) {
        if (/^\d{3}$/.test(name) && !pages.has(name)) problems.push(`extra w/${name}/`);
      }
    }
    const indexPath = path.join(ROOT, "index.html");
    const indexDisk = fs.readFileSync(indexPath, "utf8");
    const indexNext = bustHtmlAssets(indexDisk);
    if (indexDisk !== indexNext) problems.push("stale index.html cache-bust URLs");
    for (const rel of BUST_ASSETS) {
      const needle = `${rel}?v=${assetVersion(rel)}`;
      if (!indexDisk.includes(needle)) problems.push(`index.html is missing ${needle}`);
    }
    if (problems.length) {
      console.error(problems.slice(0, 20).join("\n"));
      if (problems.length > 20) console.error(`…and ${problems.length - 20} more`);
      throw new Error(`${problems.length} share page(s) or cache-bust URL(s) do not match. Run: node scripts/build-shares.js`);
    }
    console.log(`OK: ${pages.size} share pages, img/og cards, and cache-bust URLs match`);
    return;
  }

  cleanStale();
  for (const [slug, html] of pages) {
    const dir = path.join(OUT_DIR, slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), html);
  }
  const indexPath = path.join(ROOT, "index.html");
  const indexDisk = fs.readFileSync(indexPath, "utf8");
  const indexNext = bustHtmlAssets(indexDisk);
  if (indexDisk !== indexNext) {
    fs.writeFileSync(indexPath, indexNext);
    console.log("Updated cache-bust query strings in index.html");
  } else {
    console.log("index.html cache-bust query strings already current");
  }
  const first = pad(Math.min(...works.map((w) => w.n)));
  const last = pad(Math.max(...works.map((w) => w.n)));
  console.log(`Wrote ${pages.size} share pages in w/`);
  console.log(`  ${SITE_ORIGIN}/w/${first}/`);
  console.log(`  ${SITE_ORIGIN}/w/${last}/`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
