import { describe, expect, it } from "vite-plus/test";

import {
  antigravityQuotaSummaryToWindows,
  parseAntigravityQuotaSummary,
} from "./antigravityUsageLimits.ts";

function makeCliResponse(groups: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    status: "SUCCESS",
    num_turns: 0,
    usage: { total_tokens: 0 },
    command: { name: "usage", data: { groups } },
    ...extra,
  });
}

describe("antigravityUsageLimits", () => {
  it("maps official Antigravity CLI /usage JSON onto T3 usage windows", () => {
    const summary = parseAntigravityQuotaSummary(
      makeCliResponse([
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.22,
              reset_time: "2026-11-27T05:21:17Z",
            },
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.63,
              reset_time: "2026-12-03T09:22:54Z",
            },
          ],
        },
        {
          name: "Gemini 4 Argon",
          buckets: [
            { id: "gemini-argon-wtu-weekly", window: "weekly", remaining_fraction: 0 },
            { id: "disabled", remaining_fraction: 0.5, disabled: true },
            { id: "invalid", remaining_fraction: 1.5 },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ]),
    );

    expect(summary.groups).toHaveLength(3);
    const windows = antigravityQuotaSummaryToWindows(summary);
    expect(windows).toEqual([
      {
        id: "gemini-5h",
        kind: "session",
        label: "Gemini Models (5h)",
        usedPercent: 78,
        resetsAt: "2026-11-27T05:21:17Z",
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Gemini Models (weekly)",
        usedPercent: 37,
        resetsAt: "2026-12-03T09:22:54Z",
        windowDurationMins: 10_080,
      },
      {
        id: "gemini-argon-wtu-weekly",
        kind: "weekly",
        label: "Gemini 4 Argon (weekly)",
        usedPercent: 100,
        windowDurationMins: 10_080,
      },
      {
        id: "3p-weekly",
        kind: "weekly",
        label: "Claude and GPT models (weekly)",
        usedPercent: 0,
        windowDurationMins: 10_080,
      },
    ]);
  });

  it("rejects non-JSON, failed commands, model turns, and empty groups", () => {
    for (const payload of [
      "not JSON",
      makeCliResponse([], { num_turns: 1 }),
      makeCliResponse([], { status: "ERROR" }),
      makeCliResponse([]),
    ]) {
      expect(() => parseAntigravityQuotaSummary(payload)).toThrow();
    }
  });
});
