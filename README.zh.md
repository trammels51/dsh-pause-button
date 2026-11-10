# dsh-pause-button

[English](README.md) | 中文

输入框右侧的一枚极简暂停/恢复按键，加上 `/pause`、`/resume` 两个命令。

![暂停按键设计预览](preview/pause-button.png)

按钮 **28 × 28 px，纯图标、无边框**，继承输入框工具行的文字色。运行中保持 68% 不透明度；已暂停只使用一处低饱和蓝色；安全暂停等待期间竖条轻微呼吸；没有运行任务时淡出到 26%。位置是 `conversation.input.right`，就在发送键左侧。

## 暂停语义

### 安全暂停（默认，`safe` / `wait`）

- 当前步骤（包括正在跑的工具、模型请求）**不会被打断**。
- 当前步骤结束后，在下一个 `agent/pre-step` 边界把这一轮挂起。
- 恢复时放行同一个 `pre-step` 决策，**原地继续同一轮**；已经完成的步骤不会重跑，也不会额外插入用户消息。
- 如果任务在到达下一个边界前就自己结束了，会报告“没有进入暂停点”，不会假装暂停。

### 强制暂停（`force` / `stop`）

- 立即 `agent.cancel({ kind: 'user' }, { keepInbox: true })`，中断当前步骤，但保留已完成历史。
- 恢复时发**一条**续跑提示，让模型基于现有历史从断点继续。
- 因此强制恢复会留下一条可见的 user 消息；安全恢复不会。

## 安装

需要 DSH `0.2.2-rc.1` 到 `0.2.x`。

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
| `/pause` | 按设置里的默认粒度暂停 |
| `/pause force` / `/pause stop` | 本次强制暂停，覆盖默认设置 |
| `/pause safe` / `/pause wait` | 本次安全暂停，覆盖默认设置 |
| `/pause status` | 显示当前阶段、当前方式、默认方式 |
| `/pause resume` | 等同 `/resume` |
| `/resume` | 恢复挂起的任务 |

`/pause force` 也会把正在等待的安全暂停升级为强制暂停，而不是空操作。

## 设置

打开 **设置 → 通用 → 暂停粒度**：

- **安全（wait）**：等当前步骤跑完再暂停，可原地继续。
- **强制（stop）**：立即停止当前步骤，恢复时从断点续跑。

设置持久化在 `$DSH_HOME/dsh-pause.json`。按钮和裸 `/pause` 都跟随它；`/pause force` 只覆盖这一次。

## 实现

- Host 半场：`lib/index.js`
  - 注册 `/dsh-pause/state`、`/pause`、`/resume`、`/config` 路由。
  - 在 `agent/pre-step` 上实现安全挂起；在 `agent/status` / `agent/disposed` 上收敛状态。
  - 通过 `ctx.commands` 注册 `/pause` 和 `/resume`。
  - 状态按 Session 隔离，配置写入 `$DSH_HOME/dsh-pause.json`。
- 浏览器半场：`lib/client.js`
  - 手写 `window.__ModuleLoader__.load` 模块，使用官方 slot：`conversation.input.right` 和 `settings.general.item`。
  - 900 ms 轮询一次当前 Session 状态；页面隐藏时暂停轮询。
  - 不依赖任何额外 npm 包，只用平台内置的 `react`。

## 验证

`npm test` 会跑两套测试：

- `test/host.test.mjs`：安全挂起/原地恢复、强制 cancel、续跑提示、设置写入、Origin 拦截、空闲拒停，以及从安全暂停升级为强制暂停。
- `test/client.test.mjs`：bundle 导出、两个 slot 注册、暂停状态 source 形状。

真实 GUI 集成：让子代理执行 `sleep 8`，安全暂停在工具结束后挂在下一个 `pre-step`，恢复后同一轮继续并正常完成。

## 已知限制

- 只暂停当前 Agent 本身；它派生的 subagent 不会自动一起暂停。
- 安全暂停期间 Agent 状态仍是 `running`（因为同一轮被挂起），按 Stop 或取消会释放挂起并结束该轮。
- 强制恢复会插入一条可见的续跑消息；这是为了在没有可恢复的挂起调用时，让模型知道“从断点继续”。
- 依赖 Web Host 的 `webServer` 和 `agents` 服务，不是 headless/ACP 插件。

## License

MIT
