import { describe, it, expect } from "vitest";
import { errorHints, matchModuleToFiles } from "../../src/core/hints.js";
import { summarizeError } from "../../src/core/runners/pytest.js";
import { clipMessage, parseJUnit } from "../../src/core/runners/junit.js";
import { PytestRunner } from "../../src/core/runners/pytest.js";
import { copyFixture, write } from "../helpers.js";

const FILES = ["app/services/diary.py", "src/calc.ts"];
const msg = (e: string) => errorHints([e], FILES).map((i) => i.message);

describe("수집 오류 안내", () => {
  it("ModuleNotFoundError + tasks.md files 대응 → stub 안내(파일 표시)", () => {
    const h = errorHints(
      [
        "tests/test_a.py::tests.test_a: 실행 오류: collection failure: ModuleNotFoundError: No module named 'app.services.diary'",
      ],
      FILES,
    );
    expect(h).toEqual([
      expect.objectContaining({
        file: "app/services/diary.py",
        message: expect.stringContaining("빈 stub"),
      }),
    ]);
    expect(matchModuleToFiles("app", FILES)).toBe("app/services/diary.py");
    expect(matchModuleToFiles("services.diary", ["backend/app/services/diary.py"])).toBe(
      "backend/app/services/diary.py",
    );
  });

  it("ModuleNotFoundError + 대응 없음 → 설치/pythonpath/project.root 확인", () => {
    expect(msg("ModuleNotFoundError: No module named 'requests'")[0]).toContain(
      "pythonpath / project.root",
    );
  });

  it("ImportError: cannot import name → 그 이름의 stub 추가", () => {
    expect(
      msg("ImportError: cannot import name 'save' from 'app.util' (app/util.py)")[0],
    ).toContain("'app.util' 모듈에 'save' 이름의 stub");
  });

  it("failed on setup → fixture 주의", () => {
    expect(msg('failed on setup with "NotImplementedError"')[0]).toContain("테스트 함수 안에서");
  });

  it("SyntaxError → 구문 수정", () => {
    expect(msg("collection failure: SyntaxError: invalid syntax (tests/t.py:1)")[0]).toContain(
      "구문",
    );
  });

  it("vitest: Cannot find module / Failed to resolve import → stub 안내", () => {
    expect(msg("Cannot find module '../src/calc' imported from tests/a.test.ts")[0]).toContain(
      "빈 stub",
    );
    expect(errorHints(['Failed to resolve import "../src/calc" from x'], FILES)[0].file).toBe(
      "src/calc.ts",
    );
  });

  it("관계없는 오류에는 안내 없음, 같은 안내는 한 번만", () => {
    expect(errorHints(["시간 초과"], FILES)).toEqual([]);
    expect(errorHints(["SyntaxError a", "SyntaxError b"], FILES)).toHaveLength(1);
  });
});

describe("오류 요약", () => {
  const TB = (filler: string) => `ImportError while importing test module '/repo/tests/test_a.py'.
Traceback:
${filler}
tests/test_a.py:1: in <module>
    from app.diary import save
E   ModuleNotFoundError: No module named 'app.diary'`;

  it("마지막 E 줄을 첫 줄에 붙이고 저장소 절대경로를 지운다", () => {
    expect(summarizeError(TB(""), "/repo")).toBe(
      "ImportError while importing test module 'tests/test_a.py'.: ModuleNotFoundError: No module named 'app.diary'",
    );
    expect(
      summarizeError('failed on setup with "NotImplementedError"\nE   NotImplementedError'),
    ).toBe('failed on setup with "NotImplementedError"');
    expect(summarizeError("assert 1 == 2")).toBe("assert 1 == 2");
  });

  it("2000자가 넘는 traceback에서도 원인 줄이 남는다", () => {
    const long = TB("  frame line\n".repeat(400));
    const xml = `<testsuite><testcase classname="" name="tests.test_a" file="tests/test_a.py"><error message="collection failure">${long.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</error></testcase></testsuite>`;
    const [c] = parseJUnit(xml);
    expect(c.message!.length).toBeLessThan(2100);
    expect(c.message).toContain("중략");
    expect(summarizeError(c.message!)).toContain("No module named 'app.diary'");
    expect(clipMessage("short")).toBe("short");
  });

  it("실제 pytest: 구현 모듈이 없으면 error이고 요약에 원인이 보인다", async () => {
    const root = copyFixture("pytest-sample");
    write(
      root,
      "tests/test_new.py",
      "from app.diary import save\n\ndef test_ac_001():\n    save()\n",
    );
    const r = await new PytestRunner(
      "python3 -m pytest -q -p no:cacheprovider --junitxml=.harness/tmp/junit.xml",
    ).run({ cwd: root, files: ["tests/test_new.py"], logPath: "x.log" });
    expect(r.status).toBe("error");
    expect(r.errors[0]).toContain("ModuleNotFoundError: No module named 'app'");
    expect(r.errors[0]).not.toContain(root);
  });
});

describe("CLI: tests 단계 수집 오류 안내", () => {
  it("구현 모듈이 없으면 test·advance 모두 error + stub 안내, 단계는 그대로", async () => {
    const { run } = await import("../../src/cli/index.js");
    const root = copyFixture("pytest-sample");
    const call = async (...argv: string[]) => {
      const out: string[] = [];
      const code = await run(argv, {
        cwd: root,
        out: (s) => out.push(s),
        err: () => {},
        clock: () => "2026-11-28T00:00:00Z",
        isTTY: true,
        env: {},
      });
      let json: { issues?: { message: string; file?: string }[]; phase?: string; to?: string } = {};
      try {
        json = JSON.parse(out.join("\n"));
      } catch {
        /* 텍스트 */
      }
      return { code, json };
    };
    await call("init", "--yes");
    const fid = "F-001-diary";
    await call("new", "diary", "--slug", "diary");
    const fdir = `.harness/features/${fid}`;
    write(
      root,
      `${fdir}/spec.md`,
      "# d\n\n## 배경/목표\nx\n\n## 범위 밖 (Non-goals)\n- x\n\n## 완료 조건\n### AC-001: 저장\n- Given: a\n- When: b\n- Then: c\n",
    );
    write(
      root,
      `${fdir}/design.md`,
      "# 설계\n## 구조\napp/diary.py\n## 모듈\ndiary\n## 인터페이스\nsave()\n## 데이터 모델\n없음\n## 에러 처리\n없음\n## 의존성\n없음\n",
    );
    write(
      root,
      `${fdir}/tasks.md`,
      "test_files:\n  - tests/test_diary.py\n\n## T-001: 저장\n- covers: AC-001\n- files: app/diary.py\n- done_when: 통과\n",
    );
    await call("advance");
    await call("advance");
    expect((await call("approve", "design")).code).toBe(0);
    write(
      root,
      "tests/test_diary.py",
      "from app.diary import save\n\ndef test_ac_001():\n    save()\n",
    );
    for (const argv of [["test"], ["advance"]]) {
      const r = await call(...argv, "--json");
      expect(r.code).toBe(1);
      const hint = r.json.issues!.find((i) => i.message.startsWith("안내:"));
      expect(hint).toMatchObject({ file: "app/diary.py" });
      expect(hint!.message).toContain("빈 stub");
    }
    expect((await call("status", "--json")).json.phase).toBe("tests");
  });
});
