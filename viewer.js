// 404 Finder — broken page viewer

const params = new URLSearchParams(location.search);
const targetUrl = params.get("u") || "";

const el = (id) => document.getElementById(id);

el("url").textContent = targetUrl;
el("url").title = targetUrl;
el("open").addEventListener("click", () => {
  if (targetUrl) chrome.tabs.create({ url: targetUrl });
});
el("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(targetUrl);
    el("copy").textContent = "Copied!";
    setTimeout(() => (el("copy").textContent = "Copy URL"), 1200);
  } catch {}
});

el("tabRendered").addEventListener("click", () => switchTab("rendered"));
el("tabSource").addEventListener("click", () => switchTab("source"));

function switchTab(which) {
  const rendered = which === "rendered";
  el("tabRendered").classList.toggle("active", rendered);
  el("tabSource").classList.toggle("active", !rendered);
  el("frame").hidden = !rendered;
  el("source").hidden = rendered;
}

load();

async function load() {
  const res = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "GET_BODY", url: targetUrl }, (r) => {
      void chrome.runtime.lastError;
      resolve(r);
    });
  });

  const body = res?.body;
  if (!body) {
    el("badge").textContent = "?";
    el("frame").hidden = true;
    el("missing").hidden = false;
    return;
  }

  const status = body.status;
  el("badge").textContent = status;
  el("badge").className =
    "badge " + (status >= 500 ? "b5xx" : status >= 400 && status !== 404 ? "b4xx" : "");
  el("sub").textContent =
    `${status} · ${body.contentType || "unknown type"}` +
    (body.finalUrl && body.finalUrl !== targetUrl ? ` · redirected → ${body.finalUrl}` : "");

  // Source tab
  el("source").textContent = body.html || "(empty response body)";

  // Rendered tab — inject a <base> so the captured page's relative assets resolve.
  const baseHref = body.finalUrl || targetUrl;
  const html = injectBase(body.html || "", baseHref);
  el("frame").srcdoc = html;
}

function injectBase(html, baseHref) {
  const baseTag = `<base href="${escapeAttr(baseHref)}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => m + baseTag);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (m) => m + "<head>" + baseTag + "</head>");
  }
  return baseTag + html;
}

function escapeAttr(s) {
  return String(s).replace(/"/g, "&quot;");
}
