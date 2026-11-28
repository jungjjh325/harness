import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  detectStack,
  detectCandidates,
  initProject,
  defaultsFor,
  TEMPLATES_DIR,
} from "../../src/core/init.js";
import { run, type CliIO } from "../../src/cli/index.js";
import { parseConfig } from "../../src/core/config.js";
import { tmpDir, write } from "../helpers.js";

describe("init", () => {
  it("package.json의 vitest를 감지한다", () => {
    const root = tmpDir();
    write(
      root,
      "package.json",
      JSON.stringify({ name: "@me/app", devDependencies: { vitest: "1", eslint: "9" } }),
    );
    write(root, "tsconfig.json", "{}");
    const d = detectStack(root)!;
    expect(d).toMatchObject({
      runner: "vitest",
      name: "app",
      lint: "npx eslint .",
      typecheck: "npx tsc --noEmit",
    });
  });

  it("pyproject.toml을 pytest로 감지한다", () => {
    const root = tmpDir();
    write(root, "pyproject.toml", "[tool.ruff]\n");
    expect(detectStack(root)).toMatchObject({ runner: "pytest", lint: "ruff check ." });
  });

  it("아무것도 없으면 null", () => {
    expect(detectStack(tmpDir())).toBeNull();
  });

  it("생성한 harness.yaml은 유효하고, 기존 파일은 덮어쓰지 않는다", () => {
    const root = tmpDir();
    const r1 = initProject(root, defaultsFor("pytest", root));
    expect(r1.configWritten).toBe(true);
    const text = fs.readFileSync(path.join(root, "harness.yaml"), "utf8");
    expect(parseConfig(text).issues).toEqual([]);
    const r2 = initProject(root, defaultsFor("vitest", root));
    expect(r2.configWritten).toBe(false);
    expect(fs.readFileSync(path.join(root, "harness.yaml"), "utf8")).toBe(text);
  });

  it("--with-claude는 커맨드 6개, 에이전트 5개를 설치하고 settings.json 권한을 병합한다", () => {
    const root = tmpDir();
    write(
      root,
      ".claude/settings.json",
      JSON.stringify({ permissions: { allow: ["Bash(ls:*)"], ask: ["Bash(rm:*)"] } }),
    );
    write(root, ".claude/commands/h-status.md", "내 커스텀");
    const r = initProject(root, defaultsFor("vitest", root), { withClaude: true });
    const cmds = fs.readdirSync(path.join(root, ".claude/commands")).sort();
    expect(cmds).toEqual([
      "h-build.md",
      "h-design.md",
      "h-spec.md",
      "h-status.md",
      "h-tests.md",
      "h-verify.md",
    ]);
    expect(fs.readdirSync(path.join(root, ".claude/agents")).sort()).toEqual([
      "h-designer.md",
      "h-implementer.md",
      "h-reviewer.md",
      "h-spec-writer.md",
      "h-test-writer.md",
    ]);
    expect(fs.readFileSync(path.join(root, ".claude/commands/h-status.md"), "utf8")).toBe(
      "내 커스텀",
    );
    expect(r.skipped).toContain(".claude/commands/h-status.md");
    const settings = JSON.parse(fs.readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
    expect(settings.permissions.allow).toEqual(["Bash(ls:*)"]);
    expect(settings.permissions.ask).toEqual(
      expect.arrayContaining(["Bash(rm:*)", "Bash(harness approve:*)", "Bash(harness resume:*)"]),
    );
  });
});

describe("Claude 템플릿 안전장치", () => {
  const files: string[] = [];
  for (const sub of ["commands", "agents"]) {
    for (const f of fs.readdirSync(path.join(TEMPLATES_DIR, "claude", sub)))
      files.push(path.join(sub, f));
  }

  it.each(files)(
    "%s: allowed-tools/tools에 사람 전용 명령이 없고, 실행 금지가 명시되어 있다",
    (f) => {
      const text = fs.readFileSync(path.join(TEMPLATES_DIR, "claude", f), "utf8");
      const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
      expect(front).not.toMatch(/approve|reject|unlock|resume/);
      expect(text).toMatch(/(approve\/reject|approve`, `reject`)[\s\S]{0,80}(금지|실행하지)/);
    },
  );

  it("h-reviewer는 구현 맥락 없이 spec/design/diff만 받는다", () => {
    const text = fs.readFileSync(path.join(TEMPLATES_DIR, "claude/agents/h-reviewer.md"), "utf8");
    expect(text).toContain("spec.md");
    expect(text).toContain("design.md");
    expect(text).toContain("git diff");
    expect(text).toContain("구현 과정을 모른다");
    const verify = fs.readFileSync(path.join(TEMPLATES_DIR, "claude/commands/h-verify.md"), "utf8");
    expect(verify).toContain("절대 전달하지 않는다");
  });

  it("/h-build에 문서의 규칙 5개가 들어 있다", () => {
    const text = fs.readFileSync(path.join(TEMPLATES_DIR, "claude/commands/h-build.md"), "utf8");
    for (const s of [
      "harness status",
      "harness test --task",
      "수정하지 않는다",
      "maxAttempts",
      "harness advance",
    ]) {
      expect(text).toContain(s);
    }
  });
});

describe("init: 하위 폴더 대상(project.root)", () => {
  function cli(root: string, extra: Partial<CliIO> = {}) {
    return async (...argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(argv, {
        cwd: root,
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        isTTY: false,
        env: {},
        ...extra,
      });
      return { code, stdout: out.join("\n"), stderr: err.join("\n") };
    };
  }
  const twoStacks = () => {
    const root = tmpDir();
    write(root, "package.json", JSON.stringify({ name: "web", devDependencies: { vitest: "1" } }));
    write(root, "backend/pytest.ini", "[pytest]\n");
    write(root, "backend/tests/test_a.py", "");
    return root;
  };

  it("루트와 바로 아래 폴더에서 후보를 찾고, 하위 폴더 후보는 경로를 루트 기준으로 맞춘다", () => {
    const c = detectCandidates(twoStacks());
    expect(c.map((x) => [x.projectRoot, x.runner])).toEqual([
      [".", "vitest"],
      ["backend", "pytest"],
    ]);
    expect(c[1]).toMatchObject({
      testsDir: "backend/tests",
      test: "python3 -m pytest -q -p no:cacheprovider -o junit_family=xunit1 --junitxml=../.harness/tmp/junit.xml",
      evidence: ["backend/pytest.ini"],
    });
  });

  it("후보가 여럿이면: TTY 아님+--yes 없음 → 후보를 보여 주고 중단", async () => {
    const root = twoStacks();
    const r = await cli(root)("init");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("backend — pytest");
    expect(fs.existsSync(path.join(root, "harness.yaml"))).toBe(false);
  });

  it("후보가 여럿이면: --yes → 루트를 쓰고 다른 후보를 출력", async () => {
    const root = twoStacks();
    const r = await cli(root)("init", "--yes");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("다른 후보");
    expect(r.stdout).toContain("backend — pytest");
    expect(fs.readFileSync(path.join(root, "harness.yaml"), "utf8")).toContain("root: .");
  });

  it("후보가 여럿이면: 대화형으로 고른 폴더를 project.root로 기록", async () => {
    const root = twoStacks();
    const r = await cli(root, { isTTY: true, ask: async () => "2", confirm: async () => true })(
      "init",
    );
    expect(r.code).toBe(0);
    const { config } = parseConfig(fs.readFileSync(path.join(root, "harness.yaml"), "utf8"));
    expect(config).toMatchObject({
      runner: "pytest",
      project: { root: "backend" },
      tests: { dir: "backend/tests" },
      commands: { test: expect.stringContaining("--junitxml=../.harness/tmp/junit.xml") },
    });
  });

  it("--project-root로 직접 지정, 없는 폴더는 사용 오류", async () => {
    const root = twoStacks();
    expect((await cli(root)("init", "--yes", "--project-root", "nope")).code).toBe(2);
    expect((await cli(root)("init", "--yes", "--project-root", "../x")).code).toBe(2);
    expect((await cli(root)("init", "--yes", "--project-root", "backend")).code).toBe(0);
    const { config } = parseConfig(fs.readFileSync(path.join(root, "harness.yaml"), "utf8"));
    expect(config!.project.root).toBe("backend");
    expect(config!.runner).toBe("pytest");
  });

  it("새 pytest 기본 명령에는 junit_family=xunit1이 들어간다", () => {
    expect(defaultsFor("pytest", tmpDir()).test).toContain("-o junit_family=xunit1");
  });
});
