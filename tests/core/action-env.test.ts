/* eslint-disable @typescript-eslint/no-explicit-any -- CLI JSON 출력을 느슨하게 검사 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { run, type CliIO } from "../../src/cli/index.js";
import { copyFixture, fixtureFile, fixedClock, write } from "../helpers.js";
import {
  detectActionEnv,
  envWarning,
  parseState,
  readState,
  initialState,
  writeState,
} from "../../src/core/state.js";
import { transition } from "../../src/core/transitions.js";
import { readIndex } from "../../src/core/feature.js";
import { TEMPLATES_DIR, installClaudeTemplates } from "../../src/core/init.js";

const SPEC = `# 덧셈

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

## T-001: 덧셈
- covers: AC-001, AC-002
- files: src/calc.ts
- done_when: 테스트 통과
`;

type Opts = Partial<Pick<CliIO, "isTTY" | "env" | "confirm">>;
function cli(root: string, base: Opts = {}) {
  return async (opts: Opts, ...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, {
      cwd: root,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      clock: fixedClock,
      isTTY: true,
      env: {},
      ...base,
      ...opts,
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

async function toDesignReview() {
  const root = copyFixture("vitest-sample");
  const h = cli(root);
  expect((await h({}, "init", "--yes", "--runner", "vitest")).code).toBe(0);
  const fid = (await h({}, "new", "add", "--json")).json.featureId as string;
  const fdir = `.harness/features/${fid}`;
  write(root, `${fdir}/spec.md`, SPEC);
  await h({}, "advance");
  write(root, `${fdir}/design.md`, DESIGN);
  write(root, `${fdir}/tasks.md`, TASKS);
  expect((await h({}, "advance")).code).toBe(0);
  return { root, h, fid, fdir };
}

const AGENT = { env: { CLAUDECODE: "1", SECRET_TOKEN: "abc" }, isTTY: false };

describe("사람 전용 명령의 실행 환경 기록", () => {
  it("detectActionEnv는 이름만 담고 값은 담지 않는다", () => {
    expect(detectActionEnv({ CLAUDECODE: "1", HOME: "/x" }, false)).toEqual({
      tty: false,
      agents: ["CLAUDECODE"],
    });
    expect(detectActionEnv({}, true)).toEqual({ tty: true, agents: [] });
  });

  it("문구: 받침에 따라 조사를 고른다", () => {
    const env = { tty: false, agents: ["CLAUDECODE"] };
    expect(envWarning("design 승인", env)).toBe(
      "⚠ design 승인이 에이전트 환경에서 실행됨(CLAUDECODE, TTY 없음). 직접 승인한 것이 맞는지 확인하세요.",
    );
    expect(envWarning("테스트 잠금 해제", env)).toContain("해제가 에이전트");
  });

  it("에이전트 환경의 approve → state에 env 저장, 출력·status·report에 경고", async () => {
    const { root, h, fid, fdir } = await toDesignReview();
    const a = await h(AGENT, "approve", "design");
    expect(a.code).toBe(0);
    expect(a.stdout).toContain("⚠ design 승인이 에이전트 환경에서 실행됨(CLAUDECODE, TTY 없음)");

    const s = readState(root, fid);
    expect(s.approvals.design).toEqual({
      at: fixedClock(),
      by: "user",
      env: { tty: false, agents: ["CLAUDECODE"] },
    });
    expect(s.history.at(-1)).toMatchObject({
      note: "approve design",
      env: s.approvals.design!.env,
    });
    const raw = fs.readFileSync(path.join(root, fdir, "state.json"), "utf8");
    expect(raw).not.toContain("abc");
    expect(raw).not.toContain("SECRET_TOKEN");

    const st = await h({}, "status", "--json");
    expect(st.json.warnings).toHaveLength(1);
    expect(st.json.warnings[0]).toContain("design 승인");
    expect((await h({}, "status")).stdout).toContain("⚠ design 승인");

    // tests 승인(사람, TTY) → unlock(에이전트) → 재승인 → build → verify: report에 남는다
    write(root, "tests/calc.test.ts", fixtureFile("vitest-sample", "calc.test.ts.txt"));
    expect((await h({}, "advance")).code).toBe(0);
    const t = await h({}, "approve", "tests", "--json");
    expect(t.json.warnings).toEqual([]);
    expect(readState(root, fid).approvals.tests).toMatchObject({ env: { tty: true, agents: [] } });
    expect((await h(AGENT, "unlock", "tests", "--reason", "x")).code).toBe(0);
    expect(readState(root, fid).approvals.tests).toBeNull();
    expect((await h({}, "approve", "tests")).code).toBe(0);
    write(root, "src/calc.ts", "export function add(a: number, b: number) { return a + b; }\n");
    expect((await h({}, "test", "--json")).json.taskPassed).toBe(true);
    expect((await h({}, "advance")).code).toBe(0);
    await h({}, "verify");
    const report = fs.readFileSync(path.join(root, fdir, "report.md"), "utf8");
    expect(report).toContain("## ⚠ 승인 환경 경고");
    expect(report).toContain("design 승인이 에이전트 환경");
    expect(report).toContain("테스트 잠금 해제가 에이전트 환경");
    expect(report.match(/tests 승인이/g)).toBeNull();
  });

  it("TTY이고 에이전트 변수가 없으면 경고가 없다", async () => {
    const { root, h, fid } = await toDesignReview();
    const a = await h({}, "approve", "design", "--json");
    expect(a.json.warnings).toEqual([]);
    expect((await h({}, "status", "--json")).json.warnings).toEqual([]);
    expect(readState(root, fid).approvals.design?.env).toEqual({ tty: true, agents: [] });
  });

  it("에이전트 변수 + TTY면 계속할지 묻고, 거절하면 승인하지 않는다", async () => {
    const { root, h, fid } = await toDesignReview();
    const asked: string[] = [];
    const no = await h(
      {
        env: { CLAUDECODE: "1" },
        confirm: async (q) => (asked.push(q), false),
      },
      "approve",
      "design",
    );
    expect(no.code).toBe(1);
    expect(asked[0]).toContain("계속할까요?");
    expect(readState(root, fid).phase).toBe("design_review");
    const yes = await h(
      { env: { CLAUDECODE: "1" }, confirm: async () => true },
      "approve",
      "design",
    );
    expect(yes.code).toBe(0);
    expect(readState(root, fid).approvals.design?.env).toEqual({
      tty: true,
      agents: ["CLAUDECODE"],
    });
  });

  it("reject, resume도 history에 env를 남긴다", async () => {
    const { root, h, fid } = await toDesignReview();
    expect((await h(AGENT, "reject", "design", "--reason", "다시")).code).toBe(0);
    expect(readState(root, fid).history.at(-1)?.env).toEqual({
      tty: false,
      agents: ["CLAUDECODE"],
    });
    expect(readIndex(root).active).toBe(fid);
    // blocked로 만든 뒤 resume
    writeState(
      root,
      transition(readState(root, fid), "blocked", {
        actor: "ai",
        clock: fixedClock,
        blockedReason: "테스트용",
      }),
    );
    expect((await h(AGENT, "resume")).stdout).toContain("재개(resume)가 에이전트 환경");
    expect(readState(root, fid).history.at(-1)).toMatchObject({
      note: "resume",
      env: { tty: false, agents: ["CLAUDECODE"] },
    });
  });

  it("env가 없는 기존 state.json도 그대로 읽힌다", () => {
    const s = initialState("F-001-x");
    s.approvals.design = { at: "t", by: "user" };
    s.history.push({
      at: "t",
      from: "design_review",
      to: "tests",
      actor: "user",
      note: "approve design",
    });
    const parsed = parseState(JSON.stringify(s));
    expect(parsed.approvals.design).toEqual({ at: "t", by: "user" });
    expect(parsed.history[0].env).toBeUndefined();
  });
});

describe("권한 규칙 템플릿", () => {
  const ask = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "claude/settings.json"), "utf8"))
    .permissions.ask as string[];

  it.each(["approve", "reject", "unlock", "resume"])(
    "%s: harness/npx/node 형태가 모두 있다",
    (c) => {
      expect(ask).toContain(`Bash(harness ${c}:*)`);
      expect(ask).toContain(`Bash(npx harness ${c}:*)`);
      expect(ask).toContain(`Bash(node *dist/cli/index.js ${c}*)`);
    },
  );

  it("init --with-claude를 다시 실행하면 새 규칙이 기존 설정에 병합된다", () => {
    const root = copyFixture("vitest-sample");
    write(
      root,
      ".claude/settings.json",
      JSON.stringify({ permissions: { ask: ["Bash(harness approve:*)", "Bash(rm:*)"] } }),
    );
    installClaudeTemplates(root, false);
    const cur = JSON.parse(fs.readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
    expect(cur.permissions.ask).toEqual(expect.arrayContaining([...ask, "Bash(rm:*)"]));
    expect(cur.permissions.ask.filter((x: string) => x === "Bash(harness approve:*)")).toHaveLength(
      1,
    );
  });
});

/**
 * Claude Code 권한 규칙 매칭의 **근사치**. 실제 매처와 똑같지 않다(공백·따옴표·복합 명령 처리 등).
 * - `prefix:*` → 그 접두어로 시작(뒤는 끝 또는 공백)
 * - 그 밖의 `*` → 아무 글자(빈 문자열 포함), 전체 일치
 */
