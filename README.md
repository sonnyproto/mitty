# Mitty

> *"Beautiful things don't ask for attention."*

Local-first, ultra-low-memory AI-native media canvas & NLE built with **Rust + Tauri**, styled after **Are.na × Notion** with a collapsible **Claude Code** agent rail.

## Project Folder Layout

```text
my-film/
├── assets/
│   ├── characters/<name>/       # Visual refs (visuals/) + voice tracks (voices/)
│   └── environments/<name>/     # Location / atmosphere refs
├── episodes/
│   └── ep-01/                   # Episode switcher hidden in UI when <= 1 episode
│       ├── acts/
│       │   └── act-01/          # Act switcher hidden in UI when <= 1 act
│       │       ├── draft.md     # Plain-text script draft
│       │       └── generations/ # Archived takes (+ sidecar .srt for selected clips)
│       └── cut.yaml             # Plain-text 3-track timeline (v1, a1, a2; J/L-cut via linkId)
└── .mitty/
    ├── board.yaml               # Plain-text source of truth (positions & picks)
    ├── index.db                 # Rebuildable SQLite index (delete anytime)
    └── cache/                   # 480px thumbs, 540p proxies, 96k m4a audio
```

## Run Locally

Prerequisites: Rust, `pnpm`, and `ffmpeg` / `ffprobe`.

```bash
pnpm install
pnpm tauri dev
```

### Cut Timeline Shortcuts
- `Space` — Play / Pause synchronized proxy video + overlapping `A1`/`A2` audio
- `S` — Split at playhead
- `U` — Unlink video & audio
- `Alt + drag edge` — Trim audio or video independently (**J-cut / L-cut**)
- `Delete` — Remove selected clip
