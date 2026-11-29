#!/usr/bin/env node
/**
 * Regenerate crawlable per-work pages from works.js.
 *
 *   node scripts/build-shares.js          # write w/NNN/index.html
 *   node scripts/build-shares.js --check  # fail if w/ is stale, write nothing
 *
 * Each page is static HTML. Open Graph and Twitter Card tags are in the
 * initial document so X can preview the work without running the gallery.
 * Share URLs look like https://alanhuqi.github.io/w/001/
 *
 * SITE_ORIGIN must match the constant in app.js.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SITE_ORIGIN = "https://alanhuqi.github.io";
const OUT_DIR = path.join(ROOT, "w");
const CHECK = process.argv.includes("--check");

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
}

function pad(n) {
  return String(n).padStart(3, "0");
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
  const buf = fs.readFileSync(filePath);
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

function imageType(rel) {
  const ext = path.extname(rel).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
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
    if (!srcs.length) throw new Error(`work ${w.n} is missing srcs`);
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
  const imageUrl = absAsset(primary);
  const alt0 = (w.alts && w.alts[0]) || title;
  const dims = imageSize(path.join(ROOT, primary));
  const dateLabel = fmtDate(w.date);
  const metaBits = [w.category, dateLabel, srcs.length > 1 ? `${srcs.length} 图` : ""]
    .filter(Boolean)
    .join(" · ");
  const original = w.url || (w.id ? `https://x.com/alanhuqi/status/${w.id}` : "");
  const prompt = String(w.prompt || "").trim();
  const intent = xIntentUrl(w, canonical);
  const downloadName = `lanying-w${slug}-1${path.extname(primary) || ".jpg"}`;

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
    metaProp("og:image:type", imageType(primary)),
    metaProp("og:image:alt", alt0),
    dims ? metaProp("og:image:width", String(dims.width)) : "",
    dims ? metaProp("og:image:height", String(dims.height)) : "",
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

  const figures = srcs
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
          <p class="share-meta">${escapeHtml(metaBits)}</p>
          <p class="share-desc">${escapeHtml(w.desc || "")}</p>
          <div class="share-actions">
            <a class="share-x" href="${escapeHtml(intent)}" target="_blank" rel="noopener noreferrer">分享到 X</a>
            <button type="button" id="copy-link" data-url="${escapeHtml(canonical)}">复制链接</button>
            <button type="button" id="copy-prompt"${prompt ? "" : " disabled"}>复制提示词</button>
            <a href="${relAsset(primary)}" download="${escapeHtml(downloadName)}">下载图片</a>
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
    `name="twitter:image" content="${expected.imageUrl}"`,
    `property="og:url" content="${expected.canonical}"`,
  ];
  for (const s of required) {
    if (!head.includes(s)) throw new Error(`${file} missing ${s}`);
  }
  if (!expected.imageUrl.startsWith("https://alanhuqi.github.io/img/")) {
    throw new Error(`${file} og:image is not an absolute image on this site`);
  }
  const amp = html.replace(/&(?:amp|quot|lt|gt|#\d+|#x[\da-fA-F]+);/g, "");
  if (amp.includes("&")) throw new Error(`${file} has a raw ampersand`);
  if (!html.includes(">分享到 X</a>")) throw new Error(`${file} is missing 分享到 X`);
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
    const html = pageHtml(w, prev, next);
    assertStaticPreview(slug, html, {
      title: String(w.title).trim(),
      desc: metaDesc(w),
      imageUrl: absAsset(w.srcs[0]),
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

function main() {
  assertGalleryWired();
  const works = loadWorks();
  preflight(works);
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
    if (problems.length) {
      console.error(problems.slice(0, 20).join("\n"));
      if (problems.length > 20) console.error(`…and ${problems.length - 20} more`);
      throw new Error(`${problems.length} share page(s) do not match works.js. Run: node scripts/build-shares.js`);
    }
    console.log(`OK: ${pages.size} share pages match works.js`);
    return;
  }

  cleanStale();
  for (const [slug, html] of pages) {
    const dir = path.join(OUT_DIR, slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), html);
  }
  const first = pad(Math.min(...works.map((w) => w.n)));
  const last = pad(Math.max(...works.map((w) => w.n)));
  console.log(`Wrote ${pages.size} share pages in w/`);
  console.log(`  ${SITE_ORIGIN}/w/${first}/`);
  console.log(`  ${SITE_ORIGIN}/w/${last}/`);
}

try {
  main();
} catch (err) {
  console.error(err.message || err);
  process.exit(1);
}
