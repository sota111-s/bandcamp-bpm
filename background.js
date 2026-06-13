'use strict';

const pendingTabs = new Map();

// Limit concurrent fetch+analyze operations to avoid memory/bandwidth spikes.
const MAX_CONCURRENT = 5;
let activeAnalyses = 0;
const analysisQueue = [];

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'ANALYZE') return;
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  scheduleAnalyze(msg.trackId, msg.url, tabId);
});

function scheduleAnalyze(trackId, url, tabId) {
  analysisQueue.push({ trackId, url, tabId });
  drainQueue();
}

function drainQueue() {
  while (activeAnalyses < MAX_CONCURRENT && analysisQueue.length > 0) {
    const { trackId, url, tabId } = analysisQueue.shift();
    activeAnalyses++;
    handleAnalyze(trackId, url, tabId).finally(() => {
      activeAnalyses--;
      drainQueue();
    });
  }
}

async function handleAnalyze(trackId, url, tabId) {
  try {
    const stored = await chrome.storage.local.get(trackId);
    if (stored[trackId]) {
      console.log('[BPM SW] Cache hit:', trackId);
      chrome.tabs.sendMessage(tabId, {
        type: 'BPM_RESULT', trackId,
        bpm: stored[trackId].bpm, confident: stored[trackId].confident,
      });
      return;
    }
  } catch { /* ignore storage errors */ }

  pendingTabs.set(trackId, tabId);

  try {
    await ensureOffscreen();

    const result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'FETCH_AND_ANALYZE', target: 'offscreen', trackId, url },
        (res) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(res);
        }
      );
    });

    console.log('[BPM SW] Result:', result);
    const targetTab = pendingTabs.get(trackId);
    pendingTabs.delete(trackId);

    if (result?.bpm) {
      await chrome.storage.local.set({ [trackId]: { bpm: result.bpm, confident: result.confident } });
    }
    if (targetTab != null) {
      chrome.tabs.sendMessage(targetTab, {
        type: 'BPM_RESULT', trackId,
        bpm: result?.bpm ?? null, confident: result?.confident ?? false,
      });
    }
  } catch (err) {
    console.error('[BPM SW] Error:', err.message);
    const targetTab = pendingTabs.get(trackId);
    pendingTabs.delete(trackId);
    if (targetTab != null) chrome.tabs.sendMessage(targetTab, { type: 'BPM_RESULT', trackId, bpm: null });
  }
}

async function ensureOffscreen() {
  const exists = await chrome.offscreen.hasDocument();
  if (!exists) {
    console.log('[BPM SW] Creating offscreen document');
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL('offscreen.html'),
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Decode MP3 audio via AudioContext to detect BPM',
    });
  }
}
