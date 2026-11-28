import fs from "node:fs";
import { ExitCode, HarnessError, type Issue } from "./errors.js";
import { featureFile, toPosixRelative } from "./paths.js";
import { readTextIfExists, writeFileAtomic, type Clock } from "./fsutil.js";
import { configExists, loadConfig, workdirOf, type Config } from "./config.js";
import { isInitialized, readIndex, requireActive, createFeature } from "./feature.js";
import { envWarnings, writeState, type State } from "./state.js";
import { transition } from "./transitions.js";
import { checkDesign, checkSpec, checkTests, type CheckKind, type CheckResult } from "./checks.js";
import { evaluateRed } from "./gates.js";
import { readLock, verifyLock, describeLockCheck } from "./lock.js";
import { createRunner } from "./runners/index.js";
import type { Runner, RunResult } from "./runners/types.js";
import { execCommand, writeRawLog } from "./runners/exec.js";
import { parseReview } from "./review.js";
import { renderReport, type CommandCheck, type VerifyReport } from "./report.js";
import { buildTraceMatrix } from "./trace.js";
import { errorHints } from "./hints.js";

/*
 * AI/누구나 쓸 수 있는 동작(status, new, check, advance, test, verify, record_questions).
 * CLI와 MCP가 모두 이 함수들을 호출한다(로직 중복 금지, FR-9).
 */

export interface Ctx {
  root: string;
  clock: Clock;
}

interface Loaded {
  config: Config;
  runner: Runner;
}
function load(root: string): Loaded {
  const config = loadConfig(root);
  return { config, runner: createRunner(config) };
}

// ───────────────────────── status ─────────────────────────

export interface NextStep {
  who: "user" | "ai";
  what: string;
  command?: string;
}

export interface StatusResult {
  initialized: boolean;
  featureId: string | null;
  title: string | null;
  phase: State["phase"] | null;
  blocked: State["blocked"];
  build: {
    currentTask: string | null;
    attempts: number;
    maxAttempts: number;
    completed: string[];
    total: number;
  } | null;
  verify: { reviewRounds: number; maxReviewRounds: number; expectedReviewRound: number } | null;
  testChangeRequested: boolean;
  /** 사람 전용 명령이 에이전트 환경(또는 TTY 없음)에서 실행된 기록 */
  warnings: string[];
  next: NextStep;
}

