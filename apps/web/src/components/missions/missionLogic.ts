/**
 * Pure data transformation, wave clustering, Diff extraction, and Coordinator prompt
 * generation for the T3 Code Mission Control (主子会话编排指挥台) feature.
 */

export const MISSION_MARKER = "T3_MISSION_BOARD";
const WAVE_TIME_GAP_MS = 90_000;

const ACTIVE_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "in_progress",
  "waiting",
  "blocked",
]);

export type MissionNodeStatus =
  | "running"
  | "queued"
  | "waiting_approval"
  | "waiting_input"
  | "completed"
  | "failed"
  | "stopped"
  | "idle";

export interface MissionShellLike {
  readonly id: string;
  readonly environmentId?: string | null;
  readonly projectId?: string | null;
  readonly title?: string | null;
  readonly status?: string | null;
  readonly activityRunStatus?: string | null;
  readonly latestRunId?: string | null;
  readonly latestRun?: { readonly status?: string | null; readonly completedAt?: string | null } | null;
  readonly pendingRuntimeRequest?: { readonly kind?: string | null } | null;
  readonly modelSelection?: string | { readonly model?: string | null; readonly modelId?: string | null } | null;
  readonly driver?: string | null;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly createdAt?: string | null;
  readonly updatedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly lineage?: {
    readonly rootThreadId?: string | null;
    readonly parentThreadId?: string | null;
    readonly relationshipToParent?: string | null;
  } | null;
  readonly delegatedFrom?: { readonly threadId?: string | null } | null;
  readonly forkedFrom?: { readonly type?: string | null; readonly threadId?: string | null } | null;
}

export interface MissionProjectionLike {
  readonly thread?: MissionShellLike | null;
  readonly runs?: ReadonlyArray<{
    readonly id?: string | null;
    readonly runId?: string | null;
    readonly status?: string | null;
    readonly createdAt?: string | null;
    readonly startedAt?: string | null;
    readonly completedAt?: string | null;
  }>;
  readonly subagents?: ReadonlyArray<MissionSubagentLike>;
  readonly messages?: ReadonlyArray<{
    readonly id?: string | null;
    readonly role?: string | null;
    readonly text?: string | null;
  }>;
  readonly visibleTurnItems?: ReadonlyArray<unknown>;
  readonly turnItems?: ReadonlyArray<unknown>;
  readonly checkpoints?: ReadonlyArray<{
    readonly id?: string | null;
    readonly runId?: string | null;
    readonly status?: string | null;
    readonly appRunOrdinal?: number | null;
    readonly checkpointTurnCount?: number | null;
    readonly files?: ReadonlyArray<{
      readonly path?: string | null;
      readonly newPath?: string | null;
      readonly filePath?: string | null;
      readonly additions?: number | null;
      readonly deletions?: number | null;
    }>;
  }>;
  readonly turnDiffSummaries?: ReadonlyArray<{
    readonly checkpointTurnCount?: number | null;
  }>;
}

export interface MissionSubagentLike {
  readonly id?: string | null;
  readonly subagentId?: string | null;
  readonly runId?: string | null;
  readonly parentThreadId?: string | null;
  readonly childThreadId?: string | null;
  readonly remoteChild?: {
    readonly environmentId?: string | null;
    readonly threadId?: string | null;
    readonly title?: string | null;
  } | null;
  readonly role?: string | null;
  readonly title?: string | null;
  readonly status?: string | null;
  readonly prompt?: string | null;
  readonly task?: string | null;
  readonly description?: string | null;
  readonly summary?: string | null;
  readonly result?: string | null;
  readonly modelSelection?: string | { readonly model?: string | null; readonly modelId?: string | null } | null;
  readonly driver?: string | null;
  readonly startedAt?: string | null;
  readonly createdAt?: string | null;
  readonly completedAt?: string | null;
  readonly updatedAt?: string | null;
}

export interface MissionSummary {
  readonly key: string;
  readonly environmentId: string | null | undefined;
  readonly rootThreadId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly isMission: boolean;
  readonly childCount: number;
  readonly runningChildren: number;
  readonly waitingChildren: number;
  readonly rootStatus: MissionNodeStatus;
  readonly updatedAtMs: number;
}

export interface MissionNode {
  readonly id: string;
  readonly threadId: string | null;
  readonly environmentId: string | null | undefined;
  parentThreadId: string | null;
  readonly kind: "coordinator" | "subagent" | "fork";
  readonly role: string;
  readonly roleLabel: string;
  readonly title: string;
  readonly status: MissionNodeStatus;
  readonly statusLabel: string;
  readonly modelLabel: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly createdAtMs: number | null;
  readonly elapsedMs: number | null;
  readonly parentRunId: string | null;
  waveIndex: number;
  depth: number;
  readonly brief: string;
  readonly report: string;
  readonly ticker: string;
  readonly childrenIds: string[];
}

export interface MissionEdge {
  readonly sourceId: string;
  readonly targetId: string;
  readonly status: MissionNodeStatus;
  readonly hasReport: boolean;
}

export interface MissionWave {
  readonly waveIndex: number;
  readonly label: string;
  readonly nodes: MissionNode[];
  completedCount: number;
  runningCount: number;
  waitingCount: number;
  failedCount: number;
}

export interface PlannedWave {
  readonly wave?: number;
  readonly title?: string;
  readonly tasks?: ReadonlyArray<unknown>;
}

