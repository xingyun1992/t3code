import "./missionStyles.css";

import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_MODEL,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { newMessageId, newThreadId } from "../../lib/utils";
import type { AppRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects, useThreadProjection, useThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { primaryServerProvidersAtom, serverEnvironment } from "../../state/server";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  buildCoordinatorPrompt,
  buildMissionGraph,
  buildNodeLineage,
  buildPauseLoopPrompt,
  buildPolicyUpdatePrompt,
  buildProgressPingPrompt,
  buildWatchdogTaskPrompt,
  buildWaveCapBreakerPrompt,
  countWavesFromProjection,
  discoverMissionSummaries,
  evaluateWaveCapState,
  extractInlineFileChangeDiff,
  extractLatestCheckpointTurnCount,
  formatDurationMs,
  formatReviewDiffPreview,
  formatShortTime,
  isNodeActive,
  normalizeMissionPolicy,
  parseIsoMs,
  splitReadableBlocks,
  type MissionBoundScheduledTaskLike,
  type MissionGraph,
  type MissionNode,
  type MissionPolicy,
  type MissionProjectionLike,
  type MissionShellLike,
  type MissionSummary,
} from "./missionLogic";

const POLICY_STORAGE_KEY = "t3-custom-mission-policies:v1";

function readStoredPolicies(): Record<string, Partial<MissionPolicy>> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, Partial<MissionPolicy>>)
      : {};
  } catch {
    return {};
  }
}

function writeStoredPolicies(mapObj: Record<string, Partial<MissionPolicy>>): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(mapObj));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

const COMMAND_OPTS = { reportFailure: false, reportDefect: false } as const;
const QUERY_OPTS = { reportFailure: false, reportDefect: false, refresh: true } as const;
const DISCOVERY_QUERY_OPTS = { reportFailure: false, reportDefect: false, refresh: false } as const;

function readRouteThreadParams(
  router: AppRouter,
): { readonly environmentId: string; readonly threadId: string } | null {
  try {
    const matches = router?.state?.matches ?? [];
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const p = matches[i]?.params as { environmentId?: string; threadId?: string } | undefined;
      if (p?.environmentId && p?.threadId) {
        return { environmentId: p.environmentId, threadId: p.threadId };
      }
    }
  } catch {
    // Router state may still be initializing.
  }
  return null;
}

interface PortalHosts {
  readonly sidebarNav: HTMLElement | null;
  readonly workspacePage: HTMLElement | null;
  readonly threadPill: HTMLElement | null;
}

function usePortalHosts(): PortalHosts {
  const [hosts, setHosts] = useState<PortalHosts>({
    sidebarNav: null,
    workspacePage: null,
    threadPill: null,
  });

  useEffect(() => {
    if (typeof document === "undefined") return undefined;

    const ensureHosts = () => {
      try {
        let sidebarNav = document.querySelector<HTMLElement>("[data-t3-custom-missions-nav]");
        const sidebarInner =
          document.querySelector<HTMLElement>('[data-slot="sidebar-inner"]') ??
          document.querySelector<HTMLElement>('[data-sidebar="sidebar"]');
        if (sidebarInner && (!sidebarNav || !sidebarInner.contains(sidebarNav))) {
          sidebarNav?.remove();
          sidebarNav = document.createElement("div");
          sidebarNav.setAttribute("data-t3-custom-missions-nav", "true");
          const contentSlot = sidebarInner.querySelector<HTMLElement>('[data-slot="sidebar-content"]');
          if (contentSlot && contentSlot.parentNode) {
            contentSlot.parentNode.insertBefore(sidebarNav, contentSlot);
          } else {
            sidebarInner.prepend(sidebarNav);
          }
        } else if (!sidebarInner) {
          sidebarNav = null;
        }

        const inset = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]');
        let workspacePage = document.querySelector<HTMLElement>("[data-t3-custom-missions-page]");
        let threadPill = document.querySelector<HTMLElement>("[data-t3-custom-missions-pill]");

        if (inset) {
          if (!workspacePage || !inset.contains(workspacePage)) {
            workspacePage?.remove();
            workspacePage = document.createElement("div");
            workspacePage.setAttribute("data-t3-custom-missions-page", "true");
            inset.appendChild(workspacePage);
          }
          if (!threadPill || !inset.contains(threadPill)) {
            threadPill?.remove();
            threadPill = document.createElement("div");
            threadPill.setAttribute("data-t3-custom-missions-pill", "true");
            threadPill.className = "t3m-thread-pill-wrap";
            inset.appendChild(threadPill);
          }
        } else {
          workspacePage = null;
          threadPill = null;
        }

        setHosts((prev) =>
          prev.sidebarNav === sidebarNav &&
          prev.workspacePage === workspacePage &&
          prev.threadPill === threadPill
            ? prev
            : { sidebarNav, workspacePage, threadPill },
        );
      } catch (err) {
        console.error("[t3-custom-missions] Failed to mount portal hosts:", err);
      }
    };

    ensureHosts();
    const observer = new MutationObserver(() => ensureHosts());
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return hosts;
}

function ChildProjectionWatcher({
  environmentId,
  threadId,
  onProjection,
}: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly onProjection: (threadId: string, proj: MissionProjectionLike) => void;
}) {
  const ref = useMemo<ScopedThreadRef | null>(
    () =>
      environmentId && threadId
        ? { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) }
        : null,
    [environmentId, threadId],
  );
  const state = useThreadProjection(ref);
  const proj = (state?.projection ?? null) as unknown as MissionProjectionLike | null;
  useEffect(() => {
    if (threadId && proj) onProjection(threadId, proj);
  }, [threadId, proj, onProjection]);
  return null;
}

function PolicyWaveBreakerWatcher({
  missionKey,
  environmentId,
  threadId,
  missionTitle,
  policy,
  onTripBreaker,
  onWaveProgress,
}: {
  readonly missionKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly missionTitle: string;
  readonly policy: MissionPolicy;
  readonly onTripBreaker: (payload: {
    readonly missionKey: string;
    readonly environmentId: string;
    readonly rootThreadId: string;
    readonly missionTitle: string;
    readonly policy: MissionPolicy;
    readonly currentWave: number;
  }) => Promise<void>;
  readonly onWaveProgress: (payload: {
    readonly missionKey: string;
    readonly environmentId: string;
    readonly rootThreadId: string;
    readonly missionTitle: string;
    readonly policy: MissionPolicy;
    readonly currentWave: number;
  }) => Promise<void>;
}) {
  const ref = useMemo<ScopedThreadRef | null>(
    () =>
      environmentId && threadId
        ? { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) }
        : null,
    [environmentId, threadId],
  );
  const state = useThreadProjection(ref);
  const proj = (state?.projection ?? null) as unknown as MissionProjectionLike | null;
  const currentWave = useMemo(() => countWavesFromProjection(proj), [proj]);
  const lastReportedWaveRef = useRef(-1);

  useEffect(() => {
    if (!proj || currentWave <= 0) return;
    const capState = evaluateWaveCapState(policy, currentWave, { hasExplicitPolicy: true });
    if (capState.shouldTripBreaker) {
      void onTripBreaker({
        missionKey,
        environmentId,
        rootThreadId: threadId,
        missionTitle: proj?.thread?.title || missionTitle || "主会话",
        policy,
        currentWave,
      });
      return;
    }
    if (
      !capState.capReached &&
      policy.enableWatchdog &&
      lastReportedWaveRef.current !== currentWave
    ) {
      lastReportedWaveRef.current = currentWave;
      void onWaveProgress({
        missionKey,
        environmentId,
        rootThreadId: threadId,
        missionTitle: proj?.thread?.title || missionTitle || "主会话",
        policy,
        currentWave,
      });
    }
  }, [
    proj,
    currentWave,
    missionKey,
    environmentId,
    threadId,
    missionTitle,
    policy,
    onTripBreaker,
    onWaveProgress,
  ]);

  return null;
}

function RichTextBlocks({
  text,
  collapseLimit = 4,
  resetKey,
}: {
  readonly text: string;
  readonly collapseLimit?: number;
  readonly resetKey: string;
}) {
  const blocks = useMemo(() => splitReadableBlocks(text), [text]);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [resetKey]);

  if (blocks.length === 0) {
    return (
      <div className="t3m-rich-body">
        <p className="t3m-rich-p">暂无内容。</p>
      </div>
    );
  }

  const shouldCollapse = !expanded && blocks.length > collapseLimit;
  const shown = shouldCollapse ? blocks.slice(0, collapseLimit) : blocks;

  return (
    <div className="t3m-rich-body">
      {shown.map((b, idx) => {
        if (b.kind === "heading") {
          return (
            <div key={idx} className="t3m-rich-h">
              {b.text}
            </div>
          );
        }
        if (b.kind === "bullet") {
          return (
            <div key={idx} className="t3m-rich-li">
              {b.text}
            </div>
          );
        }
        if (b.kind === "code") {
          return (
            <pre key={idx} className="t3m-rich-code">
              {b.text}
            </pre>
          );
        }
        return (
          <p key={idx} className="t3m-rich-p">
            {b.text}
          </p>
        );
      })}
      {blocks.length > collapseLimit ? (
        <button
          type="button"
          className="t3m-expand-link"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "收起内容 ▴" : `展开全部（共 ${blocks.length} 段）▾`}
        </button>
      ) : null}
    </div>
  );
}

function renderNodeCard(
  node: MissionNode,
  selectedNodeId: string | null | undefined,
  onSelectNode: (id: string) => void,
  isCoord: boolean,
  parentNode: MissionNode | null,
) {
  const active = isNodeActive(node.status);
  const originLabel = isCoord
    ? null
    : parentNode && parentNode.kind !== "coordinator"
      ? `↳ 来自 ${parentNode.title.slice(0, 16)}`
      : node.kind === "fork"
        ? "↳ 分支 Fork"
        : "↳ 来自主会话";

  return (
    <button
      type="button"
      key={node.id}
      data-t3m-node-id={node.id}
      data-selected={String(selectedNodeId === node.id)}
      data-coordinator={String(isCoord)}
      className="t3m-node-card"
      onClick={() => onSelectNode(node.id)}
    >
      <div className="t3m-card-head">
        <span className="t3m-card-role">
          {isCoord ? node.roleLabel : `W${node.waveIndex} · ${node.roleLabel}`}
        </span>
        <span className="t3m-pill" data-status={node.status}>
          {active ? <span className="t3m-dot t3m-dot-pulse" /> : null}
          {node.statusLabel}
        </span>
      </div>
      {originLabel ? <div className="t3m-parent-origin">{originLabel}</div> : null}
      <div className="t3m-card-title">{node.title}</div>
      {node.ticker ? (
        <div className="t3m-card-summary" data-live={String(active)} title={node.ticker}>
          {node.ticker}
        </div>
      ) : null}
      <div className="t3m-card-foot">
        <span className="t3m-branch-tag" title={node.branch || node.worktreePath || ""}>
          {node.branch || (node.worktreePath ? "worktree" : isCoord ? "主控上下文" : "共享工作区")}
        </span>
        <span>
          {node.modelLabel}
          {node.elapsedMs !== null ? ` · ${formatDurationMs(node.elapsedMs)}` : ""}
        </span>
      </div>
    </button>
  );
}

