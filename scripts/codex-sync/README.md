# Codex → T3 会话同步

适用于 Windows 上的 T3 Code 0.1.10。同步使用 T3 自己的 Codex 历史扫描器，按原生会话 ID 和项目根目录匹配。扫描发现新项目的会话后，会自动创建对应的 T3 项目。新导入的会话出现在项目的活跃列表，已有会话在文本能逐条对齐时追加后来完成的轮次。重复运行沿用同一会话和消息 ID。

本机只读核对中，T3 原有的 176 条导入会话均匹配到 Codex 桌面端在 `C:\Users\xinyun\.codex` 下的原生会话，无需另设 `CODEX_HOME`。同步通过 T3 的历史事件写入，Codex 目录保持只读，导入消息不会发起运行。

Codex 会话可以保持打开。同步只读取已写入完成标记的轮次，正在生成的回复留到后续运行。对于没有完成标记的旧格式，仅在源会话没有写入锁时同步。文本分叉、已归档会话以及因历史截断而无法对齐的会话会跳过。扫描使用 T3 的最近 30 天窗口和原有文件大小限制。同步范围为文本消息。

## 安装与运行

退出 T3 后，从仓库运行 `pwsh -File sync/Install-T3HistorySync.ps1`，再打开 T3。脚本校验 T3 服务端模块版本，保留安装前的 ASAR，注册当前 Windows 用户每 30 分钟静默运行的 `T3 Code - Sync Codex history` 任务。T3 关闭时，该轮会跳过。

立即同步可运行 `pwsh -File sync/Sync-CodexToT3.ps1`，或在任务计划程序中运行该任务。定时摘要记录在 `.local/history-sync/runs.jsonl`。`addedProjects` 是本轮新增的项目数，`importedOrUpdated` 是新导入和已追加会话的合计。

关闭 T3 后运行 `pwsh -File sync/Install-T3HistorySync.ps1 -Rollback`，可移除定时任务并恢复安装前的 ASAR。安装前启用的侧栏改动会随该 ASAR 一起恢复。已同步的消息保留在 T3 历史中。

## 验证

运行 `node --test sync/history.test.mjs` 检查前缀匹配、追加去重及写入锁。隔离 T3 实例验证了自动创建项目、首次导入到活跃列表、保留已完成轮次、暂缓未完成轮次、同一会话追加及零新增运行。
