import type { SubtitleSelection } from "../subtitleTracks";
import { createContext, useContext } from "react";
import { projectApi } from "../api";
import { createIdeasApi } from "../ideas/api";
import { mediaUrls } from "../mediaUrls";
import type { ProjectSnapshot } from "../types";
import { createActivity } from "./activity";

export function createProjectScope({ projectRoot: root, projectKey: key }: ProjectSnapshot) {
  const api = projectApi(root);
  const element = document.createElement("div");
  element.className = "project-view";
  element.id = "panel-" + key;
  element.setAttribute("role", "tabpanel");
  element.setAttribute("aria-labelledby", "tab-" + key);
  const portalHost = document.createElement("div");
  element.append(portalHost);
  return {
    root, key, api, ideasApi: createIdeasApi(api), ...mediaUrls(key), ...createActivity(),
    subtitleSelections: new Map<string, SubtitleSelection>(),
    element, portalHost, exporting: false, refreshing: false,
  };
}

export type Scope = ReturnType<typeof createProjectScope>;
export const ProjectScope = createContext<Scope | null>(null);
// Only consumers that actually need foreground state rerender on a switch.
export const ProjectActive = createContext(true);
export const useProjectActive = () => useContext(ProjectActive);

export function useProjectScope() {
  const scope = useContext(ProjectScope);
  if (!scope) throw new Error("Missing project scope");
  return scope;
}
