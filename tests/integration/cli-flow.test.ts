/* eslint-disable @typescript-eslint/no-explicit-any -- 테스트에서 CLI JSON 출력을 느슨하게 검사 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { run } from "../../src/cli/index.js";
import { copyFixture, fixtureFile, fixedClock, write } from "../helpers.js";

function cli(root: string) {
  return async (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, {
      cwd: root,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      clock: fixedClock,
      isTTY: false,
    });
    const stdout = out.join("\n");
    let json: any = null;
    try {
      json = JSON.parse(stdout);
    } catch {
      /* 텍스트 출력 */
    }
    return { code, stdout, stderr: err.join("\n"), json };
  };
}

const SPEC = `# 덧셈

## 배경/목표
계산기 덧셈.

## 범위 밖 (Non-goals)
- 곱셈

## 완료 조건
### AC-001: 두 양수를 더한다
- Given: 두 양수 1, 2
- When: add를 호출하면
- Then: 3을 반환한다

### AC-002: 음수도 더한다
- Given: 두 음수 -1, -2
- When: add를 호출하면
- Then: -3을 반환한다
`;
const DESIGN = `# 설계
## 구조
src/calc.ts 하나.
## 모듈
calc.
## 인터페이스
add(a: number, b: number): number
## 데이터 모델
없음.
## 에러 처리
없음.
## 의존성
없음.
`;
const TASKS = `test_files:
  - tests/calc.test.ts

## T-001: 양수 덧셈
- covers: AC-001
- files: src/calc.ts
- done_when: AC-001 테스트 통과

## T-002: 음수 덧셈
- covers: AC-002
- files: src/calc.ts
- done_when: AC-002 테스트 통과
`;

