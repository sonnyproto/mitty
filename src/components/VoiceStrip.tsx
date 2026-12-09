import { useEffect, useRef, useState } from "react";
import { Play, Square, Star, Plus, Volume2 } from "lucide-react";
import type { Asset } from "../types";
import { audioUrl, formatDuration } from "../api";

interface VoiceStripProps {
  voices: Asset[];
  onTogglePick: (asset: Asset) => void;
  onAddToCut: (asset: Asset) => void;
  onImportVoices: () => void;
}

export function VoiceStrip({
  voices,
  onTogglePick,
  onAddToCut,
  onImportVoices,
}: VoiceStripProps) {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (playingId && !voices.some((v) => v.id === playingId)) {
      audioRef.current?.pause();
      setPlayingId(null);
    }
  }, [voices, playingId]);

  const togglePlay = (asset: Asset) => {
    const el = audioRef.current;
    if (!el || !asset.audioFile) return;
    if (playingId === asset.id) {
      el.pause();
      setPlayingId(null);
      return;
    }
    const url = audioUrl(asset.audioFile);
    if (!url) return;
    el.src = url;
    el.currentTime = 0;
    el.play().catch(() => {});
    setPlayingId(asset.id);
  };

  return (
    <div className="voice-strip">
      <audio
        ref={audioRef}
        onEnded={() => setPlayingId(null)}
        style={{ display: "none" }}
      />
      <div className="voice-strip-label">
        <Volume2 size={12} />
        <span>VOICES</span>
        <span className="voice-strip-count">{voices.length}</span>
      </div>

      <div className="voice-pills-scroll">
        {voices.map((v) => {
          const isPlaying = playingId === v.id;
          const miniBars = (v.waveform ?? []).filter((_, idx) => idx % 3 === 0);
          return (
            <div
              key={v.id}
              className={`voice-pill${isPlaying ? " is-playing" : ""}${
                v.picked ? " is-picked" : ""
              }`}
              title={v.relPath}
            >
              <button
                type="button"
                className="vp-play"
                disabled={!v.audioFile}
                onClick={() => togglePlay(v)}
                title={isPlaying ? "Stop" : "Play voice reference"}
              >
                {isPlaying ? (
                  <Square size={9} fill="currentColor" />
                ) : (
                  <Play size={9} fill="currentColor" />
                )}
              </button>

              <span className="vp-name">{v.name}</span>

              {miniBars.length > 0 && (
                <span className="vp-wf" aria-hidden>
                  {miniBars.map((val, i) => (
                    <i
                      key={i}
                      style={{ height: `${Math.max(20, Math.round(val * 100))}%` }}
                    />
                  ))}
                </span>
              )}

              {v.durationMs !== null && (
                <span className="vp-dur">{formatDuration(v.durationMs)}</span>
              )}

              <button
                type="button"
                className={`vp-icon${v.picked ? " is-picked" : ""}`}
                onClick={() => onTogglePick(v)}
                title={v.picked ? "Unpick primary voice" : "Mark primary voice"}
              >
                <Star size={10} fill={v.picked ? "currentColor" : "none"} />
              </button>

              <button
                type="button"
                className="vp-icon"
                onClick={() => onAddToCut(v)}
                title="Add voice reference to Cut track A2"
              >
                <Plus size={11} />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="voice-add-pill"
          onClick={onImportVoices}
          title="Import voice reference files (.wav, .mp3, .m4a, .flac)"
        >
          <Plus size={11} />
          <span>Add voice</span>
        </button>
      </div>
    </div>
  );
}
