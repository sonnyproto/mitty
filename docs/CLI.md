# Make an animated episode with the Mitty CLI

> **Development preview.** The CLI is part of the upcoming editor. For the current desktop build, see the [quick start](../README.md#quick-start).

You can edit the same project from the desktop app and the command line. All project commands work with the app closed. Open the app when you want to preview the cut, play a take or have someone review the footage.

## Install the CLI and explore commands

Install Rust 1.89 or later, Node.js, pnpm, ffmpeg and ffprobe. Mitty looks for ffmpeg and ffprobe on your `PATH` first. On macOS, the app also checks `/opt/homebrew/bin` and `/usr/local/bin` when launched from Finder.

Run these commands once from the Mitty source directory.

```sh
pnpm install --frozen-lockfile
pnpm cli:install
mitty --help
mitty schema cut trim
```

The installer puts the CLI in `~/.local/bin` for the current user. On Windows, the default executable is `%USERPROFILE%\.local\bin\mitty.exe`. Set `MITTY_BIN_DIR` to choose another directory. The installer leaves your shell configuration alone and stops if another program already uses the same name. Run `pnpm cli:install` again after updating the source.

During development, you can run `pnpm --silent cli --project /path/to/project status` from the repository and start the desktop app with `pnpm tauri dev`.

## Point Codex at the right project

- Run `mitty -p /path/to/film status` and check `projectRoot` and `structure` first. From a project subdirectory, Mitty can find the root automatically. Use `-e` to select an episode and `-a` to select an act when there are several. Quote names that contain spaces. Names can include Chinese characters.
- If a compatible version of Mitty has the project open, `-p` sends commands to the window that holds the project lock. With the window closed, commands run directly against the local engine. Mitty never replays a timed-out edit automatically.
- Use `--active` to target the most recently registered desktop session. When working across projects, specify `-p` even for UI commands such as `mitty -p /path/to/film ui state`. For independent windows, assign each one a different `MITTY_CLI_PROFILE` of 1 to 12 ASCII letters or digits. Use the same profile to launch a window and to send it commands.
- The CLI normally writes one line of JSON to stdout. On success, read `ok` and `data`. Pass `--json` to get JSON even for argument errors. On failure, check `error` on stderr and the exit code. Code 1 means the operation failed, 2 means invalid arguments and 3 means a busy editor or revision conflict. Read the current state again before deciding whether to retry.
- Run `mitty schema` for the full command tree or request a branch such as `mitty schema ui go`. Use `--help` for usage instructions.
- Identify assets by ID or project-relative path. For timeline edits, use the clip IDs from `cut show`. Archiving or renaming changes asset paths and IDs, so use the returned values or look them up again.

## Project memory

Each project starts with an empty `memory/` folder shared by all its episodes and acts. Open **Episodes** and find **Memory** below the episode list to create notes and nested folders, import files or open the folder in your file manager. Hover over a subfolder to create items inside it. Click the pencil or press F2 to rename an item. Script drafts stay in each act's `draft.md`.

```sh
mitty memory list
mitty memory mkdir "Research/Locations"
mitty memory create "Research/Locations/Station.md"
mitty memory get "Research/Locations/Station.md"
mitty memory set "Research/Locations/Station.md" --file ../notes.md --expect REVISION
mitty memory rename "Research/Locations/Station.md" "Research/Locations/Platform.md"
mitty memory import ../reference.png --into "Research/Locations"
mitty memory reveal "Research/Locations"
```

- Ordinary note paths are relative to `memory/`. Import source paths are relative to the current working directory. Directory listings omit note content. Use `mitty memory list Research` to narrow the listing. The editor supports UTF-8 `.md`, `.markdown` and `.txt` files. Clicking another attachment reveals it in your file manager. These attachments stay out of the media index.
- `mitty memory list` lists shared project notes and attachments. Find character, location and prop profiles through their library entries.
- `get` returns fields including `content`, `revision`, `exists` and `unlinked`. Replace `REVISION` in the example with the revision you read. Use `set` to replace the entire note. It also accepts `--text` or `--file -`. Use `create` for new notes to avoid overwriting files. Imports preserve the source file and fail on name conflicts.
- With the app open, run `mitty ui go memory Research/Locations/Platform.md` to open a note or `mitty ui expand --memory .` to expand the root. Inspect `memory.expanded` and `memory.document` in `mitty ui state` for expanded paths, the current revision and any conflicts.
- The editor saves automatically and picks up external edits. If two edits conflict, the window keeps your local changes so you can compare them with the disk copy and choose **Use disk version** or **Save my version**.
- When Codex or Claude Code starts in the project root, the generated `AGENTS.md` and `CLAUDE.md` files tell it to list the directory first and read the notes relevant to the task. Run `mitty init .` in an older project to add missing folders and instructions. Mitty updates existing instructions only if they match the previous default template exactly. It preserves custom instructions. The `unlinked` field lists instruction files with no detected reference to Memory. It cannot tell whether an agent has read the notes.
- For compatibility, a nonempty `project.md` in the project root appears as a note if no file of the same name exists in `memory/`. Editing it keeps the original path. Renaming it moves it into `memory/`. The legacy `mitty bible get` and `mitty bible set` commands still work.

## Episode and act descriptions

Use **Episode Description** for the whole episode and **Act Description** for a brief account of what happens, who is there and why it matters. **Draft** holds the script. Keep shared worldbuilding, visual style and the overall story arc in **Memory**.

```sh
mitty description list
mitty description list -e ep-01
mitty description get -e ep-01
mitty description get -e ep-01 -a act-01
mitty description set -e ep-01 -a act-01 --file ../act-overview.md --expect REVISION
mitty ui go description -e ep-01
mitty ui go description -e ep-01 -a act-01
```

- `description list` previews episodes. Add `-e EP` to preview that episode's acts in playback order. Each page contains up to 20 items with the first 240 Unicode characters of each description. If `nextOffset` has a value, pass it as `--offset N` for the next page. A preview with `truncated: true` has more text. This command skips drafts. Mitty's default agent instructions request the episode previews at startup and act previews on demand.
- `get` and `set` target the episode unless you specify `-a ACT`, even when there is only one act. Read the full text and its `revision` before writing with `--expect`. Pass `--text TEXT`, `--file PATH` or `--file -` for standard input. The editor saves automatically and offers a choice of versions if another writer changes the file.
- `source` is the project-relative file path. The first edit creates `description.md` in the episode or act folder. A project with `implicitRoot: true` keeps its episode description in `episode-description.md` at the project root and act descriptions under `acts/ACT/description.md`. Renaming the implicit episode or creating another episode moves both descriptions into the regular layout. Project memory notes and drafts remain untouched.

## Find characters, locations and props

All episodes and acts share **Characters** and **Locations**. Click **+** beside either collection to create an entry, then use **Import** to add images, video or audio. Click the pencil, double-click a name or press F2 to rename it. Keep a character's belongings in their profile and visuals. Existing standalone props stay in their original folders. Find them by name in **Search library** with **All types** selected, or open one with `mitty ui go prop NAME`.

The **Profile** tab opens the owner's `profile.md` beside its media. Use `mitty library` to find an entry. For direct document access, use `profile:characters/NAME.md`, `profile:locations/NAME.md` or `profile:props/NAME.md`. The `source` field gives the actual path on disk. Read the current revision with `mitty memory get "profile:characters/Pilot.md"`, then save the complete file using `mitty memory set "profile:characters/Pilot.md" --file ../profile.md --expect REVISION`. Renaming the library entry moves its profile together with its media. Use `asset list --references` to choose approved images, even when a profile contains media links.

Opening a character, location or prop defaults to `--tab all`. Characters show the profile, voice cards and visual references on one canvas. Locations and props group their media together next to the profile. In `mitty ui state`, `assets` contains all matching media IDs, `voices` contains the character's audio subset and `memory.document` identifies the same profile as the dedicated tab. Filtering media leaves the profile visible.

- Press ⌘K on macOS or Ctrl+K on Windows to focus **Search library** in the sidebar. Search covers entry names across the project, including empty folders. Search is case-insensitive for English names. Every space-separated term must match, in any order. Use the filter icon on the right to choose a collection. Press ↑ or ↓ to select a result, Enter to open it or Esc to clear the search and return to the full tree. The embedded terminal handles shortcuts when it has focus.
- Characters and Locations each list every entry in their own tab. Click the collection name to collapse it. The count beside a collection is the number of entries. The count at the end of a row is the number of assets in that entry. Long lists render only rows near the viewport. Search and keyboard navigation cover every entry.
- **Filter media** in the toolbar searches file paths and notes on the current canvas. It works independently of the library search.

You can search by name with the app closed. The `library` command returns three arrays, `characters`, `locations` and `props`. Limit the results with `--kind character`, `--kind location` or `--kind prop`.

```sh
mitty library
mitty library "New York Station"
mitty library "Ticket" --kind prop
mitty location list
mitty prop list
mitty asset list --location "Platform"
mitty asset list --prop "Ticket" --search "front"
```

With the app open, use these commands to control the sidebar and the current canvas. In `ui state`, `library` records the query, collection, collapsed sections and match counts. The `search` field holds the canvas filter.

```sh
mitty ui search "Station" --library --kind location
mitty ui go location "Platform"
mitty ui search "" --library
mitty ui collapse --library character
mitty ui expand --library character
mitty ui go prop "Ticket"
mitty ui search "front"
mitty ui state
```

Mitty creates locations in `assets/locations/<name>/` and props in `assets/props/<name>/`. **Locations** also includes older projects' `assets/environments/` and `assets/scenes/` folders. Imports and renames use the existing paths. Mitty groups folders with the same name across location roots for browsing. Resolve any duplicate names before importing or renaming. The aliases `environment`, `--environment` and `ui go environment` still work. The legacy `structure.environments` field matches `structure.locations`.

### Choose reference images for generation

Existing and newly imported character, location and prop images are core references by default. An entry can have several core images. When selecting images for a video or other generation task, use `mitty asset list --references`. Rejected files stay on disk, so scanning the asset folders directly can include images you ruled out.

```sh
mitty asset list --references
mitty asset list --references --character "Partner"
mitty asset list --references --location "Platform"
mitty asset list --references --prop "Ticket"
```

Use `mitty asset reject ID` to exclude an image and `mitty asset restore ID` to make it a core reference again. A plain `mitty asset list` also omits rejected images. Use `mitty asset list --include-rejected` for review or restoration only. A `referenceRejected` value of `true` marks a rejected image. Take and voice picks are independent of reference selection.

## Edit acts and render an episode

Open **Episode cut** or **Act cut** in the sidebar. The buttons at the top choose what to preview and export. Each scope has its own default export filename.

| Button | What it plays | How to edit |
| --- | --- | --- |
| **Episode** | Mitty assembles the acts in playback order on demand. Empty acts take no time. Each act runs to the end of the last clip on V1, A1 or A2. | Drag the dotted handles in the sidebar or **Act Order**. You can also click the arrow buttons or focus a handle and press ↑ or ↓. Click an act name to jump to it or the scissors to edit it. |
| **Act** | A single act's timeline, saved in that act's `cut.yaml`. | Switching from **Episode** opens the act at the playhead. Use the menu to change acts. Edit shots, audio and layers here. |
| **Original** | The earlier episode timeline, saved in the episode's `cut.yaml`. | Edit and export it independently. Reordering acts leaves this timeline intact. |

This example assumes the first episode has two acts. Pass every act in the episode to `act order` exactly once. Mitty saves the order in the episode's `acts/order.json` and keeps folder names and asset paths unchanged. New acts go at the end.

```sh
mitty act list -e ep-01
mitty act order -e ep-01 act-02 act-01
mitty cut show -e ep-01 --scope episode
mitty cut show -e ep-01 -a act-02
mitty cut show -e ep-01 --scope original
mitty cut export ../ep-01-episode.mp4 -e ep-01 --scope episode
mitty cut export ../ep-01-act-02-cut.mp4 -e ep-01 -a act-02
mitty cut export ../ep-01-original.mp4 -e ep-01 --scope original
```

In the assembled episode, `cut.sections` lists `act`, `startSec` and `durationSec` for each section. The assembly supports preview and export only. Pass `-e EP -a ACT` to read or edit an individual act. Commands that omit both `-a` and `--scope` still target **Original**, including `mitty ui go cut`. CLI edits use the scope in the command regardless of which scope the window displays.

## Create a rough cut from imported media

Start with an empty project and substitute paths to your own media. Run each command separately.

```sh
mitty init "./my-film"
cd "./my-film"
mitty character create "Partner"
mitty location create "Platform"
mitty prop create "Ticket"
mitty draft set -e ep-01 -a act-01 --file ../draft.md
mitty import --character "Partner" ../face.png ../voice.wav
mitty import --location "Platform" ../station.png
mitty import --prop "Ticket" ../ticket.png
mitty import ../take.mp4
mitty index
mitty asset list --generations --kind video
mitty asset archive generations/take.mp4 -a act-01
mitty asset pick episodes/ep-01/acts/act-01/generations/take.mp4
mitty srt set episodes/ep-01/acts/act-01/generations/take.mp4 --auto --file ../lines.txt
mitty cut append episodes/ep-01/acts/act-01/generations/take.mp4 -a act-01
mitty cut append "assets/characters/Partner/voices/voice.wav" --at 0.4 -a act-01
mitty cut show -a act-01
mitty cut export ../preview.mp4 --scope episode
```

The `index` command waits for preview generation and reports `errors`. With the app closed, imports register assets and Mitty creates proxies as needed. Previews use the cache. Exports use the originals and match the desktop format of 1080p MP4 at 24 fps. Sidecar subtitles appear in previews. Exports do not burn them in automatically.

If the destination exists, pass `--force`. Even with that flag, Mitty protects the source files in the current cut and existing media in `assets/`, `generations/`, `episodes/`, `acts/` and `memory/`. Use a separate output directory for finished videos.

### Project command reference

| Task | Command |
| --- | --- |
| Create a project, inspect its structure and statistics, build proxies | `init PATH`, `status`, `index` |
| Characters, locations, props, episodes and acts | `character`, `location`, `prop`, `episode` and `act` each support `list`, `create NAME` and `rename OLD NEW`. |
| Project memory | `memory list [DIR]`, `memory mkdir`, `memory create`, `memory get`, `memory set`, `memory import`, `memory rename`, `memory reveal` |
| Act order | `act order -e EP ACT...` |
| Descriptions | `description list [-e EP]`, `description get -e EP [-a ACT]`, `description set -e EP [-a ACT] --file PATH --expect REVISION` |
| Drafts | `draft get`, `draft set --text TEXT` or `draft set --file PATH`. Use `-` as the filename to read stdin. |
| Imports | `import FILE...` with an optional `--character NAME`, `--location NAME`, `--prop NAME` or `--act NAME` |
| Search, select takes and star voices | `asset list --search QUERY --kind audio --picked`, `asset show ID`, `asset pick ID`, `asset unpick ID` |
| Manage reference images | `asset list --references`, `asset reject ID`, `asset list --include-rejected`, `asset restore ID` |
| Move canvas cards, add notes and archive takes | `asset move ID X Y`, `asset note ID TEXT`, `asset archive ID -a ACT` |
| Subtitles | `srt get ID`, `srt set ID --file FILE`, `srt set ID --auto --text TEXT`, `srt clear ID` |
| Rough cuts and voiceovers | `cut show`, `cut append ASSET [--at SEC]`. Video creates linked V1 and A1 clips. Standalone audio goes to A2. |
| Split, unlink or remove clips | `cut split [CLIP] --at SEC`, `cut unlink CLIP`, `cut delete CLIP`. Deleting a linked clip removes its partner from the timeline too. The source files remain intact. |
| Move, trim and make J-cuts or L-cuts | `cut move CLIP --to SEC`, `cut trim CLIP left --delta 0.2`, `cut trim CLIP right --delta -0.1 --solo`. Positive deltas move the edge right, negative deltas left. `--solo` works like holding Alt. |
| Images and videos in a shot | `cut layer add`, `cut layer set`, `cut layer replace`, `cut layer reset`, `cut layer remove` |
| Export | `cut export PATH.mp4` with `--scope episode`, `-a ACT` or `--scope original` |

## Edit shot layers

Move the playhead to a V1 shot and click the stacked squares beside the playback controls. **Shot Layers** temporarily replaces the media panel on the left. The first row is the frontmost layer.

Choose **Add layer** to search for an imported image or video. Drag the image or its center handle to reposition it. Drag a corner to resize proportionally, or enter **X**, **Y** and **Size** values. Select a covered layer from the list. Use **Front** or **Back** to move it to the top or bottom of the stack. Choose **Done**, press Esc or start playback to close the panel. Position and size apply to the entire shot. Elements already rendered into a single video cannot be adjusted separately.

Codex and Claude Code can use the same commands. This example edits **Original** and assumes both images have already been imported. Replace `CLIP` with the target V1 clip ID from `mitty cut show`. For an act cut, add `-e EP -a ACT` to both the query and each edit.

```sh
mitty cut layer add CLIP generations/badge.png --id badge --x 78 --y 20 --scale 25
mitty cut layer set CLIP badge --manual --x 72
mitty cut layer replace CLIP badge generations/badge-v2.png
mitty cut layer set CLIP badge --x 80 --scale 30
mitty cut show
```

The layer now sits at 72% horizontally with a size of 30%. Mitty saves the default layout and manual adjustments together in `cut.yaml`. Dragging in the window or passing `--manual` writes only the changed fields to `composition.overrides`.

When updating the default layout, agents can use `set` without `--manual`. Use `replace` to swap the image while keeping the layer ID. Choose **Reset** or run `mitty cut layer reset CLIP badge` to clear just this layer's manual adjustments. Its horizontal position then returns to the latest default of 80%. Deleting and recreating a layer loses those adjustments.

- `x` and `y` give the layer's center as percentages of the frame, from 0 to 100, measured from the top left. Layers start centered. Size ranges from 1% to 400%. At 100%, the full image fits in the frame with its aspect ratio preserved. New overlays default to 35%. The frame clips anything outside its edges.
- `--z` takes an integer. Higher values appear in front. For equal values, the newer layer appears in front. The main image is called `base` and defaults to 0. New layers start at the front. `mitty cut layer remove CLIP badge` removes only the overlay from this shot and keeps the source file.
- Overlay videos play muted and hold their last frame if they end before the shot does. Splitting and trimming preserve source timing. A replacement `base` video must cover the original in-point and duration. Preview subtitles follow the replacement video. A1 and A2 stay unchanged.
- All of these edits work with the app closed. With the app open, run `mitty ui go cut -e EP -a ACT` or `mitty ui go cut -e EP --scope original` to open an editable timeline. Use `mitty ui seek SEC` to find the shot, then `mitty ui layers badge` to pause and select the layer. In `mitty ui state`, `transport.layers` reports effective values from back to front. The `manual` field identifies manual adjustments. Run `mitty ui layers --close` to close the panel.

## Control the desktop app

```sh
mitty ui launch
mitty ui open .
mitty ui expand -e ep-01 -a act-01
mitty ui go selects -e ep-01 -a act-01
mitty ui state
mitty ui go cut -e ep-01 --scope episode
mitty ui seek 0.5
mitty ui play
mitty ui pause
```

| Task | Command |
| --- | --- |
| Launch, open, create, return to the project picker or quit | `ui launch`, `ui open PATH`, `ui open PATH --create`, `ui close`, `ui quit`. Return to the project picker before quitting. |
| Project memory | `ui go memory [PATH]`, `ui expand --memory DIR`, `ui collapse --memory DIR` |
| Recent projects | `ui recent`, `ui forget PATH`. Forgetting a project removes only the shortcut. |
| Characters, locations and props | `ui go character NAME --tab all\|visuals\|voices\|profile`, `ui go location NAME --tab all\|visuals\|profile`, `ui go prop NAME --tab all\|visuals\|profile` |
| Search library names | `ui search QUERY --library [--kind prop]`, `ui search "" --library` |
| Expand or collapse episodes and acts | `ui expand -e EP [-a ACT]`, `ui collapse -e EP [-a ACT]`. The current page stays open. Expanding an act also expands its parent. Inspect `tree` in `ui state` for each level's state. |
| Project-wide Unsorted takes | `ui go generations`, `ui target ACT -e EP` |
| Episode or act description | `ui go description -e EP [-a ACT]`. Inspect `memory.document` in `ui state` for the current file and revision. |
| Draft, Generations and Selects for an act | `ui go draft`, `ui go act`, `ui go selects`. Specify `-e EP -a ACT` to target an act. Navigation expands the tree automatically. |
| Preview and edit | `ui go cut -e EP --scope episode`, `ui go cut -e EP -a ACT`, `ui go cut -e EP --scope original`. Inspect `transport` in `ui state` for the scope, current act, time and sections. |
| Filter, select and focus | `ui search QUERY`, `ui search ""`, `ui select [ID]`. On the cut page, use a clip ID. |
| Pan and zoom the canvas | `ui camera --x 20 --y 40 --zoom 1.2`. Omit all arguments to reset. |
| Preview media and control playback | `ui preview ASSET` opens a video from a canvas or cut, or auditions a voice on a canvas. `ui stop` closes the preview. With no source preview open, `ui stop`, `ui seek SEC`, `ui play` and `ui pause` control the cut. |
| Current shot layers | `ui layers [ID]`, `ui layers --close` |
| Terminal panel | `ui terminal show`, `ui terminal hide`, `ui terminal --width 420` |
| Terminal tabs | `ui terminal list`, `ui terminal new`, `ui terminal select --tab ID`, `ui terminal rename --tab ID --name NAME`, `ui terminal close --tab ID` |
| Inspect the window and dismiss messages | `ui state`, `ui dismiss` |

Pass dialog choices directly as arguments. The app may report `busy` while someone edits a draft, subtitles, a tab name or layer values, or drags a clip or layer.

During a source preview, `ui state` reports the open asset in `preview` and the player's clock, mute, pause, end and error state in `video`. In a cut, `transport.audio.a1` and `transport.audio.a2` report source time in seconds, pause state, media errors and cumulative seek counts. These clocks use the individual clip's in-point. The cut playhead uses timeline time.

## Terminal tabs

Each project opens with one terminal. Click **+** to start an independent shell in the project root. Click a tab to switch to it. Double-click its name to rename it, then press Enter to save or Esc to cancel. Use the down arrow to see all tabs when they no longer fit. Hiding the panel or switching tabs preserves commands, working directories and scrollback.

```sh
mitty ui terminal list
mitty ui terminal new --name "Storyboard"
mitty ui terminal select --tab 1
mitty ui terminal rename --tab 1 --name "Editing"
```

The `list` command returns the active tab ID in `activeTab` and each tab's `id`, `name` and `status`. The response omits terminal contents. Possible states are `starting`, `running`, `exited` and `failed`. Names are display labels. Renaming a tab never starts a program. IDs are stable for the current project session. Look them up again after reopening the project.

Click **×** or run `mitty ui terminal close --tab ID` to end that tab's shell. After closing the last tab, click **+** to start another. Closing the project ends every shell. Avoid closing the terminal that runs your current agent.

Terminal input forwarding is off by default. To enable it, start a new session with `mitty ui launch --allow-terminal-input` or set `MITTY_CLI_ALLOW_PTY=1` before launching the app. Check `terminalInput` in `ui state` and confirm that the target tab is `running`. The `terminalReady` field refers only to the active tab.

Use `ui terminal --tab ID --input TEXT` to send text to a background tab without switching to it. Add `--enter` to send a carriage return. Input and rename commands target the active tab when you omit `--tab`. Never send scripts, prompts or secrets from a project as terminal input.

## Concurrent edits and compatibility

The commands `memory get PATH`, `draft get`, `srt get` and `cut show` return a `revision`. When several people or agents work together, pass the revision you read to the next write command. If the revision has changed, the CLI refuses to overwrite the newer version.

```sh
mitty draft set --expect REVISION --file draft-next.md
mitty srt set ASSET --expect REVISION --file subtitles.srt
mitty cut --expect REVISION split CLIP --at 1.2
```

Mitty still reads `acts/`, `.mitty/cut.yaml` and `assets/scenes/` at the root of older projects. Adding a second episode moves the legacy acts and cut into the first episode. Canvas data, drafts, cuts and sidecar subtitles remain plain text for review. After closing the project, you can rebuild the SQLite index, proxies and session locks.

Local control uses Unix domain sockets or Windows named pipes. Mitty stores session descriptors in the user's cache directory and keeps control tokens out of project files. Update both the CLI and desktop app to versions that support the protocol. Close older windows before the first upgrade.

## Run local tests

```sh
cargo test --manifest-path src-tauri/Cargo.toml
pnpm test:desktop
```

The desktop tests use an isolated session, a hidden private window and temporary generated media. They verify responses from the live UI, memory folders, external edit synchronization, previews, take selection, act order, all three cut scopes, export, closing and reopening.
