import type { Issue } from "./errors.js";
import { normalizeRelative } from "./paths.js";

export interface Task {
  id: string;
  title: string;
  line: number;
  covers: string[];
  files: string[];
  doneWhen: string;
}

export interface TasksDoc {
  testFiles: string[];
  tasks: Task[];
}

const TASK_HEADING_RE = /^##\s+(T-\d{3,}):\s*(.+?)\s*$/;
const FIELD_RE = /^-\s*(covers|files|done_when)\s*:\s*(.*)$/;

/** tasks.md 파싱. 형식 오류는 줄 번호와 함께 보고한다. */
export function parseTasks(text: string, file = "tasks.md"): { doc: TasksDoc; issues: Issue[] } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const issues: Issue[] = [];
  const err = (line: number, message: string) =>
    issues.push({ severity: "error", file, line, message });
  const warn = (line: number, message: string) =>
    issues.push({ severity: "warning", file, line, message });

  const testFiles: string[] = [];
  const tasks: Task[] = [];
  let inTestFiles = false;
  let sawTestFiles = false;
  let cur: (Task & { seen: Set<string> }) | null = null;

  const close = () => {
    if (!cur) return;
    if (!cur.seen.has("covers")) err(cur.line, `${cur.id}: '- covers:' 줄이 없습니다`);
    else if (cur.covers.length === 0)
      err(cur.line, `${cur.id}: covers가 비어 있습니다(AC 하나 이상 필요)`);
    if (!cur.seen.has("files")) err(cur.line, `${cur.id}: '- files:' 줄이 없습니다`);
    if (!cur.seen.has("done_when")) err(cur.line, `${cur.id}: '- done_when:' 줄이 없습니다`);
    if (cur.files.length > 3) {
      warn(
        cur.line,
        `${cur.id}: 변경 파일이 ${cur.files.length}개입니다. 작업을 더 작게(1~3개) 나누세요`,
      );
    }
    const { seen: _s, ...t } = cur;
    void _s;
    tasks.push(t);
    cur = null;
  };

  lines.forEach((raw, idx) => {
    const n = idx + 1;
    const line = raw.trimEnd();
    if (/^test_files\s*:\s*$/.test(line)) {
      if (tasks.length || cur) err(n, "test_files:는 파일 맨 위(첫 작업 앞)에 있어야 합니다");
      inTestFiles = true;
      sawTestFiles = true;
      return;
    }
    if (inTestFiles) {
      const m = /^\s+-\s+(.+?)\s*$/.exec(line);
      if (m) {
        const p = normalizeRelative(m[1].replace(/^["']|["']$/g, ""));
        if (p === null) err(n, `test_files는 프로젝트 안의 상대경로여야 합니다: ${m[1]}`);
        else if (testFiles.includes(p)) err(n, `test_files 중복: ${p}`);
        else testFiles.push(p);
        return;
      }
      if (line.trim() === "") return;
      inTestFiles = false;
    }
    if (/^##\s+/.test(line) && !/^###/.test(line)) {
      close();
      const m = TASK_HEADING_RE.exec(line);
      if (!m) {
        err(n, `작업 헤딩 형식 오류. '## T-001: <제목>' 형식이어야 합니다: "${line}"`);
        return;
      }
      if (tasks.some((t) => t.id === m[1])) err(n, `작업 ID 중복: ${m[1]}`);
      cur = {
        id: m[1],
        title: m[2],
        line: n,
        covers: [],
        files: [],
        doneWhen: "",
        seen: new Set(),
      };
      return;
    }
    const f = FIELD_RE.exec(line.trim());
    if (f && cur) {
      const key = f[1];
      if (cur.seen.has(key)) err(n, `${cur.id}: '${key}' 줄이 중복됩니다`);
      cur.seen.add(key);
      const value = f[2].trim();
      if (key === "covers") {
        for (const part of value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (!/^AC-\d{3,}$/.test(part))
            err(n, `${cur.id}: covers 항목 형식 오류(AC-001 형식): "${part}"`);
          else if (!cur.covers.includes(part)) cur.covers.push(part);
        }
      } else if (key === "files") {
        for (const part of value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)) {
          const p = normalizeRelative(part);
          if (p === null) err(n, `${cur.id}: files는 프로젝트 안의 상대경로여야 합니다: ${part}`);
          else cur.files.push(p);
        }
        if (cur.files.length === 0 && value === "") err(n, `${cur.id}: files가 비어 있습니다`);
      } else {
        cur.doneWhen = value;
        if (!value) err(n, `${cur.id}: done_when이 비어 있습니다`);
      }
    }
  });
  close();

  if (!sawTestFiles) err(1, "파일 맨 위에 'test_files:' 목록이 없습니다");
  else if (testFiles.length === 0) err(1, "test_files 목록이 비어 있습니다");
  if (tasks.length === 0) err(1, "작업(## T-001: ...)이 하나도 없습니다");
  return { doc: { testFiles, tasks }, issues };
}
