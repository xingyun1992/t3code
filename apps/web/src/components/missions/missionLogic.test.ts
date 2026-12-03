import { describe, expect, it } from "vite-plus/test";

import {
  buildCoordinatorPrompt,
  buildMissionGraph,
  buildNodeLineage,
  buildPolicyUpdatePrompt,
  buildWatchdogTaskPrompt,
  buildWaveCapBreakerPrompt,
  cleanCommandPreview,
  cleanDisplayPrompt,
  countWavesFromProjection,
  discoverMissionSummaries,
  evaluateWaveCapState,
  extractInlineFileChangeDiff,
  extractLatestCheckpointTurnCount,
  extractMissionBoardPlan,
  formatDurationMs,
  formatReviewDiffPreview,
  normalizeMissionPolicy,
  parseIsoMs,
  splitReadableBlocks,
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
    expect(child?.ticker).toBe("运行测试 · pnpm test src/rbac.test.ts");
    expect(formatDurationMs(child?.elapsedMs)).toBe("04m00s");
    expect(graph.plannedWaves).toHaveLength(1);
    expect(graph.stats.plannedTaskCount).toBe(2);
  });

  it("cleans pwsh wrappers, orders DateTime.Utc waves chronologically, and splits dense prose", () => {
    const pwshCmd =
      '"C:\\Users\\xinyun\\AppData\\Local\\Microsoft\\WindowsApps\\Microsoft.PowerShell_8wekyb3d8bbwe\\pwsh.exe" -Command \'$x=1; yarn node --test tests/cooperative-drafts.test.js\'';
    const cleaned = cleanCommandPreview(pwshCmd);
    expect(cleaned).toContain("运行测试");
    expect(cleaned).not.toMatch(/WindowsApps|PowerShell/i);

    expect(parseIsoMs({ epochMillis: 1700000000000 })).toBe(1700000000000);

    const graph = buildMissionGraph({
      rootThreadId: "root-1",
      environmentId: "env-1",
      familyThreads: [
        { id: "root-1", environmentId: "env-1", title: "主会话", status: "idle" },
        {
          id: "thread:delegated-task:w2",
          environmentId: "env-1",
          title: "第二波任务",
          status: "running",
          createdAt: { epochMillis: Date.parse("2026-12-02T08:32:00Z") },
          lineage: { rootThreadId: "root-1", parentThreadId: "root-1", relationshipToParent: "subagent" },
        },
        {
          id: "thread:subagent:w1",
          environmentId: "env-1",
          title: "第一波任务",
          status: "completed",
          createdAt: { epochMillis: Date.parse("2026-12-02T03:22:00Z") },
          lineage: { rootThreadId: "root-1", parentThreadId: "root-1", relationshipToParent: "subagent" },
        },
      ],
      projectionsById: new Map([
        [
          "root-1",
          {
            runs: [
              { id: "run:9", ordinal: 9, status: "completed" },
              { id: "run:10", ordinal: 10, status: "completed" },
            ],
            subagents: [
              {
                id: "sa-1",
                runId: "run:9",
                childThreadId: "thread:subagent:w1",
                status: "completed",
                startedAt: { epochMillis: Date.parse("2026-12-02T03:22:00Z") },
                summary: "已补齐供应商待审核列表与审批操作。",
              },
              {
                id: "sa-2",
                runId: "run:10",
                childThreadId: "thread:delegated-task:w2",
                status: "running",
                startedAt: { epochMillis: Date.parse("2026-12-02T08:32:00Z") },
              },
            ],
          },
        ],
        [
          "thread:subagent:w1",
          {
            visibleTurnItems: [{ item: { type: "command_execution", input: pwshCmd } }],
          },
        ],
      ]),
    });

    expect(graph.nodesById.get("thread:subagent:w1")?.waveIndex).toBe(1);
    expect(graph.nodesById.get("thread:delegated-task:w2")?.waveIndex).toBe(2);
    expect(graph.nodesById.get("thread:subagent:w1")?.ticker).toBe("已补齐供应商待审核列表与审批操作。");

    const lineage = buildNodeLineage("thread:delegated-task:w2", graph.nodesById);
    expect(lineage.map((n) => n.id)).toEqual(["root-1", "thread:delegated-task:w2"]);

    const briefClean = cleanDisplayPrompt("Act as the implementation sub-agent for this task.\n\n从当前父会话继续。");
    expect(briefClean).toBe("从当前父会话继续。");

    const dense =
      "从当前父会话提交 b9c9695 的独立工作树继续采购全模块审计已列明的需求中心缺项。第一业务切片是独立物料计划采购建议的自定义付款方式与定金编辑，同会话后续按条件实现按份额采购。先用 Chrome 隔离回放实际旧入口并核对 DTO、权限、精度、份额为 0 等边界场景。每个可验切片用 Yarn 与本地单测验证，完成后逐文件提交并汇报验收结果。";
    const blocks = splitReadableBlocks(dense);
    expect(blocks.length).toBeGreaterThanOrEqual(2);

    const psScript = '\'$p=""D:/workspace/vue/userLogin/foo.vue"; Get-Content $p';
    const cleanedPs = cleanCommandPreview(psScript);
    expect(cleanedPs).not.toMatch(/\$p=/);
    expect(cleanedPs).toMatch(/检索|脚本/);
  });

  it("strictly isolates family and never leaks subagents from other missions", () => {
    const graph = buildMissionGraph({
      rootThreadId: "mission-A",
      environmentId: "env-1",
      familyThreads: [
        {
          id: "mission-A",
          environmentId: "env-1",
          title: "采购主会话",
          status: "idle",
          lineage: { rootThreadId: "mission-A", parentThreadId: null, relationshipToParent: null },
        },
        {
          id: "child-A1",
          environmentId: "env-1",
          title: "采购子任务 1",
          status: "completed",
          lineage: { rootThreadId: "mission-A", parentThreadId: "mission-A", relationshipToParent: "subagent" },
        },
        {
          id: "mission-B",
          environmentId: "env-1",
          title: "运维排查主会话",
          status: "idle",
          lineage: { rootThreadId: "mission-B", parentThreadId: null, relationshipToParent: null },
        },
        {
          id: "child-B1",
          environmentId: "env-1",
          title: "核实Nacos日志数据源",
          status: "completed",
          lineage: { rootThreadId: "mission-B", parentThreadId: "mission-B", relationshipToParent: "subagent" },
        },
      ],
      projectionsById: new Map([
        [
          "mission-A",
          {
            runs: [{ id: "run-A1", ordinal: 1, status: "completed" }],
            subagents: [
              { id: "sa-A1", runId: "run-A1", childThreadId: "child-A1", status: "completed", title: "采购子任务 1" },
            ],
          },
        ],
        [
          "mission-B",
          {
            runs: [{ id: "run-B1", ordinal: 1, status: "completed" }],
            subagents: [
              { id: "sa-B1", runId: "run-B1", childThreadId: "child-B1", status: "completed", title: "核实Nacos日志数据源" },
              { id: "sa-B2", runId: "run-B1", childThreadId: "child-B2", status: "completed", title: "线上排查租户活跃度" },
            ],
          },
        ],
      ]),
    });

    expect(graph.allChildren).toHaveLength(1);
    expect(graph.allChildren[0]?.id).toBe("child-A1");
    expect(graph.nodesById.has("mission-B")).toBe(false);
    expect(graph.nodesById.has("child-B1")).toBe(false);
    expect(graph.nodesById.has("child-B2")).toBe(false);
  });

  it("counts waves accurately, trips hard wave-cap breaker once per cap, and re-arms on cap raise", () => {
    const waves = countWavesFromProjection({
      runs: [
        { id: "r1", ordinal: 1 },
        { id: "r2", ordinal: 2 },
        { id: "r3", ordinal: 3 },
      ],
      subagents: [
        { id: "s1", runId: "r1", startedAt: "2026-12-02T10:00:00Z" },
        { id: "s2", runId: "r1", startedAt: "2026-12-02T10:00:05Z" },
        { id: "s3", runId: "r2", startedAt: "2026-12-02T10:20:00Z" },
        { id: "s4", runId: "r3", startedAt: "2026-12-02T10:40:00Z" },
      ],
    });
    expect(waves).toBe(3);

    const policy = normalizeMissionPolicy({ maxWaves: 3, autoLoop: true, updatedAt: 1000 });
    expect(evaluateWaveCapState(policy, 2, { hasExplicitPolicy: true }).shouldTripBreaker).toBe(false);
    const atCap = evaluateWaveCapState(policy, 3, { hasExplicitPolicy: true });
    expect(atCap.capReached).toBe(true);
    expect(atCap.remainingWaves).toBe(0);
    expect(atCap.shouldTripBreaker).toBe(true);

    const tripped = normalizeMissionPolicy({ ...policy, breakerTrippedForCap: 3 });
    expect(evaluateWaveCapState(tripped, 3, { hasExplicitPolicy: true }).shouldTripBreaker).toBe(false);

    const raised = normalizeMissionPolicy({ ...tripped, maxWaves: 5, breakerTrippedForCap: null });
    expect(evaluateWaveCapState(raised, 3, { hasExplicitPolicy: true }).remainingWaves).toBe(2);
    expect(evaluateWaveCapState(raised, 5, { hasExplicitPolicy: true }).shouldTripBreaker).toBe(true);

    const hardMsg = buildPolicyUpdatePrompt(policy, { currentWave: 4, missionTitle: "采购迁移" });
    expect(hardMsg).toContain("[T3_MISSION_WAVE_CAP_REACHED]");
    expect(buildWaveCapBreakerPrompt(policy, { currentWave: 3, missionTitle: "采购迁移" })).toContain(
      "当前已执行第 3 波次",
    );
  });

  it("parses Effect v4 epochMilliseconds and groups truncated older Wave 1 ahead of newer Wave 2", () => {
    expect(parseIsoMs({ _tag: "Utc", epochMilliseconds: 1796229016209 })).toBe(1796229016209);
    expect(parseIsoMs({ toJSON: () => "2026-12-02T16:30:16.209Z" })).toBe(
      Date.parse("2026-12-02T16:30:16.209Z"),
    );

    const w1Base = Date.parse("2026-12-02T16:30:16.209Z");
    const w2Base = Date.parse("2026-12-03T00:27:05.248Z");
    const graph = buildMissionGraph({
      rootThreadId: "root-wh",
      environmentId: "env-1",
      familyThreads: [
        {
          id: "root-wh",
          environmentId: "env-1",
          title: "迁移仓库与物流菜单功能",
          status: "running",
          createdAt: { _tag: "Utc", epochMilliseconds: w1Base - 120_000 },
          lineage: { rootThreadId: "root-wh", parentThreadId: null, relationshipToParent: null },
        },
        {
          id: "thread:delegated-task:command%3Amcp%3Af3c4b793-dd8d-48ec-8c82-89b5fa52b007%3Adelegate-task%3Awh-01",
          environmentId: "env-1",
          title: "仓库完整迁移 01",
          status: "completed",
          createdAt: { _tag: "Utc", epochMilliseconds: w1Base },
          lineage: { rootThreadId: "root-wh", parentThreadId: "root-wh", relationshipToParent: "subagent" },
        },
        {
          id: "thread:delegated-task:command%3Amcp%3Af3c4b793-dd8d-48ec-8c82-89b5fa52b007%3Adelegate-task%3Awh-02",
          environmentId: "env-1",
          title: "仓库完整迁移 02",
          status: "failed",
          createdAt: { _tag: "Utc", epochMilliseconds: w1Base + 198_000 },
          lineage: { rootThreadId: "root-wh", parentThreadId: "root-wh", relationshipToParent: "subagent" },
        },
        {
          id: "thread:delegated-task:command%3Amcp%3Af3c4b793-dd8d-48ec-8c82-89b5fa52b007%3Adelegate-task%3Awh-03",
          environmentId: "env-1",
          title: "仓库完整迁移 03",
          status: "completed",
          createdAt: { _tag: "Utc", epochMilliseconds: w1Base + 210_000 },
          lineage: { rootThreadId: "root-wh", parentThreadId: "root-wh", relationshipToParent: "subagent" },
        },
        {
          id: "thread:delegated-task:command%3Amcp%3Acba7fe24-1451-4934-a0b4-d1e9d7c7ca87%3Adelegate-task%3Aw2-01",
          environmentId: "env-1",
          title: "仓库第 2 波 · 01",
          status: "running",
          createdAt: { _tag: "Utc", epochMilliseconds: w2Base },
          lineage: { rootThreadId: "root-wh", parentThreadId: "root-wh", relationshipToParent: "subagent" },
        },
        {
          id: "thread:delegated-task:command%3Amcp%3Acba7fe24-1451-4934-a0b4-d1e9d7c7ca87%3Adelegate-task%3Aw2-02",
          environmentId: "env-1",
          title: "仓库第 2 波 · 02",
          status: "running",
          createdAt: { _tag: "Utc", epochMilliseconds: w2Base + 10_000 },
          lineage: { rootThreadId: "root-wh", parentThreadId: "root-wh", relationshipToParent: "subagent" },
        },
      ],
      projectionsById: new Map([
        [
          "root-wh",
          {
            runs: [{ id: "run:21", ordinal: 21, status: "completed" }],
            subagents: [
              {
                id: "sa-w1-failed",
                runId: "run:1",
                childThreadId:
                  "thread:delegated-task:command%3Amcp%3Af3c4b793-dd8d-48ec-8c82-89b5fa52b007%3Adelegate-task%3Awh-02",
                status: "failed",
                startedAt: { _tag: "Utc", epochMilliseconds: w1Base + 198_000 },
              },
              {
                id: "sa-w2-1",
                runId: "run:21",
                childThreadId:
                  "thread:delegated-task:command%3Amcp%3Acba7fe24-1451-4934-a0b4-d1e9d7c7ca87%3Adelegate-task%3Aw2-01",
                status: "running",
                startedAt: { _tag: "Utc", epochMilliseconds: w2Base },
              },
              {
                id: "sa-w2-2",
                runId: "run:21",
                childThreadId:
                  "thread:delegated-task:command%3Amcp%3Acba7fe24-1451-4934-a0b4-d1e9d7c7ca87%3Adelegate-task%3Aw2-02",
                status: "running",
                startedAt: { _tag: "Utc", epochMilliseconds: w2Base + 10_000 },
              },
            ],
          },
        ],
      ]),
    });

    expect(graph.waves).toHaveLength(2);
    expect(graph.waves[0]?.nodes).toHaveLength(3);
    expect(graph.waves[1]?.nodes).toHaveLength(2);
    expect(graph.waves[0]?.nodes[0]?.title).toBe("仓库完整迁移 01");
    expect(graph.waves[1]?.nodes[0]?.title).toBe("仓库第 2 波 · 01");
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

    const pol = normalizeMissionPolicy(
      {
        autoLoop: false,
        maxWaves: 8,
        maxConcurrency: 4,
        enableWatchdog: true,
        watchdogMinutes: 15,
        verificationCommand: "yarn build && yarn test",
        acceptanceCriteria: "Chrome 回放通过\n逐文件本地提交",
        completionMarker: "采购审计清单全部完成",
      },
      { currentWave: 4 },
    );
    expect(pol.autoLoop).toBe(false);
    expect(pol.maxWaves).toBe(8);
    expect(pol.watchdogMinutes).toBe(15);

    const policyMsg = buildPolicyUpdatePrompt(pol, { currentWave: 4, missionTitle: "采购迁移" });
    expect(policyMsg).toContain("[T3_MISSION_POLICY_UPDATE]");
    expect(policyMsg).toContain("关闭自动循环");
    expect(policyMsg).toContain("采购审计清单全部完成");

    const watchdogMsg = buildWatchdogTaskPrompt(pol, { missionTitle: "采购迁移" });
    expect(watchdogMsg).toContain("编排指挥台定时巡检");
    expect(watchdogMsg).toContain("采购审计清单全部完成");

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
