// An audio element stops at the original level. A clip that plays louder is
// routed through a gain node, and stays there because a browser cannot undo it.
let context: AudioContext | null = null;
const nodes = new WeakMap<HTMLMediaElement, GainNode>();
const wanted = new WeakMap<HTMLMediaElement, number>();

export function setGain(element: HTMLMediaElement, gain: number) {
  wanted.set(element, gain);
  const node = nodes.get(element);
  if (node) {
    if (node.gain.value !== gain) node.gain.value = gain;
    return;
  }
  const own = Math.min(1, gain);
  if (element.volume !== own) element.volume = own;
  if (gain <= 1) return;
  context ??= new AudioContext();
  // A suspended context would swallow the sound. Keep the original level until
  // it runs.
  if (context.state === "running") boost(element, context);
  else void context.resume().then(() => {
    if (context?.state === "running" && !nodes.has(element) && getGain(element) > 1) boost(element, context);
  }, () => {});
}

function boost(element: HTMLMediaElement, context: AudioContext) {
  const node = context.createGain();
  node.gain.value = getGain(element);
  context.createMediaElementSource(element).connect(node).connect(context.destination);
  nodes.set(element, node);
  element.volume = 1;
}

export function getGain(element: HTMLMediaElement) {
  return wanted.get(element) ?? element.volume;
}
