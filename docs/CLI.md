# Make an animated film with the Mitty CLI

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

- Run `mitty -p /path/to/film status` and check `projectRoot` and `structure` first. From a project subdirectory, Mitty can find the root automatically. Use `-c` to select a clip when there are several and `-e` to select an episode in a project that has more than one. `-a` and `--act` still work as older names for `-c`. Quote names that contain spaces. Names can include Chinese characters.
- If a compatible version of Mitty has the project open, `-p` sends commands to the window that holds the project lock. With the window closed, commands run directly against the local engine. Mitty never replays a timed-out edit automatically.
- Use `--active` to target the most recently registered desktop session. When working across projects, specify `-p` even for UI commands such as `mitty -p /path/to/film ui state`. For independent windows, assign each one a different `MITTY_CLI_PROFILE` of 1 to 12 ASCII letters or digits. Use the same profile to launch a window and to send it commands.
- The CLI normally writes one line of JSON to stdout. On success, read `ok` and `data`. Pass `--json` to get JSON even for argument errors. On failure, check `error` on stderr and the exit code. Code 1 means the operation failed, 2 means invalid arguments and 3 means a busy editor or revision conflict. Read the current state again before deciding whether to retry.
- Run `mitty schema` for the full command tree or request a branch such as `mitty schema ui go`. Use `--help` for usage instructions.
- Identify assets by ID or project-relative path. For timeline edits, use the clip IDs from `cut show`. Archiving or renaming changes asset paths and IDs, so use the returned values or look them up again.

## Project memory

Each project starts with an empty `memory/` folder shared by the whole project. Open **Clips** and find **Memory** below the clips to create notes and nested folders, import files or open the folder in your file manager. Hover over a subfolder to create items inside it. Click the pencil or press F2 to rename an item. Script drafts stay in each clip's `draft.md`.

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

## Episode and clip descriptions

Use the project or episode **Description** for the whole story and each clip’s **Description** for a brief account of what happens, who is there and why it matters. **Draft** holds the script. Keep shared worldbuilding, visual style and the overall story arc in **Memory**.

```sh
mitty description list
mitty description list -e ep-01
mitty description get -e ep-01
mitty description get -e ep-01 -c act-01
mitty description set -e ep-01 -c act-01 --file ../clip-overview.md --expect REVISION
mitty ui go description -e ep-01
mitty ui go description -e ep-01 -c act-01
```

- `description list` previews episodes. Add `-e EP` to preview that episode's clips in playback order. Each page contains up to 20 items with the first 240 Unicode characters of each description. If `nextOffset` has a value, pass it as `--offset N` for the next page. A preview with `truncated: true` has more text. This command skips drafts. Mitty's default agent instructions request the episode previews at startup and clip previews on demand.
- `get` and `set` target the episode unless you specify `-c CLIP`, even when there is only one clip. Read the full text and its `revision` before writing with `--expect`. Pass `--text TEXT`, `--file PATH` or `--file -` for standard input. The editor saves automatically and offers a choice of versions if another writer changes the file.
- `source` is the project-relative file path. The first edit creates `description.md` in the episode or clip folder. A project with `implicitRoot: true` keeps its episode description in `episode-description.md` at the project root and clip descriptions under `acts/CLIP/description.md`. Renaming the implicit episode or creating another episode moves both descriptions into the regular layout. Project memory notes and drafts remain untouched.

## Project ideas

Use Ideas to collect provisional concepts for the entire project. Reading an empty Inbox creates no document. The desktop and CLI use one shared revision across all Idea Banks.

```sh
mitty ideas get
mitty ideas import ../sketch.png ../room.wav
mitty ideas media
mitty ui go ideas
mitty ui search "station"
```

Import copies files into `ideas/media/`. Place them from **Browse media** or write the ordered `data.boards` array back with `mitty ideas set --file boards.json --expect REV`. Pass the revision from `ideas get` and include every idea bank you want to keep. Use `--file -` to read the array from stdin. A revision conflict requires a fresh read.

Each idea bank has a unique `id` and `name`, plus `cards`, `links` and `strokes` arrays. Cards carry an ID, canvas coordinates, dimensions, text and a color. Use the imported `relPath` as `mediaPath` for a media card. A note can omit it. Links use card IDs. Stroke points are coordinate pairs. For example, the following object represents one idea bank in the array.

```json
{
  "id": "inbox",
  "name": "Inbox",
  "cards": [
    { "id": "n1", "x": 0, "y": 0, "width": 240, "height": 172, "text": "Station palette", "color": "#fff2bb" }
  ],
  "links": [],
  "strokes": []
}
```

