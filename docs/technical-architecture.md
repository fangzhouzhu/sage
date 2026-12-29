# Sage 技术架构

[文档导航](README.md) · [权限边界](agent-permissions.md) · [可靠性与恢复](system-reliability.md)

适用 `dev` 分支的 Sage 2.0 内核。Sage 是本地优先的 Electron 桌面应用。主进程管理模型、文件、审批和持久化。渲染进程维护界面与交互状态，通过预加载脚本调用主进程。

## 进程与模块

```mermaid
flowchart TD
  UI["React 界面"] <-->|"electronAPI"| Bridge["Preload"]
  Bridge <-->|"IPC"| Main["Electron 主进程"]
  Main --> Chat["会话与请求路由"]
  Main --> Tasks["任务队列与定时计划"]
  Main --> Storage["会话、配置与备份"]
  Chat --> Docs["附件解析与知识库检索"]
  Chat --> Project["项目 Agent 与检查点"]
  Chat --> Kernel["Sage Agent Kernel"]
  Project --> Kernel
  Tasks <-->|"请求 ID、顺序号、回执"| Worker["本机 taskWorker 子进程"]
  Worker --> Kernel
  Worker --> Alarm["定时唤醒"]
  Worker --> Lease["配置目录独占锁"]
  Project -->|"/codex 显式确认"| Review["独立 App Server 文本审查"]
  Kernel --> Models["模型协议与上下文预算"]
  Models --> SDK["AI SDK · Ollama /v1"]
  Models --> Native["原生 Ollama /api/chat"]
  Models --> Online["在线兼容协议 / 订阅 Responses"]
  Kernel --> Tools["审批、工具执行与回执"]
  Tools --> Plugins["内置工具 / MCP / 项目工具"]
  Worker --> Store["tasks.sqlite + JSON 兼容副本"]
  Storage --> SQLite["SQLite"]
  Storage --> Files["JSON 与本机文件"]
  Docs --> DB["LanceDB"]
```

| 入口 | 主要职责 |
| --- | --- |
| [App.tsx](../src/renderer/src/App.tsx) | 加载会话、管理输入与流式回复、切换项目和主视图 |
| [预加载脚本](../src/preload/index.ts) | 暴露 `window.electronAPI`，封装 IPC 调用与事件订阅 |
| [主进程入口](../src/main/index.ts) | 窗口、生命周期、聊天请求、模型与工具调度、本机 Agent 服务 |
| [请求路由](../src/main/routing.ts)与[模型调用](../src/main/agent.ts) | 决定是否使用工具、技能、资料或高级模型，处理模型响应 |
| [项目执行](../src/main/projectAgent.ts) | 组织项目读取、编辑、命令、验证和恢复 |
| [任务宿主](../src/main/taskRunner.ts) | 管理任务队列、持久化、执行与状态通知 |

主窗口开启 `contextIsolation`，关闭 `nodeIntegration`，其 `sandbox` 设置为 `true`。Electron 45 使用异步剪贴板接口。`better-sqlite3` 13 通过 Node-API 载入，安装时运行内存事务验证，打包时解包原生模块。项目命令隔离和 HTML 静态预览有各自的执行边界，详见[操作审批与文件访问](agent-permissions.md)。

## 一次对话如何执行

1. 输入区提交会话 ID、当前问题、附件和选择项。主进程从会话元数据取得项目、知识库与智能体信息，确定工作目录、记忆和工具范围。
2. 主进程用 `chatRequests` 按会话 ID 登记控制器和接收事件的窗口。不同会话可以并发生成，同一会话已有请求时拒绝重复启动。停止操作按会话取消，应用退出时处理全部活动请求。
3. [历史整理](../src/shared/chatContext.ts)在默认 24,000 字符预算内按问题整理近期消息，长历史为目标、约束和相关问题预留约 18% 空间。无查询的兼容入口仍采用 6 条近期消息和 8 条摘录。当前问题、系统指令与工具交换另行处理。历史截取不改写数据库中的原始消息。
4. 主进程先处理恢复命令、仅重试回答、MCP 等专用请求，再根据项目、附件、知识库、技能和工具意图选择执行路径。文本增量、工具调用、结果、模型信息和结束事件返回对应会话。
5. 渲染进程在生成期间定期保存已有内容，结束后保存最终状态。支持的回复可查看当次上下文、历史版本和引用快照。仅重试回答时关闭工具，避免再次执行先前操作。

### 模型选择与执行路径

[模型设置](../src/renderer/src/components/ModelSettings.tsx)和聊天框的模型切换会同时更新 `chat`、`agent`、`rag` 三项。运行时保留三个字段，用来区分调用场景。知识库向量模型由[检索设置](../src/renderer/src/components/RetrievalSettings.tsx)单独管理。微信通道也可指定自己的聊天模型。

