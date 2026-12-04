/**
 * Per-work view counts for 兰影馆.
 *
 * Posts the canonical share URL (https://alanhuqi.github.io/w/NNN/) to
 * Vercount and shows that response's page_pv. The official drop-in at
 * https://events.vercount.one/js always counts window.location.href and
 * only fills #vercount_value_page_pv, so a homepage lightbox open would
 * be attributed to "/" instead of the work. This file is the counter.
 *
 * The UV cookie matches Vercount's client: name vercount_uv_ plus the
 * page host, with characters outside [A-Za-z0-9_-] replaced by "_".
 * The number on the page is page_pv, which still increases on every
 * successful post. There is no tracking image: a client that does not
 * run JavaScript, including X's link-preview crawler, does not count.
 *
 * A failed, blocked, or timed-out request leaves the count hidden.
 * Share pages call this automatically for [data-view-url]. The homepage
 * lightbox calls LanyingViews.show with the work URL.
 */
(function () {
  "use strict";

  var API = "https://events.vercount.one/api/v2/log";
  var TIMEOUT_MS = 5000;
  var SITE_HOST = "alanhuqi.github.io";

  function cookieName() {
    var host = (window.location && window.location.host) || "unknown-host";
    return "vercount_uv_" + host.replace(/[^a-zA-Z0-9_-]/g, "_");
  }

  function cookieValue(name) {
    var parts = String(document.cookie || "").split("; ");
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].indexOf(name + "=") === 0) return parts[i].slice(name.length + 1);
    }
    return null;
  }

  function markNewVisitor() {
    var name = cookieName();
    var isNew = cookieValue(name) !== "1";
    if (isNew) {
      document.cookie = name + "=1; path=/; max-age=31536000; samesite=lax";
    }
    return isNew;
  }

  function canonicalWorkUrl(url) {
    var parsed;
    try {
      parsed = new URL(String(url || "").trim());
    } catch (err) {
      return null;
    }
    if (parsed.protocol !== "https:" || parsed.host !== SITE_HOST) return null;
    var match = parsed.pathname.match(/^\/w\/(\d{1,3})\/?$/);
    if (!match) return null;
    var n = Number(match[1]);
    if (!n) return null;
    var slug = String(n).padStart(3, "0");
    return "https://" + SITE_HOST + "/w/" + slug + "/";
  }

  function pagePv(json) {
    if (!json || json.status !== "success" || !json.data) return null;
    var n = Number(json.data.page_pv);
    if (!isFinite(n) || n < 1) return null;
    return Math.floor(n);
  }

  function log(url) {
    var target = canonicalWorkUrl(url);
    if (!target) return Promise.resolve(null);
    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, TIMEOUT_MS);
    var isNewUv = markNewVisitor();
    return fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: target, isNewUv: isNewUv }),
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
    })
      .then(function (res) {
        window.clearTimeout(timer);
        if (!res.ok) return null;
        return res.json().then(pagePv);
      })
      .catch(function () {
        window.clearTimeout(timer);
        return null;
      });
  }

  function hide(el) {
    el.textContent = "";
    el.hidden = true;
  }

  function showCount(el, pv) {
    if (!el) return;
    if (pv == null) {
      hide(el);
      return;
    }
    var lead = false;
    var parent = el.parentNode;
    if (parent) {
      for (var i = 0; i < parent.childNodes.length; i++) {
        var node = parent.childNodes[i];
        if (node === el) break;
        if (node.nodeType === 3 && node.textContent.trim()) lead = true;
      }
    }
    el.textContent = (lead ? " · " : "") + "浏览 " + pv + " 次";
    el.hidden = false;
  }

  function show(el, url) {
    if (!el) return Promise.resolve(null);
    var seq = (Number(el.dataset.viewSeq) || 0) + 1;
    el.dataset.viewSeq = String(seq);
    hide(el);
    return log(url).then(function (pv) {
      if (el.dataset.viewSeq !== String(seq)) return pv;
      showCount(el, pv);
      return pv;
    });
  }

  function boot() {
    var nodes = document.querySelectorAll(".view-count[data-view-url]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.dataset.viewStarted === "1") continue;
      el.dataset.viewStarted = "1";
      show(el, el.getAttribute("data-view-url"));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  window.LanyingViews = { log: log, show: show };
})();
