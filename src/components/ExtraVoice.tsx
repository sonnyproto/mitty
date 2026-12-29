import { useRef } from "react";
import { useCutAudio } from "../cutPlayback";
import type { TimelineClip } from "../types";

// Nested clips can overlap more sound than A1 and A2 hold. The native mixer
// plays every lane. This covers platforms and cuts that use the WebView.
export function ExtraVoice({ clip, source, playing, playhead, seek, gain }: {
  clip: TimelineClip | null; source: string | null; playing: boolean; playhead: number; seek: number; gain: number;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  useCutAudio(ref, clip, source, playing, playhead, seek, gain);
  return <audio ref={ref} style={{ display: "none" }} />;
}
