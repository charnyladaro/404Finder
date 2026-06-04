// 404 Finder — background service worker (crawler engine)
//
// Crawls same-origin pages starting from the active tab, checks the HTTP status
// of every internal link/asset, and records anything that is "broken" (>= 400).
// For each broken page it stores the response body so the popup/viewer can show
// the actual error screen inside the extension.

const STATE_KEY = "ff_state";
const BODY_PREFIX = "ff_body:"; // ff_body:<url> -> { html, status, contentType, finalUrl }
const MAX_BODY_BYTES = 1_500_000; // cap stored body size per page
const MAX_BROKEN = 2000;

// ---- In-memory crawl state -------------------------------------------------

/** @type {ReturnType<typeof freshState>} */
let state = freshState();
let running = false;
let stopRequested = false;

function freshState() {
  return {
    running: false,
    done: false,
    startedAt: 0,
    finishedAt: 0,
    origin: "",
    startUrl: "",
    options: null,
    scanned: 0,
    queued: 0,
    discovered: 0,
    broken: [], // { url, status, statusText, foundOn, contentType, kind, time }
    log: [], // recent activity strings
  };
}

// ---- Messaging -------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case "GET_STATE":
        sendResponse({ state });
        break;
      case "START":
        if (!running) startCrawl(msg.options).catch((e) => log("Crawl error: " + e.message));
        sendResponse({ ok: true });
        break;
      case "STOP":
        stopRequested = true;
        log("Stop requested…");
        sendResponse({ ok: true });
        break;
      case "CLEAR":
        await clearAll();
        sendResponse({ ok: true });
        break;
      case "GET_BODY": {
        const data = await chrome.storage.local.get(BODY_PREFIX + msg.url);
        sendResponse({ body: data[BODY_PREFIX + msg.url] || null });
        break;
      }
      default:
        sendResponse({ ok: false, error: "unknown message" });
    }
  })();
  return true; // keep the channel open for async sendResponse
});

// Restore last finished state when the worker wakes up (e.g. popup reopened).
chrome.storage.local.get(STATE_KEY).then((d) => {
  if (d[STATE_KEY] && !running) state = d[STATE_KEY];
});

// ---- Keepalive (alarms wake the SW so long crawls don't get killed) --------

chrome.alarms.onAlarm.addListener(() => {
  /* no-op: waking the worker is enough to keep the crawl loop alive */
});

function startKeepalive() {
  chrome.alarms.create("ff_keepalive", { periodInMinutes: 0.4 });
}
function stopKeepalive() {
  chrome.alarms.clear("ff_keepalive");
}

// ---- Crawl -----------------------------------------------------------------

async function startCrawl(options) {
  running = true;
  stopRequested = false;
  startKeepalive();

  // Clear previous stored bodies for a fresh run.
  await clearBodies();

  state = freshState();
  state.running = true;
  state.startedAt = Date.now();
  state.startUrl = options.startUrl;
  state.origin = options.origin;
  state.options = options;
  log(`Starting crawl at ${options.startUrl}`);
  pushState();

  const visited = new Set();
  const source = new Map(); // url -> page it was first discovered on
  const queue = [options.startUrl];
  visited.add(normalize(options.startUrl));
  state.discovered = 1;

  const concurrency = clamp(options.concurrency || 6, 1, 16);
  const maxPages = clamp(options.maxPages || 300, 1, 20000);

  let lastFlush = 0;
  const maybeFlush = () => {
    const now = Date.now();
    if (now - lastFlush > 250) {
      lastFlush = now;
      state.queued = queue.length;
      pushState();
    }
  };

  while (queue.length && state.scanned < maxPages && !stopRequested) {
    const batch = queue.splice(0, concurrency);
    await Promise.all(
      batch.map(async (url) => {
        if (state.scanned >= maxPages || stopRequested) return;
        await processUrl(url, { visited, source, queue, options, maxPages });
        maybeFlush();
      })
    );
  }

  running = false;
  state.running = false;
  state.done = true;
  state.finishedAt = Date.now();
  state.queued = queue.length;
  log(
    stopRequested
      ? `Stopped. Scanned ${state.scanned}, found ${state.broken.length} broken.`
      : `Done. Scanned ${state.scanned}, found ${state.broken.length} broken.`
  );
  stopKeepalive();
  pushState();
}

