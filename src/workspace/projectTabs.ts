export const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

export function tabShortcut(event: KeyboardEvent) {
  if (event.altKey || event.isComposing || event.keyCode === 229) return null;
  if (event.ctrlKey && !event.metaKey && event.key === "Tab") return event.shiftKey ? "previous" : "next";
  if (event.shiftKey) return null;
  if (mac ? event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "w"
    : event.ctrlKey && !event.metaKey && event.key === "F4") return "close";
  return null;
}

export interface OpenTabs<T> { tabs: T[]; active: T | null }

export function activate<T>({ tabs }: OpenTabs<T>, active: T | null): OpenTabs<T> {
  return { tabs: active !== null && !tabs.includes(active) ? [...tabs, active] : tabs, active };
}

export function withoutTab<T>(state: OpenTabs<T>, tab: T): OpenTabs<T> {
  const index = state.tabs.indexOf(tab);
  if (index < 0) return state;
  const tabs = state.tabs.filter(item => item !== tab);
  return { tabs, active: tab === state.active ? tabs[index] ?? tabs[index - 1] ?? null : state.active };
}

export function adjacent<T>({ tabs, active }: OpenTabs<T>, step: 1 | -1) {
  if (!tabs.length) return null;
  const index = active === null ? (step === 1 ? -1 : 0) : tabs.indexOf(active);
  return tabs[(index + step + tabs.length) % tabs.length];
}

export function tabLabels(roots: string[]) {
  const parts = roots.map(root => root.split(/[/\\]/).filter(Boolean));
  const names = parts.map((path, i) => path.at(-1) ?? roots[i]);
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return names.map((name, i) => counts.get(name)! > 1 ? name + " · " + (parts[i].at(-2) ?? roots[i]) : name);
}
