# Tick metronome app

Chrome-first repeated-process timer built with React, TypeScript, Tailwind CSS v4, Vite, and Biome.

## Features

* primary and secondary tick flow
* rounds, breaks, and full-session repetitions
* per-tick sound and flash toggles
* start and end indicators
* built-in beeps or uploaded custom audio files
* preset storage via `localStorage`
* Wake Lock support to keep the screen awake during a running session

## Development

```bash
npm install
npm run dev
```

## Production build

```bash
npm run build
npm run preview
```

## Current notes

* Timing currently uses `setInterval`, which is enough for a timer/metronome-style utility but not sample-accurate audio scheduling.
* Latest Chrome is the primary target.
* Presets are stored locally in the browser.
