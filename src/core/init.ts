import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExitCode, HarnessError } from "./errors.js";
import { CONFIG_FILE } from "./paths.js";
import { parseConfig, type Config } from "./config.js";
import { emptyIndex, isInitialized, writeIndex, ensureHarnessDir } from "./feature.js";
import { writeFileAtomic, readTextIfExists } from "./fsutil.js";

export const TEMPLATES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "templates",
);

export interface Detected {
  runner: Config["runner"];
  name: string;
  test: string;
  lint: string;
  typecheck: string;
  testsDir: string;
  evidence: string[];
  /** commands.*를 실행할 폴더(저장소 루트 기준). 기본 "." */
  projectRoot: string;
}

const PYTEST_CMD =
  "python3 -m pytest -q -p no:cacheprovider -o junit_family=xunit1 --junitxml=.harness/tmp/junit.xml";
const VITEST_CMD = "npx vitest run --reporter=json --outputFile=.harness/tmp/vitest.json";

const has = (root: string, f: string) => fs.existsSync(path.join(root, f));

/** 대상 프로젝트 파일을 보고 스택을 추정한다(추정일 뿐, 사용자 확인 후 기록) */
export function detectStack(root: string): Detected | null {
  const name =
    path
      .basename(path.resolve(root))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-") || "project";
  const pkgText = readTextIfExists(path.join(root, "package.json"));
  const pyFiles = [
    "pyproject.toml",
    "pytest.ini",
    "setup.cfg",
    "requirements.txt",
    "setup.py",
    "tox.ini",
  ].filter((f) => has(root, f));
  if (pkgText) {
    let pkg: { name?: string; dependencies?: object; devDependencies?: object } = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      /* 무시 */
    }
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const evidence = ["package.json"];
    if ("vitest" in deps) evidence.push("vitest 의존성");
    const eslint =
      "eslint" in deps ||
      ["eslint.config.js", "eslint.config.mjs", ".eslintrc.json", ".eslintrc.cjs"].some((f) =>
        has(root, f),
      );
    const ts = has(root, "tsconfig.json");
    if ("vitest" in deps || !pyFiles.length) {
      return {
        runner: "vitest",
        name: (pkg.name ?? name).replace(/^@[^/]+\//, ""),
        test: VITEST_CMD,
        lint: eslint ? "npx eslint ." : "",
        typecheck: ts ? "npx tsc --noEmit" : "",
        testsDir: has(root, "tests") ? "tests" : has(root, "test") ? "test" : "tests",
        evidence: [...evidence, ...(eslint ? ["eslint"] : []), ...(ts ? ["tsconfig.json"] : [])],
        projectRoot: ".",
      };
    }
  }
  if (pyFiles.length) {
    const pyproject = readTextIfExists(path.join(root, "pyproject.toml")) ?? "";
    const ruff = has(root, "ruff.toml") || /\[tool\.ruff/.test(pyproject);
    const mypy = has(root, "mypy.ini") || /\[tool\.mypy/.test(pyproject);
    return {
      runner: "pytest",
      name,
      test: PYTEST_CMD,
      lint: ruff ? "ruff check ." : "",
      typecheck: mypy ? "mypy ." : "",
      testsDir: has(root, "tests") ? "tests" : "test",
      evidence: [...pyFiles, ...(ruff ? ["ruff"] : []), ...(mypy ? ["mypy"] : [])],
      projectRoot: ".",
    };
  }
  return null;
}

export function defaultsFor(runner: Config["runner"], root: string): Detected {
  const d = detectStack(root);
  if (d && d.runner === runner) return d;
  const name =
    path
      .basename(path.resolve(root))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-") || "project";
  return {
    runner,
    name,
    test: runner === "vitest" ? VITEST_CMD : PYTEST_CMD,
    lint: "",
    typecheck: "",
    testsDir: "tests",
    evidence: [],
    projectRoot: ".",
  };
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "venv",
  "__pycache__",
  "tests",
  "test",
]);

/** 루트와 바로 아래 폴더에서 스택 근거 파일을 찾는다. 결과의 경로는 저장소 루트 기준으로 맞춘다. */
export function detectCandidates(root: string): Detected[] {
  const out: Detected[] = [];
  const top = detectStack(root);
  if (top) out.push(top);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    /* 없음 */
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
    const d = detectStack(path.join(root, e.name));
    if (d) out.push(forSubdir(d, e.name, top?.name ?? d.name));
  }
  return out;
}

