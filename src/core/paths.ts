import fs from "node:fs";
import path from "node:path";

/** 모든 경로는 대상 프로젝트 루트 기준 상대경로로 저장한다(NFR-1). */
export const HARNESS_DIR = ".harness";
export const CONFIG_FILE = "harness.yaml";

export function harnessDir(root: string): string {
  return path.join(root, HARNESS_DIR);
}
export function indexPath(root: string): string {
  return path.join(root, HARNESS_DIR, "index.json");
}
export function featuresDir(root: string): string {
  return path.join(root, HARNESS_DIR, "features");
}
export function featureDir(root: string, featureId: string): string {
  return path.join(featuresDir(root), featureId);
}
export function featureFile(root: string, featureId: string, name: string): string {
  return path.join(featureDir(root, featureId), name);
}

/** 상대경로를 POSIX 형식으로 정규화. 프로젝트 밖(..)이나 절대경로면 null. */
export function normalizeRelative(p: string): string | null {
  if (!p || path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) return null;
  const norm = path.posix.normalize(p.replace(/\\/g, "/"));
  if (norm === ".." || norm.startsWith("../")) return null;
  return norm.replace(/^\.\//, "");
}

/** root 안의 경로인지 확인하고 절대경로를 돌려준다. 밖이면 예외(NFR-3). */
export function resolveInside(root: string, rel: string): string {
  const norm = normalizeRelative(rel);
  if (norm === null) throw new Error(`프로젝트 밖의 경로는 사용할 수 없습니다: ${rel}`);
  return path.join(root, norm);
}

/**
 * 명령 안의 리포트 경로(실행 위치 workdir 기준)를 저장소 루트 기준으로 바꾼다.
 * 합친 결과가 저장소 안이면 ..도 허용. 밖이거나 절대경로면 null.
 */
export function repoPathFromWorkdir(workdir: string, p: string): string | null {
  if (!p || path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) return null;
  return normalizeRelative(path.posix.join(workdir || ".", p.replace(/\\/g, "/")));
}

export function toPosixRelative(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

/** cwd에서 위로 올라가며 harness.yaml 또는 .harness/가 있는 디렉터리를 찾는다. 없으면 cwd. */
export function findRoot(cwd: string): string {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE)) || fs.existsSync(path.join(dir, HARNESS_DIR)))
      return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(cwd);
    dir = parent;
  }
}