function WaveSwimlaneTopology({
  graph,
  waveFilter,
  selectedNodeId,
  onSelectNode,
  nowTick,
}: {
  readonly graph: MissionGraph;
  readonly waveFilter: "all" | number;
  readonly selectedNodeId: string | null | undefined;
  readonly onSelectNode: (id: string) => void;
  readonly nowTick: number;
}) {
  const root = graph.rootNode;
  const visibleWaves = useMemo(() => {
    if (waveFilter === "all") return graph.waves;
    return graph.waves.filter((w) => w.waveIndex === waveFilter);
  }, [graph.waves, waveFilter]);

  return (
    <div className="t3m-topo-stage">
      <div className="t3m-coord-center">
        {renderNodeCard(root, selectedNodeId, onSelectNode, true, null)}
      </div>

      {visibleWaves.length === 0 ? (
        <div className="t3m-planned-strip" style={{ textAlign: "center" }}>
          <span style={{ fontSize: "12.5px", color: "var(--muted-foreground)" }}>
            {isNodeActive(root.status)
              ? "主会话正在拆解任务并准备派发第一波子会话…"
              : "该主会话暂无拆分出的子会话。可点击顶部「+ 新建自动化大任务」或从左侧「已拆分任务」切换查看历史多子会话任务。"}
          </span>
        </div>
      ) : (
        visibleWaves.map((wave, idx) => {
          const waveStatus =
            wave.runningCount > 0
              ? "running"
              : wave.waitingCount > 0
                ? "waiting_input"
                : wave.failedCount > 0
                  ? "failed"
                  : "completed";
          const waveSummaryLabel =
            wave.runningCount > 0
              ? `${wave.runningCount} 执行中 · ${wave.completedCount}/${wave.nodes.length} 已完成`
              : wave.waitingCount > 0
                ? `${wave.waitingCount} 待拍板 · ${wave.completedCount}/${wave.nodes.length} 已完成`
                : `${wave.completedCount}/${wave.nodes.length} 已汇报闭环`;

          const directInWave = wave.nodes.filter((n) => (n.depth || 1) === 1);
          const nestedInWave = wave.nodes.filter((n) => (n.depth || 1) > 1);
          const timeLabel = wave.startedAtMs ? formatShortTime(wave.startedAtMs, nowTick) : "";

          return (
            <React.Fragment key={`wave-lane-${wave.waveIndex}`}>
              <div className="t3m-flow-connector" aria-hidden="true">
                <div className="t3m-flow-stem" />
                <span className="t3m-flow-badge">
                  {idx === 0
                    ? `↓ 主会话拆解派发 · ${wave.nodes.length} 个并行子会话`
                    : `↓ 汇总验收后推进至第 ${wave.waveIndex} 波次`}
                </span>
                <div className="t3m-flow-stem" />
              </div>

              <div className="t3m-wave-lane" data-wave={String(wave.waveIndex)}>
                <div className="t3m-wave-lane-head">
                  <div className="t3m-wave-lane-title">
                    <span className="t3m-wave-tag">Wave {wave.waveIndex}</span>
                    <span>
                      第 {wave.waveIndex} 波次 · 共 {wave.nodes.length} 个子会话
                    </span>
                    {timeLabel ? (
                      <span
                        style={{
                          fontSize: "11px",
                          color: "var(--muted-foreground)",
                          fontWeight: 400,
                        }}
                      >
                        派发于 {timeLabel}
                      </span>
                    ) : null}
                  </div>
                  <span className="t3m-pill" data-status={waveStatus}>
                    {waveSummaryLabel}
                  </span>
                </div>

                <div className="t3m-cards-grid">
                  {(directInWave.length > 0 ? directInWave : wave.nodes).map((node) =>
                    renderNodeCard(
                      node,
                      selectedNodeId,
                      onSelectNode,
                      false,
                      (node.parentThreadId ? graph.nodesById.get(node.parentThreadId) : null) ?? root,
                    ),
                  )}
                </div>

                {nestedInWave.length > 0 ? (
                  <div className="t3m-nested-group">
                    <div className="t3m-level-label">
                      ↳ 嵌套派生子会话（第 2+ 级 · 共 {nestedInWave.length} 个）
                    </div>
                    <div className="t3m-cards-grid">
                      {nestedInWave.map((node) =>
                        renderNodeCard(
                          node,
                          selectedNodeId,
                          onSelectNode,
                          false,
                          (node.parentThreadId ? graph.nodesById.get(node.parentThreadId) : null) ??
                            root,
                        ),
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            </React.Fragment>
          );
        })
      )}

      {graph.plannedWaves.length > 0 ? (
        <div className="t3m-planned-strip">
          <div className="t3m-level-label">
            后续待解锁波次队列（待当前波次汇报合并后自动派发）
          </div>
          {graph.plannedWaves.map((pw, idx) => (
            <div key={`pw-${idx}`} className="t3m-chip-row">
              <span className="t3m-pill">
                Wave {pw.wave ?? idx + graph.waves.length + 1} · {pw.title ?? "后续阶段"}
              </span>
              {(Array.isArray(pw.tasks) ? pw.tasks : []).map((taskName, tIdx) => (
                <span key={`pwt-${tIdx}`} className="t3m-chip">
                  {String(taskName)}
                </span>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface ProjectOption {
  readonly id: string;
  readonly environmentId: string;
  readonly title?: string | null;
  readonly workspaceRoot?: string | null;
  readonly defaultBranch?: string | null;
  readonly archivedAt?: unknown;
}

interface ModelOptionEntry {
  readonly key: string;
  readonly instanceId: string;
  readonly model: string;
  readonly label: string;
}

function collectModelOptionsForEnv(
  envId: string | null | undefined,
  allShells: ReadonlyArray<MissionShellLike>,
): ModelOptionEntry[] {
  const options: ModelOptionEntry[] = [];
  const seen = new Set<string>();
  try {
    if (envId) {
      const providers = appAtomRegistry.get(
        serverEnvironment.providersValueAtom(EnvironmentId.make(envId)),
      );
      if (Array.isArray(providers)) {
        for (const p of providers) {
          if (!p?.enabled || !p.instanceId) continue;
          const models = Array.isArray(p.models) ? p.models : [];
          for (const m of models) {
            const slug = m?.slug;
            if (!slug) continue;
            const key = `${p.instanceId}::${slug}`;
            if (seen.has(key)) continue;
            seen.add(key);
            options.push({
              key,
              instanceId: p.instanceId,
              model: slug,
              label: `${p.provider || p.instanceId} · ${m.name || slug}`,
            });
          }
        }
      }
    }
  } catch {
    // Ignore provider atom read errors and fall back to existing thread models.
  }

  for (const s of allShells) {
    if (envId && s?.environmentId && s.environmentId !== envId) continue;
    const ms = s?.modelSelection as { instanceId?: string; model?: string } | null | undefined;
    if (ms && typeof ms === "object" && ms.instanceId && ms.model) {
      const key = `${ms.instanceId}::${ms.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        key,
        instanceId: ms.instanceId,
        model: ms.model,
        label: `${ms.model}（最近使用）`,
      });
    }
  }
  return options;
}

function NewMissionModal({
  projects,
  defaultProjectId,
  allShells,
  onClose,
  onCreate,
}: {
  readonly projects: ReadonlyArray<ProjectOption>;
  readonly defaultProjectId: string | null;
  readonly allShells: ReadonlyArray<MissionShellLike>;
  readonly onClose: () => void;
  readonly onCreate: (payload: {
    readonly project: ProjectOption | undefined;
    readonly modelSelection: ModelSelection;
    readonly title: string;
    readonly goal: string;
    readonly autoLoop: boolean;
    readonly forceParallel: boolean;
    readonly maxWaves: number;
    readonly maxConcurrency: number;
    readonly watchdogMinutes: number;
    readonly useWorktrees: boolean;
    readonly enableWatchdog: boolean;
    readonly verificationCommand: string;
    readonly acceptanceCriteria: string;
    readonly completionMarker: string;
  }) => Promise<{ readonly ok: boolean; readonly error?: string }>;
}) {
  const activeProjects = useMemo(
    () => projects.filter((p) => p && p.archivedAt == null),
    [projects],
  );
  const [projectId, setProjectId] = useState(
    () => defaultProjectId || activeProjects[0]?.id || "",
  );
  const selectedProj = useMemo(
    () => activeProjects.find((p) => p.id === projectId) ?? activeProjects[0] ?? null,
    [activeProjects, projectId],
  );
  const modelOptions = useMemo(
    () => collectModelOptionsForEnv(selectedProj?.environmentId, allShells),
    [selectedProj?.environmentId, allShells],
  );
  const [modelKey, setModelKey] = useState(() => modelOptions[0]?.key || "");
  useEffect(() => {
    if (modelOptions.length > 0 && !modelOptions.some((m) => m.key === modelKey)) {
      setModelKey(modelOptions[0]?.key || "");
    }
  }, [modelOptions, modelKey]);

  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [autoLoop, setAutoLoop] = useState(true);
  const [forceParallel, setForceParallel] = useState(true);
  const [useWorktrees, setUseWorktrees] = useState(true);
  const [maxWaves, setMaxWaves] = useState("6");
  const [maxConcurrency, setMaxConcurrency] = useState("3");
  const [enableWatchdog, setEnableWatchdog] = useState(true);
  const [watchdogMinutes, setWatchdogMinutes] = useState("15");
  const [verificationCommand, setVerificationCommand] = useState("");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState("");
  const [completionMarker, setCompletionMarker] = useState("");
  const [errorText, setErrorText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (submitting) return;
    if (!selectedProj) {
      setErrorText("请先选择一个所属项目。");
      return;
    }
    if (!goal.trim()) {
      setErrorText("请填写「大任务详细需求与交付标准」，再点击启动。");
      return;
    }
    const chosen = modelOptions.find((m) => m.key === modelKey) ?? modelOptions[0] ?? null;
    if (!chosen) {
      setErrorText("未检测到可用模型，请先在 T3 设置中连接至少一个 Provider 模型。");
      return;
    }

    setErrorText("");
    setSubmitting(true);
    try {
      const result = await onCreate({
        project: selectedProj,
        modelSelection: {
          instanceId: ProviderInstanceId.make(chosen.instanceId),
          model: chosen.model,
        },
        title: title.trim() || (goal.trim().split(/\r?\n/)[0] ?? "").slice(0, 42),
        goal: goal.trim(),
        autoLoop,
        forceParallel,
        maxWaves: Math.max(1, Math.min(50, Number(maxWaves) || 6)),
        maxConcurrency: Math.max(1, Math.min(8, Number(maxConcurrency) || 3)),
        watchdogMinutes: Math.max(1, Math.min(180, Number(watchdogMinutes) || 15)),
        useWorktrees,
        enableWatchdog,
        verificationCommand: verificationCommand.trim(),
        acceptanceCriteria: acceptanceCriteria.trim(),
        completionMarker: completionMarker.trim(),
      });
      if (result.ok) {
        onClose();
      } else {
        setErrorText(result.error || "创建大任务失败，请检查模型和项目连接状态。");
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="t3m-modal-backdrop" onClick={onClose}>
      <form
        className="t3m-modal t3m-modal-wide"
        data-testid="t3-custom-missions-new-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 650 }}>
              新建主从自动化编排大任务
            </h3>
            <div className="t3m-policy-hint" style={{ marginTop: "3px" }}>
              与策略设置完全一致：创建时同步写入轮次硬上限、并发策略、原生定时巡检、验收标准与结束标志。
            </div>
          </div>
          <button type="button" className="t3m-btn t3m-btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        {errorText ? <div className="t3m-breaker-alert">⚠ {errorText}</div> : null}

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">基本信息与目标</div>
          <div className="t3m-form-grid">
            <div className="t3m-field">
              <label>所属项目</label>
              <select
                className="t3m-input"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                {activeProjects.map((p) => (
                  <option key={`${p.environmentId}:${p.id}`} value={p.id}>
                    {p.title || p.workspaceRoot || p.id}
                  </option>
                ))}
              </select>
            </div>
            <div className="t3m-field">
              <label>主会话执行模型</label>
              <select
                className="t3m-input"
                value={modelKey}
                onChange={(e) => setModelKey(e.target.value)}
              >
                {modelOptions.length === 0 ? (
                  <option value="">未找到可用模型</option>
                ) : (
                  modelOptions.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="t3m-field">
            <label>任务简称（可选，自动加 [编排] 前缀）</label>
            <input
              className="t3m-input"
              placeholder="例如：重构仓库与物流全模块菜单"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="t3m-field">
            <label>大任务详细需求与交付目标 *</label>
            <textarea
              className="t3m-textarea"
              rows={4}
              placeholder="描述你要完成的完整目标。主会话会按你设置的并发度拆分为多个波次，并发创建独立 Worktree 子会话执行、验收合并并循环推进。"
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                if (errorText) setErrorText("");
              }}
            />
          </div>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">
            <span>1. 循环模式、并发派发与轮次硬上限</span>
            <span className="t3m-pill" data-status={autoLoop ? "running" : "idle"}>
              {autoLoop ? "自动循环已开启" : "单轮后暂停确认"}
            </span>
          </div>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={autoLoop}
              onChange={(e) => setAutoLoop(e.target.checked)}
            />
            开启自动循环推进（每波次子会话全部汇报并验收通过后，自动拆解派发下一波）
          </label>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={forceParallel}
              onChange={(e) => setForceParallel(e.target.checked)}
            />
            强制并发派发（同轮一次性派发多个独立子会话，严禁逐个串行执行）
          </label>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={useWorktrees}
              onChange={(e) => setUseWorktrees(e.target.checked)}
            />
            编码类子会话强制启用 Git Worktree 独立分支隔离（防止多子会话改代码冲突）
          </label>
          <div className="t3m-form-grid">
            <div className="t3m-field">
              <label>总波次 / 轮次硬上限（到点自动熔断停派）</label>
              <input
                type="number"
                min={1}
                max={50}
                className="t3m-input"
                value={maxWaves}
                onChange={(e) => setMaxWaves(e.target.value)}
              />
            </div>
            <div className="t3m-field">
              <label>单波最大并发子会话数</label>
              <input
                type="number"
                min={1}
                max={8}
                className="t3m-input"
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">2. 原生定时巡检任务（T3 Scheduled Task）</div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <label className="t3m-checkbox-row">
              <input
                type="checkbox"
                checked={enableWatchdog}
                onChange={(e) => setEnableWatchdog(e.target.checked)}
              />
              创建后自动绑定服务端定时巡检（每隔分钟唤醒核对进度并推进）：
            </label>
            <input
              type="number"
              min={1}
              max={180}
              disabled={!enableWatchdog}
              className="t3m-input"
              style={{ width: "78px" }}
              value={watchdogMinutes}
              onChange={(e) => setWatchdogMinutes(e.target.value)}
            />
            <span style={{ fontSize: "12px", color: "var(--muted-foreground)" }}>分钟</span>
          </div>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">3. 验收标准与验收命令</div>
          <div className="t3m-field">
            <label>自动验收命令（可选，每波合并或收尾前执行）</label>
            <input
              className="t3m-input"
              placeholder="例如：yarn build && yarn node --test 或 pnpm test"
              value={verificationCommand}
              onChange={(e) => setVerificationCommand(e.target.value)}
            />
          </div>
          <div className="t3m-field">
            <label>验收标准（每行一条，主会话验收子任务时逐项核对）</label>
            <textarea
              className="t3m-textarea"
              rows={3}
              placeholder={"例如：\n1. 每个页面的逻辑、按钮、功能都已补全\n2. 样式规范与现有基准页面保持一致"}
              value={acceptanceCriteria}
              onChange={(e) => setAcceptanceCriteria(e.target.value)}
            />
          </div>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">4. 结束标志 / 终止条件</div>
          <div className="t3m-field">
            <label>满足什么条件后停止循环并输出 [MISSION_COMPLETE]</label>
            <textarea
              className="t3m-textarea"
              rows={2}
              placeholder="例如：当全部页面验收通过且无阻塞缺项时，停止循环并停用定时巡检。"
              value={completionMarker}
              onChange={(e) => setCompletionMarker(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
          <button type="button" className="t3m-btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button type="submit" className="t3m-btn t3m-btn-primary" disabled={submitting}>
            {submitting ? "正在创建主会话…" : "启动主从自动循环"}
          </button>
        </div>
      </form>
    </div>
  );
}

function MissionPolicyModal({
  missionTitle,
  currentWave,
  policy,
  boundTask,
  onClose,
  onSave,
  onRunTaskNow,
  onToggleTask,
  onDeleteTask,
}: {
  readonly missionTitle: string;
  readonly currentWave: number;
  readonly policy: MissionPolicy;
  readonly boundTask: MissionBoundScheduledTaskLike | null;
  readonly onClose: () => void;
  readonly onSave: (
    draft: MissionPolicy,
    options: { readonly notifyCoordinator: boolean },
  ) => Promise<void>;
  readonly onRunTaskNow: (task: MissionBoundScheduledTaskLike) => Promise<void>;
  readonly onToggleTask: (task: MissionBoundScheduledTaskLike, enabled: boolean) => Promise<void>;
  readonly onDeleteTask: (task: MissionBoundScheduledTaskLike) => Promise<void>;
}) {
  const [autoLoop, setAutoLoop] = useState(Boolean(policy.autoLoop));
  const [forceParallel, setForceParallel] = useState(policy.forceParallel !== false);
  const [maxWaves, setMaxWaves] = useState(policy.maxWaves);
  const [maxConcurrency, setMaxConcurrency] = useState(policy.maxConcurrency);
  const [useWorktrees, setUseWorktrees] = useState(Boolean(policy.useWorktrees));
  const [enableWatchdog, setEnableWatchdog] = useState(Boolean(policy.enableWatchdog));
  const [watchdogMinutes, setWatchdogMinutes] = useState(policy.watchdogMinutes);
  const [verificationCommand, setVerificationCommand] = useState(policy.verificationCommand || "");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState(policy.acceptanceCriteria || "");
  const [completionMarker, setCompletionMarker] = useState(policy.completionMarker || "");
  const [savingMode, setSavingMode] = useState<null | "save" | "apply">(null);
  const [taskBusy, setTaskBusy] = useState(false);

  const collectDraft = (): MissionPolicy => ({
    autoLoop,
    forceParallel,
    maxWaves: Math.max(1, Math.min(50, Number(maxWaves) || 6)),
    maxConcurrency: Math.max(1, Math.min(8, Number(maxConcurrency) || 3)),
    useWorktrees,
    enableWatchdog,
    watchdogMinutes: Math.max(1, Math.min(180, Number(watchdogMinutes) || 10)),
    verificationCommand: verificationCommand.trim(),
    acceptanceCriteria: acceptanceCriteria.trim(),
    completionMarker: completionMarker.trim(),
    scheduledTaskId: boundTask?.id ?? policy.scheduledTaskId ?? null,
    breakerTrippedForCap: policy.breakerTrippedForCap ?? null,
    breakerTrippedAt: policy.breakerTrippedAt ?? 0,
    updatedAt: Date.now(),
  });

  const numericMaxWaves = Math.max(1, Math.min(50, Number(maxWaves) || 1));
  const remainingDraftWaves = Math.max(0, numericMaxWaves - currentWave);
  const draftCapReached = currentWave >= numericMaxWaves;

  const handleAction = async (notifyCoordinator: boolean) => {
    if (savingMode) return;
    setSavingMode(notifyCoordinator ? "apply" : "save");
    try {
      await onSave(collectDraft(), { notifyCoordinator });
      onClose();
    } finally {
      setSavingMode(null);
    }
  };

  const nextRunLabel = boundTask?.nextRunAt
    ? formatShortTime(parseIsoMs(boundTask.nextRunAt))
    : null;

  return (
    <div className="t3m-modal-backdrop" onClick={onClose}>
      <div
        className="t3m-modal t3m-modal-wide"
        data-testid="t3-custom-missions-policy-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 650 }}>编排策略与定时巡检配置</h3>
            <div className="t3m-policy-hint" style={{ marginTop: "3px" }}>
              作用于当前主会话：{missionTitle}（当前已执行 {currentWave} 波次）
            </div>
          </div>
          <button type="button" className="t3m-btn t3m-btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">
            <span>1. 循环模式与轮次上限</span>
            <span className="t3m-pill" data-status={autoLoop ? "running" : "idle"}>
              {autoLoop ? "自动循环已开启" : "单轮后暂停确认"}
            </span>
          </div>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={autoLoop}
              onChange={(e) => setAutoLoop(e.target.checked)}
            />
            开启自动循环推进（每波次子会话全部汇报并验收通过后，自动拆解派发下一波）
          </label>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={forceParallel}
              onChange={(e) => setForceParallel(e.target.checked)}
            />
            强制并发派发（同轮一次性派发多个独立子会话，严禁逐个串行执行）
          </label>
          <label className="t3m-checkbox-row">
            <input
              type="checkbox"
              checked={useWorktrees}
              onChange={(e) => setUseWorktrees(e.target.checked)}
            />
            编码类子会话强制启用 Git Worktree 独立分支隔离（防止并行改代码冲突）
          </label>
          <div className="t3m-form-grid">
            <div className="t3m-field">
              <label>
                总波次 / 轮次硬上限（累计已跑 {currentWave} 波 · 剩余 {remainingDraftWaves} 波）
              </label>
              <input
                type="number"
                min={1}
                max={50}
                className="t3m-input"
                value={maxWaves}
                onChange={(e) => setMaxWaves(Number(e.target.value) || 6)}
              />
              <div className="t3m-quick-wave-row">
                <span style={{ fontSize: "11px", color: "var(--muted-foreground)" }}>
                  快捷设定：
                </span>
                {[1, 3, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    className="t3m-policy-quick-btn"
                    onClick={() => setMaxWaves(Math.min(50, currentWave + delta))}
                  >
                    再跑 +{delta} 波（共 {Math.min(50, currentWave + delta)}）
                  </button>
                ))}
              </div>
            </div>
            <div className="t3m-field">
              <label>单波最大并行子会话数</label>
              <input
                type="number"
                min={1}
                max={8}
                className="t3m-input"
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(Number(e.target.value) || 3)}
              />
            </div>
          </div>
          {draftCapReached ? (
            <div className="t3m-breaker-alert" data-testid="t3-custom-missions-breaker-alert">
              ⛔ 硬熔断提醒：系统统计本主会话累计已执行 {currentWave} 波（含历史全部子会话批次），已触达你设置的 {numericMaxWaves} 波上限（剩余 0 波）。保存后将强制关闭自动循环、暂停原生定时巡检，并向主会话下达硬停派指令；如需继续推进，请点击上方「再跑 +1/+3/+5 波」调高上限。
            </div>
          ) : (
            <div className="t3m-policy-hint">
              硬熔断守卫已就绪：当累计波次达到 {numericMaxWaves}/{numericMaxWaves} 时（哪怕指挥台页面关闭），系统会自动停用定时巡检并向主会话发送停派熔断指令。
            </div>
          )}
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">
            <span>2. 原生定时巡检任务（T3 Scheduled Task）</span>
            {boundTask ? (
              <span className="t3m-pill" data-status={boundTask.enabled ? "completed" : "stopped"}>
                {boundTask.enabled ? "服务端运行中" : "已暂停"}
              </span>
            ) : (
              <span style={{ fontSize: "11px", color: "var(--muted-foreground)" }}>
                尚未绑定定时任务
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <label className="t3m-checkbox-row">
              <input
                type="checkbox"
                checked={enableWatchdog}
                onChange={(e) => setEnableWatchdog(e.target.checked)}
              />
              启用定时自动巡检该主会话（每隔分钟自动唤醒核对并推进）：
            </label>
            <input
              type="number"
              min={1}
              max={180}
              disabled={!enableWatchdog}
              className="t3m-input"
              style={{ width: "78px" }}
              value={watchdogMinutes}
              onChange={(e) => setWatchdogMinutes(Number(e.target.value) || 10)}
            />
            <span style={{ fontSize: "12px", color: "var(--muted-foreground)" }}>分钟</span>
          </div>
          {boundTask ? (
            <div className="t3m-task-live-card">
              <div className="t3m-task-live-row">
                <strong>{boundTask.title || "已绑定巡检任务"}</strong>
                <span style={{ fontSize: "11.5px", color: "var(--muted-foreground)" }}>
                  已触发 {boundTask.runCount ?? 0} 次 · 上次状态：
                  {boundTask.lastRunStatus || "never"}
                  {nextRunLabel && boundTask.enabled ? ` · 下次：${nextRunLabel}` : ""}
                </span>
              </div>
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="t3m-policy-quick-btn"
                  disabled={taskBusy}
                  onClick={() => {
                    setTaskBusy(true);
                    void onRunTaskNow(boundTask).finally(() => setTaskBusy(false));
                  }}
                >
                  ▶ 立即巡检一次
                </button>
                <button
                  type="button"
                  className="t3m-policy-quick-btn"
                  disabled={taskBusy}
                  onClick={() => {
                    setTaskBusy(true);
                    const nextEn = !boundTask.enabled;
                    void onToggleTask(boundTask, nextEn)
                      .then(() => setEnableWatchdog(nextEn))
                      .finally(() => setTaskBusy(false));
                  }}
                >
                  {boundTask.enabled ? "⏸ 暂停定时任务" : "▶ 恢复定时任务"}
                </button>
                <button
                  type="button"
                  className="t3m-policy-quick-btn"
                  style={{ color: "var(--destructive, #ef4444)" }}
                  disabled={taskBusy}
                  onClick={() => {
                    setTaskBusy(true);
                    void onDeleteTask(boundTask)
                      .then(() => setEnableWatchdog(false))
                      .finally(() => setTaskBusy(false));
                  }}
                >
                  🗑 删除定时任务
                </button>
              </div>
            </div>
          ) : (
            <div className="t3m-policy-hint">
              勾选并保存后，将直接通过 T3 原生 Scheduled Tasks 在服务端为本主会话创建定时巡检，即使切走页面也会按时唤醒主会话。
            </div>
          )}
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">3. 验收标准与验收命令</div>
          <div className="t3m-field">
            <label>自动验收命令（可选，每波合并或收尾前执行）</label>
            <input
              className="t3m-input"
              placeholder="例如：yarn build && yarn node --test 或 pnpm test"
              value={verificationCommand}
              onChange={(e) => setVerificationCommand(e.target.value)}
            />
          </div>
          <div className="t3m-field">
            <label>验收标准（每行一条，主会话验收子任务时逐项核对）</label>
            <textarea
              className="t3m-textarea"
              rows={3}
              placeholder={
                "例如：\n1. 新旧系统 Chrome 隔离回放对比功能与权限一致\n2. 生产构建与核心单测全部通过\n3. 逐文件本地提交，不改全局路由与无关文件"
              }
              value={acceptanceCriteria}
              onChange={(e) => setAcceptanceCriteria(e.target.value)}
            />
          </div>
        </div>

        <div className="t3m-policy-section">
          <div className="t3m-policy-section-title">4. 结束标志 / 终止条件</div>
          <div className="t3m-field">
            <label>满足什么条件后停止循环并输出 [MISSION_COMPLETE]</label>
            <textarea
              className="t3m-textarea"
              rows={2}
              placeholder="例如：当采购全模块审计清单所有页面均完成迁移、验收通过且无阻塞缺项时，输出 [MISSION_COMPLETE] 并停止派发新波次。"
              value={completionMarker}
              onChange={(e) => setCompletionMarker(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
            flexWrap: "wrap",
            marginTop: "2px",
          }}
        >
          <span className="t3m-policy-hint">
            “仅保存”不会打断当前执行；“保存并立即下发”会向主会话发送策略更新消息。
          </span>
          <div style={{ display: "flex", gap: "8px", marginLeft: "auto" }}>
            <button
              type="button"
              className="t3m-btn"
              onClick={onClose}
              disabled={Boolean(savingMode)}
            >
              取消
            </button>
            <button
              type="button"
              className="t3m-btn"
              disabled={Boolean(savingMode)}
              onClick={() => void handleAction(false)}
            >
              {savingMode === "save" ? "正在保存…" : "仅保存并同步定时任务"}
            </button>
            <button
              type="button"
              className={draftCapReached ? "t3m-btn t3m-btn-danger" : "t3m-btn t3m-btn-primary"}
              disabled={Boolean(savingMode)}
              onClick={() => void handleAction(true)}
            >
              {savingMode === "apply"
                ? "正在下发…"
                : draftCapReached
                  ? "⛔ 保存并立即硬熔断停派"
                  : "保存并立即下发给主会话"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

class MissionErrorBoundary extends React.Component<
  { readonly children: React.ReactNode },
  { readonly hasError: boolean }
> {
  constructor(props: { readonly children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  override componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error("[t3-custom-missions] Mission Control crashed and was isolated:", error, info);
  }
  override render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

function MissionControlHostInner({ router }: { readonly router: AppRouter }) {
  const hosts = usePortalHosts();
  const projects = useProjects() as ReadonlyArray<ProjectOption>;
  const providers = useAtomValue(primaryServerProvidersAtom);
  const allShells = useThreadShells(true) as ReadonlyArray<MissionShellLike>;

  const startTurnCmd = useAtomCommand(threadEnvironment.startTurn, COMMAND_OPTS);
  const interruptTurnCmd = useAtomCommand(threadEnvironment.interruptTurn, COMMAND_OPTS);
  const forceStopCmd = useAtomCommand(orchestrationEnvironment.forceStopThread, COMMAND_OPTS);
  const runThreadFamily = useAtomQueryRunner(orchestrationEnvironment.threadFamily, QUERY_OPTS);
  const runDiscoveryFamily = useAtomQueryRunner(
    orchestrationEnvironment.threadFamily,
    DISCOVERY_QUERY_OPTS,
  );
  const runThreadTitles = useAtomQueryRunner(orchestrationEnvironment.threadTitles, QUERY_OPTS);
  const runFullDiff = useAtomQueryRunner(orchestrationEnvironment.fullThreadDiff, QUERY_OPTS);
  const runDiffPreview = useAtomQueryRunner(reviewEnvironment.diffPreview, QUERY_OPTS);
  const upsertScheduledTaskCmd = useAtomCommand(
    serverEnvironment.upsertScheduledTask,
    COMMAND_OPTS,
  );
  const setScheduledTaskEnabledCmd = useAtomCommand(
    serverEnvironment.setScheduledTaskEnabled,
    COMMAND_OPTS,
  );
  const deleteScheduledTaskCmd = useAtomCommand(
    serverEnvironment.deleteScheduledTask,
    COMMAND_OPTS,
  );
  const runScheduledTaskNowCmd = useAtomCommand(
    serverEnvironment.runScheduledTaskNow,
    COMMAND_OPTS,
  );

  const [isOpen, setIsOpen] = useState(false);
  const [showNewModal, setShowNewModal] = useState(false);
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const [policiesByKey, setPoliciesByKey] = useState<Record<string, Partial<MissionPolicy>>>(() =>
    readStoredPolicies(),
  );
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [navTab, setNavTab] = useState<"split" | "all">("split");
  const [navSearch, setNavSearch] = useState("");
  const [scanningHistory, setScanningHistory] = useState(false);
  const [selectedMissionKey, setSelectedMissionKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [waveFilter, setWaveFilter] = useState<"all" | number>("all");
  const [familyState, setFamilyState] = useState<{
    rootKey: string | null;
    threads: MissionShellLike[];
  }>({ rootKey: null, threads: [] });
  const [discoveredFamilyThreads, setDiscoveredFamilyThreads] = useState<MissionShellLike[]>([]);
  const [titlesById, setTitlesById] = useState<Record<string, string>>({});
  const [streamedChildProjs, setStreamedChildProjs] = useState<Map<string, MissionProjectionLike>>(
    () => new Map(),
  );
  const [diffText, setDiffText] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [steerInput, setSteerInput] = useState("");
  const [feedbackBanner, setFeedbackBanner] = useState("");
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [routeParams, setRouteParams] = useState(() => readRouteThreadParams(router));
  const scannedRootKeysRef = useRef<Set<string>>(new Set());
  const runnersRef = useRef({ runThreadFamily, runDiscoveryFamily, runThreadTitles });
  runnersRef.current = { runThreadFamily, runDiscoveryFamily, runThreadTitles };

  const projectsById = useMemo(() => {
    const map = new Map<string, ProjectOption>();
    for (const p of projects) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [projects]);

  const lastPathnameRef = useRef(router?.state?.location?.pathname ?? "");
  useEffect(() => {
    if (!router || typeof router.subscribe !== "function") return undefined;
    const unsub = router.subscribe("onResolved", () => {
      setRouteParams(readRouteThreadParams(router));
      const nextPath = router?.state?.location?.pathname ?? "";
      if (nextPath !== lastPathnameRef.current) {
        lastPathnameRef.current = nextPath;
        setIsOpen(false);
      }
    });
    return unsub;
  }, [router]);

  useEffect(() => {
    if (hosts.workspacePage) {
      hosts.workspacePage.setAttribute("data-open", String(isOpen));
    }
  }, [hosts.workspacePage, isOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setIsOpen((prev) => !prev);
      } else if (e.key === "Escape" && (showNewModal || showPolicyModal)) {
        setShowNewModal(false);
        setShowPolicyModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showNewModal, showPolicyModal]);

  useEffect(() => {
    if (!isOpen || allShells.length === 0) return undefined;
    let cancelled = false;

    const candidateRoots: Array<{
      key: string;
      environmentId: string;
      threadId: string;
      updatedMs: number;
    }> = [];
    for (const s of allShells) {
      if (!s?.id || !s.environmentId) continue;
      if (s.lineage?.parentThreadId && s.lineage.parentThreadId !== s.id) continue;
      const key = `${s.environmentId}:${s.id}`;
      if (scannedRootKeysRef.current.has(key)) continue;
      candidateRoots.push({
        key,
        environmentId: s.environmentId,
        threadId: s.id,
        updatedMs: parseIsoMs(s.updatedAt ?? s.createdAt) ?? 0,
      });
    }
    candidateRoots.sort((a, b) => b.updatedMs - a.updatedMs);
    const batch = candidateRoots.slice(0, 80);
    if (batch.length === 0) return undefined;

    setScanningHistory(true);
    void (async () => {
      const found: MissionShellLike[] = [];
      const concurrency = 5;
      let cursor = 0;

      const worker = async () => {
        while (!cancelled && cursor < batch.length) {
          const item = batch[cursor++];
          if (!item) break;
          scannedRootKeysRef.current.add(item.key);
          try {
            const res = await runnersRef.current.runDiscoveryFamily({
              environmentId: EnvironmentId.make(item.environmentId),
              input: { threadId: ThreadId.make(item.threadId) },
            });
            if (
              res?._tag === "Success" &&
              Array.isArray(res.value?.threads) &&
              res.value.threads.length > 1
            ) {
              for (const t of res.value.threads as unknown as MissionShellLike[]) {
                found.push({ ...t, environmentId: t.environmentId ?? item.environmentId });
              }
            }
          } catch {
            // Ignore transient RPC failures during background scan.
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker));
      if (!cancelled) {
        if (found.length > 0) {
          setDiscoveredFamilyThreads((prev) => {
            const merged = new Map<string, MissionShellLike>();
            for (const t of [...prev, ...found]) {
              if (t?.id) merged.set(`${t.environmentId ?? "local"}:${t.id}`, t);
            }
            return [...merged.values()];
          });
        }
        setScanningHistory(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, allShells]);

  const combinedExtraFamily = useMemo(
    () => [...discoveredFamilyThreads, ...familyState.threads],
    [discoveredFamilyThreads, familyState.threads],
  );

  const missions = useMemo(
    () => discoverMissionSummaries(allShells, combinedExtraFamily, projectsById),
    [allShells, combinedExtraFamily, projectsById],
  );

  const splitMissions = useMemo(() => missions.filter((m) => m.isMission), [missions]);

  const filteredNavMissions = useMemo(() => {
    const base = navTab === "split" ? splitMissions : missions;
    const q = navSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter((m) => {
      if (m.title.toLowerCase().includes(q)) return true;
      if (m.projectName && m.projectName.toLowerCase().includes(q)) return true;
      return m.childPreviews.some((c) => c.title.toLowerCase().includes(q));
    });
  }, [navTab, splitMissions, missions, navSearch]);

  const globalActiveStats = useMemo(() => {
    let running = 0;
    let waiting = 0;
    let missionCount = 0;
    for (const m of missions) {
      if (m.isMission) missionCount += 1;
      running += m.runningChildren;
      waiting += m.waitingChildren;
    }
    return { running, waiting, missionCount };
  }, [missions]);

  const routeMission = useMemo(() => {
    if (!routeParams?.threadId) return null;
    const shellMap = new Map(allShells.map((s) => [s.id, s] as const));
    const curr = shellMap.get(routeParams.threadId);
    const rootId =
      curr?.lineage?.rootThreadId ??
      curr?.lineage?.parentThreadId ??
      curr?.delegatedFrom?.threadId ??
      routeParams.threadId;
    const found = missions.find(
      (m) => m.rootThreadId === rootId && m.environmentId === routeParams.environmentId,
    );
    return found
      ? {
          ...found,
          isChildRoute: routeParams.threadId !== rootId,
          currentThreadId: routeParams.threadId,
        }
      : null;
  }, [routeParams, allShells, missions]);

  const activeMission = useMemo(() => {
    if (selectedMissionKey) {
      const exact = missions.find((m) => m.key === selectedMissionKey);
      if (exact) return exact;
    }
    if (routeMission?.isMission) return routeMission;
    return splitMissions[0] ?? routeMission ?? missions[0] ?? null;
  }, [selectedMissionKey, missions, splitMissions, routeMission]);

  const rootRef = useMemo<ScopedThreadRef | null>(
    () =>
      isOpen && activeMission?.environmentId && activeMission.rootThreadId
        ? {
            environmentId: EnvironmentId.make(activeMission.environmentId),
            threadId: ThreadId.make(activeMission.rootThreadId),
          }
        : null,
    [isOpen, activeMission?.environmentId, activeMission?.rootThreadId],
  );
  const rootLiveState = useThreadProjection(rootRef);
  const rootProjection = (rootLiveState?.projection ?? null) as unknown as MissionProjectionLike | null;

  const routeRootRef = useMemo<ScopedThreadRef | null>(
    () =>
      !isOpen && routeParams
        ? {
            environmentId: EnvironmentId.make(routeParams.environmentId),
            threadId: ThreadId.make(routeParams.threadId),
          }
        : null,
    [isOpen, routeParams],
  );
  const routeLiveState = useThreadProjection(routeRootRef);
  const routeSubagentCount =
    ((routeLiveState?.projection ?? null) as unknown as MissionProjectionLike | null)?.subagents
      ?.length ?? 0;
  const routeHasSubagents =
    routeSubagentCount > 0 ||
    Boolean(routeMission && (routeMission.childCount > 0 || routeMission.isChildRoute));

  useEffect(() => {
    if (!isOpen || !activeMission?.environmentId || !activeMission.rootThreadId) return undefined;
    let cancelled = false;
    const expectedKey = activeMission.key;
    const targetEnvStr = activeMission.environmentId;
    const targetRootStr = activeMission.rootThreadId;
    const envId = EnvironmentId.make(targetEnvStr);
    const rootId = ThreadId.make(targetRootStr);

    // Immediately drop previous mission's familyThreads so stale roots can never leak.
    setFamilyState((prev) =>
      prev.rootKey === expectedKey ? prev : { rootKey: expectedKey, threads: [] },
    );

    const loadFamily = async () => {
      try {
        const res = await runnersRef.current.runThreadFamily({
          environmentId: envId,
          input: { threadId: rootId },
        });
        if (!cancelled && res?._tag === "Success" && Array.isArray(res.value?.threads)) {
          const loaded: MissionShellLike[] = (
            res.value.threads as unknown as MissionShellLike[]
          )
            .map((t) => ({
              ...t,
              environmentId: t.environmentId ?? targetEnvStr,
            }))
            .filter(
              (t) =>
                Boolean(t?.id) &&
                (t.id === targetRootStr ||
                  t.lineage?.rootThreadId === targetRootStr ||
                  t.lineage?.parentThreadId === targetRootStr ||
                  t.delegatedFrom?.threadId === targetRootStr),
            );
          setFamilyState({ rootKey: expectedKey, threads: loaded });
          const ids = loaded
            .map((t) => t.id)
            .filter(Boolean)
            .map((id) => ThreadId.make(id));
          if (ids.length > 0) {
            const titleRes = await runnersRef.current.runThreadTitles({
              environmentId: envId,
              input: { threadIds: ids },
            });
            if (!cancelled && titleRes?._tag === "Success" && titleRes.value) {
              setTitlesById((prev) => ({ ...prev, ...(titleRes.value as Record<string, string>) }));
            }
          }
        }
      } catch {
        // Ignore transient reconnect errors.
      }
    };

    void loadFamily();
    const timer = setInterval(() => void loadFamily(), 3500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen, activeMission?.key, activeMission?.environmentId, activeMission?.rootThreadId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen]);

  const handleChildProjection = useCallback((threadId: string, proj: MissionProjectionLike) => {
    setStreamedChildProjs((prev) => {
      if (prev.get(threadId) === proj) return prev;
      const next = new Map(prev);
      next.set(threadId, proj);
      return next;
    });
  }, []);

  const missionFamilyShells = useMemo(() => {
    if (!activeMission) return [];
    const targetRoot = activeMission.rootThreadId;
    const targetEnv = activeMission.environmentId;
    const matchesFamily = (s: MissionShellLike) =>
      Boolean(s?.id) &&
      (s.environmentId ?? targetEnv) === targetEnv &&
      (s.id === targetRoot ||
        s.lineage?.rootThreadId === targetRoot ||
        s.lineage?.parentThreadId === targetRoot ||
        s.delegatedFrom?.threadId === targetRoot);

    const byId = new Map<string, MissionShellLike>();
    for (const s of [...allShells, ...discoveredFamilyThreads]) {
      if (matchesFamily(s)) {
        byId.set(s.id, s);
      }
    }
    if (familyState.rootKey === activeMission.key) {
      for (const f of familyState.threads) {
        if (matchesFamily(f)) {
          byId.set(f.id, { ...byId.get(f.id), ...f });
        }
      }
    }
    return [...byId.values()];
  }, [activeMission, allShells, discoveredFamilyThreads, familyState]);

  const projectionsMap = useMemo(() => {
    const map = new Map<string, MissionProjectionLike>();
    if (!activeMission) return map;
    if (rootProjection) {
      map.set(activeMission.rootThreadId, rootProjection);
    }
    // Strictly scope projections to THIS mission's family threads (never leak other missions' roots).
    const allowedIds = new Set<string>(missionFamilyShells.map((s) => s.id));
    if (Array.isArray(rootProjection?.subagents)) {
      for (const sub of rootProjection.subagents) {
        if (sub?.childThreadId) allowedIds.add(sub.childThreadId);
      }
    }
    if (activeMission.environmentId) {
      const envId = EnvironmentId.make(activeMission.environmentId);
      for (const id of allowedIds) {
        if (id === activeMission.rootThreadId) continue;
        const streamed = streamedChildProjs.get(id);
        if (streamed) {
          map.set(id, streamed);
          continue;
        }
        try {
          const cached = appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom({
              environmentId: envId,
              threadId: ThreadId.make(id),
            }),
          )?.projection as unknown as MissionProjectionLike | undefined;
          if (cached) map.set(id, cached);
        } catch {
          // Ignore unmounted atom reads.
        }
      }
    }
    return map;
  }, [activeMission, rootProjection, missionFamilyShells, streamedChildProjs]);

  const graph = useMemo(() => {
    if (!activeMission) return null;
    return buildMissionGraph({
      rootThreadId: activeMission.rootThreadId,
      environmentId: activeMission.environmentId,
      familyThreads: missionFamilyShells,
      projectionsById: projectionsMap,
      titlesById,
      nowMs: nowTick,
    });
  }, [activeMission, missionFamilyShells, projectionsMap, titlesById, nowTick]);

  const watchedPolicyEnvId = useMemo(() => {
    if (activeMission?.environmentId) return activeMission.environmentId;
    for (const key of Object.keys(policiesByKey)) {
      const idx = key.indexOf(":");
      if (idx > 0) return key.slice(0, idx);
    }
    return null;
  }, [activeMission?.environmentId, policiesByKey]);

  const scheduledTasksAtom = useMemo(
    () =>
      (isOpen || Object.keys(policiesByKey).length > 0) && watchedPolicyEnvId
        ? serverEnvironment.scheduledTasksLive({
            environmentId: EnvironmentId.make(watchedPolicyEnvId),
            input: {},
          })
        : null,
    [isOpen, policiesByKey, watchedPolicyEnvId],
  );
  const scheduledTasksQuery = useEnvironmentQuery(scheduledTasksAtom);
  const allScheduledTasks = useMemo(
    () =>
      Array.isArray(scheduledTasksQuery.data?.tasks)
        ? (scheduledTasksQuery.data.tasks as ReadonlyArray<MissionBoundScheduledTaskLike>)
        : [],
    [scheduledTasksQuery.data?.tasks],
  );
  const boundScheduledTasks = useMemo(() => {
    if (!activeMission?.rootThreadId) return [];
    return allScheduledTasks.filter((t) => t && t.threadId === activeMission.rootThreadId);
  }, [allScheduledTasks, activeMission?.rootThreadId]);

  const activeBoundTask = useMemo(() => {
    if (boundScheduledTasks.length === 0) return null;
    const storedId = activeMission ? policiesByKey[activeMission.key]?.scheduledTaskId : null;
    if (storedId) {
      const exact = boundScheduledTasks.find((t) => t.id === storedId);
      if (exact) return exact;
    }
    return boundScheduledTasks.find((t) => t.enabled) ?? boundScheduledTasks[0] ?? null;
  }, [boundScheduledTasks, activeMission, policiesByKey]);

  const activePolicy = useMemo(() => {
    const stored = activeMission ? (policiesByKey[activeMission.key] ?? null) : null;
    const boardMax =
      typeof graph?.boardPlan?.maxWaves === "number" ? graph.boardPlan.maxWaves : undefined;
    const mergedRaw = stored ?? (boardMax ? { maxWaves: boardMax } : null);
    return normalizeMissionPolicy(mergedRaw, {
      currentWave: graph?.stats.waveCount ?? 0,
      boundTask: activeBoundTask,
    });
  }, [activeMission, policiesByKey, graph?.stats.waveCount, graph?.boardPlan?.maxWaves, activeBoundTask]);

  const activeWaveCapState = useMemo(
    () =>
      evaluateWaveCapState(activePolicy, graph?.stats.waveCount ?? 0, {
        hasExplicitPolicy: Boolean(activeMission && policiesByKey[activeMission.key]),
      }),
    [activePolicy, graph?.stats.waveCount, activeMission, policiesByKey],
  );

  const trippedBreakerRef = useRef<Set<string>>(new Set());
  const syncedWatchdogWaveRef = useRef<Map<string, number>>(new Map());
  const allScheduledTasksRef = useRef(allScheduledTasks);
  allScheduledTasksRef.current = allScheduledTasks;
  const cmdsRef = useRef({
    startTurnCmd,
    upsertScheduledTaskCmd,
    setScheduledTaskEnabledCmd,
  });
  cmdsRef.current = { startTurnCmd, upsertScheduledTaskCmd, setScheduledTaskEnabledCmd };

  const handleTripWaveBreaker = useCallback(
    async ({
      missionKey,
      environmentId,
      rootThreadId,
      missionTitle,
      policy,
      currentWave,
    }: {
      readonly missionKey: string;
      readonly environmentId: string;
      readonly rootThreadId: string;
      readonly missionTitle: string;
      readonly policy: MissionPolicy;
      readonly currentWave: number;
    }) => {
      const guardToken = `${missionKey}#cap:${policy.maxWaves}`;
      if (trippedBreakerRef.current.has(guardToken)) return;
      trippedBreakerRef.current.add(guardToken);

      const trippedPolicy: MissionPolicy = {
        ...policy,
        autoLoop: false,
        enableWatchdog: false,
        breakerTrippedForCap: policy.maxWaves,
        breakerTrippedAt: Date.now(),
        updatedAt: Date.now(),
      };
      setPoliciesByKey((prev) => {
        const updated = { ...prev, [missionKey]: trippedPolicy };
        writeStoredPolicies(updated);
        return updated;
      });

      const envId = EnvironmentId.make(environmentId);
      const taskIdsToPause = new Set<string>();
      if (policy.scheduledTaskId) taskIdsToPause.add(policy.scheduledTaskId);
      for (const t of allScheduledTasksRef.current) {
        if (t?.id && t.threadId === rootThreadId && t.enabled) {
          taskIdsToPause.add(t.id);
        }
      }
      if (taskIdsToPause.size > 0) {
        await Promise.allSettled(
          [...taskIdsToPause].map((id) =>
            cmdsRef.current.setScheduledTaskEnabledCmd({
              environmentId: envId,
              input: { id: ScheduledTaskId.make(id), enabled: false },
            }),
          ),
        );
      }

      await cmdsRef.current
        .startTurnCmd({
          environmentId: envId,
          input: {
            threadId: ThreadId.make(rootThreadId),
            dispatchMode: "queue",
            runtimeMode: "full-access",
            interactionMode: "default",
            message: {
              messageId: newMessageId(),
              role: "user",
              text: buildWaveCapBreakerPrompt(trippedPolicy, { currentWave, missionTitle }),
              attachments: [],
            },
          },
        })
        .catch(() => null);

      flashBanner(
        `⛔ 已触发轮次硬熔断（${currentWave}/${policy.maxWaves} 波）：已自动暂停定时巡检并通知主会话严禁再派发新波次`,
      );
    },
    [],
  );

  const handleSyncWatchdogWave = useCallback(
    async ({
      missionKey,
      environmentId,
      rootThreadId,
      missionTitle,
      policy,
      currentWave,
    }: {
      readonly missionKey: string;
      readonly environmentId: string;
      readonly rootThreadId: string;
      readonly missionTitle: string;
      readonly policy: MissionPolicy;
      readonly currentWave: number;
    }) => {
      if (!policy.enableWatchdog) return;
      if (syncedWatchdogWaveRef.current.get(missionKey) === currentWave) return;
      const boundTask = allScheduledTasksRef.current.find(
        (t) => t && t.threadId === rootThreadId && t.enabled,
      );
      if (!boundTask?.id || !boundTask.projectId || !boundTask.modelSelection) return;
      syncedWatchdogWaveRef.current.set(missionKey, currentWave);

      await cmdsRef.current
        .upsertScheduledTaskCmd({
          environmentId: EnvironmentId.make(environmentId),
          input: {
            id: ScheduledTaskId.make(boundTask.id),
            requireExisting: true,
            title: boundTask.title || `[编排巡检] ${missionTitle.slice(0, 34)}`,
            prompt: buildWatchdogTaskPrompt(policy, { missionTitle, currentWave }),
            enabled: true,
            schedule: {
              type: "interval",
              everyMs: Math.max(1, policy.watchdogMinutes) * 60_000,
            },
            projectId: ProjectId.make(boundTask.projectId),
            threadId: ThreadId.make(rootThreadId),
            workspaceStrategy: (boundTask.workspaceStrategy as { type: "root" } | undefined) ?? {
              type: "root",
            },
            modelSelection: boundTask.modelSelection as ModelSelection,
            runtimeMode: ((boundTask.runtimeMode as RuntimeMode | null) ??
              "full-access") as RuntimeMode,
            interactionMode: ((boundTask.interactionMode as ProviderInteractionMode | null) ??
              "default") as ProviderInteractionMode,
            creationSource: "web",
          },
        })
        .catch(() => null);
    },
    [],
  );

  const monitoredPolicyEntries = useMemo(() => {
    const entries: Array<{
      readonly key: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly missionTitle: string;
      readonly policy: MissionPolicy;
    }> = [];
    for (const [key, rawPol] of Object.entries(policiesByKey)) {
      if (!rawPol || typeof rawPol !== "object") continue;
      const sep = key.indexOf(":");
      if (sep <= 0) continue;
      const envId = key.slice(0, sep);
      const tid = key.slice(sep + 1);
      if (!envId || !tid) continue;
      const norm = normalizeMissionPolicy(rawPol);
      const alreadyTripped = norm.breakerTrippedForCap === norm.maxWaves;
      if (alreadyTripped && !norm.enableWatchdog) continue;
      const matched = missions.find((m) => m.key === key);
      entries.push({
        key,
        environmentId: envId,
        threadId: tid,
        missionTitle: matched?.title || "主会话",
        policy: norm,
      });
    }
    return entries.slice(0, 12);
  }, [policiesByKey, missions]);

  useEffect(() => {
    if (!activeMission) return;
    setSelectedNodeId((prev) =>
      prev && graph?.nodesById.has(prev) ? prev : activeMission.rootThreadId,
    );
    setWaveFilter("all");
    setDiffText(null);
  }, [activeMission?.key]);

  useEffect(() => {
    setDiffText(null);
  }, [selectedNodeId]);

  const selectedNode =
    (graph && selectedNodeId && graph.nodesById.get(selectedNodeId)) || graph?.rootNode || null;

  const selectedLineage = useMemo(
    () => (graph && selectedNode ? buildNodeLineage(selectedNode.id, graph.nodesById) : []),
    [graph, selectedNode?.id],
  );

  const selectedDirectChildren = useMemo(
    () =>
      graph && selectedNode
        ? selectedNode.childrenIds
            .map((id) => graph.nodesById.get(id))
            .filter((n): n is MissionNode => n !== undefined)
        : [],
    [graph, selectedNode],
  );

  const watchedChildIds = useMemo(() => {
    if (!isOpen || !graph) return [];
    const sorted = [...graph.allChildren]
      .filter((n) => n.threadId && !String(n.id).startsWith("inline:"))
      .sort((a, b) => Number(isNodeActive(b.status)) - Number(isNodeActive(a.status)));
    const picked = sorted
      .slice(0, 12)
      .map((n) => n.threadId)
      .filter((id): id is string => Boolean(id));
    if (
      selectedNode?.threadId &&
      selectedNode.id !== graph.rootNode.id &&
      !picked.includes(selectedNode.threadId)
    ) {
      picked.push(selectedNode.threadId);
    }
    return picked;
  }, [isOpen, graph, selectedNode?.threadId, selectedNode?.id]);

  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const navChildrenRef = useRef<HTMLDivElement | null>(null);
  const autoScrolledMissionRef = useRef<string | null>(null);
  const pendingScrollNodeRef = useRef<string | null>(null);

  const scrollCanvasToLatest = useCallback((behavior: ScrollBehavior = "auto") => {
    const canvasEl = canvasScrollRef.current;
    if (canvasEl) {
      const lanes = canvasEl.querySelectorAll(".t3m-wave-lane");
      const lastLane = lanes[lanes.length - 1];
      if (lastLane && typeof lastLane.scrollIntoView === "function") {
        lastLane.scrollIntoView({ behavior, block: "end" });
      } else {
        canvasEl.scrollTo({ top: canvasEl.scrollHeight, behavior });
      }
    }
    const navEl = navChildrenRef.current;
    if (navEl) {
      navEl.scrollTo({ top: navEl.scrollHeight, behavior });
    }
  }, []);

  const scrollCanvasToNode = useCallback(
    (nodeId: string, behavior: ScrollBehavior = "smooth") => {
      const canvasEl = canvasScrollRef.current;
      if (!canvasEl || !nodeId) return false;
      const cards = canvasEl.querySelectorAll("[data-t3m-node-id]");
      for (const card of cards) {
        if (card.getAttribute("data-t3m-node-id") === nodeId) {
          card.scrollIntoView({ behavior, block: "center" });
          return true;
        }
      }
      return false;
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) {
      autoScrolledMissionRef.current = null;
      return undefined;
    }
    if (!activeMission?.key || !graph || graph.waves.length === 0) return undefined;

    const targetNodeId = pendingScrollNodeRef.current;
    if (targetNodeId) {
      const raf = requestAnimationFrame(() => {
        if (scrollCanvasToNode(targetNodeId, "smooth")) {
          pendingScrollNodeRef.current = null;
        }
      });
      return () => cancelAnimationFrame(raf);
    }

    if (waveFilter === "all" && autoScrolledMissionRef.current !== activeMission.key) {
      autoScrolledMissionRef.current = activeMission.key;
      const raf = requestAnimationFrame(() => {
        scrollCanvasToLatest("auto");
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [
    isOpen,
    activeMission?.key,
    graph?.waves.length,
    waveFilter,
    scrollCanvasToLatest,
    scrollCanvasToNode,
  ]);

  const flashBanner = (msg: string) => {
    setFeedbackBanner(msg);
    setTimeout(() => {
      setFeedbackBanner((curr) => (curr === msg ? "" : curr));
    }, 4000);
  };

  const handleOpenForCurrentThread = () => {
    if (routeMission) {
      setSelectedMissionKey(routeMission.key);
      setSelectedNodeId(routeMission.currentThreadId || routeMission.rootThreadId);
      pendingScrollNodeRef.current =
        routeMission.isChildRoute && routeMission.currentThreadId
          ? routeMission.currentThreadId
          : null;
    }
    autoScrolledMissionRef.current = null;
    setIsOpen(true);
  };

  const handleSelectMissionFromNav = (mission: MissionSummary, focusNodeId?: string) => {
    setSelectedMissionKey(mission.key);
    setSelectedNodeId(focusNodeId || mission.rootThreadId);
    setWaveFilter("all");
    if (focusNodeId && focusNodeId !== mission.rootThreadId) {
      pendingScrollNodeRef.current = focusNodeId;
      autoScrolledMissionRef.current = mission.key;
      requestAnimationFrame(() => {
        if (scrollCanvasToNode(focusNodeId, "smooth")) {
          pendingScrollNodeRef.current = null;
        }
      });
    } else {
      pendingScrollNodeRef.current = null;
      autoScrolledMissionRef.current = null;
    }
  };

  const handleJumpToThread = (node: MissionNode) => {
    if (!node?.threadId || !node?.environmentId) return;
    setIsOpen(false);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: node.environmentId, threadId: node.threadId },
    });
  };

  const handleSendSteer = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const text = steerInput.trim();
    if (!text || !selectedNode?.threadId || !selectedNode?.environmentId) return;
    setSteerInput("");
    const res = await startTurnCmd({
      environmentId: EnvironmentId.make(selectedNode.environmentId),
      input: {
        threadId: ThreadId.make(selectedNode.threadId),
        dispatchMode: "auto",
        runtimeMode: "full-access",
        interactionMode: "default",
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
        },
      },
    });
    if (res?._tag === "Failure") {
      flashBanner("指令发送失败，请进入完整会话重试");
    } else {
      flashBanner(`已向「${selectedNode.title.slice(0, 18)}」发送实时指令`);
    }
  };

  const handlePingCoordinator = async () => {
    if (!graph?.rootNode?.threadId || !graph.rootNode.environmentId) return;
    await startTurnCmd({
      environmentId: EnvironmentId.make(graph.rootNode.environmentId),
      input: {
        threadId: ThreadId.make(graph.rootNode.threadId),
        dispatchMode: isNodeActive(graph.rootNode.status) ? "queue" : "start",
        runtimeMode: "full-access",
        interactionMode: "default",
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildProgressPingPrompt(),
          attachments: [],
        },
      },
    });
    flashBanner("已通知主会话汇总子任务进度并推进下一波次");
  };

  const handlePauseNextWave = async () => {
    if (!graph?.rootNode?.threadId || !graph.rootNode.environmentId) return;
    if (activeMission) {
      const nextPolicy = { ...activePolicy, autoLoop: false, updatedAt: Date.now() };
      setPoliciesByKey((prev) => {
        const updated = { ...prev, [activeMission.key]: nextPolicy };
        writeStoredPolicies(updated);
        return updated;
      });
    }
    await startTurnCmd({
      environmentId: EnvironmentId.make(graph.rootNode.environmentId),
      input: {
        threadId: ThreadId.make(graph.rootNode.threadId),
        dispatchMode: "queue",
        runtimeMode: "full-access",
        interactionMode: "default",
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildPauseLoopPrompt(),
          attachments: [],
        },
      },
    });
    flashBanner("已向主会话下达「本波收尾后暂停派发」指令");
  };

  const handleSavePolicy = async (
    draftPolicy: MissionPolicy,
    { notifyCoordinator = false }: { readonly notifyCoordinator?: boolean } = {},
  ) => {
    if (!activeMission || !graph) return;
    const envStr = activeMission.environmentId;
    const rootStr = activeMission.rootThreadId;
    const currentWave = graph.stats.waveCount;
    const capReachedNow = currentWave >= draftPolicy.maxWaves;
    const rootShell =
      missionFamilyShells.find((s) => s.id === rootStr) ??
      rootProjection?.thread ??
      allShells.find((s) => s.id === rootStr) ??
      null;
    const projectIdStr = activeMission.projectId ?? rootShell?.projectId ?? null;
    const missionTitle = graph.rootNode.title || activeMission.title || "主会话";

    const effectivePolicy: MissionPolicy = capReachedNow
      ? {
          ...draftPolicy,
          autoLoop: false,
          enableWatchdog: false,
          breakerTrippedForCap: draftPolicy.maxWaves,
          breakerTrippedAt: Date.now(),
        }
      : {
          ...draftPolicy,
          breakerTrippedForCap: null,
          breakerTrippedAt: 0,
        };

    if (!capReachedNow) {
      trippedBreakerRef.current.delete(`${activeMission.key}#cap:${effectivePolicy.maxWaves}`);
    } else {
      trippedBreakerRef.current.add(`${activeMission.key}#cap:${effectivePolicy.maxWaves}`);
    }

    let savedTaskId = activeBoundTask?.id ?? effectivePolicy.scheduledTaskId ?? null;
    let taskNote = "";

    if (envStr && effectivePolicy.enableWatchdog && !capReachedNow) {
      const envId = EnvironmentId.make(envStr);
      const rawSel = (rootShell?.modelSelection ?? activeBoundTask?.modelSelection ?? null) as {
        readonly instanceId?: string;
        readonly model?: string;
      } | null;
      const defaultProvider = providers.find((p) => p.enabled) ?? providers[0];
      const resolvedModelSelection: ModelSelection | null =
        rawSel && typeof rawSel === "object" && rawSel.instanceId && rawSel.model
          ? (rawSel as ModelSelection)
          : defaultProvider
            ? {
                instanceId: ProviderInstanceId.make(defaultProvider.instanceId),
                model: defaultProvider.models[0]?.slug ?? DEFAULT_MODEL,
              }
            : null;

      if (projectIdStr && resolvedModelSelection) {
        const worktreePath = rootShell?.worktreePath ?? graph.rootNode.worktreePath ?? null;
        const workspaceStrategy = worktreePath
          ? ({ type: "existing_worktree", worktreePath } as const)
          : ({ type: "root" } as const);
        const taskRes = await upsertScheduledTaskCmd({
          environmentId: envId,
          input: {
            ...(activeBoundTask
              ? { id: ScheduledTaskId.make(activeBoundTask.id), requireExisting: true }
              : {}),
            title: activeBoundTask?.title || `[编排巡检] ${missionTitle.slice(0, 34)}`,
            prompt: buildWatchdogTaskPrompt(effectivePolicy, { missionTitle, currentWave }),
            enabled: true,
            schedule: {
              type: "interval",
              everyMs: Math.max(1, effectivePolicy.watchdogMinutes) * 60_000,
            },
            projectId: ProjectId.make(projectIdStr),
            threadId: ThreadId.make(rootStr),
            workspaceStrategy,
            modelSelection: resolvedModelSelection,
            runtimeMode: ((activeBoundTask?.runtimeMode as RuntimeMode | null) ??
              "full-access") as RuntimeMode,
            interactionMode: ((activeBoundTask?.interactionMode as ProviderInteractionMode | null) ??
              "default") as ProviderInteractionMode,
            creationSource: "web",
          },
        });
        if (taskRes?._tag === "Success" && taskRes.value?.task?.id) {
          savedTaskId = taskRes.value.task.id;
          syncedWatchdogWaveRef.current.set(activeMission.key, currentWave);
          taskNote = `，已同步原生定时巡检（每 ${effectivePolicy.watchdogMinutes} 分钟）`;
        } else if (taskRes?._tag !== "Failure") {
          syncedWatchdogWaveRef.current.set(activeMission.key, currentWave);
          taskNote = `，已同步原生定时巡检（每 ${effectivePolicy.watchdogMinutes} 分钟）`;
        } else {
          taskNote = "（原生定时任务写入失败，已保留本地策略）";
        }
      } else {
        taskNote = "（当前主会话缺少模型或项目信息，未能创建原生定时任务）";
      }
    } else if (envStr && (!effectivePolicy.enableWatchdog || capReachedNow)) {
      const enabledTasks = boundScheduledTasks.filter((t) => t?.id && t.enabled);
      if (enabledTasks.length > 0) {
        await Promise.allSettled(
          enabledTasks.map((t) =>
            setScheduledTaskEnabledCmd({
              environmentId: EnvironmentId.make(envStr),
              input: { id: ScheduledTaskId.make(t.id), enabled: false },
            }),
          ),
        );
        taskNote = capReachedNow ? "，已自动暂停原生定时巡检（硬熔断）" : "，已暂停原生定时巡检";
      }
    }

    const finalPolicy: MissionPolicy = {
      ...effectivePolicy,
      scheduledTaskId: savedTaskId,
      updatedAt: Date.now(),
    };
    setPoliciesByKey((prev) => {
      const updated = { ...prev, [activeMission.key]: finalPolicy };
      writeStoredPolicies(updated);
      return updated;
    });

    if ((notifyCoordinator || capReachedNow) && envStr && rootStr) {
      await startTurnCmd({
        environmentId: EnvironmentId.make(envStr),
        input: {
          threadId: ThreadId.make(rootStr),
          dispatchMode: isNodeActive(graph.rootNode.status) ? "queue" : "start",
          runtimeMode: "full-access",
          interactionMode: "default",
          message: {
            messageId: newMessageId(),
            role: "user",
            text: capReachedNow
              ? buildWaveCapBreakerPrompt(finalPolicy, { currentWave, missionTitle })
              : buildPolicyUpdatePrompt(finalPolicy, { currentWave, missionTitle }),
            attachments: [],
          },
        },
      });
      flashBanner(
        capReachedNow
          ? `⛔ 已触达轮次硬上限（${currentWave}/${finalPolicy.maxWaves} 波）：已强制关闭循环并通知主会话停止派发${taskNote}`
          : `编排策略已保存并立即下发给主会话${taskNote}`,
      );
    } else {
      flashBanner(`编排策略已保存${taskNote}`);
    }
  };

  const handleToggleScheduledTask = async (
    task: MissionBoundScheduledTaskLike,
    enabled: boolean,
  ) => {
    if (!activeMission?.environmentId || !task?.id) return;
    const res = await setScheduledTaskEnabledCmd({
      environmentId: EnvironmentId.make(activeMission.environmentId),
      input: { id: ScheduledTaskId.make(task.id), enabled },
    });
    if (res?._tag !== "Failure") {
      setPoliciesByKey((prev) => {
        const curr = prev[activeMission.key] ?? activePolicy;
        const updated = {
          ...prev,
          [activeMission.key]: {
            ...curr,
            enableWatchdog: enabled,
            scheduledTaskId: task.id,
            updatedAt: Date.now(),
          },
        };
        writeStoredPolicies(updated);
        return updated;
      });
      flashBanner(enabled ? "已恢复该主会话的定时巡检任务" : "已暂停该主会话的定时巡检任务");
    } else {
      flashBanner("切换定时任务状态失败");
    }
  };

  const handleRunScheduledTaskNow = async (task: MissionBoundScheduledTaskLike) => {
    if (!activeMission?.environmentId || !task?.id) return;
    const res = await runScheduledTaskNowCmd({
      environmentId: EnvironmentId.make(activeMission.environmentId),
      input: { id: ScheduledTaskId.make(task.id) },
    });
    flashBanner(res?._tag !== "Failure" ? "已立即触发一次定时巡检唤醒" : "触发定时巡检失败");
  };

  const handleDeleteScheduledTask = async (task: MissionBoundScheduledTaskLike) => {
    if (!activeMission?.environmentId || !task?.id) return;
    const res = await deleteScheduledTaskCmd({
      environmentId: EnvironmentId.make(activeMission.environmentId),
      input: { id: ScheduledTaskId.make(task.id) },
    });
    if (res?._tag !== "Failure") {
      setPoliciesByKey((prev) => {
        const curr = prev[activeMission.key] ?? activePolicy;
        const updated = {
          ...prev,
          [activeMission.key]: {
            ...curr,
            enableWatchdog: false,
            scheduledTaskId: null,
            updatedAt: Date.now(),
          },
        };
        writeStoredPolicies(updated);
        return updated;
      });
      flashBanner("已删除该主会话绑定的定时巡检任务");
    } else {
      flashBanner("删除定时任务失败");
    }
  };

  const handleStopNode = async (node: MissionNode) => {
    if (!node?.threadId || !node?.environmentId) return;
    const envId = EnvironmentId.make(node.environmentId);
    const tid = ThreadId.make(node.threadId);
    await interruptTurnCmd({ environmentId: envId, input: { threadId: tid } });
    await forceStopCmd({ environmentId: envId, input: { threadId: tid } }).catch(() => null);
    flashBanner(`已中止节点：${node.title.slice(0, 20)}`);
  };

  const handleStopAll = async () => {
    if (!graph) return;
    const targets = [graph.rootNode, ...graph.allChildren].filter(
      (n) => n.threadId && n.environmentId && isNodeActive(n.status),
    );
    await Promise.allSettled(
      targets.flatMap((n) => {
        const envId = EnvironmentId.make(n.environmentId as string);
        const tid = ThreadId.make(n.threadId as string);
        return [
          interruptTurnCmd({ environmentId: envId, input: { threadId: tid } }),
          forceStopCmd({ environmentId: envId, input: { threadId: tid } }),
        ];
      }),
    );
    flashBanner(`已触发全局熔断（共中止 ${targets.length} 个活跃会话）`);
  };

  const handleLoadDiff = async () => {
    if (!selectedNode?.threadId || !selectedNode?.environmentId || diffLoading) return;
    setDiffLoading(true);
    try {
      const envId = EnvironmentId.make(selectedNode.environmentId);
      const tid = ThreadId.make(selectedNode.threadId);
      const nodeProj = projectionsMap.get(selectedNode.threadId) ?? null;
      const toTurnCount = extractLatestCheckpointTurnCount(nodeProj);

      if (toTurnCount !== null && toTurnCount > 0) {
        const res = await runFullDiff({
          environmentId: envId,
          input: {
            threadId: tid,
            toTurnCount,
            ignoreWhitespace: false,
          },
        }).catch(() => null);
        if (res?._tag === "Success") {
          const patch = res.value?.diff ?? "";
          if (patch.trim()) {
            setDiffText(patch.trim());
            return;
          }
        }
      }

      const nodeProject = projects.find(
        (p) =>
          p &&
          p.id === (activeMission?.projectId ?? nodeProj?.thread?.projectId) &&
          (!p.environmentId || p.environmentId === selectedNode.environmentId),
      );
      const cwd =
        selectedNode.worktreePath ||
        nodeProj?.thread?.worktreePath ||
        nodeProject?.workspaceRoot ||
        null;

      if (cwd) {
        const previewRes = await runDiffPreview({
          environmentId: envId,
          input: {
            cwd,
            ignoreWhitespace: false,
          },
        }).catch(() => null);
        if (previewRes?._tag === "Success") {
          const formatted = formatReviewDiffPreview(previewRes.value);
          if (formatted) {
            setDiffText(formatted);
            return;
          }
        }
      }

      const inlineDiff = extractInlineFileChangeDiff(nodeProj);
      if (inlineDiff) {
        setDiffText(inlineDiff);
        return;
      }

      setDiffText("该会话暂无可显示的检查点 Diff 或工作区未提交改动。");
    } finally {
      setDiffLoading(false);
    }
  };

  const handleCreateMission = async ({
    project,
    modelSelection,
    title,
    goal,
    autoLoop,
    forceParallel,
    maxWaves,
    maxConcurrency,
    watchdogMinutes,
    useWorktrees,
    enableWatchdog,
    verificationCommand,
    acceptanceCriteria,
    completionMarker,
  }: {
    readonly project: ProjectOption | undefined;
    readonly modelSelection: ModelSelection;
    readonly title: string;
    readonly goal: string;
    readonly autoLoop: boolean;
    readonly forceParallel: boolean;
    readonly maxWaves: number;
    readonly maxConcurrency: number;
    readonly watchdogMinutes: number;
    readonly useWorktrees: boolean;
    readonly enableWatchdog: boolean;
    readonly verificationCommand: string;
    readonly acceptanceCriteria: string;
    readonly completionMarker: string;
  }): Promise<{ readonly ok: boolean; readonly error?: string }> => {
    if (!project) return { ok: false, error: "未选择所属项目" };
    const newTid = newThreadId();
    const missionTitle = title.startsWith("[编排]") ? title : `[编排] ${title}`;
    const promptText = buildCoordinatorPrompt({
      goal,
      maxWaves,
      maxConcurrency,
      forceParallel,
      autoLoop,
      useWorktrees,
      enableWatchdog,
      watchdogMinutes,
      verificationCommand,
      acceptanceCriteria,
      completionMarker,
    });
    const activeProvider =
      providers.find((p) => p.enabled && p.status === "ready" && p.models.length > 0) ??
      providers.find((p) => p.enabled && p.models.length > 0) ??
      providers[0];
    const defaultModel =
      activeProvider?.models.find((m) => m.isDefault)?.slug ??
      activeProvider?.models[0]?.slug ??
      DEFAULT_MODEL;
    const resolvedModelSelection: ModelSelection =
      modelSelection?.instanceId && modelSelection?.model
        ? modelSelection
        : {
            instanceId: activeProvider?.instanceId ?? ProviderInstanceId.make("codex"),
            model: defaultModel,
          };
    const createdAt = new Date().toISOString();
    const envId = EnvironmentId.make(project.environmentId);

    const res = await startTurnCmd({
      environmentId: envId,
      input: {
        threadId: newTid,
        titleSeed: missionTitle,
        modelSelection: resolvedModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: ProjectId.make(project.id),
            title: missionTitle,
            modelSelection: resolvedModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: project.defaultBranch ?? null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: promptText,
          attachments: [],
        },
      },
    });

    if (res?._tag !== "Failure") {
      const newKey = `${project.environmentId ?? "local"}:${newTid}`;
      const initialPolicy = normalizeMissionPolicy({
        autoLoop,
        forceParallel,
        maxWaves,
        maxConcurrency,
        useWorktrees,
        enableWatchdog,
        watchdogMinutes,
        verificationCommand,
        acceptanceCriteria,
        completionMarker,
        scheduledTaskId: null,
        breakerTrippedForCap: null,
        breakerTrippedAt: 0,
        updatedAt: Date.now(),
      });

      let savedTaskId: string | null = null;
      if (enableWatchdog) {
        const taskRes = await upsertScheduledTaskCmd({
          environmentId: envId,
          input: {
            title: `[编排巡检] ${missionTitle.slice(0, 34)}`,
            prompt: buildWatchdogTaskPrompt(initialPolicy, { missionTitle, currentWave: 1 }),
            enabled: true,
            schedule: {
              type: "interval",
              everyMs: Math.max(1, watchdogMinutes) * 60_000,
            },
            projectId: ProjectId.make(project.id),
            threadId: newTid,
            workspaceStrategy: { type: "root" },
            modelSelection: resolvedModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            creationSource: "web",
          },
        }).catch(() => null);
        savedTaskId = taskRes?._tag === "Success" ? (taskRes.value?.task?.id ?? null) : null;
      }

      setPoliciesByKey((prev) => {
        const updated = {
          ...prev,
          [newKey]: { ...initialPolicy, scheduledTaskId: savedTaskId, updatedAt: Date.now() },
        };
        writeStoredPolicies(updated);
        return updated;
      });
      setFamilyState({ rootKey: newKey, threads: [] });
      setSelectedMissionKey(newKey);
      setSelectedNodeId(newTid);
      setIsOpen(true);
      flashBanner(
        enableWatchdog
          ? `已创建自动化大任务主会话，并绑定每 ${watchdogMinutes} 分钟原生定时巡检`
          : "已创建自动化大任务主会话，正在拆解并并发派发子会话…",
      );
      return { ok: true };
    }

    flashBanner("创建大任务失败，请检查项目连接状态与模型配置");
    return { ok: false, error: "创建主会话失败，请检查模型与项目连接状态" };
  };

  const sidebarPortal = hosts.sidebarNav
    ? createPortal(
        <button
          type="button"
          className="t3m-sidebar-btn"
          data-active={String(isOpen)}
          data-testid="t3-custom-missions-sidebar-btn"
          onClick={() => setIsOpen((v) => !v)}
        >
          <span className="t3m-sidebar-btn-left">
            <span aria-hidden="true">◈</span>
            <span>编排指挥台</span>
          </span>
          {globalActiveStats.running + globalActiveStats.waiting > 0 ? (
            <span className="t3m-sidebar-badge">
              <span className="t3m-dot t3m-dot-pulse" />
              {globalActiveStats.waiting > 0
                ? `${globalActiveStats.waiting} 待拍板`
                : `${globalActiveStats.running} 运行中`}
            </span>
          ) : (
            <span className="t3m-kbd">Alt+M</span>
          )}
        </button>,
        hosts.sidebarNav,
      )
    : null;

  const activeSubCount = Math.max(routeMission?.childCount ?? 0, routeSubagentCount);
  const pillPortal =
    hosts.threadPill && !isOpen
      ? createPortal(
          <button
            type="button"
            className="t3m-thread-pill"
            data-testid="t3-custom-missions-thread-pill"
            onClick={handleOpenForCurrentThread}
          >
            {routeHasSubagents || globalActiveStats.running + globalActiveStats.waiting > 0 ? (
              <span className="t3m-dot t3m-dot-pulse" />
            ) : (
              <span aria-hidden="true">◈</span>
            )}
            {routeMission?.isChildRoute
              ? "主从编排树 (父/兄弟会话)"
              : activeSubCount > 0
                ? `编排指挥台 · ${activeSubCount} 子会话`
                : "编排指挥台"}
          </button>,
          hosts.threadPill,
        )
      : null;

  const totalWithPlanned =
    (graph?.stats.totalChildren ?? 0) + (graph?.stats.plannedTaskCount ?? 0);
  const denom = Math.max(1, totalWithPlanned);
  const donePct = graph ? Math.round((graph.stats.completedCount / denom) * 100) : 0;
  const activePct = graph ? Math.round((graph.stats.runningCount / denom) * 100) : 0;
  const waitPct = graph ? Math.round((graph.stats.waitingCount / denom) * 100) : 0;

  const workspacePortal =
    hosts.workspacePage && isOpen
      ? createPortal(
          <div className="t3m-shell" data-testid="t3-custom-missions-workspace">
            {activeMission?.environmentId
              ? watchedChildIds.map((cid) => (
                  <ChildProjectionWatcher
                    key={cid}
                    environmentId={activeMission.environmentId as string}
                    threadId={cid}
                    onProjection={handleChildProjection}
                  />
                ))
              : null}
            <div className="t3m-titlebar-spacer" aria-hidden="true" />
            <div className="t3m-topbar">
              <div className="t3m-topbar-left">
                <button
                  type="button"
                  className="t3m-btn"
                  onClick={() => setNavCollapsed((v) => !v)}
                  title={navCollapsed ? "展开左侧历史编排列表" : "收起左侧历史编排列表"}
                >
                  {navCollapsed ? "☰ 历史任务" : "◧ 收起列表"}
                </button>
                <h1 className="t3m-page-title">◈ 主子会话编排指挥台</h1>
                {feedbackBanner ? <span className="t3m-toast">{feedbackBanner}</span> : null}
              </div>
              <div className="t3m-topbar-actions">
                <button
                  type="button"
                  className="t3m-btn t3m-btn-primary"
                  onClick={() => setShowNewModal(true)}
                >
                  + 新建自动化大任务
                </button>
                {graph ? (
                  <button
                    type="button"
                    className="t3m-btn"
                    data-testid="t3-custom-missions-policy-btn"
                    onClick={() => setShowPolicyModal(true)}
                    title="配置当前主会话的循环开关、轮次上限、原生定时巡检、验收标准与结束标志"
                  >
                    ⚙ 编排策略 / 定时任务
                  </button>
                ) : null}
                {graph ? (
                  <button
                    type="button"
                    className="t3m-btn"
                    onClick={() => void handlePingCoordinator()}
                    title="唤醒主会话汇总已完成子任务并派发下一波次"
                  >
                    催办汇总 / 推进下一波
                  </button>
                ) : null}
                {graph ? (
                  <button
                    type="button"
                    className="t3m-btn"
                    onClick={() => void handlePauseNextWave()}
                  >
                    暂停下轮派发
                  </button>
                ) : null}
                {graph &&
                (isNodeActive(graph.rootNode.status) ||
                  graph.stats.runningCount + graph.stats.waitingCount > 0) ? (
                  <button
                    type="button"
                    className="t3m-btn t3m-btn-danger"
                    onClick={() => void handleStopAll()}
                  >
                    一键熔断全部
                  </button>
                ) : null}
                <button
                  type="button"
                  className="t3m-btn t3m-btn-ghost"
                  onClick={() => setIsOpen(false)}
                >
                  返回聊天 ✕
                </button>
              </div>
            </div>

            <div className="t3m-workspace-grid" data-nav-collapsed={String(navCollapsed)}>
              {!navCollapsed ? (
                <aside className="t3m-nav-pane" data-testid="t3-custom-missions-nav-pane">
                  <div className="t3m-nav-header">
                    <div className="t3m-nav-tabs">
                      <button
                        type="button"
                        className="t3m-nav-tab"
                        data-active={String(navTab === "split")}
                        onClick={() => setNavTab("split")}
                      >
                        已拆分任务 ({splitMissions.length})
                      </button>
                      <button
                        type="button"
                        className="t3m-nav-tab"
                        data-active={String(navTab === "all")}
                        onClick={() => setNavTab("all")}
                      >
                        全部会话 ({missions.length})
                      </button>
                    </div>
                    <input
                      className="t3m-nav-search"
                      placeholder="搜索主会话、子会话或项目…"
                      value={navSearch}
                      onChange={(e) => setNavSearch(e.target.value)}
                    />
                    <div className="t3m-nav-status-hint">
                      <span>
                        {scanningHistory
                          ? "正在检索历史父子会话…"
                          : navTab === "split"
                            ? "仅显示含子会话的拆解任务"
                            : "含普通独立会话"}
                      </span>
                    </div>
                  </div>
                  <div className="t3m-nav-list">
                    {filteredNavMissions.length === 0 ? (
                      <div
                        style={{
                          padding: "20px 10px",
                          textAlign: "center",
                          fontSize: "12px",
                          color: "var(--muted-foreground)",
                        }}
                      >
                        {navSearch.trim()
                          ? "没有匹配的会话。"
                          : navTab === "split"
                            ? "暂无包含子会话的拆分任务。"
                            : "暂无历史会话。"}
                      </div>
                    ) : (
                      filteredNavMissions.map((m) => {
                        const isSelected = activeMission?.key === m.key;
                        const timeLabel = formatShortTime(m.updatedAtMs, nowTick);
                        const liveTotal =
                          isSelected && graph ? graph.allChildren.length : m.childCount;
                        const liveRunning =
                          isSelected && graph ? graph.stats.runningCount : m.runningChildren;
                        const liveCompleted =
                          isSelected && graph ? graph.stats.completedCount : m.completedChildren;
                        return (
                          <div
                            key={m.key}
                            className="t3m-nav-item"
                            data-selected={String(isSelected)}
                          >
                            <button
                              type="button"
                              className="t3m-nav-item-head"
                              onClick={() => handleSelectMissionFromNav(m)}
                            >
                              <div className="t3m-nav-item-top">
                                {m.projectName ? (
                                  <span className="t3m-nav-project">{m.projectName}</span>
                                ) : (
                                  <span>主会话</span>
                                )}
                                <span>{timeLabel}</span>
                              </div>
                              <div className="t3m-nav-item-title">{m.title}</div>
                              <div className="t3m-nav-item-meta">
                                {liveTotal > 0 ? (
                                  <span className="t3m-nav-split-badge">
                                    拆出 {liveTotal} 个子会话
                                  </span>
                                ) : (
                                  <span>单会话（未拆子任务）</span>
                                )}
                                {liveRunning > 0 ? (
                                  <span
                                    style={{ color: "var(--info, #3b82f6)", fontWeight: 600 }}
                                  >
                                    {liveRunning} 执行中 · {liveCompleted}/{liveTotal} 完成
                                  </span>
                                ) : liveTotal > 0 ? (
                                  <span>
                                    {liveCompleted}/{liveTotal} 完成
                                  </span>
                                ) : null}
                              </div>
                            </button>
                            {isSelected && m.childPreviews.length > 0 ? (
                              <div className="t3m-nav-children" ref={navChildrenRef}>
                                {m.childPreviews.map((child) => {
                                  const liveStatus =
                                    (graph && graph.nodesById.get(child.id)?.status) ||
                                    child.status;
                                  return (
                                    <button
                                      key={child.id}
                                      type="button"
                                      className="t3m-nav-child-btn"
                                      data-selected={String(selectedNode?.id === child.id)}
                                      style={child.isNested ? { paddingLeft: "18px" } : undefined}
                                      onClick={() => handleSelectMissionFromNav(m, child.id)}
                                      title={child.title}
                                    >
                                      <span style={{ opacity: 0.55 }}>└</span>
                                      <span
                                        className={`t3m-dot${isNodeActive(liveStatus) ? " t3m-dot-pulse" : ""}`}
                                        data-status={liveStatus}
                                      />
                                      <span className="t3m-nav-child-label">{child.title}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </div>
                </aside>
              ) : null}

              <div className="t3m-main-column">
                {!graph ? (
                  <div className="t3m-empty">
                    <h2 style={{ margin: 0, fontSize: "17px" }}>
                      开启你的第一个主从自动化编排任务
                    </h2>
                    <p
                      style={{
                        margin: 0,
                        fontSize: "13px",
                        color: "var(--muted-foreground)",
                        lineHeight: 1.6,
                      }}
                    >
                      创建一个大任务后，主会话会自动将目标拆分为多个波次，并发拉起独立 Worktree
                      子会话编码、收集阶段汇报并循环派发后续任务，直到全部完成。
                    </p>
                    <button
                      type="button"
                      className="t3m-btn t3m-btn-primary"
                      onClick={() => setShowNewModal(true)}
                    >
                      + 立即创建自动化大任务
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="t3m-summary">
                      <div className="t3m-summary-row">
                        <div className="t3m-mission-heading">
                          <span className="t3m-pill" data-status={graph.rootNode.status}>
                            {isNodeActive(graph.rootNode.status) ? (
                              <span className="t3m-dot t3m-dot-pulse" />
                            ) : null}
                            主会话 · {graph.rootNode.statusLabel}
                          </span>
                          <h2 className="t3m-mission-name">{graph.rootNode.title}</h2>
                        </div>
                        <span
                          style={{
                            fontSize: "12px",
                            color: "var(--muted-foreground)",
                            fontFamily: "var(--font-mono)",
                          }}
                        >
                          共 {graph.stats.waveCount} 波次 · {graph.stats.totalChildren} 个子会话
                          {graph.rootNode.elapsedMs !== null
                            ? ` · 耗时 ${formatDurationMs(graph.rootNode.elapsedMs)}`
                            : ""}
                        </span>
                      </div>
                      <div className="t3m-progress-meta">
                        <span>
                          子会话进度：{graph.stats.completedCount} 已汇报完成 ·{" "}
                          {graph.stats.runningCount} 执行中 · {graph.stats.waitingCount} 待决策
                          {graph.stats.failedCount > 0 ? ` · ${graph.stats.failedCount} 失败` : ""}
                          {graph.stats.plannedTaskCount > 0
                            ? ` · ${graph.stats.plannedTaskCount} 待解锁`
                            : ""}
                        </span>
                        {graph.boardPlan?.summary ? (
                          <span>当前阶段：{graph.boardPlan.summary}</span>
                        ) : null}
                      </div>
                      <div className="t3m-progress-track">
                        <div className="t3m-progress-seg-done" style={{ width: `${donePct}%` }} />
                        <div
                          className="t3m-progress-seg-active"
                          style={{ width: `${activePct}%` }}
                        />
                        <div className="t3m-progress-seg-wait" style={{ width: `${waitPct}%` }} />
                      </div>
                      <div
                        className="t3m-policy-strip"
                        data-testid="t3-custom-missions-policy-strip"
                      >
                        <button
                          type="button"
                          className="t3m-policy-chip"
                          data-tone={
                            activeWaveCapState.capReached
                              ? "danger"
                              : activePolicy.autoLoop
                                ? "on"
                                : "warn"
                          }
                          onClick={() => setShowPolicyModal(true)}
                          title="点击修改循环策略"
                        >
                          {activeWaveCapState.capReached
                            ? "⛔ 已达轮次硬上限（停派）"
                            : activePolicy.autoLoop
                              ? "↻ 自动循环：开启"
                              : "⏸ 自动循环：已暂停"}
                        </button>
                        <button
                          type="button"
                          className="t3m-policy-chip"
                          data-tone={activeWaveCapState.capReached ? "danger" : "info"}
                          onClick={() => setShowPolicyModal(true)}
                          title="点击修改波次上限与并行数"
                        >
                          {activeWaveCapState.capReached
                            ? `轮次：${graph.stats.waveCount} / ${activePolicy.maxWaves} 波（剩余 0）`
                            : `轮次：${graph.stats.waveCount} / ${activePolicy.maxWaves} 波（剩 ${activeWaveCapState.remainingWaves}）· 并行 ≤${activePolicy.maxConcurrency}`}
                        </button>
                        <button
                          type="button"
                          className="t3m-policy-chip"
                          data-tone={
                            activeBoundTask?.enabled
                              ? "on"
                              : activeBoundTask
                                ? "warn"
                                : undefined
                          }
                          onClick={() => setShowPolicyModal(true)}
                          title="点击配置或管理绑定到本主会话的 T3 原生定时巡检任务"
                        >
                          {activeBoundTask
                            ? activeBoundTask.enabled
                              ? `⏱ 定时巡检：每 ${activePolicy.watchdogMinutes} 分（运行中）`
                              : "⏱ 定时巡检：已暂停"
                            : "⏱ 定时巡检：未配置"}
                        </button>
                        {activePolicy.verificationCommand || activePolicy.acceptanceCriteria ? (
                          <button
                            type="button"
                            className="t3m-policy-chip"
                            data-tone="info"
                            onClick={() => setShowPolicyModal(true)}
                            title={
                              activePolicy.verificationCommand || activePolicy.acceptanceCriteria
                            }
                          >
                            ✓ 验收标准：
                            {activePolicy.verificationCommand
                              ? activePolicy.verificationCommand.slice(0, 22)
                              : "已配置"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="t3m-policy-chip"
                            onClick={() => setShowPolicyModal(true)}
                          >
                            + 设置验收标准
                          </button>
                        )}
                        {activePolicy.completionMarker ? (
                          <button
                            type="button"
                            className="t3m-policy-chip"
                            data-tone="info"
                            onClick={() => setShowPolicyModal(true)}
                            title={activePolicy.completionMarker}
                          >
                            ⚑ 结束标志：{activePolicy.completionMarker.slice(0, 18)}
                            {activePolicy.completionMarker.length > 18 ? "…" : ""}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="t3m-policy-chip"
                            onClick={() => setShowPolicyModal(true)}
                          >
                            + 设置结束标志
                          </button>
                        )}
                        {activeBoundTask ? (
                          <>
                            <button
                              type="button"
                              className="t3m-policy-quick-btn"
                              onClick={() => void handleRunScheduledTaskNow(activeBoundTask)}
                              title="立即执行一次定时巡检唤醒"
                            >
                              ▶ 立即巡检
                            </button>
                            <button
                              type="button"
                              className="t3m-policy-quick-btn"
                              onClick={() =>
                                void handleToggleScheduledTask(
                                  activeBoundTask,
                                  !activeBoundTask.enabled,
                                )
                              }
                            >
                              {activeBoundTask.enabled ? "暂停定时" : "恢复定时"}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>

                    <div className="t3m-body">
                      <div className="t3m-canvas-pane">
                        <div className="t3m-canvas-toolbar">
                          <div
                            style={{
                              display: "flex",
                              gap: "8px",
                              alignItems: "center",
                              flexWrap: "wrap",
                            }}
                          >
                            <span
                              style={{
                                fontSize: "12px",
                                fontWeight: 600,
                                color: "var(--foreground)",
                              }}
                            >
                              主子波次拓扑视图
                            </span>
                            {graph.waves.length > 1 ? (
                              <div className="t3m-segmented">
                                <button
                                  type="button"
                                  className="t3m-seg-btn"
                                  data-active={String(waveFilter === "all")}
                                  onClick={() => setWaveFilter("all")}
                                >
                                  全部波次 ({graph.waves.length})
                                </button>
                                {graph.waves.map((w) => (
                                  <button
                                    key={w.waveIndex}
                                    type="button"
                                    className="t3m-seg-btn"
                                    data-active={String(waveFilter === w.waveIndex)}
                                    onClick={() => setWaveFilter(w.waveIndex)}
                                  >
                                    W{w.waveIndex} ({w.nodes.length})
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          {graph.waves.length > 0 ? (
                            <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                              <button
                                type="button"
                                className="t3m-policy-quick-btn"
                                onClick={() => {
                                  setWaveFilter("all");
                                  requestAnimationFrame(() =>
                                    canvasScrollRef.current?.scrollTo({
                                      top: 0,
                                      behavior: "smooth",
                                    }),
                                  );
                                }}
                                title="滚动到顶部主会话卡片"
                              >
                                ↑ 主会话
                              </button>
                              <button
                                type="button"
                                className="t3m-policy-quick-btn"
                                onClick={() => {
                                  setWaveFilter("all");
                                  requestAnimationFrame(() => scrollCanvasToLatest("smooth"));
                                }}
                                title="滚动到底部最新波次"
                              >
                                ↓ 最新波次 (W{graph.waves[graph.waves.length - 1]?.waveIndex})
                              </button>
                            </div>
                          ) : null}
                        </div>
                        <div className="t3m-canvas-scroll" ref={canvasScrollRef}>
                          <WaveSwimlaneTopology
                            graph={graph}
                            waveFilter={waveFilter}
                            selectedNodeId={selectedNode?.id}
                            onSelectNode={setSelectedNodeId}
                            nowTick={nowTick}
                          />
                        </div>
                      </div>

                      {selectedNode ? (
                        <div className="t3m-inspector">
                          <div className="t3m-insp-header">
                            {selectedLineage.length > 1 ? (
                              <div className="t3m-lineage-bar">
                                {selectedLineage.map((crumb, idx) => (
                                  <React.Fragment key={crumb.id}>
                                    {idx > 0 ? <span>›</span> : null}
                                    <button
                                      type="button"
                                      className="t3m-lineage-crumb"
                                      data-current={String(crumb.id === selectedNode.id)}
                                      onClick={() => setSelectedNodeId(crumb.id)}
                                      title={crumb.title}
                                    >
                                      {crumb.kind === "coordinator"
                                        ? `主会话: ${crumb.title}`
                                        : `W${crumb.waveIndex}: ${crumb.title}`}
                                    </button>
                                  </React.Fragment>
                                ))}
                              </div>
                            ) : null}
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: "8px",
                              }}
                            >
                              <span className="t3m-card-role">{selectedNode.roleLabel}</span>
                              <span className="t3m-pill" data-status={selectedNode.status}>
                                {selectedNode.statusLabel}
                              </span>
                            </div>
                            <h3
                              style={{
                                margin: 0,
                                fontSize: "14.5px",
                                fontWeight: 650,
                                lineHeight: 1.38,
                              }}
                            >
                              {selectedNode.title}
                            </h3>
                            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                              {selectedNode.threadId ? (
                                <button
                                  type="button"
                                  className="t3m-btn t3m-btn-primary"
                                  onClick={() => handleJumpToThread(selectedNode)}
                                >
                                  进入完整对话 ↗
                                </button>
                              ) : null}
                              {selectedNode.threadId ? (
                                <button
                                  type="button"
                                  className="t3m-btn"
                                  onClick={() => void handleLoadDiff()}
                                  disabled={diffLoading}
                                >
                                  {diffLoading ? "读取 Diff…" : "查看改动 Diff"}
                                </button>
                              ) : null}
                              {selectedNode.threadId && isNodeActive(selectedNode.status) ? (
                                <button
                                  type="button"
                                  className="t3m-btn t3m-btn-danger"
                                  onClick={() => void handleStopNode(selectedNode)}
                                >
                                  中止此节点
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <div className="t3m-insp-scroll">
                            {selectedDirectChildren.length > 0 ? (
                              <div className="t3m-panel-block">
                                <div className="t3m-panel-label">
                                  <span>
                                    下级拆解子会话（共 {selectedDirectChildren.length} 个）
                                  </span>
                                </div>
                                <div className="t3m-children-chips">
                                  {selectedDirectChildren.map((child) => (
                                    <button
                                      key={child.id}
                                      type="button"
                                      className="t3m-child-chip"
                                      onClick={() => setSelectedNodeId(child.id)}
                                    >
                                      <span
                                        className={`t3m-dot${isNodeActive(child.status) ? " t3m-dot-pulse" : ""}`}
                                        data-status={child.status}
                                      />
                                      <span>
                                        W{child.waveIndex} · {child.title}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            ) : null}

                            <div className="t3m-panel-block">
                              <div className="t3m-panel-label">
                                <span>
                                  {selectedNode.kind === "coordinator"
                                    ? "主会话目标 (Mission Goal)"
                                    : "主会话派发指令 (Dispatched Brief)"}
                                </span>
                                {selectedNode.branch ? <code>{selectedNode.branch}</code> : null}
                              </div>
                              <RichTextBlocks
                                text={selectedNode.brief}
                                collapseLimit={4}
                                resetKey={`${selectedNode.id}:brief`}
                              />
                            </div>

                            <div className="t3m-panel-block">
                              <div className="t3m-panel-label">
                                <span>
                                  {selectedNode.kind === "coordinator"
                                    ? "主会话最新调度汇总"
                                    : "向主会话汇报结果 / 最新结论"}
                                </span>
                                {selectedNode.elapsedMs !== null ? (
                                  <span>{formatDurationMs(selectedNode.elapsedMs)}</span>
                                ) : null}
                              </div>
                              <RichTextBlocks
                                text={
                                  selectedNode.report ||
                                  (isNodeActive(selectedNode.status)
                                    ? `正在执行中：${selectedNode.ticker || "等待阶段结果汇报…"}`
                                    : "暂无汇报文本。")
                                }
                                collapseLimit={6}
                                resetKey={`${selectedNode.id}:report`}
                              />
                            </div>

                            {diffText !== null ? (
                              <div className="t3m-panel-block">
                                <div className="t3m-panel-label">
                                  <span>工作区 Git Diff</span>
                                  <button
                                    type="button"
                                    className="t3m-btn t3m-btn-ghost"
                                    style={{ height: "22px", padding: "0 6px" }}
                                    onClick={() => setDiffText(null)}
                                  >
                                    收起
                                  </button>
                                </div>
                                <pre className="t3m-pre t3m-pre-mono">{diffText}</pre>
                              </div>
                            ) : null}
                          </div>

                          {selectedNode.threadId ? (
                            <form
                              className="t3m-steer-bar"
                              onSubmit={(e) => void handleSendSteer(e)}
                            >
                              <div className="t3m-panel-label">
                                <span>
                                  {selectedNode.kind === "coordinator"
                                    ? "直接向主会话下达调度补充要求"
                                    : "免跳转介入指导该子会话 (Steer / 回答提问)"}
                                </span>
                              </div>
                              <div className="t3m-steer-row">
                                <input
                                  className="t3m-input"
                                  placeholder="输入补充指令或决策答复，回车直接发送…"
                                  value={steerInput}
                                  onChange={(e) => setSteerInput(e.target.value)}
                                />
                                <button
                                  type="submit"
                                  className="t3m-btn t3m-btn-primary"
                                  disabled={!steerInput.trim()}
                                >
                                  发送
                                </button>
                              </div>
                            </form>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            </div>

            {showNewModal ? (
              <NewMissionModal
                projects={projects}
                defaultProjectId={activeMission?.projectId ?? null}
                allShells={allShells}
                onClose={() => setShowNewModal(false)}
                onCreate={handleCreateMission}
              />
            ) : null}
            {showPolicyModal && activeMission && graph ? (
              <MissionPolicyModal
                missionTitle={graph.rootNode.title || activeMission.title}
                currentWave={graph.stats.waveCount}
                policy={activePolicy}
                boundTask={activeBoundTask}
                onClose={() => setShowPolicyModal(false)}
                onSave={handleSavePolicy}
                onRunTaskNow={handleRunScheduledTaskNow}
                onToggleTask={handleToggleScheduledTask}
                onDeleteTask={handleDeleteScheduledTask}
              />
            ) : null}
          </div>,
          hosts.workspacePage,
        )
      : null;

  return (
    <>
      {monitoredPolicyEntries.map((entry) => (
        <PolicyWaveBreakerWatcher
          key={entry.key}
          missionKey={entry.key}
          environmentId={entry.environmentId}
          threadId={entry.threadId}
          missionTitle={entry.missionTitle}
          policy={entry.policy}
          onTripBreaker={handleTripWaveBreaker}
          onWaveProgress={handleSyncWatchdogWave}
        />
      ))}
      {sidebarPortal}
      {pillPortal}
      {workspacePortal}
    </>
  );
}

export function MissionControlHost({ router }: { readonly router: AppRouter }) {
  return (
    <MissionErrorBoundary>
      <MissionControlHostInner router={router} />
    </MissionErrorBoundary>
  );
}
