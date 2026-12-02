import { describe, expect, it } from "vite-plus/test";

import {
  buildCoordinatorPrompt,
  buildMissionGraph,
  cleanDisplayPrompt,
  discoverMissionSummaries,
  extractInlineFileChangeDiff,
  extractLatestCheckpointTurnCount,
  extractMissionBoardPlan,
  formatDurationMs,
  formatReviewDiffPreview,
} from "./missionLogic";

describe("missionLogic", () => {
  it("groups children under root and ranks active missions first", () => {
    const list = discoverMissionSummaries([
      {
        id: "solo-1",
        environmentId: "env-local",
        title: "普通独立聊天",
        status: "idle",
        updatedAt: "2026-12-02T11:59:00Z",
        lineage: { rootThreadId: "solo-1", parentThreadId: null, relationshipToParent: null },
      },
      {
        id: "root-active",
        environmentId: "env-local",
        title: "重构鉴权系统",
        status: "idle",
        updatedAt: "2026-12-02T11:00:00Z",
        lineage: { rootThreadId: "root-active", parentThreadId: null, relationshipToParent: null },
      },
      {
        id: "child-run-1",
        environmentId: "env-local",
        title: "后端 RBAC 实现",
        status: "running",
        updatedAt: "2026-12-02T11:20:00Z",
        lineage: {
          rootThreadId: "root-active",
          parentThreadId: "root-active",
          relationshipToParent: "subagent",
        },
      },
    ]);
    expect(list).toHaveLength(2);
    expect(list[0]?.rootThreadId).toBe("root-active");
    expect(list[0]?.isMission).toBe(true);
    expect(list[0]?.runningChildren).toBe(1);
    expect(list[1]?.isMission).toBe(false);
  });

  it("clusters subagents into waves, extracts command_execution input, and parses board plan", () => {
    const graph = buildMissionGraph({
      rootThreadId: "main-1",
      environmentId: "env-1",
      familyThreads: [
        {
          id: "main-1",
          environmentId: "env-1",
          title: "[编排] 权限与队列改造",
          status: "idle",
          createdAt: "2026-12-02T11:00:00Z",
          updatedAt: "2026-12-02T11:15:00Z",
          lineage: { rootThreadId: "main-1", parentThreadId: null, relationshipToParent: null },
        },
        {
          id: "sub-w1",
          environmentId: "env-1",
          title: "契约 Schema 定义",
          status: "running",
          branch: "wt/schema",
          createdAt: "2026-12-02T11:01:00Z",
          lineage: { rootThreadId: "main-1", parentThreadId: "main-1", relationshipToParent: "subagent" },
        },
      ],
      projectionsById: new Map([
        [
          "main-1",
          {
            runs: [{ id: "run-1", createdAt: "2026-12-02T11:00:05Z", status: "completed" }],
            subagents: [
              {
                id: "sa-1",
                runId: "run-1",
                childThreadId: "sub-w1",
                role: "design",
                status: "running",
                prompt: "设计 PermissionSchema",
                startedAt: "2026-12-02T11:01:00Z",
              },
            ],
            messages: [
              { id: "m1", role: "user", text: "# 大任务目标\n完成权限重构\n\n[T3_AUTO_COORDINATOR_PROTOCOL]\n内部协议" },
              {
                id: "m2",
                role: "assistant",
                text: 'Wave 1 派发完成。\n<!-- T3_MISSION_BOARD\n{"currentWave":1,"maxWaves":4,"pendingWaves":[{"wave":2,"title":"实现","tasks":["A","B"]}]}\n-->',
              },
            ],
          },
        ],
        [
          "sub-w1",
          {
            visibleTurnItems: [{ item: { type: "command_execution", input: "pnpm test src/rbac.test.ts" } }],
          },
        ],
      ]),
      nowMs: Date.parse("2026-12-02T11:05:00Z"),
    });

    expect(graph.rootNode.brief).toBe("完成权限重构");
    expect(graph.waves).toHaveLength(1);
    const child = graph.nodesById.get("sub-w1");
    expect(child?.ticker).toBe("> pnpm test src/rbac.test.ts");
    expect(formatDurationMs(child?.elapsedMs)).toBe("04m00s");
    expect(graph.plannedWaves).toHaveLength(1);
    expect(graph.stats.plannedTaskCount).toBe(2);
  });

  it("generates coordinator prompt and extracts checkpoint/review diffs", () => {
    const prompt = buildCoordinatorPrompt({
      goal: "实现订单导出",
      maxWaves: 6,
      useWorktrees: true,
      enableWatchdog: true,
      watchdogMinutes: 12,
      verificationCommand: "pnpm test",
    });
    expect(cleanDisplayPrompt(prompt)).toBe("实现订单导出");
    expect(extractMissionBoardPlan({ messages: [{ role: "assistant", text: prompt }] })?.maxWaves).toBe(6);

    expect(
      extractLatestCheckpointTurnCount({
        runs: [
          { id: "r1", status: "completed" },
          { id: "r2", status: "running" },
        ],
        checkpoints: [
          { id: "c1", runId: "r1", status: "ready", appRunOrdinal: 3 },
          { id: "c2", runId: "r2", status: "ready", appRunOrdinal: 4 },
        ],
      }),
    ).toBe(3);

    expect(
      formatReviewDiffPreview({
        sources: [{ kind: "working-tree", title: "Uncommitted", diff: "diff --git a/a.ts b/a.ts\n+1" }],
      }),
    ).toBe("# Uncommitted\ndiff --git a/a.ts b/a.ts\n+1");

    expect(
      extractInlineFileChangeDiff({
        visibleTurnItems: [{ item: { type: "file_change", diffStr: "--- a/x.ts\n+++ b/x.ts\n+ok" } }],
      }),
    ).toContain("+ok");
  });
});
