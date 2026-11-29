#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Command, CommanderError, Option } from "commander";
import { ExitCode, HarnessError, formatIssue, type Issue } from "../core/errors.js";
import { systemClock, type Clock } from "../core/fsutil.js";
import { CONFIG_FILE, findRoot } from "../core/paths.js";

export { findRoot };
import * as wf from "../core/workflow.js";
import * as gates from "../core/gates.js";
import { loadConfig } from "../core/config.js";
import { createRunner } from "../core/runners/index.js";
import {
  defaultsFor,
  detectCandidates,
  detectStack,
  forSubdir,
  initProject,
  type Detected,
} from "../core/init.js";
import { normalizeRelative } from "../core/paths.js";
import { detectActionEnv, envWarning, isSuspiciousEnv, type ActionEnv } from "../core/state.js";

export interface CliIO {
  cwd: string;
  out: (s: string) => void;
  err: (s: string) => void;
  clock?: Clock;
  isTTY?: boolean;
  /** 대화형 확인(테스트에서 주입) */
  confirm?: (q: string) => Promise<boolean>;
  /** 대화형 한 줄 입력(테스트에서 주입) */
  ask?: (q: string) => Promise<string>;
  /**
   * 환경변수(에이전트 감지용). 테스트에서 주입한다. 생략하면 비어 있는 것으로 본다.
   * (하네스 테스트 자체가 Claude Code 안에서 돌 수 있으므로 process.env에 직접 의존하지 않는다)
   */
  env?: Record<string, string | undefined>;
}

const HUMAN_ONLY = "[사람 전용]";

