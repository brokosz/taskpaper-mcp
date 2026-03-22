#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import fs from "fs/promises";
import path from "path";
import {
  parse,
  serialize,
  findProject,
  findAllProjects,
  findItems,
  hasTag,
  addTagToText,
  removeTagFromText,
  Item,
} from "./parser.js";

// --- File resolution ---

const TASKPAPER_DIR = process.env.TASKPAPER_DIR || process.env.HOME || ".";

async function resolveFile(file?: string): Promise<string> {
  if (file) {
    const abs = path.isAbsolute(file) ? file : path.join(TASKPAPER_DIR, file);
    if (!abs.endsWith(".taskpaper")) return abs + ".taskpaper";
    return abs;
  }
  // Default: find first .taskpaper file in dir
  const entries = await fs.readdir(TASKPAPER_DIR);
  const tp = entries.find((e) => e.endsWith(".taskpaper"));
  if (!tp) throw new Error(`No .taskpaper files found in ${TASKPAPER_DIR}`);
  return path.join(TASKPAPER_DIR, tp);
}

async function readOutline(file?: string) {
  const fp = await resolveFile(file);
  const text = await fs.readFile(fp, "utf-8");
  return { items: parse(text), filePath: fp, raw: text };
}

async function writeOutline(fp: string, items: Item[]) {
  await fs.writeFile(fp, serialize(items) + "\n", "utf-8");
}

async function listFiles(): Promise<string[]> {
  const entries = await fs.readdir(TASKPAPER_DIR);
  return entries.filter((e) => e.endsWith(".taskpaper"));
}

function itemSummary(item: Item, projectCtx?: string) {
  return {
    type: item.type,
    text: item.text,
    tags: item.tags,
    ...(projectCtx && { project: projectCtx }),
    done: hasTag(item, "done"),
  };
}

// --- Tool definitions ---

