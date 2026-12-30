(() => {
  // Canonical origin for crawlable share pages (w/001/).
  // Keep in sync with SITE_ORIGIN in scripts/build-shares.js.
  // X's crawler drops URL fragments and does not run this script, so previews
  // come from those static pages — not from /#编号.
  const SITE_ORIGIN = "https://alanhuqi.github.io";

  const works = Array.isArray(window.WORKS) ? window.WORKS.slice() : [];
  // Display newest first; numbers stay chronological.
  const ordered = works.slice().sort((a, b) => b.n - a.n);

  const grid = document.getElementById("grid");
  const empty = document.getElementById("empty");
  const searchInput = document.getElementById("search");
  const filtersEl = document.getElementById("filters");
  const resultCount = document.getElementById("result-count");
  const heroStats = document.getElementById("hero-stats");

  const lightbox = document.getElementById("lightbox");
  const lbImage = document.getElementById("lb-image");
  const lbTitle = document.getElementById("lb-title");
  const lbDesc = document.getElementById("lb-desc");
  const lbMeta = document.getElementById("lb-meta");
  const lbNum = document.getElementById("lb-num");
  const lbPrompt = document.getElementById("lb-prompt");
  const lbOriginal = document.getElementById("lb-original");
  const lbCopyPrompt = document.getElementById("lb-copy-prompt");
  const lbCopyLink = document.getElementById("lb-copy-link");
  const lbShare = document.getElementById("lb-share");
  const lbDownload = document.getElementById("lb-download");

  const cats = ["全部", ...unique(works.map((w) => w.category))];
  let activeCat = "全部";
  let query = "";
  let visible = ordered.slice();

  let lbWork = null;
  let lbIndex = 0;
  let lastFocus = null;

  const imgCount = works.reduce((n, w) => n + (w.srcs || []).length, 0);
  const promptCount = works.filter((w) => w.prompt && w.prompt.trim()).length;
  if (works.length) {
    const start = works[0].date;
    const end = works[works.length - 1].date;
    heroStats.textContent = `${works.length} 幅作品 · ${imgCount} 张图片 · ${fmtDate(start)} 至 ${fmtDate(end)}`;
  }

  filtersEl.innerHTML = cats
    .map(
      (c) =>
        `<button type="button" data-cat="${escapeAttr(c)}" aria-pressed="${c === "全部"}">${escapeHtml(c)}</button>`
    )
    .join("");
  filtersEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-cat]");
    if (!btn) return;
    activeCat = btn.dataset.cat;
    [...filtersEl.querySelectorAll("button")].forEach((b) =>
      b.setAttribute("aria-pressed", String(b === btn))
    );
    render();
  });

  searchInput.addEventListener("input", () => {
    query = searchInput.value.trim().toLowerCase();
    render();
  });

  function matches(w) {
    if (activeCat !== "全部" && w.category !== activeCat) return false;
    if (!query) return true;
    const alts = (w.alts || []).join(" ");
    const hay = `${w.title || ""} ${w.desc || ""} ${alts} ${w.n}`.toLowerCase();
    return hay.includes(query);
  }

  function render() {
    visible = ordered.filter(matches);
    resultCount.textContent = query || activeCat !== "全部"
      ? `显示 ${visible.length} / ${works.length} 幅`
      : `共 ${works.length} 幅`;
    empty.hidden = visible.length > 0;
    grid.innerHTML = visible.map(cardHtml).join("");
    observeCards();
    grid.querySelectorAll(".card").forEach((card) => {
      card.addEventListener("click", () => openWork(Number(card.dataset.n)));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openWork(Number(card.dataset.n));
        }
      });
    });
    grid.querySelectorAll("img[data-full]").forEach((img) => {
      img.addEventListener("error", () => {
        if (img.dataset.fallback !== "1") {
          img.dataset.fallback = "1";
          img.src = img.dataset.full;
        }
      });
    });
  }

  function cardHtml(w) {
    const src = (w.thumbs && w.thumbs[0]) || (w.srcs && w.srcs[0]) || "";
    const full = (w.srcs && w.srcs[0]) || src;
    const alt = (w.alts && w.alts[0]) || w.title || "";
    const multi = (w.srcs || []).length > 1
      ? `<span class="badge">${w.srcs.length} 图</span>`
      : "";
    const media = src
      ? `<img src="${escapeAttr(src)}" data-full="${escapeAttr(full)}" alt="${escapeAttr(alt)}" loading="lazy" />`
      : `<div class="prompt-only-tile" role="img" aria-label="仅提示词">仅提示词</div>`;
    return `<article class="card" data-n="${w.n}" tabindex="0" role="button" aria-label="打开作品 ${escapeAttr(w.title)}">
      <div class="card-media">
        ${media}
        ${multi}
      </div>
      <div class="card-body">
        <p class="card-num">No.${String(w.n).padStart(3, "0")}</p>
        <h2>${escapeHtml(w.title)}</h2>
        <p class="card-cat">${escapeHtml(w.category || "")}${w.date ? " · " + fmtDate(w.date) : ""}</p>
        <p class="card-desc">${escapeHtml(w.desc || "")}</p>
      </div>
    </article>`;
  }

  function observeCards() {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            en.target.classList.add("visible");
            io.unobserve(en.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "40px" }
    );
    grid.querySelectorAll(".card").forEach((c) => io.observe(c));
  }

  function findWork(n) {
    return works.find((w) => Number(w.n) === Number(n));
  }

  function openWork(n, imgIndex = 0, fromHash = false) {
    const w = findWork(n);
    if (!w) return;
    const workChanged = !lbWork || Number(lbWork.n) !== Number(w.n);
    lbWork = w;
    lbIndex = Math.max(0, Math.min(imgIndex, (w.srcs || []).length - 1));
    lastFocus = document.activeElement;
    paintLightbox();
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
    document.getElementById("lb-close").focus();
    if (!fromHash) {
      history.replaceState(null, "", `#${w.n}`);
    }
    // One count per open, keyed to the share URL, including when the
    // visitor got here from the homepage lightbox rather than /w/NNN/.
    if (workChanged) recordWorkView(w);
  }

  function paintLightbox() {
    const w = lbWork;
    const srcs = w.srcs || [];
    const alts = w.alts || [];
    const src = srcs[lbIndex] || "";
    const stage = lbImage.parentElement;
    let note = stage.querySelector(".prompt-only-tile");
    if (!src) {
      lbImage.removeAttribute("src");
      lbImage.hidden = true;
      lbImage.alt = "";
      if (!note) {
        note = document.createElement("div");
        note.className = "prompt-only-tile";
        note.setAttribute("role", "img");
        note.setAttribute("aria-label", "仅提示词");
        note.textContent = "仅提示词";
        stage.appendChild(note);
      }
      note.hidden = false;
    } else {
      lbImage.hidden = false;
      lbImage.src = src;
      lbImage.alt = alts[lbIndex] || w.title || "";
      if (note) note.hidden = true;
    }
    const downloadBtn = document.getElementById("lb-download");
    if (downloadBtn) downloadBtn.hidden = !src;
    lbTitle.textContent = w.title;
    lbDesc.textContent = w.desc || "";
    lbNum.textContent = `No.${String(w.n).padStart(3, "0")}${srcs.length > 1 ? ` · ${lbIndex + 1} / ${srcs.length}` : ""}`;
    const metaBits = [w.category, w.date ? fmtDate(w.date) : ""].filter(Boolean);
    const prevCount = lbMeta.querySelector(".view-count");
    const keepCount = prevCount && prevCount.dataset.work === String(w.n) ? prevCount : null;
    lbMeta.textContent = metaBits.join(" · ");
    const countEl = keepCount || document.createElement("span");
    if (!keepCount) {
      countEl.className = "view-count";
      countEl.dataset.work = String(w.n);
      countEl.hidden = true;
    }
    lbMeta.appendChild(countEl);
    const prompt = (w.prompt || "").trim();
    lbPrompt.textContent = prompt || "暂未取到提示词";
    lbCopyPrompt.disabled = !prompt;
    const postUrl = String(w.url || "").trim();
    const hasPost = /^https?:\/\//i.test(postUrl);
    lbOriginal.hidden = !hasPost;
    if (hasPost) lbOriginal.href = postUrl;
    else lbOriginal.removeAttribute("href");
    lbShare.href = xIntentUrl(w);
    lbShare.dataset.shareUrl = workShareUrl(w);
    lbShare.setAttribute("aria-label", `把「${w.title}」分享到 X`);
    document.getElementById("lb-prev").style.visibility =
      srcs.length > 1 || siblingWork(-1) ? "visible" : "hidden";
    document.getElementById("lb-next").style.visibility =
      srcs.length > 1 || siblingWork(1) ? "visible" : "hidden";
  }

  function recordWorkView(w) {
    const countEl = lbMeta.querySelector(".view-count");
    const views = window.LanyingViews;
    if (!countEl || !views || typeof views.show !== "function") return;
    if (countEl.dataset.work !== String(w.n)) return;
    window.LanyingViews.show(countEl, workShareUrl(w));
  }

  function siblingWork(dir) {
    const idx = visible.findIndex((w) => w.n === lbWork?.n);
    if (idx < 0) return null;
    return visible[idx + dir] || null;
  }

  function step(dir) {
    if (!lbWork) return;
    const srcs = lbWork.srcs || [];
    const next = lbIndex + dir;
    if (next >= 0 && next < srcs.length) {
      lbIndex = next;
      paintLightbox();
      return;
    }
    const sib = siblingWork(dir);
    if (sib) {
      const start = dir > 0 ? 0 : Math.max(0, (sib.srcs || []).length - 1);
      openWork(sib.n, start);
    }
  }

  function closeLightbox() {
    lightbox.hidden = true;
    document.body.style.overflow = "";
    lbWork = null;
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.getElementById("lb-close").addEventListener("click", closeLightbox);
  document.getElementById("lb-prev").addEventListener("click", () => step(-1));
  document.getElementById("lb-next").addEventListener("click", () => step(1));
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox || e.target.classList.contains("lb-stage")) closeLightbox();
  });

  document.addEventListener("keydown", (e) => {
    if (lightbox.hidden) return;
    if (e.key === "Escape") closeLightbox();
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
  });

  lbCopyPrompt.addEventListener("click", async () => {
    const text = (lbWork && lbWork.prompt) || "";
    if (!text) return toast(lbCopyPrompt, "暂未取到提示词");
    const ok = await copyText(text);
    toast(lbCopyPrompt, ok ? "已复制提示词" : "复制失败");
  });

  lbCopyLink.addEventListener("click", async () => {
    if (!lbWork) return;
    const ok = await copyText(workShareUrl(lbWork));
    toast(lbCopyLink, ok ? "已复制链接" : "复制失败");
  });

  lbDownload.addEventListener("click", async () => {
    if (!lbWork) return;
    const src = (lbWork.srcs || [])[lbIndex];
    if (!src) return;
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      const a = document.createElement("a");
      const href = URL.createObjectURL(blob);
      a.href = href;
      a.download = `lanying-w${String(lbWork.n).padStart(3, "0")}-${lbIndex + 1}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch (err) {
      const a = document.createElement("a");
      a.href = src;
      a.download = "";
      a.target = "_blank";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  });

  function applyHash() {
    const raw = (location.hash || "").replace(/^#/, "");
    const m = raw.match(/^(?:w)?0*(\d+)$/i);
    if (!m) return;
    const n = Number(m[1]);
    if (findWork(n)) openWork(n, 0, true);
  }

  window.addEventListener("hashchange", applyHash);

  function unique(arr) {
    return [...new Set(arr.filter(Boolean))];
  }
  function workShareUrl(w) {
    const slug = String(w.n).padStart(3, "0");
    return `${SITE_ORIGIN}/w/${slug}/`;
  }

  function xIntentUrl(w) {
    const params = new URLSearchParams({
      text: `「${w.title}」· 兰影馆`,
      url: workShareUrl(w),
      via: "alanhuqi",
    });
    return `https://x.com/intent/tweet?${params.toString()}`;
  }

  function fmtDate(iso) {
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    if (!d) return iso;
    return `${y}年${Number(m)}月${Number(d)}日`;
  }
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function escapeAttr(s) {
    return escapeHtml(s);
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch (e2) {
        return false;
      }
    }
  }
  function toast(btn, msg) {
    const prev = btn.dataset.label || btn.textContent;
    btn.dataset.label = prev;
    btn.textContent = msg;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => {
      btn.textContent = btn.dataset.label;
    }, 1400);
  }

  render();
  applyHash();
})();
