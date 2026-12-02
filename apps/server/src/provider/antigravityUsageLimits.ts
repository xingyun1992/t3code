// @effect-diagnostics-next-line nodeBuiltinImport:off - ExecFile avoids shell overhead and supports AbortSignal + windowsHide.
import * as NodeChildProcess from "node:child_process";

import type {
  ProviderInstanceId,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class AntigravityQuotaProbeError extends Schema.TaggedError<AntigravityQuotaProbeError>()(
  "AntigravityQuotaProbeError",
  { message: Schema.String },
) {}

export interface AntigravityQuotaBucket {
  readonly bucketId: string;
  readonly remainingFraction: number;
  readonly window?: string;
  readonly displayName?: string;
  readonly resetTime?: string;
}

export interface AntigravityQuotaGroup {
  readonly displayName?: string;
  readonly buckets: ReadonlyArray<AntigravityQuotaBucket>;
}

export interface AntigravityQuotaSummary {
  readonly groups: ReadonlyArray<AntigravityQuotaGroup>;
}

export function parseAntigravityQuotaSummary(stdout: string): AntigravityQuotaSummary {
  const result = JSON.parse(stdout) as {
    status?: unknown;
    num_turns?: unknown;
    usage?: { total_tokens?: unknown };
    command?: {
      name?: unknown;
      data?: {
        groups?: ReadonlyArray<{
          name?: unknown;
          buckets?: ReadonlyArray<{
            id?: unknown;
            name?: unknown;
            window?: unknown;
            remaining_fraction?: unknown;
            reset_time?: unknown;
            disabled?: unknown;
          }>;
        }>;
      };
    };
  };
  const groups = result?.command?.data?.groups;
  if (
    result?.status !== "SUCCESS" ||
    result.num_turns !== 0 ||
    result.usage?.total_tokens !== 0 ||
    result.command?.name !== "usage" ||
    !Array.isArray(groups)
  ) {
    throw new Error("Antigravity CLI did not return a quota report.");
  }

  const summaryGroups: AntigravityQuotaGroup[] = [];
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue;
    const buckets: AntigravityQuotaBucket[] = [];
    for (const bucket of group.buckets) {
      const fraction = bucket?.remaining_fraction;
      if (
        !bucket ||
        bucket.disabled ||
        typeof bucket.id !== "string" ||
        !bucket.id.trim() ||
        typeof fraction !== "number" ||
        !Number.isFinite(fraction) ||
        fraction < 0 ||
        fraction > 1
      ) {
        continue;
      }
      const resetTime =
        typeof bucket.reset_time === "string" && Date.parse(bucket.reset_time) > 0
          ? bucket.reset_time
          : undefined;
      buckets.push({
        bucketId: bucket.id,
        remainingFraction: fraction,
        ...(typeof bucket.window === "string" ? { window: bucket.window } : {}),
        ...(typeof bucket.name === "string" ? { displayName: bucket.name } : {}),
        ...(resetTime !== undefined ? { resetTime } : {}),
      });
    }
    if (buckets.length > 0) {
      summaryGroups.push({
        ...(typeof group.name === "string" ? { displayName: group.name } : {}),
        buckets,
      });
    }
  }
  if (summaryGroups.length === 0) {
    throw new Error("Antigravity CLI returned no quota buckets.");
  }
  return { groups: summaryGroups };
}

function classifyWindow(
  window: string | undefined,
  bucketId: string,
): { readonly kind: ServerProviderUsageWindow["kind"]; readonly durationMins?: number } {
  const token = `${window ?? ""} ${bucketId}`.toLowerCase();
  if (token.includes("5h") || token.includes("session")) {
    return { kind: "session", durationMins: 300 };
  }
  if (token.includes("week")) {
    return { kind: "weekly", durationMins: 10_080 };
  }
  if (token.includes("month")) {
    return { kind: "monthly" };
  }
  return { kind: "other" };
}