export interface MissionBoardPlan {
  readonly currentWave?: number;
  readonly maxWaves?: number;
  readonly summary?: string;
  readonly pendingWaves?: ReadonlyArray<PlannedWave>;
}

export interface MissionGraph {
  readonly rootNode: MissionNode;
  readonly nodesById: Map<string, MissionNode>;
  readonly allChildren: MissionNode[];
  readonly edges: MissionEdge[];
  readonly waves: MissionWave[];
  readonly plannedWaves: ReadonlyArray<PlannedWave>;
  readonly boardPlan: MissionBoardPlan | null;
  readonly stats: {
    readonly totalChildren: number;
    readonly completedCount: number;
    readonly runningCount: number;
    readonly waitingCount: number;
    readonly failedCount: number;
    readonly stoppedCount: number;
    readonly waveCount: number;
    readonly plannedTaskCount: number;
  };
}

export function parseIsoMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "object" && value !== null && "epochMillis" in value) {
    const epoch = (value as { epochMillis?: unknown }).epochMillis;
    if (typeof epoch === "number" && Number.isFinite(epoch)) return epoch;
  }
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${String(mins).padStart(2, "0")}m${String(secs).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h${String(remMins).padStart(2, "0")}m`;
}

export function normalizeNodeStatus(
  rawStatus: string | null | undefined,
  pendingRequestKind: string | null = null,
): MissionNodeStatus {
  if (pendingRequestKind === "approval") return "waiting_approval";
  if (pendingRequestKind === "user_input" || pendingRequestKind === "user_only_input") {
    return "waiting_input";
  }
  switch (rawStatus) {
    case "preparing":
    case "starting":
    case "running":
    case "in_progress":
      return "running";
    case "queued":
    case "pending":
      return "queued";
    case "waiting":
    case "blocked":
      return "waiting_input";
    case "completed":
    case "resolved_native":
    case "resolved_portable":
    case "consumed":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
    case "superseded":
      return "stopped";
    default:
      return "idle";
  }
}

export function isNodeActive(status: MissionNodeStatus): boolean {
  return (
    status === "running" ||
    status === "queued" ||
    status === "waiting_approval" ||
    status === "waiting_input"
  );
}

export function statusLabelZh(status: MissionNodeStatus, isCoordinator = false): string {
  switch (status) {
    case "running":
      return isCoordinator ? "调度决策中" : "执行中";
    case "queued":
      return "排队中";
    case "waiting_approval":
      return "待审批拍板";
    case "waiting_input":
      return "汇报待决策";
    case "completed":
      return isCoordinator ? "本轮已派发/就绪" : "已汇报完成";
    case "failed":
      return "执行失败";
    case "stopped":
      return "已中止";
    default:
      return isCoordinator ? "监听汇报中" : "空闲待命";
  }
}

export function formatRoleZh(role: string | null | undefined, kind = "subagent"): string {
  if (kind === "coordinator") return "主会话 · 总控架构";
  if (kind === "fork") return "分支会话 · Fork";
  switch (String(role ?? "").toLowerCase()) {
    case "implementation":
      return "代码实现";
    case "research":
      return "调研盘点";
    case "test":
      return "测试验证";
    case "review":
      return "代码审查";
    case "design":
      return "方案设计";
    default:
      return "子会话任务";
  }
}

export function formatModelBadge(
  modelSelection: MissionShellLike["modelSelection"],
  driver?: string | null,
): string {
  const raw =
    (typeof modelSelection === "string"
      ? modelSelection
      : (modelSelection?.model ?? modelSelection?.modelId)) ||
    driver ||
    "";
  if (!raw) return "默认模型";
  const cleaned = String(raw).split("/").pop() ?? String(raw);
  if (cleaned.length <= 20) return cleaned;
  return `${cleaned.slice(0, 18)}…`;
}

export function extractMissionBoardPlan(projection: MissionProjectionLike | null): MissionBoardPlan | null {
  if (!projection || !Array.isArray(projection.messages)) return null;
  const pattern = /<!--\s*T3_MISSION_BOARD\s*([\s\S]*?)-->/g;
  let latest: MissionBoardPlan | null = null;
  for (const msg of projection.messages) {
    if (msg?.role !== "assistant" || typeof msg.text !== "string") continue;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(msg.text)) !== null) {
      try {
        const parsed = JSON.parse((match[1] ?? "").trim()) as unknown;
        if (parsed && typeof parsed === "object") latest = parsed as MissionBoardPlan;
      } catch {
        // Ignore malformed intermediate JSON blocks during streaming.
      }
    }
  }
  return latest;
}

export function extractLatestCheckpointTurnCount(projection: MissionProjectionLike | null): number | null {
  if (!projection || typeof projection !== "object") return null;
  const runs = Array.isArray(projection.runs) ? projection.runs : [];
  const completedRunIds = new Set(
    runs.filter((r) => r?.status === "completed" && r?.id).map((r) => r.id as string),
  );
  const checkpoints = Array.isArray(projection.checkpoints) ? projection.checkpoints : [];
  let maxTurn = 0;
  for (const cp of checkpoints) {
    if (!cp || cp.status !== "ready") continue;
    const ord = cp.appRunOrdinal ?? cp.checkpointTurnCount ?? null;
    if (typeof ord !== "number" || !Number.isFinite(ord) || ord <= 0) continue;
    if (completedRunIds.size > 0 && cp.runId && !completedRunIds.has(cp.runId)) continue;
    if (ord > maxTurn) maxTurn = ord;
  }
  if (maxTurn > 0) return maxTurn;

  const summaries = Array.isArray(projection.turnDiffSummaries) ? projection.turnDiffSummaries : [];
  for (const s of summaries) {
    const ord = s?.checkpointTurnCount;
    if (typeof ord === "number" && Number.isFinite(ord) && ord > maxTurn) {
      maxTurn = ord;
    }
  }
  return maxTurn > 0 ? maxTurn : null;
}

export function extractInlineFileChangeDiff(projection: MissionProjectionLike | null): string {
  if (!projection || typeof projection !== "object") return "";
  const chunks: string[] = [];
  const items = projection.visibleTurnItems ?? projection.turnItems ?? [];
  for (const entry of items) {
    const item = ((entry as { item?: unknown } | null)?.item ?? entry) as Record<string, unknown> | null;
    if (!item || (item.type !== "file_change" && item.type !== "file_edit" && item.type !== "patch")) {
      continue;
    }
    if (typeof item.diffStr === "string" && item.diffStr.trim()) {
      chunks.push(item.diffStr.trim());
    } else if (Array.isArray(item.changes) && item.changes.length > 0) {
      for (const ch of item.changes as ReadonlyArray<{ diff?: unknown; kind?: unknown; path?: unknown }>) {
        if (typeof ch?.diff === "string" && ch.diff.trim()) {
          chunks.push(ch.diff.trim());
        } else if (typeof ch?.path === "string" && ch.path) {
          chunks.push(`${String(ch.kind ?? "modified")}: ${ch.path}`);
        }
      }
    }
  }
  if (chunks.length > 0) return chunks.join("\n\n");

  const checkpoints = Array.isArray(projection.checkpoints) ? projection.checkpoints : [];
  const latestReady = [...checkpoints]
    .reverse()
    .find((c) => c?.status === "ready" && Array.isArray(c.files) && c.files.length > 0);
  if (latestReady?.files) {
    return latestReady.files
      .map((f: NonNullable<NonNullable<MissionProjectionLike["checkpoints"]>[number]["files"]>[number]) => {
        const p = f.path ?? f.newPath ?? f.filePath ?? "";
        const add = typeof f.additions === "number" ? `+${f.additions}` : "";
        const del = typeof f.deletions === "number" ? `-${f.deletions}` : "";
        return `${p}${add || del ? ` (${[add, del].filter(Boolean).join(" / ")})` : ""}`.trim();
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export function formatReviewDiffPreview(preview: unknown): string {
  const sources = (preview as { sources?: ReadonlyArray<Record<string, unknown>> } | null)?.sources;
  if (!Array.isArray(sources) || sources.length === 0) return "";
  const sections: string[] = [];
  for (const src of sources) {
    if (!src) continue;
    const files = Array.isArray(src.files)
      ? (src.files as ReadonlyArray<{ path?: string; newPath?: string; additions?: number; deletions?: number }>)
      : [];
    const diff = typeof src.diff === "string" ? src.diff.trim() : "";
    if (!diff && files.length === 0) continue;
    const title = typeof src.title === "string" ? src.title : typeof src.kind === "string" ? src.kind : "";
    const header = title ? `# ${title}` : "";
    if (diff) {
      sections.push(header ? `${header}\n${diff}` : diff);
    } else {
      const fileLines = files
        .map((f) => {
          const p = f.path ?? f.newPath ?? "";
          const add = typeof f.additions === "number" ? `+${f.additions}` : "";
          const del = typeof f.deletions === "number" ? `-${f.deletions}` : "";
          return `${p}${add || del ? ` (${[add, del].filter(Boolean).join(" / ")})` : ""}`.trim();
        })
        .filter(Boolean)
        .join("\n");
      if (fileLines) sections.push(header ? `${header}\n${fileLines}` : fileLines);
    }
  }
  return sections.join("\n\n").trim();
}

