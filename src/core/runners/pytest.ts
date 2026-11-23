import fs from "node:fs";
import path from "node:path";
import type { Runner, RunOptions, RunResult, TestResult } from "./types.js";
import { execCommand, writeRawLog, commentsAbove } from "./exec.js";
import { parseJUnit } from "./junit.js";
import { extractAcIds } from "../spec.js";
import type { DeclaredTest } from "../trace.js";
import { normalizeRelative } from "../paths.js";

const DEF_RE = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/;

/** 명령 문자열에서 --junitxml 경로를 읽는다(명령을 바꾸지 않음) */
export function junitPathFromCommand(command: string): string | null {
  const m = /--junit-?xml[=\s]+("([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  return m ? (m[2] ?? m[3] ?? m[4]) : null;
}

export class PytestRunner implements Runner {
  readonly name = "pytest";
  constructor(private readonly command: string) {}

  scanSource(file: string, content: string): DeclaredTest[] {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const out: DeclaredTest[] = [];
    lines.forEach((line, i) => {
      const m = DEF_RE.exec(line);
      if (!m) return;
      const comments = commentsAbove(lines, i, /^#/, /^@/);
      // 바로 아래 docstring 첫 줄도 인정
      const doc = /^\s*("""|''')(.*)/.exec(lines[i + 1] ?? "")?.[2] ?? "";
      out.push({
        file,
        name: m[1],
        line: i + 1,
        acIds: [
          ...new Set([
            ...extractAcIds(m[1], { identifiers: true }),
            ...extractAcIds(`${comments}\n${doc}`),
          ]),
        ],
      });
    });
    return out;
  }

  /** classname(tests.test_x 또는 tests.test_x.TestCls)에서 실제 파일 경로를 찾는다 */
  private resolveFile(cwd: string, classname: string, fileAttr?: string): string {
    if (fileAttr) return normalizeRelative(fileAttr) ?? fileAttr;
    const parts = classname.split(".");
    for (let n = parts.length; n > 0; n--) {
      const rel = parts.slice(0, n).join("/") + ".py";
      if (fs.existsSync(path.join(cwd, rel))) return rel;
    }
    return parts.join("/") + ".py";
  }

  async run(opts: RunOptions): Promise<RunResult> {
    const xmlRel = junitPathFromCommand(this.command);
    const base = { rawLogPath: opts.logPath };
    if (!xmlRel || normalizeRelative(xmlRel) === null) {
      return {
        ...base,
        exitCode: null,
        status: "error",
        tests: [],
        errors: ["commands.test에 프로젝트 안의 상대경로로 --junitxml=<경로>를 지정해야 합니다"],
      };
    }
    const xmlAbs = path.join(opts.cwd, xmlRel);
    fs.rmSync(xmlAbs, { force: true });
    const r = await execCommand(this.command, opts.cwd, opts.timeoutMs);
    writeRawLog(opts.cwd, opts.logPath, this.command, r);
    const withCode = { ...base, exitCode: r.exitCode };
    if (r.timedOut)
      return {
        ...withCode,
        status: "error",
        tests: [],
        errors: ["테스트 명령이 시간 초과되었습니다"],
      };
    if (!fs.existsSync(xmlAbs)) {
      return {
        ...withCode,
        status: "error",
        tests: [],
        errors: [`JUnit XML이 생성되지 않았습니다: ${xmlRel}`],
      };
    }
    const cases = parseJUnit(fs.readFileSync(xmlAbs, "utf8"));
    const filter = opts.files ? new Set(opts.files) : null;
    const errors: string[] = [];
    const tests: TestResult[] = [];
    const declaredCache = new Map<string, DeclaredTest[]>();

    for (const c of cases) {
      const file = this.resolveFile(opts.cwd, c.classname || c.name, c.file);
      if (filter && !filter.has(file)) continue;
      if (c.outcome === "error") {
        errors.push(
          `${file}::${c.name}: 실행 오류(수집/설정 실패): ${(c.message ?? "").split("\n")[0]}`,
        );
        continue;
      }
      if (!declaredCache.has(file)) {
        let src: string | null = null;
        try {
          src = fs.readFileSync(path.join(opts.cwd, file), "utf8");
        } catch {
          /* 없음 */
        }
        declaredCache.set(file, src ? this.scanSource(file, src) : []);
      }
      const baseName = c.name.replace(/\[.*\]$/, "");
      const decl = declaredCache.get(file)!.find((d) => d.name === baseName);
      tests.push({
        id: `${file}::${c.name}`,
        file,
        name: c.name,
        acIds: [
          ...new Set([...extractAcIds(c.name, { identifiers: true }), ...(decl?.acIds ?? [])]),
        ],
        status: c.outcome as "pass" | "fail" | "skip",
        ...(c.outcome === "fail" && c.message ? { message: c.message } : {}),
      });
    }
    // pytest 종료 코드: 0 통과, 1 실패, 그 외(2 중단, 3 내부, 4 사용, 5 수집 0개)는 실행 오류
    if (r.exitCode !== 0 && r.exitCode !== 1 && errors.length === 0) {
      errors.push(`pytest가 비정상 종료했습니다(exit ${r.exitCode})`);
    }
    if (filter) {
      for (const f of filter) {
        if (!tests.some((t) => t.file === f) && !errors.some((e) => e.startsWith(f))) {
          errors.push(`${f}: 테스트 결과에 없습니다(파일이 없거나 수집되지 않음)`);
        }
      }
    }
    if (!errors.length && tests.length === 0) errors.push("실행된 테스트가 없습니다");
    const status = errors.length
      ? "error"
      : tests.some((t) => t.status === "fail")
        ? "fail"
        : "pass";
    return { ...withCode, status, tests, errors };
  }
}