export function antigravityQuotaSummaryToWindows(
  summary: AntigravityQuotaSummary,
): ReadonlyArray<ServerProviderUsageWindow> {
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of summary.groups) {
    const groupLabel = group.displayName?.trim();
    for (const bucket of group.buckets) {
      const { kind, durationMins } = classifyWindow(bucket.window, bucket.bucketId);
      const bucketName = bucket.displayName?.trim() || bucket.window?.trim() || bucket.bucketId;
      const label =
        groupLabel && !bucketName.toLowerCase().includes(groupLabel.toLowerCase())
          ? `${groupLabel} (${bucketName})`
          : bucketName;
      windows.push({
        id: bucket.bucketId,
        kind,
        label,
        usedPercent: clampPercent(Math.round((1 - bucket.remainingFraction) * 100)),
        ...(bucket.resetTime ? { resetsAt: bucket.resetTime } : {}),
        ...(durationMins !== undefined ? { windowDurationMins: durationMins } : {}),
      });
    }
  }
  return windows;
}

function runAntigravityQuotaCli(
  executable: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly timeout: number;
  },
) {
  return Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        const child = NodeChildProcess.execFile(
          executable,
          [...args],
          {
            cwd: options.cwd,
            env: options.env,
            timeout: options.timeout,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
            signal,
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end();
      }),
    catch: () => new AntigravityQuotaProbeError({ message: "Antigravity CLI did not respond." }),
  });
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly profileDirectory: string;
  readonly authMethod: string;
  readonly resolveInstallation: Effect.Effect<
    {
      readonly executablePath: string;
      readonly version: string | null;
      readonly harnessPath?: string | null;
    },
    unknown
  >;
  readonly environment: NodeJS.ProcessEnv;
}) {
  let cached: { readonly startedAt: number; readonly limits: ServerProviderUsageLimits } | undefined;

  const probe: Effect.Effect<ServerProviderUsageLimits> = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (String(input.instanceId) !== "antigravity" || input.authMethod !== "oauth-personal") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    const startedAt = yield* Clock.currentTimeMillis;
    if (cached && startedAt - cached.startedAt < 60_000) return cached.limits;

    const installation = yield* input.resolveInstallation;
    const cliOptions = {
      cwd: input.profileDirectory,
      env: {
        ...input.environment,
        GEMINI_HOME: input.profileDirectory,
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      },
    };
    const versionText =
      installation.harnessPath != null
        ? ""
        : (installation.version ??
          (yield* runAntigravityQuotaCli(installation.executablePath, ["--version"], {
            ...cliOptions,
            timeout: 4_000,
          })));
    const version = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(versionText.trim());
    const major = Number(version?.[1] ?? 0);
    const minor = Number(version?.[2] ?? 0);
    const patch = Number(version?.[3] ?? 0);
    if (major < 1 || (major === 1 && (minor < 5 || (minor === 5 && patch < 1)))) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "Gemini limits require Antigravity CLI 1.5.1 or later.",
      });
    }

    const stdout = yield* runAntigravityQuotaCli(
      installation.executablePath,
      ["--print", "/usage", "--output-format", "json", "--print-timeout", "15s"],
      { ...cliOptions, timeout: 18_000 },
    );
    const windows = yield* Effect.try({
      try: () => antigravityQuotaSummaryToWindows(parseAntigravityQuotaSummary(stdout)),
      catch: () =>
        new AntigravityQuotaProbeError({ message: "Invalid Antigravity CLI quota response." }),
    });
    const limits = makeUsageLimits({ checkedAt, windows });
    cached = { startedAt, limits };
    return limits;
  }).pipe(
    Effect.catch(() =>
      Effect.gen(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message:
            "Could not read Antigravity limits from the CLI. Check its Google sign-in and refresh provider status.",
        });
      }),
    ),
  );

  const clear = Effect.sync(() => {
    cached = undefined;
  });

  return { probe, clear };
});
