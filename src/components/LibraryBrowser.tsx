import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Box, ChevronRight, ListFilter, MapPin, Pencil, Plus, Search, User, X } from "lucide-react";
import { useEditing } from "../control";
import { librarySections, matchLibrary, UNTAGGED, type LibraryControl, type libraryCounts } from "../library";
import type { LibraryKind, NavSection, ProjectSection, ProjectStructure, TrashHandler } from "../types";
import { TrashButton } from "./TrashButton";
import { LocationEpisodes, useLocationTags } from "./LocationEpisodes";

interface Props {
  projectRoot: string;
  control: Ref<LibraryControl>;
  structure: ProjectStructure;
  counts: ReturnType<typeof libraryCounts>["counts"];
  nav: NavSection;
  section: ProjectSection;
  episodes: ReactNode;
  navigate: (next: NavSection) => void;
  create: (kind: LibraryKind, name: string) => void;
  rename: (kind: LibraryKind, oldName: string, name: string) => void;
  onTrash: TrashHandler;
  children: ReactNode;
}

const icons = { character: User, location: MapPin, prop: Box };
const shortcut = /Mac/i.test(navigator.userAgent) ? "⌘K" : "Ctrl K";
// Legacy props remain searchable and addressable by the CLI, outside the sidebar directories.
const directories = librarySections.filter(item => item.kind !== "prop");

interface Edit { kind: LibraryKind; oldName?: string }

// Leave the scroll height intact, mounting only nearby blocks. Keyboard navigation,
// the current page and a live rename can pin a block outside the viewport.
const BLOCK = 16;

function LibraryRows({ names, selected, pointed, editing, children }: {
  names: string[];
  selected?: string;
  pointed?: string;
  editing?: string;
  children: (name: string) => ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => new Set<number>());
  const blocks = names.length > BLOCK * 3 ? Math.ceil(names.length / BLOCK) : 0;
  useLayoutEffect(() => {
    if (!list.current || !blocks) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.block);
          if (entry.isIntersecting) next.add(index);
          else next.delete(index);
        }
        return next;
      });
    }, { root: list.current.closest(".sb-scroll"), rootMargin: "320px 0px" });
    for (const block of list.current.children) observer.observe(block);
    return () => observer.disconnect();
  }, [blocks]);

  if (!blocks) return <>{names.map(children)}</>;
  return (
    <div ref={list}>
      {Array.from({ length: blocks }, (_, i) => {
        const page = names.slice(i * BLOCK, (i + 1) * BLOCK);
        const render = visible.has(i) || (selected && page.includes(selected))
          || (pointed && page.includes(pointed)) || (editing && page.includes(editing));
        return (
          <div key={i} data-block={i} style={{ minHeight: `calc(var(--library-row) * ${page.length})` }}>
            {render && page.map(children)}
          </div>
        );
      })}
    </div>
  );
}

function NameField({ edit, names, done }: { edit: Edit; names: string[]; done: (name?: string) => void }) {
  const [value, setValue] = useState(edit.oldName ?? "");
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const name = value.trim();
  const duplicate = names.some(n => n !== edit.oldName && n.toLowerCase() === name.toLowerCase());
  const error = duplicate ? "That name is already in use."
    : /^[.]|[\\/:*?"<>|]/.test(name) ? "Use a valid folder name." : "";
  const finish = (cancel = false) => {
    if (finished.current) return;
    finished.current = true;
    done(cancel || !name || error || name === edit.oldName ? undefined : name);
  };
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
    input.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <form className="sb-create-form" onSubmit={e => { e.preventDefault(); if (!error) finish(); }}>
      <input ref={input} className="sb-create-input" value={value}
        aria-label={(edit.oldName ? "Rename " : "New ") + edit.kind}
        placeholder={edit.kind[0].toUpperCase() + edit.kind.slice(1) + " name"}
        aria-invalid={!!error} onChange={e => setValue(e.target.value)}
        onBlur={() => finish()} onKeyDown={e => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) finish(true);
        }} />
      {error && <div role="alert" className="tree-error">{error}</div>}
    </form>
  );
}

