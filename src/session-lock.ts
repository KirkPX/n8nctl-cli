import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { credentialsFilePath } from "./auth.js";
import { ConfigError } from "./errors.js";

const STALE_MS = 60_000;
const WAIT_TIMEOUT_MS = 60_000;
const POLL_MS = 30;

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** A read-only home, as in some containers. Nothing is saved there, so there is nothing to share. */
function cannotWrite(error: unknown): boolean {
  return ["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "");
}

async function isStale(lockPath: string): Promise<boolean> {
  try {
    const content = await readFile(lockPath, "utf-8");
    const pid = Number(content.split(":")[0]);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && processIsGone(pid)) {
      return true;
    }
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > STALE_MS;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

async function release(lockPath: string, token: string): Promise<void> {
  try {
    const current = await readFile(lockPath, "utf-8");
    if (current.trim() !== token) return;
    await unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

/**
 * Serialize editor sign-ins and 401 refreshes across processes with a mode-600
 * lock file beside the credentials file. Holds no secrets, only `<pid>:<uuid>`.
 */
export async function withEditorLock<T>(
  work: () => Promise<T> | T,
  lockPath = `${credentialsFilePath()}.editor-session.lock`
): Promise<T> {
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  let acquired = false;

  try {
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  } catch (error) {
    if (cannotWrite(error)) return await work();
    throw error;
  }

  try {
    while (!acquired) {
      try {
        await writeFile(lockPath, `${token}\n`, { flag: "wx", mode: 0o600 });
        if (process.platform !== "win32") await chmod(lockPath, 0o600).catch(() => undefined);
        acquired = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // Windows refuses a file that another command is deleting, for a moment.
        const busy = code === "EEXIST" || (process.platform === "win32" && (code === "EPERM" || code === "EBUSY" || code === "EACCES"));
        if (!busy && cannotWrite(error)) break;
        if (!busy) throw error;
        if (await isStale(lockPath)) {
          await unlink(lockPath).catch(() => undefined);
          continue;
        }
        if (Date.now() >= deadline) {
          throw new ConfigError("Another n8nctl command is still signing in to the editor.");
        }
        await delay(POLL_MS);
      }
    }
    return await work();
  } finally {
    if (acquired) await release(lockPath, token);
  }
}
