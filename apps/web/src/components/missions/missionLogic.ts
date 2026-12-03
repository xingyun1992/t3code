/**
 * Pure data transformation, wave clustering, Diff extraction, readable summary
 * formatting, and Coordinator prompt generation for T3 Code Mission Control.
 */

export const MISSION_MARKER = "T3_MISSION_BOARD";
const WAVE_TIME_GAP_MS = 5 * 60_000;
const MCP_BATCH_TIME_GAP_MS = 15 * 60_000;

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
  readonly latestRunRequestedAt?: unknown;
  readonly latestRunStartedAt?: unknown;
  readonly latestRunCompletedAt?: unknown;
  readonly settledAt?: unknown;
  readonly latestRun?: { readonly status?: string | null; readonly completedAt?: unknown } | null;
  readonly pendingRuntimeRequest?: { readonly kind?: string | null } | null;
  readonly modelSelection?: string | { readonly model?: string | null; readonly modelId?: string | null } | null;
  readonly driver?: string | null;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly createdAt?: unknown;
  readonly updatedAt?: unknown;
  readonly archivedAt?: unknown;
  readonly lineage?: {
    readonly rootThreadId?: string | null;
    readonly parentThreadId?: string | null;
    readonly relationshipToParent?: string | null;
  } | null;
  readonly delegatedFrom?: { readonly threadId?: string | null } | null;
  readonly forkedFrom?: {
    readonly type?: string | null;
    readonly threadId?: string | null;
    readonly nodeId?: string | null;
  } | null;
}

export interface MissionProjectLike {
  readonly id: string;
  readonly title?: string | null;
  readonly workspaceRoot?: string | null;
}

