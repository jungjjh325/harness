import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { VitestRunner, extractJson, outputFileFromCommand } from "../../src/core/runners/vitest.js";
import { PytestRunner, junitPathFromCommand } from "../../src/core/runners/pytest.js";
import { parseJUnit } from "../../src/core/runners/junit.js";
import { copyFixture, fixtureFile, write } from "../helpers.js";
import { evaluateRed } from "../../src/core/gates.js";

const VITEST_CMD = "npx vitest run --reporter=json --outputFile=.harness/tmp/vitest.json";
const PYTEST_CMD = "python3 -m pytest -q -p no:cacheprovider --junitxml=.harness/tmp/junit.xml";

describe("VitestRunner", () => {
  it("scanSource는 이름과 바로 위 주석에서 AC ID를 찾는다", () => {
    const r = new VitestRunner(VITEST_CMD);
    const found = r.scanSource("t.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
    expect(found).toEqual([
      { file: "t.ts", name: "AC-001: 두 양수를 더한다", line: 5, acIds: ["AC-001"] },
      { file: "t.ts", name: "음수도 더한다", line: 10, acIds: ["AC-002"] },
    ]);
  });

  it("구현 전에는 fail(red), 구현 후에는 pass. 원본 로그를 남긴다", async () => {
    const root = copyFixture("vitest-sample");
    write(root, "tests/calc.test.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
    const runner = new VitestRunner(VITEST_CMD);
    const red = await runner.run({
      cwd: root,
      files: ["tests/calc.test.ts"],
      logPath: ".harness/tmp/red.log",
    });
    expect(red.status).toBe("fail");
    expect(red.tests.map((t) => [t.acIds, t.status])).toEqual([
      [["AC-001"], "fail"],
      [["AC-002"], "fail"],
    ]);
    expect(red.tests[0].message).toContain("not implemented");
    expect(fs.existsSync(path.join(root, red.rawLogPath))).toBe(true);
    expect(evaluateRed(red)).toEqual({ ok: true, issues: [] });

    write(root, "src/calc.ts", "export function add(a: number, b: number) { return a + b; }\n");
    const green = await runner.run({ cwd: root, logPath: ".harness/tmp/green.log" });
    expect(green.status).toBe("pass");
    expect(green.tests).toHaveLength(3); // 기존 테스트 포함
    const warn = evaluateRed(green);
    expect(warn.ok).toBe(true);
    expect(warn.issues.every((i) => i.severity === "warning")).toBe(true);
  });

  it("구문 오류는 fail이 아니라 error", async () => {
    const root = copyFixture("vitest-sample");
    write(root, "tests/broken.test.ts", 'import { it } from "vitest";\nit("AC-001: x", () => {\n');
    const r = await new VitestRunner(VITEST_CMD).run({
      cwd: root,
      files: ["tests/broken.test.ts"],
      logPath: "x.log",
    });
    expect(r.status).toBe("error");
    expect(r.errors[0]).toContain("tests/broken.test.ts");
    expect(evaluateRed(r).ok).toBe(false);
  });

  it("JSON 출력이 없으면 error", async () => {
    const root = copyFixture("vitest-sample");
    const r = await new VitestRunner("echo hello").run({ cwd: root, logPath: "x.log" });
    expect(r.status).toBe("error");
  });

  it("타임아웃은 error", async () => {
    const root = copyFixture("vitest-sample");
    const r = await new VitestRunner("sleep 5").run({
      cwd: root,
      logPath: "x.log",
      timeoutMs: 300,
    });
    expect(r.status).toBe("error");
    expect(r.errors[0]).toContain("시간 초과");
  });

  it("outputFile 경로를 명령에서 읽는다", () => {
    expect(outputFileFromCommand(VITEST_CMD)).toBe(".harness/tmp/vitest.json");
    expect(outputFileFromCommand("npx vitest run --outputFile.json=out/r.json")).toBe("out/r.json");
  });

  it("extractJson은 앞뒤 잡음을 무시한다", () => {
    expect(extractJson('warn\n{"testResults":[]}\n')).toEqual({ testResults: [] });
    expect(extractJson("nothing")).toBeNull();
  });
});

describe("PytestRunner", () => {
  it("junitxml 경로를 명령에서 읽는다", () => {
    expect(junitPathFromCommand(PYTEST_CMD)).toBe(".harness/tmp/junit.xml");
    expect(junitPathFromCommand("pytest")).toBeNull();
  });

  it("scanSource는 test_ac_001 이름, 데코레이터 위 주석을 인식한다", () => {
    const found = new PytestRunner(PYTEST_CMD).scanSource(
      "t.py",
      fixtureFile("pytest-sample", "test_calc.py.txt"),
    );
    expect(found.map((f) => [f.name, f.line, f.acIds])).toEqual([
      ["test_ac_001_adds_two_positives", 5, ["AC-001"]],
      ["test_negative", 11, ["AC-002"]],
    ]);
  });

  it("parseJUnit: failure/error/skipped와 엔티티를 처리한다", () => {
    const cases = parseJUnit(`<testsuite>
<testcase classname="tests.test_a" name="test_ok" time="0"/>
<testcase classname="tests.test_a" name="test_bad"><failure message="assert 1 == 2">long &amp; trace</failure></testcase>
<testcase classname="" name="tests.test_b"><error message="collection failure">x</error></testcase>
<testcase classname="tests.test_a" name="test_s"><skipped message="skip"/></testcase>
</testsuite>`);
    expect(cases.map((c) => c.outcome)).toEqual(["pass", "fail", "error", "skip"]);
    expect(cases[1].message).toBe("assert 1 == 2\nlong & trace");
  });

  it("red → green, 파라미터 테스트 포함", async () => {
    const root = copyFixture("pytest-sample");
    write(root, "tests/test_calc.py", fixtureFile("pytest-sample", "test_calc.py.txt"));
    const runner = new PytestRunner(PYTEST_CMD);
    const red = await runner.run({ cwd: root, files: ["tests/test_calc.py"], logPath: "red.log" });
    expect(red.status).toBe("fail");
    expect(red.tests.map((t) => [t.name, t.acIds, t.status])).toEqual([
      ["test_ac_001_adds_two_positives", ["AC-001"], "fail"],
      ["test_negative[-1--2--3]", ["AC-002"], "fail"],
      ["test_negative[-5-0--5]", ["AC-002"], "fail"],
    ]);
    write(root, "calc.py", "def add(a, b):\n    return a + b\n");
    const green = await runner.run({ cwd: root, logPath: "green.log" });
    expect(green.status).toBe("pass");
    expect(green.tests).toHaveLength(4);
  });

  it("구문 오류(수집 실패)는 error", async () => {
    const root = copyFixture("pytest-sample");
    write(root, "tests/test_broken.py", "def test_ac_001(:\n    pass\n");
    const r = await new PytestRunner(PYTEST_CMD).run({
      cwd: root,
      files: ["tests/test_broken.py"],
      logPath: "x.log",
    });
    expect(r.status).toBe("error");
  });
});
