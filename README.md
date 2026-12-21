<h1 align="center">
  <img src="src-tauri/icons/icon.png" width="76" height="76" alt=""><br>
  Mitty
</h1>

<p align="center">
  <strong>A local-first video editor for AI filmmakers.</strong><br>
  Write scripts, compare takes, and cut episodes in one project folder.
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="docs/Desktop.md">Desktop guide</a> &nbsp;·&nbsp;
  <a href="docs/CLI.md">CLI guide</a> &nbsp;·&nbsp;
  <a href="#contributing">Contributing</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT License</a>
</p>

[![Mitty editing the opening of Age of Cats, with the episode outline, selected takes, video preview, two audio tracks, and a terminal](docs/images/mitty-act-cut.png)](docs/images/mitty-act-cut.png)

<p align="center"><sub><i>Age of Cats</i> &nbsp;·&nbsp; Episode 01, Act 01 &nbsp;·&nbsp; Preview of the upcoming editor</sub></p>

The [quick start](#quick-start) covers the current desktop build on `main`. The screenshot and guides preview the next version, which adds character profiles, separate act timelines, and a CLI.

## From takes to an episode

Bring footage from your preferred generator or camera. Each act has its own script and takes. Keep character artwork, voices, and location references together across episodes.

- **Compare takes.** Hover for a silent preview and collect the strongest versions in **Selects**. Keep alternate takes on disk for later.
- **Edit the episode.** Trim picture and dialogue independently and add a voiceover on a second audio track.
- **Render locally.** Preview lightweight copies while you edit. Mitty uses the original files to export the episode as a 1080p MP4 at 24 fps.

## Quick start

Install [Tauri 2’s system dependencies](https://v2.tauri.app/start/prerequisites/) for your platform, stable Rust, Node.js, and pnpm. Make sure both `ffmpeg` and `ffprobe` are on your `PATH`.

```sh
git clone https://github.com/sonnyproto/mitty.git
cd mitty
pnpm install --frozen-lockfile
pnpm tauri dev
```

### Make your first cut

1. Click **New Project**, enter a name and location, then click **Create**.
2. Open **Board → Generations**. Click **Import** and choose a video.
3. Open **Cut** and click **+** beside the take in **Picks & Voices**. Press <kbd>Space</kbd> to preview the timeline.
4. Choose **Export** to save the MP4.

[Desktop guide](docs/Desktop.md) · [Keyboard shortcuts](docs/Desktop.md#keyboard-shortcuts) · [Project folder layout](docs/Desktop.md#project-folder-layout)

## Preview the next version

The upcoming editor lets you keep a profile beside each character’s artwork and voices, choose **Core** reference images, and assemble an episode from individual **Act cut** timelines. The CLI example below requires that development build. The CLI installer is not yet on `main`.

### Edit from the command line

The desktop app and CLI share a Rust engine. With the project open, commands reach the running editor. With it closed, you can still import media, change a cut, and render an episode.

Run `pnpm cli:install` in the repository and add `~/.local/bin` to your `PATH`. Try this example in a folder containing a video named `take.mp4`. It creates a project and exports `episode.mp4` beside the source.

```sh
mitty init first-cut
cd first-cut
mitty import ../take.mp4 -a act-01
mitty cut append episodes/ep-01/acts/act-01/generations/take.mp4 -a act-01
mitty cut export ../episode.mp4 --scope episode
```

### Work with an agent

Open **Terminal** inside Mitty to start a shell in the project folder. Codex or Claude Code can read the episode outline, look up approved images, and inspect the current cut without loading every draft or scanning your media folders.

```sh
mitty description list
mitty asset list --references
mitty cut show -e ep-01 -a act-01
```

Scripts, profiles, and notes are Markdown files. Each act stores its timeline in `cut.yaml`. The CLI returns JSON and supports revision checks so an agent can detect an edit you made after it read the timeline.

[CLI guide](docs/CLI.md) · [Control the desktop](docs/CLI.md#control-the-desktop-app) · [Concurrent edits](docs/CLI.md#concurrent-edits-and-compatibility)

## Contributing

The [React and TypeScript interface](src/) runs in Tauri. The [Rust engine](src-tauri/src/) manages project files, media indexing, timeline edits, and FFmpeg exports.

To check a change, build the frontend and run the Rust tests from the repository root.

```sh
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml
```

- **[Report a bug](https://github.com/sonnyproto/mitty/issues/new)** with your operating system, steps to reproduce, and the expected and actual results. For playback or export issues, include the source format and your FFmpeg version.
- **Open a pull request** describing the change and how you tested it. Include a screenshot for interface changes.

## License

Mitty is released under the [MIT License](LICENSE). Copyright © 2026 sonnyproto.

<p align="center"><sub><i>“Beautiful things don’t ask for attention.”</i></sub></p>
