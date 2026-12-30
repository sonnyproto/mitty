use crate::edit::Edit;
use clap::{Args, CommandFactory, Parser, Subcommand, ValueEnum};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Parser, Debug, Clone, Serialize, Deserialize)]
#[command(
    name = "mitty",
    version,
    about = "Mitty • control a film project or the live editor. Results are JSON.",
    disable_help_subcommand = true
)]
pub struct Cli {
    /// Project directory. File commands default to the enclosing project. Overrides MITTY_PROJECT for UI commands.
    #[arg(long, short = 'p', global = true, conflicts_with = "active")]
    pub project: Option<PathBuf>,
    /// Use the foreground project, or the embedded terminal's project when MITTY_PROJECT is set.
    #[arg(long, global = true)]
    pub active: bool,
    /// Episode folder name (optional if unambiguous).
    #[arg(long, short = 'e', global = true)]
    pub episode: Option<String>,
    /// Clip folder name (optional if unambiguous). Older projects call it an act.
    #[arg(
        long,
        short = 'a',
        visible_alias = "clip",
        visible_short_alias = 'c',
        global = true
    )]
    pub act: Option<String>,
    /// JSON is the default. This also makes parser errors machine-readable.
    #[arg(long, global = true)]
    pub json: bool,
    #[command(subcommand)]
    pub action: Action,
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum Action {
    /// Describe commands, flags and possible values in JSON.
    Schema { commands: Vec<String> },
    /// Create a project. Reusing an existing directory preserves its contents.
    Init { path: Option<PathBuf> },
    /// Project structure, layout, counts, and watcher status.
    Status,
    /// Scan media and wait for the preview pipeline to finish.
    Index,
    /// Manage characters including visual and voice folders.
    #[command(subcommand)]
    Character(Bucket),
    /// Manage locations, including older environment and scene folders.
    #[command(subcommand, alias = "environment")]
    #[serde(alias = "Environment")]
    Location(Bucket),
    /// Manage project-wide props.
    #[command(subcommand)]
    Prop(Bucket),
    /// Find named library entries, including folders with no media yet.
    Library {
        #[arg(default_value = "")]
        query: String,
        #[arg(long, value_enum)]
        kind: Option<LibraryKind>,
    },
    /// Manage episodes.
    #[command(subcommand)]
    Episode(Bucket),
    /// List, group, nest and order the project's clips. A clip can contain other clips.
    #[command(subcommand)]
    Clip(ClipAction),
    /// Earlier name for clip. Existing scripts keep working.
    #[command(subcommand)]
    Act(ActAction),
    /// Copy files into Unsorted, a clip's pool (-c), a shared episode folder (-e) or a library entry.
    Import {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        #[command(flatten)]
        #[serde(flatten)]
        folder: AssetFolder,
    },
    /// Search, inspect, tag, position, star and archive media. Use ids or relative paths.
    #[command(subcommand)]
    Asset(AssetAction),
    /// View or edit a clip's Generation Pool (-c), or all sources in an episode.
    #[command(subcommand)]
    Pool(PoolAction),
    /// Manage the project's memory/ folder. Paths are relative to memory/.
    #[command(subcommand)]
    Memory(MemoryAction),
    /// Compatibility with projects that used a single project.md.
    #[command(subcommand, hide = true)]
    Bible(DocumentAction),
    /// Read or write an episode description. Add -a ACT for an act description.
    #[command(subcommand)]
    Description(DescriptionAction),
    /// Read/write the act's draft.md as UTF-8.
    #[command(subcommand)]
    Draft(DocumentAction),
    /// Collect notes and media on project-wide idea boards.
    #[command(subcommand)]
    Ideas(IdeasAction),
    /// Read and edit ordered shots or prepare a temporary annotated reference.
    #[command(subcommand)]
    Storyboard(StoryboardAction),
    /// Read, save, auto-time or clear a clip's sidecar subtitles.
    #[command(subcommand)]
    Srt(SrtAction),
    /// Edit V1/A1/A2/S1 and render from the original media.
    Cut {
        /// Use episode to assemble all acts, -a NAME for one act, or original for the separate cut.
        #[arg(long, global = true, value_enum)]
        scope: Option<crate::sequence::Scope>,
        /// Compare with the revision returned by cut show before editing.
        #[arg(long, global = true)]
        expect: Option<String>,
        #[command(subcommand)]
        command: CutAction,
    },
    /// Control a running Mitty window. Optionally guard with -p PATH.
    #[command(subcommand)]
    Ui(Ui),
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum Bucket {
    List,
    Create { name: String },
    Rename { old: String, new: String },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum ActAction {
    #[command(flatten)]
    Folder(Bucket),
    /// Set the playback order. Include every act of the selected episode once.
    Order {
        #[arg(required = true)]
        names: Vec<String>,
    },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum ClipAction {
    /// Show every clip with its length and the clips it contains.
    List,
    /// Create an empty clip.
    Create { name: String },
    /// Rename a clip everywhere it is used.
    Rename { old: String, new: String },
    /// Set the project order. Include every clip once.
    Order {
        #[arg(required = true)]
        names: Vec<String>,
    },
    /// Put whole clips inside a new clip, back to back in project order.
    Group {
        #[arg(required = true, num_args = 2..)]
        names: Vec<String>,
        /// Folder name of the new clip. Defaults to the next free number.
        #[arg(long = "as", value_name = "NAME")]
        name: Option<String>,
    },
    /// Release the clips inside a group. Nothing inside them is changed.
    Ungroup { name: String },
    /// Play one clip inside another. Defaults to the end of its timeline.
    Insert {
        name: String,
        #[arg(long, value_name = "CLIP")]
        into: String,
        /// Start time in seconds.
        #[arg(long)]
        at: Option<f64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum LibraryKind {
    Character,
    #[value(alias = "environment")]
    #[serde(alias = "environment")]
    Location,
    Prop,
}

#[derive(Args, Debug, Clone, Serialize, Deserialize)]
#[group(multiple = false)]
pub struct AssetFolder {
    #[arg(long)]
    pub character: Option<String>,
    #[arg(long, alias = "environment")]
    #[serde(alias = "environment")]
    pub location: Option<String>,
    #[arg(long)]
    pub prop: Option<String>,
}

impl AssetFolder {
    pub fn specified(&self) -> bool {
        self.character.is_some() || self.location.is_some() || self.prop.is_some()
    }
}

fn parse_tag_filter(input: &str) -> Result<(String, String), String> {
    let (key, value) = input.split_once('=').ok_or("Expected KEY=VALUE.")?;
    Ok((
        crate::models::tag_key(key)?.to_owned(),
        crate::models::tag_text(value)?.to_owned(),
    ))
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum PoolAction {
    /// List numbered sources, clip memberships, version groups and usage. Limit to one clip with -c.
    List,
    /// Edit by asset ID or project-relative path. With -c both source and group must be in the clip's pool.
    Edit {
        asset: String,
        /// Use an empty title to restore the filename stem.
        #[arg(long)]
        title: Option<String>,
        /// Use an empty model to clear it.
        #[arg(long)]
        model: Option<String>,
        /// Join another source's versions by number. Use the source's own number to detach.
        #[arg(long, value_parser = clap::value_parser!(u32).range(1..))]
        group: Option<u32>,
    },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum AssetAction {
    /// Search media, excluding rejected images by default. Supports --act and --episode.
    List {
        #[arg(long, short = 'q')]
        search: Option<String>,
        #[arg(long,value_parser=["video","image","audio"])]
        kind: Option<String>,
        #[arg(long)]
        picked: bool,
        /// Require an exact tag. Repeat to match all specified tags.
        #[arg(long = "tag", value_name = "KEY=VALUE", value_parser = parse_tag_filter)]
        #[serde(default)]
        tags: Vec<(String, String)>,
        /// Only core character, location and prop images eligible for generation.
        #[arg(long, conflicts_with_all = ["generations", "include_rejected"])]
        #[serde(default)]
        references: bool,
        /// Include rejected images for review or restoration.
        #[arg(long)]
        #[serde(default)]
        include_rejected: bool,
        #[command(flatten)]
        #[serde(flatten)]
        folder: AssetFolder,
        /// Global unfiled takes only.
        #[arg(long, conflicts_with_all = ["character","location","prop"])]
        generations: bool,
    },
    Show {
        asset: String,
    },
    /// Find the hard cuts inside a video and list its shots.
    Shots {
        asset: String,
    },
    /// Add or replace a tag on an image or pool asset, preserving other keys.
    Tag {
        asset: String,
        #[arg(allow_hyphen_values = true)]
        key: String,
        #[arg(allow_hyphen_values = true)]
        value: String,
    },
    /// Remove one tag by key.
    Untag {
        asset: String,
        #[arg(allow_hyphen_values = true)]
        key: String,
    },
    /// Exclude a library image from future references without deleting it.
    Reject {
        asset: String,
    },
    /// Return a rejected library image to the core references.
    Restore {
        asset: String,
    },
    /// Select a take or star a voice.
    Pick {
        asset: String,
    },
    Unpick {
        asset: String,
    },
    /// Set canvas position in world pixels.
    Move {
        asset: String,
        #[arg(allow_negative_numbers = true)]
        x: f64,
        #[arg(allow_negative_numbers = true)]
        y: f64,
    },
    Note {
        asset: String,
        text: String,
    },
    /// Move a take to a clip (-c) or a shared episode folder (-e), preserving subtitles and edits.
    Archive {
        asset: String,
    },
}

#[derive(Args, Debug, Clone, Serialize, Deserialize)]
pub struct TextInput {
    /// Plain text. Use --file - to pipe UTF-8 instead.
    #[arg(
        long,
        conflicts_with = "file",
        required_unless_present = "file",
        allow_hyphen_values = true
    )]
    pub text: Option<String>,
    /// Read UTF-8 from a file or - for stdin.
    #[arg(long)]
    pub file: Option<PathBuf>,
    /// Refuse to overwrite a newer revision.
    #[arg(long)]
    pub expect: Option<String>,
}

impl TextInput {
    pub fn resolve(&mut self) -> Result<(), String> {
        use std::io::Read;
        if let Some(path) = self.file.take() {
            let text = if path.as_os_str() == "-" {
                let mut text = String::new();
                std::io::stdin()
                    .read_to_string(&mut text)
                    .map_err(|e| e.to_string())?;
                text
            } else {
                std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?
            };
            self.text = Some(text);
        }
        Ok(())
    }
    pub fn value(&self) -> Result<&str, String> {
        self.text.as_deref().ok_or("missing text".into())
    }
}

/// Each path is relative to the current project's memory folder.
#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum MemoryAction {
    /// List folders and notes recursively, without reading note contents.
    List {
        /// Subfolder under memory/ (default is the entire tree).
        path: Option<String>,
    },
    /// Read one UTF-8 note and its revision.
    Get { path: String },
    /// Write a Markdown or text note, creating missing parent directories.
    Set {
        path: String,
        #[command(flatten)]
        #[serde(flatten)]
        input: TextInput,
    },
    /// Create a new, empty note without overwriting an existing file.
    Create { path: String },
    /// Create a folder and any missing parents.
    Mkdir { path: String },
    /// Copy files into memory/ or one of its folders. Original files stay in place.
    Import {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        #[arg(long)]
        into: Option<String>,
    },
    /// Show a file or directory in the system file manager.
    Reveal {
        #[arg(default_value = ".")]
        path: String,
    },
    /// Rename or move a file or folder under memory/ without overwriting.
    Rename { old: String, new: String },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum DocumentAction {
    Get,
    Set(TextInput),
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum IdeasAction {
    /// Read all boards and their shared revision.
    Get,
    /// Replace the ordered JSON board array.
    Set(TextInput),
    /// List Ideas media, including originals with no cards.
    Media,
    /// Copy originals into the Ideas media tray without placing cards.
    Import {
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum StoryboardAction {
    /// Read the shot list and its revision.
    Get,
    /// Replace the ordered JSON shot array.
    Set(TextInput),
    /// Flatten a saved frame and its marks to a temporary full-resolution PNG.
    Prepare {
        shot_id: String,
        #[arg(long, value_enum, default_value = "start")]
        frame: crate::storyboard::Frame,
        /// Require the revision returned by storyboard get.
        #[arg(long)]
        expect: Option<String>,
    },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum DescriptionAction {
    /// Preview episodes, or acts in playback order with -e EP. Never reads drafts.
    List {
        /// Start at this zero-based index. Use nextOffset for the next page.
        #[arg(long, default_value_t = 0)]
        offset: usize,
    },
    #[command(flatten)]
    Document(DocumentAction),
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum SrtAction {
    /// Preview local Whisper timings for approved dialogue (one line per cue). Never writes subtitles.
    Align {
        asset: String,
        #[command(flatten)]
        input: TextInput,
        /// Spoken language, e.g. en, zh, ja. By default Whisper detects it.
        #[arg(long)]
        language: Option<String>,
        /// Download verified multilingual Whisper Base (148 MB) if no local model is available.
        #[arg(long)]
        download_model: bool,
    },
    Get {
        asset: String,
    },
    Set {
        asset: String,
        #[command(flatten)]
        input: TextInput,
        #[arg(long)]
        auto: bool,
    },
    Clear {
        asset: String,
        #[arg(long)]
        expect: Option<String>,
    },
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
pub enum CutAction {
    Show,
    #[command(flatten)]
    Edit(Edit),
    /// Export a clean MP4, burn subtitles into an MP4, or write a separate SRT.
    Export {
        output: PathBuf,
        #[arg(long, value_enum, default_value_t)]
        #[serde(default)]
        subtitles: crate::media::SubtitleExport,
        /// Caption languages from top to bottom, e.g. zh-hans,en. Defaults to the primary track.
        #[arg(long, value_delimiter = ',')]
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        languages: Vec<String>,
        #[arg(long)]
        force: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Character,
    #[value(alias = "environment")]
    #[serde(alias = "environment")]
    Location,
    Prop,
    Ideas,
    Generations,
    Pool,
    Memory,
    #[value(hide = true)]
    Bible,
    Description,
    Draft,
    Storyboard,
    Selects,
    Act,
    Cut,
}
#[derive(Debug, Clone, Serialize, Deserialize, ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum TerminalMode {
    Show,
    Hide,
    List,
    New,
    Select,
    Rename,
    Close,
}

#[derive(Subcommand, Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Ui {
    /// Start the bundled desktop, or return the existing session's state.
    Launch {
        /// Explicitly permit CLI keystrokes in this desktop session's PTY.
        #[arg(long)]
        allow_terminal_input: bool,
    },
    /// Inspect the actual desktop selection, view, playhead, previews and terminal.
    State,
    /// Quit the desktop after closing all open projects.
    Quit,
    Recent,
    /// Remove a shortcut from Recents, leaving the project intact.
    Forget {
        path: PathBuf,
    },
    /// Open an existing project, or use --create to initialize one first.
    Open {
        path: PathBuf,
        #[arg(long)]
        create: bool,
    },
    /// Close the targeted project and its embedded terminal tabs.
    Close,
    /// Navigate. Use 'pool -c CLIP' for a clip’s generations or 'pool unassigned' for unassigned files.
    Go {
        view: View,
        name: Option<String>,
        /// Cut view. Episode assembles acts, act edits a single act, original keeps the prior timeline.
        #[arg(long, value_enum)]
        scope: Option<crate::sequence::Scope>,
        #[arg(long,value_parser=["all","visuals","voices","profile"])]
        tab: Option<String>,
    },
    /// Expand the selected episode, or reveal a nested act with --episode and --act.
    Expand {
        /// Expand a memory folder. Use '.' for memory/ itself.
        #[arg(long, conflicts_with_all = ["episode", "act"])]
        memory: Option<String>,
        /// A project library section.
        #[arg(long, value_enum, conflicts_with_all = ["episode", "act", "memory"])]
        library: Option<LibraryKind>,
    },
    /// Collapse an episode or act in the sidebar without changing the current page.
    Collapse {
        /// Collapse a memory folder. Use '.' for memory/ itself.
        #[arg(long, conflicts_with_all = ["episode", "act"])]
        memory: Option<String>,
        /// A project library section.
        #[arg(long, value_enum, conflicts_with_all = ["episode", "act", "memory"])]
        library: Option<LibraryKind>,
    },
    /// Set the archive target act. Use --episode to select its parent in Unsorted.
    Target {
        name: String,
    },
    /// Filter canvas media, or search project folders with --library. Use "" to clear.
    Search {
        query: String,
        #[arg(long)]
        #[serde(default)]
        library: bool,
        #[arg(long, value_enum, requires = "library")]
        kind: Option<LibraryKind>,
    },
    /// Select a canvas asset or cut clip. Omit the id to deselect.
    Select {
        id: Option<String>,
    },
    /// Pan / zoom, or reset the camera with no arguments.
    Camera {
        #[arg(long, allow_negative_numbers = true)]
        x: Option<f64>,
        #[arg(long, allow_negative_numbers = true)]
        y: Option<f64>,
        #[arg(long)]
        zoom: Option<f64>,
    },
    /// Focus a visual, play a video on the canvas or in a cut, or audition a voice.
    Preview {
        asset: String,
    },
    /// Stop a media preview or reset the cut transport.
    Stop,
    /// Pause and select a visual layer on the current V1 shot, or close the inspector.
    Layers {
        id: Option<String>,
        #[arg(long, conflicts_with = "id")]
        close: bool,
    },
    /// Timeline transport, in seconds.
    Seek {
        at: f64,
    },
    Play,
    Pause,
    /// Manage terminal tabs. Each tab runs its own shell in the project folder.
    Terminal {
        mode: Option<TerminalMode>,
        /// Tab ID from 'list'. Required for select and close. Rename and input default to the active tab.
        #[arg(long, value_parser = clap::value_parser!(u32).range(1..))]
        tab: Option<u32>,
        /// Optional title for new, required for rename.
        #[arg(long, requires = "mode")]
        name: Option<String>,
        #[arg(long,value_parser=clap::value_parser!(u16).range(300..=780))]
        width: Option<u16>,
        /// Type text in the live PTY. Requires explicit opt-in at desktop launch.
        #[arg(long, conflicts_with = "mode")]
        input: Option<String>,
        /// Send Return after --input.
        #[arg(long, requires = "input")]
        enter: bool,
    },
    /// Dismiss a visible error banner.
    Dismiss,
}

pub fn schema(commands: &[String]) -> Result<Value, String> {
    fn describe(c: &clap::Command) -> Value {
        let args = c.get_arguments()
            .filter(|a| !matches!(a.get_id().as_str(), "help" | "version"))
            .map(|a| json!({
                "name": a.get_id().as_str(),
                "long": a.get_long(),
                "short": a.get_short(),
                "required": a.is_required_set(),
                "positional": a.is_positional(),
                "takesValue": a.get_action().takes_values(),
                "help": a.get_help().map(ToString::to_string),
                "values": a.get_possible_values().iter().filter(|v| !v.is_hide_set()).map(|v| v.get_name()).collect::<Vec<_>>()
            }))
            .collect::<Vec<_>>();
        let commands = c
            .get_subcommands()
            .filter(|cmd| cmd.get_name() != "help" && !cmd.is_hide_set())
            .map(describe)
            .collect::<Vec<_>>();
        json!({
            "name": c.get_name(),
            "about": c.get_about().map(ToString::to_string),
            "usage": c.clone().render_usage().to_string(),
            "arguments": args,
            "commands": commands
        })
    }
    let mut command = Cli::command();
    command.build();
    let mut target = &command;
    for name in commands {
        target = target
            .find_subcommand(name)
            .ok_or_else(|| format!("unknown command: {name}"))?;
    }
    Ok(
        json!({"protocol":1,"timeUnit":"seconds","assetRef":"id or project-relative path","cli":describe(target)}),
    )
}
