import { describe, it, expect } from "vitest";
import { copyFixture, fixtureFile, fixedClock, write, VALID_SPEC } from "../helpers.js";
import { emptyIndex, writeIndex, createFeature } from "../../src/core/feature.js";
import { readState, writeState } from "../../src/core/state.js";
import { transition } from "../../src/core/transitions.js";
import { approve, reject, resume, unlockTests, type GateContext } from "../../src/core/gates.js";
import { loadConfig } from "../../src/core/config.js";
import { createRunner } from "../../src/core/runners/index.js";
import { readLock } from "../../src/core/lock.js";
import { featureFile } from "../../src/core/paths.js";
import fs from "node:fs";
import { ExitCode } from "../../src/core/errors.js";

const SPEC = VALID_SPEC.replace("틀린 비밀번호는 거부한다", "음수도 더한다");
const DESIGN = "# 설계\n## 구조\n## 모듈\n## 인터페이스\n## 데이터 모델\n## 에러 처리\n## 의존성\n";
const TASKS = `test_files:
  - tests/calc.test.ts

## T-001: add 구현
- covers: AC-001, AC-002
- files: src/calc.ts
- done_when: 테스트 통과
`;

function setup(): { ctx: GateContext; id: string } {
  const root = copyFixture("vitest-sample");
  writeIndex(root, emptyIndex());
  const s = createFeature(root, "add 함수", fixedClock);
  const config = loadConfig(root);
  write(root, `.harness/features/${s.featureId}/spec.md`, SPEC);
  write(root, `.harness/features/${s.featureId}/design.md`, DESIGN);
  write(root, `.harness/features/${s.featureId}/tasks.md`, TASKS);
  write(root, "tests/calc.test.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
  return {
    ctx: { root, config, runner: createRunner(config), clock: fixedClock },
    id: s.featureId,
  };
}

function moveTo(ctx: GateContext, id: string, phases: Parameters<typeof transition>[1][]) {
  let s = readState(ctx.root, id);
  for (const p of phases) s = transition(s, p, { actor: "ai", clock: fixedClock });
  writeState(ctx.root, s);
}

describe("gates", () => {
  it("게이트 단계가 아니면 approve를 거부한다", () => {
    const { ctx } = setup();
    expect(() => approve(ctx, "design")).toThrow(/design_review/);
  });

  it("approve design → tests, reject는 사유를 feedback 파일에 남긴다", () => {
    const { ctx, id } = setup();
    moveTo(ctx, id, ["design", "design_review"]);
    const st = reject(ctx, "design", "모듈 경계가 불명확");
    expect(st.phase).toBe("design");
    expect(fs.readFileSync(featureFile(ctx.root, id, "design.feedback.md"), "utf8")).toContain(
      "모듈 경계가 불명확",
    );
    moveTo(ctx, id, ["design_review"]);
    const r = approve(ctx, "design");
    expect(r.state.phase).toBe("tests");
    expect(r.state.approvals.design).toEqual({ at: fixedClock(), by: "user" });
  });

  it("approve tests는 잠금을 기록하고, 변조되면 resume을 거부한다", () => {
    const { ctx, id } = setup();
    moveTo(ctx, id, ["design", "design_review"]);
    approve(ctx, "design");
    moveTo(ctx, id, ["tests_review"]);
    const r = approve(ctx, "tests");
    expect(r.state.phase).toBe("build");
    expect(r.state.build.currentTask).toBe("T-001");
    expect(Object.keys(readLock(ctx.root, id)!.files)).toEqual(["tests/calc.test.ts"]);

    // 구현 중 테스트를 약화시킨 상황
    write(ctx.root, "tests/calc.test.ts", "// weakened\n");
    let s = readState(ctx.root, id);
    s = transition(s, "blocked", { actor: "ai", clock: fixedClock, blockedReason: "잠금 불일치" });
    writeState(ctx.root, s);
    expect(() => resume(ctx)).toThrow(/잠긴 테스트 파일이 바뀌었습니다/);

    // 사람이 잠금 해제 → 게이트②로
    const u = unlockTests(ctx, "AC-002 테스트 수정 필요");
    expect(u.phase).toBe("tests_review");
    expect(u.approvals.tests).toBeNull();
    expect(readLock(ctx.root, id)).toBeNull();
  });

  it("tests 단계에서는 unlock tests를 거부하고 단계를 바꾸지 않는다", () => {
    const { ctx, id } = setup();
    moveTo(ctx, id, ["design", "design_review"]);
    approve(ctx, "design");
    expect(readState(ctx.root, id).phase).toBe("tests");
    expect(() => unlockTests(ctx, "x")).toThrow(
      expect.objectContaining({ exitCode: ExitCode.USAGE }),
    );
    const s = readState(ctx.root, id);
    expect(s.phase).toBe("tests");
    expect(fs.existsSync(featureFile(ctx.root, id, "tests.feedback.md"))).toBe(false);
  });

  it("검증 오류가 있으면 approve tests를 거부한다", () => {
    const { ctx, id } = setup();
    moveTo(ctx, id, ["design", "design_review"]);
    approve(ctx, "design");
    moveTo(ctx, id, ["tests_review"]);
    write(
      ctx.root,
      "tests/calc.test.ts",
      fixtureFile("vitest-sample", "calc.test.ts.txt").replace("// AC-002", ""),
    );
    expect(() => approve(ctx, "tests")).toThrow(/테스트 검증 오류/);
  });
});
