import { memo, useMemo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Play, Plus, Square, Star, Volume2 } from "lucide-react";
import { audioUrl } from "../api";
import type { Asset } from "../types";

type VoiceRequest = { id: string; src: string; failed?: boolean };

// Keep the audition separate from the two timeline media clocks. Retire a
// request if its row disappears or indexing replaces the audio file.
export function useBinVoice(sources: Asset[], blocked: boolean) {
  const [request, setRequest] = useState<VoiceRequest | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const stop = useCallback(() => setRequest(null), []);
  const visible = request && !blocked && sources.some(a =>
    a.id === request.id && a.mediaKind === "audio" && audioUrl(a.audioFile) === request.src);
  const playing = visible && !request.failed ? request : null;

  useLayoutEffect(() => {
    if (request && !visible) stop();
    const el = player.current;
    if (!el || !playing) return;
    const hide = () => { if (document.hidden) stop(); };
    const fail = () => {
      // An interrupted play() can reject after the next voice has started.
      setRequest(current => current === playing ? { ...current, failed: true } : current);
    };
    document.addEventListener("visibilitychange", hide);
    el.addEventListener("error", fail);
    el.addEventListener("ended", stop);
    el.src = playing.src;
    void el.play().catch(fail);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      el.removeEventListener("error", fail);
      el.removeEventListener("ended", stop);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [playing, request, visible, stop]);

  return useMemo(() => ({
    id: playing?.id,
    failed: visible && request.failed ? request.id : null,
    stop,
    toggle(asset: Asset) {
      const src = audioUrl(asset.audioFile);
      setRequest(src && playing?.id !== asset.id ? { id: asset.id, src } : null);
    },
    audio: playing && <audio key={playing.src} ref={player} className="bin-voice-preview" hidden />,
  }), [playing, visible, request, stop]);
}

interface CutSourceBinProps {
  sources: Asset[];
  allVoices: boolean;
  setAllVoices: (all: boolean) => void;
  voice: ReturnType<typeof useBinVoice>;
  onPreview: (asset: Asset) => void;
  onAppend: (asset: Asset) => void;
  exportLabel: string;
}

export const CutSourceBin = memo(function CutSourceBin({ sources, allVoices, setAllVoices, voice, onPreview, onAppend, exportLabel }: CutSourceBinProps) {
  return (
    <div className="cut-bin cut-sources">
      {voice.audio}
      <div className="cut-bin-head">
        <span>PICKS &amp; VOICES</span>
        <span className="sb-count">{sources.length}</span>
      </div>
      <div className="bin-voice-filter" role="group" aria-label="Voices">
        <span>Voices</span>
        <button type="button" aria-pressed={!allVoices} onClick={() => setAllVoices(false)}>
          <Star size={11} fill="currentColor" aria-hidden />Picked
        </button>
        <button type="button" aria-pressed={allVoices} onClick={() => setAllVoices(true)}>All</button>
      </div>
      <div className="cut-bin-list">
        {!sources.length && <div className="cut-bin-empty">
          {allVoices ? "Pick shots in Acts or add voice tracks in Characters."
            : "No shots or picked voices. Choose All to see every voice."}
        </div>}
        {sources.map(asset => {
          const name = asset.name || asset.relPath.split("/").pop();
          const audio = asset.mediaKind === "audio";
          const playing = voice.id === asset.id;
          const action = audio ? playing ? "Stop voice" : "Play voice" : "Play video";
          const pending = audio && !asset.audioFile;
          const error = voice.failed === asset.id ? "Playback failed. Click to retry."
            : pending && asset.status === "error" ? "Preview unavailable. Check the file and refresh." : null;
          return (
            <div className="source-row" key={asset.id}>
              <button type="button" className={`cut-bin-item${playing ? " is-playing" : ""}`}
                title={`${action} · ${asset.relPath}`} aria-label={`${action} ${name}`}
                aria-haspopup={audio ? undefined : "dialog"} disabled={pending}
                onClick={() => onPreview(asset)}>
                {playing ? <Square className="bin-icon-audio" size={12} fill="currentColor" aria-hidden />
                  : audio ? <Volume2 className="bin-icon-audio" size={15} aria-hidden />
                  : <Play className="bin-icon-video" size={13} fill="currentColor" aria-hidden />}
                <span className="cut-bin-name">{name}</span>
                {allVoices && audio && asset.picked && <Star className="bin-star" aria-label="Picked"
                  size={11} fill="currentColor" />}
              </button>
              <button type="button" className="bin-plus" title={`Append ${asset.relPath} to ${exportLabel}`}
                aria-label={`Append ${name} to ${exportLabel}`}
                onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
                onClick={event => {
                  // Keep Space available for transport after a pointer click.
                  if (event.detail) event.currentTarget.blur();
                  onAppend(asset);
                }}>
                <Plus size={15} aria-hidden />
              </button>
              {(error || pending) && <span className="bin-message" role={error ? "alert" : "status"}>
                {error ?? "Preparing voice preview…"}
              </span>}
            </div>
          );
        })}
      </div>
    </div>
  );
});
