import type { SubtitlePreset, SubtitleTrack } from "../types";

export interface SubtitleChoices {
  tracks: Record<string, SubtitleTrack>;
  presets: SubtitlePreset[];
  preview: string[] | null;
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

export function languageLabel(code: string): string {
  if (!code || code === "und") return "Original";
  try { return languageNames.of(code) || code; }
  catch { return code; }
}

export function languageOrder(languages: string[]) {
  return languages.map(languageLabel).join(" + ");
}

export function subtitleChoices({ tracks, presets, preview }: SubtitleChoices) {
  const options = [
    ...Object.keys(tracks).map(code => ({ id: "track:" + code, name: languageLabel(code), languages: [code] })),
    ...presets.map(preset => ({ ...preset, id: "preset:" + preset.id })),
  ];
  // A named single-language preset and its plain track have the same codes.
  // Keep the explicit choice while available, then match by order on reload.
  const key = preview?.join("+");
  let selected = preview && (options.find(item => item.languages === preview) ??
    options.find(item => item.languages.join("+") === key));
  if (!selected && preview?.length) {
    selected = { id: "preview", name: "Current preview", languages: preview };
    options.push(selected);
  }
  return { options, selected };
}