function summarizeTurnItem(entry: unknown): string | null {
  const item = ((entry as { item?: unknown } | null)?.item ?? entry) as Record<string, unknown> | null;
  if (!item || typeof item !== "object") return null;
  const type = String(item.type ?? item.kind ?? "");
  if (type === "command" || type === "command_execution" || type === "bash") {
    const input = item.input;
    const rawCmd =
      (typeof input === "string"
        ? input
        : typeof (input as { command?: unknown } | null)?.command === "string"
          ? (input as { command: string }).command
          : undefined) ??
      item.command ??
      item.commandLine ??
      item.title ??
      "";
    const cmd = String(rawCmd).trim().replace(/\s+/g, " ");
    return cmd ? `> ${cmd}` : "> 正在执行终端命令";
  }
  if (type === "file_change" || type === "file_edit" || type === "patch") {
    const changes = Array.isArray(item.changes) ? (item.changes as ReadonlyArray<{ path?: unknown }>) : [];
    const files = Array.isArray(item.files) ? (item.files as ReadonlyArray<{ path?: unknown }>) : [];
    const path = item.filePath ?? item.path ?? changes[0]?.path ?? files[0]?.path ?? "";
    return path ? `编辑 ${String(path).split(/[/\\]/).pop()}` : "正在修改代码文件";
  }
  if (type === "tool_call" || type === "mcp_tool_call" || type === "dynamic_tool_call") {
    const name = item.toolName ?? item.name ?? item.title ?? "工具";
    return `调用 ${String(name)}`;
  }
  if (type === "subagent" || type === "collab_agent_tool_call") {
    return `派发子任务: ${String(item.title ?? item.subagentId ?? "子代理")}`;
  }
  if (typeof item.title === "string" && item.title.trim()) {
    return item.title.trim();
  }
  return null;
}

