<h1 align="center">
  <img src="src-tauri/icons/icon.png" width="76" height="76" alt=""><br>
  Mitty
</h1>

<p align="center">
  <strong>AI native creative engine for AI filmmakers</strong><br>
  Storyboard scenes, compare takes, and cut clips into films in one project folder.
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="#why-mitty">Why Mitty?</a> &nbsp;·&nbsp;
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="docs/Desktop.md">Desktop guide</a> &nbsp;·&nbsp;
  <a href="docs/CLI.md">CLI guide</a> &nbsp;·&nbsp;
  <a href="#contributing">Contributing</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT License</a>
</p>

[![Mitty shows the Opening clip from Age of Cats, with two project tabs, a Generation Pool, a subtitled cityscape and a multitrack timeline.](docs/images/mitty-opening-timeline.png)](docs/images/mitty-opening-timeline.png)

<p align="center"><sub><i>Age of Cats</i> &nbsp;·&nbsp; Opening &nbsp;·&nbsp; Timeline with subtitles and two audio tracks</sub></p>

## Why Mitty?

I named Mitty after *The Secret Life of Walter Mitty*. Walter spends years caring for other people's photographs before he sets out on an adventure of his own. I love the care he brings to both.

Filmmaking takes that same devotion to craft. Sometimes it means moving a cut by two frames so a joke lands. Sometimes it means coming back to a film you nearly gave up on.

*For everyone with the passion to dream up a film and the resilience to finish it.*

## Features

### Plan each shot

Arrange frames on the **Storyboard** canvas, draw motion paths, and write camera directions beside each image. Set shot durations and play the sequence to check the pacing. Moving frames around the canvas leaves the playback order intact.

[![Mitty’s storyboard canvas shows three linked night scenes in Meowtropolis. Red and cyan arrows trace movement across the frames, with camera and action notes beside each image.](docs/images/mitty-storyboard.png)](docs/images/mitty-storyboard.png)

<p align="center"><sub><i>Age of Cats</i> &nbsp;·&nbsp; Episode 01, Act 01 &nbsp;·&nbsp; Storyboard with motion paths</sub></p>

### Compare takes

Each clip has its own **Generation Pool**. Give each take a title, stack versions and mark favorites. Share character artwork, voices, and location references across episodes.

### Edit picture, sound, and subtitles

On a clip’s **Timeline**, trim picture and dialogue independently, layer a voiceover on the second audio track, and time subtitles against the waveform. Preview each line over the original footage as you edit.

[![Arnold Buckley delivers a televised address in Age of Cats. Mitty’s Act cut shows the subtitled preview above the caption, video, and audio tracks.](docs/images/mitty-act-cut.png)](docs/images/mitty-act-cut.png)

<p align="center"><sub><i>Age of Cats</i> &nbsp;·&nbsp; Episode 01, Act 01 &nbsp;·&nbsp; Act cut with subtitles</sub></p>

### Assemble and export

Export any clip as a 1080p MP4 at 24 fps, rendered locally. Burn subtitles into the picture or export them as a separate SRT file.

## Quick start

Install [Tauri 2’s system dependencies](https://v2.tauri.app/start/prerequisites/) for your platform, stable Rust, Node.js, pnpm, CMake and a C++ compiler with libclang for the built-in Whisper engine. Make sure both `ffmpeg` and `ffprobe` are on your `PATH`.

```sh
git clone https://github.com/sonnyproto/mitty.git
cd mitty
pnpm install --frozen-lockfile
pnpm tauri dev
```

### Make your first cut

1. Click **New Project**, enter a name and location, then click **Create**.
2. Under **Clip 01**, open **Generation Pool**, click **Import** and choose a video.
3. Click **+** on the take to append it to the clip’s timeline.
4. Open **Timeline** under **Clip 01** and press <kbd>Space</kbd> to preview. Choose **Export clip** to save the MP4.

[Desktop guide](docs/Desktop.md) · [Keyboard shortcuts](docs/Desktop.md#keyboard-shortcuts) · [Project folder layout](docs/Desktop.md#project-folder-layout)

## Group clips into a film

Every shot, scene and finished film is a clip. Drag one clip onto another in the sidebar to create a parent that plays both. Drag a child to the edge of its parent to move it back out. You can reorder whole clips on the parent timeline or export the sequence as a film. Double-click a block to edit the clip inside. The change shows up everywhere it plays.

Keep character profiles beside their artwork and voices. Style captions on **S1** and export a clean MP4, an MP4 with subtitles or a separate SRT.

### Edit from the command line

The desktop app and CLI share a Rust engine. With the project open, commands reach the running editor. With it closed, you can still import media, change a timeline, and render a clip.

Run `pnpm cli:install` in the repository and add `~/.local/bin` to your `PATH`. Try this example in a folder containing a video named `take.mp4`. It creates a project and exports `clip.mp4` beside the source.

```sh
mitty init first-cut
cd first-cut
mitty import ../take.mp4 -c act-01
mitty cut append episodes/ep-01/acts/act-01/generations/take.mp4 -c act-01
mitty cut export ../clip.mp4 -c act-01
```

### Work with an agent

Open **Terminal** inside Mitty to start a shell in the project folder. Codex or Claude Code can read the story outline, look up approved images, and inspect the current cut without loading every draft or scanning your media folders.

```sh
mitty description list
mitty asset list --references
mitty clip list
mitty cut show -c act-01
```

Scripts, profiles, and notes are Markdown files. Each clip stores its timeline in `cut.yaml`. The CLI returns JSON and supports revision checks so an agent can detect an edit you made after it read the timeline.

[CLI guide](docs/CLI.md) · [Control the desktop](docs/CLI.md#control-the-desktop-app) · [Concurrent edits](docs/CLI.md#concurrent-edits-and-compatibility)

## Contributing

The [React and TypeScript interface](src/) runs in Tauri. The [Rust engine](src-tauri/src/) manages project files, media indexing, timeline edits, and FFmpeg exports. Read the [engine architecture guide](docs/Architecture.md) to see where a new editing rule belongs and how to test it.

To check a change, build the frontend and run the Rust tests from the repository root.

```sh
pnpm build
cargo test --locked --workspace --manifest-path src-tauri/Cargo.toml
```

- **[Report a bug](https://github.com/sonnyproto/mitty/issues/new)** with your operating system, steps to reproduce, and the expected and actual results. For playback or export issues, include the source format and your FFmpeg version.
- **Open a pull request** describing the change and how you tested it. Include a screenshot for interface changes.

## License

Mitty is released under the [MIT License](LICENSE). Copyright © 2026 sonnyproto.

<p align="center"><sub><i>“Beautiful things don’t ask for attention.”</i></sub></p>
