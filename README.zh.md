# dsh-pause-button

[English](README.md) | 中文

输入框右侧的一枚极简暂停/恢复按键，加上 `/pause`、`/resume` 两个命令。

![暂停按键设计预览](preview/pause-button.png)

按钮 **28 × 28 px，纯图标、无边框**，继承输入框工具行的文字色。运行中保持 68% 不透明度；已暂停只使用一处低饱和蓝色；安全暂停等待期间竖条轻微呼吸；没有运行任务时淡出到 26%。位置是 `conversation.input.right`，就在发送键左侧。

## 暂停保证

- **暂停期间不会再发模型请求。** 立即暂停会取消正在进行的请求；安全暂停会挂在下一个 `agent/pre-step` 之前。
- **已完成的步骤不会重跑。** 恢复时从对话历史和保留的部分输出继续。
- **安全暂停还会在各自边界挂起同进程存活的子代理**；立即暂停会取消当前轮，绑定在该轮上的子代理工具调用会由运行时中止。
- **暂停状态会挡住新回合**，包括自动 goal 回合和排队中的消息，直到你恢复。

有一个无法避免的成本：DSH 的模型 API 是无状态的。立即暂停后恢复时必须重新发送一次对话上下文，所以会产生一次请求的 prompt token；但模型从断点继续，已完成的工具调用/步骤不会重复。安全恢复不会额外插入消息。

## 暂停方式

### 立即（默认，`force` / `stop` / `instant`）

- 立即 `agent.cancel({ kind: 'user' }, { keepInbox: true })`：当前模型流和正在跑的工具马上停止。
- 已经产生的部分助手输出和所有已完成的工具结果保留在会话里。
- 恢复时发**一条**续跑提示，让模型从被中断的位置继续，不要重做已经完成的部分。

### 安全（`safe` / `wait`）

- 当前步骤（包括正在跑的工具）允许跑完。
- 在**下一个** `agent/pre-step` 的最开始挂起，早于 compaction、context snapshot 和任何可能发模型请求的 listener。
- 恢复时放行这个边界，pre-step 只准备一次，**原地继续同一轮**，不插入续跑消息。这是最省 token 的恢复路径，代价是要等当前步骤结束。

## 安装

需要 DSH `0.3.0-rc.2` 到 `0.3.x`；DSH `0.2.x` 用户可继续使用 v0.1.1。

从 GitHub 安装：

```sh
dsh plugin --profile web add github:trammels51/dsh-pause-button
```

或使用预构建的 release tarball：

```sh
dsh plugin --profile web add https://github.com/trammels51/dsh-pause-button/releases/latest/download/dsh-pause-button.tgz
```

安装后如果按钮没有出现，刷新一次 Web 页面。

## 命令

| 命令 | 行为 |
|---|---|
| `/pause` | 按设置里的默认方式暂停（默认立即） |
| `/pause instant` / `/pause force` / `/pause stop` | 马上停止思考和工具，覆盖默认设置 |
| `/pause safe` / `/pause wait` | 等当前步骤跑完，再挂在下一个边界 |
| `/pause status` | 显示当前阶段、当前方式、默认方式 |
| `/pause resume` | 等同 `/resume` |
| `/resume` | 恢复当前会话及被安全暂停挂起的子代理 |

`/pause force` 也会把正在等待的安全暂停升级为立即暂停，而不是空操作。

## 设置

打开 **设置 → 通用 → 暂停粒度**：

- **立即（stop）**：马上停止当前思考和工具；恢复时从断点继续，会重发一次上下文。
- **安全（wait）**：等当前步骤跑完再停；暂停后不再请求模型，恢复原地继续。

设置持久化在 `$DSH_HOME/dsh-pause.json`。按钮和裸 `/pause` 都跟随它；`/pause safe` 或 `/pause instant` 只覆盖这一次。

## 实现

- Host 半场：`lib/index.js`
  - 注册 `/dsh-pause/state`、`/pause`、`/resume`、`/config` 路由。
  - 安全暂停的 `agent/pre-step` listener 使用 **prepend**，在 `next()` 之前挂起，因此暂停期间 compaction 和其他 context listener 都不会发模型请求。
  - 立即暂停取消当前轮但保留历史，恢复时发一条续跑提示。
  - 安全暂停递归挂起存活子代理（旧宿主通过 `ctx.agents.isOwnedBy`，DSH 0.3 通过持久的 `origin: subagent` 血缘）；暂停期间挡住新回合。
  - 通过 `ctx.commands` 注册 `/pause` 和 `/resume`。
- 浏览器半场：`lib/client.js`
  - 手写 `window.__ModuleLoader__.load` 模块，使用官方 slot：`conversation.input.right` 和 `settings.general.item`。
  - 900 ms 轮询一次当前 Session 状态；页面隐藏时暂停轮询。
  - 不依赖任何额外 npm 包，只用平台内置的 `react`。

## 验证

`npm test` 会跑两套测试：

- `test/host.test.mjs`：默认立即暂停、cancel + 续跑、安全暂停在 `next()` 之前挂起、安全恢复不额外发消息、子代理暂停/恢复、新回合门禁、设置写入、Origin 拦截、强制升级。
- `test/client.test.mjs`：bundle 导出、两个 slot 注册、暂停状态 source 形状。

## 已知限制

- 安全暂停覆盖当前 Agent 及同进程存活子代理；立即暂停会中止当前轮及绑定其上的子代理调用，独立进程或远程 provider 里的子代理无法触达。
- 立即恢复仍然需要一次新的模型请求（重发上下文），因为 provider 的流不可续传；但已完成的步骤不会重跑。
- 安全暂停期间 Agent 状态仍是 `running`（因为同一轮被挂起），按 Stop 或取消会释放挂起并结束该轮。
- 依赖 Web Host 的 `webServer` 和 `agents` 服务，不是 headless/ACP 插件。

## License

MIT
