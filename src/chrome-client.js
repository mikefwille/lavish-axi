/* global EventSource, document, location, window */

const sessionDataElement = document.getElementById("lavish-session");
const sessionData = JSON.parse(sessionDataElement?.textContent || "{}");
const key = String(sessionData.key || "");
const filePath = String(sessionData.file || "");
const queueStorageKey = "lavish-axi:queued:" + key;
const internalQueueKeyField = "_lavishQueueKey";
const initialChat = Array.isArray(sessionData.initialChat) ? sessionData.initialChat : [];

const frame = /** @type {HTMLIFrameElement} */ (document.getElementById("artifact"));
const annotationPills = /** @type {HTMLDivElement} */ (document.getElementById("annotationPills"));
const chatLog = /** @type {HTMLDivElement} */ (document.getElementById("chatLog"));
const chatInput = /** @type {HTMLTextAreaElement} */ (document.getElementById("chatInput"));
const sendButton = /** @type {HTMLButtonElement} */ (document.getElementById("send"));
const sendCaret = /** @type {HTMLButtonElement} */ (document.getElementById("sendCaret"));
const sendActions = /** @type {HTMLDivElement} */ (document.getElementById("sendActions"));
const sendMenu = /** @type {HTMLDivElement} */ (document.getElementById("sendMenu"));
const sendFromMenuButton = /** @type {HTMLButtonElement} */ (document.getElementById("sendFromMenu"));
const sendAndEndButton = /** @type {HTMLButtonElement} */ (document.getElementById("sendAndEnd"));
const annotationSwitch = /** @type {HTMLButtonElement} */ (document.getElementById("annotation"));
const moreWrap = /** @type {HTMLDivElement} */ (document.getElementById("moreWrap"));
const moreButton = /** @type {HTMLButtonElement} */ (document.getElementById("moreButton"));
const moreMenu = /** @type {HTMLDivElement} */ (document.getElementById("moreMenu"));
const reloadArtifactButton = /** @type {HTMLButtonElement} */ (document.getElementById("reloadArtifact"));
const copySnapshotButton = /** @type {HTMLButtonElement} */ (document.getElementById("copySnapshot"));
const exportArtifactButton = /** @type {HTMLButtonElement} */ (document.getElementById("exportArtifact"));
const shareArtifactButton = /** @type {HTMLButtonElement} */ (document.getElementById("shareArtifact"));
const shareDialog = /** @type {HTMLDivElement} */ (document.getElementById("shareDialog"));
const shareForm = /** @type {HTMLFormElement} */ (document.getElementById("shareForm"));
const shareCloseButton = /** @type {HTMLButtonElement} */ (document.getElementById("shareClose"));
const shareCancelButton = /** @type {HTMLButtonElement} */ (document.getElementById("shareCancel"));
const sharePublishButton = /** @type {HTMLButtonElement} */ (document.getElementById("sharePublish"));
const sharePasswordInput = /** @type {HTMLInputElement} */ (document.getElementById("sharePassword"));
const shareStatus = /** @type {HTMLDivElement} */ (document.getElementById("shareStatus"));
const shareResult = /** @type {HTMLDivElement} */ (document.getElementById("shareResult"));
const shareUrlInput = /** @type {HTMLInputElement} */ (document.getElementById("shareUrl"));
const shareUpdateKeyInput = /** @type {HTMLInputElement} */ (document.getElementById("shareUpdateKey"));
const copyShareUrlButton = /** @type {HTMLButtonElement} */ (document.getElementById("copyShareUrl"));
const copyUpdateKeyButton = /** @type {HTMLButtonElement} */ (document.getElementById("copyUpdateKey"));
const endButton = /** @type {HTMLButtonElement} */ (document.getElementById("end"));
const copyPathButton = /** @type {HTMLButtonElement} */ (document.getElementById("copyPath"));
const copyHint = /** @type {HTMLSpanElement} */ (document.getElementById("copyHint"));
const copyHintText = /** @type {HTMLSpanElement} */ (document.getElementById("copyHintText"));
const presenceBanner = /** @type {HTMLDivElement} */ (document.getElementById("presenceBanner"));
const endedOverlay = /** @type {HTMLDivElement} */ (document.getElementById("endedOverlay"));
const layoutGateOverlay = /** @type {HTMLDivElement} */ (document.getElementById("layoutGateOverlay"));
const layoutGateTitle = /** @type {HTMLDivElement} */ (document.getElementById("layoutGateTitle"));
const layoutGateCopy = /** @type {HTMLParagraphElement} */ (document.getElementById("layoutGateCopy"));
const layoutGateAction = /** @type {HTMLButtonElement} */ (document.getElementById("layoutGateAction"));
const layoutIssueBanner = /** @type {HTMLDivElement} */ (document.getElementById("layoutIssueBanner"));
const sendHint = /** @type {HTMLSpanElement} */ (document.getElementById("sendHint"));
const playAllButton = /** @type {HTMLButtonElement} */ (document.getElementById("playAllButton"));
const readModeSwitch = /** @type {HTMLButtonElement} */ (document.getElementById("readModeSwitch"));
const readLabel = /** @type {HTMLSpanElement} */ (document.getElementById("readLabel"));
const readSettingsWrap = /** @type {HTMLDivElement} */ (document.getElementById("readSettingsWrap"));
const readSettingsButton = /** @type {HTMLButtonElement} */ (document.getElementById("readSettingsButton"));
const readMenu = /** @type {HTMLDivElement} */ (document.getElementById("readMenu"));
const readVoice = /** @type {HTMLSelectElement} */ (document.getElementById("readVoice"));
const readApiKey = /** @type {HTMLInputElement} */ (document.getElementById("readApiKey"));
const readApiKeySave = /** @type {HTMLButtonElement} */ (document.getElementById("readApiKeySave"));
const readApiKeyClear = /** @type {HTMLButtonElement} */ (document.getElementById("readApiKeyClear"));
const readStatus = /** @type {HTMLDivElement} */ (document.getElementById("readStatus"));
const artifactSrc = frame.dataset.artifactSrc || frame.getAttribute?.("data-artifact-src") || frame.src || "";

