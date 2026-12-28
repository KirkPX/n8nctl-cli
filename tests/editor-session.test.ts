import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { withEditorLock } from "../src/session-lock.js";
import { FAKE_EMAIL, FAKE_KEY, FAKE_PASSWORD, startFakeN8n, workflow, type FakeN8n } from "./fake-n8n.js";

const distIndex = path.resolve(import.meta.dirname ?? ".", "../dist/index.js");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), "n8nctl editor "));
  dirs.push(d);
  return d;
}

type Run = { code: number | null; stdout: string; stderr: string; json: any };

let fake: FakeN8n;
const A = "aaaaaaaaaaaaaaa1";
const B = "bbbbbbbbbbbbbbb2";

function n8nctl(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [distIndex, ...args], {
      env: {
        ...process.env,
        N8NCTL_BASE_URL: fake.url,
        N8NCTL_API_KEY: FAKE_KEY,
        N8NCTL_EMAIL: FAKE_EMAIL,
        N8NCTL_PASSWORD: FAKE_PASSWORD,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (c) => (stdout += c));
    child.stderr!.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.on("close", (code) => {
      let json: unknown = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        json = null;
      }
      resolve({ code, stdout, stderr, json });
    });
  });
}

const loginCalls = () => fake.requests.filter((r) => r.method === "POST" && r.path === "/rest/login");

beforeEach(async () => {
  fake = await startFakeN8n([
    workflow(A, "Orders sync", { active: true }),
    workflow(B, "Weekly report"),
  ]);
});

afterEach(async () => {
  await fake.close();
});

describe("editor session reuse", () => {
  it("reuses the saved cookie across three sequential commands and two parallel commands with exactly one sign-in", async () => {
    const dir = tempDir();
    const credFile = path.join(dir, "credentials.json");
    const cfgFile = path.join(dir, "config.json");
    const env = {
      N8NCTL_CLI_CREDENTIAL_STORE: "file",
      N8NCTL_CLI_CREDENTIALS_FILE: credFile,
      N8NCTL_CLI_CONFIG_FILE: cfgFile,
    };

    // Delay /rest/login so the two parallel processes genuinely overlap on cold start.
    fake.loginDelayMs = 100;

    // Two commands in parallel first (cold start), then three in a row: 5 commands, 1 sign-in total.
    const [p1, p2] = await Promise.all([
      n8nctl(["run", B], env),
      n8nctl(["archive", A], env),
    ]);
    expect(p1.code).toBe(0);
    expect(p2.code).toBe(0);
    expect(loginCalls()).toHaveLength(1);

    const s1 = await n8nctl(["unarchive", A], env);
    const s2 = await n8nctl(["archive", A], env);
    const s3 = await n8nctl(["run", B], env);
    expect([s1.code, s2.code, s3.code]).toEqual([0, 0, 0]);
    expect(loginCalls()).toHaveLength(1);

    // Cookie lives inside the existing credential store file, never a separate plain file.
    const stored = JSON.parse(readFileSync(credFile, "utf-8"));
    const sessionKey = Object.keys(stored).find((k) => k.includes("editor-session"));
    expect(sessionKey).toBeTruthy();
    expect(stored[sessionKey!]).toContain("n8n-auth=session-cookie");
    if (process.platform !== "win32") {
      expect(statSync(credFile).mode & 0o777).toBe(0o600);
    }
    // No extra cookie file left behind beside credentials.json.
    expect(readdirSync(dir).sort()).toEqual(["credentials.json"]);
  });

  it("performs one locked re-login and one retry on 401, even across parallel commands", async () => {
    const dir = tempDir();
    const credFile = path.join(dir, "credentials.json");
    const env = {
      N8NCTL_CLI_CREDENTIAL_STORE: "file",
      N8NCTL_CLI_CREDENTIALS_FILE: credFile,
      N8NCTL_CLI_CONFIG_FILE: path.join(dir, "config.json"),
    };

    // Cold sign-in saves session-cookie.
    expect((await n8nctl(["run", B], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(1);

    // Expire the old session on the server; next login will issue session-cookie-2.
    fake.editorCookie = "session-cookie-2";
    fake.loginDelayMs = 100;

    // Two parallel commands hit 401 with the old cookie; they share ONE re-login.
    const [r1, r2] = await Promise.all([
      n8nctl(["run", B], env),
      n8nctl(["archive", A], env),
    ]);
    expect(r1.code).toBe(0);
    expect(r2.code).toBe(0);
    expect(loginCalls()).toHaveLength(2);

    // A follow-up command reuses session-cookie-2 with no further sign-in.
    expect((await n8nctl(["unarchive", A], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(2);
  });

  it("stops after a single re-login when the server still rejects the fresh cookie with 401", async () => {
    const dir = tempDir();
    const credFile = path.join(dir, "credentials.json");
    const env = {
      N8NCTL_CLI_CREDENTIAL_STORE: "file",
      N8NCTL_CLI_CREDENTIALS_FILE: credFile,
      N8NCTL_CLI_CONFIG_FILE: path.join(dir, "config.json"),
    };

    // Initial login saves session-cookie.
    expect((await n8nctl(["run", B], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(1);

    // Server demands "server-only" but /rest/login issues "bad-cookie".
    fake.editorCookie = "server-only";
    fake.nextEditorCookie = "bad-cookie";

    const failed = await n8nctl(["run", B], env);
    expect(failed.code).toBe(1);
    expect(loginCalls()).toHaveLength(2);
  });

  it("clears the saved editor session on logout and auth --logout", async () => {
    const dir = tempDir();
    const credFile = path.join(dir, "credentials.json");
    const env = {
      N8NCTL_CLI_CREDENTIAL_STORE: "file",
      N8NCTL_CLI_CREDENTIALS_FILE: credFile,
      N8NCTL_CLI_CONFIG_FILE: path.join(dir, "config.json"),
    };

    expect((await n8nctl(["run", B], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(1);
    expect(readFileSync(credFile, "utf-8")).toContain("editor-session");

    // `n8nctl logout` clears it, so the next command must sign in again.
    expect((await n8nctl(["logout"], env)).code).toBe(0);
    expect(existsSync(credFile)).toBe(false);
    expect((await n8nctl(["run", B], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(2);
    expect(readFileSync(credFile, "utf-8")).toContain("editor-session");

    // `n8nctl auth --logout` also clears it.
    expect((await n8nctl(["auth", "--logout"], env)).code).toBe(0);
    expect(existsSync(credFile)).toBe(false);
    expect((await n8nctl(["run", B], env)).code).toBe(0);
    expect(loginCalls()).toHaveLength(3);
  });

  it("creates a mode 600 lock file while active and removes it after", async () => {
    const dir = tempDir();
    const lockPath = path.join(dir, "credentials.json.editor-session.lock");
    await withEditorLock(async () => {
      expect(existsSync(lockPath)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(lockPath).mode & 0o777).toBe(0o600);
      }
    }, lockPath);
    expect(existsSync(lockPath)).toBe(false);
  });

  // Windows ignores these modes, and root may write anywhere.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("works when nothing can be saved", async () => {
    const dir = tempDir();
    chmodSync(dir, 0o500);
    try {
      const env = { N8NCTL_CLI_CREDENTIAL_STORE: "file", N8NCTL_CLI_CREDENTIALS_FILE: path.join(dir, "credentials.json") };
      const result = await n8nctl(["run", B], env);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