/** 하위 폴더 기준으로 추정한 설정을 project.root 규칙에 맞게 바꾼다 */
export function forSubdir(d: Detected, sub: string, name = d.name): Detected {
  if (sub === "." || !sub) return { ...d, projectRoot: "." };
  const up = sub
    .split("/")
    .filter(Boolean)
    .map(() => "..")
    .join("/");
  // 리포트는 저장소 루트의 .harness/tmp/에 쓴다(project.root 안에 .harness/가 생기면 안 된다)
  const test = d.test.replace(/(=)(\.harness\/)/, `$1${up}/$2`);
  return {
    ...d,
    name,
    test,
    testsDir: `${sub}/${d.testsDir}`,
    evidence: d.evidence.map((e) => (/\./.test(e) && !e.includes(" ") ? `${sub}/${e}` : e)),
    projectRoot: sub,
  };
}

export function renderConfig(d: Detected): string {
  const tpl = fs.readFileSync(path.join(TEMPLATES_DIR, "harness.yaml"), "utf8");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return tpl
    .replace("{{name}}", d.name)
    .replace("{{projectRoot}}", d.projectRoot)
    .replace("{{runner}}", d.runner)
    .replace("{{test}}", esc(d.test))
    .replace("{{lint}}", esc(d.lint))
    .replace("{{typecheck}}", esc(d.typecheck))
    .replace("{{testsDir}}", esc(d.testsDir));
}

export interface InitResult {
  configWritten: boolean;
  indexCreated: boolean;
  claudeFiles: string[];
  skipped: string[];
}

export function initProject(
  root: string,
  d: Detected,
  opts: { withClaude?: boolean; force?: boolean } = {},
): InitResult {
  const res: InitResult = {
    configWritten: false,
    indexCreated: false,
    claudeFiles: [],
    skipped: [],
  };
  const cfgPath = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(cfgPath) || opts.force) {
    const text = renderConfig(d);
    const { issues } = parseConfig(text);
    if (issues.length)
      throw new HarnessError("생성한 harness.yaml이 유효하지 않습니다", ExitCode.INTERNAL, issues);
    writeFileAtomic(cfgPath, text);
    res.configWritten = true;
  } else res.skipped.push(CONFIG_FILE);
  ensureHarnessDir(root);
  if (!isInitialized(root)) {
    writeIndex(root, emptyIndex());
    res.indexCreated = true;
  }
  // 실행 산출물(러너 리포트)은 커밋하지 않는다
  const gi = path.join(root, ".gitignore");
  const giText = readTextIfExists(gi) ?? "";
  if (!/^\.harness\/tmp\/?$/m.test(giText)) {
    writeFileAtomic(gi, `${giText}${giText && !giText.endsWith("\n") ? "\n" : ""}.harness/tmp/\n`);
  }
  if (opts.withClaude) {
    const r = installClaudeTemplates(root, !!opts.force);
    res.claudeFiles.push(...r.written);
    res.skipped.push(...r.skipped);
  }
  return res;
}

/** src/templates/claude/** → <대상>/.claude/** 복사. 기존 파일은 --force 없이 덮어쓰지 않는다. */
export function installClaudeTemplates(
  root: string,
  force: boolean,
): { written: string[]; skipped: string[] } {
  const written: string[] = [];
  const skipped: string[] = [];
  const src = path.join(TEMPLATES_DIR, "claude");
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else {
        const relPath = path.relative(src, abs).split(path.sep).join("/");
        if (relPath === "settings.json") continue;
        const dst = path.join(root, ".claude", relPath);
        if (fs.existsSync(dst) && !force) skipped.push(`.claude/${relPath}`);
        else {
          writeFileAtomic(dst, fs.readFileSync(abs, "utf8"));
          written.push(`.claude/${relPath}`);
        }
      }
    }
  };
  walk(src);
  // 사람 전용 명령은 Claude Code가 실행하려 할 때 반드시 사람에게 묻도록 권한 규칙을 병합한다
  const settingsSrc = path.join(src, "settings.json");
  if (fs.existsSync(settingsSrc)) {
    const want = JSON.parse(fs.readFileSync(settingsSrc, "utf8")) as {
      permissions: { ask: string[] };
    };
    const dst = path.join(root, ".claude", "settings.json");
    const cur = fs.existsSync(dst) ? JSON.parse(fs.readFileSync(dst, "utf8")) : {};
    cur.permissions ??= {};
    cur.permissions.ask = [...new Set([...(cur.permissions.ask ?? []), ...want.permissions.ask])];
    writeFileAtomic(dst, JSON.stringify(cur, null, 2) + "\n");
    written.push(".claude/settings.json (permissions.ask 병합)");
  }
  return { written, skipped };
}
