# Mitty desktop guide

[Mitty overview and setup](../README.md) · [CLI guide](CLI.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Project folder layout](#project-folder-layout)

To make a first cut, open an act, import a take into **Generations**, click **Select**, then open **Selects** and click **+** on the take. Open **Act cut** to play the edit or **Episode cut** to watch the acts in sequence.

## Start a project and plan the story

On the **Projects** screen, choose **New Project**, enter a name and location, then click **Create**. To return to an existing film, choose **Open Folder** or select a recent project. To change projects later, click **All projects** above the project name. This closes the current project and returns to the picker.

A new project opens at **Episode 01 → Act 01 → Draft**. Use the **Episodes**, **Characters** and **Locations** tabs to switch sections. Mitty remembers your last selection in each section until you close the project.

### Switch or create an episode

From any tab, click the **project name** at the top of the sidebar to open **Switch episode**. Each row shows the episode name and act count. A checkmark marks the active episode.

- **Switch episodes.** Click a row. Mitty returns to the last page you visited in that episode while this project has been open. On the first visit, it opens the first act’s **Selects** if there are picks, **Generations** if there are other takes, or **Draft** if the act is empty.
- **Create an episode.** In the same dialog, choose **New episode**, enter a name and click **Create episode**. The new episode opens on **Act 01 → Draft**.

In **Episodes**, the sidebar shows just the current episode and its acts. Expand a folder to open its description or pages. **New act** adds an act to this episode. To rename a folder, click the pencil, double-click the name or press F2. Characters, locations and Memory remain shared across episodes.

| Where to write | What belongs there |
| --- | --- |
| **Memory** below the current episode | Worldbuilding, visual style and story arcs shared across the film |
| **Episode Description** inside an episode | A short outline of the episode |
| **Act Description** inside an act | What happens, who is involved and why it matters |
| **Draft** inside an act | The full script for that act |
| **Storyboard** inside an act | Ordered shots with stills, timing and directing notes |
| **Profile** inside a character or location | Details specific to that character or place |

**Memory** starts empty. You can create notes and nested folders, import attachments or open the folder in your file manager. Markdown and text notes save automatically. Attachments stay out of the media bin.

Mitty creates each `description.md` on first edit and moves it with its episode or act. If a description, profile or note changes on disk while you edit, compare the two versions before choosing which to keep.

Codex and Claude Code can read [project memory](CLI.md#project-memory) with `mitty memory list` and `mitty memory get path/to/note.md`. [Description previews](CLI.md#episode-and-act-descriptions) let them read the outline without loading scripts. Mitty preserves existing notes and custom agent instructions.

### Plan shots in Storyboard

Open **Storyboard** just below **Draft** in an act. Start with **Choose frame** or use **Add shot** for a blank three-second panel. Write the scene, shot title, camera direction, action and dialogue beside the pictures. Click the duration or **Edit** to adjust seconds to millisecond precision and add sound directions or notes.

- **Choose frame** and **Replace** search paths in this act and the Core library. Import new stills under this act’s **Generations** or in the shared library.
- **End frame** adds a second picture to the same shot. **Play** shows the first picture for half the shot and the second picture for the remaining half. Playback is silent and includes each picture’s own marks.
- **Pan** by dragging the background or scrolling. Pinch or hold Ctrl or ⌘ while scrolling to zoom around the pointer. **Fit** shows the whole canvas. Click a number in the strip to center that shot.
- **Arrange** shots freely by dragging their headers. **Guides** draws arrows in playback order. **Move earlier** and **Move later** change that order. **Tidy** resets the layout to a single column in playback order.
- **Insert after** adds a shot after the selection. **Remove shot** asks for confirmation. The media, script, cut and exports stay unchanged.

### Draw motion and prepare a reference

Select **Motion**, choose a color and line width, then draw directly on a start or end image with a pointer or stylus. An arrowhead follows the final direction of the path. Use **Pen** for lines without arrowheads. Hold Shift while dragging for a straight line. Choose the pointer tool to move panels again.

Drag the eraser across strokes to remove them. The toolbar’s undo, redo and clear buttons affect the selected frame. Replacing or clearing a marked image asks for confirmation before removing its marks. To cancel an unfinished stroke, press Esc.

Select a frame and click **Prepare reference** to save pending edits, create a temporary full-resolution PNG and reveal it in the file manager. Use **Copy path** to pass the file to a model. The PNG contains only that picture and its marks, with white behind transparent pixels. Mitty leaves the original untouched and uploads nothing. The file is temporary. Copy it elsewhere to keep it.

Edits save automatically to the act’s `storyboard.json`. If another editor changes the file at the same time, compare the saved shots with your local edits. Choose **Save my version** to replace the saved list or **Discard unsaved edits** to load the latest file. A missing or later rejected frame stays linked until you change it.

## Build the reference library

In **Characters** or **Locations**, click **+** to create a named folder, then choose **Import**. Each entry opens in **All**, with its profile and media on one canvas. Pan or zoom to explore the board and drag cards to arrange them.

- **Characters** have separate **Visuals** and **Voices** views. Use **Add visual** or **Add voice** to import directly. Describe a character’s belongings in their profile and keep the reference images in **Visuals**.
- **Locations** group references in **Media**. Use **Add media** to import files for that place.
- **Profile** opens the full editor. Characters have **Identity**, **Appearance** and **Personality** fields. Locations have **Description**, **Atmosphere** and **Lighting**. Leave undecided fields empty. Use **Edit Markdown** to change headings or add sections. Free-form documents open in the plain text editor.

Profiles save automatically to `profile.md` beside the media. Moving the folder keeps them together. For older entries without a profile, the first edit creates the file.

### Find a reference

**Search library** finds folders across the project, even empty ones. Type words in any order and narrow the results by type. **Filter media** searches filenames, paths and notes on the current canvas.

Older folders under `assets/environments/` and `assets/scenes/` appear in **Locations** and keep their original paths. To open an existing entry under `assets/props/`, search for its name with **All types** selected. See the [library commands](CLI.md#find-characters-locations-and-props) for equivalent searches from the terminal.

### Find locations by episode

Select a location and click **Episode tags** below the sidebar search field. Check every episode that uses the location and click **Save**. **Clear all** followed by **Save** removes the assignments. The location keeps one shared profile and media folder. Opening the dialog, filtering and cancelling leave files untouched.

Choose an episode under **All episodes** or choose **Untagged**. Type in **Search library** to narrow the list further. If the current location drops out of the results, Mitty opens the first match. Choose **Show all locations** when there are no matches. Returning to **All episodes** removes the episode filter. Filtering locations leaves the active episode unchanged.

Mitty saves assignments in the location’s `mitty-episodes.json` and creates `acts/mitty-episode-id` for each tagged episode. These files keep the links intact when you rename either folder. Include them in project backups.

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

Use the player controls to pause, seek or adjust volume. Sidecar subtitles use the Cinematic style. Toggle **Subtitles** in the header to hide or show them. **Fullscreen** expands the video and subtitles together, filling the app window on systems without fullscreen support. Press Esc to exit fullscreen and again to close the preview.

Hover previews, the player and timeline layers all read the original video. The picture scales to fit the view. Mitty skips any compressed video previews left by older versions. If a video fails to play, check that the original file is available and your system supports its format and codec.

### Timeline playback on macOS

For supported cuts, Mitty plays the original video and both audio tracks together with AVFoundation. This keeps dialogue and picture on one clock when a new take starts or one track crosses a gap. The timeline controls, subtitle overlay and export options stay the same.

Cuts with overlays, stills or custom placement keep the interactive layer editor. On macOS, supported audio tracks still play together through AVFoundation. Mitty falls back to WebView playback on other platforms or if native playback is unavailable. Source previews and hover playback remain separate from the timeline.

While paused, Mitty can prepare playback at the current position. When the WebView draws a cut, it can prepare one upcoming video without playing its sound. Compatible devices use WebGL2 for multiple layers. If the GPU surface becomes unavailable, the existing layer elements remain available for playback and editing.

Run `mitty ui state` while a cut is open to check [which player is active](CLI.md). To compare the compatibility player, quit Mitty and launch it from a terminal with `MITTY_DISABLE_NATIVE_PLAYBACK=1 mitty ui launch`. Quit and launch normally to restore automatic selection.

## Edit an act

Open **Act cut**. In **Picks & Voices**, the **Picked** filter shows only voices you’ve starred. Choose **All** to see every available voice, including when you haven’t starred any. The filter leaves the video list and the timeline unchanged.

Click a source name to preview a video or listen to a voice. Click the same voice again to stop. Previewing pauses the cut and keeps your place.

Click **+** beside a source to append it. A video creates linked picture and sound clips on **V1** and **A1**. Standalone audio goes to **A2**, where it can overlap the original sound.

Use **Play** below the monitor to review the edited picture and both audio tracks. You can also preview a full video with the **Play** button on a V1 clip, in **Shot Layers** or in the layer picker.

Click or drag the ruler to pause and seek. You can also click anywhere on **S1**, **V1**, **A1** or **A2**. In **Episode cut**, choose **Show tracks** to see these lanes. Clicking a clip selects it. In **Act**, **Original** and **Episode** cuts, you can also click gaps and empty track space beyond the last clip. This leaves the export duration unchanged. Pressing **Play** past the end restarts the cut from the beginning.

Drag a clip to move it or drag an edge to trim it. Linked clips move and trim together. Hold Alt while dragging an edge to let sound start before the picture or continue after it. Choose **Unlink** to edit the pair independently. Removing a linked clip removes its partner from the timeline and leaves both source files on disk.

### Edit and style subtitles

**S1** starts with the subtitles from the visible parts of your video takes. The first subtitle edit saves an independent track for this **Act** or **Original** cut. Subsequent picture trims and source SRT edits leave its timing intact. Editing S1 leaves the source files alone. Undoing that first edit restores the connection to the sources.

1. Click an S1 caption or choose **Subtitles** above the ruler. Use the arrows in the panel to step between captions. Click **+** beside **S1** to add one at the playhead.
2. Edit the text and use Enter for a line break. Click away or press ⌘Enter or Ctrl+Enter to save. Drag the caption to move it, drag an edge to trim it or enter **Start** and **End** in seconds. Click the trash button to remove a caption.
3. Choose **Cinematic**, **Retro Yellow**, **Anime** or **TikTok**. The monitor previews the font, size, weight, spacing, position, colors, outline, shadow and opacity. Use **Backdrop** for a translucent black box behind the text. **Fade** softens each end. **Word highlight** divides the available time evenly across words or characters in an unspaced CJK phrase.
4. Choose **Apply to all** to copy the selected style across this cut and use it for new captions. Otherwise changes affect only the selected caption.

In **Episode cut**, choose **Show tracks** to review the assembled S1 track. Select a caption and choose **Edit in act** to make changes. Subtitles never extend the running time.

### Fade a clip in or out

In an **Act** or **Original** cut, click the clip and choose **Fades** beside the undo arrows. Check the track shown on the button. **V1** fades the whole picture, including shot layers, to or from black. **A1** and **A2** fade the selected sound to or from silence. You can fade one track without unlinking picture and sound.

Drag the **Fade in** and **Fade out** sliders or enter seconds. Use zero for a hard edge. The two durations together must fit within the clip. **Apply** saves both as one undo step. To clear both fades, choose **Reset** followed by **Apply**. **Cancel** or Escape discards the changes.

Small ramps along the bottom of each clip mark its fades. Trimming shortens a fade if it no longer fits, starting with the edge you trim. Splitting keeps the fades on the original outer edges and limits each one to the length of its piece.

In **Episode cut**, choose **Show tracks**, select a clip and open **Fades** to see the saved durations. Choose **Edit Act** in the panel to open the clip’s act, then select the clip there to change its fades.

### Zoom the timeline

**Act**, **Original** and **Episode** cuts open with the entire cut in view and space at the end. Use the magnifying glasses or drag the slider above the ruler. The minimum scale is 1.6 pixels per second for short cuts and one fifth of the **Fit** scale for long cuts. Zoom centers on the playhead when visible, or the middle of the view otherwise.

Press **+** or **=** to zoom in, **−** to zoom out and **0** to fit the whole cut. These shortcuts work without focusing the slider. You can also use the numeric keypad or hold Ctrl or ⌘ with any of these keys. Text fields, dialogs and the terminal keep their own shortcuts.

Hold Ctrl or ⌘ and scroll over a track or the ruler to zoom around the pointer. Click **Fit** to show the whole cut again, including audio that continues past the last image. The fitted view adjusts when you resize the window or toggle the terminal. Zooming leaves the cut and its undo history unchanged.

If a V1 clip is too narrow for its **Play** button, double-click the clip to preview the source. Zoom in to reveal the trim handles on very short clips.

### Undo and redo

Use the two arrows above the left end of the ruler to **Undo** or **Redo** an edit. Both actions pause playback. A linked picture and sound edit counts as one step. Clip additions, splits, trims, moves, unlinks, fades, removals and shot layer changes all use the same history.

Each **Act** and **Original** cut keeps up to 100 edits while the project is open, including edits made through the connected CLI. Switching cuts keeps their histories separate. A new edit clears redo for that cut. Changing its `cut.yaml` outside Mitty resets that cut’s history. Closing the project clears all histories and keeps the saved cuts.

### Add shot layers

Move the playhead to a V1 shot and click the stacked squares beside the playback controls. Choose **Add layer** to overlay an image or muted video. An overlay video holds its last frame if it ends before the shot. Layers stay inside the V1 clip.

Drag a layer to move it or drag a corner to resize it. Select a covered layer in the list. **Front** and **Back** change the stacking order. **Swap** replaces the picture while keeping the shot’s audio. Click **Done** to return to the source list.

Manual adjustments take priority over later layout changes for the fields you edited. **Reset** clears those adjustments for the selected layer. Codex and Claude Code can use `mitty cut layer` with the desktop open or closed. Use `replace` to keep the layer ID when swapping a source. See the [layer example](CLI.md#edit-shot-layers).

## Assemble and export

Open **Episode cut** or **Act cut** in the sidebar. Check the scope at the top before exporting.

| Scope | What plays and exports | How to make changes |
| --- | --- | --- |
| **Episode** | All nonempty acts in playback order, including audio that continues past the last image | Drag an act block to change playback order. Double-click it to edit that act. |
| **Act** | One act’s timeline | Switch from **Episode** to edit the act at the playhead, or choose another act from the menu. |
| **Original** | The episode’s independent timeline | Edit it directly. Reordering acts leaves this cut intact. |

### Arrange acts on the episode timeline

**Episode cut** opens with one block per nonempty **Act cut** on the **ACTS** lane. Each block spans the full act, including gaps and trailing audio. Hover over a block for its duration and clip and subtitle counts.

- **Click** inside a block to pause and seek to that point in the episode.
- **Drag** a block left or right and release at the insertion line to move the whole act. The picture, sound and subtitles move together. Folder names and the contents of each act stay unchanged.
- **Double-click** a block to open its editable **Act cut**.
- Choose **Show tracks** to inspect S1, V1, A1 and A2 across act boundaries. Choose **Show acts** to return to the blocks. Both views play and export the same episode.

Empty acts appear in **Act Order** and the sidebar. In **Act Order**, click a name to jump to the start of a populated act or open an empty one for editing. The scissors open any act for editing. To move an act, use the arrow buttons or drag its handle in either list.

### Export the selected cut

Click **Export**, choose a format and select an output path. Both video options render a 1080p MP4 at 24 fps from the original files. The two subtitle options become available when there are captions within the cut.

| Format | Output |
| --- | --- |
| **Clean MP4** | Picture and sound without subtitles |
| **MP4 with subtitles** | Picture with the styled subtitles permanently visible at their cue times, plus sound |
| **Subtitles (.srt)** | A separate text file with caption timing and line breaks, without styling or animation |

Save the SRT under a different name from any source take’s sidecar. For the [same workflow from the terminal](CLI.md#edit-acts-and-render-an-episode), use `--scope episode` for the assembly or `-a ACT` for one act. The default CLI scope is **Original**.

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
| Switch episode | ↑ / ↓, Home, End | Move between episodes or jump to the first or last one |
| Switch episode | Enter, Esc | Open the focused episode or close the dialog |
| Sidebar | F2, Enter, Esc | Rename a focused folder, save the name or cancel |
| Library search | ⌘K on macOS or Ctrl+K on Windows | Focus **Search library** |
| Search results | ↑ / ↓, Enter, Esc | Choose a result, open it or clear the filter |
| Image preview | ← / → | Show the previous or next image |
| Image or video preview | Esc | Close the preview |
| Source subtitle editor | ⌘Enter or Ctrl+Enter | Apply automatic SRT timing |
| S1 text editor | ⌘Enter or Ctrl+Enter | Save the caption |
| S1 text editor | Esc | Discard the current text change |
| Storyboard | ⌘S or Ctrl+S | Save pending shot edits immediately |
| Storyboard canvas | Drag background or scroll | Pan |
| Storyboard canvas | Ctrl or ⌘ + scroll, pinch | Zoom around the pointer |
| Focused storyboard canvas | ← / →, + / −, 0 | Visit the previous or next shot, zoom, fit all |
| Motion or Pen | Shift + drag, Esc | Draw a straight line, cancel an unfinished stroke |
| Storyboard drawing | Ctrl+Z or ⌘Z, Ctrl+Shift+Z or ⌘⇧Z | Undo or redo a drawing edit on the selected frame |
| Storyboard preview | Space, ← / →, Esc | Play or pause, step between shots, close the preview |
| Focused act handle | ↑ / ↓ | Reorder the act |
| Focused episode block | Enter | Seek to the start of the act |
| Cut timeline | Space | Play or pause picture and audio |
| Cut timeline | + or = | Zoom in |
| Cut timeline | − | Zoom out |
| Cut timeline | 0 | Fit the entire cut |
| Cut timeline | Ctrl or ⌘ + scroll | Zoom around the pointer |
| Focused timeline zoom slider | ← / → | Zoom out or in |
| Editable timeline | Ctrl+Z or ⌘Z | Undo the last edit in this cut |
| Editable timeline | Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y | Redo the last undone edit in this cut |
| Editable timeline | S | Split at the playhead |
| Editable timeline | U | Unlink the selected video and audio pair |
| Editable timeline | Alt + drag an edge | Trim one side of a linked pair for a J-cut or L-cut |
| Editable timeline | Delete or Backspace | Remove the selected subtitle or the selected clip and any linked partner |
| Shot layers | Esc | Close the layer controls |

## Project folder layout

```text
my-film/
├── memory/                       # Project-wide notes, folders and attachments
├── AGENTS.md                     # Codex reading instructions
├── CLAUDE.md                     # Claude Code reading instructions
├── assets/
│   ├── characters/<name>/        # profile.md, visuals/ and voices/
│   ├── locations/<name>/         # profile.md, references and optional mitty-episodes.json
│   └── props/<name>/             # Legacy entries available by search and CLI
├── generations/                  # Project-wide imports in Unsorted
├── episodes/
│   └── ep-01/                    # Episode 01 in the sidebar
│       ├── description.md        # Episode summary, created on first edit
│       ├── acts/
│       │   ├── order.json        # Playback order when saved
│       │   ├── mitty-episode-id  # Created when a location tags this episode
│       │   └── act-01/           # Act 01 within this episode
│       │       ├── description.md # Act summary, created on first edit
│       │       ├── draft.md      # Plain-text script draft
│       │       ├── storyboard.json # Shot plan, created on first edit
│       │       ├── cut.yaml      # Act clips and any edited S1 track
│       │       └── generations/  # Takes and sidecar .srt files
│       └── cut.yaml              # Original episode cut
└── .mitty/
    ├── board.yaml                # Card positions, picks and rejected images
    ├── index.db                  # Rebuildable SQLite index
    └── cache/                    # Thumbnails, image layers and standalone audio previews
```

Older single-episode projects may keep `acts/` at the project root. Their episode description lives in `episode-description.md` until the episode moves into `episodes/`.
