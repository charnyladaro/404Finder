// 404 Finder — popup controller

const $ = (id) => document.getElementById(id);
let currentState = null;
let activeTabUrl = "";

init();

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabUrl = tab?.url || "";
  try {
    const u = new URL(activeTabUrl);
    $("target").textContent = u.origin;
    $("target").title = activeTabUrl;
  } catch {
    $("target").textContent = "Open a normal web page to scan";
  }

  $("start").addEventListener("click", onStart);
  $("stop").addEventListener("click", () => send({ type: "STOP" }));
  $("clear").addEventListener("click", async () => {
    await send({ type: "CLEAR" });
  });
  $("filter").addEventListener("input", render);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "STATE") {
      currentState = msg.state;
      render();
    }
  });

  const res = await send({ type: "GET_STATE" });
  currentState = res?.state || null;
  render();
}

async function onStart() {
  let start;
  try {
    start = new URL(activeTabUrl);
  } catch {
    alert("Open a normal http(s) page first, then start the scan.");
    return;
  }
  if (start.protocol !== "http:" && start.protocol !== "https:") {
    alert("This page can't be scanned. Open an http(s) site.");
    return;
  }
  const options = {
    startUrl: activeTabUrl,
    origin: start.origin,
    maxPages: Number($("maxPages").value) || 300,
    concurrency: Number($("concurrency").value) || 6,
    allErrors: $("allErrors").checked,
    checkAssets: $("checkAssets").checked,
    includeSubdomains: $("includeSubdomains").checked,
  };
  await send({ type: "START", options });
}

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      void chrome.runtime.lastError; // swallow "no receiver" noise
      resolve(res);
    });
  });
}

function render() {
  const s = currentState;
  const running = !!s?.running;

  $("start").disabled = running;
  $("stop").disabled = !running;
  $("statScanned").textContent = s?.scanned ?? 0;
  $("statQueued").textContent = s?.queued ?? 0;
  $("statBroken").textContent = s?.broken?.length ?? 0;
  $("statusDot").className = "status-dot" + (running ? " running" : "");
  $("statusDot").title = running ? "scanning…" : s?.done ? "done" : "idle";

  const filter = $("filter").value.trim().toLowerCase();
  const broken = (s?.broken || [])
    .slice()
    .sort((a, b) => statusRank(a.status) - statusRank(b.status))
    .filter(
      (b) =>
        !filter ||
        b.url.toLowerCase().includes(filter) ||
        String(b.status).includes(filter)
    );

  $("count").textContent = `${broken.length} result${broken.length === 1 ? "" : "s"}`;

  const list = $("list");
  list.innerHTML = "";
  for (const b of broken) {
    list.appendChild(renderItem(b));
  }
  $("empty").style.display = broken.length ? "none" : "block";

  // log
  $("log").textContent = (s?.log || []).slice(0, 30).join("\n");
}

function statusRank(status) {
  if (status === 404) return 0;
  if (status >= 500) return 1;
  if (status >= 400) return 2;
  return 3;
}

function badgeClass(status) {
  if (status === 404) return "b404";
  if (status >= 500) return "b5xx";
  if (status >= 400) return "b4xx";
  return "berr";
}

function renderItem(b) {
  const li = document.createElement("li");
  li.className = "item";

  const badge = document.createElement("span");
  badge.className = "badge " + badgeClass(b.status);
  badge.textContent = b.status || "ERR";

  const main = document.createElement("div");
  main.className = "item-main";
  const url = document.createElement("div");
  url.className = "item-url";
  url.textContent = b.url;
  url.title = b.url;
  const src = document.createElement("div");
  src.className = "item-src";
  src.textContent = b.foundOn ? "found on: " + b.foundOn : b.statusText || "";
  src.title = b.foundOn || "";
  main.appendChild(url);
  main.appendChild(src);

  const btn = document.createElement("button");
  btn.className = "ghost view-btn";
  btn.textContent = "View";
  btn.addEventListener("click", () => {
    const params = new URLSearchParams({ u: b.url });
    chrome.tabs.create({
      url: chrome.runtime.getURL("viewer.html") + "?" + params.toString(),
    });
  });

  li.appendChild(badge);
  li.appendChild(main);
  li.appendChild(btn);
  return li;
}
