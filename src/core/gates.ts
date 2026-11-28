import fs from "node:fs";
import { ExitCode, HarnessError, type Issue } from "./errors.js";
import { featureFile } from "./paths.js";
import { readTextIfExists, writeFileAtomic, type Clock } from "./fsutil.js";
import { requireActive } from "./feature.js";
import { writeState, type ActionEnv, type State } from "./state.js";
import { transition } from "./transitions.js";
import { checkDesign, checkTests } from "./checks.js";
import {
  computeLock,
  writeLock,
  readLock,
  verifyLock,
  lockPath,
  describeLockCheck,
} from "./lock.js";
import type { Config } from "./config.js";
import type { Runner, RunResult } from "./runners/types.js";

/*
 * 사람 전용 동작(approve / reject / unlock / resume).
 * 이 모듈의 함수는 CLI의 사람 전용 명령에서만 호출한다. MCP·서브에이전트에는 노출하지 않는다.
 */

export type Gate = "design" | "tests";
const GATE_PHASE = { design: "design_review", tests: "tests_review" } as const;

export interface GateContext {
  root: string;
  config: Config;
  runner: Runner;
  clock: Clock;
  /** 명령 실행 환경(CLI가 감지해서 넘긴다). 있으면 approvals·history에 남긴다 */
  env?: ActionEnv;
}

const envOf = (ctx: GateContext) => (ctx.env ? { env: structuredClone(ctx.env) } : {});

function requirePhase(state: State, gate: Gate): void {
  if (state.phase !== GATE_PHASE[gate]) {
    throw new HarnessError(
      `현재 단계는 ${state.phase}입니다. ${gate} 게이트(${GATE_PHASE[gate]})에서만 가능합니다.`,
      ExitCode.USAGE,
    );
  }
}

export function approve(ctx: GateContext, gate: Gate): { state: State; issues: Issue[] } {
  let state = requireActive(ctx.root);
  requirePhase(state, gate);
  const at = ctx.clock();
  if (gate === "design") {
    const c = checkDesign(ctx.root, state.featureId, ctx.config);
    if (!c.ok)
      throw new HarnessError(
        "설계 검증 오류가 있어 승인할 수 없습니다",
        ExitCode.VALIDATION,
        c.issues,
      );
    state = transition(state, "tests", {
      actor: "user",
      clock: ctx.clock,
      note: "approve design",
      ...envOf(ctx),
    });
    state.approvals.design = { at, by: "user", ...envOf(ctx) };
    writeState(ctx.root, state);
    return { state, issues: c.issues };
  }
  const c = checkTests(ctx.root, state.featureId, ctx.config, ctx.runner);
  if (!c.ok)
    throw new HarnessError(
      "테스트 검증 오류가 있어 승인할 수 없습니다",
      ExitCode.VALIDATION,
      c.issues,
    );
  const lock = computeLock(ctx.root, c.tasks!.testFiles, at);
  writeLock(ctx.root, state.featureId, lock);
  state = transition(state, "build", {
    actor: "user",
    clock: ctx.clock,
    note: "approve tests (테스트 잠금)",
    ...envOf(ctx),
  });
  state.approvals.tests = { at, by: "user", ...envOf(ctx) };
  state.build.currentTask =
    c.tasks!.tasks.find((t) => !state.build.completed.includes(t.id))?.id ?? null;
  writeState(ctx.root, state);
  return { state, issues: c.issues };
}

function appendFeedback(
  root: string,
  featureId: string,
  name: string,
  title: string,
  reason: string,
  at: string,
) {
  const p = featureFile(root, featureId, name);
  const prev = readTextIfExists(p) ?? `# ${title}\n`;
  writeFileAtomic(p, `${prev.trimEnd()}\n\n## ${at}\n\n${reason.trim()}\n`);
}

export function reject(ctx: GateContext, gate: Gate, reason: string): State {
  if (!reason?.trim()) throw new HarnessError("--reason이 필요합니다", ExitCode.USAGE);
  let state = requireActive(ctx.root);
  requirePhase(state, gate);
  const at = ctx.clock();
  appendFeedback(ctx.root, state.featureId, `${gate}.feedback.md`, `${gate} 반려 사유`, reason, at);
  state = transition(state, gate, {
    actor: "user",
    clock: ctx.clock,
    note: `reject ${gate}: ${reason.trim()}`,
    ...envOf(ctx),
  });
  writeState(ctx.root, state);
  return state;
}

