import path from "node:path";
import fs from "node:fs";
import type { Runner, RunOptions, RunResult, TestResult } from "./types.js";
import { execCommand, writeRawLog, commentsAbove } from "./exec.js";
import { extractAcIds } from "../spec.js";
import type { DeclaredTest } from "../trace.js";
import { repoPathFromWorkdir } from "../paths.js";
import { stripRoot } from "./pytest.js";

const TEST_CALL_RE = /\b(?:it|test)(?:\.\w+)*\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/;

interface JestAssertion {
  ancestorTitles?: string[];
  title: string;
  fullName?: string;
  status: string;
  failureMessages?: string[];
}
interface JestFile {
  name: string;
  status: string;
  message?: string;
  assertionResults: JestAssertion[];
}

/** stdout에서 vitest JSON 리포트를 찾는다(앞뒤에 다른 출력이 섞여 있어도) */
export function extractJson(stdout: string): { testResults: JestFile[] } | null {
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s);
      return v && Array.isArray(v.testResults) ? v : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(stdout.trim());
  if (whole) return whole;
  for (let i = stdout.indexOf("{"); i >= 0; i = stdout.indexOf("{", i + 1)) {
    const end = stdout.lastIndexOf("}");
    if (end <= i) break;
    const v = tryParse(stdout.slice(i, end + 1));
    if (v) return v;
  }
  return null;
}

export function toRelative(cwd: string, file: string): string {
  const abs = path.isAbsolute(file) ? file : path.join(cwd, file);
  let real = abs;
  let realCwd = cwd;
  try {
    real = fs.realpathSync(abs);
    realCwd = fs.realpathSync(cwd);
  } catch {
    /* 그대로 */
  }
  return path.relative(realCwd, real).split(path.sep).join("/");
}

/** 명령 문자열에서 --outputFile 경로를 읽는다(명령을 바꾸지 않음) */
export function outputFileFromCommand(command: string): string | null {
  const m = /--outputFile(?:\.json)?[=\s]+("([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  return m ? (m[2] ?? m[3] ?? m[4]) : null;
}

/** vitest 5+는 JSON 리포트를 기본적으로 이 위치에 쓴다 */
const DEFAULT_JSON_OUTPUT = ".vitest/json/output.json";

export class VitestRunner implements Runner {
  readonly name = "vitest";
  constructor(private readonly command: string) {}

  scanSource(file: string, content: string): DeclaredTest[] {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const out: DeclaredTest[] = [];
    lines.forEach((line, i) => {
      const m = TEST_CALL_RE.exec(line);
      if (!m) return;
      const name = m[2];
      const comments = commentsAbove(lines, i, /^(\/\/|\/\*|\*)/);
      out.push({ file, name, line: i + 1, acIds: extractAcIds(`${name}\n${comments}`) });
    });
    return out;
  }

  async run(opts: RunOptions): Promise<RunResult> {
    const workdir = opts.workdir ?? ".";
    const outCmd = outputFileFromCommand(this.command);
    const outRel = repoPathFromWorkdir(workdir, outCmd ?? DEFAULT_JSON_OUTPUT);
    if (outRel === null) {
      return {
        rawLogPath: opts.logPath,
        exitCode: null,
        status: "error",
        tests: [],
        errors: ["--outputFile은 저장소 안을 가리키는 상대경로여야 합니다(project.root 기준)"],
      };
    }
    const candidates = [path.join(opts.cwd, outRel)];
    for (const c of candidates) fs.rmSync(c, { force: true });
    const r = await execCommand(this.command, path.join(opts.cwd, workdir), opts.timeoutMs);
    writeRawLog(opts.cwd, opts.logPath, this.command, r);
    const base = { rawLogPath: opts.logPath, exitCode: r.exitCode };
    if (r.timedOut)
      return { ...base, status: "error", tests: [], errors: ["테스트 명령이 시간 초과되었습니다"] };

    let json = extractJson(r.stdout);
    for (const c of candidates)
      if (!json && fs.existsSync(c)) json = extractJson(fs.readFileSync(c, "utf8"));
    if (!json) {
      return {
        ...base,
        status: "error",
        tests: [],
        errors: [
          "vitest JSON 출력을 찾지 못했습니다. commands.test에 --reporter=json --outputFile=<경로>가 있는지 확인하세요",
        ],
      };
    }
    const filter = opts.files ? new Set(opts.files) : null;
    const errors: string[] = [];
    const tests: TestResult[] = [];
    const declaredCache = new Map<string, DeclaredTest[]>();

    for (const f of json.testResults) {
      const file = toRelative(opts.cwd, f.name);
      if (filter && !filter.has(file)) continue;
      if (f.assertionResults.length === 0 && f.status === "failed") {
        errors.push(
          `${file}: 테스트 파일을 실행할 수 없습니다: ${stripRoot(firstLine(f.message), opts.cwd)}`,
        );
        continue;
      }
      if (!declaredCache.has(file)) {
        const src = safeRead(path.join(opts.cwd, file));
        declaredCache.set(file, src ? this.scanSource(file, src) : []);
      }
      const declared = declaredCache.get(file)!;
      for (const a of f.assertionResults) {
        const fullName = a.fullName ?? [...(a.ancestorTitles ?? []), a.title].join(" ");
        const decl = declared.find((d) => d.name === a.title);
        const status = a.status === "passed" ? "pass" : a.status === "failed" ? "fail" : "skip";
        tests.push({
          id: `${file}::${fullName}`,
          file,
          name: fullName,
          acIds: [...new Set([...extractAcIds(fullName), ...(decl?.acIds ?? [])])],
          status,
          ...(status === "fail"
            ? { message: (a.failureMessages ?? []).join("\n").slice(0, 2000) }
            : {}),
        });
      }
    }
    if (filter) {
      for (const f of filter) {
        if (!json.testResults.some((t) => toRelative(opts.cwd, t.name) === f)) {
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
    return { ...base, status, tests, errors };
  }
}

function safeRead(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}
function firstLine(s?: string): string {
  return (s ?? "").split("\n").find((l) => l.trim()) ?? "(메시지 없음)";
}
