# 404 Finder — Deep Broken Page Crawler

A Chrome/Edge (Manifest V3) browser extension that crawls deep inside a web app,
finds every **404 / broken page**, and lets you **view the broken screen right
inside the extension**.

## What it does

- Starts from whatever site is open in your active tab.
- Crawls same-origin links breadth-first (optionally including subdomains).
- Checks the HTTP status of every internal page **and asset** (images, css, js).
- Records anything `>= 400` (or just `404`, your choice) plus the page it was
  linked from ("found on").
- Stores the actual response body of each broken page so you can **render the
  404 screen** or read its **source** inside a built-in viewer — without leaving
  the extension.

## Install (load unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder (`404Finder`).
4. Pin the extension and open the site you want to audit.

## Usage

1. Navigate to any page of the web app you want to scan.
2. Click the **404 Finder** toolbar icon.
3. Adjust options if needed:
   - **Max pages** — crawl budget (default 300).
   - **Concurrency** — parallel requests (default 6).
   - **All errors** — capture every 4xx + 5xx instead of only 404.
   - **Check assets** — also status-check images/css/js (broken images are
     common 404s).
   - **Include subdomains** — widen scope beyond the exact origin.
4. Click **Start scan**. Watch the live counters (scanned / queue / broken).
5. Each broken entry shows the status, URL, and the page that linked to it.
   Click **View** to open the captured page in the viewer:
   - **Rendered** tab — the broken page rendered in a sandboxed frame.
   - **Source** tab — raw HTML of the response.
   - **Open live ↗** — load the URL directly in a new tab.

## How it works

| File            | Role                                                            |
| --------------- | -------------------------------------------------------------- |
| `manifest.json` | MV3 config, permissions, service worker + popup registration. |
| `background.js` | The crawler engine (runs in the service worker).              |
| `popup.html/css/js` | Controls, live stats, and the broken-page results list.  |
| `viewer.html/css/js` | Renders a captured broken page (rendered + source).     |

The crawler runs in the background service worker and uses `chrome.alarms` to
stay alive during long scans. Results and captured bodies are persisted to
`chrome.storage.local`, so reopening the popup restores the last run.

## Notes & limits

- Requests are sent **with your cookies** (`credentials: include`), so it audits
  pages exactly as your logged-in session sees them. Only scan apps you're
  authorized to test.
- Link discovery is HTML-based (anchors + asset references). Routes that only
  appear after client-side JS navigation may not be discovered automatically —
  visit such a section and re-scan from there if needed.
- "Soft 404s" (pages that return `200` but show an error) are not flagged, since
  they look healthy at the HTTP level.
- Stored response bodies are capped (~1.5 MB each) to respect storage limits.