export async function run(argv: string[], io: CliIO): Promise<number> {
  const clock = io.clock ?? systemClock;
  let code: number = ExitCode.OK;
  const program = new Command();
  program
    .name("harness")
    .description("요구사항 → 설계 → 테스트 → 구현 → 검증을 반자동으로 진행하는 AI 개발 하네스")
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) })
    .showHelpAfterError();

  const json = new Option("--json", "기계 판독 가능한 JSON 출력");
  const root = () => findRoot(io.cwd);
  const ctx = (): wf.Ctx => ({ root: root(), clock });
  const tty = () => !!(io.isTTY ?? process.stdin.isTTY);
  const actionEnv = (): ActionEnv => detectActionEnv(io.env ?? {}, tty());
  const gctx = (env?: ActionEnv): gates.GateContext => {
    const r = root();
    const config = loadConfig(r);
    return { root: r, config, runner: createRunner(config), clock, ...(env ? { env } : {}) };
  };
  /**
   * 사람 전용 명령 앞 확인. 차단 장치가 아니라 흔적 남기기다.
   * - 에이전트 변수가 있고 물어볼 수 있으면(TTY) 계속할지 묻고, 거절하면 중단한다.
   * - 물어볼 수 없으면(TTY 없음) 기록과 경고만 남기고 진행한다(폰·클라우드 세션에서도 승인 가능하게).
   */
  const humanAction = async (label: string): Promise<{ env: ActionEnv; warnings: string[] }> => {
    const env = actionEnv();
    if (!isSuspiciousEnv(env)) return { env, warnings: [] };
    const warning = envWarning(label, env);
    if (env.agents.length && env.tty) {
      const q = `${warning}\n계속할까요? (y/N) `;
      const ok = io.confirm ? await io.confirm(q) : await askYesNo(q, false);
      if (!ok) throw new HarnessError(`${label}을 취소했습니다`, ExitCode.VALIDATION);
    }
    return { env, warnings: [warning] };
  };
  const warnText = (w: string[]) => (w.length ? "\n" + w.join("\n") : "");
  const emit = (asJson: boolean, data: unknown, human: () => string) =>
    io.out(asJson ? JSON.stringify(data, null, 2) : human());
  const issuesText = (issues: Issue[]) => issues.map((i) => "  " + formatIssue(i)).join("\n");

  program
    .command("init")
    .description("harness.yaml과 .harness/를 만든다 (스택 추정 후 확인)")
    .option("--with-claude", "슬래시 커맨드·서브에이전트를 .claude/에 설치")
    .addOption(new Option("--runner <runner>", "러너 지정").choices(["vitest", "pytest"]))
    .option("--project-root <dir>", "명령을 실행할 하위 폴더(저장소 루트 기준, 예: backend)")
    .option("-y, --yes", "확인 없이 기록")
    .option("--force", "기존 파일 덮어쓰기")
    .addOption(json)
    .action(async (o) => {
      const r = path.resolve(io.cwd);
      const tty = io.isTTY ?? process.stdin.isTTY;
      const label = (x: Detected) =>
        `${x.projectRoot === "." ? ". (저장소 루트)" : x.projectRoot} — ${x.runner}${x.evidence.length ? ` (근거: ${x.evidence.join(", ")})` : ""}`;
      let sub = ".";
      if (o.projectRoot) {
        const pr = normalizeRelative(o.projectRoot)?.replace(/\/$/, "") || null;
        if (
          pr === null ||
          !fs.existsSync(path.join(r, pr)) ||
          !fs.statSync(path.join(r, pr)).isDirectory()
        )
          throw new HarnessError(
            `--project-root는 저장소 안에 있는 폴더의 상대경로여야 합니다: ${o.projectRoot}`,
            ExitCode.USAGE,
          );
        sub = pr;
      }
      const subAbs = path.join(r, sub);
      const adapt = (x: Detected | null) =>
        x && sub !== "."
          ? forSubdir(
              x,
              sub,
              path
                .basename(r)
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, "-") || x.name,
            )
          : x;
      let others: Detected[] = [];
      let d: Detected | null;
      if (o.runner) d = adapt(defaultsFor(o.runner, subAbs));
      else if (o.projectRoot) d = adapt(detectStack(subAbs));
      else {
        const c = detectCandidates(r);
        if (c.length <= 1) d = c[0] ?? null;
        else {
          const list = c.map((x, i) => `${i + 1}) ${label(x)}`).join("\n  ");
          if (o.yes) {
            d = c.find((x) => x.projectRoot === ".") ?? c[0];
            others = c.filter((x) => x !== d);
          } else if (!tty && !io.ask) {
            throw new HarnessError(
              `스택 후보가 여러 개입니다:\n  ${list}\n--project-root <폴더>로 지정하거나 --yes(저장소 루트 사용)로 다시 실행하세요`,
              ExitCode.USAGE,
            );
          } else {
            const q = `스택 후보가 여러 개입니다:\n  ${list}\n어느 폴더를 쓸까요? (1-${c.length}) `;
            const a = (io.ask ? await io.ask(q) : await askLine(q)).trim();
            const pick = c[Number(a) - 1];
            if (!pick) throw new HarnessError(`잘못된 선택: ${a || "(빈 값)"}`, ExitCode.USAGE);
            d = pick;
          }
        }
      }
      if (!d) {
        if (!o.yes && !tty) {
          throw new HarnessError(
            "스택을 추정하지 못했습니다. --runner vitest|pytest를 지정하세요",
            ExitCode.USAGE,
          );
        }
        d = adapt(defaultsFor("vitest", subAbs))!;
      }
      const summary = [
        `러너: ${d.runner}${d.evidence.length ? ` (근거: ${d.evidence.join(", ")})` : ""}`,
        `test: ${d.test}`,
        `lint: ${d.lint || "(없음)"}`,
        `typecheck: ${d.typecheck || "(없음)"}`,
        `tests.dir: ${d.testsDir}`,
        ...(d.projectRoot !== "." ? [`project.root: ${d.projectRoot} (명령 실행 위치)`] : []),
      ].join("\n  ");
      if (!o.yes) {
        if (!tty && !io.confirm) {
          throw new HarnessError(
            `추정한 설정:\n  ${summary}\n확인 후 --yes로 다시 실행하세요(또는 --runner로 지정)`,
            ExitCode.USAGE,
          );
        }
        const ok = io.confirm
          ? await io.confirm(summary)
          : await askYesNo(`추정한 설정:\n  ${summary}\n이대로 기록할까요? (Y/n) `);
        if (!ok) {
          io.out("취소했습니다. --runner로 지정하거나 harness.yaml을 직접 작성하세요.");
          return;
        }
      }
      const res = initProject(r, d, { withClaude: o.withClaude, force: o.force });
      emit(!!o.json, { detected: d, otherCandidates: others, ...res }, () =>
        [
          ...(others.length && res.configWritten
            ? [
                `${d.projectRoot === "." ? "저장소 루트" : d.projectRoot} 설정을 사용했습니다. 다른 후보(필요하면 --project-root로 다시 실행):`,
                ...others.map((x) => `  - ${label(x)}`),
                "",
              ]
            : []),
          res.configWritten ? `✔ ${CONFIG_FILE} 작성` : `- ${CONFIG_FILE}이 이미 있어 건너뜀`,
          res.indexCreated ? "✔ .harness/ 생성" : "- .harness/ 이미 있음",
          ...res.claudeFiles.map((f) => `✔ ${f}`),
          ...res.skipped.filter((s) => s !== CONFIG_FILE).map((s) => `- 이미 있어 건너뜀: ${s}`),
          ...(o.withClaude
            ? [
                "",
                "※ Claude Code 세션 도중에 실행했다면 세션을 다시 시작해야 서브에이전트·슬래시 커맨드·권한 규칙이 적용됩니다.",
              ]
            : []),
          "",
          '다음: harness new "<한 줄 요구사항>"',
        ].join("\n"),
      );
    });

  program
    .command("new")
    .description("피처 생성 (request.md, state=spec)")
    .argument("<request>", "한 줄 요구사항")
    .option("--slug <slug>", "ID에 붙일 영문 슬러그(기본: 요구사항에서 추출)")
    .addOption(json)
    .action((request: string, o) => {
      const s = wf.newFeature(ctx(), request, o.slug);
      emit(
        !!o.json,
        { featureId: s.featureId, phase: s.phase },
        () => `✔ ${s.featureId} 생성 (단계: ${s.phase})\n다음: /h-spec`,
      );
    });

  program
    .command("status")
    .description("현재 피처, 단계, 다음에 할 일")
    .addOption(json)
    .action((o) => {
      const s = wf.status(ctx());
      emit(!!o.json, s, () => {
        const L: string[] = [];
        if (s.featureId) {
          L.push(`피처: ${s.featureId}${s.title ? ` — ${s.title}` : ""}`);
          L.push(`단계: ${s.phase}${s.blocked ? ` (재개 시 → ${s.blocked.resumePhase})` : ""}`);
          if (s.blocked) L.push(`막힌 이유: ${s.blocked.reason}`);
          if (s.build && (s.phase === "build" || s.phase === "verify")) {
            L.push(
              `작업: ${s.build.completed.length}/${s.build.total} 완료${s.build.currentTask ? `, 현재 ${s.build.currentTask} (시도 ${s.build.attempts}/${s.build.maxAttempts})` : ""}`,
            );
          }
          if (s.phase === "verify" && s.verify)
            L.push(`리뷰 되돌림: ${s.verify.reviewRounds}/${s.verify.maxReviewRounds}`);
        }
        if (s.warnings.length) L.push("", ...s.warnings);
        L.push("", `다음 할 일 (${s.next.who === "user" ? "사람" : "AI"}): ${s.next.what}`);
        if (s.next.command) L.push(`  → ${s.next.command}`);
        return L.join("\n");
      });
    });

  program
    .command("check")
    .description("산출물의 형식·추적 검증")
    .addArgument(
      new Command()
        .createArgument("<kind>", "spec | design | tests")
        .choices(["spec", "design", "tests"]),
    )
    .addOption(json)
    .action((kind: "spec" | "design" | "tests", o) => {
      const r = wf.check(ctx(), kind);
      if (!r.ok) code = ExitCode.VALIDATION;
      emit(
        !!o.json,
        { kind: r.kind, ok: r.ok, issues: r.issues, trace: r.trace?.rows },
        () =>
          `${r.ok ? "✔" : "✘"} check ${kind}: ${r.ok ? "통과" : "실패"}${r.issues.length ? "\n" + issuesText(r.issues) : ""}`,
      );
    });

  program
    .command("advance")
    .description("현재 단계의 완료 조건을 만족하면 다음 단계로 (게이트 제외)")
    .addOption(json)
    .action(async (o) => {
      const r = await wf.advance(ctx());
      if (!r.ok) code = ExitCode.VALIDATION;
      emit(
        !!o.json,
        r,
        () =>
          `${r.ok ? "✔" : "✘"} ${r.message}${r.issues.length ? "\n" + issuesText(r.issues) : ""}`,
      );
    });

  program
    .command("test")
    .description("러너 실행, 결과 요약, 시도 횟수 기록")
    .option("--task <id>", "작업 ID (기본: 현재 작업)")
    .option("--note <text>", "이번 시도의 원인 가설/메모(시도 기록에 남김)")
    .addOption(json)
    .action(async (o) => {
      const r = await wf.runTests(ctx(), { task: o.task, note: o.note });
      if (!r.ok) code = ExitCode.VALIDATION;
      emit(!!o.json, r, () => {
        const L = [`${r.ok ? "✔" : "✘"} ${r.message}`];
        if (r.result) L.push(`  러너: ${r.result.status}, 로그: ${r.result.rawLogPath}`);
        for (const e of r.result?.errors ?? []) L.push(`  오류: ${e}`);
        const list = r.task ? r.relevant : (r.result?.tests ?? []);
        for (const t of list)
          L.push(
            `  [${t.status}] ${t.name}${t.status === "fail" && t.message ? `\n      ${t.message.split("\n")[0]}` : ""}`,
          );
        if (r.issues.length) L.push(issuesText(r.issues));
        if (r.suggestedCommit) L.push(`  커밋 메시지 제안: ${r.suggestedCommit}`);
        return L.join("\n");
      });
    });

  program
    .command("verify")
    .description("전체 테스트·린트·타입체크·추적·커버리지·리뷰 검사 → report.md")
    .addOption(json)
    .action(async (o) => {
      const r = await wf.verify(ctx());
      if (r.outcome !== "done") code = ExitCode.VALIDATION;
      emit(!!o.json, r, () =>
        [
          `검증 결과: ${r.outcome}`,
          ...r.reasons.map((x) => `  - ${x}`),
          `보고서: .harness/features/${r.featureId}/report.md`,
        ].join("\n"),
      );
    });

  // ── 사람 전용 명령: CLI에만 존재. MCP/서브에이전트에는 노출하지 않는다 ──
  const gate = () =>
    new Command().createArgument("<gate>", "design | tests").choices(["design", "tests"]);
  program
    .command("approve")
    .description(`${HUMAN_ONLY} 게이트 승인`)
    .addArgument(gate())
    .addOption(json)
    .action(async (g: gates.Gate, o) => {
      const h = await humanAction(`${g} 승인`);
      const r = gates.approve(gctx(h.env), g);
      emit(
        !!o.json,
        { phase: r.state.phase, issues: r.issues, warnings: h.warnings },
        () =>
          `✔ ${g} 승인 → ${r.state.phase}${g === "tests" ? " (테스트 잠금 기록: lock.json)" : ""}${r.issues.length ? "\n" + issuesText(r.issues) : ""}${warnText(h.warnings)}`,
      );
    });
  program
    .command("reject")
    .description(`${HUMAN_ONLY} 게이트 반려`)
    .addArgument(gate())
    .requiredOption("--reason <text>", "반려 사유")
    .addOption(json)
    .action(async (g: gates.Gate, o) => {
      const h = await humanAction(`${g} 반려`);
      const s = gates.reject(gctx(h.env), g, o.reason);
      emit(
        !!o.json,
        { phase: s.phase, warnings: h.warnings },
        () => `✔ ${g} 반려 → ${s.phase} (사유: ${g}.feedback.md)${warnText(h.warnings)}`,
      );
    });
  program
    .command("unlock")
    .description(`${HUMAN_ONLY} 테스트 잠금 해제 → 게이트②로 (build/verify/blocked 단계에서만)`)
    .addArgument(new Command().createArgument("<what>", "tests").choices(["tests"]))
    .requiredOption("--reason <text>", "해제 사유")
    .addOption(json)
    .action(async (_w: string, o) => {
      const h = await humanAction("테스트 잠금 해제");
      const s = gates.unlockTests(gctx(h.env), o.reason);
      emit(
        !!o.json,
        { phase: s.phase, warnings: h.warnings },
        () =>
          `✔ 테스트 잠금 해제 → ${s.phase}. 테스트를 고친 뒤 'harness approve tests'${warnText(h.warnings)}`,
      );
    });
  program
    .command("resume")
    .description(`${HUMAN_ONLY} blocked 해제 (사유 해결 후)`)
    .addOption(json)
    .action(async (o) => {
      const h = await humanAction("재개(resume)");
      const s = gates.resume(gctx(h.env));
      emit(
        !!o.json,
        { phase: s.phase, warnings: h.warnings },
        () => `✔ 재개 → ${s.phase}${warnText(h.warnings)}`,
      );
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return code;
  } catch (e) {
    if (e instanceof CommanderError) {
      if (
        e.code === "commander.helpDisplayed" ||
        e.code === "commander.version" ||
        e.exitCode === 0
      )
        return ExitCode.OK;
      return ExitCode.USAGE;
    }
    if (e instanceof HarnessError) {
      const asJson = argv.includes("--json");
      if (asJson)
        io.out(
          JSON.stringify({ error: e.message, exitCode: e.exitCode, issues: e.issues }, null, 2),
        );
      else io.err(`✘ ${e.message}${e.issues.length ? "\n" + issuesText(e.issues) : ""}`);
      return e.exitCode;
    }
    io.err(`✘ 내부 오류: ${(e as Error).stack ?? e}`);
    return ExitCode.INTERNAL;
  }
}

async function askYesNo(q: string, defaultYes = true): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(q)).trim().toLowerCase();
    return (defaultYes && a === "") || a === "y" || a === "yes";
  } finally {
    rl.close();
  }
}

async function askLine(q: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(q);
  } finally {
    rl.close();
  }
}

const isMain = (() => {
  try {
    return (
      process.argv[1] &&
      fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

if (isMain) {
  run(process.argv.slice(2), {
    cwd: process.cwd(),
    out: (s) => process.stdout.write(s + "\n"),
    err: (s) => process.stderr.write(s + "\n"),
    env: process.env,
  }).then((c) => process.exit(c));
}
