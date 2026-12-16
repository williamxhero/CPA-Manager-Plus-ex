import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const periods = new Map([
  ["5h", "5-hour"],
  ["five_hour", "5-hour"],
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
]);
const seats = new Map([
  ["standard", "Standard seats"],
  ["pro", "Pro seats"],
  ["max", "Max seats"],
]);
const knownEdition = edition => ["active", "not_subscribed"].includes(edition?.status);

function readNumber(value) {
  if (typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    value = Number(value);
  }
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value : undefined;
}

function readResetAt(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
}

function accountWindow(edition, name, reading) {
  const totalCredits = readNumber(reading.totalCredits ?? reading.total);
  const usedCredits = readNumber(reading.usedCredits ?? reading.used);
  const remainingCredits = readNumber(reading.remainingCredits ?? reading.remaining);
  const usedPct = readNumber(reading.usedPct);
  const remainingPct = readNumber(reading.remainingPct);
  const resetAt = readResetAt(reading.resetAt ?? reading.resetTime);
  if (usedCredits !== undefined || remainingCredits !== undefined) {
    const used = usedCredits ?? (totalCredits >= remainingCredits
      ? totalCredits - remainingCredits : undefined);
    return { edition, name, unit: "credits", used, remaining: remainingCredits, total: totalCredits, resetAt };
  }
  if (usedPct <= 100 || remainingPct <= 100) {
    const used = usedPct <= 100 ? usedPct : 100 - remainingPct;
    const remaining = remainingPct <= 100 ? remainingPct : 100 - usedPct;
    return { edition, name, unit: "percent", used: Number(used.toFixed(2)), remaining: Number(remaining.toFixed(2)), total: 100, resetAt };
  }
  if (totalCredits !== undefined || resetAt !== undefined) {
    return { edition, name, unit: "credits", total: totalCredits, resetAt };
  }
}

export function readTokenPlan(result) {
  const { individual, team } = result ?? {};
  if (individual?.status === "not_subscribed" && team?.status === "not_subscribed") {
    return { status: "no_plan", windows: [] };
  }
  if (!knownEdition(individual) || !knownEdition(team)) {
    return { status: "error", windows: [] };
  }
  const windows = [];
  const add = (edition, name, reading) => {
    if (!name || !reading) return;
    const window = accountWindow(edition, name, reading);
    if (window && !windows.some(existing => existing.edition === edition && existing.name === name)) {
      windows.push(window);
    }
  };
  if (individual?.status === "active") {
    for (const tier of Array.isArray(individual.tiers) ? individual.tiers : []) {
      add("individual", periods.get(tier?.windowType), tier);
    }
    add("individual", "Weekly", individual.weeklyCredits);
    add("individual", "Monthly", individual.monthlyCredits);
  }
  if (team?.status === "active") {
    add("team", "5-hour", team.fiveHourCredits);
    add("team", "Weekly", team.weeklyCredits);
    for (const summary of Array.isArray(team.seatSummaries) ? team.seatSummaries : []) {
      add("team", seats.get(String(summary?.seatType).toLowerCase()), summary);
    }
  }
  return { status: "success", windows };
}

