import { useState, type ChangeEvent } from "react";
import type { LibraryKind } from "../types";

const fields = {
  character: ["Identity", "Appearance", "Personality"],
  location: ["Description", "Atmosphere", "Lighting"],
  prop: ["Description", "Appearance", "Purpose"],
};

// Recognize existing project headings. Never translate or rewrite them on disk.
const aliases = new Map(Object.entries({
  身份: "Identity", 形象: "Appearance", 性格: "Personality",
  描述: "Description", 氛围: "Atmosphere", 光影: "Lighting", 用途: "Purpose",
  参考图: "References",
}));

type Field = { label: string; before: string; value: string; after: string };

// Preserve the original title, heading spelling, order, extra sections and
// whitespace. Unstructured Markdown stays in the plain note editor.
export function profileFields(text: string, kind: LibraryKind) {
  const headings = Array.from(text.matchAll(/^##[ \t]+(.+?)[ \t]*\r?$/gm));
  const header = text.slice(0, headings[0]?.index ?? text.length);
  if (/^\s*(?:```|~~~)/m.test(text) || !/^\s*(?:# [^\r\n]*)?\s*$/.test(header)) return null;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const sections: Field[] = [];
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];
    const label = aliases.get(heading[1]) ?? heading[1];
    const start = heading.index!;
    const end = headings[i + 1]?.index ?? text.length;
    const block = text.slice(start, end);
    const firstLine = block.indexOf("\n");
    const body = firstLine < 0 ? "" : block.slice(firstLine + 1);
    const value = body.replace(/^(?:\r?\n)+/, "").replace(/(?:\r?\n)+$/, "");
    const offset = value ? block.indexOf(value, firstLine + 1) : block.length;
    sections.push({ label, before: block.slice(0, offset), value, after: block.slice(offset + value.length) });
  }
  const missing = fields[kind].filter(label => !sections.some(field => field.label === label));
  // Missing sections are virtual until a field is edited.
  for (const label of missing) sections.push({ label, before: "", value: "", after: "" });
  return { text, header, newline, sections };
}

type Form = NonNullable<ReturnType<typeof profileFields>>;

export function ProfileFields({ form, onEdit }: {
  form: Form;
  onEdit: (text: string, event: ChangeEvent<HTMLTextAreaElement>) => void;
}) {
  const [local, setLocal] = useState(form);
  // Keep multiline edits stable while typing. Discard this projection whenever
  // a different document arrives from Memory, an external editor, or the CLI.
  const { text, header, newline, sections } = local.text === form.text ? local : form;
  function update(index: number, event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value;
    const edited = sections.map((field, i) => i !== index ? field : {
      ...field, value: value.replace(/\r?\n/g, newline),
    });
    let next = header;
    for (const [i, field] of edited.entries()) {
      if (i !== index && field.before) {
        next += field.before + field.value + field.after;
        continue;
      }
      if (!field.before && !field.value && text.trim()) continue;
      let before = field.before || "## " + field.label + newline + newline;
      if (!field.before && next && !next.endsWith(newline + newline)) {
        before = (next.endsWith(newline) ? newline : newline + newline) + before;
      }
      if (!before.endsWith("\n")) before += newline + newline;
      let after = field.after;
      if (field.value && !after) after = i < edited.length - 1 ? newline + newline : newline;
      edited[i] = { ...field, before, after };
      next += before + field.value + after;
    }
    setLocal({ text: next, header, newline, sections: edited });
    onEdit(next, event);
  }
  return (
    <div className="profile-fields">
      {sections.map(({ label, value }, index) => (
        <label className="profile-field" key={index}>
          {label}
          <textarea
            rows={Math.min(10, Math.max(3, value.split("\n").length + 1))}
            aria-label={label} data-history-field={index + "-" + label}
            placeholder="Add details…"
            value={value}
            onChange={event => update(index, event)}
          />
        </label>
      ))}
    </div>
  );
}
