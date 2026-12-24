import { useCallback, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { TerminalControl } from "../control";
import { folderLabel } from "../storyTree";
import { MemoryView } from "../components/MemoryView";
import { Sidebar } from "../components/Sidebar";
import { TopBar } from "../components/TopBar";
import { LibraryViews } from "../components/LibraryViews";
import { Canvas } from "../components/Canvas";
import { DraftView } from "../components/DraftView";
import { CutSwitcher } from "../components/CutScope";
import { CutView } from "../components/CutView";
import { TerminalPanel } from "../components/TerminalPanel";
import { StatusHud } from "../components/StatusHud";
import { StoryboardPage } from "./StoryboardPage";
import { pageLabels } from "./pageLabels";
import { useTerminalVisibility } from "./preferences";
import { useDraft, useCut } from "./useEditors";
import { useMedia } from "./useMedia";
import { INITIAL_CAMERA, LIBRARY_CAMERA, useNavigation } from "./useNavigation";
import type { Project, WorkspaceControl } from "./useProject";
import { useProjectActions } from "./useProjectActions";
import { workspaceCommands } from "./workspaceCommands";

interface Props {
  project: Project;
  control: Ref<WorkspaceControl>;
  onClose: () => void;
}

export function Workspace({ project, control, onClose }: Props) {
  const { projectRoot, memory, storyboards, stats, assets, structure } = project;
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const terminalRef = useRef<TerminalControl>(null);
  const { terminalVisible, changeTerminalVisibility } = useTerminalVisibility();
  const navigation = useNavigation(project);
  const media = useMedia(project, navigation, setErrorBanner);
  const cut = useCut(project, navigation, setErrorBanner);
  const draftEditor = useDraft(navigation, setErrorBanner);
  const actions = useProjectActions(project, navigation, cut, draftEditor, setErrorBanner, onClose);
  useImperativeHandle(control, () => ({
    command: workspaceCommands(project, navigation, media, terminalRef, actions.handleBackToProjects, errorBanner, setErrorBanner),
    reloadCut: cut.reloadCut,
    reloadDraft: draftEditor.reloadDraft,
  }));

  const { nav, activeEpisode, actTab, libraryTab, expanded, archiveTargetAct, section, entry, libraryRef,
    transportRef, setActiveEpisodeId, setArchiveTargetAct, documentKey, libraryCanvasPath, search,
    showMediaTools, camera, selectedId, setSelectedId, setSearch, setCamera, setLibraryTab, handleExpand,
    handleNavigate, actAtPlayhead, openSection, reflectRename } = navigation;
  const { refreshing, refreshProject, handleBackToProjects, handleCreateBucket, handleRenameBucket,
    handleReorder, switchEpisode } = actions;
  const { canvasRef, scopedAssets, entryVisuals, entryVoices, character, board, boardVoices, setStackedHeight,
    handleImportFiles, handleMoveAsset, handleSaveSrt, handleTogglePick, handleToggleReference, handleArchiveToAct } = media;
  const { draftPath, draft, handleSaveDraft } = draftEditor;
  const { cutKey, cutState, handleEdit, handleAddToCut } = cut;
  const { breadcrumb, emptyHint } = pageLabels(navigation);
  const storyboard = nav.kind === "act" && actTab === "storyboard" && activeEpisode?.id === nav.episodeId
    ? storyboards.forAct(nav.episodeId, nav.act) : null;
  const archiveLabel = nav.kind === "generations" ? folderLabel("act", archiveTargetAct) : null;
  const pickActionLabel = nav.kind === "act" && actTab === "generations" ? "Select" : null;

  const [visibleCount, setVisibleCount] = useState(0);
  const [activeDecoders, setActiveDecoders] = useState(0);
  const handleTelemetry = useCallback((visible: number, decoders: number) => {
    setVisibleCount(visible);
    setActiveDecoders(decoders);
  }, []);

  return (
    <div className="app-shell">
      <Sidebar
        activeEpisode={activeEpisode}
        onSwitchEpisode={switchEpisode}
        section={section}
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
        onBackToProjects={handleBackToProjects}
        refreshing={refreshing}
        onRefresh={() => void refreshProject()}
        onTrash={refreshProject}
        onNavigate={handleNavigate}
        onCreateBucket={handleCreateBucket}
        onRenameBucket={handleRenameBucket}
      />

      <div className="main-column">
        <TopBar
          section={section}
          onOpenSection={openSection}
          breadcrumb={breadcrumb}
          cutControls={nav.kind === "cut" && activeEpisode ? (
            <CutSwitcher episode={activeEpisode} nav={nav} currentAct={() => actAtPlayhead(activeEpisode)} onChange={handleNavigate} />
          ) : null}
          hasProject
          search={search}
          showSearch={showMediaTools}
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
            showMediaTools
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

        <div className="content-row" id="project-content" role={section ? "tabpanel" : undefined}
          aria-labelledby={section ? `section-${section}` : undefined}>
          <main className="stage-wrap">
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
            {nav.kind === "collection" && nav.filtered ? (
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
            ) : nav.kind === "cut" && activeEpisode ? (
              <CutView
                episode={activeEpisode}
                assets={assets}
                state={cutState}
                key={cutKey}
                target={nav}
                onReorder={handleReorder}
                onOpenAct={act => handleNavigate({ kind: "cut", episodeId: activeEpisode.id, scope: "act", act })}
                control={transportRef}
                onEdit={handleEdit}
                onTelemetryChange={handleTelemetry}
              />
            ) : storyboard && activeEpisode ? (
              <StoryboardPage key={storyboard.episodeId + "/" + storyboard.actId} session={storyboard}
                project={project} episode={activeEpisode} />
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
                libraryBoard={libraryCanvasPath && board ? {
                  memory, path: libraryCanvasPath, visualHeader: board.visualHeader,
                  left: board.left, voiceHeader: board.voiceHeader, onStack: setStackedHeight,
                  voices: character ? boardVoices.length : undefined, visuals: scopedAssets.length - boardVoices.length,
                  searching: !!search.trim(), onImport: handleImportFiles,
                  onExpand: () => setLibraryTab("profile"),
                } : undefined}
                control={canvasRef}
                assets={scopedAssets}
                camera={camera}
                selectedId={selectedId}
                emptyHint={emptyHint}
                archiveLabel={archiveLabel}
                pickActionLabel={pickActionLabel}
                cutLabel={nav.kind === "act" ? folderLabel("act", nav.act) + " cut" : "Original cut"}
                showSrtStrip={nav.kind === "act" && actTab === "selects"}
                imagePreviewEnabled={nav.kind === "character" || nav.kind === "location" || nav.kind === "prop"}
                onCameraChange={setCamera}
                onSelect={setSelectedId}
                onMoveAsset={handleMoveAsset}
                onTogglePick={handleTogglePick}
                onToggleReference={handleToggleReference}
                onTrash={refreshProject}
                onAddToCut={handleAddToCut}
                onArchiveToAct={
                  nav.kind === "generations"
                    ? handleArchiveToAct
                    : undefined
                }
                onSaveSrt={handleSaveSrt}
                onTelemetryChange={handleTelemetry}
              />
            )}

            {!storyboard && <StatusHud
              stats={stats}
              visibleCount={visibleCount}
              activeDecoders={activeDecoders}
              zoom={showMediaTools ? camera.zoom : null}
              onResetCamera={() => setCamera(entry ? LIBRARY_CAMERA : INITIAL_CAMERA)}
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
