// NOTE: Independent-domain Bandcamp pages (not *.bandcamp.com) are out of scope.

(function () {
  'use strict';

  function readTralbumData() {
    return new Promise((resolve) => {
      const handler = (event) => {
        if (event.source !== window || event.data?.type !== '__BPM_TRALBUM_DATA__') return;
        window.removeEventListener('message', handler);
        resolve(event.data.payload);
      };
      window.addEventListener('message', handler);
      setTimeout(() => window.postMessage({ type: '__BPM_REQUEST_TRALBUM__' }, '*'), 0);
    });
  }

  function findTrackRows() {
    const candidates = [
      'table.track_list tr.track_row_view',
      'table#track_table tr.track_row_view',
      '.tracklist tr.track_row_view',
    ];
    for (const sel of candidates) {
      const rows = document.querySelectorAll(sel);
      if (rows.length > 0) {
        console.log(`[BPM] Track rows found with: "${sel}" (${rows.length} rows)`);
        return Array.from(rows);
      }
    }
    console.warn('[BPM] No track rows found. DOM selectors may need updating.');
    return [];
  }

  function detectBgTheme(startEl) {
    let node = startEl;
    while (node && node !== document.documentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (m) {
        const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
        if (alpha > 0.05) {
          const r = +m[1], g = +m[2], b = +m[3];
          const lin = v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
          const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
          return L < 0.179 ? 'on-dark' : 'on-light';
        }
      }
      node = node.parentElement;
    }
    return 'on-dark';
  }

  function insertBadge(row, text, confident) {
    let badge = row.querySelector('.bpm-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'bpm-badge';
      Object.assign(badge.style, {
        display: 'inline-block', marginLeft: '8px', padding: '1px 5px',
        borderRadius: '3px', fontSize: '10px', fontFamily: 'monospace',
        fontWeight: '600', verticalAlign: 'middle', letterSpacing: '0.5px',
        lineHeight: '16px', userSelect: 'none',
      });
      const anchor =
        row.querySelector('.title') ||
        row.querySelector('td.title-col') ||
        row.querySelector('td:nth-child(2)') ||
        row;
      anchor.appendChild(badge);
    }
    const onDark = detectBgTheme(badge.parentElement ?? row) === 'on-dark';
    badge.textContent = text;
    badge.style.color = confident ? (onDark ? '#e8e8e8' : '#1a1a1a') : (onDark ? '#999' : '#666');
    badge.style.background = onDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)';
    return badge;
  }

  function applyResult(row, trackId, bpm, confident, trackRowMap, lockedTracks) {
    lockedTracks.delete(trackId);
    trackRowMap.delete(trackId);
    insertBadge(row, bpm ? (confident ? `${bpm} BPM` : `~${bpm} BPM`) : '—', !!bpm && confident);
  }

  async function init() {
    const tralbum = await readTralbumData();
    if (!tralbum) { console.log('[BPM] TralbumData not found'); return; }

    const tracks = tralbum.trackinfo;
    if (!Array.isArray(tracks) || tracks.length === 0) { console.log('[BPM] No trackinfo'); return; }

    const rows = findTrackRows();
    if (rows.length === 0) return;

    // trackId → row for every track (including locked ones, so BPM_RESULT can always update them)
    const trackRowMap = new Map();
    // Subset of locked tracks: no mp3Url yet, waiting for play event or async TralbumData update
    const lockedTracks = new Set();

    tracks.forEach((track, i) => {
      const row = rows[i] ?? null;
      if (!row) return;
      const trackId = String(track.id ?? track.track_id ?? `_idx_${i}`);
      const mp3Url = track?.file?.['mp3-128'];
      trackRowMap.set(trackId, row);
      if (!mp3Url) {
        insertBadge(row, '—', false);
        lockedTracks.add(trackId);
      } else {
        insertBadge(row, '...', false);
      }
    });

    if (trackRowMap.size === 0) return;

    // ── Step 1: check storage cache for locked tracks ──────────────────────────
    // Covers the "reload after playing" case: BPM was cached but URL still absent from TralbumData.
    if (lockedTracks.size > 0) {
      const ids = [...lockedTracks];
      try {
        const stored = await chrome.storage.local.get(ids);
        for (const trackId of ids) {
          if (stored[trackId]) {
            const { bpm, confident } = stored[trackId];
            const row = trackRowMap.get(trackId);
            if (row) applyResult(row, trackId, bpm, confident, trackRowMap, lockedTracks);
          }
        }
      } catch { /* ignore storage errors */ }
    }

    // ── Step 2: single BPM_RESULT listener (for both streamable + play-captured) ──
    chrome.runtime.onMessage.addListener(function listener(msg) {
      if (msg.type !== 'BPM_RESULT') return;
      const row = trackRowMap.get(msg.trackId);
      if (!row) return;
      applyResult(row, msg.trackId, msg.bpm, msg.confident, trackRowMap, lockedTracks);
      if (trackRowMap.size === 0) chrome.runtime.onMessage.removeListener(listener);
    });

    // ── Step 3: play event capture (user plays a locked track) ─────────────────
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.data?.type !== '__BPM_TRACK_PLAYING__') return;
      const { url, trackId } = event.data.payload;
      if (!lockedTracks.has(trackId)) return;
      lockedTracks.delete(trackId);
      const row = trackRowMap.get(trackId);
      if (row) insertBadge(row, '...', false);
      chrome.runtime.sendMessage({ type: 'ANALYZE', trackId, url });
    });

    // ── Step 4: poll TralbumData for async URL population by Bandcamp's player ──
    // Bandcamp sometimes populates file['mp3-128'] after document_idle.
    if (lockedTracks.size > 0) {
      (async () => {
        for (let attempt = 0; attempt < 10 && lockedTracks.size > 0; attempt++) {
          await new Promise(r => setTimeout(r, 1500));
          if (lockedTracks.size === 0) break;

          const fresh = await readTralbumData();
          if (!fresh?.trackinfo) continue;

          fresh.trackinfo.forEach((track, i) => {
            const trackId = String(track.id ?? track.track_id ?? `_idx_${i}`);
            const mp3Url = track?.file?.['mp3-128'];
            if (mp3Url && lockedTracks.has(trackId)) {
              lockedTracks.delete(trackId);
              const row = trackRowMap.get(trackId);
              if (row) insertBadge(row, '...', false);
              chrome.runtime.sendMessage({ type: 'ANALYZE', trackId, url: mp3Url });
              console.log(`[BPM] URL appeared for locked track ${trackId} on poll #${attempt + 1}`);
            }
          });
        }
      })();
    }

    // ── Step 5: kick off analysis for all streamable tracks ─────────────────────
    tracks.forEach((track, i) => {
      const trackId = String(track.id ?? track.track_id ?? `_idx_${i}`);
      const mp3Url = track?.file?.['mp3-128'];
      if (mp3Url) {
        chrome.runtime.sendMessage({ type: 'ANALYZE', trackId, url: mp3Url });
      }
    });

    if (lockedTracks.size > 0) {
      console.log(`[BPM] ${lockedTracks.size} track(s) have no stream URL — awaiting cache/play/poll`);
    }
  }

  init().catch(err => console.error('[BPM] init error:', err));
})();
