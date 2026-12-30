import { useCallback, useEffect, useMemo, useState } from "react";
import type { Edit } from "../control";
import { restyleTrack } from "../subtitles";
import { separateTracks, type SubtitleSelection } from "../subtitleTracks";
import type { SubtitlePreset, SubtitleStyle, SubtitleTrack } from "../types";
import { useProjectScope } from "./ProjectScope";

export function useSubtitleTracks(key: string, subtitles: SubtitleTrack, onEdit: (edit: Edit) => void,
  report: (error: string) => void) {
  const { api, saving, subtitleSelections } = useProjectScope();
  const [selection, setSelection] = useState<SubtitleSelection>(() => subtitleSelections.get(key) ?? {});
  const [document, setDocument] = useState<Awaited<ReturnType<typeof api.subtitlePresets>>>();
  useEffect(() => {
    let current = true;
    void api.subtitlePresets().then(value => { if (current) setDocument(value); })
      .catch(error => { if (current) report(String(error)); });
    return () => { current = false; };
  }, [api, report]);
  const { tracks, original } = useMemo(() => separateTracks(subtitles), [subtitles]);
  const editing = selection.editing && tracks[selection.editing] ? selection.editing : original;
  const preview = useMemo(() => {
    const chosen = selection.preview;
    if (chosen === null) return null;
    return chosen?.every(code => tracks[code]) ? chosen : [original];
  }, [selection.preview, original, tracks]);

  const select = (next: SubtitleSelection) => {
    const value = { ...selection, ...next };
    subtitleSelections.set(key, value);
    setSelection(value);
  };
  const save = useCallback((language: string, track: SubtitleTrack) => {
    if (language === original) onEdit({ op: "subtitles", subtitles: track });
    else onEdit({ op: "subtitleLanguage", language, subtitles: track });
  }, [original, onEdit]);
  const edit = useCallback((change: Edit) => {
    if (change.op === "subtitles") save(editing, change.subtitles);
  }, [editing, save]);

  return {
    edit, editing, original, tracks, preview, presets: document?.presets ?? [],
    onPreview: (preview: string[] | null) => select({ preview }),
    onEditing: (editing: string) => select({ editing }),
    onStyle: (code: string, style: SubtitleStyle) => save(code, restyleTrack(tracks[code], style)),
    onAdd(code: string) {
      save(code, { style: tracks[original].style, cues: [] });
      select({ editing: code, preview: [code] });
    },
    onLabel(language: string) {
      onEdit({ op: "subtitlePrimaryLanguage", language });
      select({ editing: language, preview: preview?.map(code => code === original ? language : code) ?? null });
    },
    onRemove(language: string) {
      onEdit({ op: "subtitleLanguage", language, subtitles: null });
      const remaining = preview?.filter(code => code !== language);
      select({ editing: original, preview: remaining?.length ? remaining : preview && [original] });
    },
    async onPresets(next: SubtitlePreset[]) {
      if (!document) throw new Error("Subtitle presets could not be loaded.");
      try {
        const saved = await saving(api.saveSubtitlePresets(next, document.revision));
        setDocument(saved);
        const active = document.presets.find(p => p.languages.join() === preview?.join());
        const changed = active && saved.presets.find(p => p.id === active.id);
        if (changed) select({ preview: changed.languages });
      } catch (error) {
        setDocument(await api.subtitlePresets());
        throw error;
      }
    },
  };
}