function extractThreadTextDetails(
  projection: MissionProjectionLike | null,
  fallbackSubagent: MissionSubagentLike | null = null,
) {
  const messages = Array.isArray(projection?.messages) ? projection.messages : [];
  const items = projection?.visibleTurnItems ?? projection?.turnItems ?? [];
  const userMessages = messages.filter(
    (m) => m?.role === "user" && typeof m.text === "string" && m.text.trim(),
  );
  const assistantMessages = messages.filter(
    (m) => m?.role === "assistant" && typeof m.text === "string" && m.text.trim(),
  );
  const unwrappedItems = items.map(
    (e) => ((e as { item?: unknown } | null)?.item ?? e) as Record<string, unknown> | null,
  );
  const firstUserTurnItem = unwrappedItems.find(
    (it) => it?.type === "user_message" && typeof it.text === "string" && it.text.trim(),
  );
  const lastAssistantTurnItem = [...unwrappedItems]
    .reverse()
    .find((it) => it?.type === "assistant_message" && typeof it.text === "string" && it.text.trim());

  const rawBrief =
    fallbackSubagent?.prompt ??
    fallbackSubagent?.task ??
    fallbackSubagent?.description ??
    userMessages[0]?.text ??
    (typeof firstUserTurnItem?.text === "string" ? firstUserTurnItem.text : "") ??
    "";
  const brief = cleanDisplayPrompt(rawBrief);

  const rawReport =
    fallbackSubagent?.summary ??
    fallbackSubagent?.result ??
    assistantMessages[assistantMessages.length - 1]?.text ??
    (typeof lastAssistantTurnItem?.text === "string" ? lastAssistantTurnItem.text : "") ??
    "";
  const report = cleanDisplayReport(rawReport);

  let ticker: string | null = null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const summary = summarizeTurnItem(items[i]);
    if (summary) {
      ticker = summary;
      break;
    }
  }
  if (!ticker && report) {
    const firstLine = report
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*|^[-*]\s*/, "").trim())
      .find(Boolean);
    if (firstLine) ticker = firstLine;
  }

  return {
    brief: brief || "等待读取任务指令…",
    report: report || "",
    ticker: ticker || "",
    messageCount: messages.length,
  };
}

export function cleanDisplayPrompt(text: string | null | undefined): string {
  if (typeof text !== "string" || !text.trim()) return "";
  const markerIdx = text.indexOf("[T3_AUTO_COORDINATOR_PROTOCOL]");
  if (markerIdx > 0) {
    return text.slice(0, markerIdx).replace(/^#*\s*大任务目标[:：]?\s*/i, "").trim();
  }
  return text.trim();
}

export function cleanDisplayReport(text: string | null | undefined): string {
  if (typeof text !== "string" || !text.trim()) return "";
  return text.replace(/<!--\s*T3_MISSION_BOARD[\s\S]*?-->/g, "").trim();
}

function resolveRootIdForShell(
  shell: MissionShellLike | null | undefined,
  shellsById: ReadonlyMap<string, MissionShellLike>,
): string | null {
  if (!shell) return null;
  if (shell.lineage?.rootThreadId) return shell.lineage.rootThreadId;
  let current: MissionShellLike | undefined = shell;
  const visited = new Set<string>();
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    const parentId =
      current.lineage?.parentThreadId ?? current.delegatedFrom?.threadId ?? null;
    if (!parentId || !shellsById.has(parentId)) return current.id;
    current = shellsById.get(parentId);
  }
  return shell.id;
}

