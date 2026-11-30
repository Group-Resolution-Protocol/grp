import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { withExclusiveFileLock } from "./exclusive-file-lock.js";

export interface ResourceObservation {
  generation: string;
  value: Record<string, unknown>;
}
export interface ResourceObservationUpdate {
  scope: string;
  key: string;
  before: string | null;
  value: Record<string, unknown>;
}
// Local guard certificates only. Never a credential, ACK, or authority grant.
// Eviction requires another deliberate read; it never substitutes fresh state.
const MAX_VALUE = 256_000;
const MAX_ENTRIES = 128;
const file = (config: string) => `${config}.resource-observations-v1`;
const keyFor = (scope: string, key: string) =>
  createHash("sha256")
    .update(JSON.stringify([scope, key]))
    .digest("hex");
function load(path: string): Record<string, ResourceObservation> {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ENTRIES * MAX_VALUE)
      throw new Error("Unsafe resource observation file");
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).filter(([, item]) => {
        const entry = item as ResourceObservation;
        return (
          entry &&
          typeof entry.generation === "string" &&
          entry.value &&
          typeof entry.value === "object" &&
          !Array.isArray(entry.value)
        );
      }),
    ) as Record<string, ResourceObservation>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
export function resourceObservation(
  config: string,
  scope: string,
  key: string,
): ResourceObservation | undefined {
  return load(file(config))[keyFor(scope, key)];
}
export function rememberResourceObservation(
  config: string,
  update: ResourceObservationUpdate,
): void {
  if (Buffer.byteLength(JSON.stringify(update.value)) > MAX_VALUE) return;
  const path = file(config);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  withExclusiveFileLock(`${path}.lock`, {}, () => {
    const data = load(path);
    const key = keyFor(update.scope, update.key);
    // A partial/historical delivery cannot undo a newer read or our own write.
    if ((data[key]?.generation ?? null) !== update.before) return;
    delete data[key];
    data[key] = { generation: randomUUID(), value: update.value };
    const entries = Object.entries(data).slice(-MAX_ENTRIES);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(Object.fromEntries(entries)), { flag: "wx", mode: 0o600 });
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
  });
}