export function status(ctx: Ctx): StatusResult {
  const empty = {
    featureId: null,
    title: null,
    phase: null,
    blocked: null,
    build: null,
    verify: null,
    testChangeRequested: false,
    warnings: [] as string[],
  };
  if (!isInitialized(ctx.root) || !configExists(ctx.root)) {
    return {
      initialized: false,
      ...empty,
      next: { who: "user", what: "하네스를 초기화하세요", command: "harness init" },
    };
  }
  const index = readIndex(ctx.root);
  if (!index.active) {
    return {
      initialized: true,
      ...empty,
      next: {
        who: "user",
        what: "새 피처를 시작하세요",
        command: 'harness new "<한 줄 요구사항>"',
      },
    };
  }
  const { config } = load(ctx.root);
  const state = requireActive(ctx.root);
  const title = index.features.find((f) => f.id === state.featureId)?.title ?? null;
  const tcr = fs.existsSync(featureFile(ctx.root, state.featureId, "test-change-request.md"));
  let total = 0;
  const tasksText = readTextIfExists(featureFile(ctx.root, state.featureId, "tasks.md"));
  if (tasksText) total = (tasksText.match(/^##\s+T-\d{3,}:/gm) ?? []).length;
  const cur = state.build.currentTask;
  const build = {
    currentTask: cur,
    attempts: cur ? (state.build.attempts[cur] ?? 0) : 0,
    maxAttempts: config.build.maxAttempts,
    completed: state.build.completed,
    total,
  };
  const verify = {
    reviewRounds: state.verify.reviewRounds,
    maxReviewRounds: config.verify.maxReviewRounds,
    expectedReviewRound: state.verify.reviewRounds + 1,
  };
  return {
    initialized: true,
    featureId: state.featureId,
    title,
    phase: state.phase,
    blocked: state.blocked,
    build,
    verify,
    testChangeRequested: tcr,
    warnings: envWarnings(state),
    next: nextStep(state, build, verify, tcr),
  };
}

function nextStep(
  s: State,
  b: NonNullable<StatusResult["build"]>,
  v: NonNullable<StatusResult["verify"]>,
  tcr: boolean,
): NextStep {
  switch (s.phase) {
    case "new":
    case "spec":
      return {
        who: "ai",
        what: "요구사항을 정리해 spec.md를 작성(모호하면 질문 최대 5개) → harness advance",
        command: "/h-spec",
      };
    case "design":
      return {
        who: "ai",
        what: "design.md와 tasks.md를 작성 → harness check design → harness advance",
        command: "/h-design",
      };
    case "design_review":
      return {
        who: "user",
        what: "design.md, tasks.md를 검토하고 승인 또는 반려 (게이트①)",
        command: 'harness approve design  |  harness reject design --reason "..."',
      };
    case "tests":
      return {
        who: "ai",
        what: "AC별 테스트 작성 → harness test로 전부 red 확인 → harness advance",
        command: "/h-tests",
      };
    case "tests_review":
      return {
        who: "user",
        what: "테스트 파일을 검토하고 승인 또는 반려 (게이트②, 승인 시 테스트 잠금)",
        command: 'harness approve tests  |  harness reject tests --reason "..."',
      };
    case "build":
      if (tcr) {
        return {
          who: "user",
          what: "AI가 테스트 변경을 요청했습니다(test-change-request.md). 검토 후 잠금 해제 또는 요청 파일 삭제",
          command: 'harness unlock tests --reason "..."',
        };
      }
      if (b.currentTask) {
        return {
          who: "ai",
          what: `작업 ${b.currentTask} 구현 (시도 ${b.attempts}/${b.maxAttempts}, 완료 ${b.completed.length}/${b.total})`,
          command: "/h-build",
        };
      }
      return {
        who: "ai",
        what: "모든 작업 완료 → harness advance로 verify 진입",
        command: "harness advance",
      };
    case "verify":
      return {
        who: "ai",
        what: `harness verify 실행 + 교차 리뷰(review.md round: ${v.expectedReviewRound})`,
        command: "/h-verify",
      };
    case "done":
      return {
        who: "user",
        what: "완료. 최종 diff를 확인하고 다음 피처를 시작하세요",
        command: 'harness new "<요구사항>"',
      };
    case "blocked":
      return {
        who: "user",
        what: `막힘: ${s.blocked?.reason}. 원인을 해결한 뒤 재개`,
        command:
          s.blocked?.resumePhase === "build" || s.blocked?.resumePhase === "verify"
            ? 'harness resume  |  harness unlock tests --reason "..."'
            : "harness resume",
      };
  }
}

// ───────────────────────── new / check ─────────────────────────

export function newFeature(ctx: Ctx, request: string, slug?: string): State {
  if (!isInitialized(ctx.root)) {
    throw new HarnessError(
      ".harness/가 없습니다. 먼저 'harness init'을 실행하세요.",
      ExitCode.USAGE,
    );
  }
  return createFeature(ctx.root, request, ctx.clock, { slug });
}

export function check(ctx: Ctx, kind: CheckKind): CheckResult {
  const state = requireActive(ctx.root);
  if (kind === "spec") return checkSpec(ctx.root, state.featureId);
  const { config, runner } = load(ctx.root);
  if (kind === "design") return checkDesign(ctx.root, state.featureId, config);
  return checkTests(ctx.root, state.featureId, config, runner);
}

// ───────────────────────── advance ─────────────────────────

export interface AdvanceResult {
  ok: boolean;
  from: State["phase"];
  to: State["phase"];
  issues: Issue[];
  message: string;
}

/** 현재 단계의 완료 조건을 만족하면 다음 단계로(게이트 제외) */
export async function advance(ctx: Ctx): Promise<AdvanceResult> {
  let state = requireActive(ctx.root);
  const from = state.phase;
  const fail = (message: string, issues: Issue[] = []): AdvanceResult => ({
    ok: false,
    from,
    to: from,
    issues,
    message,
  });
  const go = (to: State["phase"], issues: Issue[], note = "advance"): AdvanceResult => {
    state = transition(state, to, { actor: "ai", clock: ctx.clock, note });
    writeState(ctx.root, state);
    return { ok: true, from, to, issues, message: `${from} → ${to}` };
  };

  switch (from) {
    case "spec": {
      const c = checkSpec(ctx.root, state.featureId);
      return c.ok ? go("design", c.issues) : fail("spec.md 검증 실패", c.issues);
    }
    case "design": {
      const c = check(ctx, "design");
      return c.ok ? go("design_review", c.issues) : fail("design/tasks 검증 실패", c.issues);
    }
    case "tests": {
      const c = check(ctx, "tests");
      if (!c.ok) return fail("테스트 검증 실패", c.issues);
      const { config, runner } = load(ctx.root);
      const result = await runner.run({
        cwd: ctx.root,
        workdir: config.project.root,
        files: c.tasks!.testFiles,
        logPath: rel(state.featureId, "runs/tests-red.log"),
        timeoutMs: config.verify.timeoutMs,
      });
      const red = evaluateRed(result);
      if (!red.ok)
        return fail("테스트가 실행되지 못했습니다(오류). 테스트를 고치세요", [
          ...c.issues,
          ...red.issues,
          ...errorHints(result.errors, implFiles(c.tasks!)),
        ]);
      return go("tests_review", [...c.issues, ...red.issues], "advance (red 확인)");
    }
    case "build": {
      const { config } = load(ctx.root);
      const lockIssue = checkLockOrBlock(ctx, state);
      if (lockIssue) return lockIssue;
      if (fs.existsSync(featureFile(ctx.root, state.featureId, "test-change-request.md"))) {
        state = transition(state, "blocked", {
          actor: "ai",
          clock: ctx.clock,
          blockedReason: "구현자가 테스트 변경을 요청함(test-change-request.md). 사람 검토 필요",
        });
        writeState(ctx.root, state);
        return {
          ok: false,
          from,
          to: "blocked",
          issues: [],
          message: "테스트 변경 요청으로 blocked",
        };
      }
      const c = checkDesign(ctx.root, state.featureId, config);
      const remaining = (c.tasks?.tasks ?? [])
        .filter((t) => !state.build.completed.includes(t.id))
        .map((t) => t.id);
      if (remaining.length) return fail(`남은 작업이 있습니다: ${remaining.join(", ")}`);
      return go("verify", []);
    }
    case "design_review":
    case "tests_review":
      return fail(
        `게이트 단계입니다. 사람이 'harness approve ${from === "design_review" ? "design" : "tests"}'를 실행해야 합니다`,
      );
    case "verify":
      return fail("verify 단계는 'harness verify'로 진행합니다");
    default:
      return fail(`${from} 단계에서는 advance할 수 없습니다`);
  }
}

/** tasks.md의 모든 작업 files(구현 파일) */
function implFiles(doc: { tasks: { files: string[] }[] }): string[] {
  return [...new Set(doc.tasks.flatMap((t) => t.files))];
}

function rel(featureId: string, name: string): string {
  return `.harness/features/${featureId}/${name}`;
}

/** 잠금 불일치면 blocked로 전환하고 실패 결과를 돌려준다 */
function checkLockOrBlock(ctx: Ctx, state: State): AdvanceResult | null {
  const lock = readLock(ctx.root, state.featureId);
  if (!lock) {
    if (state.phase === "build" || state.phase === "verify") {
      throw new HarnessError(
        "lock.json이 없습니다. 테스트 잠금 없이 build/verify를 진행할 수 없습니다",
        ExitCode.INTERNAL,
      );
    }
    return null;
  }
  const lc = verifyLock(ctx.root, lock);
  if (lc.ok) return null;
  const from = state.phase;
  const next = transition(state, "blocked", {
    actor: "ai",
    clock: ctx.clock,
    blockedReason: describeLockCheck(lc),
  });
  writeState(ctx.root, next);
  return {
    ok: false,
    from,
    to: "blocked",
    issues: [...lc.changed, ...lc.missing].map((f) => ({
      severity: "error" as const,
      file: f,
      message: "잠긴 테스트 파일 변경",
    })),
    message: describeLockCheck(lc),
  };
}

// ───────────────────────── test ─────────────────────────

export interface TestCommandResult {
  ok: boolean;
  phase: State["phase"];
  task: string | null;
  attempt: number | null;
  maxAttempts: number;
  taskPassed: boolean | null;
  result: RunResult | null;
  /** 이 작업과 관련된(covers의 AC를 가진) 테스트만 */
  relevant: { name: string; file: string; acIds: string[]; status: string; message?: string }[];
  issues: Issue[];
  message: string;
  suggestedCommit?: string;
}

export async function runTests(
  ctx: Ctx,
  opts: { task?: string; note?: string } = {},
): Promise<TestCommandResult> {
  let state = requireActive(ctx.root);
  const { config, runner } = load(ctx.root);
  const phase = state.phase;
  const base = {
    phase,
    maxAttempts: config.build.maxAttempts,
    relevant: [],
    issues: [] as Issue[],
  };
  const design = checkDesign(ctx.root, state.featureId, config);
  if (!design.tasks)
    throw new HarnessError("tasks.md를 읽을 수 없습니다", ExitCode.VALIDATION, design.issues);
  const testFiles = design.tasks.testFiles;

  if (phase === "tests" || phase === "tests_review") {
    const result = await runner.run({
      cwd: ctx.root,
      workdir: config.project.root,
      files: testFiles,
      logPath: rel(state.featureId, "runs/tests-red.log"),
      timeoutMs: config.verify.timeoutMs,
    });
    const red = evaluateRed(result);
    return {
      ...base,
      ok: red.ok && !red.issues.length,
      task: null,
      attempt: null,
      taskPassed: null,
      result,
      issues: [...red.issues, ...errorHints(result.errors, implFiles(design.tasks))],
      message: !red.ok
        ? "실행 오류: 테스트를 고치세요"
        : red.issues.length
          ? "경고: 이미 통과하는 테스트가 있습니다"
          : "전부 red 확인",
    };
  }
  if (phase !== "build") {
    throw new HarnessError(
      `${phase} 단계에서는 harness test를 쓰지 않습니다(tests/build 단계 전용)`,
      ExitCode.USAGE,
    );
  }

  // build: 진입 시 잠금 검증
  const pre = checkLockOrBlock(ctx, state);
  if (pre)
    return {
      ...base,
      ok: false,
      phase: "blocked",
      task: null,
      attempt: null,
      taskPassed: null,
      result: null,
      issues: pre.issues,
      message: pre.message,
    };

  const taskId = opts.task ?? state.build.currentTask;
  const task = design.tasks.tasks.find((t) => t.id === taskId);
  if (!task)
    throw new HarnessError(`작업을 찾을 수 없습니다: ${taskId ?? "(없음)"}`, ExitCode.USAGE);
  const used = state.build.attempts[task.id] ?? 0;
  if (used >= config.build.maxAttempts) {
    state = transition(state, "blocked", {
      actor: "ai",
      clock: ctx.clock,
      blockedReason: `${task.id} 최대 시도 횟수(${config.build.maxAttempts}) 초과`,
    });
    writeState(ctx.root, state);
    return {
      ...base,
      ok: false,
      phase: "blocked",
      task: task.id,
      attempt: used,
      taskPassed: false,
      result: null,
      message: "최대 시도 횟수 초과: 사용자에게 보고하세요",
    };
  }
  const attempt = used + 1;
  const logPath = rel(state.featureId, `attempts/${task.id}-a${attempt}.log`);
  const result = await runner.run({
    cwd: ctx.root,
    workdir: config.project.root,
    files: testFiles,
    logPath,
    timeoutMs: config.verify.timeoutMs,
  });
  const relevantTests = result.tests.filter((t) => t.acIds.some((a) => task.covers.includes(a)));
  const relevant = relevantTests.map(({ name, file, acIds, status, message }) => ({
    name,
    file,
    acIds,
    status,
    ...(message ? { message } : {}),
  }));
  const taskPassed =
    result.status !== "error" &&
    relevantTests.length > 0 &&
    relevantTests.every((t) => t.status === "pass");

  // 종료 시 잠금 재검증
  state.build.attempts[task.id] = attempt;
  state.build.currentTask = task.id;
  appendAttemptSummary(ctx, state.featureId, task.id, attempt, result, relevant, opts.note);
  const post = verifyLockState(ctx, state);
  if (post) {
    writeState(ctx.root, post.state);
    return {
      ...base,
      ok: false,
      phase: "blocked",
      task: task.id,
      attempt,
      taskPassed: false,
      result,
      relevant,
      issues: post.issues,
      message: post.message,
    };
  }

  let message: string;
  let suggestedCommit: string | undefined;
  if (taskPassed) {
    if (!state.build.completed.includes(task.id)) state.build.completed.push(task.id);
    state.build.currentTask =
      design.tasks.tasks.find((t) => !state.build.completed.includes(t.id))?.id ?? null;
    message = `${task.id} 통과. 커밋 후 ${state.build.currentTask ? `다음 작업 ${state.build.currentTask}` : "harness advance"}`;
    suggestedCommit = `${state.featureId} ${task.id}: ${task.title}`;
  } else if (attempt >= config.build.maxAttempts) {
    state = transition(state, "blocked", {
      actor: "ai",
      clock: ctx.clock,
      blockedReason: `${task.id} 최대 시도 횟수(${config.build.maxAttempts}) 도달. 마지막 로그: ${logPath}`,
    });
    message =
      "최대 시도 횟수 도달: 멈추고 사용자에게 보고하세요(마지막 실패 로그, 시도 요약, 의심 원인)";
  } else {
    message =
      result.status === "error"
        ? `실행 오류(시도 ${attempt}/${config.build.maxAttempts}): ${result.errors.join("; ")}`
        : `실패(시도 ${attempt}/${config.build.maxAttempts}). 실패 로그를 근거로 원인 가설을 세우고 수정하세요`;
  }
  writeState(ctx.root, state);
  return {
    ...base,
    issues: errorHints(result.errors, implFiles(design.tasks)),
    ok: taskPassed,
    phase: state.phase,
    task: task.id,
    attempt,
    taskPassed,
    result,
    relevant,
    message,
    ...(suggestedCommit ? { suggestedCommit } : {}),
  };
}

function verifyLockState(
  ctx: Ctx,
  state: State,
): { state: State; issues: Issue[]; message: string } | null {
  const lock = readLock(ctx.root, state.featureId);
  if (!lock) return null;
  const lc = verifyLock(ctx.root, lock);
  if (lc.ok) return null;
  const next = transition(state, "blocked", {
    actor: "ai",
    clock: ctx.clock,
    blockedReason: describeLockCheck(lc),
  });
  return {
    state: next,
    issues: [...lc.changed, ...lc.missing].map((f) => ({
      severity: "error" as const,
      file: f,
      message: "잠긴 테스트 파일 변경",
    })),
    message: describeLockCheck(lc),
  };
}

function appendAttemptSummary(
  ctx: Ctx,
  featureId: string,
  taskId: string,
  attempt: number,
  result: RunResult,
  relevant: TestCommandResult["relevant"],
  note?: string,
) {
  const p = featureFile(ctx.root, featureId, `attempts/${taskId}.md`);
  const prev = readTextIfExists(p) ?? `# ${taskId} 시도 기록\n`;
  const lines = [
    `## 시도 ${attempt} — ${ctx.clock()}`,
    `- 결과: ${result.status}`,
    `- 로그: \`${result.rawLogPath}\``,
  ];
  if (note) lines.push(`- 구현자 메모(가설): ${note}`);
  for (const e of result.errors) lines.push(`- 실행 오류: ${e}`);
  for (const t of relevant) lines.push(`- [${t.status}] ${t.name}`);
  writeFileAtomic(p, `${prev.trimEnd()}\n\n${lines.join("\n")}\n`);
}

// ───────────────────────── verify ─────────────────────────

export async function verify(ctx: Ctx): Promise<VerifyReport> {
  let state = requireActive(ctx.root);
  if (state.phase !== "verify")
    throw new HarnessError(`verify 단계가 아닙니다(현재 ${state.phase})`, ExitCode.USAGE);
  const { config, runner } = load(ctx.root);
  const at = ctx.clock();
  const reasons: string[] = [];
  const fid = state.featureId;

  // 0. 잠금(진입)
  const lock = readLock(ctx.root, fid);
  const lc = lock ? verifyLock(ctx.root, lock) : { ok: false, changed: [], missing: [] };
  const lockInfo = lock
    ? { ok: lc.ok, ...(lc.ok ? {} : { detail: describeLockCheck(lc) }) }
    : { ok: false, detail: "lock.json 없음" };

  // 1. 전체 테스트
  const result = await runner.run({
    cwd: ctx.root,
    workdir: config.project.root,
    logPath: rel(fid, "runs/verify-tests.log"),
    timeoutMs: config.verify.timeoutMs,
  });
  const tests = {
    status: result.status,
    errors: result.errors,
    rawLogPath: result.rawLogPath,
    total: result.tests.length,
    passed: result.tests.filter((t) => t.status === "pass").length,
    failed: result.tests
      .filter((t) => t.status === "fail")
      .map((t) => ({ name: t.name, file: t.file })),
  };
  if (result.status !== "pass") reasons.push(`전체 테스트 ${result.status}`);

  // 2. 린트/타입체크, 4. 커버리지
  const commands: CommandCheck[] = [];
  for (const name of ["lint", "typecheck"] as const) {
    const cmd = config.commands[name];
    if (!cmd) {
      commands.push({ name, configured: false, ok: true, exitCode: null });
      continue;
    }
    const logPath = rel(fid, `runs/verify-${name}.log`);
    const r = await execCommand(cmd, workdirOf(ctx.root, config), config.verify.timeoutMs);
    writeRawLog(ctx.root, logPath, cmd, r);
    const ok = r.exitCode === 0 && !r.timedOut;
    commands.push({ name, configured: true, ok, exitCode: r.exitCode, logPath });
    if (!ok) reasons.push(`${name} 실패`);
  }
  let pct: number | null = null;
  if (config.commands.coverage) {
    const logPath = rel(fid, "runs/verify-coverage.log");
    const r = await execCommand(
      config.commands.coverage,
      workdirOf(ctx.root, config),
      config.verify.timeoutMs,
    );
    writeRawLog(ctx.root, logPath, config.commands.coverage, r);
    pct = parseCoverage(r.stdout + "\n" + r.stderr);
    let detail: string | undefined;
    if (r.exitCode !== 0) detail = `커버리지 명령 실패(exit ${r.exitCode})`;
    else if (config.tests.coverageThreshold > 0 && pct === null)
      detail = "커버리지 수치를 읽지 못했습니다";
    else if (
      config.tests.coverageThreshold > 0 &&
      pct !== null &&
      pct < config.tests.coverageThreshold
    ) {
      detail = `커버리지 ${pct}%가 임계값 ${config.tests.coverageThreshold}% 미만(경고)`;
    }
    commands.push({
      name: "coverage",
      configured: true,
      ok: !detail,
      exitCode: r.exitCode,
      logPath,
      ...(detail ? { detail } : {}),
    });
  } else commands.push({ name: "coverage", configured: false, ok: true, exitCode: null });

  // 3. 추적 매트릭스(소스 선언 + 실행 결과)
  const tc = checkTests(ctx.root, fid, config, runner);
  let trace = tc.trace ?? null;
  if (tc.spec && tc.tasks) {
    const featureFiles = new Set(tc.tasks.testFiles);
    const ran = result.tests
      .filter((t) => featureFiles.has(t.file))
      .map((t) => ({ file: t.file, name: t.name, line: 0, acIds: t.acIds }));
    const ranIds = new Set(ran.flatMap((t) => t.acIds));
    trace = buildTraceMatrix({
      acs: tc.spec.acs,
      tasks: tc.tasks.tasks,
      tests: tc.declaredTests,
      requireTests: true,
    });
    for (const ac of tc.spec.acs) {
      if (result.status !== "error" && !ranIds.has(ac.id)) {
        trace.issues.push({
          severity: "error",
          message: `${ac.id}: 실행 결과에 이 AC의 테스트가 없습니다`,
        });
      }
    }
  }
  const traceIssues = [...tc.issues, ...(trace?.issues ?? [])].filter(
    (i, idx, arr) =>
      arr.findIndex((j) => j.message === i.message && j.file === i.file && j.line === i.line) ===
      idx,
  );
  if (traceIssues.some((i) => i.severity === "error")) reasons.push("추적 매트릭스 오류");

  // 5. 교차 리뷰
  const expectedRound = state.verify.reviewRounds + 1;
  const reviewText = readTextIfExists(featureFile(ctx.root, fid, "review.md"));
  const parsed = reviewText ? parseReview(reviewText, rel(fid, "review.md")) : null;
  const found = parsed?.review.round ?? null;
  const findings = found === expectedRound ? parsed!.review.findings : [];
  const blockers = findings.filter((f) => f.severity === "blocker");

  const mechanicalOk = lockInfo.ok && reasons.length === 0;
  let outcome: VerifyReport["outcome"];
  if (!lockInfo.ok) {
    outcome = "blocked";
    reasons.unshift(lockInfo.detail ?? "잠금 불일치");
    state = transition(state, "blocked", {
      actor: "ai",
      clock: ctx.clock,
      blockedReason: lockInfo.detail ?? "잠금 불일치",
    });
  } else if (mechanicalOk && found !== expectedRound) {
    outcome = "needs_review";
    reasons.push(`교차 리뷰 필요: review.md에 'round: ${expectedRound}'가 없습니다`);
  } else if (mechanicalOk && blockers.length === 0) {
    outcome = "done";
    state = transition(state, "done", { actor: "ai", clock: ctx.clock, note: "verify 통과" });
  } else {
    if (blockers.length) reasons.push(`리뷰 blocker ${blockers.length}건`);
    state.verify.reviewRounds += 1;
    if (state.verify.reviewRounds > config.verify.maxReviewRounds) {
      outcome = "blocked";
      reasons.push(`되돌림 최대 횟수(${config.verify.maxReviewRounds}) 초과`);
      state = transition(state, "blocked", {
        actor: "ai",
        clock: ctx.clock,
        blockedReason: `verify 되돌림 최대 횟수 초과: ${reasons.join("; ")}`,
      });
    } else {
      outcome = "back_to_build";
      state = transition(state, "build", {
        actor: "ai",
        clock: ctx.clock,
        note: `verify 되돌림: ${reasons.join("; ")}`,
      });
    }
  }
  writeState(ctx.root, state);

  const report: VerifyReport = {
    featureId: fid,
    at,
    outcome,
    reasons,
    lock: lockInfo,
    tests,
    commands,
    coverage: { pct, threshold: config.tests.coverageThreshold },
    trace,
    traceIssues,
    review: { expectedRound, found, findings },
    reviewRounds: { used: state.verify.reviewRounds, max: config.verify.maxReviewRounds },
    approvalWarnings: envWarnings(state),
  };
  writeFileAtomic(featureFile(ctx.root, fid, "report.md"), renderReport(report));
  return report;
}

/** istanbul/v8 텍스트("All files | 87.5") 또는 pytest-cov("TOTAL ... 87%") */
export function parseCoverage(out: string): number | null {
  const a = /All files\s*\|\s*([\d.]+)/.exec(out);
  if (a) return Number(a[1]);
  const b = /^TOTAL\b.*?(\d+(?:\.\d+)?)%\s*$/m.exec(out);
  if (b) return Number(b[1]);
  return null;
}

// ───────────────────────── record questions ─────────────────────────

export interface QuestionItem {
  question: string;
  options?: string[];
  answer?: string;
}

export function recordQuestions(ctx: Ctx, items: QuestionItem[]): { path: string; round: number } {
  if (!items.length) throw new HarnessError("질문이 없습니다", ExitCode.USAGE);
  if (items.length > 5) throw new HarnessError("질문은 한 번에 최대 5개입니다", ExitCode.USAGE);
  const state = requireActive(ctx.root);
  const p = featureFile(ctx.root, state.featureId, "questions.md");
  const prev = readTextIfExists(p) ?? "# 질문과 답변\n";
  const round = (prev.match(/^## 라운드 /gm) ?? []).length + 1;
  const lines = [`## 라운드 ${round} — ${ctx.clock()}`, ""];
  items.forEach((it, i) => {
    lines.push(`${i + 1}. ${it.question.trim()}`);
    if (it.options?.length) lines.push(`   - 선택지: ${it.options.join(" / ")}`);
    lines.push(`   - 답변: ${it.answer?.trim() || "(대기)"}`);
  });
  writeFileAtomic(p, `${prev.trimEnd()}\n\n${lines.join("\n")}\n`);
  return { path: toPosixRelative(ctx.root, p), round };
}