export function discoverMissionSummaries(
  allShells: ReadonlyArray<MissionShellLike> | null | undefined,
  extraFamilyThreads: ReadonlyArray<MissionShellLike> = [],
): MissionSummary[] {
  const combined: MissionShellLike[] = [];
  const seen = new Set<string>();
  for (const shell of [...(allShells ?? []), ...extraFamilyThreads]) {
    if (!shell?.id) continue;
    const key = `${shell.environmentId ?? "local"}:${shell.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(shell);
  }

  const byEnvAndId = new Map(
    combined.map((s) => [`${s.environmentId ?? "local"}:${s.id}`, s] as const),
  );
  const byIdOnly = new Map(combined.map((s) => [s.id, s] as const));

  const groups = new Map<
    string,
    {
      key: string;
      environmentId: string | null | undefined;
      rootThreadId: string;
      rootShell: MissionShellLike | null;
      children: MissionShellLike[];
    }
  >();

  for (const shell of combined) {
    const env = shell.environmentId ?? "local";
    const rootId = resolveRootIdForShell(shell, byIdOnly) ?? shell.id;
    const groupKey = `${env}:${rootId}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        environmentId: shell.environmentId,
        rootThreadId: rootId,
        rootShell: null,
        children: [],
      };
      groups.set(groupKey, group);
    }
    if (shell.id === rootId) {
      group.rootShell = shell;
    } else {
      group.children.push(shell);
    }
  }

  const summaries: MissionSummary[] = [];
  for (const group of groups.values()) {
    const root =
      group.rootShell ??
      byEnvAndId.get(`${group.environmentId ?? "local"}:${group.rootThreadId}`) ??
      null;
    if (!root && group.children.length === 0) continue;
    if (root?.archivedAt != null && group.children.length === 0) continue;

    const title = root?.title?.trim() || "未命名主会话";
    const isTaggedMission =
      title.startsWith("[编排]") ||
      title.startsWith("[Mission]") ||
      title.includes("大任务");
    const hasChildren = group.children.length > 0;

    let runningChildren = 0;
    let waitingChildren = 0;
    let latestMs = parseIsoMs(root?.updatedAt ?? root?.createdAt) ?? 0;

    for (const child of group.children) {
      const pendingKind = child.pendingRuntimeRequest?.kind ?? null;
      const st = normalizeNodeStatus(
        child.activityRunStatus ?? child.status,
        pendingKind && pendingKind !== "auth_refresh" ? pendingKind : null,
      );
      if (st === "running" || st === "queued") runningChildren += 1;
      if (st === "waiting_approval" || st === "waiting_input") waitingChildren += 1;
      const tMs = parseIsoMs(child.updatedAt ?? child.createdAt) ?? 0;
      if (tMs > latestMs) latestMs = tMs;
    }

    const rootPending = root?.pendingRuntimeRequest?.kind ?? null;
    const rootStatus = normalizeNodeStatus(
      root?.activityRunStatus ?? root?.status,
      rootPending && rootPending !== "auth_refresh" ? rootPending : null,
    );

    summaries.push({
      key: group.key,
      environmentId: group.environmentId,
      rootThreadId: group.rootThreadId,
      projectId: root?.projectId ?? group.children[0]?.projectId ?? null,
      title,
      isMission: hasChildren || isTaggedMission,
      childCount: group.children.length,
      runningChildren,
      waitingChildren,
      rootStatus,
      updatedAtMs: latestMs,
    });
  }

  summaries.sort((a, b) => {
    const aActive = a.runningChildren + a.waitingChildren + (isNodeActive(a.rootStatus) ? 1 : 0);
    const bActive = b.runningChildren + b.waitingChildren + (isNodeActive(b.rootStatus) ? 1 : 0);
    if (a.isMission !== b.isMission) return a.isMission ? -1 : 1;
    if ((aActive > 0) !== (bActive > 0)) return aActive > 0 ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  return summaries;
}

export function buildMissionGraph({
  rootThreadId,
  environmentId,
  familyThreads = [],
  projectionsById = new Map<string, MissionProjectionLike>(),
  titlesById = {},
  nowMs = Date.now(),
}: {
  readonly rootThreadId: string;
  readonly environmentId: string | null | undefined;
  readonly familyThreads?: ReadonlyArray<MissionShellLike>;
  readonly projectionsById?: ReadonlyMap<string, MissionProjectionLike>;
  readonly titlesById?: Readonly<Record<string, string>>;
  readonly nowMs?: number;
}): MissionGraph {
  const shellsById = new Map<string, MissionShellLike>();
  for (const s of familyThreads) {
    if (s?.id) shellsById.set(s.id, s);
  }

  const rootProj = projectionsById.get(rootThreadId) ?? null;
  const rootShell = shellsById.get(rootThreadId) ?? rootProj?.thread ?? null;

  const rootRuns = Array.isArray(rootProj?.runs) ? [...rootProj.runs] : [];
  rootRuns.sort(
    (a, b) =>
      (parseIsoMs(a.createdAt ?? a.startedAt) ?? 0) -
      (parseIsoMs(b.createdAt ?? b.startedAt) ?? 0),
  );
  const runOrderMap = new Map<string, number>();
  rootRuns.forEach((r, idx) => {
    const runKey = r?.id ?? r?.runId;
    if (runKey) runOrderMap.set(runKey, idx);
  });

  const subagentByChildThreadId = new Map<string, MissionSubagentLike>();
  const inlineSubagents: MissionSubagentLike[] = [];

  const allProjs = new Map(projectionsById);
  if (rootProj && !allProjs.has(rootThreadId)) allProjs.set(rootThreadId, rootProj);

  for (const [ownerThreadId, proj] of allProjs.entries()) {
    if (!Array.isArray(proj?.subagents)) continue;
    for (const sub of proj.subagents) {
      if (!sub) continue;
      if (sub.childThreadId) {
        subagentByChildThreadId.set(sub.childThreadId, {
          ...sub,
          parentThreadId: ownerThreadId,
        });
      } else {
        inlineSubagents.push({
          ...sub,
          parentThreadId: ownerThreadId,
        });
      }
    }
  }

  const nodesById = new Map<string, MissionNode>();

  const rootPendingKind = rootShell?.pendingRuntimeRequest?.kind ?? null;
  const latestRootRun = rootRuns[rootRuns.length - 1] ?? rootShell?.latestRun ?? null;
  const rootRawStatus =
    rootShell?.activityRunStatus ??
    rootShell?.status ??
    latestRootRun?.status ??
    "idle";
  const rootStatus = normalizeNodeStatus(
    rootRawStatus,
    rootPendingKind && rootPendingKind !== "auth_refresh" ? rootPendingKind : null,
  );
  const rootDetails = extractThreadTextDetails(rootProj, null);
  const rootCreatedMs = parseIsoMs(rootShell?.createdAt ?? rootProj?.thread?.createdAt);
  const rootEndMs = isNodeActive(rootStatus)
    ? nowMs
    : (parseIsoMs(latestRootRun?.completedAt ?? rootShell?.updatedAt) ?? nowMs);

  const rootNode: MissionNode = {
    id: rootThreadId,
    threadId: rootThreadId,
    environmentId: rootShell?.environmentId ?? environmentId,
    parentThreadId: null,
    kind: "coordinator",
    role: "coordinator",
    roleLabel: formatRoleZh("coordinator", "coordinator"),
    title:
      rootShell?.title?.trim() ||
      rootProj?.thread?.title?.trim() ||
      titlesById[rootThreadId] ||
      "主会话 (Coordinator)",
    status: rootStatus,
    statusLabel: statusLabelZh(rootStatus, true),
    modelLabel: formatModelBadge(
      rootShell?.modelSelection ?? rootProj?.thread?.modelSelection,
      rootShell?.driver,
    ),
    branch: rootShell?.branch ?? rootProj?.thread?.branch ?? null,
    worktreePath: rootShell?.worktreePath ?? rootProj?.thread?.worktreePath ?? null,
    createdAtMs: rootCreatedMs,
    elapsedMs: rootCreatedMs ? Math.max(0, rootEndMs - rootCreatedMs) : null,
    parentRunId: null,
    waveIndex: 0,
    depth: 0,
    brief: rootDetails.brief,
    report: rootDetails.report,
    ticker: rootDetails.ticker,
    childrenIds: [],
  };
  nodesById.set(rootThreadId, rootNode);

  const candidateThreadIds = new Set<string>();
  for (const s of familyThreads) {
    if (s?.id && s.id !== rootThreadId) candidateThreadIds.add(s.id);
  }
  for (const childId of subagentByChildThreadId.keys()) {
    if (childId && childId !== rootThreadId) candidateThreadIds.add(childId);
  }

  for (const childId of candidateThreadIds) {
    const shell = shellsById.get(childId) ?? null;
    const sub = subagentByChildThreadId.get(childId) ?? null;
    const childProj = allProjs.get(childId) ?? null;

    const parentId =
      sub?.parentThreadId ??
      (shell?.forkedFrom?.type === "run"
        ? shell.forkedFrom.threadId
        : shell?.lineage?.parentThreadId) ??
      shell?.delegatedFrom?.threadId ??
      rootThreadId;

    const kind =
      shell?.lineage?.relationshipToParent === "fork" && !sub ? "fork" : "subagent";
    const pendingKind = shell?.pendingRuntimeRequest?.kind ?? null;
    const childRuns = Array.isArray(childProj?.runs) ? childProj.runs : [];
    const latestChildRun = childRuns[childRuns.length - 1] ?? shell?.latestRun ?? null;

    const rawStatus =
      shell?.activityRunStatus ??
      (shell?.latestRunId != null && !ACTIVE_RUN_STATUSES.has(sub?.status ?? "")
        ? shell?.status
        : (sub?.status ?? shell?.status ?? latestChildRun?.status));
    const status = normalizeNodeStatus(
      rawStatus,
      pendingKind && pendingKind !== "auth_refresh" ? pendingKind : null,
    );

    const details = extractThreadTextDetails(childProj, sub);
    const startedMs =
      parseIsoMs(
        sub?.startedAt ?? sub?.createdAt ?? shell?.createdAt ?? childProj?.thread?.createdAt,
      ) ?? null;
    const completedMs = isNodeActive(status)
      ? nowMs
      : (parseIsoMs(sub?.completedAt ?? latestChildRun?.completedAt ?? shell?.updatedAt) ??
        startedMs);

    const roleRaw = sub?.role ?? (kind === "fork" ? "fork" : "subagent");
    nodesById.set(childId, {
      id: childId,
      threadId: childId,
      environmentId: sub?.remoteChild?.environmentId ?? shell?.environmentId ?? environmentId,
      parentThreadId: parentId,
      kind,
      role: roleRaw,
      roleLabel: formatRoleZh(roleRaw, kind),
      title:
        shell?.title?.trim() ||
        sub?.title?.trim() ||
        childProj?.thread?.title?.trim() ||
        titlesById[childId] ||
        "子会话任务",
      status,
      statusLabel: statusLabelZh(status, false),
      modelLabel: formatModelBadge(
        shell?.modelSelection ?? sub?.modelSelection ?? childProj?.thread?.modelSelection,
        sub?.driver ?? shell?.driver,
      ),
      branch: shell?.branch ?? childProj?.thread?.branch ?? null,
      worktreePath: shell?.worktreePath ?? childProj?.thread?.worktreePath ?? null,
      createdAtMs: startedMs,
      elapsedMs:
        startedMs !== null && completedMs !== null ? Math.max(0, completedMs - startedMs) : null,
      parentRunId: sub?.runId ?? null,
      waveIndex: 1,
      depth: 1,
      brief: details.brief,
      report: details.report,
      ticker:
        details.ticker ||
        (status === "running" ? "正在执行子任务…" : statusLabelZh(status, false)),
      childrenIds: [],
    });
  }

  for (const sub of inlineSubagents) {
    const inlineId = `inline:${sub.id ?? sub.subagentId ?? Math.random().toString(36).slice(2)}`;
    const status = normalizeNodeStatus(sub.status, null);
    const details = extractThreadTextDetails(null, sub);
    const startedMs = parseIsoMs(sub.startedAt ?? sub.createdAt);
    const completedMs = isNodeActive(status)
      ? nowMs
      : (parseIsoMs(sub.completedAt ?? sub.updatedAt) ?? startedMs);

    nodesById.set(inlineId, {
      id: inlineId,
      threadId: sub.remoteChild?.threadId ?? null,
      environmentId: sub.remoteChild?.environmentId ?? environmentId,
      parentThreadId: sub.parentThreadId ?? rootThreadId,
      kind: "subagent",
      role: sub.role ?? "subagent",
      roleLabel: formatRoleZh(sub.role, "subagent"),
      title: sub.title?.trim() || sub.remoteChild?.title?.trim() || "内置子代理任务",
      status,
      statusLabel: statusLabelZh(status, false),
      modelLabel: formatModelBadge(sub.modelSelection, sub.driver),
      branch: null,
      worktreePath: null,
      createdAtMs: startedMs,
      elapsedMs:
        startedMs !== null && completedMs !== null ? Math.max(0, completedMs - startedMs) : null,
      parentRunId: sub.runId ?? null,
      waveIndex: 1,
      depth: 1,
      brief: details.brief,
      report: details.report,
      ticker: details.ticker || statusLabelZh(status, false),
      childrenIds: [],
    });
  }

  const edges: MissionEdge[] = [];
  for (const node of nodesById.values()) {
    if (node.id === rootThreadId) continue;
    const effectiveParentId =
      node.parentThreadId && nodesById.has(node.parentThreadId)
        ? node.parentThreadId
        : rootThreadId;
    node.parentThreadId = effectiveParentId;
    nodesById.get(effectiveParentId)?.childrenIds.push(node.id);
    edges.push({
      sourceId: effectiveParentId,
      targetId: node.id,
      status: node.status,
      hasReport:
        Boolean(node.report) || node.status === "completed" || node.status === "waiting_input",
    });
  }

  const queue: MissionNode[] = [rootNode];
  const visited = new Set<string>([rootThreadId]);
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr) break;
    curr.childrenIds.sort((aId, bId) => {
      const a = nodesById.get(aId);
      const b = nodesById.get(bId);
      const aTime = a?.createdAtMs ?? Number.MAX_SAFE_INTEGER;
      const bTime = b?.createdAtMs ?? Number.MAX_SAFE_INTEGER;
      return aTime !== bTime ? aTime - bTime : aId.localeCompare(bId);
    });
    for (const cId of curr.childrenIds) {
      if (visited.has(cId)) continue;
      visited.add(cId);
      const child = nodesById.get(cId);
      if (child) {
        child.depth = curr.depth + 1;
        queue.push(child);
      }
    }
  }

  const directChildren = rootNode.childrenIds
    .map((id) => nodesById.get(id))
    .filter((n): n is MissionNode => n !== undefined);
  assignWavesToChildren(directChildren, runOrderMap);

  const propagateQueue: MissionNode[] = [...directChildren];
  while (propagateQueue.length > 0) {
    const item = propagateQueue.shift();
    if (!item) break;
    for (const grandId of item.childrenIds) {
      const grand = nodesById.get(grandId);
      if (grand) {
        grand.waveIndex = item.waveIndex;
        propagateQueue.push(grand);
      }
    }
  }

  const wavesMap = new Map<number, MissionWave>();
  for (const node of nodesById.values()) {
    if (node.id === rootThreadId) continue;
    let w = wavesMap.get(node.waveIndex);
    if (!w) {
      w = {
        waveIndex: node.waveIndex,
        label: `第 ${node.waveIndex} 波次 (Wave ${node.waveIndex})`,
        nodes: [],
        completedCount: 0,
        runningCount: 0,
        waitingCount: 0,
        failedCount: 0,
      };
      wavesMap.set(node.waveIndex, w);
    }
    w.nodes.push(node);
    if (node.status === "completed") w.completedCount += 1;
    else if (node.status === "running" || node.status === "queued") w.runningCount += 1;
    else if (node.status === "waiting_approval" || node.status === "waiting_input") {
      w.waitingCount += 1;
    } else if (node.status === "failed") w.failedCount += 1;
  }
  const waves = [...wavesMap.values()].sort((a, b) => a.waveIndex - b.waveIndex);

  const boardPlan = extractMissionBoardPlan(rootProj);
  const plannedWaves = Array.isArray(boardPlan?.pendingWaves) ? boardPlan.pendingWaves : [];

  const allChildren = [...nodesById.values()].filter((n) => n.id !== rootThreadId);
  const stats = {
    totalChildren: allChildren.length,
    completedCount: allChildren.filter((n) => n.status === "completed").length,
    runningCount: allChildren.filter((n) => n.status === "running" || n.status === "queued").length,
    waitingCount: allChildren.filter(
      (n) => n.status === "waiting_approval" || n.status === "waiting_input",
    ).length,
    failedCount: allChildren.filter((n) => n.status === "failed").length,
    stoppedCount: allChildren.filter((n) => n.status === "stopped").length,
    waveCount: waves.length,
    plannedTaskCount: plannedWaves.reduce(
      (acc, pw) => acc + (Array.isArray(pw.tasks) ? pw.tasks.length : 0),
      0,
    ),
  };

  return {
    rootNode,
    nodesById,
    allChildren,
    edges,
    waves,
    plannedWaves,
    boardPlan,
    stats,
  };
}