export function LibraryBrowser({ projectRoot, control, structure, counts, nav, section, episodes, navigate, create, rename, onTrash, children }: Props) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<LibraryKind | null>(null);
  const [episode, setEpisode] = useState("");
  const inLocations = section === "location" && (nav.kind === "location" || nav.kind === "collection");
  const tags = useLocationTags(projectRoot, structure, inLocations);
  const [collapsed, setCollapsed] = useState<LibraryKind[]>([]);
  const [hiddenMatches, setHiddenMatches] = useState<LibraryKind[]>([]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [cursor, setCursor] = useState(-1);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const previousScroll = useRef<number | null>(null);
  useEditing(!!edit);
  const filtering = !!query.trim() || !!kind;
  const closed = filtering ? hiddenMatches : collapsed;
  const matches = useMemo(() => matchLibrary(structure, query, kind, episode, tags.data),
    [structure, query, kind, episode, tags.data]);
  const total = librarySections.reduce((n, section) => n + matches[section.key].length, 0);

  function filter(text: string, category: LibraryKind | null, episodeId = "") {
    if (!filtering && (text.trim() || category)) previousScroll.current = scroll.current?.scrollTop ?? 0;
    setQuery(text);
    setKind(episodeId ? "location" : category);
    setEpisode(episodeId);
    setCursor(-1);
    setHiddenMatches([]);
  }

  function expand(section: LibraryKind, open: boolean) {
    const update = filtering ? setHiddenMatches : setCollapsed;
    update(old => open ? old.filter(k => k !== section) : [...new Set([...old, section])]);
    setCursor(-1);
  }

  useImperativeHandle(control, () => ({
    startCreate(type) {
      filter("", null);
      setCollapsed(old => old.filter(k => k !== type));
      setEdit({ kind: type });
    },
    search(text, category) {
      filter(text, category);
      return matchLibrary(structure, text, category);
    },
    expand,
    state: () => ({ query, kind, collapsed: closed, count: total }),
  }));

  useEffect(() => {
    const focusSearch = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k" || e.isComposing) return;
      if ((e.target as Element)?.closest?.(".terminal-body")) return;
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  useLayoutEffect(() => {
    if (!scroll.current) return;
    if (filtering) scroll.current.scrollTop = 0;
    else if (previousScroll.current !== null) {
      scroll.current.scrollTop = previousScroll.current;
      previousScroll.current = null;
    }
  }, [filtering, query, kind, episode]);

  // A change to the filter, tags or folder list keeps a matching selection.
  // Explicit navigation outside the result set wins over the previous filter.
  const previousNav = useRef(nav);
  useLayoutEffect(() => {
    const moved = previousNav.current !== nav;
    previousNav.current = nav;
    const empty = nav.kind === "collection" && nav.filtered;
    if (!episode) {
      if (empty) {
        const name = structure.locations[0];
        navigate(name ? { kind: "location", name } : { kind: "collection", collection: "location" });
      }
      return;
    }
    if (!inLocations || tags.error || (episode !== UNTAGGED && !structure.episodes.some(ep => ep.id === episode))) {
      filter("", null);
      return;
    }
    if (!tags.data || (nav.kind === "location" && matches.locations.includes(nav.name))) return;
    if (moved && !empty) {
      filter("", null);
      return;
    }
    const name = matches.locations[0];
    if (name) navigate({ kind: "location", name });
    else if (!empty) navigate({ kind: "collection", collection: "location", filtered: true });
  }, [nav, inLocations, structure, episode, matches, tags.data, tags.error, navigate]);

  // Explicit navigation (including CLI go) should never be hidden by a previous filter.
  useLayoutEffect(() => {
    if (nav.kind === "collection" && nav.filtered) return;
    const section = librarySections.find(s => s.kind === nav.kind);
    if (!section || !("name" in nav)) {
      if (filtering) filter("", null);
      return;
    }
    if (filtering && !matches[section.key].includes(nav.name)) filter("", null);
    setCollapsed(old => old.includes(section.kind) ? old.filter(k => k !== section.kind) : old);
    setHiddenMatches(old => old.includes(section.kind) ? old.filter(k => k !== section.kind) : old);
  }, [nav]);

  useLayoutEffect(() => {
    if (!("name" in nav)) return;
    // Wait for a previously collapsed or filtered-out selection to be revealed.
    const frame = requestAnimationFrame(() => {
      scroll.current?.querySelector(".library-section [aria-current=page]")?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [nav]);

  const rows = filtering ? librarySections : directories.filter(item => item.kind === section);
  const options = rows.flatMap(section => closed.includes(section.kind)
    ? [] : matches[section.key].map(name => ({ kind: section.kind, name })));

  const keyboard = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (filtering || query) filter("", null);
      else search.current?.blur();
      return;
    }
    if (!options.length || !filtering) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCursor((cursor < 0 ? (step === 1 ? 0 : options.length - 1) : cursor + step + options.length) % options.length);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      navigate(options[cursor] ?? options[0]);
      setCursor(-1);
    }
  };

  useLayoutEffect(() => {
    if (cursor >= 0) scroll.current?.querySelector(".is-cursor")?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const field = (target: Edit, names: string[]) => (
    <NameField edit={target} names={names} done={name => {
      setEdit(null);
      if (!name) return;
      if (target.oldName) rename(target.kind, target.oldName, name);
      else create(target.kind, name);
    }} />
  );
  const showType = (category: LibraryKind | null) => {
    filter(query, category, category === "location" ? episode : "");
    search.current?.focus();
  };

  const current = options[cursor];
  return (
    <>
      <div className="library-bar">
        <div className="library-input">
          <Search size={14} aria-hidden />
          <input type="search" ref={search} value={query} placeholder="Search library"
            aria-label="Search library" aria-keyshortcuts="Meta+K Control+K"
            aria-controls="library-results" aria-activedescendant={current ? "library-cursor" : undefined}
            title="Find library entries by name" autoComplete="off" spellCheck={false}
            onChange={e => filter(e.target.value, kind, episode)} onKeyDown={keyboard} />
          {query || kind ? (
            <button type="button" title="Clear library search" onClick={() => {
              filter("", null);
              search.current?.focus();
            }}><X size={14} /></button>
          ) : <kbd>{shortcut}</kbd>}
        </div>
        <label className={"library-scope" + (kind ? " is-selected" : "")} title="Filter library by type">
          <ListFilter size={16} aria-hidden />
          <select aria-label="Library type" value={kind ?? ""}
            onChange={e => showType(directories.find(s => s.kind === e.target.value)?.kind ?? null)}>
            <option value="">All types</option>
            {directories.map(s => <option key={s.key} value={s.kind}>{s.title}</option>)}
            {kind === "prop" && <option value="prop" hidden>CLI filter</option>}
          </select>
        </label>
      </div>

      {inLocations && <LocationEpisodes tags={tags} name={nav.kind === "location" ? nav.name : undefined}
        episodes={structure.episodes} filter={episode} change={id => filter(query, null, id)} />}

      <nav className="sb-scroll" ref={scroll} onKeyDown={e => {
        if (filtering && !edit && e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          filter("", null);
          search.current?.focus();
        }
      }}>
        <div hidden={filtering}>{episodes}</div>
        <div id="library-results">
          {filtering && <div className="library-summary" role="status">
            <span>{librarySections.find(s => s.kind === kind)?.title ?? "All types"}</span>
            <span>{total} {total === 1 ? "result" : "results"}</span>
          </div>}
          {filtering && !total && <div className="library-empty">
            <span>{episode ? "No matching locations" : "No matching names"}</span>
            <button className="sb-add-btn" onClick={() => { filter("", null); search.current?.focus(); }}>Clear filters</button>
          </div>}
          {rows.map(({ kind: type, key, title }) => {
            const Icon = icons[type];
            const open = !closed.includes(type);
            const names = matches[key];
            if (filtering && !names.length && (type !== kind || type === "prop")) return null;
            return (
              <section className="sb-group library-section" key={key} aria-label={type === "prop" ? undefined : title}>
                {type !== "prop" && <div className="sb-section-head">
                  <button type="button" className="library-toggle" aria-expanded={open}
                    aria-label={title} onClick={() => expand(type, !open)}>
                    <ChevronRight className="tree-chevron" size={13} aria-hidden />
                    {title} <span>{names.length}</span>
                  </button>
                  <button type="button" className="sb-add-btn" title={"New " + type} onClick={() => {
                    expand(type, true);
                    setEdit({ kind: type });
                  }}><Plus size={14} /></button>
                </div>}
                {open && <>
                  {edit?.kind === type && !edit.oldName && field(edit, structure[key])}
                  <LibraryRows names={names} selected={nav.kind === type ? nav.name : undefined}
                    pointed={current?.kind === type ? current.name : undefined}
                    editing={edit?.kind === type ? edit.oldName : undefined}>
                    {name => {
                      if (edit?.kind === type && edit.oldName === name)
                        return <div key={name}>{field(edit, structure[key])}</div>;
                      const active = nav.kind === type && nav.name === name;
                      const pointed = current?.kind === type && current.name === name;
                      const info = counts.get(type + "/" + name);
                      const startRename = () => setEdit({ kind: type, oldName: name });
                      return (
                        <div key={name} className="sb-item-row">
                          <button type="button" id={pointed ? "library-cursor" : undefined}
                            className={`sb-item${active ? " is-active" : ""}${pointed ? " is-cursor" : ""}`}
                            aria-current={active ? "page" : undefined} title={name} aria-label={name}
                            onClick={() => { setCursor(-1); navigate({ kind: type, name }); }}
                            aria-keyshortcuts="F2" onDoubleClick={startRename}
                            onKeyDown={e => { if (e.key === "F2") { e.preventDefault(); startRename(); } }}>
                            <Icon size={14} className="sb-item-icon" />
                            <span className="sb-item-label">{name}</span>
                            <span className="sb-count">{info?.total ?? 0}{info?.voices ? ` · ${info.voices}v` : ""}</span>
                          </button>
                          <button type="button" className="sb-rename-btn" title={"Rename " + type}
                            aria-label={"Rename " + type + " " + name} onClick={startRename}><Pencil size={11} /></button>
                          <TrashButton className="sb-rename-btn" label={type + " " + name}
                            item={{ kind: type, name }} onTrash={onTrash} />
                        </div>
                      );
                    }}
                  </LibraryRows>
                  {!names.length && !filtering && edit?.kind !== type && <div className="sb-empty-hint">None yet</div>}
                </>}
              </section>
            );
          })}
        </div>
        {children && <div hidden={filtering}>
          <div className="sb-divider" />
          {children}
        </div>}
      </nav>
    </>
  );
}
