import type { Issue } from "./errors.js";
import { formatIssue } from "./errors.js";
import type { TraceMatrix } from "./trace.js";
import { renderTraceMarkdown } from "./trace.js";
import type { RunResult } from "./runners/types.js";
import type { ReviewFinding } from "./review.js";

export interface CommandCheck {
  name: "lint" | "typecheck" | "coverage";
  configured: boolean;
  ok: boolean;
  exitCode: number | null;
  logPath?: string;
  detail?: string;
}

export type VerifyOutcome = "done" | "needs_review" | "back_to_build" | "blocked";

export interface VerifyReport {
  featureId: string;
  at: string;
  outcome: VerifyOutcome;
  reasons: string[];
  lock: { ok: boolean; detail?: string };
  tests: Pick<RunResult, "status" | "errors" | "rawLogPath"> & {
    total: number;
    passed: number;
    failed: { name: string; file: string }[];
  };
  commands: CommandCheck[];
  coverage: { pct: number | null; threshold: number };
  trace: TraceMatrix | null;
  traceIssues: Issue[];
  review: { expectedRound: number; found: number | null; findings: ReviewFinding[] };
  reviewRounds: { used: number; max: number };
  /** 사람 전용 명령이 에이전트 환경에서 실행된 기록(state.json history) */
  approvalWarnings?: string[];
}

const OUTCOME_LABEL: Record<VerifyOutcome, string> = {
  done: "✅ 통과 (done)",
  needs_review: "⏳ 교차 리뷰 필요",
  back_to_build: "↩️ build로 되돌림",
  blocked: "⛔ 사용자 보고 대기 (blocked)",
};

/** report.md 조립. 결정적: 같은 입력이면 같은 출력. */
export function renderReport(r: VerifyReport): string {
  const L: string[] = [];
  L.push(`# 검증 보고서: ${r.featureId}`, "");
  L.push(`- 시각: ${r.at}`, `- 결과: **${OUTCOME_LABEL[r.outcome]}**`);
  L.push(`- 리뷰 되돌림: ${r.reviewRounds.used}/${r.reviewRounds.max}`);
  if (r.reasons.length) {
    L.push("", "## 사유");
    for (const x of r.reasons) L.push(`- ${x}`);
  }
  if (r.approvalWarnings?.length) {
    L.push("", "## ⚠ 승인 환경 경고");
    for (const w of r.approvalWarnings) L.push(`- ${w}`);
  }
  L.push("", "## 1. 테스트 (AC + 회귀)");
  L.push(`- 상태: ${r.tests.status} (${r.tests.passed}/${r.tests.total} 통과)`);
  L.push(`- 원본 로그: \`${r.tests.rawLogPath}\``);
  for (const e of r.tests.errors) L.push(`- 실행 오류: ${e}`);
  for (const f of r.tests.failed) L.push(`- 실패: ${f.file} › ${f.name}`);
  L.push(`- 테스트 잠금: ${r.lock.ok ? "일치" : `불일치 — ${r.lock.detail}`}`);

  L.push("", "## 2. 린트 / 타입체크");
  for (const c of r.commands.filter((c) => c.name !== "coverage")) {
    if (!c.configured) L.push(`- ${c.name}: 설정 안 됨(건너뜀)`);
    else
      L.push(
        `- ${c.name}: ${c.ok ? "통과" : `실패 (exit ${c.exitCode})`}${c.logPath ? ` — \`${c.logPath}\`` : ""}`,
      );
  }

  L.push("", "## 3. AC↔테스트↔작업 추적");
  if (r.trace) L.push("", renderTraceMarkdown(r.trace));
  if (r.traceIssues.length) {
    L.push("");
    for (const i of r.traceIssues) L.push(`- ${formatIssue(i)}`);
  } else L.push("", "- 빠진 연결 없음");

  L.push("", "## 4. 커버리지");
  const cov = r.commands.find((c) => c.name === "coverage");
  if (!cov?.configured) L.push("- 설정 안 됨(건너뜀)");
  else {
    L.push(`- 측정값: ${r.coverage.pct === null ? "읽지 못함" : `${r.coverage.pct}%`}`);
    if (r.coverage.threshold > 0) L.push(`- 임계값: ${r.coverage.threshold}%`);
    if (cov.detail) L.push(`- ⚠️ ${cov.detail}`);
  }

  L.push("", "## 5. 교차 리뷰");
  L.push(`- 기대 라운드: ${r.review.expectedRound}, review.md 라운드: ${r.review.found ?? "없음"}`);
  const count = (s: string) => r.review.findings.filter((f) => f.severity === s).length;
  if (r.review.found === r.review.expectedRound) {
    L.push(`- blocker ${count("blocker")} / major ${count("major")} / minor ${count("minor")}`);
    for (const f of r.review.findings.filter((f) => f.severity === "blocker"))
      L.push(`  - [blocker] ${f.text}`);
  }

  L.push("", "## 다음 할 일");
  L.push(
    {
      done: "- 사람: 최종 diff(`git diff --stat`, `git log`)를 확인한다.",
      needs_review: `- AI: h-reviewer 서브에이전트로 교차 리뷰 → review.md(round: ${r.review.expectedRound}) 작성 → \`harness verify\` 재실행`,
      back_to_build: "- AI: 위 사유를 고친 뒤 `harness advance` → `harness verify`",
      blocked: "- 사람: 사유를 확인하고 `harness resume`(또는 `harness unlock tests --reason ...`)",
    }[r.outcome],
  );
  return L.join("\n") + "\n";
}