const readApiKeyStorageKey = "lavish-axi:read:apiKey";
const readVoiceStorageKey = "lavish-axi:read:voice";
const readTtsModel = "eleven_multilingual_v2";
const readOutputFormat = "mp3_44100_128";
// ElevenLabs per-request character ceiling — the only place a single object is
// split into several sub-requests (report §6). Mirrors READER_HARD_MAX_CHARS.
const readHardMaxChars = 10000;
const readCacheLimit = 6;
let readState = "idle";
// Reader mode: per-object play buttons + a Play-all sequencer replace the retired
// whole-document toggle. The chrome still owns the key and the ElevenLabs fetch.
let readModeOn = false;
// Ordered object list reported by the SDK (for Play-all + prefetch).
/** @type {{ id: string, wordCount: number }[]} */
let readObjectOrder = [];
// id of the object whose audio the SDK's single audio element currently holds.
let readActiveObjectId = "";
// objectId we are awaiting a lavish:readReady for after posting a play `prepare`.
let readPlayPendingId = "";
// Identity (voice + object text) of the audio the SDK currently holds, so an
// unchanged replay of the active object resumes instead of re-hitting ElevenLabs.
let readLoadedSignature = "";
// True while a streaming fetch is in flight, so a mid-stream pause can resume the
// already-buffered audio instead of kicking off (and re-charging) a new stream.
let readStreamActive = false;
/** @type {AbortController | null} */
let readFetchAbort = null;
/** @type {AbortController | null} */
let readPrefetchAbort = null;
// Per-object audio cache: replays and Play-all warm starts stream from here instead
// of re-charging ElevenLabs. Bounded LRU by insertion order.
/** @type {Map<string, { signature: string, chunks: { audio_base64: string, alignment: unknown }[], done: boolean }>} */
const readAudioCache = new Map();
// Play-all sequencer state.
let readPlayAll = false;
let readPlayAllIndex = 0;
let readPlayAllPending = false;

const queued = loadQueuedPrompts();
let annotation = true;
let ended = false;
let agentPresence = "waiting";
let pendingSnapshot = "";
const layoutGateEnabled = sessionData.layoutGateEnabled !== false;
const configuredLayoutGateMaxHoldMs = Number(sessionData.layoutGateMaxHoldMs);
const layoutGateMaxHoldMs =
  Number.isFinite(configuredLayoutGateMaxHoldMs) && configuredLayoutGateMaxHoldMs > 0
    ? Math.min(configuredLayoutGateMaxHoldMs, 60_000)
    : 12_000;
let layoutGateVisible = false;
let layoutGateArmed = false;
let layoutGateManuallyBypassed = !layoutGateEnabled;
let layoutGateCycle = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let layoutGateTimer;
const snapshotRequests = [];
let endAfterSubmit = false;
let workingBubble = null;
let submitQueuedPromise = null;
let submitQueuedAgain = false;
let lastScroll = { x: 0, y: 0 };
/** @type {ReturnType<typeof setTimeout> | undefined} */
let copyHintTimer;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let sendHintTimer;

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

function loadQueuedPrompts() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(queueStorageKey) || "[]");
    return Array.isArray(parsed) ? parsed.filter((prompt) => prompt && typeof prompt === "object") : [];
  } catch {
    return [];
  }
}

function persistQueuedPrompts() {
  try {
    if (queued.length) {
      sessionStorage.setItem(queueStorageKey, JSON.stringify(queued));
    } else {
      sessionStorage.removeItem(queueStorageKey);
    }
  } catch {
    // The in-memory queue still works if browser storage is unavailable.
  }
}

function render() {
  annotationPills.innerHTML = queued
    .map(
      (prompt, index) =>
        '<div class="pill-wrap"><div class="pill"><span class="pill-preview">' +
        escapeHtml(prompt.prompt) +
        '</span><button class="pill-close" type="button" aria-label="Remove queued prompt" data-index="' +
        index +
        '"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" focusable="false"><path d="M1 1L9 9M9 1L1 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div><div class="pill-tooltip">' +
        (prompt.selector
          ? '<div class="tooltip-label">Target</div><div class="pill-tooltip-target">' +
            escapeHtml(prompt.selector) +
            "</div>"
          : "") +
        '<div class="tooltip-label">Prompt</div><div class="pill-tooltip-prompt">' +
        escapeHtml(prompt.prompt) +
        "</div></div></div>",
    )
    .join("");

  for (const button of annotationPills.querySelectorAll(".pill-close")) {
    const closeButton = /** @type {HTMLButtonElement} */ (button);
    closeButton.addEventListener("click", (event) => removeQueuedPrompt(Number(closeButton.dataset.index), event));
  }
  updateSendState();
}

function updateSendState() {
  sendButton.disabled = ended || agentPresence === "working";
  sendCaret.disabled = ended || agentPresence === "working";
  sendFromMenuButton.disabled = sendButton.disabled;
}

function showSendHint() {
  sendHint.hidden = false;
  clearTimeout(sendHintTimer);
  sendHintTimer = setTimeout(() => {
    sendHint.hidden = true;
  }, 2600);
  chatInput.focus();
}

function hideSendHint() {
  clearTimeout(sendHintTimer);
  sendHint.hidden = true;
}

function setMenuOpen(button, menu, open) {
  menu.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

function closeMenus() {
  setMenuOpen(moreButton, moreMenu, false);
  setMenuOpen(sendCaret, sendMenu, false);
  if (readSettingsButton && readMenu) setMenuOpen(readSettingsButton, readMenu, false);
}

function toggleMenu(button, menu) {
  const open = menu.hidden;
  closeMenus();
  setMenuOpen(button, menu, open);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the textarea-based fallback below.
  }
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.appendChild(helper);
  helper.select();
  document.execCommand("copy");
  helper.remove();
  return true;
}

