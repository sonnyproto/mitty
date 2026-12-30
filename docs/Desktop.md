# Mitty desktop guide

[Mitty overview and setup](../README.md) · [CLI guide](CLI.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Project folder layout](#project-folder-layout)

To make a first cut, expand a clip in the sidebar and open its **Generation Pool**. Import a video and click **+** on the card to append it to that clip. Open the clip’s **Timeline** to play the edit. When you have several clips, [group them](#arrange-clips-in-the-tree) into a longer one.

## Start a project and plan the story

On the **Projects** screen, choose **New Project**, enter a name and location, then click **Create**. To return to an existing film, choose **Open Folder** or select a recent project.

A new project opens at **Clip 01 → Storyboard**. Use the **Clips**, **Characters**, **Locations** and **Ideas** tabs to switch sections. Mitty remembers your last selection in each section until you close the project.

### Work with several projects

Click **+** in the project bar at the top of the window or **All projects** in the sidebar. Both open **Projects** and leave your tabs open. Choose another folder to add a tab. Opening the same folder again selects its existing tab. If two folders have the same name, the tabs include the parent folder. Hover over a tab to see its full path.

Click a project tab to resume that workspace. Each project keeps its page, selection, scroll position, timeline zoom, playhead, undo history and terminal sessions. Switching pauses playback. Press **Play** when you want to continue. Background exports, media processing, file watching and terminal programs keep running. Finish a drag or text composition and dismiss any dialog before switching.

Click **×** on a project tab to close that project and its shells. If you close the selected tab, Mitty selects the tab to its right, then the one to its left if needed. Closing the last tab returns to **Projects**. Closing the window checks every open project. If a save fails, Mitty brings the affected project forward so you can resolve the problem. If an export or terminal program is running, review the confirmation before closing.

When you reopen the window, Mitty restores the previous tabs and the selected project or **Projects** screen. It skips folders it cannot open and reports the problem. You can open another project while the others load. New sessions start with fresh terminals and empty undo histories.

### Undo or redo an edit

Use the two curved arrows in the upper-right toolbar. Hover over either arrow to see its shortcut. A dimmed arrow means there is no available step in the active editor.

| Action | macOS | Windows and Linux |
| --- | --- | --- |
| Undo | ⌘Z | Ctrl+Z |
| Redo | ⌘⇧Z | Ctrl+Y or Ctrl+Shift+Z |

The arrows follow the active editor. While typing, they apply to the text you are editing. Click the canvas to resume working on shots or cards. The terminal keeps its own shortcuts. Making a new edit clears redo in that history. Closing the project clears session history.

Drafts, descriptions, memory pages and profiles group consecutive typing into a single step. Undo and redo also restore the caret. Leaving the document or loading changes from disk resets its text history.

On a media canvas you can undo a card move, a pick, an image tag edit, a change to Core or Rejected, or a saved source subtitle edit. A drag counts once when you release the card. Use [file recovery](#refresh-delete-and-recover-files) for files and folders moved to Trash.

### Work with clips

Everything you make is a clip. Each clip has a Storyboard, a Generation Pool and a Timeline. You can export any clip on its own. A clip can also contain other clips, so one short shot, a scene and the finished film all work the same way.

In **Clips**, the sidebar lists the project’s clips in order. Expand one to open its pages. **New clip** adds an empty clip at the end. Drag a clip’s name or handle to change the order. To rename a clip, click the pencil, double-click the name or press F2.

### Archive a clip

Drag a top-level clip’s name or handle onto **Archive** to hide it from the main list. Expand **Archive** to work on it there. To restore it, drag its name back to the main list or click its **Restore to Clips** icon. You can drop it on **New clip** even when the main list is empty.

Archiving changes only the sidebar. The clip keeps its files and its place in the playback and export order.

### Arrange clips in the tree

Drag a clip by its name or handle. Release when the highlight shows where you want it.

- **A line above or below a clip** inserts the dragged clip at that level. Drop just above or below its parent to move a child out one level. Drop on **Move to top level** below the list to take it directly to the top level.
- **A highlighted clip with no children** creates a new parent for the two clips. Siblings keep their playback order.
- **A highlighted parent** adds the dragged clip at the end of its timeline. An empty child occupies three seconds until it has content.
- **Escape** cancels the drag. To combine several top-level clips, right-click one and choose **Group clips…** or click their names with ⌘, Ctrl or Shift held. Then click **Group**.

A parent plays its children by reference. Editing a child updates the parent and keeps the child's media and storyboard in place. A parent with no storyboard shots or pool files shows only **Timeline** above its children. Right-click its name and choose **Show Storyboard and Generation Pool** to start adding its own content.

On a parent timeline made of consecutive whole clips, drag a **V1** block across another block’s midpoint to reorder the pair. Sound follows the picture. The sidebar reflects playback order. Undo restores the previous order. For repeated references, trims, fades, mixes or other individual edits, use the timeline to edit the blocks directly. A clip cannot contain itself.

To release all children, right-click a top-level parent and choose **Ungroup**. Mitty moves the parent folder to `.mitty/trash/` if it only held a timeline. A parent with its own documents or media stays in the list. Moving a single child out of a parent keeps the parent. Changes spanning multiple timelines or both a timeline and the episode order cannot be undone in one step.

To arrange clips on a timeline, see [Put clips inside a clip](#put-clips-inside-a-clip).

### Projects with several episodes

Episodes are optional. A project with one episode shows only clips. Once a project has a second episode, the sidebar shows the active one and the controls below appear. Create a second episode with `mitty episode create NAME`. Clips can only contain clips from the same episode.

From any tab, click the **project name** at the top of the sidebar to open **Switch episode**. Each row shows the episode name and clip count. A checkmark marks the active episode.

- **Switch episodes.** Click a row. Mitty returns to the last page you visited in that episode while this project has been open. Expand a clip to browse its **Generation Pool**. A new episode opens on its first storyboard.
- **Create an episode.** In the same dialog, choose **New episode**, enter a name and click **Create episode**. The new episode opens on **Clip 01 → Storyboard**.

Characters, locations and Memory remain shared across episodes.

### Write notes and plan scenes

| Where to write | What belongs there |
| --- | --- |
| **Memory** below the clips | Worldbuilding, visual style and story arcs shared across the film |
| **Storyboard** inside a clip | Ordered shots with stills, timing and directing notes |
| **Profile** inside a character or location | Details specific to that character or place |

**Memory** starts empty. You can create notes and nested folders, import attachments or open the folder in your file manager. Markdown and text notes save automatically. Attachments stay out of the media bin.

Existing `draft.md` files stay on disk. To edit one, run `mitty ui go draft -e ep-01 -c act-01`.

Existing episode and clip descriptions stay on disk. The sidebar has no **Description** links. To open the editor from the CLI, run `mitty ui go description -e ep-01` for an episode or add `-c act-01` for a clip. Mitty creates each `description.md` on first edit and moves it with its episode or clip. If a description, profile or note changes on disk while you edit, compare the two versions before choosing which to keep.

Codex and Claude Code can read [project memory](CLI.md#project-memory) with `mitty memory list` and `mitty memory get path/to/note.md`. [Description previews](CLI.md#episode-and-clip-descriptions) let them read the outline without loading scripts. Mitty preserves existing notes and custom agent instructions.

### Plan shots in Storyboard

Expand a clip and open **Storyboard**. Start with **Choose frame** or use **Add shot** for a blank three-second panel. Write camera directions, action and dialogue beside the pictures. Click the duration or **Edit** to adjust seconds to millisecond precision and add sound directions or notes.

Each scene has one read-only heading above its first picture. The circled number beside each picture counts shots within that scene. For example, two consecutive shots of the platform share one heading and carry numbers ① and ②. The next scene starts at ①. The playback strip shows the same scene and shot numbers. Dragging a panel leaves the numbering in place. Changing playback order updates the numbers.

- **Choose frame** and **Replace** search this clip’s **Generation Pool** and the Core library. Search by number, title, model, tag or filename. Each version is a separate choice.
- **End frame** adds a second picture to the same shot. **Play** shows the first picture for half the shot and the second picture for the remaining half. Playback is silent and includes each picture’s own marks.
- **Pan** by dragging the background or scrolling. Pinch or hold Ctrl or ⌘ while scrolling to zoom around the pointer. **Fit** shows the whole canvas. Click a number in the strip to center that shot.
- **Arrange** shots freely by dragging their headers. **Guides** draws arrows in playback order. **Move earlier** and **Move later** change that order. **Tidy** resets the layout to a single column in playback order.
- **Insert after** adds a shot after the selection.
- **Delete a shot** by clicking the trash icon at the top right of its panel. You can also right-click the panel or its playback number and choose **Delete Shot**, or select it and press **Delete** or **Backspace**. Check the scene and shot numbers before confirming. The media, script, cut and exports stay unchanged.

**Undo** restores the shot in its previous position and playback order, including both frames, timing, notes and drawings. It works after autosave and even when the canvas is empty. Each clip keeps up to 100 storyboard steps while the project is open. Edits to the storyboard file outside Mitty start a fresh history when loaded.

### Draw motion and prepare a reference

Select **Motion**, choose a color and line width, then draw directly on a start or end image with a pointer or stylus. An arrowhead follows the final direction of the path. Use **Pen** for lines without arrowheads. Hold Shift while dragging for a straight line. Choose the pointer tool to move panels again.

Drag the eraser across strokes to remove them. The drawing toolbar’s undo, redo and clear buttons affect the selected frame. The top bar and keyboard shortcuts follow the order of all storyboard edits, including strokes. Replacing or clearing a marked image asks for confirmation before removing its marks. To cancel an unfinished stroke, press Esc.

Select a frame and click **Prepare reference** to save pending edits, create a temporary full-resolution PNG and reveal it in the file manager. Use **Copy path** to pass the file to a model. The PNG contains only that picture and its marks, with white behind transparent pixels. Mitty leaves the original untouched and uploads nothing. The file is temporary. Copy it elsewhere to keep it.

Edits save automatically to the clip’s `storyboard.json`. If another editor changes the file at the same time, compare the saved shots with your local edits. Choose **Save my version** to replace the saved list or **Discard unsaved edits** to load the latest file. A missing or later rejected frame stays linked until you change it.

## Idea Banks

Open **Ideas** from any episode. Start in **Inbox** or click **+** next to **Idea Banks** to name a new idea bank. Use one idea bank for a sequence and another for alternative looks. Mitty saves each one automatically with the project.

- Drop images, videos or audio onto the canvas, choose **Import**, or paste an image. Paste text or a URL to make a note. **Browse media** can reuse an Ideas file or copy a file from the project.
- Click **Note** for a sticky note. Double-click to edit it or select it to change the paper color. Type below a media card to add a caption. Double-click the picture or waveform to preview the file.
- Drag a card to arrange it. Drag its lower-right corner to resize it. Choose **Connect** and select two cards in order for a directional arrow. Use the pencil to draw in different colors.
- Drag the background or scroll to pan. Pinch or use Ctrl or ⌘ with the scroll wheel to zoom. **Find in idea bank** searches notes, captions and filenames. Use **Fit idea bank** to see everything again.
- Select a media card and choose **Copy to…** to send a copy to a character, a location or a clip’s **Generation Pool**. Library images become Core references. Originals stay in Ideas and never appear in Unsorted or generation references.

Undo and redo work across all Idea Banks in this project. Removing a card or an idea bank leaves the files available in **Browse media → Ideas media**. Undoing a placement leaves the underlying file there too. If another editor changed an idea bank on disk, choose which version to keep before closing the project.

## Build the reference library

In **Characters** or **Locations**, click **+** to create a named folder, then choose **Import**. Each entry opens in **All**, with its profile and media on one canvas. Pan or zoom to explore the board and drag cards to arrange them.

- **Characters** have separate **Visuals** and **Voices** views. Use **Add visual** or **Add voice** to import directly. Describe a character’s belongings in their profile and keep the reference images in **Visuals**.
- **Locations** group references in **Media**. Use **Add media** to import files for that place.
- **Profile** opens the full editor. Characters have **Identity**, **Appearance** and **Personality** fields. Locations have **Description**, **Atmosphere** and **Lighting**. Leave undecided fields empty. Use **Edit Markdown** to change headings or add sections. Free-form documents open in the plain text editor.

Profiles save automatically to `profile.md` beside the media. Moving the folder keeps them together. For older entries without a profile, the first edit creates the file.

### Find a reference

**Search library** finds folders across the project, even empty ones. Type words in any order and narrow the results by type. **Filter media** searches filenames, paths, notes and image tags on the current canvas.

Older folders under `assets/environments/` and `assets/scenes/` appear in **Locations** and keep their original paths. To open an existing entry under `assets/props/`, search for its name with **All types** selected. See the [library commands](CLI.md#find-characters-locations-and-props) for equivalent searches from the terminal.

### Find locations by episode

Select a location and click **Episode tags** below the sidebar search field. Check every episode that uses the location and click **Save**. **Clear all** followed by **Save** removes the assignments. The location keeps one shared profile and media folder. Opening the dialog, filtering and cancelling leave files untouched.

Choose an episode under **All episodes** or choose **Untagged**. Type in **Search library** to narrow the list further. If the current location drops out of the results, Mitty opens the first match. Choose **Show all locations** when there are no matches. Returning to **All episodes** removes the episode filter. Filtering locations leaves the active episode unchanged.

Mitty saves assignments in the location’s `mitty-episodes.json` and creates `acts/mitty-episode-id` for each tagged episode. These files keep the links intact when you rename either folder. Include them in project backups.

### Tag and filter images

Each image card shows its tags as individual `key=value` badges. Open the image, choose **Add tags** or **Edit tags** and enter a key and a value. For example, give one image the key `style` and the value `Animation`, then use the same key with `Live action` on another. Add a separate key such as `view` to distinguish a portrait from a turnaround. Save your changes together or cancel to keep the previous tags.

Once the canvas has tagged images, use **Image tags** at the lower left to select an exact match. Audio and video stay visible. Use **Filter media** to narrow the results further. The preview arrows follow the filtered results. Clearing the filter keeps the tags. Each image keeps its own tags across project reloads, independent of Core status and [episode tags](#find-locations-by-episode). You can also [filter images from the CLI](CLI.md#tag-and-filter-images).

### Review images and voices

Click a library image to open the preview drawer. Use the previous and next buttons to compare images in canvas order. The drawer follows the current filter and skips videos and audio.

Library images start as **Core**. Keep as many as you need. Click **Core** on a card or in the drawer to reject an image. The thumbnail fades while the full preview stays clear. Click **Rejected** to restore it. This choice leaves the file, existing edits, take selections and voice stars intact.

Before each generation, run the [reference query](CLI.md#choose-reference-images-for-generation) for the relevant entry. For example, `mitty asset list --references --character "Pilot"` returns approved project-relative paths. An empty list means there are no approved images for that entry. Ordinary asset lists and new shot layers exclude rejected images. Use `--include-rejected` to review them. Tools that scan folders directly can still see every file.

In **All** or **Voices**, click a voice card, waveform or **Play** button to listen. The waveform shows progress. Click again to stop. Dragging a card moves it without starting playback.

## Review takes and prepare subtitles

Expand a clip, open **Generation Pool** and click **Import**. Mitty puts the images, video and audio in that clip’s `generations/` folder. Video cards have a pink-purple border. A filled star marks a favorite.

1. Click a numbered title to edit the title, model or **Version stack**. Choose another take of the same media type to group them. Use the version menu to compare takes. Each source keeps its episode number and any existing storyboard and cut references. Choose **Detach from stack** to separate a version.
2. Click the star to favorite a take. **Unused** shows sources absent from saved storyboards, cuts and layers. Search by number, name, tag or model. Filters can reveal a matching version inside a stack.

   Use **Sort by** to arrange cards by **Kind** (videos, images, then audio), **Name** (Take 2 before Take 10) or **Number**. Stacks stay together and sort by the visible version. Choose **Manual** to restore your layout and drag cards.
3. Click the subtitle strip below a video. Paste timed SRT text and choose **Save .srt**, or enter dialogue lines and choose **Auto SRT** to generate timings.
4. Click **+** on a video or audio card to append it to this clip’s timeline. The **+** on cards in **Unsorted** and the library targets the **Original** cut.

### Find and assign older takes

An older project may have shared media in the episode’s `generations/` folder. A shared take appears in every clip in that episode whose saved timeline, layers or storyboard directly reference it. Mitty leaves the file in place. Removing the last such reference returns it to **Unassigned**. A take stored inside a clip stays in that clip’s pool even when unused.

**Unassigned** appears in the sidebar when an episode has shared takes to assign. **Unsorted** holds project-wide imports. In either view, choose a clip under **Move to**, then click the arrow with the clip’s name on the card. This moves the file and its companion `.srt`, if present, into that clip’s `generations/` folder and updates existing references.

### Find a media file

Right-click an image, video or audio card in **Generation Pool**, **Unsorted**, **Characters**, **Locations** or **Ideas**. For a stack, choose the version you want first.

- **Reveal in Finder** locates the original in Finder on macOS. Other systems use their file manager.
- **Copy File Path** copies the full path of the media file in this project. For imported files this points to the project copy.
- **Open With…** lets you choose an application to open that file.

### Watch a full take

Click a video card or its **Play** button to watch with sound in **Unsorted**, **Generation Pool** or the library. Hover for a silent preview. In the pool, choose **Manual** before dragging a card.

Use the player controls to pause, seek or adjust volume. Sidecar subtitles use the Cinematic style. Toggle **Subtitles** in the header to hide or show them. **Fullscreen** expands the video and subtitles together, filling the app window on systems without fullscreen support. Press Esc to exit fullscreen and again to close the preview.

Hover previews, the player and timeline layers all read the original video. The picture scales to fit the view. Mitty skips any compressed video previews left by older versions. If a video fails to play, check that the original file is available and your system supports its format and codec.

### Timeline playback on macOS

For supported cuts, Mitty plays the original video and both audio tracks together with AVFoundation. This keeps dialogue and picture on one clock when a new take starts or one track crosses a gap. The timeline controls, subtitle overlay and export options stay the same.

Cuts with overlays, stills or custom placement keep the interactive layer editor. On macOS, supported audio tracks still play together through AVFoundation. Mitty falls back to WebView playback on other platforms or if native playback is unavailable. Source previews and hover playback remain separate from the timeline.

While paused, Mitty can prepare playback at the current position. When the WebView draws a cut, it can prepare one upcoming video without playing its sound. Compatible devices use WebGL2 for multiple layers. If the GPU surface becomes unavailable, the existing layer elements remain available for playback and editing.

Run `mitty ui state` while a cut is open to check [which player is active](CLI.md). To compare the compatibility player, quit Mitty and launch it from a terminal with `MITTY_DISABLE_NATIVE_PLAYBACK=1 mitty ui launch`. Quit and launch normally to restore automatic selection.

## Edit a clip

Open a clip’s **Timeline**. The **Generation Pool** source list shows that clip’s videos with favorites first. In that list, the **Picked** filter shows only voices you’ve starred. Choose **All** to see every available voice, including when you haven’t starred any. The filter leaves the video list and the timeline unchanged.

Click a source name to play it in the monitor on the right. This works for videos, voices and your other clips. Click the name again or press Space to pause. Drag the slider to skip through it. Previewing pauses the cut and keeps your place. Press Esc, press **Play** below the monitor or click the timeline to return to the cut. **Larger view** opens a video at full size.

To open another clip for editing, double-click its name or use the arrow button in the preview.

Drag a source name down to the timeline to place it. An outline shows where it will start and how long it runs. It snaps to the start of the cut, nearby clip edges and the playhead. Zoom in for a finer position. Clips on one track never overlap. Over an existing clip, the outline moves to the nearest place with room. Press Esc to cancel.

Click **+** beside a source to append it to the end. A video creates linked picture and sound clips on **V1** and **A1**. Standalone audio goes to **A2**, where it can overlap the original sound.

Use **Play** below the monitor to review the edited picture and both audio tracks. You can also preview a full video with the **Play** button on a V1 clip, in **Shot Layers** or in the layer picker.

Click or drag the ruler to pause and seek. You can also click anywhere on **S1**, **V1**, **A1** or **A2**. In **Episode cut**, choose **Show tracks** to see these lanes. Clicking a clip selects it. You can also click gaps and empty track space beyond the last clip. This leaves the export duration unchanged. Pressing **Play** past the end restarts the cut from the beginning.

Drag a clip to move it or drag an edge to trim it. Linked clips move and trim together. A moved clip snaps to nearby edges and the playhead, and lands in the nearest place with room for it. The other clips stay where they are. An edge stops at the next clip. Hold Alt while dragging an edge to let sound start before the picture or continue after it. The sound it runs into is trimmed to make way.

Drag across empty track space to draw a box. Every clip it touches is selected, together with its linked partner. Hold ⌘, Ctrl or Shift to add to the selection, or press ⌘A or Ctrl+A for all clips. Then drag any selected clip to move them together, or press Delete to remove them. Each is a single undo step. Click empty space to clear the selection.

Projects made with an earlier version can still contain overlapping clips. They play as before, with the clip added first on top, until you move one of them.

Select a linked clip and press **U** to edit its picture and sound independently. Removing a linked clip removes its partner from the timeline and leaves both source files on disk.

### Separate the shots inside a video

Generated videos often contain several shots. Mitty finds the hard cuts by comparing the pictures on both sides of every frame. The first look at a 15-second video takes about a second and the result is kept.

- **On the timeline**, each shot inside a video on **V1** starts with its own picture, and scissors mark every cut. Click the scissors to split that clip and its linked sound there. Everything else stays joined. Each click is one edit you can undo. Zoom in if a cut shows only a dashed line. The blue **Shots** button above the ruler counts the cuts and hides or shows them. All projects share this visibility setting.
- **In the source list**, a video with several shots shows their pictures below its name. Click **6 shots**, for example, to list them. Click a shot to play only that part. Drag it to the timeline or click **+** to place only that part.

A split changes only the timeline. The video file stays whole, and you can drag an edge to bring back the rest of a shot. Dissolves and other gradual transitions are not marked. Split those at the playhead with **S**. Mitty leaves out cuts less than about a quarter second apart, and those too close to the edge of a clip to split.

### Edit and style subtitles

Click **CC** beside **Export** to choose a language, a named preset or **Off**. This changes the monitor immediately and keeps the playhead and the editing language in place.

- Under **Manage subtitles → Language tracks**, label the original track with its language code, such as `en`. Older captions start as **Original**. Choose the language to edit on **S1**. Each has its own text, timing and style.
- Ask your agent to prepare subtitles with the video or voice, using the approved words. For [local timing](CLI.md#align-approved-dialogue), select **Check Whisper model**. If needed, choose **Download Whisper Base (148 MB)** once. Audio stays on the computer. The engine loads a model only for timing work.
- Under **Presets**, name a single language or choose a top and bottom language. Try Chinese above English, then English above Japanese. Swap their order without duplicating the cues. Changes to English appear in both versions. The project shares presets across clips. A missing language disables its combination.
- **S1** starts with same-name SRT files for visible V1 takes and independent A2 voices. A linked A1 track contributes no duplicate. Editing a language saves its own track at cut times. Adding a translation or labelling the original preserves automatic timing for the original. Undoing the first text or style edit restores the source connection. Nested clips and episode cuts combine languages by code.

1. Click an S1 caption to open it. Use the arrows in the panel to step between captions. Click **+** beside **S1** to add one at the playhead.
2. Edit the text and use Enter for a line break. Click away or press ⌘Enter or Ctrl+Enter to save. Drag the caption to move it, drag an edge to trim it or enter **Start** and **End** in seconds. Click the trash button to remove a caption.
3. Choose **Cinematic**, **Retro Yellow**, **Anime** or **TikTok**. The monitor previews the font, size, weight, spacing, position, colors, outline, shadow and opacity. Use **Backdrop** for a translucent black box behind the text. **Fade** softens each end. **Word highlight** divides the available time evenly across words or characters in an unspaced CJK phrase.
4. Choose **Apply to all** to copy the selected style across the editing language and use it for new captions. Otherwise changes affect only the selected caption.

In **Episode cut**, choose **Show tracks** to review the assembled S1 track. Select a caption and choose **Edit in clip** to make changes. Subtitles never extend the running time.

### Change the volume of a clip

Every sound on A1 and A2 has a line across its waveform. Drag it up for louder and down for quieter. The waveform follows, and a bubble shows the level. Halfway is the original level, where the line rests for a moment. Hold Shift for fine steps. Letting go saves one undo step, Escape restores the old volume and a double-click returns to the original level. Dragging sideways still moves the clip.

Drag the line to the bottom to silence a sound. For an exact level, or to mute a sound and keep its level, use `mitty cut volume`.

Select several clips to give them all the same volume in one step. Clips show their level beside the name when it differs from the original. Red marks along the top of a waveform show where a raised sound would distort. The source file never changes.

### Fade a clip in or out

Point at a clip or select it, then drag the round handle at its upper left or right. **V1** fades the whole picture, including shot layers, to or from black. **A1** and **A2** fade the selected sound to or from silence. You can fade one track without unlinking picture and sound.

Drag inward for a longer fade and back to the edge for none. A bubble shows the seconds. Letting go saves one undo step, and Escape restores the old fade. Zoom in for finer steps or when a clip is too narrow to show handles.

Both fades together must fit within the clip. For exact seconds, use `mitty cut fade`.

A1 and A2 show the part of the sound that the clip plays. A blue line marks each fade, the waveform shrinks under it and the sound it removes stays pale. V1 marks its fades with small ramps along the bottom. Trimming shortens a fade if it no longer fits, starting with the edge you trim. Splitting keeps the fades on the original outer edges and limits each one to the length of its piece.

In **Episode cut**, choose **Show tracks** to see the fades. Open the owning clip to change them.

### Zoom the timeline

Every timeline opens with the entire cut in view and space at the end. Use the magnifying glasses or drag the slider above the ruler. The minimum scale is 1.6 pixels per second for short cuts and one fifth of the **Fit** scale for long cuts. Zoom centers on the playhead when visible, or the middle of the view otherwise.

Press **+** or **=** to zoom in, **−** to zoom out and **0** to fit the whole cut. These shortcuts work without focusing the slider. You can also use the numeric keypad or hold Ctrl or ⌘ with any of these keys. Text fields, dialogs and the terminal keep their own shortcuts.

Hold Ctrl or ⌘ and scroll over a track or the ruler to zoom around the pointer. Click **Fit** to show the whole cut again, including audio that continues past the last image. The fitted view adjusts when you resize the window or toggle the terminal. Zooming leaves the cut and its undo history unchanged.

If a V1 clip is too narrow for its **Play** button, double-click the clip to preview the source. Zoom in to reveal the trim handles on very short clips.

### Put clips inside a clip

The **Clips** section at the top of the source list shows every clip that can play in this timeline, with its length. Click **+** to add one at the end. It appears as a single block on **V1** and **A1** with its own name. The block carries the clip’s picture, all of its sound and its captions.

- **Move, trim, split and fade** a block like any other. A trim hides part of the clip and leaves the clip itself unchanged. An untrimmed end follows the clip, so the block grows and shrinks with it.
- **Open** a block with the arrow on its picture or with a double-click. The button beside the clip menu at the top goes back to the clip that plays it.
- **Group** turns several blocks into one new clip. Draw a box around them or click them with ⌘, Ctrl or Shift held, then click **Group** above the timeline or press ⌘G or Ctrl+G. Gaps, sound, fades and layers inside the selection come along.
- **Ungroup** replaces a selected block with the parts inside it. Click **Ungroup** or press ⌘⇧G or Ctrl+Shift+G. The clip that the block played stays in the project.

Edit picture layers and captions inside the clip that owns them. If a clip in use is missing or cannot be read, Mitty names it below the monitor, leaves a gap during playback and refuses to export until you fix or remove it.

### Undo and redo

Use the upper-right arrows to **Undo** or **Redo** an edit. Both actions pause playback. A linked picture and sound edit counts as one step. Additions, splits, trims, moves, unlinks, volumes, fades, removals, grouping and shot layer changes all use the same history.

Each timeline keeps up to 100 edits while the project is open, including edits made through the connected CLI. Switching cuts keeps their histories separate. A new edit clears redo for that cut. Changing its `cut.yaml` outside Mitty resets that cut’s history. Closing the project clears all histories and keeps the saved cuts.

### Add shot layers

Move the playhead to a V1 shot and click the stacked squares beside the playback controls. Choose **Add layer** to overlay an image or muted video. An overlay video holds its last frame if it ends before the shot. Layers stay inside the V1 clip.

Drag a layer to move it or drag a corner to resize it. Select a covered layer in the list. **Front** and **Back** change the stacking order. **Swap** replaces the picture while keeping the shot’s audio. Click **Done** to return to the source list.

Manual adjustments take priority over later layout changes for the fields you edited. **Reset** clears those adjustments for the selected layer. Codex and Claude Code can use `mitty cut layer` with the desktop open or closed. Use `replace` to keep the layer ID when swapping a source. See the [layer example](CLI.md#edit-shot-layers).

## Assemble and export

Open the clip you want to export. Any clip works, from a single shot to a group that holds the whole film. To export everything, [group all your clips](#arrange-clips-in-the-tree) first.

In a project with several episodes, or one with an older **Original** cut, choose the scope at the top.

| Scope | What plays and exports | How to make changes |
| --- | --- | --- |
| **Episode** | All nonempty clips in order, including audio that continues past the last image. A clip that already plays inside another one is not repeated. | Drag a block to change the order. Double-click it to edit that clip. |
| **Clip** | One clip’s timeline and everything inside it | Switch from **Episode** to edit the clip at the playhead, or choose another from the menu. |
| **Original** | A separate timeline kept from older projects | Edit it directly. Reordering clips leaves this cut intact. |

### Arrange clips on the episode timeline

**Episode cut** opens with one block per nonempty clip on the **CLIPS** lane. Each block spans the full clip, including gaps and trailing audio. Hover over a block for its duration and clip and subtitle counts.

- **Click** inside a block to pause and seek to that point in the episode.
- **Drag** a block left or right and release at the insertion line to move the whole clip. The picture, sound and subtitles move together. Folder names and the contents of each clip stay unchanged.
- **Double-click** a block to open its **Timeline**.
- Choose **Show tracks** to inspect S1, V1, A1 and A2 across clip boundaries. Choose **Show clips** to return to the blocks. Both views play and export the same episode.

**Clip Order** includes empty and archived clips. Click a name to jump to the start of a populated clip or open an empty one for editing. The scissors open any clip for editing. To move one, use the arrow buttons or drag its handle. You can also reorder visible clips in the sidebar.

Open **Episode cut** to undo or redo changes to clip order, including moves made in the sidebar or through the connected CLI. The episode keeps up to 100 order changes separately from each clip’s timeline.

### Export the selected cut

Click **Export**. The current preview is checked initially. With **CC** off, the default is a clean video. Check any combination of **Clean MP4**, **Burn in** and **SRT** outputs for up to 32 files. A language needs at least one caption inside the cut. Both video options render 1080p MP4 at 24 fps from the original files.

For one file, choose its name. For several, choose a folder. Mitty takes one cut snapshot and renders the outputs in sequence, using unique filenames to keep existing files intact. Bilingual SRT preserves the selected line order as either language changes.

| Format | Output |
| --- | --- |
| **Clean MP4** | Picture and sound without subtitles |
| **MP4 with subtitles** | Picture with the styled subtitles permanently visible at their cue times, plus sound |
| **Subtitles (.srt)** | A separate text file with caption timing and line breaks, without styling or animation |

Save the SRT under a different name from any source take’s sidecar. For the [same workflow from the terminal](CLI.md#edit-clips-and-render), use `-c CLIP` for one clip or `--scope episode` for the whole episode. The default CLI scope is **Original**.

## Work with the terminal

Click **Terminal** in the toolbar or use **Settings → Layout → Show terminal on the right**. Mitty remembers this choice across projects and restarts, including changes made with `mitty ui terminal hide` or `mitty ui terminal show`.

Click **+** inside the terminal panel to start a shell in that project folder. Select a terminal tab to switch, double-click its name to rename it or click **×** to end that shell. If tabs overflow, use the down arrow to see the full list. Hiding the panel preserves sessions and output. Closing a project ends only its own shells.

Each shell gets its project's full path in `MITTY_PROJECT`. Inside that shell, `mitty --active status` and `mitty ui state` keep targeting the same project even when another tab is in front. Use `mitty -p /path/to/other ui state` to inspect another open project. See [CLI project selection](CLI.md#point-codex-at-the-right-project) for commands that apply to the whole window.

Run `mitty ui terminal list` to see tab IDs, names and status. See [terminal commands](CLI.md#terminal-tabs) for managing tabs from the CLI.

## Refresh, delete and recover files

Choose **Refresh project** beside the project name to pick up changes made outside Mitty. The current view and terminal sessions stay open.

Hover over a sidebar entry or media card and choose **Delete**. Check the path before confirming **Move to Trash**. Removing a clip preserves its media and subtitles in the episode’s shared folder. Takes with no remaining clip references appear in **Unassigned**. A clip that plays inside another one must be taken out of it first. Removing an episode includes all its clips and shared takes. Removing a library folder includes its profile, images and voices. Removing an individual media file leaves separate subtitle files in place. Mitty protects media used in surviving cuts and keeps at least one episode and one clip per episode.

To recover an item, move it back to its original path and refresh the project. On macOS, look in the system Trash. On other platforms, each removal has its own folder under `.mitty/trash/` with the original path preserved.

## Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| Anywhere, including the terminal | Ctrl+Tab, Ctrl+Shift+Tab | Switch to the next or previous project |
| Window | ⌘W on macOS, Ctrl+F4 on Windows | Close the current project, or the window when no tabs remain. Windows keeps Ctrl+W available to the shell. |
| Focused project tab | ← / →, Home, End, Delete | Select the previous, next, first or last project, or close the focused project |
| Section tabs | ← / →, Home, End | Switch sections, jump to Clips or jump to Ideas |
| Ideas canvas | N, V, H | Add a note, select or pan |
| Ideas canvas | C, P, Esc | Connect, draw or return to selection |
| Ideas canvas | + / −, 0 | Zoom or fit the idea bank |
| Ideas canvas | Enter, Delete or Backspace | Edit or preview the selection, or remove it |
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
| Storyboard canvas | Delete or Backspace | Remove the selected shot after confirmation |
| Storyboard preview | Space, ← / →, Esc | Play or pause, step between shots, close the preview |
| Focused clip handle | ↑ / ↓ | Reorder the clip |
| Focused episode block | Enter | Seek to the start of the clip |
| Cut timeline | Space | Play or pause picture and audio |
| Cut timeline | + or = | Zoom in |
| Cut timeline | − | Zoom out |
| Cut timeline | 0 | Fit the entire cut |
| Cut timeline | Ctrl or ⌘ + scroll | Zoom around the pointer |
| Focused timeline zoom slider | ← / → | Zoom out or in |
| Active editor | Ctrl+Z or ⌘Z | Undo the last edit |
| Active editor | Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y | Redo the last undone edit |
| Editable timeline | S | Split at the playhead |
| Editable timeline | U | Unlink the selected video and audio pair |
| Editable timeline | Drag across empty track | Select every clip the box touches |
| Editable timeline | ⌘, Ctrl or Shift + click or drag | Add clips to the selection |
| Editable timeline | ⌘A or Ctrl+A | Select all clips |
| Editable timeline | ⌘G or Ctrl+G | Group the selected clips |
| Editable timeline | ⌘⇧G or Ctrl+Shift+G | Ungroup the selected clip |
| Clips in the sidebar | ⌘, Ctrl or Shift + click | Choose clips to group |
| Focused clip handle in the sidebar | ↑ or ↓ | Reorder the clip |
| Focused clip handle in the sidebar | → | Move the clip to Archive |
| Editable timeline | Alt + drag an edge | Trim one side of a linked pair for a J-cut or L-cut |
| Editable timeline | Delete or Backspace | Remove the selected subtitle or the selected clips and any linked partners |
| Shot layers | Esc | Close the layer controls |

## Project folder layout

```text
my-film/
├── memory/                       # Project-wide notes, folders and attachments
├── ideas/
│   ├── boards.json               # Idea Banks, cards, arrows and drawings
│   └── media/                    # Originals shared by all Idea Banks
├── AGENTS.md                     # Codex reading instructions
├── CLAUDE.md                     # Claude Code reading instructions
├── assets/
│   ├── characters/<name>/        # profile.md, visuals/ and voices/
│   ├── locations/<name>/         # profile.md, references and optional mitty-episodes.json
│   └── props/<name>/             # Legacy entries available by search and CLI
├── generations/                  # Project-wide imports in Unsorted
├── episodes/
│   └── ep-01/                    # The first episode, hidden until there are two
│       ├── description.md        # Project or episode summary, created on first edit
│       ├── generations/          # Shared episode takes, including Unassigned
│       ├── acts/                 # One folder per clip, including groups
│       │   ├── order.json        # Playback order when saved
│       │   ├── mitty-episode-id  # Stable identity for take numbers and location tags
│       │   └── act-01/           # Clip 01. Later clips are named clip-02, clip-03
│       │       ├── .mitty-archived # Empty marker, present only while archived
│       │       ├── description.md # Clip summary, created on first edit
│       │       ├── draft.md      # Plain-text script draft
│       │       ├── storyboard.json # Shot plan, created on first edit
│       │       ├── cut.yaml      # Timeline, clips inside it and any edited S1 track
│       │       └── generations/  # This clip’s Generation Pool imports
│       └── cut.yaml              # Original episode cut
└── .mitty/
    ├── board.yaml                # Card positions, picks and rejected images
    ├── index.db                  # Rebuildable SQLite index
    └── cache/                    # Thumbnails, waveforms, image layers and standalone audio previews
```

Mitty keeps the `acts` folder name so earlier projects open unchanged. A folder named `act-01` appears as **Clip 01**. A clip inside another one is a reference to its `cut.yaml`, so grouping never moves media or folders.

Older single-episode projects may keep `acts/` at the project root. Their clip imports go to `acts/CLIP/generations/`. Shared episode takes live in `episode-generations/` and the episode description lives in `episode-description.md` until the episode moves into `episodes/`.
