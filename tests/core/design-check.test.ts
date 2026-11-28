import { describe, it, expect } from "vitest";
import { checkDesign, parseDesignSections } from "../../src/core/checks.js";
import { emptyIndex, writeIndex, createFeature } from "../../src/core/feature.js";
import { loadConfig } from "../../src/core/config.js";
import { copyFixture, fixedClock, write, VALID_SPEC } from "../helpers.js";

const FULL = `# 설계
## 구조
src/auth/login.ts 하나.
## 모듈
login.
## 인터페이스
login(id, pw)
## 데이터 모델
해당 없음
## 에러 처리
잘못된 비밀번호는 오류.
## 의존성
없음.
`;

const TASKS = `test_files:
  - tests/auth/login.test.ts

## T-001: 로그인 함수
- covers: AC-001, AC-002
- files: src/auth/login.ts
- done_when: 위 AC의 테스트가 통과한다
`;

function setup(design: string, tasks = TASKS) {
  const root = copyFixture("vitest-sample");
  writeIndex(root, emptyIndex());
  const s = createFeature(root, "login", fixedClock);
  const d = `.harness/features/${s.featureId}`;
  write(root, `${d}/spec.md`, VALID_SPEC);
  write(root, `${d}/design.md`, design);
  write(root, `${d}/tasks.md`, tasks);
  return checkDesign(root, s.featureId, loadConfig(root));
}
const warnings = (r: ReturnType<typeof checkDesign>) =>
  r.issues.filter((i) => i.severity === "warning");

describe("design.md 본문 검사(경고)", () => {
  it("모든 섹션에 본문이 있고 파일이 언급되면 경고 없음('해당 없음' 한 줄 허용)", () => {
    const r = setup(FULL);
    expect(r.ok).toBe(true);
    expect(warnings(r)).toEqual([]);
  });

  it("빈 섹션은 헤딩 줄 번호와 함께 경고, ok는 유지", () => {
    const r = setup(FULL.replace("잘못된 비밀번호는 오류.\n", "\n<!-- TODO -->\n"));
    expect(r.ok).toBe(true);
    expect(warnings(r)).toEqual([
      expect.objectContaining({
        line: 10,
        message: expect.stringContaining("'에러 처리' 섹션이 비어 있습니다"),
      }),
    ]);
  });

  it("여러 줄 HTML 주석만 있어도 빈 섹션", () => {
    const r = setup(FULL.replace("잘못된 비밀번호는 오류.\n", "<!--\n여기에\n-->\n"));
    expect(warnings(r).map((i) => i.message)).toEqual([
      expect.stringContaining("'에러 처리' 섹션이 비어 있습니다"),
    ]);
  });

  it("### 하위 섹션의 본문은 상위 섹션 본문으로 인정, 제목만 있으면 비어 있음", () => {
    expect(warnings(setup(FULL.replace("login.\n", "### login\n로그인 모듈\n")))).toEqual([]);
    expect(warnings(setup(FULL.replace("login.\n", "### login\n"))).map((i) => i.line)).toEqual([
      4,
    ]);
  });

  it("코드 블록 속 ##는 헤딩이 아니다(블록은 본문)", () => {
    const secs = parseDesignSections("## 인터페이스\n```md\n## 가짜 헤딩\n```\n## 의존성\n없음\n");
    expect(secs.map((s) => [s.title, s.bodyLines])).toEqual([
      ["인터페이스", 3],
      ["의존성", 1],
    ]);
    const r = setup(FULL.replace("## 의존성\n없음.\n", "```\n## 의존성\n```\n"));
    expect(warnings(r).map((i) => i.message)).toEqual([
      expect.stringContaining("'의존성' 섹션(## 헤딩)이 없습니다"),
    ]);
  });

  it("tasks.md의 files가 design.md에 없으면 경고(파일 이름만 언급해도 통과)", () => {
    const r = setup(FULL.replace("src/auth/login.ts 하나.", "한 파일."));
    expect(warnings(r)).toEqual([
      expect.objectContaining({
        line: 4,
        message: expect.stringContaining("'src/auth/login.ts'이(가) design.md 어디에도"),
      }),
    ]);
    expect(warnings(setup(FULL.replace("src/auth/login.ts 하나.", "login.ts 하나.")))).toEqual([]);
  });
});

describe("CLI: 경고만 있으면 통과", () => {
  it("빈 섹션 경고만 있으면 check design 종료 코드 0, approve design 가능", async () => {
    const { run } = await import("../../src/cli/index.js");
    const root = copyFixture("vitest-sample");
    const call = async (...argv: string[]) => {
      const out: string[] = [];
      const code = await run(argv, {
        cwd: root,
        out: (s) => out.push(s),
        err: () => {},
        clock: fixedClock,
        isTTY: true,
        env: {},
      });
      return { code, stdout: out.join("\n") };
    };
    await call("init", "--yes", "--runner", "vitest");
    await call("new", "login", "--slug", "login");
    const d = ".harness/features/F-001-login";
    write(root, `${d}/spec.md`, VALID_SPEC);
    expect((await call("advance")).code).toBe(0);
    write(
      root,
      `${d}/design.md`,
      "# 설계\n## 구조\n## 모듈\n## 인터페이스\n## 데이터 모델\n## 에러 처리\n## 의존성\n",
    );
    write(root, `${d}/tasks.md`, TASKS);
    const c = await call("check", "design");
    expect(c.code).toBe(0);
    expect(c.stdout).toContain("섹션이 비어 있습니다");
    expect((await call("advance")).code).toBe(0);
    expect((await call("approve", "design")).code).toBe(0);
  });
});
