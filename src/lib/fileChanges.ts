import type { FilePlace } from '../types';

/** One file the agent changed in a turn, with every change it made to it (owner 12-13: "it is not seen when she
 *  creates or edits files" - and "where exactly, in which branch; without git - which file and where"). */
export interface FileChange {
  key: string;
  place: FilePlace;
  added: number;
  removed: number;
  created: boolean;
  diffs: string[];
  failed: boolean;
}

export interface StepLike {
  kind: string;
  tool?: string;
  ok?: boolean;
  diff?: string;
  place?: FilePlace;
  places?: FilePlace[];
  args?: Record<string, unknown>;
}

/** What a step does, by its tool: the step headline counts these, not "37 actions" */
export function stepKind(tool?: string): 'change' | 'read' | 'command' | 'other' {
  const t = (tool || '').toLowerCase();
  if (/write|edit|append|create_file|patch/.test(t)) return 'change';
  if (/read|grep|glob|list|search|find|outline|orient|profile|symbol/.test(t)) return 'read';
  if (/bash|shell|exec|terminal|command/.test(t)) return 'command';
  return 'other';
}

/** A unified diff split per file, with its counted lines */
function splitDiff(diff: string): Array<{ text: string; added: number; removed: number; created: boolean }> {
  const blocks: string[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- a/') || blocks.length === 0) blocks.push(line);
    else blocks[blocks.length - 1] += `\n${line}`;
  }
  return blocks
    .filter((b) => b.trim())
    .map((text) => {
      let added = 0;
      let removed = 0;
      for (const l of text.split('\n')) {
        if (l.startsWith('+++') || l.startsWith('---')) continue;
        if (l.startsWith('+')) added += 1;
        else if (l.startsWith('-')) removed += 1;
      }
      return { text, added, removed, created: /\n@@ -1,0 /.test(text) };
    });
}

function argPath(args?: Record<string, unknown>): string {
  for (const k of ['path', 'file_path', 'filepath', 'filename', 'file', 'target_file']) {
    const v = args?.[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

/** The files a turn's steps changed, in the order first touched; one row per file, its changes summed */
export function fileChangesOf(steps: StepLike[]): FileChange[] {
  const byKey = new Map<string, FileChange>();
  for (const s of steps) {
    if (s.kind !== 'tool' || stepKind(s.tool) !== 'change') continue;
    if (s.ok === undefined) continue; // still running
    const places = s.places?.length ? s.places : s.place ? [s.place] : [];
    const parts = s.diff ? splitDiff(s.diff) : [];
    const n = Math.max(places.length, parts.length, 1);
    for (let i = 0; i < n; i += 1) {
      const place = places[i] || places[0] || { path: argPath(s.args) };
      if (!place.path) continue;
      const key = place.path;
      const part = parts[i];
      const cur = byKey.get(key) || { key, place, added: 0, removed: 0, created: false, diffs: [], failed: false };
      if (s.ok === false) {
        cur.failed = cur.diffs.length === 0;
      } else if (part) {
        cur.added += part.added;
        cur.removed += part.removed;
        cur.created = cur.created || (cur.diffs.length === 0 && part.created);
        cur.diffs.push(part.text);
        cur.failed = false;
      }
      cur.place = place;
      byKey.set(key, cur);
    }
  }
  return [...byKey.values()];
}
