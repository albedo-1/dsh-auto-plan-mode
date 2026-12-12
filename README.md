# dsh-auto-plan-mode

DSH 插件：每条开启新回合的用户消息自动进入计划模式，开关按会话保存在输入框工具栏。

> English: [README.en.md](README.en.md)　变更记录：[CHANGELOG.md](CHANGELOG.md)

![输入框工具行里的「自动计划」胶囊](docs/composer.png)

## 安装

两种方式任选其一。

**从 npm**（已发布为 `dsh-auto-plan-mode`，当前版本 0.2.0）：

- `plugin_manager` → `install_bundle`，`target` 填 `dsh-auto-plan-mode`。

**从本地目录**：

- `plugin_manager` → `install_bundle`，`target` 指向本目录的绝对路径；
- 或在「插件」页面用「添加插件」选择本目录。

安装后刷新页面即可看到输入框工具行里的「自动计划」胶囊（紧跟在权限胶囊与计划胶囊之后）。

## 结构

| 文件 | 作用 |
|---|---|
| `index.js` | Host 半侧：`agent/inbox/inserted` 空闲路径、`agent/inbox/claimed` 排队路径、`Config.enabled` |
| `client.js` | Client 半侧：`conversation.input.left` 开关、locale 字典、样式 |
| `cordis.patch.yml` | 插入 `dsh-auto-plan-mode` 行；行 id 即设置命名空间 |
| `locale/*.json` | 插件页标题、说明与详情页路径 |
| `docs/DETAIL.md` | 插件详情页 |

## 行为

- 开关开（默认）：每一条开启新回合的用户消息，插件都会在该回合装配第一个请求之前把 `plan/mode {active:true}` 写进会话日志（`plan-mode` 是官方声明的会话事件，其投影会折叠成计划模式），该回合第一个请求即带计划指引并开放 `exit_plan_mode`。
- 两个钩子覆盖两种投递方式：空闲时靠 `agent/inbox/inserted`；上一条还在执行时排队的消息靠 `agent/inbox/claimed`（驱动领取消息、装配请求之前触发）。
- 开关关：不自动进入计划模式，并同时退出当前会话的计划模式（通过 `/plan off`）；其他会话不受影响。
- 界面是两层：工具行的「自动计划」胶囊只负责开合面板，真正的开关在输入框上方的面板里。
- 回合运行过程中追加的消息（steering）不触发；只有开启新回合的消息才会。刚批准计划后在同一回合里补一句也不会重新进入。
- 计划被批准、`/plan off` 之后不会立刻重新打开；等下一条消息再说。
- 重试（`source.kind === 'retry'`）按人类消息处理，会触发。
- Goal 轮次（`kind: 'goal'`）、定时任务（`kind: 'schedule'`）、子代理会话不触发。
- 支持与其它插件联动：对方开启自己的确认层时可以让本会话退出自动计划，关闭时自动恢复；你手动关掉的不受影响。接口见下一节。
- 开关按会话保存在 profile 的 `plugin-state\dsh-auto-plan-mode\switch-state.json`（插件目录里的旧 `switch-state.json` 首次加载时自动迁移）。
- 不在会话里时，也可以从 `设置 → 插件 → 自动计划模式` 改新会话的默认值。
- 每回合开始前会走一次官方 `/plan` 命令确认模型侧的计划状态：两份状态一致时它是空操作（不写会话日志、不显示任何文字），不一致时才提交。原因见下一节。

## 与其它插件联动

本插件在 `127.0.0.1:28602` 上开了个本地小接口，其它插件可以用它查询或控制某个会话的自动计划开关。典型用途：远程审批一类的插件在自己的确认层开启时，让本会话退出自动计划，避免同一个问题问两遍。

| 请求 | 作用 |
|---|---|
| `GET /state?session=<会话 id>` | 返回 `{"enabled":true}` 或 `{"enabled":false}` |
| `POST /set`，body `{"session":"<id>","enabled":false,"reason":"linked"}` | 改开关；`reason` 填 `linked` 表示这是联动写入的，省略则记为手动 |
| `POST /set`，body `{"session":"<id>","action":"restore-linked"}` | 只撤销联动写入的关闭状态；用户手动关掉的不受影响 |

反向通知由本插件发起：在插件设置里填 `interopNotifyPort`，某个会话开启自动计划时它会向该端口 `POST {"session":"<id>","enabled":false,"wecom":false}`。**不填就完全不发任何请求**，没装对应插件的环境不会被打扰。

## DSH 计划模式的两份状态

官方计划模式有两份状态：界面读折叠后的会话日志，而系统提示里的计划指引读进程内存中一个尚未落盘的退出意图。`exit_plan_mode` 批准后，退出意图要等下一个被接受的 pre-step 才写进日志，回合若立即结束就会漏掉——日志说"开着"、模型却没有计划指引，而插件看到日志是 `true` 便不再动作。把「计划」胶囊点两下能恢复，所以这个故障看起来像是随机的。

本插件不去改 DSH，而是绕开它：在**自动进入计划模式时**执行一次官方 `/plan` 命令，另外在**回合之间**（此时日志已显示处于计划模式）再补一次，把悬挂意图压平。之所以用命令而不是直接调服务：`planMode` 服务在 Agent preset 的 isolate 子作用域里，`ctx.root` / `agent.scope.ctx` / 插件 ctx / `agent.ctx` 四个入口实测都不可见，而 `commands` 是 root 服务，`/plan` 的 handler 里就持有 `set()`。两份状态本来就一致时它是空操作：不写日志、不显示文字。

万一仍遇到「计划胶囊亮着却没有计划约束」，在输入框输入 `/plan` 回车，或点「计划」胶囊退出再点回来即可恢复。

## 卸载

`plugin_manager` → `remove_bundle`。开关字段随条目一起消失，手工计划模式不受影响。
