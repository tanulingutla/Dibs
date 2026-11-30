// MV3 service worker. Kept deliberately small:
//  1. clicking the toolbar icon opens the side panel;
//  2. deep links from new-job emails (dashboard /open?job=...) are handed to the extension via
//     externally_connectable, and we open that job in the extension's UI;
//  3. auto-apply runs on an alarm (see extension/autopilot.ts) when the user has turned it on.
import { runAutopilot, startAutopilot } from "./extension/autopilot";

startAutopilot();

// "Run now" from the side panel.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || msg?.type !== "dibs:autoapply-now") return false;
  runAutopilot().then((r) => sendResponse({ ok: true, result: r }));
  return true;
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e));

chrome.runtime.onMessageExternal.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "earlybird:ping") {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }
  if (msg?.type === "earlybird:open-job" && typeof msg.jobId === "string" && msg.jobId.length < 500) {
    const url = chrome.runtime.getURL(`sidepanel.html?tab=radar&job=${encodeURIComponent(msg.jobId)}`);
    chrome.tabs.create({ url }).then(() => sendResponse({ ok: true }));
    return true; // async response
  }
  return false;
});

