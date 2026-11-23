import { describe, it, expect } from "vitest";
import { buildTraceMatrix } from "../../src/core/trace.js";
import { parseSpec } from "../../src/core/spec.js";
import { parseTasks } from "../../src/core/tasks.js";
import { VALID_SPEC, VALID_TASKS } from "../helpers.js";

const acs = parseSpec(VALID_SPEC).spec.acs;
const tasks = parseTasks(VALID_TASKS).doc.tasks;

describe("trace", () => {
  it("빠짐없이 연결되면 오류가 없다", () => {
    const m = buildTraceMatrix({
      acs,
      tasks,
      requireTests: true,
      tests: [
        { file: "t.ts", name: "AC-001: ok", line: 3, acIds: ["AC-001"] },
        { file: "t.ts", name: "AC-002: no", line: 8, acIds: ["AC-002"] },
      ],
    });
    expect(m.issues).toEqual([]);
    expect(m.rows[0]).toMatchObject({ acId: "AC-001", tasks: ["T-001"] });
  });

  it("작업이 없는 AC와 없는 AC를 가리키는 작업을 잡는다", () => {
    const t = parseTasks(VALID_TASKS.replace("AC-001, AC-002", "AC-001, AC-009")).doc.tasks;
    const m = buildTraceMatrix({ acs, tasks: t });
    const msgs = m.issues.map((i) => i.message);
    expect(msgs).toContain("T-001: spec에 없는 AC-009를 가리킵니다");
    expect(msgs).toContain("AC-002: 어떤 작업에도 연결되지 않았습니다");
  });

  it("테스트 없는 AC는 오류, AC ID 없는 테스트는 경고", () => {
    const m = buildTraceMatrix({
      acs,
      tasks,
      requireTests: true,
      tests: [
        { file: "t.ts", name: "AC-001: ok", line: 3, acIds: ["AC-001"] },
        { file: "t.ts", name: "helper works", line: 9, acIds: [] },
        { file: "t.ts", name: "AC-077", line: 12, acIds: ["AC-077"] },
      ],
    });
    expect(m.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: "error", message: "AC-002: 테스트가 없습니다" }),
        expect.objectContaining({ severity: "warning", line: 9 }),
        expect.objectContaining({ severity: "error", line: 12 }),
      ]),
    );
  });
});
