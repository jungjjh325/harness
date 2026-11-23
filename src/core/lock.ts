import crypto from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { resolveInside, featureFile } from "./paths.js";
import { writeJsonAtomic } from "./fsutil.js";
import { ExitCode, HarnessError } from "./errors.js";

export const LockSchema = z.object({
  version: z.literal(1),
  approvedAt: z.string(),
  algorithm: z.literal("sha256"),
  /** 상대경로 → 해시. 줄바꿈을 LF로 정규화한 뒤 계산(기기 간 CRLF 차이 무시) */
  files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
});
export type Lock = z.infer<typeof LockSchema>;

export function hashFile(root: string, rel: string): string | null {
  const abs = resolveInside(root, rel);
  if (!fs.existsSync(abs)) return null;
  const text = fs.readFileSync(abs).toString("utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeLock(root: string, files: string[], approvedAt: string): Lock {
  const out: Record<string, string> = {};
  for (const f of [...files].sort()) {
    const h = hashFile(root, f);
    if (h === null)
      throw new HarnessError(`잠글 테스트 파일이 없습니다: ${f}`, ExitCode.VALIDATION);
    out[f] = h;
  }
  return { version: 1, approvedAt, algorithm: "sha256", files: out };
}

export interface LockCheck {
  ok: boolean;
  changed: string[];
  missing: string[];
}

export function verifyLock(root: string, lock: Lock): LockCheck {
  const changed: string[] = [];
  const missing: string[] = [];
  for (const [f, h] of Object.entries(lock.files)) {
    const cur = hashFile(root, f);
    if (cur === null) missing.push(f);
    else if (cur !== h) changed.push(f);
  }
  return { ok: !changed.length && !missing.length, changed, missing };
}

export function lockPath(root: string, featureId: string): string {
  return featureFile(root, featureId, "lock.json");
}

export function readLock(root: string, featureId: string): Lock | null {
  const p = lockPath(root, featureId);
  if (!fs.existsSync(p)) return null;
  const r = LockSchema.safeParse(JSON.parse(fs.readFileSync(p, "utf8")));
  if (!r.success)
    throw new HarnessError("lock.json 스키마 오류. 자동 복구하지 않습니다.", ExitCode.INTERNAL);
  return r.data;
}

export function writeLock(root: string, featureId: string, lock: Lock): void {
  writeJsonAtomic(lockPath(root, featureId), lock);
}

export function describeLockCheck(c: LockCheck): string {
  const parts: string[] = [];
  if (c.changed.length) parts.push(`변경됨: ${c.changed.join(", ")}`);
  if (c.missing.length) parts.push(`없음: ${c.missing.join(", ")}`);
  return `잠긴 테스트 파일이 바뀌었습니다(${parts.join("; ")})`;
}
