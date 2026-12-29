import { noteTitle, parentFolder } from "../memory";
import { actPath, folderLabel, tabLabels } from "../storyTree";
import type { Navigation } from "./useNavigation";

export function pageLabels({ nav, single, activeEpisode, actTab, libraryTab }: Navigation) {
  if (nav.kind === "ideas") return { breadcrumb: "Ideas", emptyHint: "" };
  if (nav.kind === "collection") return { breadcrumb: "", emptyHint: "" };
  if (nav.kind === "memory") {
    const parent = parentFolder(nav.path);
    const trail = parent ? parent.split("/") : [];
    return { breadcrumb: ["Memory", ...trail, noteTitle(nav.path)].join(" / "), emptyHint: "" };
  }
  const epPrefix = "episodeId" in nav && !single
    ? `${folderLabel("episode", nav.episodeId)} / ` : "";
  if (nav.kind === "pool") return nav.act
    ? { breadcrumb: epPrefix + folderLabel("act", nav.act) + " / Generation Pool", emptyHint: "Import images, video or audio." }
    : { breadcrumb: epPrefix + "Unassigned", emptyHint: "All generations have a clip." };
  if (nav.kind === "description") {
    const act = nav.act ? `${folderLabel("act", nav.act)} / ` : "";
    return { breadcrumb: `${epPrefix}${act}Description`, emptyHint: "" };
  }

  if (nav.kind === "character") {
    return {
      breadcrumb: nav.name,
      emptyHint:
        libraryTab === "voices"
          ? `Import or drop multiple voice references (.wav/.mp3/.m4a) into assets/characters/${nav.name}/voices/`
          : `Import or drop multiple visual appearance references (.png/.jpg/.mp4) into assets/characters/${nav.name}/visuals/`,
    };
  }
  if (nav.kind === "location" || nav.kind === "prop") {
    return {
      breadcrumb: nav.kind === "location" ? nav.name : `Props / ${nav.name}`,
      emptyHint: `Use Import to add ${nav.kind} references for ${nav.name}.`,
    };
  }
  if (nav.kind === "act") {
    const folder = activeEpisode ? actPath(activeEpisode, nav.act) : "";
    const actTitle = folderLabel("act", nav.act);
    return {
      breadcrumb: `${epPrefix}${actTitle} / ${tabLabels[actTab]}`,
      emptyHint:
        actTab === "selects"
          ? `Find favorites in the Generation Pool.`
          : `Drop generated takes into ${folder}generations/ or archive them from Unsorted.`,
    };
  }
  if (nav.kind === "cut") {
    return {
      breadcrumb: `${epPrefix}Timeline`,
      emptyHint: "",
    };
  }
  return {
    breadcrumb: "Unsorted",
    emptyHint:
      "Drop raw AI generations anywhere in your folder or generations/.",
  };
}