Removing a card leaves its file available through `ideas media`. Ideas originals stay out of `asset list`, including `--references`. To promote one, copy it with the ordinary import command, for example `mitty import --location "Platform" ideas/media/sketch.png` from the project root.

## Storyboards

Each clip has a separate shot list. Read it first and use its revision when replacing the list.

```sh
mitty storyboard get -e ep-01 -c act-01
mitty storyboard set -e ep-01 -c act-01 --file shots.json --expect REVISION
mitty ui go storyboard -e ep-01 -c act-01
```

Both project commands return `revision` and `shots`. Pass just the ordered `shots` array to `set` with `--file PATH`, `--file -` for stdin or `--text JSON`. The following example shows one shot in an input file.

```json
[
  {
    "id": "opening",
    "imagePath": "assets/locations/Station/platform.png",
    "durationMs": 2500,
    "scene": "EXT. PLATFORM — NIGHT",
    "camera": "Wide shot",
    "dialogue": "",
    "marks": [
      { "frame": "start", "tool": "arrow", "color": "#ff4138", "width": 4, "points": [[0.2, 0.5], [0.8, 0.4]] }
    ],
    "action": "",
    "sound": "",
    "notes": ""
  }
]
```

Keep IDs unique and stable as shots move. Each shot requires a nonblank `id` and a positive integer `durationMs`. Text fields default to empty strings. Omit `imagePath` or set it to `null` for a blank panel. For a new frame, supply an indexed project-relative image path in this episode’s pool or a Core library path from `mitty asset list --references`. Previously assigned images may remain offline or rejected. To clear the board, pass `[]`.

The first change creates `storyboard.json` beside the clip’s draft. Shot numbers and start times follow array order. Edits leave the cut and its history intact. With the board open, `mitty ui state` reports `storyboard.revision`, `shotCount`, `dirty`, `conflict` and `error`. Use `storyboard get` for the saved shots.

Optional fields on a shot control placement and drawing.

- Supply `canvasX` and `canvasY` together for a custom position. Omit both for automatic layout. Moving a panel leaves playback order unchanged.
- Add `endImagePath` for a second picture in the same shot. The silent preview switches at the midpoint of the shot. Use `dialogue` for spoken lines.
- The canvas shows one heading per run of matching `scene` values in playback order. A blank value continues the current scene. A different heading starts a new scene and restarts the circled shot count. The desktop preserves existing `title` values as hidden metadata.
- Each mark targets a `start` or `end` frame. Use `pen` or `arrow`, a `#RRGGBB` color and a width from 1 to 16, default 4, measured at 640 pixels of image width. Each `[x, y]` point is normalized from 0 to 1 relative to the image. The origin is the top left. A mark accepts 1–4,096 points. The limits are 512 marks per shot and 250,000 points per act.

Prepare one saved frame and its marks as a temporary, full-resolution PNG.

```sh
mitty storyboard prepare opening -e ep-01 -c act-01 --frame start --expect REVISION
```

Use the shot ID. The default frame is `start`. Choose `--frame end` for the second picture. The optional `--expect` checks the saved revision. Mitty verifies the source is still available and eligible, decodes it with FFmpeg, flattens transparency over white and returns the local path in `data.path` with `--json`. No file is uploaded. Temporary files live outside the project in a private user cache. Preparing a reference also removes cached reference PNGs at least 24 hours old.

## Find characters, locations and props

All episodes and clips share **Characters** and **Locations**. Click **+** beside either collection to create an entry, then use **Import** to add images, video or audio. Click the pencil, double-click a name or press F2 to rename it. Keep a character's belongings in their profile and visuals. Existing standalone props stay in their original folders. Find them by name in **Search library** with **All types** selected, or open one with `mitty ui go prop NAME`.

The **Profile** tab opens the owner's `profile.md` beside its media. Use `mitty library` to find an entry. For direct document access, use `profile:characters/NAME.md`, `profile:locations/NAME.md` or `profile:props/NAME.md`. The `source` field gives the actual path on disk. Read the current revision with `mitty memory get "profile:characters/Pilot.md"`, then save the complete file using `mitty memory set "profile:characters/Pilot.md" --file ../profile.md --expect REVISION`. Renaming the library entry moves its profile together with its media. Use `asset list --references` to choose approved images, even when a profile contains media links.

