import { useCallback, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { TerminalControl } from "../control";
import { folderLabel } from "../storyTree";
import { useIdeas } from "../ideas/useIdeas";
import { MemoryView } from "../components/MemoryView";
import { Sidebar } from "../components/Sidebar";
import { TopBar } from "../components/TopBar";
import { PoolControls } from "../components/PoolControls";
import { LibraryViews } from "../components/LibraryViews";
import { Canvas } from "../components/Canvas";
import { AssetFileMenu } from "../components/AssetFileMenu";
import { ImageTagFilter } from "../components/ImageTags";
import { DraftView } from "../components/DraftView";
import { CutSwitcher } from "../components/CutScope";
import { CutView } from "../components/CutView";
import { TerminalPanel } from "../components/TerminalPanel";
import { StatusHud } from "../components/StatusHud";
import { StoryboardPage } from "./StoryboardPage";
import { pageLabels } from "./pageLabels";
import { useTerminalVisibility } from "./preferences";
import { useClips } from "./useClips";
import { useDraft, useCut } from "./useEditors";
import { useMedia } from "./useMedia";
import { INITIAL_CAMERA, LIBRARY_CAMERA, useEpisodeStart, useNavigation } from "./useNavigation";
import type { Project, WorkspaceControl } from "./useProject";
import { useProjectActions } from "./useProjectActions";
import { workspaceCommands } from "./workspaceCommands";

interface Props {
  project: Project;
  control: Ref<WorkspaceControl>;
  onHome: () => void;
}

export function Workspace({ project, control, onHome }: Props) {
  const { projectRoot, memory, storyboards, stats, assets, structure } = project;
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const terminalRef = useRef<TerminalControl>(null);
  const contentId = useId();
  const { terminalVisible, changeTerminalVisibility } = useTerminalVisibility();
  const navigation = useNavigation(project);
  const ideas = useIdeas(project, navigation);
  const media = useMedia(project, navigation, setErrorBanner);
  const clips = useClips(project, navigation, setErrorBanner);
  useEpisodeStart(navigation, clips.tree);
  const cut = useCut(project, navigation, setErrorBanner, clips.refresh);
  const draftEditor = useDraft(navigation, setErrorBanner);
  const actions = useProjectActions(project, navigation, cut, draftEditor, setErrorBanner);
  useImperativeHandle(control, () => ({
    command: workspaceCommands(project, navigation, media, terminalRef, errorBanner, setErrorBanner),
    prepareClose: () => actions.prepare("closing the project"),
    report: setErrorBanner,
    reloadCut: () => { void cut.reloadCut(); void clips.refresh(); },
    reloadDraft: draftEditor.reloadDraft,
  }));

  const { nav, single, activeEpisode, actTab, libraryTab, expanded, archiveTargetAct, section, entry, libraryRef,
    transportRef, setActiveEpisodeId, setArchiveTargetAct, documentKey, libraryCanvasPath, search,
    showMediaTools, camera, selectedId, setSelectedId, setSearch, setCamera, setLibraryTab, handleExpand,
    handleNavigate, actAtPlayhead, openSection, reflectRename } = navigation;
  const { refreshing, refreshProject, handleGroupClips, handleUngroupClip, handleCreateBucket, handleRenameBucket,
    handleReorder, switchEpisode } = actions;
  const { canvasRef, scopedAssets, entryVisuals, entryVoices, character, board, boardVoices, setStackedHeight,
    handleImportFiles, handleMoveAsset, handleSaveSrt, handleTogglePick, handleToggleReference, handleArchiveToAct } = media;
  const { draftPath, draft, handleSaveDraft } = draftEditor;
  const { cutKey, cutState, handleEdit, handleAddToCut } = cut;
  const { breadcrumb, emptyHint } = pageLabels(navigation);
  const storyboard = nav.kind === "act" && actTab === "storyboard" && activeEpisode?.id === nav.episodeId
    ? storyboards.forAct(nav.episodeId, nav.act) : null;
  const unassigned = nav.kind === "pool" && !nav.act;
  const archiveLabel = (nav.kind === "generations" || unassigned) && activeEpisode?.acts.includes(archiveTargetAct)
    ? folderLabel("act", archiveTargetAct) : null;
  const pickActionLabel = nav.kind === "act" && actTab === "generations" ? "Select" : null;

  const [visibleCount, setVisibleCount] = useState(0);
  const [activeDecoders, setActiveDecoders] = useState(0);
  const handleTelemetry = useCallback((visible: number, decoders: number) => {
    setVisibleCount(visible);
    setActiveDecoders(decoders);
  }, []);

  return (
    <div className="app-shell">
      <AssetFileMenu />
      <Sidebar
        activeEpisode={activeEpisode}
        clips={clips.tree}
        poolCounts={media.pool.countsByClip}
        unassignedCount={media.pool.unassignedCount}
        onMoveClip={actions.handleMoveClip}
        onGroup={names => void handleGroupClips(names)}
        onUngroup={name => void handleUngroupClip(name)}
        onSetArchived={clips.setArchived}
        onSwitchEpisode={switchEpisode}
        section={section}
        ideasSidebar={ideas?.sidebar}
        libraryRef={libraryRef}
        projectRoot={projectRoot}
        memory={memory}
        onMemoryRename={(oldPath, newPath) => reflectRename({ kind: "memory", old: oldPath, new: newPath })}
        structure={structure}
        assets={assets}
        actTab={actTab}
        expanded={expanded}
        onExpand={handleExpand}
        onReorder={handleReorder}
        nav={nav}
        onBackToProjects={onHome}
        refreshing={refreshing}
        onRefresh={() => void refreshProject()}
        onTrash={refreshProject}
        onNavigate={handleNavigate}
        onCreateBucket={handleCreateBucket}
        onRenameBucket={handleRenameBucket}
      />

      <div className="main-column">
        <TopBar
          contentId={contentId}
          section={section}
          episodes={!single}
          onOpenSection={openSection}
          breadcrumb={ideas?.title ?? breadcrumb}
          cutControls={nav.kind === "cut" && activeEpisode && clips.tree ? (
            <CutSwitcher episode={activeEpisode} nav={nav} clips={clips.tree} single={single} currentAct={() => actAtPlayhead(activeEpisode)} onChange={handleNavigate} />
          ) : null}
          hasProject
          search={search}
          showSearch={showMediaTools || !!ideas}
          terminalVisible={terminalVisible}
          archiveTarget={
            nav.kind === "generations" && activeEpisode
              ? {
                  episodes: structure.episodes,
                  selectedEpisode: activeEpisode.id,
                  selectedAct: archiveTargetAct,
                  onChange: (episode, act) => {
                    setActiveEpisodeId(episode);
                    setArchiveTargetAct(act);
                  },
                }
              : null
          }
          onImportFiles={
            showMediaTools && !unassigned
              ? () => handleImportFiles(nav.kind === "character" && libraryTab === "voices" ? "audio" : "any")
              : null
          }
          onSearchChange={setSearch}
          onTerminalVisibleChange={changeTerminalVisibility}
        />

        {errorBanner && (
          <div className="error-banner" onClick={() => setErrorBanner(null)}>
            {errorBanner}
          </div>
        )}

        <div className="content-row" id={contentId} role={section ? "tabpanel" : undefined}
          aria-labelledby={section ? `${contentId}-${section}` : undefined}>
          <main className="stage-wrap">
            {media.pool.open && <PoolControls pool={media.pool} navigation={navigation} />}
            {entry && (
              <LibraryViews activeTab={libraryTab} visualsCount={entryVisuals.length}
                voicesCount={character ? entryVoices.length : undefined}
                onChangeTab={tab => {
                  if (tab === libraryTab) return;
                  setLibraryTab(tab);
                  setSelectedId(null);
                  setCamera(LIBRARY_CAMERA);
                }} />
            )}
            {ideas ? ideas.page : nav.kind === "collection" && nav.filtered ? (
              <div className="collection-empty" role="status">
                <h2>No matching locations</h2>
                <button type="button" className="tb-btn tb-btn-ink"
                  onClick={() => libraryRef.current?.search("", null)}>Show all locations</button>
              </div>
            ) : nav.kind === "collection" ? (
              <div className="collection-empty">
                <h2>No {nav.collection}s yet</h2>
                <button className="tb-btn tb-btn-ink" type="button"
                  onClick={() => libraryRef.current?.startCreate(nav.collection)}>New {nav.collection}</button>
              </div>
            ) : documentKey ? (
              <MemoryView key={documentKey} memory={memory} session={memory.note(documentKey)} />
            ) : nav.kind === "cut" && activeEpisode && clips.tree ? (
              <CutView
                episode={activeEpisode}
                nested={clips.tree}
                single={single}
                assets={assets}
                poolRows={media.pool.byId}
                state={cutState}
                key={cutKey}
                target={nav}
                onReorder={handleReorder}
                onMoveClip={actions.handleMoveClip}
                onOpenAct={act => handleNavigate({ kind: "cut", episodeId: activeEpisode.id, scope: "act", act })}
                control={transportRef}
                onEdit={handleEdit}
                historyPending={cut.historyPending}
                onTelemetryChange={handleTelemetry}
              />
            ) : storyboard && activeEpisode ? (
              <StoryboardPage key={storyboard.episodeId + "/" + storyboard.actId} session={storyboard}
                project={project} episode={activeEpisode} poolRows={media.pool.byId} />
            ) : nav.kind === "act" && actTab === "draft" && activeEpisode ? (
              draftPath && draft?.path === draftPath ? (
                <DraftView
                  key={draftPath}
                  title="Script Draft"
                  filePathLabel={draftPath}
                  content={draft.content}
                  onSave={handleSaveDraft}
                />
              ) : <div role="status" className="sb-empty-hint">Loading draft…</div>
            ) : (
              <Canvas
                pool={media.poolCards}
                libraryBoard={libraryCanvasPath && board ? {
                  memory, path: libraryCanvasPath, visualHeader: board.visualHeader,
                  left: board.left, voiceHeader: board.voiceHeader, onStack: setStackedHeight,
                  voices: character ? boardVoices.length : undefined, visuals: scopedAssets.length - boardVoices.length,
                  searching: !!search.trim() || !!media.activeTag, onImport: handleImportFiles,
                  onExpand: () => setLibraryTab("profile"),
                } : undefined}
                control={canvasRef}
                assets={scopedAssets}
                camera={camera}
                selectedId={selectedId}
                emptyHint={media.pool.loading ? "Loading generations…" : media.pool.open && media.pool.rows.length
                  ? "No matching generations" : media.activeTag ? "No matching images" : emptyHint}
                archiveLabel={archiveLabel}
                pickActionLabel={pickActionLabel}
                cutLabel={nav.kind === "pool" ? folderLabel("act", nav.act ?? archiveTargetAct) : nav.kind === "act" ? folderLabel("act", nav.act) : "Original cut"}
                showSrtStrip={media.pool.open || (nav.kind === "act" && actTab === "selects")}
                projectAssets={assets}
                onSaveTags={media.handleSaveTags}
                onCameraChange={setCamera}
                onSelect={setSelectedId}
                onMoveAsset={handleMoveAsset}
                onTogglePick={handleTogglePick}
                onToggleReference={handleToggleReference}
                onTrash={refreshProject}
                onAddToCut={asset => {
                  handleAddToCut(asset);
                  if (media.pool.open) void cut.cutWrites.current.then(media.pool.read);
                }}
                onArchiveToAct={archiveLabel ? handleArchiveToAct : undefined}
                onSaveSrt={handleSaveSrt}
                onTelemetryChange={handleTelemetry}
              />
            )}

            <ImageTagFilter pool={media.pool.open} options={media.tagOptions} active={media.activeTag} change={navigation.setImageTag} />
            {!storyboard && !ideas && <StatusHud
              stats={stats}
              visibleCount={visibleCount}
              activeDecoders={activeDecoders}
              zoom={showMediaTools ? camera.zoom : null}
              onResetCamera={() => setCamera(entry || media.pool.open ? LIBRARY_CAMERA : INITIAL_CAMERA)}
            />}
          </main>

          <TerminalPanel
            control={terminalRef}
            onVisibleChange={changeTerminalVisibility}
            projectRoot={projectRoot}
            visible={terminalVisible}
          />
        </div>
      </div>
    </div>
  );
}
