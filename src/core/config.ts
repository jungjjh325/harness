import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { LineCounter, parseDocument, isNode } from "yaml";
import { CONFIG_FILE, HARNESS_DIR, normalizeRelative } from "./paths.js";
import { ExitCode, HarnessError, type Issue } from "./errors.js";

export const RUNNER_NAMES = ["vitest", "pytest"] as const;

export const ConfigSchema = z.object({
  version: z.literal(1),
  project: z.object({
    name: z.string().min(1),
    /**
     * commands.*를 실행할 폴더(저장소 루트 기준 상대경로, 기본 "."). 예: backend
     * tests.dir, test_files, 잠금, 결과의 file은 계속 저장소 루트 기준이다.
     */
    root: z
      .string()
      .min(1)
      .default(".")
      .refine(
        (p) => normalizeRelative(p) !== null,
        "저장소 안의 상대경로여야 합니다(절대경로, ..로 저장소 밖을 가리키는 경로 불가)",
      )
      .transform((p) => normalizeRelative(p)!.replace(/\/$/, "") || "."),
  }),
  runner: z.enum(RUNNER_NAMES),
  commands: z.object({
    test: z.string().min(1),
    lint: z.string().default(""),
    typecheck: z.string().default(""),
    coverage: z.string().default(""),
  }),
  tests: z
    .object({
      dir: z.string().min(1).default("tests"),
      coverageThreshold: z.number().min(0).max(100).default(0),
    })
    .default({ dir: "tests", coverageThreshold: 0 }),
  build: z.object({ maxAttempts: z.number().int().min(1).default(3) }).default({ maxAttempts: 3 }),
  verify: z
    .object({
      maxReviewRounds: z.number().int().min(1).default(2),
      /** 명령 타임아웃(ms). 기본 5분 */
      timeoutMs: z.number().int().min(1000).default(300000),
    })
    .default({ maxReviewRounds: 2, timeoutMs: 300000 }),
  implementer: z.literal("claude-code").default("claude-code"),
});

export type Config = z.infer<typeof ConfigSchema>;

/** harness.yaml 텍스트를 검증한다. 오류는 줄 번호와 함께 반환. */
export function parseConfig(
  text: string,
  file = CONFIG_FILE,
): { config: Config | null; issues: Issue[] } {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false });
  const issues: Issue[] = [];
  for (const err of doc.errors) {
    const line = err.pos ? lc.linePos(err.pos[0]).line : undefined;
    issues.push({ severity: "error", file, line, message: `YAML 구문 오류: ${err.message}` });
  }
  if (issues.length) return { config: null, issues };

  const result = ConfigSchema.safeParse(doc.toJS());
  if (result.success) return { config: result.data, issues };

  for (const zi of result.error.issues) {
    let line: number | undefined;
    // 경로를 거슬러 올라가며 존재하는 가장 가까운 노드의 줄 번호를 찾는다.
    for (let n = zi.path.length; n >= 0 && line === undefined; n--) {
      const node = doc.getIn(zi.path.slice(0, n) as (string | number)[], true);
      if (isNode(node) && node.range) line = lc.linePos(node.range[0]).line;
    }
    issues.push({
      severity: "error",
      file,
      line,
      message: `${zi.path.join(".") || "(root)"}: ${zi.message}`,
    });
  }
  return { config: null, issues };
}

export function configExists(root: string): boolean {
  return fs.existsSync(path.join(root, CONFIG_FILE));
}

export function loadConfig(root: string): Config {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) {
    throw new HarnessError(
      `${CONFIG_FILE}이 없습니다. 먼저 'harness init'을 실행하세요.`,
      ExitCode.USAGE,
    );
  }
  const text = fs.readFileSync(file, "utf8");
  const { config, issues } = parseConfig(text);
  if (!config) throw new HarnessError(`${CONFIG_FILE} 검증 실패`, ExitCode.VALIDATION, issues);
  const pr = config.project.root;
  if (pr !== ".") {
    const abs = path.join(root, pr);
    const line = lineOf(text, ["project", "root"]);
    const fail = (message: string) =>
      new HarnessError(`${CONFIG_FILE} 검증 실패`, ExitCode.VALIDATION, [
        { severity: "error", file: CONFIG_FILE, line, message },
      ]);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory())
      throw fail(`project.root: 폴더가 없습니다: ${pr}`);
    // findRoot가 그 폴더를 저장소 루트로 오인하지 않도록
    if (fs.existsSync(path.join(abs, HARNESS_DIR)) || fs.existsSync(path.join(abs, CONFIG_FILE)))
      throw fail(
        `project.root(${pr}) 안에 ${HARNESS_DIR}/ 또는 ${CONFIG_FILE}이 있습니다. 지우고 명령 안의 리포트 경로를 ../${HARNESS_DIR}/... 처럼 저장소 루트로 지정하세요`,
      );
  }
  return config;
}

/** 실행 위치(project.root)의 절대경로 */
export function workdirOf(root: string, config: Config): string {
  return path.join(root, config.project.root);
}

function lineOf(text: string, keys: string[]): number | undefined {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc });
  const node = doc.getIn(keys, true);
  return isNode(node) && node.range ? lc.linePos(node.range[0]).line : undefined;
}
