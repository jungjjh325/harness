import type { Issue } from "./errors.js";

export const AC_ID_RE = /\bAC-(\d{3,})\b/g;

export interface AcceptanceCriterion {
  id: string;
  title: string;
  line: number;
  given: string;
  when: string;
  then: string;
}

export interface Spec {
  title: string | null;
  acs: AcceptanceCriterion[];
  nonGoals: string[];
}

const NON_GOALS_RE = /^##\s+(범위\s*밖|non-?goals)/i;
const AC_SECTION_RE = /^##\s+(완료\s*조건|acceptance\s+criteria)/i;
const AC_HEADING_RE = /^###\s+(AC-\d{3,}):\s*(.+?)\s*$/;
const AC_LIKE_RE = /^###\s+AC\b/i;
const GWT_RE = /^-\s*(Given|When|Then)\s*:\s*(.*)$/i;

/** spec.md 파싱. `### AC-NNN:` 헤딩과 Given/When/Then 세 줄을 필수로 검사한다. */
export function parseSpec(text: string, file = "spec.md"): { spec: Spec; issues: Issue[] } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const issues: Issue[] = [];
  const err = (line: number, message: string) =>
    issues.push({ severity: "error", file, line, message });

  let title: string | null = null;
  const acs: AcceptanceCriterion[] = [];
  const nonGoals: string[] = [];
  let section: "none" | "nongoals" | "acs" | "other" = "none";
  let hasNonGoals = false;
  let hasAcSection = false;
  let cur: (AcceptanceCriterion & { seen: Set<string> }) | null = null;

  const closeAc = () => {
    if (!cur) return;
    for (const k of ["Given", "When", "Then"]) {
      if (!cur.seen.has(k.toLowerCase())) err(cur.line, `${cur.id}: '- ${k}:' 줄이 없습니다`);
    }
    const { seen: _seen, ...ac } = cur;
    void _seen;
    acs.push(ac);
    cur = null;
  };

  lines.forEach((raw, idx) => {
    const n = idx + 1;
    const line = raw.trimEnd();
    if (/^#\s+/.test(line) && !/^##/.test(line)) {
      if (title === null) title = line.replace(/^#\s+/, "").trim();
      return;
    }
    if (/^##\s+/.test(line) && !/^###/.test(line)) {
      closeAc();
      if (NON_GOALS_RE.test(line)) {
        section = "nongoals";
        hasNonGoals = true;
      } else if (AC_SECTION_RE.test(line)) {
        section = "acs";
        hasAcSection = true;
      } else section = "other";
      return;
    }
    if (section === "nongoals") {
      const m = /^\s*-\s+(.+)$/.exec(line);
      if (m) nonGoals.push(m[1].trim());
      return;
    }
    if (section !== "acs") return;

    if (/^###\s+/.test(line)) {
      closeAc();
      const m = AC_HEADING_RE.exec(line);
      if (m) {
        if (acs.some((a) => a.id === m[1])) err(n, `AC ID 중복: ${m[1]}`);
        cur = { id: m[1], title: m[2], line: n, given: "", when: "", then: "", seen: new Set() };
      } else if (AC_LIKE_RE.test(line)) {
        err(n, `AC 헤딩 형식 오류. '### AC-001: <제목>' 형식이어야 합니다: "${line}"`);
      }
      return;
    }
    const g = GWT_RE.exec(line.trim());
    if (g && cur) {
      const key = g[1].toLowerCase() as "given" | "when" | "then";
      if (cur.seen.has(key)) err(n, `${cur.id}: '${g[1]}' 줄이 중복됩니다`);
      if (!g[2].trim()) err(n, `${cur.id}: '${g[1]}' 내용이 비어 있습니다`);
      const order = ["given", "when", "then"];
      const expectedBefore = order.slice(0, order.indexOf(key));
      if (expectedBefore.some((k) => !cur!.seen.has(k))) {
        err(n, `${cur.id}: Given → When → Then 순서여야 합니다`);
      }
      cur.seen.add(key);
      cur[key] = g[2].trim();
    }
  });
  closeAc();

  if (title === null) err(1, "'# <피처 제목>' 헤딩이 없습니다");
  if (!hasNonGoals) err(1, "'## 범위 밖 (Non-goals)' 섹션이 없습니다");
  else if (nonGoals.length === 0) err(1, "범위 밖(Non-goals) 항목이 하나도 없습니다");
  if (!hasAcSection) err(1, "'## 완료 조건' 섹션이 없습니다");
  else if (acs.length === 0) err(1, "완료 조건(AC)이 하나도 없습니다");

  return { spec: { title, acs, nonGoals }, issues };
}

/** 텍스트에서 AC ID를 모두 추출(중복 제거, 등장 순서). Python 식별자 `ac_001`도 인식. */
export function extractAcIds(text: string, opts: { identifiers?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(AC_ID_RE)) out.push(`AC-${m[1]}`);
  if (opts.identifiers) {
    for (const m of text.matchAll(/(?:^|_)ac_?(\d{3,})(?=_|$)/gi)) out.push(`AC-${m[1]}`);
  }
  return [...new Set(out)];
}