async function setupToBuild() {
  const root = copyFixture("vitest-sample");
  fs.rmSync(path.join(root, "harness.yaml"));
  const h = cli(root);
  expect((await h("init", "--runner", "vitest", "--yes")).code).toBe(0);
  const n = await h("new", "add function for calculator", "--json");
  const fid = n.json.featureId as string;
  const fdir = `.harness/features/${fid}`;
  write(root, `${fdir}/spec.md`, SPEC);
  expect((await h("advance")).code).toBe(0);
  write(root, `${fdir}/design.md`, DESIGN);
  write(root, `${fdir}/tasks.md`, TASKS);
  expect((await h("advance")).code).toBe(0);
  expect((await h("approve", "design")).code).toBe(0);
  write(root, "tests/calc.test.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
  expect((await h("advance")).code).toBe(0);
  expect((await h("approve", "tests")).code).toBe(0);
  return { root, h, fid, fdir };
}

describe("CLI 전체 흐름 (vitest 샘플)", () => {
  it("init → new → check → approve design → tests → approve tests → build → verify → done", async () => {
    const root = copyFixture("vitest-sample");
    fs.rmSync(path.join(root, "harness.yaml"));
    const h = cli(root);

    // init: 비대화형에서 --yes 없으면 확인 요청(사용 오류)
    expect((await h("init", "--runner", "vitest")).code).toBe(2);
    const init = await h("init", "--runner", "vitest", "--yes", "--json");
    expect(init.code).toBe(0);
    expect(fs.readFileSync(path.join(root, "harness.yaml"), "utf8")).toContain(
      "--outputFile=.harness/tmp/vitest.json",
    );
    expect(fs.readFileSync(path.join(root, ".gitignore"), "utf8")).toContain(".harness/tmp/");

    const st0 = await h("status", "--json");
    expect(st0.json.next).toMatchObject({ who: "user" });

    const n = await h("new", "add function for calculator", "--json");
    expect(n.json).toEqual({ featureId: "F-001-add-function-for-calculator", phase: "spec" });
    const fid = n.json.featureId;
    const fdir = `.harness/features/${fid}`;
    expect((await h("new", "another")).code).toBe(2); // active 피처는 하나만

    // spec
    expect((await h("check", "spec")).code).toBe(1);
    write(root, `${fdir}/spec.md`, SPEC.replace("- Then: 3을 반환한다\n", ""));
    const bad = await h("check", "spec", "--json");
    expect(bad.code).toBe(1);
    expect(bad.json.issues[0]).toMatchObject({
      line: 10,
      message: expect.stringContaining("Then"),
    });
    write(root, `${fdir}/spec.md`, SPEC);
    expect((await h("check", "spec")).code).toBe(0);
    expect((await h("advance", "--json")).json).toMatchObject({
      ok: true,
      from: "spec",
      to: "design",
    });

    // design
    write(root, `${fdir}/design.md`, DESIGN);
    write(root, `${fdir}/tasks.md`, TASKS.replace("- covers: AC-002", "- covers: AC-001"));
    const dbad = await h("check", "design", "--json");
    expect(dbad.code).toBe(1);
    expect(dbad.json.issues.map((i: any) => i.message)).toContain(
      "AC-002: 어떤 작업에도 연결되지 않았습니다",
    );
    write(root, `${fdir}/tasks.md`, TASKS);
    expect((await h("advance")).code).toBe(0);

    // 게이트①: advance로는 통과 불가
    const gate = await h("advance", "--json");
    expect(gate.code).toBe(1);
    expect(gate.json.message).toContain("approve design");
    expect((await h("approve", "tests")).code).toBe(2);
    expect((await h("approve", "design")).code).toBe(0);

    // tests: 전부 red 확인
    write(root, "tests/calc.test.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
    const red = await h("test", "--json");
    expect(red.code).toBe(0);
    expect(red.json.message).toBe("전부 red 확인");
    expect((await h("advance")).code).toBe(0);
    expect((await h("status", "--json")).json.phase).toBe("tests_review");

    // 게이트②: 승인 → 잠금
    expect((await h("approve", "tests")).code).toBe(0);
    expect(fs.existsSync(path.join(root, fdir, "lock.json"))).toBe(true);

    // build: 구현 전 실패 → 구현 → 통과
    const a1 = await h("test", "--note", "아직 구현 안 함", "--json");
    expect(a1.code).toBe(1);
    expect(a1.json).toMatchObject({ task: "T-001", attempt: 1, taskPassed: false });
    expect(fs.existsSync(path.join(root, fdir, "attempts/T-001-a1.log"))).toBe(true);
    expect(fs.readFileSync(path.join(root, fdir, "attempts/T-001.md"), "utf8")).toContain(
      "아직 구현 안 함",
    );
    expect((await h("advance")).code).toBe(1); // 남은 작업 있음

    write(
      root,
      "src/calc.ts",
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    const a2 = await h("test", "--json");
    expect(a2.json).toMatchObject({
      task: "T-001",
      attempt: 2,
      taskPassed: true,
      suggestedCommit: `${fid} T-001: 양수 덧셈`,
    });
    const t2 = await h("test", "--json");
    expect(t2.json).toMatchObject({ task: "T-002", attempt: 1, taskPassed: true });
    expect((await h("advance")).code).toBe(0);

    // verify: 기계 검사 통과 → 교차 리뷰 필요
    const v1 = await h("verify", "--json");
    expect(v1.code).toBe(1);
    expect(v1.json.outcome).toBe("needs_review");
    expect(v1.json.tests).toMatchObject({ status: "pass", total: 3 }); // 회귀 테스트 포함
    expect(fs.readFileSync(path.join(root, fdir, "report.md"), "utf8")).toContain("교차 리뷰 필요");

    // 리뷰 blocker → build로 되돌림
    write(
      root,
      `${fdir}/review.md`,
      "round: 1\n\n- [blocker] 오버플로 처리 없음\n- [minor] 이름\n",
    );
    const v2 = await h("verify", "--json");
    expect(v2.json.outcome).toBe("back_to_build");
    expect((await h("status", "--json")).json.phase).toBe("build");
    expect((await h("advance")).code).toBe(0);

    // 옛 라운드 review.md는 무시
    expect((await h("verify", "--json")).json.outcome).toBe("needs_review");
    write(root, `${fdir}/review.md`, "round: 2\n\n- [minor] 주석 추가 권장\n");
    const v3 = await h("verify", "--json");
    expect(v3.code).toBe(0);
    expect(v3.json.outcome).toBe("done");
    const st = await h("status", "--json");
    expect(st.json.phase).toBe("done");
    expect(st.json.next.who).toBe("user");

    // NFR-2: 같은 파일 상태 → 같은 status
    expect((await h("status", "--json")).stdout).toBe(st.stdout);
    // NFR-1: 상태 파일에 절대경로가 없다
    for (const f of ["state.json", "lock.json", "report.md"]) {
      expect(fs.readFileSync(path.join(root, fdir, f), "utf8")).not.toContain(root);
    }
  });

  it("build 중 잠긴 테스트를 바꾸면 blocked, resume은 거부, unlock은 게이트②로", async () => {
    const { root, h } = await setupToBuild();
    write(root, "tests/calc.test.ts", "// 약화된 테스트\n");
    const r = await h("test", "--json");
    expect(r.code).toBe(1);
    expect(r.json.phase).toBe("blocked");
    expect((await h("status", "--json")).json.blocked.reason).toContain("tests/calc.test.ts");
    const res = await h("resume");
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("잠긴 테스트 파일이 바뀌었습니다");
    expect((await h("unlock", "tests")).code).toBe(2); // --reason 필수
    expect((await h("unlock", "tests", "--reason", "테스트 재작성")).code).toBe(0);
    expect((await h("status", "--json")).json.phase).toBe("tests_review");
  });

  it("maxAttempts에 도달하면 blocked, resume하면 시도 예산이 다시 생긴다", async () => {
    const { h } = await setupToBuild();
    for (let i = 1; i <= 2; i++) expect((await h("test", "--json")).json.phase).toBe("build");
    const last = await h("test", "--json");
    expect(last.json.phase).toBe("blocked");
    expect(last.json.message).toContain("최대 시도 횟수");
    expect((await h("test")).code).toBe(2); // blocked 상태에서는 사용 불가
    expect((await h("resume")).code).toBe(0);
    expect((await h("status", "--json")).json.build).toMatchObject({
      currentTask: "T-001",
      attempts: 0,
    });
  });

  it("test-change-request.md가 있으면 advance가 blocked로 보낸다", async () => {
    const { root, h, fdir } = await setupToBuild();
    write(root, `${fdir}/test-change-request.md`, "AC-002 테스트의 기대값이 틀림\n");
    expect((await h("status", "--json")).json.next.who).toBe("user");
    const a = await h("advance", "--json");
    expect(a.json.to).toBe("blocked");
    expect((await h("resume")).stderr).toContain("test-change-request.md");
  });

  it("tests 단계에서 구문 오류 테스트는 advance 불가(실패가 아니라 오류)", async () => {
    const root = copyFixture("vitest-sample");
    const h = cli(root);
    await h("init", "--yes", "--runner", "vitest");
    const fid = (await h("new", "x", "--json")).json.featureId;
    const fdir = `.harness/features/${fid}`;
    write(root, `${fdir}/spec.md`, SPEC);
    await h("advance");
    write(root, `${fdir}/design.md`, DESIGN);
    write(root, `${fdir}/tasks.md`, TASKS);
    await h("advance");
    await h("approve", "design");
    write(
      root,
      "tests/calc.test.ts",
      '// AC-001 AC-002\nimport { it } from "vitest";\nit("AC-001 AC-002", () => {\n',
    );
    const a = await h("advance", "--json");
    expect(a.code).toBe(1);
    expect(a.json.message).toContain("오류");
  });

  it("알 수 없는 명령/옵션은 종료 코드 2", async () => {
    const h = cli(copyFixture("vitest-sample"));
    expect((await h("frobnicate")).code).toBe(2);
    expect((await h("check", "nope")).code).toBe(2);
  });
});

describe("CLI 흐름 (pytest 샘플)", () => {
  it("init 감지 → red → 구현 → verify done", async () => {
    const root = copyFixture("pytest-sample");
    fs.rmSync(path.join(root, "harness.yaml"));
    const h = cli(root);
    const init = await h("init", "--yes", "--json");
    expect(init.json.detected.runner).toBe("pytest");
    const fid = (await h("new", "add", "--json")).json.featureId;
    const fdir = `.harness/features/${fid}`;
    write(root, `${fdir}/spec.md`, SPEC);
    write(root, `${fdir}/design.md`, DESIGN);
    write(
      root,
      `${fdir}/tasks.md`,
      TASKS.replace("tests/calc.test.ts", "tests/test_calc.py").replaceAll(
        "src/calc.ts",
        "calc.py",
      ),
    );
    await h("advance");
    await h("advance");
    await h("approve", "design");
    write(root, "tests/test_calc.py", fixtureFile("pytest-sample", "test_calc.py.txt"));
    expect((await h("advance")).code).toBe(0);
    await h("approve", "tests");
    write(root, "calc.py", "def add(a, b):\n    return a + b\n");
    expect((await h("test", "--json")).json.taskPassed).toBe(true);
    expect((await h("test", "--json")).json.taskPassed).toBe(true);
    await h("advance");
    write(root, `${fdir}/review.md`, "round: 1\n- [major] 타입 힌트\n");
    const v = await h("verify", "--json");
    expect(v.json.outcome).toBe("done");
  });
});
