'use strict';

// Receives a URL from the SW, fetches the MP3 here (extension pages have host_permissions
// CORS bypass), then decodes + analyzes with AudioContext (unavailable in service workers).
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen' || msg.type !== 'FETCH_AND_ANALYZE') return false;

  console.log('[BPM Offscreen] Starting fetch+analyze for track', msg.trackId);

  fetchAndAnalyze(msg.url, msg.trackId)
    .then(result => {
      console.log('[BPM Offscreen] Done:', result);
      sendResponse(result);
    })
    .catch(err => {
      console.error('[BPM Offscreen] Error:', err);
      sendResponse({ trackId: msg.trackId, bpm: null, error: String(err) });
    });

  return true; // keep message channel open for async sendResponse
});

async function fetchAndAnalyze(url, trackId) {
  // Fetch first ~800 KB: covers ~50 s at 128 kbps.
  // Range requests may return 206 or 200 depending on CDN — both acceptable.
  const response = await fetch(url, { headers: { Range: 'bytes=0-400000' } });
  if (!response.ok && response.status !== 206) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  const buffer = await response.arrayBuffer();
  console.log(`[BPM Offscreen] Fetched ${buffer.byteLength} bytes`);

  const audioCtx = new AudioContext();
  let audioBuffer;
  try {
    // decodeAudioData transfers (detaches) its input, so pass a copy.
    audioBuffer = await audioCtx.decodeAudioData(buffer.slice(0));
  } finally {
    audioCtx.close();
  }

  const { sampleRate, numberOfChannels, length: totalSamples } = audioBuffer;
  console.log(`[BPM Offscreen] Decoded: ${(totalSamples / sampleRate).toFixed(1)}s @ ${sampleRate}Hz`);

  // Mix to mono
  const mono = new Float32Array(totalSamples);
  for (let c = 0; c < numberOfChannels; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < totalSamples; i++) mono[i] += ch[i];
  }
  if (numberOfChannels > 1) {
    for (let i = 0; i < totalSamples; i++) mono[i] /= numberOfChannels;
  }

  // Analysis window: skip first 5 s, take up to 20 s.
  const SKIP_SECS = 5;
  const TAKE_SECS = 20;
  const skipN = Math.min(Math.floor(SKIP_SECS * sampleRate), Math.floor(totalSamples * 0.4));
  const takeN = Math.min(Math.floor(TAKE_SECS * sampleRate), totalSamples - skipN);
  const segment = takeN >= sampleRate * 5
    ? mono.slice(skipN, skipN + takeN)
    : mono.slice(0, Math.min(totalSamples, Math.floor(TAKE_SECS * sampleRate)));

  console.log(`[BPM Offscreen] Analysis segment: ${(segment.length / sampleRate).toFixed(1)}s`);

  const { bpm, confident } = detectBPM(segment, sampleRate);
  return { trackId, bpm, confident };
}

function detectBPM(samples, sampleRate) {
  const FRAME_MS = 10;
  const frameSize = Math.max(1, Math.floor(sampleRate * FRAME_MS / 1000));
  const numFrames = Math.floor(samples.length / frameSize);

  if (numFrames < 100) return { bpm: null, confident: false };

  // RMS energy envelope
  const energy = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let sum = 0;
    const base = f * frameSize;
    for (let i = 0; i < frameSize; i++) {
      const s = samples[base + i];
      sum += s * s;
    }
    energy[f] = Math.sqrt(sum / frameSize);
  }

  // Onset strength: half-wave rectified 1st-order difference
  const onset = new Float32Array(numFrames);
  let maxOnset = 0;
  for (let f = 1; f < numFrames; f++) {
    const v = Math.max(0, energy[f] - energy[f - 1]);
    onset[f] = v;
    if (v > maxOnset) maxOnset = v;
  }
  if (maxOnset > 0) {
    for (let f = 0; f < numFrames; f++) onset[f] /= maxOnset;
  }

  // Autocorrelation over BPM range [60, 200]
  const fps = 1000 / FRAME_MS; // 100 frames/s
  const minLag = Math.max(1, Math.floor(fps * 60 / 200)); // ~30 → 200 BPM
  const maxLag = Math.ceil(fps * 60 / 60);               // ~100 → 60 BPM

  let bestCorr = -1;
  let bestLag = minLag;
  let totalCorr = 0;
  let numLags = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const n = numFrames - lag;
    if (n <= 0) continue;
    let corr = 0;
    for (let i = 0; i < n; i++) corr += onset[i] * onset[i + lag];
    corr /= n;
    totalCorr += corr;
    numLags++;
    if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
  }

  const meanCorr = numLags > 0 ? totalCorr / numLags : 0;
  const confidence = meanCorr > 0 ? Math.min(1, bestCorr / (meanCorr * 2.5)) : 0;

  let bpm = fps * 60 / bestLag;
  while (bpm < 70) bpm *= 2;
  while (bpm > 180) bpm /= 2;

  console.log(
    `[BPM Offscreen] ${(fps * 60 / bestLag).toFixed(1)} → ${Math.round(bpm)} BPM` +
    ` (confidence: ${confidence.toFixed(2)})`
  );

  return { bpm: Math.round(bpm), confident: confidence > 0.5 };
}
