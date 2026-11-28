/* eslint-disable @typescript-eslint/no-explicit-any -- CLI JSON 출력을 느슨하게 검사 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { run } from "../../src/cli/index.js";
import { PytestRunner } from "../../src/core/runners/pytest.js";
import { VitestRunner } from "../../src/core/runners/vitest.js";
import { loadConfig, parseConfig } from "../../src/core/config.js";
import { repoPathFromWorkdir } from "../../src/core/paths.js";
import { HarnessError } from "../../src/core/errors.js";
import { copyFixture, fixtureFile, fixedClock, tmpDir, write } from "../helpers.js";

const CMD =
  "python3 -m pytest -q -p no:cacheprovider -o junit_family=xunit1 --junitxml=../.harness/tmp/junit.xml";

function cli(root: string) {
  return async (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, {
      cwd: root,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      clock: fixedClock,
      isTTY: true,
      env: {},
    });
    const stdout = out.join("\n");
    let json: any = null;
    try {
      json = JSON.parse(stdout);
    } catch {
      /* 텍스트 */
    }
    return { code, stdout, stderr: err.join("\n"), json };
  };
}

describe("project.root 설정", () => {
  const base = (root: string) => `version: 1
project:
  name: x
  root: ${root}
runner: pytest
commands:
  test: "pytest --junitxml=a.xml"
`;
  it("기본값은 '.'이고, 끝의 /는 정규화한다", () => {
    expect(parseConfig(base(".")).config!.project.root).toBe(".");
    expect(parseConfig(base("backend/")).config!.project.root).toBe("backend");
    expect(parseConfig(base("./backend")).config!.project.root).toBe("backend");
    const noRoot = base(".").replace("  root: .\n", "");
    expect(parseConfig(noRoot).config!.project.root).toBe(".");
  });

  it.each(["/abs/backend", "../other"])("%s는 줄 번호가 있는 오류", (p) => {
    const { config, issues } = parseConfig(base(p));
    expect(config).toBeNull();
    expect(issues[0]).toMatchObject({ line: 4, message: expect.stringContaining("project.root") });
  });

  it("없는 폴더, 안에 .harness/가 있는 폴더는 loadConfig 오류(줄 번호 포함)", () => {
    const root = tmpDir();
    write(root, "harness.yaml", base("backend"));
    const err = (() => {
      try {
        loadConfig(root);
      } catch (e) {
        return e as HarnessError;
      }
    })()!;
    expect(err.issues[0]).toMatchObject({
      line: 4,
      message: expect.stringContaining("폴더가 없습니다"),
    });
    fs.mkdirSync(path.join(root, "backend/.harness"), { recursive: true });
    expect(() => loadConfig(root)).toThrow(HarnessError);
    fs.rmSync(path.join(root, "backend/.harness"), { recursive: true });
    expect(loadConfig(root).project.root).toBe("backend");
  });

  it("repoPathFromWorkdir: 합친 결과가 저장소 안이면 .. 허용", () => {
    expect(repoPathFromWorkdir("backend", "../.harness/tmp/j.xml")).toBe(".harness/tmp/j.xml");
    expect(repoPathFromWorkdir(".", ".harness/tmp/j.xml")).toBe(".harness/tmp/j.xml");
    expect(repoPathFromWorkdir("backend", "../../x.xml")).toBeNull();
    expect(repoPathFromWorkdir("backend", "/tmp/x.xml")).toBeNull();
  });
});

describe("PytestRunner + project.root", () => {
  it("workdir에서 실행하고 결과 file은 저장소 루트 기준. 루트 테스트는 실행되지 않는다", async () => {
    const root = copyFixture("pytest-subdir");
    const r = await new PytestRunner(CMD).run({
      cwd: root,
      workdir: "backend",
      logPath: "run.log",
    });
    expect(r.status).toBe("pass");
    expect(r.tests.map((t) => t.file)).toEqual(["backend/tests/test_x.py"]);
    expect(fs.existsSync(path.join(root, "run.log"))).toBe(true); // 로그는 루트
    expect(fs.existsSync(path.join(root, ".harness/tmp/junit.xml"))).toBe(true);
    expect(fs.existsSync(path.join(root, "backend/.harness"))).toBe(false);
  });

  it("xunit1이 아니어도(classname) workdir 안에서 찾는다", async () => {
    const root = copyFixture("pytest-subdir");
    const r = await new PytestRunner(CMD.replace("-o junit_family=xunit1 ", "")).run({
      cwd: root,
      workdir: "backend",
      logPath: "run.log",
    });
    expect(r.tests.map((t) => t.file)).toEqual(["backend/tests/test_x.py"]);
  });

  it("pytest rootdir가 project.root와 다르면(backend에 ini 없음) 오류로 안내한다", async () => {
    const root = copyFixture("pytest-subdir");
    fs.rmSync(path.join(root, "backend/pytest.ini"));
    const r = await new PytestRunner(CMD).run({
      cwd: root,
      workdir: "backend",
      logPath: "run.log",
    });
    expect(r.status).toBe("error");
    expect(r.errors.join("\n")).toContain("pytest rootdir가 project.root와 다른지 확인하세요");
  });
});