async function removeFile(path) {
  await unlink(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function store(cachePath, data) {
  const pending = `${cachePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(pending, JSON.stringify(data) + "\n", { flag: "wx" });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(pending, cachePath);
        break;
      } catch (error) {
        if (attempt === 3 || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
        await delay(100);
      }
    }
  } finally {
    await removeFile(pending);
  }
}

async function cliJSON(cliPath, args, timeout = 60_000, signal) {
  signal?.throwIfAborted();
  const env = { ...process.env };
  // Keep this integrated flow on the official CLI's account login.
  delete env.QIANWEN_API_KEY;
  delete env.DASHSCOPE_API_KEY;
  const command = run(process.execPath, ["--dns-result-order=ipv4first", cliPath, ...args, "--format", "json"], {
    env,
    signal,
    timeout,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  command.child.stdin.end();
  const closed = new Promise(resolveClose => command.child.once("close", resolveClose));
  try {
    const { stdout } = await command;
    return JSON.parse(stdout);
  } finally {
    await closed;
  }
}

function cliErrorCode(error) {
  try {
    return JSON.parse(error.stderr)?.error?.code;
  } catch {
    return undefined;
  }
}

async function queryEdition(cliPath, edition, signal) {
  try {
    return await cliJSON(cliPath, ["subscription", "tokenplan", "status", "--edition", edition], 105_000, signal);
  } catch (error) {
    const code = cliErrorCode(error);
    if (!error.killed && code !== "NETWORK_ERROR" && code !== "TOKENPLAN_STATUS_UNAVAILABLE") {
      throw error;
    }
    try {
      return JSON.parse(error.stdout);
    } catch {
      return {};
    }
  }
}

async function queryTokenPlan(cliPath, signal) {
  const first = await queryEdition(cliPath, "all", signal) ?? {};
  const unresolved = ["individual", "team"].filter(edition => !knownEdition(first[edition]));
  if (!unresolved.length) return first;
  const attempts = await Promise.allSettled(unresolved.map(edition => queryEdition(cliPath, edition, signal)));
  for (const [index, attempt] of attempts.entries()) {
    const edition = unresolved[index];
    if (attempt.status === "fulfilled" && attempt.value?.[edition]) {
      first[edition] = attempt.value[edition];
    }
  }
  if (readTokenPlan(first).status === "error") {
    const failure = attempts.find(attempt => attempt.status === "rejected");
    if (failure) throw failure.reason;
  }
  return first;
}

async function login(cliPath) {
  const initialized = await cliJSON(cliPath, ["auth", "login", "--init-only"]);
  if (initialized.events?.some(event => event.event === "already_authenticated")) return true;
  const link = initialized.events?.find(event => event.event === "device_code")?.verification_url;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.username || url.password ||
      !/^(?:[a-z0-9-]+\.)*(?:qianwenai\.com|aliyun\.com)$/.test(url.hostname)) {
    throw new Error("Invalid QianWen browser verification URL.");
  }
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    '$ErrorActionPreference = "Stop"; Start-Process -FilePath $env:CPA_QWENCLOUD_VERIFICATION_URL'], {
    env: { ...process.env, CPA_QWENCLOUD_VERIFICATION_URL: url.href },
    timeout: 15_000,
    windowsHide: true,
  });
  try {
    await cliJSON(cliPath, ["auth", "login", "--complete", "--timeout", "300"], 330_000);
  } catch {
    return false;
  }
  return (await cliJSON(cliPath, ["auth", "status"])).authenticated === true;
}

function requiresLogin(error) {
  return ["AUTH_REQUIRED", "CS_DATA_AUTH_REQUIRED"].includes(cliErrorCode(error));
}

// A supplied authorization callback permits one interactive login per attempt.
export async function queryWithLogin(check, authorize, query) {
  try {
    const auth = await check();
    if (typeof auth.authenticated !== "boolean") throw new Error("Unknown authentication status.");
    if (auth.authenticated) return await query(auth);
  } catch (error) {
    if (!requiresLogin(error)) throw error;
  }
  if (!authorize || !(await authorize())) return null;
  const auth = await check();
  if (auth.authenticated !== true) return null;
  return query(auth);
}

function accountFingerprint(auth) {
  const id = auth.user?.aliyunId;
  if (typeof id === "string" && id.trim()) {
    return createHash("sha256").update("CPA QwenCloud account\0").update(id.trim()).digest("hex");
  }
}

async function load(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

export async function refreshAccount(cachePath, { check, authorize, query, signal }) {
  const stem = cachePath.slice(0, cachePath.length - extname(cachePath).length);
  const lastSuccessPath = `${stem}-last-success.json`;
  const ownerPath = `${stem}-owner.json`;
  let owner = await load(ownerPath);
  const previous = await load(cachePath);
  const retainPrevious = previous?.schemaVersion === 1 && previous.source === "qianwen_cli" &&
    previous.scope === "account" && previous.status === "success" &&
    previous.cacheGeneration === owner?.generation && previous.observedAtMs > 0 &&
    Array.isArray(previous.windows) && previous.windows.length > 0;
  if (retainPrevious) await store(lastSuccessPath, previous);
  const writeStatus = async (status, windows = []) => {
    const data = {
      schemaVersion: 1,
      source: "qianwen_cli",
      scope: "account",
      status,
      observedAtMs: Date.now(),
      windows,
      cacheGeneration: owner?.generation,
    };
    await store(cachePath, data);
    if (status === "success" && windows.length > 0) await store(lastSuccessPath, data);
    if (status === "no_plan") await removeFile(lastSuccessPath);
  };
  const bind = async fingerprint => {
    owner = { fingerprint, generation: randomUUID() };
    await writeStatus("pending");
    await store(ownerPath, owner);
    await removeFile(lastSuccessPath);
  };
  try {
    signal?.throwIfAborted();
    await writeStatus("pending");
    let verified;
    const result = await queryWithLogin(
      check,
      authorize && (async () => {
        await writeStatus("login_required");
        return authorize();
      }),
      async auth => {
        const fingerprint = accountFingerprint(auth);
        signal?.throwIfAborted();
        if (!fingerprint) {
          await bind(null);
          throw new Error("Unknown QwenCloud account.");
        }
        if (owner && owner.fingerprint !== fingerprint) await bind(fingerprint);
        if (authorize) await writeStatus("pending");
        const reading = await query();
        const current = await check();
        if (current.authenticated !== true) return null;
        const currentFingerprint = accountFingerprint(current);
        if (currentFingerprint !== fingerprint) {
          await bind(currentFingerprint ?? null);
          throw new Error("QwenCloud account changed during refresh.");
        }
        verified = fingerprint;
        return reading;
      }
    );
    signal?.throwIfAborted();
    if (result === null) {
      await writeStatus("login_required");
      return 0;
    }
    const { status, windows } = readTokenPlan(result);
    if (status === "success" && windows.length === 0) {
      await writeStatus("error");
      return 1;
    }
    if (!owner && (status === "success" || status === "no_plan")) {
      owner = { fingerprint: verified, generation: randomUUID() };
      await store(ownerPath, owner);
    }
    await writeStatus(status, windows);
    return status === "error" ? 1 : 0;
  } catch (error) {
    if (signal?.aborted) return 0;
    if (requiresLogin(error)) {
      await writeStatus("login_required");
      return 0;
    }
    await writeStatus("error");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , cliPath, cachePath, mode = "manual"] = process.argv;
  const priority = new AbortController();
  if (mode === "silent") {
    process.stdin.once("end", () => priority.abort());
    process.stdin.resume();
  }
  // Keep CLI output, including the browser verification URL, out of task logs.
  try {
    process.exitCode = await refreshAccount(cachePath, {
      check: () => cliJSON(cliPath, ["auth", "status"], 60_000, priority.signal),
      authorize: mode === "manual" ? () => login(cliPath) : undefined,
      query: () => queryTokenPlan(cliPath, priority.signal),
      signal: priority.signal,
    });
  } catch {
    process.exitCode = 1;
  } finally {
    if (mode === "silent") process.stdin.destroy();
  }
}
