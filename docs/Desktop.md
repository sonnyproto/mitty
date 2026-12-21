# Mitty desktop guide

> **Development preview.** This guide covers the upcoming editor. For the current desktop build, see the [quick start](../README.md#quick-start).

[Mitty overview and setup](../README.md) · [CLI guide](CLI.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Project folder layout](#project-folder-layout)

To make a first cut, open an act, import a take into **Generations**, click **Select**, then open **Selects** and click **+** on the take. Open **Act cut** to play the edit or **Episode cut** to watch the acts in sequence.

## Start a project and plan the story

On the **Projects** screen, choose **New Project**, enter a name and location, then click **Create**. To return to an existing film, choose **Open Folder** or select a recent project.

A new project opens at **Episode 01 → Act 01 → Draft**. Use the **Episodes**, **Characters** and **Locations** tabs to switch sections. Mitty remembers your last selection in each section until you close the project.

In **Episodes**, expand as many folders as you need without leaving the current page. **New episode** creates an episode with its own Act 01. **New act** adds an act to the episode where you clicked it. To rename a folder, click the pencil, double-click the name or press F2.

| Where to write | What belongs there |
| --- | --- |
| **Memory** below the episode list | Worldbuilding, visual style and story arcs shared across the film |
| **Episode Description** inside an episode | A short outline of the episode |
| **Act Description** inside an act | What happens, who is involved and why it matters |
| **Draft** inside an act | The full script for that act |
| **Profile** inside a character or location | Details specific to that character or place |

**Memory** starts empty. You can create notes and nested folders, import attachments or open the folder in your file manager. Markdown and text notes save automatically. Attachments stay out of the media bin.

Mitty creates each `description.md` on first edit and moves it with its episode or act. If a description, profile or note changes on disk while you edit, compare the two versions before choosing which to keep.

Codex and Claude Code can read [project memory](CLI.md#project-memory) with `mitty memory list` and `mitty memory get path/to/note.md`. [Description previews](CLI.md#episode-and-act-descriptions) let them read the outline without loading scripts. Mitty preserves existing notes and custom agent instructions.

## Build the reference library

In **Characters** or **Locations**, click **+** to create a named folder, then choose **Import**. Each entry opens in **All**, with its profile and media on one canvas. Pan or zoom to explore the board and drag cards to arrange them.

- **Characters** have separate **Visuals** and **Voices** views. Use **Add visual** or **Add voice** to import directly. Describe a character’s belongings in their profile and keep the reference images in **Visuals**.
- **Locations** group references in **Media**. Use **Add media** to import files for that place.
- **Profile** opens the full editor. Characters have **Identity**, **Appearance** and **Personality** fields. Locations have **Description**, **Atmosphere** and **Lighting**. Leave undecided fields empty. Use **Edit Markdown** to change headings or add sections. Free-form documents open in the plain text editor.

Profiles save automatically to `profile.md` beside the media. Moving the folder keeps them together. For older entries without a profile, the first edit creates the file.

### Find a reference

**Search library** finds folders across the project, even empty ones. Type words in any order and narrow the results by type. **Filter media** searches filenames, paths and notes on the current canvas.

Older folders under `assets/environments/` and `assets/scenes/` appear in **Locations** and keep their original paths. To open an existing entry under `assets/props/`, search for its name with **All types** selected. See the [library commands](CLI.md#find-characters-locations-and-props) for equivalent searches from the terminal.

### Review images and voices

Click a library image to open the preview drawer. Use the previous and next buttons to compare images in canvas order. The drawer follows the current filter and skips videos and audio.

Library images start as **Core**. Keep as many as you need. Click **Core** on a card or in the drawer to reject an image. The thumbnail fades while the full preview stays clear. Click **Rejected** to restore it. This choice leaves the file, existing edits, take selections and voice stars intact.

Before each generation, run the [reference query](CLI.md#choose-reference-images-for-generation) for the relevant entry. For example, `mitty asset list --references --character "Pilot"` returns approved project-relative paths. An empty list means there are no approved images for that entry. Ordinary asset lists and new shot layers exclude rejected images. Use `--include-rejected` to review them. Tools that scan folders directly can still see every file.

In **All** or **Voices**, click a voice card, waveform or **Play** button to listen. The waveform shows progress. Click again to stop. Dragging a card moves it without starting playback.

## Review takes and prepare subtitles

1. Open an act’s **Generations** and click **Import**. For takes you have yet to assign, use **Unsorted**. Choose a destination under **Archive to** and click the archive button on the card.
2. Click **Select** on a take to add it to **Selects**. Click **Selected** to remove it from the shortlist.
3. In **Selects**, click the subtitle strip below a take. Paste timed SRT text and choose **Save .srt**, or enter dialogue lines and choose **Auto SRT** to generate timings.
4. Click **+** on a video or audio card in **Selects** to append it to that act’s cut. The **+** on cards in **Unsorted** and the library targets the active episode’s **Original** cut.

### Watch a full take

Click a video card or its **Play** button to watch with sound in **Unsorted**, **Generations**, **Selects** or the library. Hover for a silent preview. Drag to move the card.

Use the player controls to pause, seek, adjust volume or enter fullscreen. Sidecar subtitles appear when available. Mitty normally plays a cached preview. If it is unavailable, Mitty tries the original file when the system player supports its format. Press Esc or click **Close video preview** to return.

## Edit an act

Open **Act cut**. In **Picks & Voices**, click a source name or its **+** to append it. A video creates linked picture and sound clips on **V1** and **A1**. Standalone audio goes to **A2**, where it can overlap the original sound.

Use **Play** below the monitor to review the edited picture and both audio tracks. To check a full source, click the small **Play** button on a V1 clip, in **Picks & Voices**, in **Shot Layers** or in the layer picker. The cut pauses and keeps your place.

Drag the ruler to position the playhead. Drag a clip to move it or drag an edge to trim it. Linked clips move and trim together. Hold Alt while dragging an edge to let sound start before the picture or continue after it. Choose **Unlink** to edit the pair independently. Removing a linked clip removes its partner from the timeline and leaves both source files on disk.

### Add shot layers

Move the playhead to a V1 shot and click the stacked squares beside the playback controls. Choose **Add layer** to overlay an image or muted video. An overlay video holds its last frame if it ends before the shot. The timeline keeps its three tracks.

Drag a layer to move it or drag a corner to resize it. Select a covered layer in the list. **Front** and **Back** change the stacking order. **Swap** replaces the picture while keeping the shot’s audio. Click **Done** to return to the source list.

Manual adjustments take priority over later layout changes for the fields you edited. **Reset** clears those adjustments for the selected layer. Codex and Claude Code can use `mitty cut layer` with the desktop open or closed. Use `replace` to keep the layer ID when swapping a source. See the [layer example](CLI.md#edit-shot-layers).

## Assemble and export

Open **Episode cut** or **Act cut** in the sidebar. Check the scope at the top before exporting.

| Scope | What plays and exports | How to make changes |
| --- | --- | --- |
| **Episode** | All nonempty acts in playback order, including audio that continues past the last image | Drag the handles in the sidebar or **Act Order**, or use the arrow buttons. Click an act name to jump to it and the scissors to edit it. |
| **Act** | One act’s timeline | Switch from **Episode** to edit the act at the playhead, or choose another act from the menu. |
| **Original** | The episode’s independent timeline | Edit it directly. Reordering acts leaves this cut intact. |

Mitty assembles the episode on demand and saves act order separately from folder names. From the terminal, `mitty cut show` defaults to **Original**. Add `-a ACT` for one act or `--scope episode` for the assembly.

Click **Export** and choose an output path. Mitty renders a 1080p MP4 at 24 fps from the original files. Sidecar subtitles appear in previews and remain separate from the exported picture. See [episode export commands](CLI.md#edit-acts-and-render-an-episode) for the same workflow from the terminal.

## Work with the terminal

Click **Terminal** in the toolbar or use **Settings → Layout → Show terminal on the right**. Mitty remembers this choice across projects and restarts, including changes made with `mitty ui terminal hide` or `mitty ui terminal show`.

Click **+** to start a shell in the project folder. Select a tab to switch, double-click its name to rename it or click **×** to end that shell. If tabs overflow, use the down arrow to see the full list. Hiding the panel preserves sessions and output. Closing the project ends all its shells.

Run `mitty ui terminal list` to see tab IDs, names and status. See [terminal commands](CLI.md#terminal-tabs) for managing tabs from the CLI.

## Refresh, delete and recover files

Choose **Refresh project** beside the project name to pick up changes made outside Mitty. The current view and terminal sessions stay open.

Hover over a sidebar entry or media card and choose **Delete**. Check the path before confirming **Move to Trash**. Removing a folder includes every file and subfolder, including a character’s profile, images and voices. Removing an individual media file leaves separate subtitle files in place. Mitty protects media used in surviving cuts and keeps at least one episode and one act per episode.

To recover an item, move it back to its original path and refresh the project. On macOS, look in the system Trash. On other platforms, each removal has its own folder under `.mitty/trash/` with the original path preserved.

## Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| Top tabs | ← / →, Home, End | Switch sections, jump to Episodes or jump to Locations |
| Sidebar | F2, Enter, Esc | Rename a focused folder, save the name or cancel |
| Library search | ⌘K on macOS or Ctrl+K on Windows | Focus **Search library** |
| Search results | ↑ / ↓, Enter, Esc | Choose a result, open it or clear the filter |
| Image preview | ← / → | Show the previous or next image |
| Image or video preview | Esc | Close the preview |
| Subtitle editor | ⌘Enter or Ctrl+Enter | Apply automatic SRT timing |
| Focused act handle | ↑ / ↓ | Reorder the act |
| Cut timeline | Space | Play or pause picture and audio |
| Editable timeline | S | Split at the playhead |
| Editable timeline | U | Unlink the selected video and audio pair |
| Editable timeline | Alt + drag an edge | Trim one side of a linked pair for a J-cut or L-cut |
| Editable timeline | Delete or Backspace | Remove the selected clip and any linked partner |
| Shot layers | Esc | Close the layer controls |

## Project folder layout

```text
my-film/
├── memory/                       # Project-wide notes, folders and attachments
├── AGENTS.md                     # Codex reading instructions
├── CLAUDE.md                     # Claude Code reading instructions
├── assets/
│   ├── characters/<name>/        # profile.md, visuals/ and voices/
│   ├── locations/<name>/         # profile.md and location references
│   └── props/<name>/             # Legacy entries available by search and CLI
├── generations/                  # Project-wide imports in Unsorted
├── episodes/
│   └── ep-01/                    # Episode 01 in the sidebar
│       ├── description.md        # Episode summary, created on first edit
│       ├── acts/
│       │   ├── order.json        # Playback order when saved
│       │   └── act-01/           # Act 01 within this episode
│       │       ├── description.md # Act summary, created on first edit
│       │       ├── draft.md      # Plain-text script draft
│       │       ├── cut.yaml      # Editable act cut, created on first edit
│       │       └── generations/  # Takes and sidecar .srt files
│       └── cut.yaml              # Original episode cut
└── .mitty/
    ├── board.yaml                # Card positions, picks and rejected images
    ├── index.db                  # Rebuildable SQLite index
    └── cache/                    # 480 px thumbnails, 540p previews and 96 kbps M4A audio
```

Older single-episode projects may keep `acts/` at the project root. Their episode description lives in `episode-description.md` until the episode moves into `episodes/`.