function assignWavesToChildren(
  directChildren: ReadonlyArray<MissionNode>,
  runOrderMap: ReadonlyMap<string, number>,
): void {
  if (directChildren.length === 0) return;
  let currentWave = 0;
  let prevGroupKey: string | null = null;
  let prevCreatedMs: number | null = null;

  for (const child of directChildren) {
    let groupKey: string | null = null;
    if (child.parentRunId) {
      const order = runOrderMap.get(child.parentRunId);
      groupKey = order !== undefined ? `run-idx:${order}` : `run:${child.parentRunId}`;
    }

    if (groupKey !== null) {
      if (groupKey !== prevGroupKey) {
        currentWave += 1;
        prevGroupKey = groupKey;
      }
    } else if (
      prevCreatedMs === null ||
      prevGroupKey !== null ||
      (child.createdAtMs !== null && child.createdAtMs - prevCreatedMs > WAVE_TIME_GAP_MS)
    ) {
      currentWave += 1;
      prevGroupKey = null;
    }

    child.waveIndex = Math.max(1, currentWave);
    if (child.createdAtMs !== null) prevCreatedMs = child.createdAtMs;
  }
}

export function buildCoordinatorPrompt({
  goal,
  maxWaves = 5,
  useWorktrees = true,
  enableWatchdog = true,
  watchdogMinutes = 10,
  verificationCommand = "",
}: {
  readonly goal: string;
  readonly maxWaves?: number;
  readonly useWorktrees?: boolean;
  readonly enableWatchdog?: boolean;
  readonly watchdogMinutes?: number;
  readonly verificationCommand?: string;
}): string {
  const cleanGoal = String(goal ?? "").trim();
  const isolationRule = useWorktrees
    ? '编码或改文件的子会话统一传入 `isolation: "worktree"`，保证各子会话在独立 Git Worktree 分支并行推进、互不踩代码；只读调研/审查可用 `isolation: "shared"`。'
    : '只读调研可用共享目录；若多个子会话会修改重叠文件，请使用 `isolation: "worktree"` 隔离。';
  const verifyLine = verificationCommand.trim()
    ? `- 集成验收命令：每波合并或收尾前执行 \`${verificationCommand.trim()}\` 验证通过后再解锁下一波。`
    : "- 集成验收：每波收到子会话汇报后，检查改动冲突并运行项目现有的类型检查或单元测试，确认健康后再推进下一波。";
  const watchdogBlock = enableWatchdog
    ? `4. **自动巡检看门狗（可选兜底）**：首轮并发派发后，可调用一次 \`schedule_task\`（\`bindToCurrentThread: true\`, \`schedule: { type: "interval", everyMs: ${Math.max(1, Number(watchdogMinutes) || 10) * 60_000} }\`）用于异常卡死巡检；**一旦全部任务闭环完成，务必调用 \`delete_scheduled_task\` 清理该定时任务**。`
    : "4. **事件驱动唤醒**：依赖 `delegate_task` 完成或阻塞时的自动唤醒推进循环，无需额外创建定时任务。";

  return `# 大任务目标
${cleanGoal}

[T3_AUTO_COORDINATOR_PROTOCOL]
你将作为本次大任务的 **主会话总控架构师（Coordinator）**，采用「拆解波次 → 并发派发子会话 → 接收汇报验收 → 循环推进下一波」的全自动编排模式，直到目标全部高质量交付：

1. **职责边界（保持主上下文干净）**：
   - 你负责全局架构设计、将大任务拆解为无冲突的波次（Wave 1, Wave 2, ... 最多不超过 ${maxWaves} 波）、派发 \`delegate_task\`、审阅子会话汇报、执行分支合并与集成验收。
   - 具体模块阅读、编码实现、测试编写全部通过 \`delegate_task(mode: "async")\` 并发交给多个子会话并行完成，不要在主会话里亲自修改大量业务文件。
   - 首次调用 \`delegate_task\` 前按规范先调用一次 \`orchestrator_capabilities\`。

2. **并行派发与汇报契约**：
   - ${isolationRule}
   - 每个子任务的颗粒度控制在 10～25 分钟可独立闭环的里程碑，在 \`task\` 指令末尾明确要求子会话结束时按以下结构汇报：
     \`【完成摘要】 / 【改动文件与分支】 / 【验证结果】 / 【风险或需主会话拍板项】\`。
   - 同一波次内互不依赖的多个子任务请在同一轮并发调用多个 \`delegate_task(mode: "async")\`，派发完后结束你当前轮次，等待子会话自动唤醒汇报。

3. **闭环推进与熔断规则**：
   ${verifyLine}
   - 每次被子会话汇报唤醒后：评估进度 → 若同波次还有未完子会话则简要记录并继续等待；若当前波次已收齐，则合并验收并**立即自动派发下一波次子会话**。
   - 单个子任务失败重试不超过 2 次；若超过 ${maxWaves} 波仍未收敛或遇到重大产品歧义，暂停派发并向我清晰列出待拍板选项。
   ${watchdogBlock}

5. **编排大盘状态同步（每次派发或汇总时在回复末尾附带最新 JSON 注释块，供编排指挥台渲染后续预备队列）**：
\`\`\`markdown
<!-- T3_MISSION_BOARD
{"currentWave":1,"maxWaves":${maxWaves},"summary":"当前波次目标简述","pendingWaves":[{"wave":2,"title":"下一阶段名称","tasks":["待解锁子任务A","待解锁子任务B"]}]}
-->
\`\`\`

请立即开始拆解目标并派发第 1 波次子会话。`;
}

export function buildProgressPingPrompt(): string {
  return "【编排指挥台调度指令】请立即盘点当前所有子会话的汇报与分支改动，汇总阶段进度；若当前波次已完成，请验收合并并自动派发下一波次子会话，并更新末尾的 T3_MISSION_BOARD 进度块。";
}

export function buildPauseLoopPrompt(): string {
  return "【编排指挥台暂停指令】请在本波次正在执行的子会话全部汇报完成后暂停自动派发下一波次，整理当前阶段成果与待决问题，等待我的进一步确认。";
}