function addChat(role, text) {
  if (!text) return;

  const el = document.createElement("div");
  el.className = "bubble " + role;
  el.innerHTML = "<small>" + (role === "agent" ? "Agent" : "You") + "</small><div>" + escapeHtml(text) + "</div>";
  chatLog.appendChild(el);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function syncChat(chat) {
  for (const el of [...chatLog.querySelectorAll(".bubble.user,.bubble.agent:not(.agent-working)")]) {
    el.remove();
  }

  for (const item of chat) addChat(item.role, item.text);
  if (workingBubble) chatLog.appendChild(workingBubble);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function setAgentPresence(state) {
  agentPresence = state === "listening" || state === "working" ? state : "waiting";
  updateSendState();
  if (presenceBanner) presenceBanner.hidden = ended || agentPresence !== "waiting";

  if (agentPresence !== "working") {
    if (workingBubble) workingBubble.remove();
    workingBubble = null;
    return;
  }

  if (!workingBubble) {
    workingBubble = document.createElement("div");
    workingBubble.className = "bubble agent agent-working";
    workingBubble.innerHTML = '<span class="spinner"></span><span>Working...</span>';
    chatLog.appendChild(workingBubble);
  }
  chatLog.scrollTop = chatLog.scrollHeight;
}

function removeQueuedPrompt(index, event) {
  if (event) event.stopPropagation();
  queued.splice(index, 1);
  persistQueuedPrompts();
  render();
}

function promptQueueKey(prompt) {
  return prompt && typeof prompt[internalQueueKeyField] === "string" ? prompt[internalQueueKeyField].trim() : "";
}

function enqueuePrompt(prompt) {
  if (!prompt || typeof prompt !== "object") return;

  const queueKey = promptQueueKey(prompt);
  if (queueKey) {
    const index = queued.findIndex((item) => promptQueueKey(item) === queueKey);
    if (index !== -1) {
      queued[index] = prompt;
    } else {
      queued.push(prompt);
    }
  } else {
    queued.push(prompt);
  }

  persistQueuedPrompts();
  render();
}

function stripInternalPromptFields(prompt) {
  if (!prompt || typeof prompt !== "object") return prompt;
  const clean = { ...prompt };
  delete clean[internalQueueKeyField];
  return clean;
}

function postToFrame(message) {
  if (frame.contentWindow) frame.contentWindow.postMessage(message, "*");
}

function requestSnapshot(action) {
  snapshotRequests.push(action);
  postToFrame({ type: "lavish:requestSnapshot" });
}

function sendQueued(endAfter) {
  if (ended || agentPresence === "working") return;
  closeMenus();

  const text = chatInput.value.trim();
  if (text) {
    queued.push({ uid: "", prompt: text, selector: "", tag: "message", text: "Freeform message" });
    persistQueuedPrompts();
    addChat("user", text);
    chatInput.value = "";
    render();
  }
  if (!queued.length) {
    if (endAfter) {
      endSession();
    } else {
      showSendHint();
    }
    return;
  }
  hideSendHint();

  if (endAfter) endAfterSubmit = true;
  requestSnapshot("submit");
}

async function submitQueued() {
  if (submitQueuedPromise) {
    submitQueuedAgain = true;
    return submitQueuedPromise;
  }

  let succeeded = false;
  submitQueuedPromise = submitQueuedOnce();
  try {
    const result = await submitQueuedPromise;
    succeeded = true;
    return result;
  } finally {
    submitQueuedPromise = null;
    const shouldSubmitAgain = submitQueuedAgain;
    submitQueuedAgain = false;
    if (!succeeded) {
      endAfterSubmit = false;
    } else if (!ended && shouldSubmitAgain) {
      if (queued.length) {
        submitQueued();
      } else if (endAfterSubmit) {
        endAfterSubmit = false;
        endSession();
      }
    }
  }
}

async function submitQueuedOnce() {
  const prompts = queued.slice();
  const shouldEndSession = endAfterSubmit;
  const body = { prompts: prompts.map(stripInternalPromptFields), domSnapshot: pendingSnapshot };
  if (shouldEndSession) body.endSession = true;
  const response = await fetch("/api/" + key + "/prompts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("failed to submit queued prompts");
  for (const prompt of prompts) {
    const index = queued.indexOf(prompt);
    if (index !== -1) queued.splice(index, 1);
  }
  persistQueuedPrompts();
  render();
  if (shouldEndSession) {
    endAfterSubmit = false;
    markSessionEnded();
    return;
  }
  if (agentPresence === "listening") setAgentPresence("working");
}

function normalizeLayoutWarningsPayload(value) {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];
}

function isErrorLayoutWarning(warning) {
  return String(warning?.severity || "").toLowerCase() === "error";
}

function setLayoutIssueBanner(visible, text = "This surface may have layout issues. Your agent has been notified.") {
  if (!layoutIssueBanner) return;
  layoutIssueBanner.textContent = text;
  layoutIssueBanner.hidden = !visible;
}

function clearLayoutGateTimer() {
  if (layoutGateTimer) clearTimeout(layoutGateTimer);
  layoutGateTimer = undefined;
}

function setLayoutGateCard(state) {
  if (!layoutGateTitle || !layoutGateCopy) return;

  if (state === "held") {
    layoutGateTitle.innerHTML = "Fixing a layout issue...";
    layoutGateCopy.textContent =
      "The real browser found overflow or overlapping content. Your agent has been notified and this will reveal after the next clean reload.";
    return;
  }

  layoutGateTitle.innerHTML = "Checking layout.<br>One moment.";
  layoutGateCopy.textContent = "Lavish is waiting for fonts and final geometry before revealing this artifact.";
}

function setLayoutGateActive(active) {
  layoutGateVisible = active;
  if (layoutGateOverlay) layoutGateOverlay.hidden = !active;
  document.body?.classList?.toggle("layout-gate-active", active);
}

function revealLayoutGate({ showBanner = false, bannerText = undefined } = {}) {
  clearLayoutGateTimer();
  layoutGateArmed = false;
  setLayoutGateActive(false);
  setLayoutIssueBanner(showBanner, bannerText);
}

function forceRevealLayoutGate(reason) {
  if (!layoutGateEnabled || ended) return;
  if (reason === "manual") layoutGateManuallyBypassed = true;
  const bannerText =
    reason === "timeout"
      ? "This surface may have layout issues. Lavish revealed it after the safety timeout so review is never blocked."
      : "This surface may have layout issues. You chose to show it before the layout check passed.";
  revealLayoutGate({ showBanner: true, bannerText });
}

function startLayoutGateCycle() {
  if (!layoutGateEnabled || layoutGateManuallyBypassed || ended) return;

  layoutGateCycle += 1;
  layoutGateArmed = true;
  setLayoutIssueBanner(false);
  setLayoutGateCard("checking");
  setLayoutGateActive(true);
  clearLayoutGateTimer();

  const cycle = layoutGateCycle;
  layoutGateTimer = setTimeout(() => {
    if (cycle !== layoutGateCycle || !layoutGateVisible || ended) return;
    forceRevealLayoutGate("timeout");
  }, layoutGateMaxHoldMs);
  layoutGateTimer?.unref?.();
}

function handleLayoutWarningsForGate(layoutWarnings) {
  const warnings = normalizeLayoutWarningsPayload(layoutWarnings);
  const hasErrors = warnings.some(isErrorLayoutWarning);

  if (!layoutGateEnabled) return;

  if (layoutGateManuallyBypassed) {
    setLayoutIssueBanner(hasErrors);
    return;
  }

  if (!layoutGateArmed && !layoutGateVisible) return;

  if (!hasErrors) {
    revealLayoutGate();
    return;
  }

  setLayoutGateCard("held");
  setLayoutGateActive(true);
}

function initializeLayoutGate() {
  if (!layoutGateEnabled) {
    setLayoutGateActive(false);
    setLayoutIssueBanner(false);
    return;
  }

  if (layoutGateAction) layoutGateAction.onclick = () => forceRevealLayoutGate("manual");
  startLayoutGateCycle();
}

async function submitLayoutWarnings(layoutWarnings) {
  const response = await fetch("/api/" + key + "/layout-warnings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ layout_warnings: normalizeLayoutWarningsPayload(layoutWarnings) }),
  });
  if (!response.ok) throw new Error("failed to submit layout warnings");
}

async function endSession() {
  if (ended) return;
  const response = await fetch("/api/" + key + "/end", { method: "POST" });
  if (!response.ok) throw new Error("failed to end session");
  markSessionEnded();
}

function markSessionEnded() {
  if (ended) return;
  ended = true;
  closeMenus();
  annotationSwitch.disabled = true;
  moreButton.disabled = true;
  chatInput.disabled = true;
  updateSendState();
  if (presenceBanner) presenceBanner.hidden = true;
  layoutGateManuallyBypassed = true;
  revealLayoutGate();
  if (readModeSwitch) readModeSwitch.disabled = true;
  postToFrame({ type: "lavish:setMode", mode: "explore" });
  postToFrame({ type: "lavish:read", action: "stop" });
  if (readFetchAbort) readFetchAbort.abort();
  if (readPrefetchAbort) readPrefetchAbort.abort();
  stopPlayAll();
  readPlayPendingId = "";
  readActiveObjectId = "";
  readStreamActive = false;
  readLoadedSignature = "";
  if (playAllButton) playAllButton.disabled = true;
  if (readSettingsButton) readSettingsButton.disabled = true;
  readState = "idle";
  updateReadUi("idle");
  endedOverlay.hidden = false;
}

function copyFilePath() {
  copyText(filePath);
  copyHint.classList.add("copied");
  copyHintText.textContent = "Copied";
  clearTimeout(copyHintTimer);
  copyHintTimer = setTimeout(() => {
    copyHint.classList.remove("copied");
    copyHintText.textContent = "Copy";
  }, 1600);
}

function copyDomSnapshot() {
  closeMenus();
  requestSnapshot("copy");
}

function exportFileName() {
  const base = (filePath.split(/[\\/]/).pop() || "artifact.html").replace(/\.html?$/i, "");
  return (base || "artifact") + ".export.html";
}

function setExportLabel(text) {
  const label = exportArtifactButton.querySelector("span");
  if (label) label.textContent = text;
}

function unresolvedAssetText(count) {
  return count === 1 ? "1 unresolved asset" : `${count} unresolved assets`;
}

function noticeText(count) {
  return count === 1 ? "1 notice" : `${count} notices`;
}

function exportWarningText(unresolvedCount, noticeCount) {
  if (unresolvedCount > 0 && noticeCount > 0) {
    return `${unresolvedAssetText(unresolvedCount)} and ${noticeText(noticeCount)}`;
  }
  if (unresolvedCount > 0) return unresolvedAssetText(unresolvedCount);
  return noticeText(noticeCount);
}

async function exportArtifact() {
  // The bundle inlines local assets server-side, so it can take a moment - keep the menu open
  // and narrate progress in place instead of closing it and leaving the user with no feedback.
  exportArtifactButton.disabled = true;
  setExportLabel("Exporting...");
  try {
    const response = await fetch("/api/" + key + "/export");
    if (!response.ok) throw new Error("export failed");
    const warningCount = Number(response.headers.get("x-lavish-export-warning-count") || "0");
    const noticeCount = Number(response.headers.get("x-lavish-export-notice-count") || "0");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFileName();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (warningCount > 0 || noticeCount > 0) {
      setExportLabel(`Exported with ${exportWarningText(warningCount, noticeCount)}`);
    } else {
      setExportLabel("Export standalone HTML");
      closeMenus();
    }
  } catch {
    setExportLabel("Export failed - retry");
  } finally {
    exportArtifactButton.disabled = false;
  }
}

function openShareDialog() {
  closeMenus();
  shareDialog.hidden = false;
  shareStatus.textContent = "";
  shareStatus.classList.remove("error");
  shareResult.hidden = true;
  sharePasswordInput.value = "";
  sharePasswordInput.focus();
}

function closeShareDialog() {
  shareDialog.hidden = true;
}

async function copyToButton(value, button, label) {
  await copyText(value);
  button.textContent = "Copied";
  setTimeout(() => {
    button.textContent = label;
  }, 1200);
}

async function publishShare(event) {
  event.preventDefault();
  sharePublishButton.disabled = true;
  shareStatus.classList.remove("error");
  shareStatus.textContent = "Publishing to ht-ml.app...";
  shareResult.hidden = true;
  const password = sharePasswordInput.value.trim();
  const passwordProtected = Boolean(password);
  try {
    const response = await fetch("/api/" + key + "/share", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(password ? { password } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "publish failed");
    shareUrlInput.value = data.url || "";
    shareUpdateKeyInput.value = data.update_key || "";
    const unresolvedAssets = Array.isArray(data.unresolved_local_assets) ? data.unresolved_local_assets : [];
    const notices = Array.isArray(data.notices) ? data.notices : [];
    const warningCount = unresolvedAssets.length;
    const noticeCount = notices.length;
    const noticeSummary = noticeCount ? noticeText(noticeCount) : "";
    shareStatus.textContent =
      warningCount > 0
        ? `Published with ${warningCount === 1 ? "1 unresolved local asset" : `${warningCount} unresolved local assets`}${noticeSummary ? ` and ${noticeSummary}` : ""}.${passwordProtected ? " This page is PASSWORD-PROTECTED; viewers also need the password." : ""}`
        : noticeCount > 0
          ? `Published with ${noticeSummary}.${passwordProtected ? " This page is PASSWORD-PROTECTED; viewers also need the password." : ""}`
          : passwordProtected
            ? "Published. This page is PASSWORD-PROTECTED; viewers also need the password."
            : "Published. Anyone with the link can view this page.";
    shareResult.hidden = false;
    shareUrlInput.focus();
    shareUrlInput.select();
  } catch (error) {
    shareStatus.classList.add("error");
    shareStatus.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    sharePublishButton.disabled = false;
  }
}

function resetFrame() {
  startLayoutGateCycle();
  // The iframe is sandboxed, so reload by resetting the iframe URL from chrome.
  frame.src = artifactSrc || frame.src;
}

function loadFrame() {
  if (artifactSrc) frame.src = artifactSrc;
}

function reloadArtifact() {
  closeMenus();
  resetFrame();
}

async function reloadAfterServerRestart() {
  let sawOutage = false;
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    try {
      const res = await fetch("/health", { cache: "no-store" });
      if (sawOutage && res.ok) {
        location.reload();
        return;
      }
    } catch {
      sawOutage = true;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  location.reload();
}

// --- Read aloud --------------------------------------------------------------
// The chrome owns the play/pause control, the ElevenLabs API key, and the voice
// (it can use localStorage; the sandboxed artifact iframe has an opaque origin and
// cannot). Crucially, the CHROME performs the ElevenLabs fetch so the key never
// enters the artifact frame — artifact-authored JS could otherwise listen for the
// postMessage and exfiltrate it. The SDK inside the iframe only tokenizes the
// article, reports its reading-order text back to us, and plays the audio +
// highlights the words from the alignment we send down. Play flow:
//   chrome: prepare ─▶ SDK tokenizes ─▶ readReady{speechText}
//   chrome: fetch ElevenLabs with the key ─▶ load{audioBase64, alignment} ─▶ SDK plays
// A replay of unchanged text/voice resumes the SDK's existing audio instead of
// re-fetching.

function readLocalStorage(storageKey) {
  try {
    return localStorage.getItem(storageKey) || "";
  } catch {
    return "";
  }
}

function writeLocalStorage(storageKey, value) {
  try {
    if (value) localStorage.setItem(storageKey, value);
    else localStorage.removeItem(storageKey);
  } catch {
    // Persistence is best-effort; the control still works for this session.
  }
}

function getReadApiKey() {
  return readLocalStorage(readApiKeyStorageKey).trim();
}

function getReadVoiceId() {
  return readLocalStorage(readVoiceStorageKey).trim() || (readVoice ? readVoice.value : "");
}

function setReadStatus(text, kind) {
  if (!readStatus) return;
  readStatus.textContent = text || "";
  readStatus.classList.toggle("error", kind === "error");
}

const readLabels = {
  idle: "Play all",
  loading: "Loading...",
  playing: "Pause",
  paused: "Resume",
  ended: "Play all",
  error: "Play all",
};

function updateReadUi(state, error) {
  if (!playAllButton) return;
  playAllButton.dataset.state = state;
  if (readLabel) readLabel.textContent = readLabels[state] || "Play all";
  if (state === "error" && error) setReadStatus(String(error), "error");
  else if (state === "loading") setReadStatus("Generating audio...");
  else if (state === "playing" || state === "paused" || state === "idle") setReadStatus("");
}

function currentChromeMode() {
  return readModeOn ? "read" : annotation ? "annotate" : "explore";
}

// The three top-bar modes are mutually exclusive: Annotate and Read cannot both be
// on. The chrome owns which is active and tells the SDK via lavish:setMode.
function setChromeMode(mode) {
  const next = mode === "annotate" ? "annotate" : mode === "read" ? "read" : "explore";
  annotation = next === "annotate";
  readModeOn = next === "read";
  annotationSwitch.setAttribute("aria-pressed", String(annotation));
  if (readModeSwitch) readModeSwitch.setAttribute("aria-pressed", String(readModeOn));
  postToFrame({ type: "lavish:setMode", mode: next });

  if (readModeOn) {
    // Ask the SDK to detect the artifact's objects so Play-all + prefetch have a list.
    postToFrame({ type: "lavish:read", action: "listObjects" });
  } else {
    // Leaving Read mode stops any per-object playback and prefetch.
    stopPlayAll();
    postToFrame({ type: "lavish:read", action: "stop" });
    if (readFetchAbort) readFetchAbort.abort();
    if (readPrefetchAbort) readPrefetchAbort.abort();
    readStreamActive = false;
    readActiveObjectId = "";
    readLoadedSignature = "";
    readPlayPendingId = "";
    if (readState !== "idle") {
      readState = "idle";
      updateReadUi("idle");
    }
  }
}

function openReadSettingsForKey() {
  closeMenus();
  setMenuOpen(readSettingsButton, readMenu, true);
  setReadStatus("Add your ElevenLabs API key to start.", "error");
  readApiKey?.focus();
}

function readSignatureFor(speechText) {
  return JSON.stringify([getReadVoiceId(), speechText]);
}

// LRU cache of per-object audio so replays and Play-all warm starts stream from
// memory instead of re-charging ElevenLabs (report §7).
function rememberReadCache(id, entry) {
  readAudioCache.delete(id);
  readAudioCache.set(id, entry);
  while (readAudioCache.size > readCacheLimit) {
    const oldest = readAudioCache.keys().next().value;
    if (oldest === undefined || oldest === readActiveObjectId) break;
    readAudioCache.delete(oldest);
  }
}

function touchReadCache(id) {
  const entry = readAudioCache.get(id);
  if (entry) {
    readAudioCache.delete(id);
    readAudioCache.set(id, entry);
  }
}

// User asked to play object `id` (via a hover play button or the Play-all
// sequencer). Resume it in place if it's the paused active object; otherwise ask
// the SDK to tokenize it and report its text, and we decide resume vs stream on
// lavish:readReady. The key stays in the chrome.
function playObject(id) {
  if (ended || !id) return;
  if (!getReadApiKey()) {
    openReadSettingsForKey();
    return;
  }
  if (id === readActiveObjectId && readState === "paused" && (readStreamActive || readLoadedSignature)) {
    postToFrame({ type: "lavish:read", action: "play" });
    return;
  }
  if (id === readActiveObjectId && (readState === "playing" || readState === "loading")) return;

  readPlayPendingId = id;
  updateReadUi("loading");
  postToFrame({ type: "lavish:read", action: "prepare", objectId: id });
}

// The SDK reported an object's reading-order text in response to our play `prepare`.
// Resume if the SDK already holds this object's audio; otherwise stream it.
async function onReadReady(objectId, speechText, wordCount) {
  if (readPlayPendingId !== objectId) return; // stale / superseded
  readPlayPendingId = "";

  const signature = readSignatureFor(speechText);
  if (objectId === readActiveObjectId && signature === readLoadedSignature) {
    postToFrame({ type: "lavish:read", action: "play" });
    return;
  }
  await deliverObjectStream(objectId, speechText, wordCount, signature);
  if (readPlayAll) prefetchNextObject();
}

// Stream object `objectId`'s audio to the SDK: warm-start from the cache when we
// have it, else fetch from ElevenLabs (splitting a >10k object into sub-requests),
// forwarding only audio + alignment down and caching single-request objects.
async function deliverObjectStream(objectId, speechText, wordCount, signature) {
  if (!getReadApiKey()) {
    updateReadUi("error", "Add your ElevenLabs API key to start.");
    return;
  }
  if (!speechText || !speechText.trim() || !wordCount) {
    updateReadUi("error", "No readable text found in this section.");
    return;
  }

  const cached = readAudioCache.get(objectId);
  if (cached && cached.done && cached.signature === signature) {
    readActiveObjectId = objectId;
    readLoadedSignature = signature;
    updateReadUi("loading");
    postToFrame({ type: "lavish:read", action: "streamBegin", objectId });
    for (const chunk of cached.chunks) {
      postToFrame({
        type: "lavish:read",
        action: "streamChunk",
        audioBase64: chunk.audio_base64,
        alignment: chunk.alignment,
      });
    }
    postToFrame({ type: "lavish:read", action: "streamEnd" });
    touchReadCache(objectId);
    return;
  }

  if (readFetchAbort) readFetchAbort.abort();
  const controller = new AbortController();
  readFetchAbort = controller;
  readActiveObjectId = objectId;
  readLoadedSignature = "";
  readStreamActive = true;
  // Oversized objects go out as several sub-requests and are not cached (rare path).
  const cacheable = speechText.length <= readHardMaxChars;
  const entry = cacheable ? { signature, chunks: [], done: false } : null;
  if (entry) rememberReadCache(objectId, entry);
  updateReadUi("loading");
  postToFrame({ type: "lavish:read", action: "streamBegin", objectId });

  try {
    await streamElevenLabsForObject(speechText, controller.signal, (chunk) => {
      if (controller.signal.aborted) return;
      if (entry) entry.chunks.push({ audio_base64: chunk.audio_base64, alignment: chunk.alignment });
      // Only audio + alignment cross into the artifact frame — never the key.
      postToFrame({
        type: "lavish:read",
        action: "streamChunk",
        audioBase64: chunk.audio_base64,
        alignment: chunk.alignment,
      });
    });
    if (controller.signal.aborted) return;
    postToFrame({ type: "lavish:read", action: "streamEnd" });
    if (entry) entry.done = true;
    readLoadedSignature = signature;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return;
    readAudioCache.delete(objectId);
    readLoadedSignature = "";
    const message = error instanceof Error ? error.message : String(error);
    postToFrame({ type: "lavish:read", action: "streamError", error: message });
    updateReadUi("error", message);
  } finally {
    if (readFetchAbort === controller) readFetchAbort = null;
    readStreamActive = false;
  }
}

// Mirror of read-aloud.js `splitSpeechForRequests` (the chrome script is served
// standalone and can't import it): split one oversized object's speech into
// whole-word, sentence-preferring sub-request slices under `maxChars`.
function splitSpeechForRequestsLocal(text, maxChars) {
  const source = text == null ? "" : String(text);
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 10000;
  if (source.length <= limit) return source.trim() ? [source.trim()] : [];
  const slices = [];
  let rest = source;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    let cut = -1;
    const sentenceRe = /[.!?…]["')\]]?\s/g;
    let match;
    while ((match = sentenceRe.exec(window)) !== null) cut = match.index + match[0].length - 1;
    if (cut <= 0) cut = window.slice(0, limit).lastIndexOf(" ");
    if (cut <= 0) cut = limit;
    const head = rest.slice(0, cut).trim();
    if (head) slices.push(head);
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  const tail = rest.trim();
  if (tail) slices.push(tail);
  return slices;
}

// Shift an alignment's character times by `offset` seconds so a later sub-request's
// audio (appended after prior slices) highlights at the right absolute time.
function shiftAlignment(alignment, offset) {
  if (!offset || !alignment) return alignment;
  const shift = (arr) => (Array.isArray(arr) ? arr.map((t) => t + offset) : arr);
  return {
    ...alignment,
    character_start_times_seconds: shift(alignment.character_start_times_seconds),
    character_end_times_seconds: shift(alignment.character_end_times_seconds),
  };
}

// Fetch + stream one object's audio. A normal object is one request; an object over
// the 10k ceiling becomes several sequential sub-requests concatenated gaplessly,
// with a slice-boundary flush and a running time offset so the words stay in sync.
async function streamElevenLabsForObject(speechText, signal, onChunk) {
  const slices = splitSpeechForRequestsLocal(speechText, readHardMaxChars);
  if (slices.length <= 1) {
    await streamOneElevenLabsRequest(slices[0] || speechText, signal, (raw) => {
      onChunk({ audio_base64: raw.audio_base64, alignment: raw.alignment || raw.normalized_alignment });
    });
    return;
  }
  let timeOffset = 0;
  for (let i = 0; i < slices.length; i++) {
    let sliceMaxEnd = 0;
    await streamOneElevenLabsRequest(slices[i], signal, (raw) => {
      const alignment = raw.alignment || raw.normalized_alignment;
      if (alignment && Array.isArray(alignment.character_end_times_seconds)) {
        for (const t of alignment.character_end_times_seconds) if (t > sliceMaxEnd) sliceMaxEnd = t;
      }
      onChunk({ audio_base64: raw.audio_base64, alignment: shiftAlignment(alignment, timeOffset) });
    });
    if (signal.aborted) return;
    if (i < slices.length - 1) {
      postToFrame({ type: "lavish:read", action: "streamSlice" });
      timeOffset += sliceMaxEnd;
    }
  }
}

async function streamOneElevenLabsRequest(text, signal, onChunk) {
  const apiKey = getReadApiKey();
  const response = await fetch(
    "https://api.elevenlabs.io/v1/text-to-speech/" +
      encodeURIComponent(getReadVoiceId()) +
      "/stream/with-timestamps?output_format=" +
      readOutputFormat,
    {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ text, model_id: readTtsModel }),
      signal,
    },
  );
  if (!response.ok) {
    let detail = "HTTP " + response.status;
    try {
      const errorBody = await response.json();
      detail = errorBody?.detail?.message || errorBody?.detail || errorBody?.message || detail;
    } catch {
      // Keep the HTTP status fallback if the error body is not JSON.
    }
    throw new Error(String(detail));
  }
  await readElevenLabsStream(response, signal, onChunk);
}

// --- Play all + prefetch -----------------------------------------------------

function onPlayAllClick() {
  if (ended) return;
  if (readState === "playing" || readState === "loading") {
    postToFrame({ type: "lavish:read", action: "pause" });
    return;
  }
  if (readState === "paused" && readActiveObjectId && (readStreamActive || readLoadedSignature)) {
    postToFrame({ type: "lavish:read", action: "play" });
    return;
  }
  startPlayAll(0);
}

function startPlayAll(fromIndex) {
  if (ended) return;
  if (!getReadApiKey()) {
    openReadSettingsForKey();
    return;
  }
  if (!readModeOn) setChromeMode("read");
  if (!readObjectOrder.length) {
    // The object list hasn't arrived yet; request it and start when it does.
    readPlayAllPending = true;
    postToFrame({ type: "lavish:read", action: "listObjects" });
    return;
  }
  readPlayAll = true;
  playObjectAtIndex(Math.max(0, fromIndex || 0));
}

function playObjectAtIndex(index) {
  const obj = readObjectOrder[index];
  if (!obj) {
    stopPlayAll();
    return;
  }
  readPlayAllIndex = index;
  playObject(obj.id);
}

function stopPlayAll() {
  readPlayAll = false;
  readPlayAllPending = false;
  if (readPrefetchAbort) readPrefetchAbort.abort();
}

// When the active object finishes and we're in Play-all, advance to the next.
function maybeAdvancePlayAll(objectId) {
  if (!readPlayAll) return;
  if (objectId && readActiveObjectId && objectId !== readActiveObjectId) return;
  const next = readPlayAllIndex + 1;
  if (next < readObjectOrder.length) playObjectAtIndex(next);
  else stopPlayAll();
}

// Warm the cache for the object after the one now playing, so Play-all's next
// hand-off is instant (report §7). At most one object ahead.
function prefetchNextObject() {
  const next = readObjectOrder[readPlayAllIndex + 1];
  if (!next) return;
  const cached = readAudioCache.get(next.id);
  if (cached && cached.done) return;
  postToFrame({ type: "lavish:read", action: "resolveText", objectId: next.id });
}

// The SDK resolved a prefetch object's text (no playback). Fetch its audio into the
// cache in the background so the Play-all hand-off is a warm start.
async function onReadObjectText(objectId, speechText, wordCount) {
  if (!readPlayAll) return;
  if (!speechText || !speechText.trim() || !wordCount) return;
  if (speechText.length > readHardMaxChars) return; // don't prefetch oversized (sliced) objects
  const signature = readSignatureFor(speechText);
  const existing = readAudioCache.get(objectId);
  if (existing && existing.done && existing.signature === signature) return;

  if (readPrefetchAbort) readPrefetchAbort.abort();
  const controller = new AbortController();
  readPrefetchAbort = controller;
  const entry = { signature, chunks: [], done: false };
  rememberReadCache(objectId, entry);
  try {
    await streamOneElevenLabsRequest(speechText, controller.signal, (raw) => {
      if (controller.signal.aborted) return;
      entry.chunks.push({ audio_base64: raw.audio_base64, alignment: raw.alignment || raw.normalized_alignment });
    });
    if (!controller.signal.aborted) entry.done = true;
  } catch {
    readAudioCache.delete(objectId);
  } finally {
    if (readPrefetchAbort === controller) readPrefetchAbort = null;
  }
}

// Parse ElevenLabs' streamed SSE/NDJSON response, invoking onChunk for each
// decoded JSON object ({ audio_base64, alignment }). Mirrors the reference
// player's tolerant line parser: strips an optional "data:" prefix, ignores
// "[DONE]", and stitches partial-JSON lines across reads.
async function readElevenLabsStream(response, signal, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handleLine = (raw) => {
    let line = raw.trim();
    if (!line) return;
    if (line.startsWith("data:")) line = line.slice(5).trim();
    if (!line || line === "[DONE]") return;
    onChunk(JSON.parse(line));
  };

  while (true) {
    if (signal.aborted) return;
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      try {
        handleLine(line);
      } catch {
        // Partial JSON split across reads: stash it back and wait for more bytes.
        buffer = line + "\n" + buffer;
        break;
      }
    }
  }
  if (buffer.trim()) {
    try {
      handleLine(buffer);
    } catch {
      // A trailing unparseable fragment is ignored, matching the reference player.
    }
  }
}

function initReadControls() {
  if (!playAllButton) return;
  const savedVoice = readLocalStorage(readVoiceStorageKey);
  if (savedVoice && readVoice) readVoice.value = savedVoice;
  if (getReadApiKey()) setReadStatus("Key saved.");
  updateReadUi("idle");

  playAllButton.onclick = onPlayAllClick;
  readSettingsButton.onclick = () => toggleMenu(readSettingsButton, readMenu);
  readApiKeySave.onclick = () => {
    const value = readApiKey.value.trim();
    if (!value) {
      setReadStatus("Enter a key first.", "error");
      return;
    }
    writeLocalStorage(readApiKeyStorageKey, value);
    readApiKey.value = "";
    setReadStatus("Key saved.");
  };
  readApiKeyClear.onclick = () => {
    writeLocalStorage(readApiKeyStorageKey, "");
    readApiKey.value = "";
    setReadStatus("Key cleared.");
  };
  readVoice.onchange = () => writeLocalStorage(readVoiceStorageKey, readVoice.value);
}

window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow) return;

  const msg = event.data || {};
  if (msg.type === "lavish:queuePrompt") {
    enqueuePrompt(msg.prompt);
  }
  if (msg.type === "lavish:readObjects") {
    readObjectOrder = Array.isArray(msg.objects)
      ? msg.objects
          .filter((obj) => obj && obj.id)
          .map((obj) => ({ id: String(obj.id), wordCount: Number(obj.wordCount) || 0 }))
      : [];
    if (readPlayAllPending && readObjectOrder.length) {
      readPlayAllPending = false;
      startPlayAll(0);
    }
  }
  if (msg.type === "lavish:readReady") {
    onReadReady(String(msg.objectId || ""), String(msg.speechText || ""), Number(msg.wordCount) || 0);
  }
  if (msg.type === "lavish:readObjectText") {
    onReadObjectText(String(msg.objectId || ""), String(msg.speechText || ""), Number(msg.wordCount) || 0);
  }
  if (msg.type === "lavish:readControl") {
    if (msg.action === "pause") postToFrame({ type: "lavish:read", action: "pause" });
    else if (msg.action === "play") {
      // A hover play-button click starts a single object; it's not a Play-all run.
      stopPlayAll();
      playObject(String(msg.objectId || ""));
    }
  }
  if (msg.type === "lavish:readState") {
    readState = String(msg.state || "idle");
    updateReadUi(readState, msg.error);
    if (readState === "ended") maybeAdvancePlayAll(String(msg.objectId || ""));
  }
  if (msg.type === "lavish:snapshot") {
    const snapshotAction = snapshotRequests.shift() || "submit";
    if (snapshotAction === "copy") {
      copyText(msg.snapshot || "");
    } else {
      pendingSnapshot = msg.snapshot || "";
      submitQueued();
    }
  }
  if (msg.type === "lavish:scroll") {
    lastScroll = { x: Number(msg.x) || 0, y: Number(msg.y) || 0 };
  }
  if (msg.type === "lavish:layoutWarnings") {
    handleLayoutWarningsForGate(msg.layout_warnings);
    submitLayoutWarnings(msg.layout_warnings).catch(() => {});
  }
  if (msg.type === "lavish:sendQueuedPrompts") sendQueued();
  if (msg.type === "lavish:endSession") endSession();
});

