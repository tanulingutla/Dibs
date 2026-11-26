// MV3 service worker. Kept deliberately small:
//  1. clicking the toolbar icon opens the side panel;
//  2. deep links from new-job emails (dashboard /open?job=...) are handed to the extension via
//     externally_connectable, and we open that job in the extension's UI.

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

export {};