Opening a character, location or prop defaults to `--tab all`. Characters show the profile, voice cards and visual references on one canvas. Locations and props group their media together next to the profile. In `mitty ui state`, `assets` contains all matching media IDs, `voices` contains the character's audio subset and `memory.document` identifies the same profile as the dedicated tab. Filtering media leaves the profile visible.

- Press ⌘K on macOS or Ctrl+K on Windows to focus **Search library** in the sidebar. Search covers entry names across the project, including empty folders. Search is case-insensitive for English names. Every space-separated term must match, in any order. Use the filter icon on the right to choose a collection. Press ↑ or ↓ to select a result, Enter to open it or Esc to clear the search and return to the full tree. The embedded terminal handles shortcuts when it has focus.
- Characters and Locations each list every entry in their own tab. Click the collection name to collapse it. The count beside a collection is the number of entries. The count at the end of a row is the number of assets in that entry. Long lists render only rows near the viewport. Search and keyboard navigation cover every entry.
- **Filter media** in the toolbar searches file paths, notes and image tags on the current canvas. It works independently of the library search.

In **Locations**, use [Episode tags](Desktop.md#find-locations-by-episode) to link one shared location to several episodes. The sidebar filter changes only the desktop list. `mitty library` and `mitty location list` search the shared project library independently of that filter.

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

### Generation Pool

```sh
mitty import ../take.mp4 -e ep-01
mitty pool list -e ep-01
mitty pool edit ASSET_ID -e ep-01 --title "Station exit" --model "Camera A"
mitty pool edit ANOTHER_ASSET_ID -e ep-01 --group 1
mitty ui go pool -e ep-01
```

Join the returned `assetId` to `mitty asset list -e ep-01` for the path, duration, tags and `picked` flag. Numbers are permanent within an episode. They are allocated in path order for each new batch on first access. A blank title restores the file stem. Use an existing number for `--group` to join its stack or the source’s own number to detach. Each version keeps its number. An empty `usedIn` means no saved storyboard, clip or layer references the source.

New episode imports go to `episodes/EP/generations/`, or `episode-generations/` for an implicit episode. Older per-clip media folders stay indexed in the same pool. An explicit `-c CLIP` retains the legacy per-clip destination. Omitting both options imports into project-wide Unsorted.

### Tag and filter images

Use the ID or project-relative path of a production image or any Generation Pool source. Each key holds one value per image. Setting the same key again changes only that value. Use any language. Keys cannot contain `=`. Values can.

```sh
mitty asset tag ID style "Live action"
mitty asset tag ID view Turnaround
mitty asset list --references --character "Pilot" --tag "style=Live action" --tag view=Turnaround
mitty asset untag ID view
```

Read the `tags` object in the asset result. Each `--tag` adds an exact, case-sensitive match. All supplied pairs must match. Combine these with `--references` to keep rejected images out of generation inputs. Filtering or editing tags leaves notes and Core status intact. [Edit tags on the canvas](Desktop.md#tag-and-filter-images) to review the same data in the desktop app.

## Edit clips and render

A clip owns one timeline, saved in its `cut.yaml`. It can contain other clips, so a scene or the whole film is also a clip. Use folder names such as `act-01` or `clip-02` with these commands. The desktop shows both as **Clip 01** and **Clip 02**.

```sh
mitty clip list
mitty clip create "Rooftop"
mitty clip group act-01 clip-02 --as "Opening"
mitty clip insert "Rooftop" --into "Opening"
mitty cut show -c "Opening"
mitty cut export ../opening.mp4 -c "Opening"
mitty clip ungroup "Opening"
```

- `clip list` returns `clips` with each `name`, `durationSec`, the `children` it plays and any `problem` that blocks export.
- `clip group` makes a clip that plays the named ones back to back in project order and returns its folder name in `clip`. Without `--as` it takes the next free number. Grouping never copies or moves the originals.
- `clip insert NAME --into CLIP` plays one clip inside another. Add `--at SEC` to choose the start. The command fails if the clip would end up containing itself.
- `clip ungroup NAME` replaces the group with its `children` wherever it was used. `removed` is true when the group only held a timeline, in which case its folder moves to `.mitty/trash/`. Otherwise it stays with an empty timeline.

On a timeline, a nested clip is an item whose `assetRelPath` points at another clip's `cut.yaml`. Move, split, fade or delete it with the usual `cut` commands. An item with `toEnd: true` follows the end of the clip inside it, so later items move when that clip changes length. `cut trim CLIP right` sets a fixed end instead. Two commands work on parts of a timeline.

```sh
mitty cut group CLIP_ID OTHER_ID -c "Opening"
mitty cut ungroup CLIP_ID -c "Opening"
```

`cut show` keeps nested clips as single items in `data.cut.clips`. When there are any, `data.program` lists the media that actually plays, and `data.program.problems` names a missing or unreadable clip. Edit layers and subtitles in the clip that owns them.

### Episodes and the original timeline

A project with one episode needs neither `-e` nor `--scope`. Use `mitty episode list` to find episode IDs and pass `-e EP` when there are several. In the desktop editor, [switch episodes](Desktop.md#switch-or-create-an-episode) by clicking the project name, then open **Episode cut** in the sidebar.

| Button | What it plays | How to edit |
| --- | --- | --- |
| **Episode** | Mitty assembles the clips in order on demand. Empty clips take no time. Each one runs to the end of its last item on V1, A1 or A2. A clip that already plays inside another one is left out. | Click a block to seek, drag it to reorder or double-click it to edit the clip. **Show tracks** reveals the individual tracks. **Show clips** restores the blocks. |
| **Clip** | A single clip's timeline, saved in its `cut.yaml`. | Switching from **Episode** opens the clip at the playhead. Use the menu to change clips. Edit shots, audio and layers here. |
| **Original** | An independent timeline saved in the episode’s `cut.yaml`. | Edit and export it independently. Reordering clips leaves this timeline intact. |

This example assumes the first episode has two clips. The final two exports require subtitles within the episode. Pass every clip in the episode to `clip order` exactly once. Mitty saves the order in the episode's `acts/order.json` and keeps folder names and asset paths unchanged. New clips go at the end.

```sh
mitty clip list -e ep-01
mitty clip order -e ep-01 clip-02 act-01
mitty cut show -e ep-01 --scope episode
mitty cut show -e ep-01 -c clip-02
mitty cut show -e ep-01 --scope original
mitty cut export ../ep-01-episode.mp4 -e ep-01 --scope episode
mitty cut export ../ep-01-clip-02.mp4 -e ep-01 -c clip-02
mitty cut export ../ep-01-original.mp4 -e ep-01 --scope original
mitty cut export ../ep-01-captioned.mp4 -e ep-01 --scope episode --subtitles burn
mitty cut export ../ep-01.srt -e ep-01 --scope episode --subtitles srt
```

The desktop [episode timeline](Desktop.md#arrange-clips-on-the-episode-timeline) opens with one block for each nonempty clip. Both display modes use the same full assembly. In `mitty cut show -e ep-01 --scope episode`, read these JSON fields.

- `data.cut.sections` gives each clip's zero-based `index`, folder name in `act`, `startSec` and `durationSec` in playback order, including empty clips.
- Each section reports `clipCount` across all media tracks and `cueCount` for the captions included in the assembly. When it has a V1 item, `firstVideoId` identifies the source asset of the earliest V1 clip. Use it to look up a thumbnail. These summaries are computed when the episode is read.
- `data.cut.clips` contains the individual V1, A1 and A2 clips at episode times. `data.subtitles.cues` contains the assembled S1 captions.

To change an item or caption, run `mitty cut show -e ep-01 -c clip-02` and use the IDs and local times from that clip. Episode IDs for items and cues include a clip prefix. Use `clip order` to reorder the assembly. Commands that omit both `-c` and `--scope` target **Original**, including `mitty ui go cut`. CLI edits use the scope in the command regardless of the displayed view.

## Create a rough cut from imported media

Start with an empty project and substitute paths to your own media. Run each command separately.

```sh
mitty init "./my-film"
cd "./my-film"
mitty character create "Partner"
mitty location create "Platform"
mitty prop create "Ticket"
mitty draft set -e ep-01 -c act-01 --file ../draft.md
mitty import --character "Partner" ../face.png ../voice.wav
mitty import --location "Platform" ../station.png
mitty import --prop "Ticket" ../ticket.png
mitty import ../take.mp4
mitty index
mitty asset list --generations --kind video
mitty asset archive generations/take.mp4 -e ep-01
mitty asset pick episodes/ep-01/generations/take.mp4
mitty srt set episodes/ep-01/generations/take.mp4 --auto --file ../lines.txt
mitty cut append episodes/ep-01/generations/take.mp4 -c act-01
mitty cut append "assets/characters/Partner/voices/voice.wav" --at 0.4 -c act-01
mitty cut show -c act-01
mitty cut export ../preview.mp4 -c act-01
```

With the app closed, imports register assets. Run `index` to prepare metadata, thumbnails, waveforms and standalone audio previews. Check `errors` in the result for any failures. Mitty plays videos and their sound directly from the original files. Indexing does not transcode video.

MP4 exports use the original media at 1080p and 24 fps. The default `--subtitles none` leaves the picture clean. Use `--subtitles burn` to render the selected cut’s subtitles, including per-cue styles and animation. Mitty bundles [Montserrat](../src-tauri/fonts/OFL.txt) and uses installed fonts for other families and additional scripts. Burning uses FFmpeg’s APNG decoder and overlay filter. It works without libass.

Use `--subtitles srt` with a separate `.srt` filename to export UTF-8 text and timing only. SRT export requires no video encoding. Both subtitle modes omit cues outside the cut and stop at the end of the media. Choose a different filename from any source take’s sidecar.

If the destination exists, pass `--force`. Even with that flag, Mitty protects the source files in the current cut and existing media in `assets/`, `generations/`, `episodes/`, `acts/` and `memory/`. Use a separate output directory for finished videos.

### Project command reference

| Task | Command |
| --- | --- |
| Create a project, inspect its structure and statistics, index media | `init PATH`, `status`, `index` |
| Clips | `clip list`, `clip create NAME`, `clip rename OLD NEW`, `clip order CLIP...`, `clip group CLIP CLIP...`, `clip ungroup CLIP`, `clip insert CLIP --into OTHER [--at SEC]`. `act` still supports `list`, `create`, `rename` and `order`. |
| Characters, locations, props and episodes | `character`, `location`, `prop` and `episode` each support `list`, `create NAME` and `rename OLD NEW`. |
| Project memory | `memory list [DIR]`, `memory mkdir`, `memory create`, `memory get`, `memory set`, `memory import`, `memory rename`, `memory reveal` |
| Descriptions | `description list [-e EP]`, `description get -e EP [-c CLIP]`, `description set -e EP [-c CLIP] --file PATH --expect REVISION` |
| Storyboards | `storyboard get -e EP -c CLIP`, `storyboard set -e EP -c CLIP --file PATH --expect REVISION`, `storyboard prepare SHOT_ID --frame start` |
| Drafts | `draft get`, `draft set --text TEXT` or `draft set --file PATH`. Use `-` as the filename to read stdin. |
| Imports | `import FILE...` with an optional `--character NAME`, `--location NAME`, `--prop NAME` or `--clip NAME` |
| Search, select takes and star voices | `asset list --search QUERY --kind audio --picked`, `asset show ID`, `asset pick ID`, `asset unpick ID` |
| Manage reference images | `asset list --references`, `asset reject ID`, `asset list --include-rejected`, `asset restore ID` |
| Move canvas cards, add notes and archive takes | `asset move ID X Y`, `asset note ID TEXT`, `asset archive ID -e EP` |
| Source subtitles | `srt get ID`, `srt set ID --file FILE`, `srt set ID --auto --text TEXT`, `srt clear ID` |
| S1 subtitle track | `cut show -c CLIP`, `cut subtitles TRACK_JSON -c CLIP`. Use `--scope original` for the original cut. |
| Rough cuts and voiceovers | `cut show`, `cut append ASSET [--at SEC] [--in SEC] [--duration SEC]`. Video creates linked V1 and A1 clips. Standalone audio goes to A2. `--in` and `--duration` place only part of the source. |
| Shots inside a video | `asset shots ID` lists the start and end of each shot. Pass them to `cut append`, or split at one of the `cuts`. |
| Group or open nested clips on a timeline | `cut group CLIP CLIP...`, `cut ungroup CLIP` |
| Split, unlink or remove clips | `cut split [CLIP] --at SEC`, `cut unlink CLIP`, `cut delete CLIP [--also CLIP]`. Deleting a linked clip removes its partner from the timeline too. The source files remain intact. |
| Move, trim and make J-cuts or L-cuts | `cut move CLIP --to SEC [--also CLIP]`, `cut trim CLIP left --delta 0.2`, `cut trim CLIP right --delta -0.1 --solo`. Positive deltas move the edge right, negative deltas left. `--solo` works like holding Alt. `--also` repeats for more clips. Clips on one track never overlap: a move or `cut append --at` lands in the nearest place with room, and an edge stops at the next clip. Read the new times from the reply. |
| Set the volume of a sound | `cut volume CLIP --db -6`. Add `--muted` to silence it or `--also OTHER` for more clips. |
| Fade a single clip | `cut fade CLIP --in 0.3 --out 0.5`. Supply both durations in seconds. Use zero to clear an edge. |
| Images and videos in a shot | `cut layer add`, `cut layer set`, `cut layer replace`, `cut layer reset`, `cut layer remove` |
| Export | `cut export PATH.mp4 [--subtitles burn]` or `cut export PATH.srt --subtitles srt` with `-c CLIP`, `--scope episode` or `--scope original` |

## Edit cut subtitles

Run `mitty cut show -c act-01` first. The response includes `data.subtitles` when the cut has an authored S1 track or visible sidecar cues. On an untouched cut, Mitty reads the current V1 source files’ `.srt` sidecars and applies trims, repeats, gaps and overlaps. These cues are absent from `data.cut` and its revision. Changing a sidecar alone does not change that revision.

The following example **replaces the entire S1 track** on a clip at least two seconds long. Copy the current `data.subtitles` and edit its cues to keep existing captions. Use `--expect REVISION` with the cut revision to guard against competing timeline edits.

```sh
mitty cut subtitles '{"style":{"fontSize":52},"cues":[{"id":"intro","startSec":0.2,"endSec":2,"text":"Opening title"}]}' -c act-01
```

- Use unique cue IDs and absolute times in seconds within the cut. Overlaps are allowed. Use `\n` for a line break inside a caption. Each cue can have its own complete `style` in place of the track style.
- Use the style object returned by `cut show` to preserve all settings. Missing fields take cinematic defaults. The `preset` field accepts `cinematic`, `retro`, `anime` or `tiktok`. Changing this label alone leaves the other style fields at their supplied or default values. To reproduce a customized look, supply its actual values, including `fontFamily`, `fontSize`, `fontWeight`, `letterSpacing`, `color`, `strokeColor`, `strokeWidth`, `shadowOpacity`, `opacity`, `backgroundOpacity`, `bottomPercent`, `animation` and `highlightColor`. Sizes are in pixels at 1080p. Colors are `#RRGGBB` and opacity values range from 0 to 1. Animations are `none`, `fade` or `highlight`. Highlight advances evenly across words or across graphemes in an unspaced CJK phrase.
- The first edit saves the whole track in `cut.yaml`. Later edits to source sidecars or V1 clips leave those saved cues in place. Passing `'{"cues":[]}'` clears the track and keeps it independent. Source sidecars remain unchanged. Undoing the first edit in the open desktop project restores live sidecar timing.
- Each clip and the original cut have separate tracks. A nested clip brings its own captions along. The read-only episode places each clip’s cues at its offset and cuts them off at its boundary. Shortening the media can hide saved captions. Extending it reveals them again.

## Set the volume

```sh
mitty cut volume AUDIO_ID --db -6 -c act-01
mitty cut volume AUDIO_ID --db 3 --also OTHER_ID -c act-01
mitty cut volume AUDIO_ID --muted -c act-01
mitty cut volume AUDIO_ID --muted false -c act-01
```

The volume belongs to one A1 or A2 clip and leaves the source file unchanged. Give it in decibels from -60 to 12, where 0 is the original level and -60 is silent. A V1 clip stands for the sound linked to it. `--also` sets further clips to the same volume in the same undo step. Muting keeps the volume for later.

Monitor, export and fades all use this level. Levels above 0 can distort sound that is already loud. The optional `volumeDb` and `muted` fields in `cut.yaml` and `cut show` appear only when they differ from the original. Splitting keeps them on both pieces.

## Fade video or audio

Run `mitty cut show -c act-01` to find the clip IDs. Replace `VIDEO_ID` and `AUDIO_ID` with the IDs of the individual clips, even when V1 and A1 are linked.

```sh
mitty cut fade VIDEO_ID --in 0.5 --out 0.75 -c act-01
mitty cut fade AUDIO_ID --in 0 --out 1 -c act-01
```

V1 fades the complete shot, including its layers, from or to black. A1 and A2 fade each clip from or to silence before mixing. Both durations must be finite and non-negative, and their sum cannot exceed the clip length. The optional `fadeInSec` and `fadeOutSec` fields in `cut.yaml` and `cut show` default to zero.

Splitting keeps the fade-in on the left piece and the fade-out on the right. Trimming preserves the opposite edge first. Mitty shortens fades as needed to fit the remaining clip.

## Edit shot layers

Move the playhead to a V1 shot and click the stacked squares beside the playback controls. **Shot Layers** temporarily replaces the media panel on the left. The first row is the frontmost layer.

Choose **Add layer** to search for an imported image or video. Drag the image or its center handle to reposition it. Drag a corner to resize proportionally, or enter **X**, **Y** and **Size** values. Select a covered layer from the list. Use **Front** or **Back** to move it to the top or bottom of the stack. Choose **Done**, press Esc or start playback to close the panel. Position and size apply to the entire shot. Elements already rendered into a single video cannot be adjusted separately.

Codex and Claude Code can use the same commands. This example edits **Original** and assumes both images have already been imported. Replace `CLIP` with the target V1 clip ID from `mitty cut show`. For a clip, add `-c CLIP` to both the query and each edit.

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
- Overlay videos play muted and hold their last frame if they end before the shot does. Splitting and trimming preserve source timing. A replacement `base` video must cover the original in-point and duration. S1 follows the replacement video until the first subtitle edit. A1 and A2 stay unchanged.
- All of these edits work with the app closed. With the app open, run `mitty ui go cut -e EP -c CLIP` or `mitty ui go cut -e EP --scope original` to open an editable timeline. Use `mitty ui seek SEC` to find the shot, then `mitty ui layers badge` to pause and select the layer. In `mitty ui state`, `transport.layers` reports effective values from back to front. The `manual` field identifies manual adjustments. Run `mitty ui layers --close` to close the panel.

## Control the desktop app

```sh
mitty ui launch
mitty ui open .
mitty ui expand -e ep-01 -c act-01
mitty ui go selects -e ep-01 -c act-01
mitty ui state
mitty ui go cut -e ep-01 --scope episode
mitty ui seek 0.5
mitty ui play
mitty ui pause
```

| Task | Command |
| --- | --- |
| Launch, open, create, return to the project picker or quit | `ui launch`, `ui open PATH`, `ui open PATH --create`, `ui close`, `ui quit`. Return to the project picker before quitting. |
| Project ideas | `ui go ideas`, `ui search QUERY`. Inspect `ideas` in `ui state` for the active idea bank ID, counts, revision and save status. |
| Project memory | `ui go memory [PATH]`, `ui expand --memory DIR`, `ui collapse --memory DIR` |
| Recent projects | `ui recent`, `ui forget PATH`. Forgetting a project removes only the shortcut. |
| Characters, locations and props | `ui go character NAME --tab all\|visuals\|voices\|profile`, `ui go location NAME --tab all\|visuals\|profile`, `ui go prop NAME --tab all\|visuals\|profile` |
| Search library names | `ui search QUERY --library [--kind prop]`, `ui search "" --library` |
| Expand or collapse episodes and clips | `ui expand -e EP [-c CLIP]`, `ui collapse -e EP [-c CLIP]`. The current page stays open. Expanding a clip also expands its episode. Inspect `tree` in `ui state` for each level's state. |
| Project-wide Unsorted takes | `ui go generations`, `ui target CLIP -e EP` |
| Episode or clip description | `ui go description -e EP [-c CLIP]`. Inspect `memory.document` in `ui state` for the current file and revision. |
| Episode Generation Pool | `ui go pool -e EP` |
| Draft, Storyboard and legacy clip views | `ui go draft`, `ui go storyboard`, `ui go act`, `ui go selects`. Specify `-e EP -c CLIP` to target a clip. Navigation expands the tree automatically. |
| Preview and edit | `ui go cut -e EP --scope episode`, `ui go cut -e EP -c CLIP`, `ui go cut -e EP --scope original`. Inspect `transport` in `ui state` for the scope, current clip in `act`, time and sections. |
| Filter, select and focus | `ui search QUERY`, `ui search ""`, `ui select [ID]`. On the cut page, use a clip ID. |
| Pan and zoom the canvas | `ui camera --x 20 --y 40 --zoom 1.2`. Omit all arguments to reset. |
| Preview media and control playback | `ui preview ASSET` plays a video or voice from a canvas or cut. On a clip’s timeline it also accepts another clip’s `cut.yaml` path. `ui stop` closes the preview. In a cut, `ui pause` pauses the open source, while `ui play` and `ui seek SEC` close it and return to the cut. With no source preview open, `ui stop`, `ui seek SEC`, `ui play` and `ui pause` control the cut. |
| Current shot layers | `ui layers [ID]`, `ui layers --close` |
| Terminal panel | `ui terminal show`, `ui terminal hide`, `ui terminal --width 420` |
| Terminal tabs | `ui terminal list`, `ui terminal new`, `ui terminal select --tab ID`, `ui terminal rename --tab ID --name NAME`, `ui terminal close --tab ID` |
| Inspect the window and dismiss messages | `ui state`, `ui dismiss` |

The sidebar shows one active episode. Use `ui go cut -e EP --scope episode` to switch directly to another episode’s assembly. In `ui state`, `episode` identifies the active episode and `tree` reports expansion for all episodes. The `transport.clips` list contains individual clip IDs in both episode views. When a nested clip is on screen, `transport.picture` gives the ID of the media playing inside the block in `transport.active.v1`. Selecting a clip with `ui select ID` opens the detailed tracks automatically.

Pass dialog choices directly as arguments. The app may report `busy` while someone edits a draft, a storyboard, subtitles, a tab name or layer values, or drags a clip or layer.

During a source preview, `ui state` reports the open asset in `preview` and the player's clock, mute, pause, end and error state in `video`. Once the player loads the video, `video.videoWidth` and `video.videoHeight` give the intrinsic dimensions in pixels, independent of window size. In a cut, `transport.source` gives the `kind` (`video`, `audio` or `clip`), `id`, `time` and `playing` state of the source player. It is null while the monitor shows the cut.

In a cut, use `transport.playhead` for timeline seconds and `transport.backend` to select the relevant diagnostics.

`transport.timeline` reports the visible window with its rendering margin, the scale in pixels per second, and mounted and total counts for timeline items, cues and episode blocks. The number of mounted items depends on zoom and selection. Use `transport.clips` for the full list of clip IDs, including items outside the viewport.

- With `native`, `transport.native` reports the macOS player's sampled time, status, playback state and seek count. The native time is in timeline seconds. Picture and both audio tracks share this clock. A sample can lag the displayed playhead between updates.
- With `native-audio`, the same clock drives both audio tracks while the WebView draws the picture. The monitor can report a separate muted video decoder. Compare its source time against the playhead using the clip's in-point.
- With `webview`, `transport.audio.a1` and `transport.audio.a2` report source time in seconds, pause state, media errors and cumulative seek counts. These clocks use each clip's in-point. Convert to timeline seconds with `startSec + time - inSec`. A gap can leave a track inactive.

The `monitor` and `audio` fields describe WebView media elements. Do not interpret an absent element as a decoder failure during native playback.

When the WebView draws the picture, inspect `transport.compositor` independently of the audio backend. Its `mode` is `webgl2` for an active GPU stack or `dom` for the normal single layer and fallback path. Check `fallback` for a renderer error. The frame and upload counters describe work done by this compositor. They do not measure dropped frames.

The `predecode` object identifies the paused, muted source prepared for a later interval. A reuse counts a standby decoder promoted to the current shot. A hit means the decoder already had a frame near the requested time. A seek can reuse the element but still require a different frame. A continuous split that reuses the active decoder needs no standby source.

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

The commands `memory get PATH`, `draft get`, `storyboard get`, `srt get` and `cut show` return a `revision`. When several people or agents work together, pass the revision you read to the next write command. If the revision has changed, the CLI refuses to overwrite the newer version.

For an editable cut, `revision` tracks the authored timeline. Editing a source SRT can change the effective `subtitles` returned by `cut show` while that revision stays the same. Use `srt get` and its own revision when editing a sidecar. Both connected and headless clients receive the full cut from `cut show` and successful timeline edits.

```sh
mitty draft set --expect REVISION --file draft-next.md
mitty srt set ASSET --expect REVISION --file subtitles.srt
mitty cut --expect REVISION split CLIP --at 1.2
```

Mitty still reads `acts/`, `.mitty/cut.yaml` and `assets/scenes/` at the root of older projects. Adding a second episode moves the legacy clips and cut into the first episode. Canvas data, drafts, cuts and sidecar subtitles remain plain text for review. After closing the project, you can rebuild the SQLite index, thumbnail and audio caches and session locks.

Local control uses Unix domain sockets or Windows named pipes. Mitty stores session descriptors in the user's cache directory and keeps control tokens out of project files. Update both the CLI and desktop app to versions that support the protocol. Close older windows before the first upgrade.

## Run local tests

```sh
cargo test --locked --workspace --manifest-path src-tauri/Cargo.toml
node --test scripts/*.test.mjs
pnpm test:desktop
```

The desktop tests use an isolated session, a hidden private window and temporary generated media. They verify responses from the live UI, memory folders, external edit synchronization, previews, take selection, act order, all three cut scopes, export, closing and reopening.
