import { describe, it, expect } from "vitest";
import { parseTasks } from "../../src/core/tasks.js";
import { VALID_TASKS } from "../helpers.js";

describe("tasks", () => {
  it("유효한 tasks.md를 파싱한다", () => {
    const { doc, issues } = parseTasks(VALID_TASKS);
    expect(issues).toEqual([]);
    expect(doc.testFiles).toEqual(["tests/auth/login.test.ts"]);
    expect(doc.tasks[0]).toMatchObject({
      id: "T-001",
      line: 4,
      covers: ["AC-001", "AC-002"],
      files: ["src/auth/login.ts"],
    });
  });

  it("covers가 없거나 형식이 틀리면 줄 번호 오류", () => {
    const missing = parseTasks(VALID_TASKS.replace("- covers: AC-001, AC-002\n", ""));
    expect(missing.issues).toEqual([
      expect.objectContaining({ line: 4, message: expect.stringContaining("covers") }),
    ]);
    const bad = parseTasks(VALID_TASKS.replace("AC-002", "login"));
    expect(bad.issues[0]).toMatchObject({ line: 5 });
  });

  it("test_files가 없거나 절대경로/프로젝트 밖이면 오류", () => {
    expect(parseTasks(VALID_TASKS.split("\n").slice(3).join("\n")).issues[0].message).toContain(
      "test_files",
    );
    const abs = parseTasks(VALID_TASKS.replace("tests/auth/login.test.ts", "/etc/passwd"));
    expect(abs.issues[0]).toMatchObject({ line: 2 });
    const out = parseTasks(VALID_TASKS.replace("tests/auth/login.test.ts", "../x.test.ts"));
    expect(out.issues[0]).toMatchObject({ line: 2 });
  });

  it("작업 헤딩 형식 오류와 중복 ID를 잡는다", () => {
    const r = parseTasks(
      VALID_TASKS +
        "\n## T-001: 또\n- covers: AC-001\n- files: a.ts\n- done_when: x\n## 그냥 제목\n",
    );
    const msgs = r.issues.map((i) => `${i.line}:${i.message}`);
    expect(msgs.some((m) => m.startsWith("9:") && m.includes("중복"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("13:") && m.includes("형식"))).toBe(true);
  });

  it("파일이 3개를 넘으면 경고", () => {
    const r = parseTasks(VALID_TASKS.replace("src/auth/login.ts", "a.ts, b.ts, c.ts, d.ts"));
    expect(r.issues).toEqual([expect.objectContaining({ severity: "warning" })]);
  });
});