function ruleMatches(rule: string, tool: "Bash" | "PowerShell", command: string): boolean {
  const m = /^(\w+)\((.*)\)$/.exec(rule);
  if (!m || m[1] !== tool) return false;
  const pat = m[2];
  const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (pat.endsWith(":*"))
    return new RegExp(`^${esc(pat.slice(0, -2))}(\\s.*)?$`, "s").test(command);
  return new RegExp(`^${pat.split("*").map(esc).join(".*")}$`, "s").test(command);
}

describe("권한 규칙: 우회 형태도 걸린다(근사 매칭)", () => {
  const ask = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "claude/settings.json"), "utf8"))
    .permissions.ask as string[];
  const asks = (tool: "Bash" | "PowerShell", cmd: string) =>
    ask.some((r) => ruleMatches(r, tool, cmd));

  const forms = (c: string) => [
    `harness ${c}`,
    `npx harness ${c}`,
    `node dist/cli/index.js ${c}`,
    `node .\\dist\\cli\\index.js ${c}`,
    `node "/a b/dist/cli/index.js" ${c}`,
    `node "C:\\Users\\me\\harness\\dist\\cli\\index.js" ${c}`,
    `npm exec harness ${c}`,
    `npm exec -- harness ${c}`,
    `npx --yes harness ${c}`,
    `cmd /c harness ${c}`,
    `harness.cmd ${c}`,
    `harness.ps1 ${c}`,
    `./node_modules/.bin/harness ${c}`,
    `bash -c "harness ${c}"`,
  ];
  const cases = [
    ["approve", "approve design"],
    ["reject", 'reject design --reason "x"'],
    ["unlock", 'unlock tests --reason "x"'],
    ["resume", "resume"],
  ] as const;

  for (const tool of ["Bash", "PowerShell"] as const) {
    for (const [name, args] of cases) {
      it.each(forms(args))(`${tool} ${name}: %s`, (cmd) => {
        expect(asks(tool, cmd)).toBe(true);
      });
    }
  }

  it.each([
    "npm test",
    "harness status",
    "harness check design",
    "harness advance",
    'harness test --note "x"',
    "node dist/cli/index.js status --json",
    "npx vitest run",
  ])("걸리지 않는다: %s", (cmd) => {
    expect(asks("Bash", cmd)).toBe(false);
    expect(asks("PowerShell", cmd)).toBe(false);
  });

  it("Bash 규칙마다 같은 PowerShell 규칙이 있다", () => {
    const bash = ask.filter((r) => r.startsWith("Bash(")).map((r) => r.slice(5));
    const ps = ask.filter((r) => r.startsWith("PowerShell(")).map((r) => r.slice(11));
    expect(ps.sort()).toEqual(bash.sort());
    expect(new Set(ask).size).toBe(ask.length);
  });

  it("CLI로 init --with-claude를 다시 실행하면 새 규칙이 중복 없이 병합된다", async () => {
    const root = copyFixture("vitest-sample");
    write(
      root,
      ".claude/settings.json",
      JSON.stringify({
        permissions: {
          allow: ["Bash(ls:*)"],
          ask: ["Bash(harness approve:*)", "Bash(rm:*)"],
        },
      }),
    );
    const h = cli(root);
    expect((await h({}, "init", "--yes", "--runner", "vitest", "--with-claude")).code).toBe(0);
    expect((await h({}, "init", "--yes", "--runner", "vitest", "--with-claude")).code).toBe(0);
    const cur = JSON.parse(fs.readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
    expect(cur.permissions.allow).toEqual(["Bash(ls:*)"]);
    expect(cur.permissions.ask).toEqual(expect.arrayContaining([...ask, "Bash(rm:*)"]));
    expect(cur.permissions.ask).toHaveLength(ask.length + 1);
  });
});