describe("VitestRunner + project.root", () => {
  it("workdir에서 실행하고 --outputFile은 workdir 기준, file은 루트 기준", async () => {
    const root = tmpDir();
    const src = copyFixture("vitest-sample");
    fs.cpSync(src, path.join(root, "web"), { recursive: true, verbatimSymlinks: true });
    fs.rmSync(path.join(root, "web/harness.yaml"));
    const r = await new VitestRunner(
      "npx vitest run --reporter=json --outputFile=../.harness/tmp/vitest.json",
    ).run({ cwd: root, workdir: "web", logPath: "run.log" });
    expect(r.status).toBe("pass");
    expect(r.tests.map((t) => t.file)).toEqual(["web/tests/existing.test.ts"]);
    expect(fs.existsSync(path.join(root, ".harness/tmp/vitest.json"))).toBe(true);
  });
});

describe("CLI 흐름 (project.root: backend)", () => {
  it("red → 승인(잠금) → green → verify 통과", async () => {
    const root = copyFixture("pytest-subdir");
    const h = cli(root);
    expect((await h("init", "--yes")).code).toBe(0); // 기존 harness.yaml 유지
    const fid = (await h("new", "add", "--json")).json.featureId;
    const fdir = `.harness/features/${fid}`;
    write(
      root,
      `${fdir}/spec.md`,
      `# 덧셈

## 배경/목표
덧셈.

## 범위 밖 (Non-goals)
- 곱셈

## 완료 조건
### AC-001: 두 양수를 더한다
- Given: 1, 2
- When: add
- Then: 3

### AC-002: 음수도 더한다
- Given: -1, -2
- When: add
- Then: -3
`,
    );
    write(
      root,
      `${fdir}/design.md`,
      "# 설계\n## 구조\nbackend/calc.py\n## 모듈\ncalc\n## 인터페이스\nadd(a, b)\n## 데이터 모델\n없음\n## 에러 처리\n없음\n## 의존성\n없음\n",
    );
    write(
      root,
      `${fdir}/tasks.md`,
      `test_files:
  - backend/tests/test_calc.py

## T-001: add
- covers: AC-001, AC-002
- files: backend/calc.py
- done_when: 테스트 통과
`,
    );
    expect((await h("advance")).code).toBe(0);
    const d = await h("check", "design", "--json");
    expect(d.json.issues.filter((i: any) => /tests.dir/.test(i.message))).toEqual([]);
    expect((await h("advance")).code).toBe(0);
    expect((await h("approve", "design")).code).toBe(0);
    write(root, "backend/tests/test_calc.py", fixtureFile("pytest-subdir", "test_calc.py.txt"));
    const red = await h("test", "--json");
    expect(red.json.message).toBe("전부 red 확인");
    expect(red.json.result.tests.every((t: any) => t.file === "backend/tests/test_calc.py")).toBe(
      true,
    );
    expect((await h("advance")).code).toBe(0);
    expect((await h("approve", "tests")).code).toBe(0);
    const lock = JSON.parse(fs.readFileSync(path.join(root, fdir, "lock.json"), "utf8"));
    expect(Object.keys(lock.files)).toEqual(["backend/tests/test_calc.py"]);
    write(root, "backend/calc.py", "def add(a, b):\n    return a + b\n");
    expect((await h("test", "--json")).json.taskPassed).toBe(true);
    expect((await h("advance")).code).toBe(0);
    write(root, `${fdir}/review.md`, "round: 1\n- [minor] 없음\n");
    const v = await h("verify", "--json");
    expect(v.json.reasons).toEqual([]);
    expect(v.json.outcome).toBe("done");
    expect(v.json.tests.total).toBe(4); // 루트 tests/test_x.py는 실행되지 않음
    expect(fs.existsSync(path.join(root, "backend/.harness"))).toBe(false);
  });
});
