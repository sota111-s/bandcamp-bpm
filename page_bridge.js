// Runs in the page's MAIN world (declared in manifest content_scripts with "world":"MAIN").
// No chrome.* APIs available here — responds to requests from the isolated-world content.js.

// Respond to TralbumData requests from content.js
window.addEventListener('message', (event) => {
  if (event.source !== window || event.data?.type !== '__BPM_REQUEST_TRALBUM__') return;
  window.postMessage({
    type: '__BPM_TRALBUM_DATA__',
    payload: (typeof TralbumData !== 'undefined') ? TralbumData : null
  }, '*');
});

// Capture the streaming URL the moment Bandcamp's player starts a track.
// This catches tracks whose mp3-128 URL is absent from TralbumData (purchase-required tracks).
document.addEventListener('play', (e) => {
  if (!(e.target instanceof HTMLAudioElement)) return;
  const url = e.target.src;
  if (!url || !url.includes('bcbits.com')) return;

  // Defer so Bandcamp's own handlers can update the DOM (add .playing class to the row).
  setTimeout(() => {
    if (typeof TralbumData === 'undefined' || !Array.isArray(TralbumData.trackinfo)) return;

    const tracks = TralbumData.trackinfo;

    // Try 1: URL is already known in TralbumData (streamable tracks)
    let trackNum = tracks.findIndex(t => t.file?.['mp3-128'] === url);

    // Try 2: find which row Bandcamp has marked as currently playing
    if (trackNum < 0) {
      const allRows = Array.from(document.querySelectorAll('tr.track_row_view'));
      const playingRow =
        document.querySelector('tr.track_row_view.playing') ||
        document.querySelector('tr.track_row_view.current_track');
      if (playingRow) {
        const attr = playingRow.getAttribute('data-tracknum');
        // data-tracknum may be 0-indexed; fall back to position in NodeList
        const byAttr = attr !== null ? parseInt(attr, 10) : -1;
        trackNum = byAttr >= 0 && byAttr < tracks.length ? byAttr : allRows.indexOf(playingRow);
      }
    }

    if (trackNum < 0 || !tracks[trackNum]) return;

    const track = tracks[trackNum];
    const trackId = String(track.id ?? track.track_id ?? `_idx_${trackNum}`);

    window.postMessage({
      type: '__BPM_TRACK_PLAYING__',
      payload: { url, trackId, trackNum }
    }, '*');
  }, 100);
}, true); // capture phase — fires before Bandcamp can stop propagation
