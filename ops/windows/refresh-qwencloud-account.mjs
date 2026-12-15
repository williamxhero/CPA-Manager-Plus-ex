import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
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
  if (individual?.status !== "active" && team?.status !== "active") {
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

async function store(cachePath, status, windows = []) {
  const data = {
    schemaVersion: 1,
    source: "qianwen_cli",
    scope: "account",
    status,
    observedAtMs: Date.now(),
    windows,
  };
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
    await unlink(pending).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function cliJSON(cliPath, args, timeout = 60_000) {
  const env = { ...process.env };
  // Keep this integrated flow on the official CLI's account login.
  delete env.QIANWEN_API_KEY;
  delete env.DASHSCOPE_API_KEY;
  const command = run(process.execPath, ["--dns-result-order=ipv4first", cliPath, ...args, "--format", "json"], {
    env,
    timeout,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  command.child.stdin.end();
  const { stdout } = await command;
  return JSON.parse(stdout);
}

function cliErrorCode(error) {
  try {
    return JSON.parse(error.stderr)?.error?.code;
  } catch {
    return undefined;
  }
}

async function queryEdition(cliPath, edition) {
  try {
    return await cliJSON(cliPath, ["subscription", "tokenplan", "status", "--edition", edition], 105_000);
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

async function queryTokenPlan(cliPath) {
  const first = await queryEdition(cliPath, "all") ?? {};
  if (readTokenPlan(first).status !== "error") return first;
  const unresolved = ["individual", "team"].filter(edition =>
    first[edition]?.status !== "not_subscribed");
  const attempts = await Promise.allSettled(unresolved.map(edition => queryEdition(cliPath, edition)));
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

// Login is interactive and must run at most once per manual refresh, including
// when the session expires between checking auth and reading the subscription.
export async function queryWithLogin(check, authorize, query) {
  try {
    const auth = await check();
    if (typeof auth.authenticated !== "boolean") throw new Error("Unknown authentication status.");
    if (auth.authenticated) return await query();
  } catch (error) {
    if (!requiresLogin(error)) throw error;
  }
  if (!(await authorize())) return null;
  return query();
}

async function refresh(cliPath, cachePath) {
  await store(cachePath, "pending");
  try {
    const result = await queryWithLogin(
      () => cliJSON(cliPath, ["auth", "status"]),
      async () => {
        await store(cachePath, "login_required");
        if (!(await login(cliPath))) return false;
        await store(cachePath, "pending");
        return true;
      },
      () => queryTokenPlan(cliPath)
    );
    if (result === null) return;
    const { status, windows } = readTokenPlan(result);
    await store(cachePath, status, windows);
    if (status === "error") process.exitCode = 1;
  } catch (error) {
    if (requiresLogin(error)) {
      await store(cachePath, "login_required");
    } else {
      await store(cachePath, "error");
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , cliPath, cachePath] = process.argv;
  // Keep CLI output, including the browser verification URL, out of task logs.
  await refresh(cliPath, cachePath).catch(() => { process.exitCode = 1; });
}