export interface MissionProjectionLike {
  readonly thread?: MissionShellLike | null;
  readonly runs?: ReadonlyArray<{
    readonly id?: string | null;
    readonly runId?: string | null;
    readonly ordinal?: number | null;
    readonly status?: string | null;
    readonly requestedAt?: unknown;
    readonly createdAt?: unknown;
    readonly startedAt?: unknown;
    readonly completedAt?: unknown;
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
  readonly startedAt?: unknown;
  readonly createdAt?: unknown;
  readonly completedAt?: unknown;
  readonly updatedAt?: unknown;
}

export interface MissionChildPreview {
  readonly id: string;
  readonly title: string;
  readonly status: MissionNodeStatus;
  readonly parentId: string;
  readonly isNested: boolean;
  readonly relationship: "fork" | "subagent";
}

export interface MissionSummary {
  readonly key: string;
  readonly environmentId: string | null | undefined;
  readonly rootThreadId: string;
  readonly projectId: string | null;
  readonly projectName: string;
  readonly title: string;
  readonly isMission: boolean;
  readonly childCount: number;
  readonly completedChildren: number;
  readonly runningChildren: number;
  readonly waitingChildren: number;
  readonly rootStatus: MissionNodeStatus;
  readonly updatedAtMs: number;
  readonly childPreviews: ReadonlyArray<MissionChildPreview>;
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
  parentRunId: string | null;
  mcpBatchId?: string | null;
  waveIndex: number;
  depth: number;
  readonly brief: string;
  readonly report: string;
  readonly ticker: string;
  readonly liveAction: string;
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
  startedAtMs: number | null;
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

export interface ReadableBlock {
  readonly kind: "heading" | "bullet" | "paragraph" | "code";
  readonly text: string;
}

export function parseIsoMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object" && value !== null) {
    if ("epochMilliseconds" in value) {
      const epoch = (value as { epochMilliseconds?: unknown }).epochMilliseconds;
      if (typeof epoch === "number" && Number.isFinite(epoch)) return epoch;
    }
    if ("epochMillis" in value) {
      const epoch = (value as { epochMillis?: unknown }).epochMillis;
      if (typeof epoch === "number" && Number.isFinite(epoch)) return epoch;
    }
    if (
      "toEpochMillis" in value &&
      typeof (value as { toEpochMillis?: unknown }).toEpochMillis === "function"
    ) {
      try {
        const ms = (value as { toEpochMillis: () => unknown }).toEpochMillis();
        if (typeof ms === "number" && Number.isFinite(ms)) return ms;
      } catch {
        // Ignore custom objects with failing method.
      }
    }
    if ("toJSON" in value && typeof (value as { toJSON?: unknown }).toJSON === "function") {
      try {
        const json = (value as { toJSON: () => unknown }).toJSON();
        if (typeof json === "string") {
          const ms = Date.parse(json);
          if (Number.isFinite(ms)) return ms;
        }
      } catch {
        // Ignore non-ISO toJSON implementations.
      }
    }
  }
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function extractMcpDispatchBatchId(idOrNodeId: string | null | undefined): string | null {
  if (typeof idOrNodeId !== "string" || !idOrNodeId) return null;
  const m = /command(?:%3A|:)mcp(?:%3A|:)([0-9a-f-]{16,})(?:%3A|:)/i.exec(idOrNodeId);
  return m?.[1] ? m[1].toLowerCase() : null;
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

export function formatShortTime(ms: number | null | undefined, nowMs = Date.now()): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const now = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return hhmm;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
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

export function cleanCommandPreview(rawCmd: string): string {
  if (typeof rawCmd !== "string" || !rawCmd.trim()) return "";
  let s = rawCmd.trim().replace(/\s+/g, " ");

  const shellWrap =
    /^(?:["'][^"']*(?:pwsh|powershell|cmd|bash|sh)(?:\.exe)?["']|(?:pwsh|powershell|cmd|bash|sh)(?:\.exe)?)\s+(?:-[A-Za-z]+\s+)*(?:-(?:Command|c|lc)|\/[cC])\s+([\s\S]+)$/i;
  const wrapped = shellWrap.exec(s);
  if (wrapped?.[1]) {
    s = wrapped[1].trim();
  }
  s = s.replace(/^['"`]+/, "").replace(/['"`]+$/, "").trim();

  const rawSegments = s
    .split(/\s*;\s*|\s*&&\s*/)
    .map((part) => part.replace(/^['"`]+/, "").trim())
    .filter(Boolean);
  const segments = rawSegments.filter(
    (part) =>
      !/^\$[A-Za-z0-9_:]+\s*=/.test(part) &&
      !/^if\s*\(\s*\$/.test(part) &&
      !/^Set-Location\b|^cd\s+/i.test(part),
  );
  const core = segments[0] || rawSegments[0] || s;
  const lower = core.toLowerCase();

  if (
    /\b(?:vitest|jest|pytest|playwright|node\s+--test)\b/.test(lower) ||
    /\b(?:yarn|pnpm|npm)\s+(?:run\s+)?test\b/.test(lower)
  ) {
    return `运行测试 · ${core.slice(0, 48)}`;
  }
  if (/\b(?:browser|chrome|chromium)\b/.test(lower) && /\bnode\b/.test(lower)) {
    return `浏览器回放验证 · ${core.slice(0, 44)}`;
  }
  if (/\b(?:yarn|pnpm|npm|vite|tsc)\s+(?:run\s+)?(?:build|typecheck|check)\b/.test(lower)) {
    return `构建 / 类型检查 · ${core.slice(0, 44)}`;
  }
  if (/^git\s+(status|diff|commit|log|branch|checkout|merge|add)\b/.test(lower)) {
    return `Git · ${core.slice(0, 48)}`;
  }
  if (
    /^(?:get-content|select-string|get-childitem|rg|grep|findstr|cat|head|tail)\b/i.test(core) ||
    /\[system\.io\.file\]/i.test(core)
  ) {
    return "检索 / 读取项目文件";
  }
  if (/^\$[A-Za-z0-9_:]+\s*=/.test(core) || /^(?:foreach|for|while|if)\s*\(/i.test(core)) {
    return "执行脚本检查 / 文件分析";
  }
  return `> ${core.slice(0, 64)}`;
}

export function splitReadableBlocks(text: string | null | undefined): ReadableBlock[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const blocks: ReadableBlock[] = [];
  const rawSections = normalized.split(/\n{2,}/);

  for (const section of rawSections) {
    const trimmed = section.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("```")) {
      const codeBody = trimmed.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      if (codeBody.trim()) blocks.push({ kind: "code", text: codeBody });
      continue;
    }

    const lines = trimmed
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (/^#{1,4}\s+/.test(line)) {
        blocks.push({ kind: "heading", text: line.replace(/^#{1,4}\s+/, "").trim() });
      } else if (/^(?:[-*•]|\d+[.)、])\s+/.test(line)) {
        blocks.push({ kind: "bullet", text: line.replace(/^(?:[-*•]|\d+[.)、])\s+/, "").trim() });
      } else if (/^【[^】]+】/.test(line)) {
        blocks.push({ kind: "heading", text: line });
      } else if (line.length > 85 && line.includes("。")) {
        const sentences = line.match(/[^。！？]+[。！？]?/g) ?? [line];
        let buf = "";
        let count = 0;
        for (const sent of sentences) {
          const piece = sent.trim();
          if (!piece) continue;
          buf += piece;
          count += 1;
          if (count >= 2 || buf.length >= 75) {
            blocks.push({ kind: "paragraph", text: buf });
            buf = "";
            count = 0;
          }
        }
        if (buf) blocks.push({ kind: "paragraph", text: buf });
      } else {
        blocks.push({ kind: "paragraph", text: line });
      }
    }
  }
  return blocks;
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
      .map(
        (f: NonNullable<NonNullable<MissionProjectionLike["checkpoints"]>[number]["files"]>[number]) => {
          const p = f.path ?? f.newPath ?? f.filePath ?? "";
          const add = typeof f.additions === "number" ? `+${f.additions}` : "";
          const del = typeof f.deletions === "number" ? `-${f.deletions}` : "";
          return `${p}${add || del ? ` (${[add, del].filter(Boolean).join(" / ")})` : ""}`.trim();
        },
      )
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
    const cleaned = cleanCommandPreview(String(rawCmd));
    return cleaned || "正在执行终端命令";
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

function firstReportSummaryLine(report: string): string {
  if (typeof report !== "string" || !report.trim()) return "";
  const line = report
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*|^[-*•]\s*|^【[^】]+】[:：]?\s*/, "").trim())
    .find((l) => l.length > 0 && !l.startsWith("```"));
  return line || "";
}

function extractThreadTextDetails(
  projection: MissionProjectionLike | null,
  fallbackSubagent: MissionSubagentLike | null = null,
  status: MissionNodeStatus = "idle",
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

  let liveAction: string | null = null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const summary = summarizeTurnItem(items[i]);
    if (summary) {
      liveAction = summary;
      break;
    }
  }
  const reportSnippet = firstReportSummaryLine(report);
  const ticker = isNodeActive(status)
    ? liveAction || reportSnippet || ""
    : reportSnippet || liveAction || "";

  return {
    brief: brief || "等待读取任务指令…",
    report: report || "",
    ticker,
    liveAction: liveAction || "",
    messageCount: messages.length,
  };
}

export function cleanDisplayPrompt(text: string | null | undefined): string {
  if (typeof text !== "string" || !text.trim()) return "";
  let out = text;
  const markerIdx = out.indexOf("[T3_AUTO_COORDINATOR_PROTOCOL]");
  if (markerIdx > 0) {
    out = out.slice(0, markerIdx).replace(/^#*\s*大任务目标[:：]?\s*/i, "");
  }
  out = out.replace(/^Act as the [^\n.]*sub-?agent[^\n.]*\.?\s*/i, "");
  return out.trim();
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

export function buildNodeLineage(
  nodeId: string,
  nodesById: ReadonlyMap<string, MissionNode>,
): MissionNode[] {
  const chain: MissionNode[] = [];
  const visited = new Set<string>();
  let curr: MissionNode | null = nodesById.get(nodeId) ?? null;
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    chain.unshift(curr);
    curr = curr.parentThreadId ? (nodesById.get(curr.parentThreadId) ?? null) : null;
  }
  return chain;
}

export function discoverMissionSummaries(
  allShells: ReadonlyArray<MissionShellLike> | null | undefined,
  extraFamilyThreads: ReadonlyArray<MissionShellLike> = [],
  projectsById: ReadonlyMap<string, MissionProjectLike> = new Map(),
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
    let completedChildren = 0;
    let latestMs = parseIsoMs(root?.updatedAt ?? root?.createdAt) ?? 0;

    const sortedChildren = [...group.children].sort(
      (a, b) => (parseIsoMs(a.createdAt) ?? 0) - (parseIsoMs(b.createdAt) ?? 0),
    );
    const childPreviews: MissionChildPreview[] = [];

    for (const child of sortedChildren) {
      const pendingKind = child.pendingRuntimeRequest?.kind ?? null;
      let st = normalizeNodeStatus(
        child.activityRunStatus ?? child.status ?? child.latestRun?.status,
        pendingKind && pendingKind !== "auth_refresh" ? pendingKind : null,
      );
      if (
        st === "idle" &&
        (child.latestRunCompletedAt != null ||
          child.settledAt != null ||
          child.latestRun?.completedAt != null)
      ) {
        st = "completed";
      }
      if (st === "running" || st === "queued") runningChildren += 1;
      else if (st === "waiting_approval" || st === "waiting_input") waitingChildren += 1;
      else if (st === "completed") completedChildren += 1;

      const tMs = parseIsoMs(child.updatedAt ?? child.createdAt) ?? 0;
      if (tMs > latestMs) latestMs = tMs;

      const parentId =
        child.lineage?.parentThreadId ?? child.delegatedFrom?.threadId ?? group.rootThreadId;
      childPreviews.push({
        id: child.id,
        title: child.title?.trim() || "子会话任务",
        status: st,
        parentId,
        isNested: parentId !== group.rootThreadId,
        relationship: child.lineage?.relationshipToParent === "fork" ? "fork" : "subagent",
      });
    }

    const rootPending = root?.pendingRuntimeRequest?.kind ?? null;
    const rootStatus = normalizeNodeStatus(
      root?.activityRunStatus ?? root?.status,
      rootPending && rootPending !== "auth_refresh" ? rootPending : null,
    );
    const projectId = root?.projectId ?? group.children[0]?.projectId ?? null;
    const projectObj = projectId ? projectsById.get(projectId) : null;
    const projectName =
      projectObj?.title?.trim() ||
      (projectObj?.workspaceRoot
        ? String(projectObj.workspaceRoot).split(/[/\\]/).filter(Boolean).pop() ?? ""
        : "") ||
      "";

    summaries.push({
      key: group.key,
      environmentId: group.environmentId,
      rootThreadId: group.rootThreadId,
      projectId,
      projectName,
      title,
      isMission: hasChildren || isTaggedMission,
      childCount: group.children.length,
      completedChildren,
      runningChildren,
      waitingChildren,
      rootStatus,
      updatedAtMs: latestMs,
      childPreviews,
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
  const rawShellsById = new Map<string, MissionShellLike>();
  for (const s of familyThreads) {
    if (s?.id) rawShellsById.set(s.id, s);
  }

  // Strictly scope shells to this rootThreadId's family so unrelated missions can never leak in.
  const shellsById = new Map<string, MissionShellLike>();
  for (const s of rawShellsById.values()) {
    const resolvedRoot = resolveRootIdForShell(s, rawShellsById);
    const matchesRoot =
      s.id === rootThreadId ||
      resolvedRoot === rootThreadId ||
      s.lineage?.rootThreadId === rootThreadId ||
      s.lineage?.parentThreadId === rootThreadId ||
      s.delegatedFrom?.threadId === rootThreadId;
    if (matchesRoot) {
      shellsById.set(s.id, s);
    }
  }

  const rootProj = projectionsById.get(rootThreadId) ?? null;
  const rootShell = shellsById.get(rootThreadId) ?? rootProj?.thread ?? null;

  const rootRuns = Array.isArray(rootProj?.runs) ? [...rootProj.runs] : [];
  rootRuns.sort((a, b) => {
    const aOrd = typeof a?.ordinal === "number" ? a.ordinal : null;
    const bOrd = typeof b?.ordinal === "number" ? b.ordinal : null;
    if (aOrd !== null && bOrd !== null && aOrd !== bOrd) return aOrd - bOrd;
    const aMs = parseIsoMs(a?.requestedAt ?? a?.createdAt ?? a?.startedAt) ?? 0;
    const bMs = parseIsoMs(b?.requestedAt ?? b?.createdAt ?? b?.startedAt) ?? 0;
    return aMs - bMs;
  });
  const runOrderMap = new Map<string, number>();
  rootRuns.forEach((r, idx) => {
    const runKey = r?.id ?? r?.runId;
    if (runKey) runOrderMap.set(runKey, typeof r?.ordinal === "number" ? r.ordinal : idx);
  });

  const subagentByChildThreadId = new Map<string, MissionSubagentLike>();
  const inlineSubagents: MissionSubagentLike[] = [];

  // Only inspect projections belonging to rootThreadId and its own reachable descendants.
  const allowedOwnerIds = new Set<string>([rootThreadId, ...shellsById.keys()]);
  const inspectedOwners = new Set<string>();
  const ownerQueue: string[] = [...allowedOwnerIds];

  while (ownerQueue.length > 0) {
    const ownerThreadId = ownerQueue.shift();
    if (!ownerThreadId || inspectedOwners.has(ownerThreadId)) continue;
    inspectedOwners.add(ownerThreadId);

    const proj = projectionsById.get(ownerThreadId);
    if (!Array.isArray(proj?.subagents)) continue;

    for (const sub of proj.subagents) {
      if (!sub) continue;
      if (sub.childThreadId) {
        if (sub.childThreadId === rootThreadId) continue;
        const rawChildShell = rawShellsById.get(sub.childThreadId);
        if (
          rawChildShell?.lineage?.rootThreadId &&
          rawChildShell.lineage.rootThreadId !== rootThreadId
        ) {
          continue;
        }
        subagentByChildThreadId.set(sub.childThreadId, {
          ...sub,
          parentThreadId: ownerThreadId,
        });
        if (!allowedOwnerIds.has(sub.childThreadId)) {
          allowedOwnerIds.add(sub.childThreadId);
          ownerQueue.push(sub.childThreadId);
        }
      } else {
        inlineSubagents.push({
          ...sub,
          parentThreadId: ownerThreadId,
        });
      }
    }
  }

  const allProjs = new Map<string, MissionProjectionLike>();
  for (const id of allowedOwnerIds) {
    const p = projectionsById.get(id);
    if (p) allProjs.set(id, p);
  }
  if (rootProj && !allProjs.has(rootThreadId)) allProjs.set(rootThreadId, rootProj);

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
  const rootDetails = extractThreadTextDetails(rootProj, null, rootStatus);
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
    liveAction: rootDetails.liveAction,
    childrenIds: [],
  };
  nodesById.set(rootThreadId, rootNode);

  const candidateThreadIds = new Set<string>();
  for (const s of shellsById.values()) {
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

    const details = extractThreadTextDetails(childProj, sub, status);
    const startedMs =
      parseIsoMs(
        sub?.startedAt ??
          sub?.createdAt ??
          shell?.createdAt ??
          childProj?.thread?.createdAt ??
          shell?.latestRunRequestedAt ??
          shell?.latestRunStartedAt ??
          shell?.updatedAt,
      ) ?? null;
    const completedMs = isNodeActive(status)
      ? nowMs
      : (parseIsoMs(sub?.completedAt ?? latestChildRun?.completedAt ?? shell?.updatedAt) ??
        startedMs);
    const mcpBatchId =
      extractMcpDispatchBatchId(shell?.forkedFrom?.nodeId) ?? extractMcpDispatchBatchId(childId);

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
      mcpBatchId,
      waveIndex: 1,
      depth: 1,
      brief: details.brief,
      report: details.report,
      ticker:
        details.ticker ||
        (status === "running" ? "正在执行子任务…" : statusLabelZh(status, false)),
      liveAction: details.liveAction,
      childrenIds: [],
    });
  }

  for (const sub of inlineSubagents) {
    const inlineId = `inline:${sub.id ?? sub.subagentId ?? Math.random().toString(36).slice(2)}`;
    const status = normalizeNodeStatus(sub.status, null);
    const details = extractThreadTextDetails(null, sub, status);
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
      liveAction: details.liveAction,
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
      const aRun =
        a?.parentRunId && runOrderMap.has(a.parentRunId)
          ? (runOrderMap.get(a.parentRunId) ?? null)
          : null;
      const bRun =
        b?.parentRunId && runOrderMap.has(b.parentRunId)
          ? (runOrderMap.get(b.parentRunId) ?? null)
          : null;
      if (aRun !== null && bRun !== null && aRun !== bRun) return aRun - bRun;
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
        startedAtMs: node.createdAtMs,
        nodes: [],
        completedCount: 0,
        runningCount: 0,
        waitingCount: 0,
        failedCount: 0,
      };
      wavesMap.set(node.waveIndex, w);
    }
    if (
      node.createdAtMs !== null &&
      (w.startedAtMs === null || node.createdAtMs < w.startedAtMs)
    ) {
      w.startedAtMs = node.createdAtMs;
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

  for (const node of directChildren) {
    if (node.parentRunId || !node.mcpBatchId || node.createdAtMs === null) continue;
    for (const peer of directChildren) {
      if (
        peer.parentRunId &&
        peer.mcpBatchId === node.mcpBatchId &&
        peer.createdAtMs !== null &&
        Math.abs(peer.createdAtMs - node.createdAtMs) <= MCP_BATCH_TIME_GAP_MS
      ) {
        node.parentRunId = peer.parentRunId;
        break;
      }
    }
  }

  let currentWave = 0;
  let prevGroupKey: string | null = null;
  let prevMcpBatch: string | null = null;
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
      prevMcpBatch = child.mcpBatchId ?? null;
    } else {
      const sameMcpBatch = Boolean(child.mcpBatchId) && child.mcpBatchId === prevMcpBatch;
      const gapLimit = sameMcpBatch ? MCP_BATCH_TIME_GAP_MS : WAVE_TIME_GAP_MS;
      const hasTimeJump =
        child.createdAtMs !== null &&
        prevCreatedMs !== null &&
        child.createdAtMs - prevCreatedMs > gapLimit;

      if (currentWave === 0 || prevGroupKey !== null || hasTimeJump) {
        currentWave += 1;
        prevGroupKey = null;
      }
      prevMcpBatch = child.mcpBatchId ?? null;
    }

    child.waveIndex = Math.max(1, currentWave);
    if (child.createdAtMs !== null) prevCreatedMs = child.createdAtMs;
  }
}

export interface MissionPolicy {
  readonly autoLoop: boolean;
  readonly forceParallel: boolean;
  readonly maxWaves: number;
  readonly maxConcurrency: number;
  readonly useWorktrees: boolean;
  readonly enableWatchdog: boolean;
  readonly watchdogMinutes: number;
  readonly verificationCommand: string;
  readonly acceptanceCriteria: string;
  readonly completionMarker: string;
  readonly scheduledTaskId: string | null;
  readonly breakerTrippedForCap: number | null;
  readonly breakerTrippedAt: number;
  readonly updatedAt: number;
}

export interface MissionWaveCapState {
  readonly currentWave: number;
  readonly maxWaves: number;
  readonly remainingWaves: number;
  readonly capReached: boolean;
  readonly capExceeded: boolean;
  readonly alreadyTrippedForThisCap: boolean;
  readonly shouldTripBreaker: boolean;
}

export interface MissionBoundScheduledTaskLike {
  readonly id: string;
  readonly title?: string | null;
  readonly enabled: boolean;
  readonly projectId?: string | null;
  readonly threadId?: string | null;
  readonly schedule?: { readonly type?: string; readonly everyMs?: number } | null;
  readonly workspaceStrategy?: unknown;
  readonly nextRunAt?: string | null;
  readonly lastRunStatus?: string | null;
  readonly runCount?: number | null;
  readonly modelSelection?: unknown;
  readonly runtimeMode?: string | null;
  readonly interactionMode?: string | null;
}

export const DEFAULT_MISSION_POLICY: MissionPolicy = Object.freeze({
  autoLoop: true,
  forceParallel: true,
  maxWaves: 6,
  maxConcurrency: 3,
  useWorktrees: true,
  enableWatchdog: false,
  watchdogMinutes: 10,
  verificationCommand: "",
  acceptanceCriteria: "",
  completionMarker: "",
  scheduledTaskId: null,
  breakerTrippedForCap: null,
  breakerTrippedAt: 0,
  updatedAt: 0,
});

export function normalizeMissionPolicy(
  raw: Partial<MissionPolicy> | null | undefined = null,
  options: {
    readonly currentWave?: number;
    readonly boundTask?: MissionBoundScheduledTaskLike | null;
  } = {},
): MissionPolicy {
  const { currentWave = 0, boundTask = null } = options;
  const src = raw && typeof raw === "object" ? raw : {};
  const minSuggestedMax = Math.max(5, (Number(currentWave) || 0) + 2);
  const rawMax = Number(src.maxWaves);
  const maxWaves =
    Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(50, Math.round(rawMax)) : minSuggestedMax;

  const rawConc = Number(src.maxConcurrency);
  const maxConcurrency =
    Number.isFinite(rawConc) && rawConc >= 1 ? Math.min(8, Math.round(rawConc)) : 3;

  const taskEveryMs =
    boundTask?.schedule?.type === "interval" &&
    typeof boundTask.schedule.everyMs === "number" &&
    Number.isFinite(boundTask.schedule.everyMs)
      ? boundTask.schedule.everyMs
      : null;
  const derivedMinutes = taskEveryMs ? Math.max(1, Math.round(taskEveryMs / 60_000)) : null;
  const rawMins = Number(src.watchdogMinutes);
  const watchdogMinutes =
    derivedMinutes ??
    (Number.isFinite(rawMins) && rawMins >= 1 ? Math.min(180, Math.round(rawMins)) : 10);

  const rawTrippedCap = Number(src.breakerTrippedForCap);
  const breakerTrippedForCap =
    Number.isFinite(rawTrippedCap) && rawTrippedCap >= 1 ? Math.round(rawTrippedCap) : null;

  return {
    autoLoop: typeof src.autoLoop === "boolean" ? src.autoLoop : true,
    forceParallel: typeof src.forceParallel === "boolean" ? src.forceParallel : true,
    maxWaves,
    maxConcurrency,
    useWorktrees: typeof src.useWorktrees === "boolean" ? src.useWorktrees : true,
    enableWatchdog:
      typeof src.enableWatchdog === "boolean"
        ? src.enableWatchdog
        : Boolean(boundTask?.enabled),
    watchdogMinutes,
    verificationCommand:
      typeof src.verificationCommand === "string" ? src.verificationCommand : "",
    acceptanceCriteria:
      typeof src.acceptanceCriteria === "string" ? src.acceptanceCriteria : "",
    completionMarker: typeof src.completionMarker === "string" ? src.completionMarker : "",
    scheduledTaskId:
      boundTask?.id ?? (typeof src.scheduledTaskId === "string" ? src.scheduledTaskId : null),
    breakerTrippedForCap,
    breakerTrippedAt: typeof src.breakerTrippedAt === "number" ? src.breakerTrippedAt : 0,
    updatedAt: typeof src.updatedAt === "number" ? src.updatedAt : 0,
  };
}

export function countWavesFromProjection(
  projection: MissionProjectionLike | null | undefined,
): number {
  const subs = Array.isArray(projection?.subagents) ? projection.subagents : [];
  if (subs.length === 0) return 0;

  const runOrderMap = new Map<string, number>();
  const runs = Array.isArray(projection?.runs) ? [...projection.runs] : [];
  runs.sort((a, b) => {
    const aOrd = typeof a?.ordinal === "number" ? a.ordinal : null;
    const bOrd = typeof b?.ordinal === "number" ? b.ordinal : null;
    if (aOrd !== null && bOrd !== null && aOrd !== bOrd) return aOrd - bOrd;
    const aMs = parseIsoMs(a?.requestedAt ?? a?.createdAt ?? a?.startedAt) ?? 0;
    const bMs = parseIsoMs(b?.requestedAt ?? b?.createdAt ?? b?.startedAt) ?? 0;
    return aMs - bMs;
  });
  runs.forEach((r, idx) => {
    const runKey = r?.id ?? r?.runId;
    if (runKey) runOrderMap.set(runKey, typeof r?.ordinal === "number" ? r.ordinal : idx);
  });

  const ordered = subs
    .map((s) => ({
      parentRunId: s?.runId ?? null,
      createdAtMs: parseIsoMs(s?.startedAt ?? s?.createdAt) ?? null,
    }))
    .sort((a, b) => {
      const aRun =
        a.parentRunId && runOrderMap.has(a.parentRunId)
          ? (runOrderMap.get(a.parentRunId) ?? null)
          : null;
      const bRun =
        b.parentRunId && runOrderMap.has(b.parentRunId)
          ? (runOrderMap.get(b.parentRunId) ?? null)
          : null;
      if (aRun !== null && bRun !== null && aRun !== bRun) return aRun - bRun;
      return (a.createdAtMs ?? Number.MAX_SAFE_INTEGER) - (b.createdAtMs ?? Number.MAX_SAFE_INTEGER);
    });

  let waves = 0;
  let prevGroupKey: string | null = null;
  let prevCreatedMs: number | null = null;
  for (const item of ordered) {
    let groupKey: string | null = null;
    if (item.parentRunId) {
      const ord = runOrderMap.get(item.parentRunId);
      groupKey = ord !== undefined ? `run-idx:${ord}` : `run:${item.parentRunId}`;
    }
    if (groupKey !== null) {
      if (groupKey !== prevGroupKey) {
        waves += 1;
        prevGroupKey = groupKey;
      }
    } else if (
      prevCreatedMs === null ||
      prevGroupKey !== null ||
      (item.createdAtMs !== null && item.createdAtMs - prevCreatedMs > WAVE_TIME_GAP_MS)
    ) {
      waves += 1;
      prevGroupKey = null;
    }
    if (item.createdAtMs !== null) prevCreatedMs = item.createdAtMs;
  }
  return waves;
}

export function evaluateWaveCapState(
  policy: Partial<MissionPolicy> | null | undefined,
  currentWave = 0,
  options: { readonly hasExplicitPolicy?: boolean } = {},
): MissionWaveCapState {
  const safeCurrent = Math.max(0, Math.round(Number(currentWave) || 0));
  const p = normalizeMissionPolicy(policy, { currentWave: safeCurrent });
  const remainingWaves = Math.max(0, p.maxWaves - safeCurrent);
  const capReached = safeCurrent >= p.maxWaves;
  const capExceeded = safeCurrent > p.maxWaves;
  const hasSavedPolicy = Boolean(options.hasExplicitPolicy) || p.updatedAt > 0;
  const alreadyTrippedForThisCap = p.breakerTrippedForCap === p.maxWaves;
  const shouldTripBreaker = hasSavedPolicy && capReached && !alreadyTrippedForThisCap;

  return {
    currentWave: safeCurrent,
    maxWaves: p.maxWaves,
    remainingWaves,
    capReached,
    capExceeded,
    alreadyTrippedForThisCap,
    shouldTripBreaker,
  };
}

export function buildWaveCapBreakerPrompt(
  policy: Partial<MissionPolicy>,
  options: { readonly currentWave?: number; readonly missionTitle?: string } = {},
): string {
  const { currentWave = 0, missionTitle = "" } = options;
  const p = normalizeMissionPolicy(policy, { currentWave });
  const verifyHint = p.verificationCommand.trim()
    ? `对当前进行中的子会话收齐后执行 \`${p.verificationCommand.trim()}\` 验收并合入`
    : "对当前进行中的子会话收齐汇报、完成验收合入";
  return `[T3_MISSION_WAVE_CAP_REACHED]
⛔【编排指挥台硬熔断：已触达轮次上限】${missionTitle ? `（${missionTitle}）` : ""}

系统按本主会话累计派发子会话的真实波次统计：**当前已执行第 ${currentWave} 波次（含历史全部子会话批次），已达到/超过用户设定的 ${p.maxWaves} 波次上限（剩余可派发波次 = 0）**。

系统已自动执行以下硬保护动作：
1. 已自动关闭本主会话的自动循环（\`autoLoop = false\`）；
2. 已自动暂停本主会话绑定的原生定时巡检任务（Scheduled Task）。

请你**立即严格遵守以下终止指令**：
- **严禁再调用 \`delegate_task\` 派发任何新的子会话或下一波次**（无论你自己内部编号是第几批，以系统累计 ${currentWave}/${p.maxWaves} 波为准）；
- 仅允许等待并收齐当前已在运行中的子会话汇报，${verifyHint}；
- 收尾完成后，输出清晰汇总报告（已完成项、已合入提交、剩余未完成项）并停下等待用户人工决策（如需继续，用户会在指挥台调高波次上限）。`;
}

export function buildWatchdogTaskPrompt(
  policy: Partial<MissionPolicy>,
  options: { readonly missionTitle?: string; readonly currentWave?: number } = {},
): string {
  const { missionTitle = "", currentWave = 0 } = options;
  const p = normalizeMissionPolicy(policy, { currentWave });
  const remaining = Math.max(0, p.maxWaves - currentWave);
  const lines = [
    `【编排指挥台定时巡检】${missionTitle ? `任务「${missionTitle}」` : ""}自动巡检唤醒（系统累计波次基准：已跑 ${currentWave} / ${p.maxWaves} 波，剩余可派发 ≤ ${remaining} 波）：`,
    "1. 检查当前所有运行中 / 待汇报的子会话状态，识别卡死、失败或已完工未合并的分支。",
    p.verificationCommand.trim()
      ? `2. 对已完成子会话的改动执行验收命令 \`${p.verificationCommand.trim()}\`，确认通过后再合入。`
      : "2. 复核已完成子会话的改动与测试验证结果，确保无回归。",
  ];
  if (p.acceptanceCriteria.trim()) {
    lines.push(`3. 严格对照以下验收标准逐项核对：\n${p.acceptanceCriteria.trim()}`);
  }
  const parallelHint =
    p.forceParallel && p.maxConcurrency > 1
      ? `，**强制并发**：同轮一次性并发派发 ${Math.min(2, p.maxConcurrency)}～${p.maxConcurrency} 个互不冲突子会话（严禁逐个串行派发）`
      : `，单波并行上限 ${p.maxConcurrency} 个`;
  lines.push(
    remaining <= 0
      ? `4. **⛔ 已达轮次硬上限（${currentWave}/${p.maxWaves} 波，剩余 0 波）**：严禁再调用 \`delegate_task\` 派发新波次！请收齐当前在跑子任务后汇总交付清单并停止循环。`
      : p.autoLoop
        ? `4. **循环推进规则（已开启 · 严格按系统累计波次计数）**：以系统累计波次（已含历史全部子会话批次，基准 ${currentWave}/${p.maxWaves} 波，剩余最多再派发 ${remaining} 波）为准——严禁以你自己的批次号重新从 1 计数。若当前波次已全部闭环、尚未满足结束标志且未触达总上限 ${p.maxWaves} 波，请自动拆解并派发下一波次（\`mode: "async"\`${parallelHint}${p.useWorktrees ? "，编码任务强制使用 worktree 隔离" : ""}）。`
        : "4. **自动循环已暂停**：若当前波次已完成，仅汇总验收结果，不要自动派发下一波次，等待人工确认。",
  );
  lines.push(
    p.completionMarker.trim()
      ? `5. **结束标志**：${p.completionMarker.trim()}。满足后请输出 \`[MISSION_COMPLETE]\` 并停止继续派发，同时停用或删除本定时巡检任务。`
      : "5. **结束标志**：全部目标交付且验收通过后，输出 `[MISSION_COMPLETE]` 停止循环并停用本定时巡检任务。",
  );
  lines.push(
    `6. 在回复末尾更新 \`<!-- T3_MISSION_BOARD {"currentWave":${Math.max(1, currentWave)},"maxWaves":${p.maxWaves},"summary":"最新阶段进度","pendingWaves":[...]} -->\` 以便指挥台实时刷新。`,
  );
  return lines.join("\n\n");
}

export function buildPolicyUpdatePrompt(
  policy: Partial<MissionPolicy>,
  options: { readonly currentWave?: number; readonly missionTitle?: string } = {},
): string {
  const { currentWave = 0, missionTitle = "" } = options;
  const p = normalizeMissionPolicy(policy, { currentWave });
  const remaining = Math.max(0, p.maxWaves - currentWave);
  if (remaining <= 0) {
    return buildWaveCapBreakerPrompt(p, { currentWave, missionTitle });
  }
  const parallelText =
    p.forceParallel && p.maxConcurrency > 1
      ? `，**强制同轮并发派发 ${Math.min(2, p.maxConcurrency)}～${p.maxConcurrency} 个互不冲突子会话**（\`mode: "async"\`，严禁 1 个 1 个串行派发）`
      : `，单波最多并行 **${p.maxConcurrency} 个**子会话`;
  const loopText = p.autoLoop
    ? `**开启自动循环**（系统累计已跑 **${currentWave} 波**（含历史全部子会话批次），总上限 **${p.maxWaves} 波**，**从现在起最多还可再派发 ${remaining} 波**${parallelText}${p.useWorktrees ? "，编码类强制 Git Worktree 隔离" : ""}；请严格以系统累计波次为准，不得以你自己的内部批次编号另算）`
    : `**关闭自动循环**（系统累计已跑 **${currentWave} 波**，总上限 ${p.maxWaves} 波；请在本波次进行中的子会话汇报汇总完成后**暂停派发下一波**，等待人工确认）`;
  const verifySection = [
    p.verificationCommand.trim()
      ? `- **自动验收命令**：\`${p.verificationCommand.trim()}\``
      : null,
    p.acceptanceCriteria.trim()
      ? `- **验收标准**：\n${p.acceptanceCriteria
          .trim()
          .split(/\r?\n/)
          .map((l) => `  - ${l.trim()}`)
          .join("\n")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
  const completionText = p.completionMarker.trim()
    ? `${p.completionMarker.trim()}（满足上述条件后立即停止派发新波次并输出 \`[MISSION_COMPLETE]\`）`
    : "所有目标项交付且验收通过后输出 `[MISSION_COMPLETE]` 并停止循环。";
  const watchdogText = p.enableWatchdog
    ? `已由指挥台绑定原生定时巡检任务（每 **${p.watchdogMinutes} 分钟**自动巡检本会话），请勿重复创建同类定时任务；当满足结束标志或触达 ${p.maxWaves} 波硬上限时系统将自动停用巡检。`
    : "定时巡检任务已关闭，仅按事件驱动（子会话完成唤醒）或人工指令推进。";

  return `[T3_MISSION_POLICY_UPDATE]
【编排指挥台策略更新】${missionTitle ? `（${missionTitle}）` : ""}请从现在起严格按以下最新编排策略执行：

1. **循环与轮次硬上限**：${loopText}
2. **定时巡检配置**：${watchdogText}
3. **验收标准**：
${verifySection || "- 每波收齐汇报后检查代码冲突与核心测试验证，确认无回归后再推进。"}
4. **结束标志 / 终止条件**：
   - ${completionText}
5. **进度同步**：请在每次汇总或派发时在回复末尾附带 \`<!-- T3_MISSION_BOARD {"currentWave":${Math.max(1, currentWave)},"maxWaves":${p.maxWaves},"summary":"当前进展简述","pendingWaves":[...]} -->\`。

请简短确认已收到上述最新策略（如当前有运行中的子会话，继续正常监控不要中断它们）。`;
}

export function buildCoordinatorPrompt({
  goal,
  maxWaves = 5,
  maxConcurrency = 3,
  forceParallel = true,
  autoLoop = true,
  useWorktrees = true,
  enableWatchdog = true,
  watchdogMinutes = 10,
  verificationCommand = "",
  acceptanceCriteria = "",
  completionMarker = "",
}: {
  readonly goal: string;
  readonly maxWaves?: number;
  readonly maxConcurrency?: number;
  readonly forceParallel?: boolean;
  readonly autoLoop?: boolean;
  readonly useWorktrees?: boolean;
  readonly enableWatchdog?: boolean;
  readonly watchdogMinutes?: number;
  readonly verificationCommand?: string;
  readonly acceptanceCriteria?: string;
  readonly completionMarker?: string;
}): string {
  const cleanGoal = String(goal ?? "").trim();
  const safeMaxWaves = Math.max(1, Math.min(50, Number(maxWaves) || 5));
  const safeConcurrency = Math.max(1, Math.min(8, Number(maxConcurrency) || 3));
  const isolationRule = useWorktrees
    ? '编码或改文件的子会话统一传入 `isolation: "worktree"`，保证各子会话在独立 Git Worktree 分支并行推进、互不踩代码；只读调研/审查可用 `isolation: "shared"`。'
    : '只读调研可用共享目录；若多个子会话会修改重叠文件，请使用 `isolation: "worktree"` 隔离。';
  const parallelRule =
    forceParallel && safeConcurrency > 1
      ? `**强制并发派发（严禁串行逐个派发）**：每一波次必须在**同一个回复轮次内**一次性并行调用多个 \`delegate_task(mode: "async")\`（目标每波同时并发 **${Math.min(2, safeConcurrency)}～${safeConcurrency} 个**互不冲突的子会话，除非全局剩余任务数少于 2 个）；严禁只派 1 个子会话就等待它跑完再派第 2 个！`
      : `同一波次内互不依赖的多个子任务可在同一轮并发调用最多 ${safeConcurrency} 个 \`delegate_task(mode: "async")\`，派发完后结束当前轮次，等待子会话自动唤醒汇报。`;
  const verifyLine = verificationCommand.trim()
    ? `- 集成验收命令：每波合并或收尾前执行 \`${verificationCommand.trim()}\` 验证通过后再解锁下一波。`
    : "- 集成验收：每波收到子会话汇报后，检查改动冲突并运行项目现有的类型检查或单元测试，确认健康后再推进下一波。";
  const acceptanceLine = acceptanceCriteria.trim()
    ? `- 验收标准：\n${acceptanceCriteria
        .trim()
        .split(/\r?\n/)
        .map((l) => `  - ${l.trim()}`)
        .join("\n")}`
    : "";
  const completionLine = completionMarker.trim()
    ? `- **结束标志与终止条件**：${completionMarker.trim()}。一旦全部满足，立即停止派发新波次，输出 \`[MISSION_COMPLETE]\` 并整理最终交付清单。`
    : "- **结束标志**：全部目标交付且验收通过后，输出 `[MISSION_COMPLETE]` 并整理最终交付清单。";
  const loopRule = autoLoop
    ? `- **自动循环推进（已开启）**：每次当前波次全部收齐并验收通过后，若未满足结束标志且当前波次 < ${safeMaxWaves}，**自动拆解并派发下一波次（单波最多并行 ${safeConcurrency} 个子会话）**。`
    : `- **单轮审批模式（自动循环已关闭）**：完成本波次汇总验收后**暂停派发下一波**，整理阶段成果与建议方案等待人工确认后再继续。`;
  const watchdogBlock = enableWatchdog
    ? `4. **定时巡检看门狗**：已为本主会话配置每 ${Math.max(1, Number(watchdogMinutes) || 10)} 分钟一次的巡检兜底；一旦满足结束标志输出 \`[MISSION_COMPLETE]\`，请确认无需继续循环（必要时调用 \`delete_scheduled_task\` 清理本会话关联的定时巡检任务）。`
    : "4. **事件驱动唤醒**：依赖 `delegate_task` 完成或阻塞时的自动唤醒推进循环，无需额外创建定时任务。";

  return `# 大任务目标
${cleanGoal}

[T3_AUTO_COORDINATOR_PROTOCOL]
你将作为本次大任务的 **主会话总控架构师（Coordinator）**，采用「拆解波次 → 并发派发子会话 → 接收汇报验收 → 推进闭环」的编排模式，直到目标高质量交付：

1. **职责边界（保持主上下文干净）**：
   - 你负责全局架构设计、将大任务拆解为无冲突的波次（Wave 1, Wave 2, ... 最多不超过 ${safeMaxWaves} 波，单波并行上限 ${safeConcurrency} 个子会话）、派发 \`delegate_task\`、审阅子会话汇报、执行分支合并与集成验收。
   - 具体模块阅读、编码实现、测试编写全部通过 \`delegate_task(mode: "async")\` 并发交给多个子会话并行完成，不要在主会话里亲自修改大量业务文件。
   - 首次调用 \`delegate_task\` 前按规范先调用一次 \`orchestrator_capabilities\`。

2. **并行派发与汇报契约**：
   - ${isolationRule}
   - ${parallelRule}
   - 每个子任务的颗粒度控制在 10～25 分钟可独立闭环的里程碑，在 \`task\` 指令末尾明确要求子会话结束时按以下结构汇报：
     \`【完成摘要】 / 【改动文件与分支】 / 【验证结果】 / 【风险或需主会话拍板项】\`。

3. **闭环推进、验收标准与结束标志**：
   ${loopRule}
   ${verifyLine}
   ${acceptanceLine}
   ${completionLine}
   - 单个子任务失败重试不超过 2 次；若达到 ${safeMaxWaves} 波上限仍未收敛或遇到重大产品歧义，暂停派发并向我清晰列出待拍板选项。
   ${watchdogBlock}

5. **编排大盘状态同步（每次派发或汇总时在回复末尾附带最新 JSON 注释块，供编排指挥台渲染后续预备队列）**：
\`\`\`markdown
<!-- T3_MISSION_BOARD
{"currentWave":1,"maxWaves":${safeMaxWaves},"summary":"当前波次目标简述","pendingWaves":[{"wave":2,"title":"下一阶段名称","tasks":["待解锁子任务A","待解锁子任务B"]}]}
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
