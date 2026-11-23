import fs from "node:fs";
import { z } from "zod";
import { indexPath, featureDir, featureFile, harnessDir } from "./paths.js";
import { writeJsonAtomic, writeFileAtomic, readTextIfExists, type Clock } from "./fsutil.js";
import { ExitCode, HarnessError } from "./errors.js";
import { initialState, readState, writeState, type State } from "./state.js";
import { transition } from "./transitions.js";

export const IndexSchema = z.object({
  version: z.literal(1),
  nextSeq: z.number().int().min(1),
  active: z.string().nullable(),
  features: z.array(z.object({ id: z.string(), title: z.string(), createdAt: z.string() })),
});
export type Index = z.infer<typeof IndexSchema>;

export function emptyIndex(): Index {
  return { version: 1, nextSeq: 1, active: null, features: [] };
}

export function isInitialized(root: string): boolean {
  return fs.existsSync(indexPath(root));
}

export function readIndex(root: string): Index {
  const text = readTextIfExists(indexPath(root));
  if (text === null) {
    throw new HarnessError(
      ".harness/가 없습니다. 먼저 'harness init'을 실행하세요.",
      ExitCode.USAGE,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HarnessError(
      ".harness/index.json이 손상되었습니다. 자동 복구하지 않습니다.",
      ExitCode.INTERNAL,
    );
  }
  const r = IndexSchema.safeParse(raw);
  if (!r.success) throw new HarnessError(".harness/index.json 스키마 오류.", ExitCode.INTERNAL);
  return r.data;
}

export function writeIndex(root: string, index: Index): void {
  writeJsonAtomic(indexPath(root), index);
}

/** 한 줄 요구사항 → 영문 소문자 슬러그. 영문이 없으면 'feature'. */
export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 40)
    .replace(/-+$/, "");
  return s || "feature";
}

export function createFeature(
  root: string,
  request: string,
  clock: Clock,
  opts: { slug?: string } = {},
): State {
  const index = readIndex(root);
  if (index.active) {
    const cur = readState(root, index.active);
    if (cur.phase !== "done") {
      throw new HarnessError(
        `진행 중인 피처가 있습니다: ${index.active} (${cur.phase}). 피처는 한 번에 하나만 active입니다.`,
        ExitCode.USAGE,
      );
    }
  }
  const text = request.trim();
  if (!text) throw new HarnessError("요구사항이 비어 있습니다", ExitCode.USAGE);
  const seq = String(index.nextSeq).padStart(3, "0");
  const slug = opts.slug ? slugify(opts.slug) : slugify(text);
  const id = `F-${seq}-${slug}`;
  fs.mkdirSync(featureDir(root, id), { recursive: true });
  const at = clock();
  writeFileAtomic(
    featureFile(root, id, "request.md"),
    `# 요구사항 원문\n\n- 받은 시각: ${at}\n\n${text}\n`,
  );
  let state = initialState(id);
  state = transition(state, "spec", { actor: "ai", clock, note: "new" });
  writeState(root, state);
  index.features.push({ id, title: text.split("\n")[0].slice(0, 100), createdAt: at });
  index.active = id;
  index.nextSeq += 1;
  writeIndex(root, index);
  return state;
}

export function activeFeatureId(root: string): string | null {
  return readIndex(root).active;
}

export function requireActive(root: string): State {
  const id = activeFeatureId(root);
  if (!id)
    throw new HarnessError(
      "active 피처가 없습니다. 'harness new \"<요구사항>\"'으로 시작하세요.",
      ExitCode.USAGE,
    );
  return readState(root, id);
}

export function ensureHarnessDir(root: string): void {
  fs.mkdirSync(harnessDir(root), { recursive: true });
}