loadFrame();

annotationSwitch.onclick = () => {
  if (ended) return;
  setChromeMode(annotation ? "explore" : "annotate");
};

if (readModeSwitch) {
  readModeSwitch.onclick = () => {
    if (ended) return;
    setChromeMode(readModeOn ? "explore" : "read");
  };
}

sendButton.onclick = () => sendQueued(false);
sendFromMenuButton.onclick = () => sendQueued(false);
sendAndEndButton.onclick = () => sendQueued(true);
sendCaret.onclick = () => toggleMenu(sendCaret, sendMenu);
moreButton.onclick = () => toggleMenu(moreButton, moreMenu);
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendQueued(false);
  }
});
chatInput.addEventListener("input", hideSendHint);
copyPathButton.onclick = copyFilePath;
reloadArtifactButton.onclick = reloadArtifact;
copySnapshotButton.onclick = copyDomSnapshot;
exportArtifactButton.onclick = exportArtifact;
shareArtifactButton.onclick = openShareDialog;
shareCloseButton.onclick = closeShareDialog;
shareCancelButton.onclick = closeShareDialog;
shareForm.addEventListener("submit", publishShare);
shareDialog.addEventListener("click", (event) => {
  if (event.target === shareDialog) closeShareDialog();
});
copyShareUrlButton.onclick = () => copyToButton(shareUrlInput.value, copyShareUrlButton, "Copy URL");
copyUpdateKeyButton.onclick = () => copyToButton(shareUpdateKeyInput.value, copyUpdateKeyButton, "Copy key");
endButton.onclick = () => {
  closeMenus();
  endSession();
};
document.addEventListener("mousedown", (event) => {
  const target = /** @type {Node} */ (event.target);
  if (!moreMenu.hidden && !moreWrap.contains(target)) setMenuOpen(moreButton, moreMenu, false);
  if (!sendMenu.hidden && !sendActions.contains(target)) setMenuOpen(sendCaret, sendMenu, false);
  if (readMenu && !readMenu.hidden && readSettingsWrap && !readSettingsWrap.contains(target)) {
    setMenuOpen(readSettingsButton, readMenu, false);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!shareDialog.hidden) {
      closeShareDialog();
    } else {
      closeMenus();
    }
  }
});
frame.addEventListener("load", () => {
  postToFrame({ type: "lavish:setMode", mode: ended ? "explore" : currentChromeMode() });
  // Replay the pre-reload scroll position so hot reloads don't jump the artifact to the top.
  postToFrame({ type: "lavish:restoreScroll", x: lastScroll.x, y: lastScroll.y });
  // A reloaded iframe is a fresh SDK with no audio and a fresh object registry, so
  // abort any in-flight stream/prefetch (their chunks would post into the dead frame)
  // and drop the per-object caches; the next play re-tokenizes and re-streams.
  if (readFetchAbort) readFetchAbort.abort();
  if (readPrefetchAbort) readPrefetchAbort.abort();
  stopPlayAll();
  readAudioCache.clear();
  readObjectOrder = [];
  readActiveObjectId = "";
  readStreamActive = false;
  readLoadedSignature = "";
  readPlayPendingId = "";
  if (readState !== "idle" && !ended) {
    readState = "idle";
    updateReadUi("idle");
  }
  // If Read mode is on, ask the reloaded SDK to re-detect objects.
  if (readModeOn && !ended) postToFrame({ type: "lavish:read", action: "listObjects" });
});

initializeLayoutGate();

const events = new EventSource("/events/" + key);
events.addEventListener("reload", () => resetFrame());
events.addEventListener("chrome-reload", () => reloadAfterServerRestart());
events.addEventListener("agent-reply", (event) => addChat("agent", JSON.parse(event.data).text));
events.addEventListener("chat-sync", (event) => syncChat(JSON.parse(event.data).chat || []));
events.addEventListener("agent-presence", (event) => setAgentPresence(JSON.parse(event.data).state));

render();
initReadControls();
initialChat.forEach((item) => addChat(item.role, item.text));
setAgentPresence("waiting");
