// MV3 service worker. Kept deliberately small: it opens the side panel and routes
// deep links (e.g. from new-job emails: <dashboard>/open?job=...) into the panel.

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e));

chrome.runtime.onMessageExternal?.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "earlybird:open-job" && typeof msg.jobId === "string") {
    chrome.storage.session.set({ pendingJobId: msg.jobId }).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

export {};
