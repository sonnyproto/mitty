import type { projectApi } from "../api";
import type { Asset } from "../types";
import type { IdeaBoard, IdeasView } from "./types";

export function createIdeasApi({ invokeProject: invoke, listenProject }: ReturnType<typeof projectApi>) {
  return {
    load: (projectRoot: string) => invoke<IdeasView>("get_ideas", { projectRoot }),
    save: (projectRoot: string, boards: IdeaBoard[], expectedRevision: string) =>
      invoke<IdeasView>("save_ideas", { projectRoot, boards, expectedRevision }),
    importFiles: (projectRoot: string, paths: string[]) =>
      invoke<Asset[]>("import_idea_files", { projectRoot, paths }),
    paste: (projectRoot: string, bytes: number[], extension: string) =>
      invoke<Asset[]>("paste_idea_image", { projectRoot, bytes, extension }),
    watch: (changed: (root: string) => void) =>
      listenProject<string>("mitty:ideas-changed", changed),
  };
}
