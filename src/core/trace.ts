import type { Issue } from "./errors.js";
import type { AcceptanceCriterion } from "./spec.js";
import type { Task } from "./tasks.js";

/** 테스트 소스에서 찾은 테스트 선언 하나 */
export interface DeclaredTest {
  file: string;
  name: string;
  line: number;
  acIds: string[];
}

export interface TraceRow {
  acId: string;
  title: string;
  tasks: string[];
  tests: { file: string; name: string; line: number }[];
}

export interface TraceMatrix {
  rows: TraceRow[];
  issues: Issue[];
}

/**
 * AC↔작업↔테스트 추적 매트릭스.
 * - 작업에 연결되지 않은 AC, 존재하지 않는 AC를 가리키는 작업: 오류
 * - (requireTests) 테스트가 없는 AC: 오류 / AC ID가 없는 테스트: 경고 / 없는 AC를 가리키는 테스트: 오류
 */
export function buildTraceMatrix(input: {
  acs: AcceptanceCriterion[];
  tasks: Task[];
  tests?: DeclaredTest[];
  requireTests?: boolean;
}): TraceMatrix {
  const issues: Issue[] = [];
  const rows: TraceRow[] = input.acs.map((a) => ({
    acId: a.id,
    title: a.title,
    tasks: [],
    tests: [],
  }));
  const byId = new Map(rows.map((r) => [r.acId, r]));

  for (const t of input.tasks) {
    if (t.covers.length === 0) {
      issues.push({
        severity: "error",
        file: "tasks.md",
        line: t.line,
        message: `${t.id}: 어떤 AC에도 연결되지 않았습니다`,
      });
    }
    for (const ac of t.covers) {
      const row = byId.get(ac);
      if (!row) {
        issues.push({
          severity: "error",
          file: "tasks.md",
          line: t.line,
          message: `${t.id}: spec에 없는 ${ac}를 가리킵니다`,
        });
      } else row.tasks.push(t.id);
    }
  }
  for (const r of rows) {
    if (r.tasks.length === 0) {
      const ac = input.acs.find((a) => a.id === r.acId)!;
      issues.push({
        severity: "error",
        file: "spec.md",
        line: ac.line,
        message: `${r.acId}: 어떤 작업에도 연결되지 않았습니다`,
      });
    }
  }

  if (input.tests) {
    for (const t of input.tests) {
      if (t.acIds.length === 0) {
        issues.push({
          severity: "warning",
          file: t.file,
          line: t.line,
          message: `테스트에 AC ID가 없습니다: "${t.name}"`,
        });
      }
      for (const ac of t.acIds) {
        const row = byId.get(ac);
        if (!row) {
          issues.push({
            severity: "error",
            file: t.file,
            line: t.line,
            message: `spec에 없는 ${ac}를 가리키는 테스트: "${t.name}"`,
          });
        } else row.tests.push({ file: t.file, name: t.name, line: t.line });
      }
    }
  }
  if (input.requireTests) {
    for (const r of rows) {
      if (r.tests.length === 0) {
        const ac = input.acs.find((a) => a.id === r.acId)!;
        issues.push({
          severity: "error",
          file: "spec.md",
          line: ac.line,
          message: `${r.acId}: 테스트가 없습니다`,
        });
      }
    }
  }
  return { rows, issues: dedupe(issues) };
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.severity}|${i.file}|${i.line}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function renderTraceMarkdown(m: TraceMatrix): string {
  const out = ["| AC | 제목 | 작업 | 테스트 |", "|---|---|---|---|"];
  for (const r of m.rows) {
    const tests = r.tests.map((t) => `${t.file}:${t.line}`).join("<br>") || "**없음**";
    out.push(`| ${r.acId} | ${r.title} | ${r.tasks.join(", ") || "**없음**"} | ${tests} |`);
  }
  return out.join("\n");
}