| 场景 | 主进程行为 |
| --- | --- |
| 普通聊天 | 沿用聊天上下文和模型，按需使用工具及[交付检查](../src/main/runtime/chatDelivery.ts)，不进入定时任务队列。 |
| 普通文档附件 | 本机解析并选取文字，交给聊天模型。也选中知识库时可补充检索片段。 |
| 知识库问答 | 通常走 `rag` 路径。显式选择知识库且带图片时使用聊天模型并检查视觉能力。无结果时按策略提示或回退。 |
| 项目会话 | 在已授权目录内执行项目流程，附件和绑定资料作为参考，文件操作受项目权限约束。 |
| 定时任务 | 由独立工作流推进，保留任务状态、执行回执及成果验收记录。 |

### 协议与上下文边界

[模型网关](../src/main/runtime/modelGateway.ts)管理连接、取消、活动超时和能力探测。[标准适配器](../src/main/runtime/standardModel.ts)调用 AI SDK Provider v4 的 `doGenerate`，用于 Ollama 工具聊天。SDK 只收工具定义，回传调用 ID、参数、可见文本、实际模型、用量和结束原因。工具执行仍经过 Sage。项目需要 `num_ctx` 与 `num_predict`，走[原生流](../src/main/runtime/nativeOllama.ts)。图片和直接文本沿用本地流。在线流、模型发现和供应商特有的思考参数由现有兼容适配器处理。

[订阅 Responses](../src/main/runtime/chatgptPlanResponses.ts)以 `store:false` 请求。完整工具轮按原序保留在主进程 WeakMap，以原调用对象、参数签名、账号引用和请求模型匹配。只有全部回执配对才回放。切换身份、重启或序列化后不会带出加密推理。未将订阅路由接到普通计费 API。

[上下文管理](../src/main/runtime/modelContext.ts)为工具定义和输出预留预算，沿用项目的窗口估计。本地默认 32,768，部分在线系列 128,000，其他 65,536。估算值不代表供应商实际限制。工具聊天、项目和定时任务在发送前按需压缩，优先保留目标、约束和带来源的片段，整组淘汰旧工具轮。任务长结果保留在工作流回执，发给模型的单条工具结果最多 10,000 字符。个人与项目记忆沿用手动开关。附件、网页与历史记录只作材料，执行权限始终由主进程检查。

## 附件、知识库与引用

[普通附件](../src/main/rag.ts)在本机提取文字，按问题关键词或采样选取片段，附件合计使用 48,000 字符预算。文件解析不要求安装向量模型。在线回答会把选取的内容发送到相应模型服务。

知识库面向长期复用，读写分为三个阶段。

1. [元数据仓库](../src/main/ragRepository.ts)记录来源、文件副本、哈希、处理状态和索引版本。[入库流程](../src/main/ragIndexer.ts)负责解析、切片与批量写入。重新添加更新后的源文件可以更新副本，重新索引只处理已保存的副本。
2. [索引存储](../src/main/ragStore.ts)使用 LanceDB。默认建立关键词索引，可选[嵌入服务](../src/main/ragEmbeddings.ts)。嵌入失败时回退关键词索引。重建先写新一代索引，成功后切换活动版本，失败时保留旧版。
3. [检索器](../src/main/ragRetriever.ts)按当前有效索引分组。向量配置匹配且查询成功时，向量相似度占 70%，关键词分数占 30%。不匹配、离线或向量查询无命中时读取文本进行关键词检索，随后排序和去重。

[引用面板](../src/renderer/src/components/EvidencePanel.tsx)展示回答时保存的片段与版本。定位原文件看到的是磁盘当前内容，可能与快照不同。

## 工具、项目与任务

[执行内核](../src/main/runtime/agentRuntime.ts)处理参数校验、授权、缓存、重复请求、调用预算和回执。每个新工具回执包含 `runId`、`stepId`、`attempt`、`callId`、`status`、`timestamp` 和只含工具名称与轮次的 `payload`。旧回执允许缺少新增字段。不同操作的去重规则不同。项目读取可以复用结果，写入和重复失败的操作可能被直接跳过。需审批的请求由主进程与界面协调，聊天使用常规审批设置，定时任务使用任务审批设置。

项目执行使用[变更记录](../src/main/runtime/codeChanges.ts)、[验证计划](../src/main/runtime/projectVerification.ts)和[检查点](../src/main/runtime/projectCheckpoint.ts)。恢复时核对原有结果、权限和文件版本。工作树按会话隔离，直接编辑同一主目录的会话共享磁盘变更。

[定时计划](../src/main/runtime/automation.ts)按本机时间触发任务。[调度器](../src/main/runtime/taskScheduler.ts)控制并发，[任务工作流](../src/main/runtime/taskWorkflow.ts)记录阶段、待执行操作和结果。任务中断后的处理见[任务执行流程](general-task-engine.md)。[资料空间](../src/main/runtime/outputs.ts)汇总任务、项目差异、图片及工具确认的文件。

## 本机存储与外部服务

[数据位置](../src/main/runtime/dataLocation.ts)默认指向 Electron `userData` 下的 `ai-agent` 目录。选择新位置并完成迁移后，以新目录为准。通过「设置 → 数据与存储」查看实际位置。

