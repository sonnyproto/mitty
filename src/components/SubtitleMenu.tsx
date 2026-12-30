import { useState } from "react";
import { createPortal } from "react-dom";
import { Captions, Check, Settings2 } from "lucide-react";
import { useProjectScope } from "../workspace/ProjectScope";
import { languageOrder, subtitleChoices } from "./subtitleChoices";
import { SubtitleManager, type SubtitleMenuProps } from "./SubtitleManager";
import { SubtitlePopup } from "./SubtitlePopup";

export { languageLabel } from "./subtitleChoices";

export function SubtitleMenu(props: SubtitleMenuProps) {
  const { tracks, preview, onPreview } = props;
  const { portalHost } = useProjectScope();
  const [managing, setManaging] = useState(false);
  const title = "Subtitles · " + (preview?.length ? languageOrder(preview) : "Off");
  return <>
    <SubtitlePopup role="menu" label="Subtitles" title={title} className={"cc-toggle" + (preview?.length ? " is-active" : "")}
      button={<Captions size={17} aria-hidden />}>
      {close => {
        const { options, selected } = subtitleChoices(props);
        const choose = (languages: string[] | null) => { close(); onPreview(languages); };
        return <>
          <div className="cc-options">
            <button type="button" role="menuitemradio" aria-checked={!selected} onClick={() => choose(null)}>
              <Check size={15} aria-hidden /> Off
            </button>
            {options.map(({ id, name, languages }) => {
              const missing = languages.some(code => !Object.hasOwn(tracks, code));
              const detail = id.startsWith("track:") ? null : languageOrder(languages);
              return <button type="button" role="menuitemradio" key={id} aria-checked={selected?.id === id}
                disabled={missing} onClick={() => choose(languages)}>
                <Check size={15} aria-hidden />
                <span>{name}{detail && <small>{detail}{missing && " · Missing track"}</small>}</span>
              </button>;
            })}
          </div>
          <button type="button" role="menuitem" className="cc-configure" onClick={() => { close(); setManaging(true); }}>
            <Settings2 size={15} aria-hidden /> Manage subtitles…
          </button>
        </>;
      }}
    </SubtitlePopup>
    {managing && createPortal(<SubtitleManager {...props} close={() => setManaging(false)} />, portalHost)}
  </>;
}