const TOOLS = [
  {
    name: "list_files",
    description: "List all .taskpaper files in the configured directory",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "list_projects",
    description: "List all projects in a TaskPaper file",
    inputSchema: {
      type: "object" as const,
      properties: { file: { type: "string", description: "Filename (optional, uses first found)" } },
    },
  },
  {
    name: "list_tasks",
    description: "List tasks, optionally filtered by project, tag, or done status",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        project: { type: "string", description: "Filter to tasks under this project" },
        tag: { type: "string", description: "Filter to tasks with this tag" },
        done: { type: "boolean", description: "Filter by done status" },
      },
    },
  },
  {
    name: "search",
    description: "Search items by text content or tag",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        query: { type: "string", description: "Text to search for" },
        tag: { type: "string", description: "Tag name to filter by" },
        type: { type: "string", enum: ["project", "task", "note"], description: "Item type filter" },
      },
    },
  },
  {
    name: "read_file",
    description: "Return the full parsed outline of a TaskPaper file as structured data",
    inputSchema: {
      type: "object" as const,
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "add_task",
    description: "Add a task to a project. Tags can be inline in the text (e.g. '@due(2026-04-01)') or specified separately.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        project: { type: "string", description: "Project to add task under" },
        text: { type: "string", description: "Task text (without leading dash)" },
        note: { type: "string", description: "Note text to add under the task" },
        tags: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, value: { type: "string" } },
            required: ["name"],
          },
          description: "Tags to apply",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "add_tasks",
    description: "Batch add multiple tasks in one operation. Each task can have its own project, tags, and note.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              text: { type: "string", description: "Task text (without leading dash)" },
              project: { type: "string", description: "Project to add task under" },
              note: { type: "string", description: "Note text to add under the task" },
              tags: {
                type: "array",
                items: {
                  type: "object",
                  properties: { name: { type: "string" }, value: { type: "string" } },
                  required: ["name"],
                },
              },
            },
            required: ["text"],
          },
          description: "Array of tasks to add",
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "add_project",
    description: "Add a new project to the file",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        name: { type: "string", description: "Project name (without trailing colon)" },
      },
      required: ["name"],
    },
  },
  {
    name: "add_projects",
    description: "Batch add multiple projects in one operation.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        names: {
          type: "array",
          items: { type: "string" },
          description: "Array of project names (without trailing colons)",
        },
      },
      required: ["names"],
    },
  },
  {
    name: "complete_task",
    description: "Mark a task as @done (or remove @done to uncomplete). Matches by text substring.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Text substring to match the task" },
        uncomplete: { type: "boolean", description: "Remove @done instead of adding it" },
      },
      required: ["text"],
    },
  },
  {
    name: "archive_done",
    description: "Move all @done items to the Archive project",
    inputSchema: {
      type: "object" as const,
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "add_tag",
    description: "Add a tag to items matching a text substring",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Text substring to match" },
        tag: { type: "string", description: "Tag name" },
        value: { type: "string", description: "Tag value (optional)" },
      },
      required: ["text", "tag"],
    },
  },
  {
    name: "add_tags",
    description: "Batch add tags to multiple items in one operation. Each entry specifies a text match, tag name, and optional value.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              text: { type: "string", description: "Text substring to match" },
              tag: { type: "string", description: "Tag name" },
              value: { type: "string", description: "Tag value (optional)" },
            },
            required: ["text", "tag"],
          },
          description: "Array of tag operations",
        },
      },
      required: ["entries"],
    },
  },
  {
    name: "remove_tag",
    description: "Remove a tag from items matching a text substring",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Text substring to match" },
        tag: { type: "string", description: "Tag name to remove" },
      },
      required: ["text", "tag"],
    },
  },
  {
    name: "move_task",
    description: "Move a task (matched by text) to a different project",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Text substring to match the task" },
        to_project: { type: "string", description: "Destination project name" },
      },
      required: ["text", "to_project"],
    },
  },
  {
    name: "add_note",
    description: "Add a note (plain text line) under a project or task. Notes are non-actionable text without a leading dash.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Note text" },
        project: { type: "string", description: "Project to add note under" },
        task: { type: "string", description: "Task text substring to add note under (takes precedence over project)" },
      },
      required: ["text"],
    },
  },
  {
    name: "list_tags",
    description: "List all unique tags used across the file with occurrence counts",
    inputSchema: {
      type: "object" as const,
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "modify_tag",
    description: "Change a tag's value on items matching a text substring. Use to update existing tag values.",
    inputSchema: {
      type: "object" as const,
      properties: {
        file: { type: "string" },
        text: { type: "string", description: "Text substring to match" },
        tag: { type: "string", description: "Tag name to modify" },
        value: { type: "string", description: "New tag value" },
      },
      required: ["text", "tag", "value"],
    },
  },
];

// --- Tool handlers ---

function removeItem(items: Item[], predicate: (i: Item) => boolean): Item[] {
  const removed: Item[] = [];
  for (let idx = items.length - 1; idx >= 0; idx--) {
    if (predicate(items[idx])) {
      removed.push(...items.splice(idx, 1));
    } else {
      removed.push(...removeItem(items[idx].children, predicate));
    }
  }
  return removed;
}

function findParentProject(items: Item[], target: Item): string | undefined {
  for (const item of items) {
    if (item.type === "project") {
      const found = findItems(item.children, (i) => i === target);
      if (found.length > 0) return item.text;
    }
    const sub = findParentProject(item.children, target);
    if (sub) return sub;
  }
  return undefined;
}