| 数据 | 实现与位置 |
| --- | --- |
| 会话、消息与项目检查点 | [SQLite 会话库](../src/main/database/conversations.ts)使用 `conversations.sqlite`，会话搜索使用 [FTS5](../src/main/database/search.ts) |
| 当前会话、模型配置、智能体 | [存储模块](../src/main/storage.ts)管理 `active.json`、`settings.json`、`agents.json` 等文件 |
| 知识库 | `rag/knowledge-bases.json`、`rag/documents.json`、`rag/files/` 和 `rag/vectors/` |
| 定时任务 | [任务宿主](../src/main/taskRunner.ts)通过[任务库](../src/main/database/tasks.ts)在 `tasks.sqlite` 事务中保存任务、工作流、执行意图与回执，另写 `tasks.json` 兼容副本 |
| 定时计划和 MCP 配置 | 保存在应用配置目录，与可迁移的业务数据分开 |

模型调用、嵌入服务和联网工具各自决定哪些内容离开本机。使用本地聊天模型时也要检查向量服务和工具配置。[OpenClaw 接口](openclaw-sage-agent.md)只监听本机回环地址，使用独立的令牌和工具范围。备份、凭据与诊断的具体保护范围见[系统可靠性](system-reliability.md)。


## 执行协议与边界

聊天、项目、子任务和后台工作流使用 [AgentRuntime](../src/main/runtime/agentRuntime.ts) 推进轮次，跟踪推理开始、进度、结果、异常与工具回执。场景自行规定预算、审批上下文和验收。内核事件带运行、步骤、尝试、时间和状态，工具事件另带调用 ID。每个运行的内存视图最多保留 128 条。进程内诊断通道 `sage.kernel.run` 和 `sage.kernel.model` 不上传数据。模型通道仅汇报身份、长度、状态、耗时和供应商返回的计数，缺失用量不按零收费处理。不同供应商仍有独立的能力探测、思考参数与传输实现。

[子进程](../src/main/taskWorker.ts)执行通用任务的阶段循环、到期唤醒与存储写入。[宿主](../src/main/runtime/taskProcess.ts)保留账户、模型、权限、证据、文件交付及计划槽认领。编码计划、项目和演示文稿的专用执行逻辑仍由桌面端协调。子进程只能通过当前运行的回调访问工具，调用参数必须匹配已提交的意图。订阅模型的不透明回放绑定留在主进程内，按当前运行的原始调用重新关联。主进程重启后不会从磁盘重建加密推理。

[任务规格](../src/main/runtime/taskSpec.ts)从原始要求和策略构建。规划、工作、综合、核查、交付、验收依次依赖前一阶段，核查失败可在预算内返工。规格保存目标、范围、计划、来源、回执索引、交付路径和判定。界面沿用既有状态和验证标记，规格另区分部分完成。无通用自然语言子任务依赖推断。

记忆由用户手动编辑、关闭或清空。项目按 ID 和根目录隔离，个人偏好在本地共享。按问题对行排序，每类最多取 1,200 字。为避免跨在线账户自动传输，任何在线路由配置均停止自动附加。显式选择附件或知识库仍遵循当前模型设置，向量服务单独配置。知识库按原混合分、短语和查询词命中重排，保留文档版本、块 ID 和块内命中位置。该位置不等同于原文页码。

## 自主执行与交付路径

```mermaid
flowchart TD
  UI[对话、项目、定时任务] --> Main[主进程权限与会话上下文]
  Main --> Run[任务执行器与 TaskSpec]
  Run --> Check[回执、引用与格式验收]
  Check -->|可修复且预算充足| Run
  Check -->|通过或阻塞| History[状态、证据和成果]
  Main --> Projects[项目命令]
  Projects --> Roles[专业角色与模型网关]
  Projects --> Approval[逐步审批]
  Approval --> Target[独立网页或指定窗口]
  Main --> Monitor[计划与本地条件检查]
  Monitor --> Worker[持久化 Worker]
  History --> Delivery[资料空间版本与另存]
```

- 任务通过检查点保留请求计数、耗时和工具回执。格式修复关闭工具，证据缺口允许有限补查。项目沿用代码验证和工作树检查点。聊天继续使用现有路由。
- 项目命令由项目权限与审批共同约束。角色共享模型网关，按文件和角色限制上下文。操作方案由 runtime/operate.ts 校验，Windows 控件通过随包分发的 WindowStep.cs 调用。
- 自动召回在当前请求的 AsyncLocalStorage 内生效。先检查供应商和回环地址，再通过 Ollama /api/show 验证模型来源。元数据不完整时省略记忆。嵌入服务与本地配置不匹配时不自动关联知识库。
- runtime/delivery.ts 从现有成果引用解析文件与版本，主进程检查权限和文件内容。渲染层不能通过自报来源获得任意文件访问权。支持范围见[使用说明](agent-upgrade.md)。