const UNLOCK_PHASES: readonly State["phase"][] = ["build", "verify", "blocked"];

/** 테스트 잠금 해제 → 게이트②(tests_review)로. 이전 잠금은 lock.prev.json으로 보존. */
export function unlockTests(ctx: GateContext, reason: string): State {
  if (!reason?.trim()) throw new HarnessError("--reason이 필요합니다", ExitCode.USAGE);
  let state = requireActive(ctx.root);
  // build/verify/blocked에서만 허용. tests 단계에서 허용하면 advance의 "전부 red 확인"을 건너뛰고 게이트②로 간다.
  if (!UNLOCK_PHASES.includes(state.phase)) {
    throw new HarnessError(
      `현재 단계는 ${state.phase}입니다. unlock tests는 ${UNLOCK_PHASES.join("/")} 단계에서만 가능합니다.`,
      ExitCode.USAGE,
    );
  }
  const p = lockPath(ctx.root, state.featureId);
  if (fs.existsSync(p)) fs.renameSync(p, featureFile(ctx.root, state.featureId, "lock.prev.json"));
  state = transition(state, "tests_review", {
    actor: "user",
    clock: ctx.clock,
    note: `unlock tests: ${reason.trim()}`,
    ...envOf(ctx),
  });
  state.approvals.tests = null;
  appendFeedback(
    ctx.root,
    state.featureId,
    "tests.feedback.md",
    "tests 반려 사유",
    `(unlock) ${reason}`,
    ctx.clock(),
  );
  writeState(ctx.root, state);
  return state;
}

/** blocked 해제. 사유가 해결되지 않았으면(잠금 불일치, 테스트 변경 요청) 거부한다. */
export function resume(ctx: GateContext): State {
  let state = requireActive(ctx.root);
  if (state.phase !== "blocked" || !state.blocked) {
    throw new HarnessError(`blocked 상태가 아닙니다(현재 ${state.phase})`, ExitCode.USAGE);
  }
  const target = state.blocked.resumePhase;
  if (target === "build" || target === "verify") {
    const lock = readLock(ctx.root, state.featureId);
    if (lock) {
      const lc = verifyLock(ctx.root, lock);
      if (!lc.ok) {
        throw new HarnessError(
          `${describeLockCheck(lc)}. 파일을 되돌리거나(git checkout) 'harness unlock tests --reason ...'을 실행하세요.`,
          ExitCode.VALIDATION,
        );
      }
    }
    if (fs.existsSync(featureFile(ctx.root, state.featureId, "test-change-request.md"))) {
      throw new HarnessError(
        "test-change-request.md가 있습니다. 'harness unlock tests --reason ...'으로 테스트를 고치거나, 요청을 거절하려면 그 파일을 지운 뒤 다시 resume하세요.",
        ExitCode.VALIDATION,
      );
    }
  }
  state = transition(state, target, {
    actor: "user",
    clock: ctx.clock,
    note: "resume",
    ...envOf(ctx),
  });
  // 사람이 확인했으므로 시도 예산을 새로 준다
  if (state.build.currentTask) state.build.attempts[state.build.currentTask] = 0;
  state.verify.reviewRounds = 0;
  writeState(ctx.root, state);
  return state;
}

/** "전부 red 확인": 실행 오류는 오류, 이미 통과하는 테스트는 경고 */
export function evaluateRed(result: RunResult): { ok: boolean; issues: Issue[] } {
  const issues: Issue[] = [];
  if (result.status === "error") {
    for (const e of result.errors)
      issues.push({ severity: "error", message: `테스트 실행 오류(실패가 아님): ${e}` });
    return { ok: false, issues };
  }
  for (const t of result.tests) {
    if (t.status === "pass") {
      issues.push({
        severity: "warning",
        file: t.file,
        message: `이미 통과하는 테스트: "${t.name}" (무의미한 테스트이거나 구현이 이미 존재)`,
      });
    }
  }
  return { ok: true, issues };
}