async function handleTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case "list_files": {
      const files = await listFiles();
      return JSON.stringify(files, null, 2);
    }

    case "list_projects": {
      const { items } = await readOutline(args.file as string | undefined);
      const projects = findAllProjects(items).map((p) => ({
        name: p.text,
        taskCount: findItems(p.children, (i) => i.type === "task").length,
        doneCount: findItems(p.children, (i) => i.type === "task" && hasTag(i, "done")).length,
      }));
      return JSON.stringify(projects, null, 2);
    }

    case "list_tasks": {
      const { items } = await readOutline(args.file as string | undefined);
      let source = items;
      let projectCtx: string | undefined;

      if (args.project) {
        const proj = findProject(items, args.project as string);
        if (!proj) return `Project "${args.project}" not found`;
        source = proj.children;
        projectCtx = proj.text;
      }

      let tasks = findItems(source, (i) => i.type === "task");

      if (args.tag) tasks = tasks.filter((t) => hasTag(t, args.tag as string));
      if (args.done !== undefined) tasks = tasks.filter((t) => hasTag(t, "done") === args.done);

      return JSON.stringify(tasks.map((t) => itemSummary(t, projectCtx || findParentProject(items, t))), null, 2);
    }

    case "search": {
      const { items } = await readOutline(args.file as string | undefined);
      const query = (args.query as string || "").toLowerCase();
      const tag = args.tag as string | undefined;
      const type = args.type as string | undefined;

      const results = findItems(items, (i) => {
        if (type && i.type !== type) return false;
        if (tag && !hasTag(i, tag)) return false;
        if (query && !i.text.toLowerCase().includes(query)) return false;
        return !!(query || tag || type);
      });

      return JSON.stringify(results.map((r) => itemSummary(r, findParentProject(items, r))), null, 2);
    }

    case "read_file": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      return JSON.stringify({ file: filePath, outline: items }, null, 2);
    }

    case "add_task": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      let taskText = args.text as string;
      const tags = (args.tags as Array<{ name: string; value?: string }>) || [];
      for (const t of tags) taskText = addTagToText(taskText, t.name, t.value);

      const newTask: Item = {
        type: "task",
        text: taskText,
        tags: [],
        indent: 0,
        children: [],
        line: -1,
      };
      // Re-parse tags from the final text
      const TAG_RE = /\s@(\w+)(?:\(([^)]*)\))?/g;
      for (const m of taskText.matchAll(TAG_RE)) {
        newTask.tags.push({ name: m[1], ...(m[2] !== undefined && { value: m[2] }) });
      }

      if (args.project) {
        let proj = findProject(items, args.project as string);
        if (!proj) {
          proj = { type: "project", text: args.project as string, tags: [], indent: 0, children: [], line: -1 };
          items.push(proj);
        }
        newTask.indent = proj.indent + 1;
        proj.children.push(newTask);
      } else {
        items.push(newTask);
      }

      if (args.note) {
        newTask.children.push({ type: "note", text: args.note as string, tags: [], indent: newTask.indent + 1, children: [], line: -1 });
      }

      await writeOutline(filePath, items);
      return `Added task: ${taskText}${args.project ? ` under ${args.project}` : ""}`;
    }

    case "add_tasks": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const tasks = args.tasks as Array<{text: string; project?: string; tags?: Array<{name: string; value?: string}>; note?: string}>;

      for (const t of tasks) {
        let taskText = t.text;
        for (const tag of (t.tags || [])) taskText = addTagToText(taskText, tag.name, tag.value);

        const newTask: Item = { type: "task", text: taskText, tags: [], indent: 0, children: [], line: -1 };
        const TAG_RE = /\s@(\w+)(?:\(([^)]*)\))?/g;
        for (const m of taskText.matchAll(TAG_RE)) {
          newTask.tags.push({ name: m[1], ...(m[2] !== undefined && { value: m[2] }) });
        }

        if (t.project) {
          let proj = findProject(items, t.project);
          if (!proj) {
            proj = { type: "project", text: t.project, tags: [], indent: 0, children: [], line: -1 };
            items.push(proj);
          }
          newTask.indent = proj.indent + 1;
          proj.children.push(newTask);
        } else {
          items.push(newTask);
        }

        if (t.note) {
          newTask.children.push({ type: "note", text: t.note, tags: [], indent: newTask.indent + 1, children: [], line: -1 });
        }
      }

      await writeOutline(filePath, items);
      return `Added ${tasks.length} task(s)`;
    }

    case "add_project": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const projName = args.name as string;
      if (findProject(items, projName)) return `Project "${projName}" already exists`;

      items.push({ type: "project", text: projName, tags: [], indent: 0, children: [], line: -1 });
      await writeOutline(filePath, items);
      return `Added project: ${projName}`;
    }

    case "add_projects": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const names = args.names as string[];
      const added: string[] = [];
      for (const name of names) {
        if (!findProject(items, name)) {
          items.push({ type: "project", text: name, tags: [], indent: 0, children: [], line: -1 });
          added.push(name);
        }
      }
      if (added.length === 0) return "All projects already exist";
      await writeOutline(filePath, items);
      return `Added ${added.length} project(s): ${added.join(", ")}`;
    }

    case "complete_task": {
      const { items, filePath, raw } = await readOutline(args.file as string | undefined);
      const searchText = (args.text as string).toLowerCase();
      const uncomplete = args.uncomplete as boolean;

      const lines = raw.split("\n");
      let matched = 0;

      const tasks = findItems(items, (i) => i.type === "task" && i.text.toLowerCase().includes(searchText));
      if (tasks.length === 0) return `No task matching "${args.text}" found`;

      for (const task of tasks) {
        if (task.line >= 0 && task.line < lines.length) {
          if (uncomplete) {
            lines[task.line] = removeTagFromText(lines[task.line], "done");
          } else if (!hasTag(task, "done")) {
            const today = new Date().toISOString().slice(0, 10);
            lines[task.line] = addTagToText(lines[task.line], "done", today);
          }
          matched++;
        }
      }

      await fs.writeFile(filePath, lines.join("\n"), "utf-8");
      return `${uncomplete ? "Uncompleted" : "Completed"} ${matched} task(s) matching "${args.text}"`;
    }

    case "archive_done": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const doneItems = removeItem(items, (i) => hasTag(i, "done"));
      if (doneItems.length === 0) return "No @done items to archive";

      let archive = findProject(items, "Archive");
      if (!archive) {
        archive = { type: "project", text: "Archive", tags: [], indent: 0, children: [], line: -1 };
        items.push(archive);
      }
      archive.children.push(...doneItems);

      await writeOutline(filePath, items);
      return `Archived ${doneItems.length} item(s)`;
    }

    case "add_tag": {
      const { items: _items, filePath, raw } = await readOutline(args.file as string | undefined);
      const searchText = (args.text as string).toLowerCase();
      const tag = args.tag as string;
      const value = args.value as string | undefined;
      const items = parse(raw);

      const matches = findItems(items, (i) => i.text.toLowerCase().includes(searchText));
      if (matches.length === 0) return `No items matching "${args.text}" found`;

      const lines = raw.split("\n");
      for (const item of matches) {
        if (item.line >= 0) {
          lines[item.line] = addTagToText(lines[item.line], tag, value);
        }
      }

      await fs.writeFile(filePath, lines.join("\n"), "utf-8");
      return `Added @${tag}${value !== undefined ? `(${value})` : ""} to ${matches.length} item(s)`;
    }

    case "add_tags": {
      const { filePath, raw } = await readOutline(args.file as string | undefined);
      const entries = args.entries as Array<{text: string; tag: string; value?: string}>;
      const items = parse(raw);
      const lines = raw.split("\n");
      let total = 0;

      for (const entry of entries) {
        const searchText = entry.text.toLowerCase();
        const matches = findItems(items, (i) => i.text.toLowerCase().includes(searchText));
        for (const item of matches) {
          if (item.line >= 0) {
            lines[item.line] = addTagToText(lines[item.line], entry.tag, entry.value);
            total++;
          }
        }
      }

      if (total === 0) return "No matching items found";
      await fs.writeFile(filePath, lines.join("\n"), "utf-8");
      return `Added tags to ${total} item(s)`;
    }

    case "remove_tag": {
      const { filePath, raw } = await readOutline(args.file as string | undefined);
      const searchText = (args.text as string).toLowerCase();
      const tag = args.tag as string;
      const items = parse(raw);

      const matches = findItems(items, (i) => i.text.toLowerCase().includes(searchText) && hasTag(i, tag));
      if (matches.length === 0) return `No items matching "${args.text}" with @${tag} found`;

      const lines = raw.split("\n");
      for (const item of matches) {
        if (item.line >= 0) {
          lines[item.line] = removeTagFromText(lines[item.line], tag);
        }
      }

      await fs.writeFile(filePath, lines.join("\n"), "utf-8");
      return `Removed @${tag} from ${matches.length} item(s)`;
    }

    case "move_task": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const searchText = (args.text as string).toLowerCase();
      const destName = args.to_project as string;

      const removed = removeItem(items, (i) => i.type === "task" && i.text.toLowerCase().includes(searchText));
      if (removed.length === 0) return `No task matching "${args.text}" found`;

      let dest = findProject(items, destName);
      if (!dest) {
        dest = { type: "project", text: destName, tags: [], indent: 0, children: [], line: -1 };
        items.push(dest);
      }
      dest.children.push(...removed);

      await writeOutline(filePath, items);
      return `Moved ${removed.length} task(s) to ${destName}`;
    }

    case "add_note": {
      const { items, filePath } = await readOutline(args.file as string | undefined);
      const noteText = args.text as string;
      const newNote: Item = { type: "note", text: noteText, tags: [], indent: 0, children: [], line: -1 };

      if (args.task) {
        const tasks = findItems(items, (i) => i.type === "task" && i.text.toLowerCase().includes((args.task as string).toLowerCase()));
        if (tasks.length === 0) return `No task matching "${args.task}" found`;
        newNote.indent = tasks[0].indent + 1;
        tasks[0].children.push(newNote);
      } else if (args.project) {
        let proj = findProject(items, args.project as string);
        if (!proj) {
          proj = { type: "project", text: args.project as string, tags: [], indent: 0, children: [], line: -1 };
          items.push(proj);
        }
        newNote.indent = proj.indent + 1;
        proj.children.push(newNote);
      } else {
        items.push(newNote);
      }

      await writeOutline(filePath, items);
      const ctx = args.task ? `under task "${args.task}"` : args.project ? `under ${args.project}` : "at top level";
      return `Added note: ${noteText} ${ctx}`;
    }

    case "list_tags": {
      const { items } = await readOutline(args.file as string | undefined);
      const tagData = new Map<string, Set<string | undefined>>();
      for (const item of findItems(items, () => true)) {
        for (const tag of item.tags) {
          if (!tagData.has(tag.name)) tagData.set(tag.name, new Set());
          tagData.get(tag.name)!.add(tag.value);
        }
      }
      const sorted = [...tagData.entries()]
        .sort((a, b) => b[1].size - a[1].size)
        .map(([name, vals]) => {
          const values = [...vals].filter((v): v is string => v !== undefined).sort();
          return { name, count: vals.size, ...(values.length > 0 && { values }) };
        });
      return JSON.stringify(sorted, null, 2);
    }

    case "modify_tag": {
      const { filePath, raw } = await readOutline(args.file as string | undefined);
      const searchText = (args.text as string).toLowerCase();
      const tag = args.tag as string;
      const value = args.value as string;
      const items = parse(raw);

      const matches = findItems(items, (i) => i.text.toLowerCase().includes(searchText) && hasTag(i, tag));
      if (matches.length === 0) return `No items matching "${args.text}" with @${tag} found`;

      const lines = raw.split("\n");
      for (const item of matches) {
        if (item.line >= 0) {
          lines[item.line] = addTagToText(removeTagFromText(lines[item.line], tag), tag, value);
        }
      }

      await fs.writeFile(filePath, lines.join("\n"), "utf-8");
      return `Updated @${tag}(${value}) on ${matches.length} item(s)`;
    }

    default:
      return `Unknown tool: ${name}`;
  }
}

// --- Server setup ---

const server = new Server(
  { name: "taskpaper-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const result = await handleTool(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>
    );
    return { content: [{ type: "text", text: result }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
