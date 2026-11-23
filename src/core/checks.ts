import fs from "node:fs";
import { featureFile, resolveInside, normalizeRelative } from "./paths.js";
import { readTextIfExists } from "./fsutil.js";
import { parseSpec, type Spec } from "./spec.js";
import { parseTasks, type TasksDoc } from "./tasks.js";
import { buildTraceMatrix, type DeclaredTest, type TraceMatrix } from "./trace.js";
import type { Issue } from "./errors.js";
import type { Config } from "./config.js";
import type { Runner } from "./runners/types.js";

export type CheckKind = "spec" | "design" | "tests";

export interface CheckResult {
  kind: CheckKind;
  ok: boolean;
  issues: Issue[];
  spec?: Spec;
  tasks?: TasksDoc;
  declaredTests?: DeclaredTest[];
  trace?: TraceMatrix;
}

const DESIGN_SECTIONS: [string, RegExp][] = [
  ["구조", /구조|architecture|structure/i],
  ["모듈", /모듈|module/i],
  ["인터페이스", /인터페이스|interface|api/i],
  ["데이터 모델", /데이터|data/i],
  ["에러 처리", /에러|오류|error/i],
  ["의존성", /의존|dependenc/i],
];

function rel(featureId: string, name: string): string {
  return `.harness/features/${featureId}/${name}`;
}

function finish(kind: CheckKind, issues: Issue[], extra: Partial<CheckResult> = {}): CheckResult {
  return { kind, ok: !issues.some((i) => i.severity === "error"), issues, ...extra };
}

export function checkSpec(root: string, featureId: string): CheckResult {
  const file = rel(featureId, "spec.md");
  const text = readTextIfExists(featureFile(root, featureId, "spec.md"));
  if (text === null)
    return finish("spec", [{ severity: "error", file, message: "spec.md가 없습니다" }]);
  const { spec, issues } = parseSpec(text, file);
  return finish("spec", issues, { spec });
}

export function checkDesign(root: string, featureId: string, config: Config): CheckResult {
  const s = checkSpec(root, featureId);
  const issues = [...s.issues];
  const designFile = rel(featureId, "design.md");
  const design = readTextIfExists(featureFile(root, featureId, "design.md"));
  if (design === null || !design.trim()) {
    issues.push({
      severity: "error",
      file: designFile,
      message: "design.md가 없거나 비어 있습니다",
    });
  } else {
    const headings = design
      .split("\n")
      .filter((l) => /^##\s/.test(l))
      .join("\n");
    for (const [name, re] of DESIGN_SECTIONS) {
      if (!re.test(headings)) {
        issues.push({
          severity: "warning",
          file: designFile,
          message: `design.md에 '${name}' 섹션(## 헤딩)이 없습니다`,
        });
      }
    }
  }
  const tasksFile = rel(featureId, "tasks.md");
  const tasksText = readTextIfExists(featureFile(root, featureId, "tasks.md"));
  if (tasksText === null) {
    issues.push({ severity: "error", file: tasksFile, message: "tasks.md가 없습니다" });
    return finish("design", issues, { spec: s.spec });
  }
  const { doc, issues: tIssues } = parseTasks(tasksText, tasksFile);
  issues.push(...tIssues);
  const testsDir = normalizeRelative(config.tests.dir) ?? config.tests.dir;
  for (const f of doc.testFiles) {
    if (!f.startsWith(testsDir.replace(/\/$/, "") + "/")) {
      issues.push({
        severity: "warning",
        file: tasksFile,
        message: `test_files가 tests.dir(${testsDir}) 밖에 있습니다: ${f}`,
      });
    }
  }
  let trace: TraceMatrix | undefined;
  if (s.spec && s.spec.acs.length) {
    trace = buildTraceMatrix({ acs: s.spec.acs, tasks: doc.tasks });
    issues.push(...withFiles(trace.issues, featureId));
  }
  return finish("design", issues, { spec: s.spec, tasks: doc, trace });
}

/** 테스트 소스에서 선언을 찾아 AC 추적을 검사한다(실행은 하지 않음) */
export function checkTests(
  root: string,
  featureId: string,
  config: Config,
  runner: Runner,
): CheckResult {
  const d = checkDesign(root, featureId, config);
  const issues = [...d.issues];
  if (!d.spec || !d.tasks) return finish("tests", issues, { spec: d.spec, tasks: d.tasks });
  const declared: DeclaredTest[] = [];
  for (const f of d.tasks.testFiles) {
    const abs = resolveInside(root, f);
    if (!fs.existsSync(abs)) {
      issues.push({
        severity: "error",
        file: f,
        message: "tasks.md의 test_files에 적힌 테스트 파일이 없습니다",
      });
      continue;
    }
    const found = runner.scanSource(f, fs.readFileSync(abs, "utf8"));
    if (found.length === 0)
      issues.push({ severity: "error", file: f, message: "테스트 선언을 찾지 못했습니다" });
    declared.push(...found);
  }
  const trace = buildTraceMatrix({
    acs: d.spec.acs,
    tasks: d.tasks.tasks,
    tests: declared,
    requireTests: true,
  });
  issues.push(...withFiles(trace.issues, featureId));
  return finish("tests", dedupe(issues), {
    spec: d.spec,
    tasks: d.tasks,
    declaredTests: declared,
    trace,
  });
}

function withFiles(issues: Issue[], featureId: string): Issue[] {
  return issues.map((i) =>
    i.file === "spec.md" || i.file === "tasks.md" ? { ...i, file: rel(featureId, i.file) } : i,
  );
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.severity}|${i.file}|${i.line}|${i.message}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}