async function processUrl(url, ctx) {
  const { visited, source, queue, options } = ctx;
  let resp;
  try {
    resp = await fetch(url, {
      credentials: "include",
      redirect: "follow",
      headers: { "X-404-Finder": "1" },
    });
  } catch (e) {
    state.scanned++;
    recordBroken({
      url,
      status: 0,
      statusText: "Network / fetch error",
      foundOn: source.get(normalize(url)) || "",
      contentType: "",
      kind: "error",
    });
    return;
  }

  state.scanned++;
  const status = resp.status;
  const contentType = resp.headers.get("content-type") || "";
  const finalUrl = resp.url || url;
  const isHtml = contentType.includes("text/html");

  const matchesFilter = options.allErrors ? status >= 400 : status === 404;

  if (status >= 400 && matchesFilter) {
    let html = "";
    try {
      html = await resp.text();
    } catch {}
    await storeBody(url, {
      html: truncate(html, MAX_BODY_BYTES),
      status,
      contentType,
      finalUrl,
    });
    recordBroken({
      url,
      status,
      statusText: resp.statusText || httpText(status),
      foundOn: source.get(normalize(url)) || "",
      contentType,
      kind: isHtml ? "page" : "asset",
    });
    return;
  }

  // Healthy HTML page → extract links and enqueue new same-origin URLs.
  if (status >= 200 && status < 400 && isHtml) {
    let html = "";
    try {
      html = await resp.text();
    } catch {
      return;
    }
    const links = extractLinks(html, finalUrl);
    for (const link of links) {
      if (!sameScope(link, options)) continue;
      if (!options.checkAssets && looksLikeAsset(link)) continue;
      const key = normalize(link);
      if (visited.has(key)) continue;
      visited.add(key);
      if (!source.has(key)) source.set(key, url);
      state.discovered++;
      queue.push(link);
    }
  }
}

// ---- Helpers ---------------------------------------------------------------

function recordBroken(entry) {
  entry.time = Date.now();
  if (state.broken.length < MAX_BROKEN) {
    state.broken.push(entry);
  }
  log(`${entry.status || "ERR"} — ${entry.url}`);
}

function extractLinks(html, baseUrl) {
  const out = [];
  const re = /(?:href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (!raw) continue;
    const lower = raw.toLowerCase();
    if (
      lower.startsWith("#") ||
      lower.startsWith("mailto:") ||
      lower.startsWith("tel:") ||
      lower.startsWith("javascript:") ||
      lower.startsWith("data:") ||
      lower.startsWith("blob:")
    )
      continue;
    try {
      const abs = new URL(raw, baseUrl);
      if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
      abs.hash = "";
      out.push(abs.href);
    } catch {
      /* ignore malformed url */
    }
  }
  return out;
}

function sameScope(urlStr, options) {
  try {
    const u = new URL(urlStr);
    const start = new URL(options.startUrl);
    if (options.includeSubdomains) {
      const base = registrableLike(start.hostname);
      return registrableLike(u.hostname) === base;
    }
    return u.origin === start.origin;
  } catch {
    return false;
  }
}

// crude "registrable domain" approximation: last two labels
function registrableLike(host) {
  const parts = host.split(".");
  return parts.slice(-2).join(".");
}

function looksLikeAsset(urlStr) {
  return /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|woff2?|ttf|eot|map|mp4|webm|mp3|wav|pdf|zip|gz|json|xml)(\?|$)/i.test(
    urlStr
  );
}

function normalize(urlStr) {
  try {
    const u = new URL(urlStr);
    u.hash = "";
    // treat trailing-slash variants as distinct only if path differs; keep as-is
    return u.href;
  } catch {
    return urlStr;
  }
}

function truncate(str, maxBytes) {
  if (!str) return "";
  if (str.length <= maxBytes) return str;
  return str.slice(0, maxBytes) + "\n<!-- [404 Finder] truncated -->";
}

function clamp(n, lo, hi) {
  n = Number(n) || lo;
  return Math.max(lo, Math.min(hi, n));
}

function httpText(status) {
  const map = {
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    408: "Request Timeout",
    410: "Gone",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
    504: "Gateway Timeout",
  };
  return map[status] || "HTTP " + status;
}

function log(line) {
  state.log.unshift(`[${new Date().toLocaleTimeString()}] ${line}`);
  if (state.log.length > 200) state.log.length = 200;
}

function pushState() {
  // throttle persistence + broadcast
  chrome.storage.local.set({ [STATE_KEY]: state });
  try {
    chrome.runtime.sendMessage({ type: "STATE", state }).catch(() => {});
  } catch {
    /* no popup listening */
  }
}

async function storeBody(url, body) {
  try {
    await chrome.storage.local.set({ [BODY_PREFIX + url]: body });
  } catch (e) {
    log("Could not store body for " + url + " (" + e.message + ")");
  }
}

async function clearBodies() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(BODY_PREFIX));
  if (keys.length) await chrome.storage.local.remove(keys);
}

async function clearAll() {
  stopRequested = true;
  running = false;
  state = freshState();
  await clearBodies();
  await chrome.storage.local.remove(STATE_KEY);
  pushState();
}
