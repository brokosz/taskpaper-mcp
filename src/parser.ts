export interface Tag {
  name: string;
  value?: string;
}

export interface Item {
  type: "project" | "task" | "note";
  text: string;
  tags: Tag[];
  indent: number;
  children: Item[];
  line: number;
}

const TAG_RE = /\s@(\w+)(?:\(([^)]*)\))?/g;

function parseTags(text: string): Tag[] {
  const tags: Tag[] = [];
  for (const m of text.matchAll(TAG_RE)) {
    tags.push({ name: m[1], ...(m[2] !== undefined && { value: m[2] }) });
  }
  return tags;
}

function stripTags(text: string): string {
  return text.replace(TAG_RE, "").trim();
}

function classifyLine(content: string): "project" | "task" | "note" {
  const trimmed = content.trim();
  if (trimmed.endsWith(":") && !trimmed.startsWith("- ")) return "project";
  if (trimmed.startsWith("- ")) return "task";
  return "note";
}

export function parse(text: string): Item[] {
  const lines = text.split("\n");
  const root: Item[] = [];
  const stack: { indent: number; children: Item[] }[] = [
    { indent: -1, children: root },
  ];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === "") continue;

    const indent = raw.search(/\S/);
    const content = raw.trim();
    const type = classifyLine(content);

    let displayText = content;
    if (type === "task") displayText = content.slice(2);
    if (type === "project") displayText = content.slice(0, -1);

    const item: Item = {
      type,
      text: displayText,
      tags: parseTags(content),
      indent,
      children: [],
      line: i,
    };

    // Pop stack until we find a parent with less indent
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    stack[stack.length - 1].children.push(item);
    stack.push({ indent, children: item.children });
  }

  return root;
}

export function serialize(items: Item[], baseIndent = 0): string {
  const lines: string[] = [];
  for (const item of items) {
    const pad = "\t".repeat(baseIndent);
    let line: string;
    const tagStr = item.tags.length > 0
      ? " " + item.tags.map((t) => (t.value !== undefined ? `@${t.name}(${t.value})` : `@${t.name}`)).join(" ")
      : "";

    const cleanText = stripTags(
      item.type === "task" ? `- ${item.text}` : item.type === "project" ? `${item.text}:` : item.text
    );

    if (item.type === "task") line = `${pad}- ${stripTags(item.text)}${tagStr}`;
    else if (item.type === "project") line = `${pad}${stripTags(item.text)}:${tagStr}`;
    else line = `${pad}${stripTags(item.text)}${tagStr}`;

    lines.push(line);
    if (item.children.length > 0) {
      lines.push(serialize(item.children, baseIndent + 1));
    }
  }
  return lines.join("\n");
}

export function findProject(items: Item[], name: string): Item | undefined {
  for (const item of items) {
    if (item.type === "project" && item.text.toLowerCase() === name.toLowerCase()) return item;
    const found = findProject(item.children, name);
    if (found) return found;
  }
  return undefined;
}

export function findAllProjects(items: Item[]): Item[] {
  const result: Item[] = [];
  for (const item of items) {
    if (item.type === "project") result.push(item);
    result.push(...findAllProjects(item.children));
  }
  return result;
}

export function findItems(
  items: Item[],
  predicate: (item: Item) => boolean
): Item[] {
  const result: Item[] = [];
  for (const item of items) {
    if (predicate(item)) result.push(item);
    result.push(...findItems(item.children, predicate));
  }
  return result;
}

export function hasTag(item: Item, tagName: string): boolean {
  return item.tags.some((t) => t.name.toLowerCase() === tagName.toLowerCase());
}

export function getTagValue(item: Item, tagName: string): string | undefined {
  return item.tags.find((t) => t.name.toLowerCase() === tagName.toLowerCase())?.value;
}

export function addTagToText(text: string, tag: string, value?: string): string {
  const tagStr = value !== undefined ? ` @${tag}(${value})` : ` @${tag}`;
  return text.trimEnd() + tagStr;
}

export function removeTagFromText(text: string, tag: string): string {
  return text.replace(new RegExp(`\\s*@${tag}(?:\\([^)]*\\))?`, "g"), "");
}
