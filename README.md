# Mitty

> *"Beautiful things don't ask for attention."*

Local-first, ultra-low-memory AI-native media canvas & NLE built with **Rust + Tauri**, styled after **Are.na × Notion** with a collapsible **Claude Code** agent rail.

## Project Folder Layout

```text
my-film/
├── assets/
│   ├── characters/<name>/       # Visual refs + voice tracks (.png/.mp4/.wav/.mp3)
│   └── environments/<name>/     # Location / atmosphere refs
├── acts/                        # Single-episode layout (Episode switcher auto-hidden)
│   └── act-01/
├── episodes/                    # Multi-episode layout (Episode switcher auto-shown when > 1)
│   └── ep-01/
│       ├── acts/act-01/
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
