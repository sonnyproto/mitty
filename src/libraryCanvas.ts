import type { Asset } from "./types";

export const PROFILE_WIDTH = 292;
// Leave room for the floating view switcher when framing an entry.
export const LIBRARY_TAB_INSET = 52;
export const MEDIA_LEFT = PROFILE_WIDTH + 24;
export const HEADER_HEIGHT = 38;
export const VOICE_HEIGHT = 126;

// The visual and voice folders both start at (56, 48) on their own boards.
// Use a display translation per folder. Keep the original grid and any
// hand-placed cards (including negative coordinates) in the project manifest.
export function boardOrigin(assets: Asset[]) {
  let x = 56;
  let y = 48;
  for (const asset of assets) {
    x = Math.min(x, asset.canvasX);
    y = Math.min(y, asset.canvasY);
  }
  return { x, y };
}

type Point = { x: number; y: number };

export function libraryLayout(voices: Asset[] | null, audio: Point, visual: Point, stackedHeight: number) {
  const left = stackedHeight ? 0 : MEDIA_LEFT;
  const voiceHeader = stackedHeight ? stackedHeight + 16 : 0;
  let visualHeader = voices ? voiceHeader + HEADER_HEIGHT + 8 : voiceHeader;
  for (const voice of voices ?? []) {
    const bottom = voiceHeader + HEADER_HEIGHT + voice.canvasY - audio.y + VOICE_HEIGHT;
    visualHeader = Math.max(visualHeader, bottom + 20);
  }
  const offset = (kind: Asset["mediaKind"]) => {
    const isVoice = voices && kind === "audio";
    const origin = isVoice ? audio : visual;
    const top = (isVoice ? voiceHeader : visualHeader) + HEADER_HEIGHT;
    return { x: left - origin.x, y: top - origin.y, top };
  };
  return {
    left, voiceHeader, visualHeader,
    place(asset: Asset) {
      const shift = offset(asset.mediaKind);
      return { ...asset, canvasX: asset.canvasX + shift.x, canvasY: asset.canvasY + shift.y };
    },
    toBoard(asset: Asset, x: number, y: number) {
      const shift = offset(asset.mediaKind);
      // Keep the profile and both group headings accessible while dragging.
      return { x: Math.max(left, x) - shift.x, y: Math.max(shift.top, y) - shift.y };
    },
  };
}
