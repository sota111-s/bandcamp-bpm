# Bandcamp BPM

A Chrome extension that automatically displays BPM next to each track on Bandcamp album pages.

## Features

- Shows BPM badges next to every track title
- Adapts badge color to the page's light/dark theme
- Caches results — instant display on subsequent visits
- Handles both streamable and subscriber-only tracks

## Installation

> The extension is not yet on the Chrome Web Store. Install it manually:

1. Download this repository as a ZIP → **Code → Download ZIP** and unzip it, or clone it:
   ```
   git clone https://github.com/YOUR_USERNAME/bandcamp-bpm.git
   ```
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the `bandcamp-bpm` folder
5. Open any Bandcamp album page — BPMs will appear automatically

## Notes

- BPM detection runs in the background the first time you visit an album. Subsequent visits load instantly from cache.
- Tracks that require purchase and have never been played cannot be analyzed until you play them at least once.
- Only works on `*.bandcamp.com` pages (not artist custom domains).

## How it works

Fetches the first ~25 seconds of each track's MP3 stream, decodes it with the Web Audio API, and detects BPM via autocorrelation of the RMS energy envelope. All processing happens locally in the browser — no data is sent to any server.
