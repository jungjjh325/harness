import fs from "node:fs";
import path from "node:path";
import type { Runner, RunOptions, RunResult, TestResult } from "./types.js";
import { execCommand, writeRawLog, commentsAbove } from "./exec.js";
import { parseJUnit } from "./junit.js";
import { extractAcIds } from "../spec.js";
import type { DeclaredTest } from "../trace.js";
import { normalizeRelative, repoPathFromWorkdir } from "../paths.js";

const DEF_RE = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/;

/** 명령 문자열에서 --junitxml 경로를 읽는다(명령을 바꾸지 않음) */
export function junitPathFromCommand(command: string): string | null {
  const m = /--junit-?xml[=\s]+("([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  return m ? (m[2] ?? m[3] ?? m[4]) : null;
}

/**
 * 오류 한 줄 요약: 첫 줄(collection failure 등)에 마지막 `E   ...` 줄(실제 원인)을 붙인다.
 * 저장소 절대경로는 지운다(상태 파일에 절대경로를 남기지 않는다).
 */
export function summarizeError(message: string, rootAbs?: string): string {
  const lines = message.split("\n");
  const first = lines.find((l) => l.trim())?.trim() ?? "(메시지 없음)";
  const eLines = lines.filter((l) => /^E\s/.test(l)).map((l) => l.replace(/^E\s+/, "").trim());
  const last = eLines.filter(Boolean).at(-1);
  let out = !last || first.includes(last) ? first : `${first}: ${last}`;
  if (last && /SyntaxError/.test(last)) {
    const loc = eLines.map((l) => /File "([^"]+)", line (\d+)/.exec(l)).find(Boolean);
    if (loc) out += ` (${loc[1]}:${loc[2]})`;
  }
  return stripRoot(out, rootAbs);
}

export function stripRoot(s: string, rootAbs?: string): string {
  if (!rootAbs) return s;
  let out = s;
  const roots = new Set([rootAbs]);
  try {
    roots.add(fs.realpathSync(rootAbs));
  } catch {
    /* 그대로 */
  }
  for (const r of roots) out = out.split(r + path.sep).join("");
  return out;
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

  /**
   * classname(tests.test_x 또는 tests.test_x.TestCls) 또는 file 속성에서 실제 파일 경로를 찾는다.
   * 결과는 저장소 루트 기준. file 속성은 pytest rootdir 기준이므로 workdir를 앞에 붙인다.
   * workdir가 "."가 아니면 workdir 안에서만 찾는다(루트의 같은 이름 파일로 대체하지 않는다). 못 찾으면 null.
   */
  private resolveFile(
    cwd: string,
    workdir: string,
    classname: string,
    fileAttr?: string,
  ): string | null {
    const sub = workdir !== ".";
    const prefix = (rel: string) => (sub ? `${workdir}/${rel}` : rel);
    if (fileAttr) {
      const norm = normalizeRelative(fileAttr) ?? fileAttr;
      if (!sub) return norm;
      const cand = prefix(norm);
      return fs.existsSync(path.join(cwd, cand)) ? cand : null;
    }
    const parts = classname.split(".");
    for (let n = parts.length; n > 0; n--) {
      const rel = prefix(parts.slice(0, n).join("/") + ".py");
      if (fs.existsSync(path.join(cwd, rel))) return rel;
    }
    return sub ? null : parts.join("/") + ".py";
  }

  async run(opts: RunOptions): Promise<RunResult> {
    const workdir = opts.workdir ?? ".";
    const xmlCmd = junitPathFromCommand(this.command);
    const xmlRel = xmlCmd ? repoPathFromWorkdir(workdir, xmlCmd) : null;
    const base = { rawLogPath: opts.logPath };
    if (!xmlRel) {
      return {
        ...base,
        exitCode: null,
        status: "error",
        tests: [],
        errors: [
          "commands.test에 저장소 안을 가리키는 상대경로로 --junitxml=<경로>를 지정해야 합니다(project.root 기준)",
        ],
      };
    }
    const xmlAbs = path.join(opts.cwd, xmlRel);
    fs.rmSync(xmlAbs, { force: true });
    const r = await execCommand(this.command, path.join(opts.cwd, workdir), opts.timeoutMs);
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

    const unresolved = new Set<string>();
    for (const c of cases) {
      const file = this.resolveFile(opts.cwd, workdir, c.classname || c.name, c.file);
      if (file === null) {
        unresolved.add(c.file ?? c.classname ?? c.name);
        continue;
      }
      if (filter && !filter.has(file)) continue;
      if (c.outcome === "error") {
        errors.push(
          `${file}::${c.name}: 실행 오류(수집/설정 실패): ${summarizeError(c.message ?? "", opts.cwd)}`,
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
    for (const u of unresolved) {
      errors.push(
        `${u}: 결과의 테스트 파일을 project.root(${workdir}) 안에서 찾지 못했습니다. pytest rootdir가 project.root와 다른지 확인하세요(${workdir}/에 pytest.ini 등 설정 파일을 두거나 --rootdir=.)`,
      );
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
