# Sage 2.0 执行计划

基线 dev c9c50cf，工作树干净，Node 24.19。上游报告 tsc 与核心离线 56 项通过。每阶段均需检查差异、独立提交、验证 origin/dev。保留 UI、品牌、账户、对话、权限与日程。

- [x] runtime/chatgptPlanResponses.ts 与 test-chatgpt-plan。按账号和模型原序回放完整工具轮，17*19 回执 323，压缩、跨域与取消不得泄漏推理。
- [x] runtime/modelGateway、agent、projectAgent、openaiCompatible。SDK 标准协议接入，模拟 HTTP 验证图片、流、工具 ID、模型、用量、结束、取消、超时和 thinking。核对 Ollama、模型发现、任务快照及独立订阅路径，禁止付费降级。
- [x] tools、rag、ragIndexer 与依赖。Zod 注册和分片兼容回归后移除 LangChain，保留混合检索、索引和引用。
- [x] runtime/agentRuntime、ToolExecutor、delegation、MCP。共享预算、事件和回执，整批验证、拒绝、取消、恢复、读写冲突及命令网络目录限制。
- [x] taskScheduler、persistence、projectCheckpoint。SQLite 事务迁移与备份、意图及完成、未知副作用核对、停机刷新、无 UI 调度边界。验证旧计划 ID、历史、筛选、漏跑、预览和开关。
- [x] modelContext、memory、projectContext。动态预算、保留目标约束和证据、长结果外置、调用配对、隔离及不可信输入测试。
- [x] package、install-sqlite、preload、主窗口。核对支持版本、ABI、沙箱和构建。仅在隔离 profile 排除 Sage/Centibot 迁移后运行模拟 UI。
- [x] scripts。typecheck/build 和 runtime、model-settings、chatgpt-plan、messages、projects、recovery、tasks、workbench、knowledge、storage、system、trust。合成代码验证、日报搜索、文档引用、取消恢复及拒绝审批。
- [x] README、docs/README、technical-architecture 与架构图。核对实际测试和限制、敏感信息、提交与远端一致性。

真实账号、额度、用户目录、真实定时任务及跨平台安装不纳入本地模拟。独立常驻进程、远程 worker、桌面操作与新增原生供应商为后续可选扩展。
## 实施与验收记录

| 阶段 | 结果 |
| --- | --- |
| 3fa1233 | 订阅 Responses 双请求测试覆盖 17 × 19、压缩和账号切换。原调用对象释放后不保留推理。 |
| 93c2e3c | 移除 LangChain 及旧测试替身。AI SDK Provider v4 的标准适配器接入 Ollama 工具聊天。分片器按 4 种参数、5 类文本对照旧实现，20 组文本、分片数与行号一致。 |
| afa6c9e | 任务库一次导入、事务回滚、未决写入、删除不复活、故障隔离和工具回执字段。保留原项目恢复、MCP、授权、调度及委派通道。 |
| 1751bb3、83db0ca | 工作台 IPC 只传判断值，聊天、项目、任务共享上下文预算规则。长任务结果留在工作流回执，发送视图按需缩减。模拟日报通过搜索、读取两篇原文、交付并重载引用。 |
| a526c64 | Electron 45.8.2、内置 Node 24.24.0、ABI 150、better-sqlite3 13.2.0。Windows x64 内存事务、SDK 加载、生产 preload 沙箱与模拟 IPC 通过。 |

在 Windows x64、开发 Node 24.19.0 上运行。Electron 默认下载未及时完成，在独立副本中用镜像压缩包与 npm 包内 SHA-256 清单核对后验证。依赖安装使用忽略生命周期脚本的方式，单独运行了 SQLite 安装检查。未验证全新机器完整安装及发行签名。参见 [Electron 版本周期](https://releases.electronjs.org/schedule)、[剪贴板接口](https://www.electronjs.org/docs/latest/api/clipboard)、[AI SDK 兼容适配器](https://ai-sdk.dev/providers/openai-compatible-providers/custom-providers)。

### 可复核命令

运行 `npm run typecheck`、`npm run build` 和 `node scripts/install-sqlite.mjs`。以下各项用 `npm run test:<名称>` 运行，记录最后通过的结果。基线 56 项只覆盖原核心子集，不能用于推算性能或新增覆盖率。

| 名称 | Node 通过数 | 名称 | Node 通过数 |
| --- | ---: | --- | ---: |
| runtime | 15 | model-settings | 12 |
| chatgpt-plan | 9 | messages | 37 |
| projects | 116 | recovery | 31 |
| tasks | 45 | workbench | 19 |
| knowledge | 17 | storage | 21 |
| system | 100 | trust | 11 |

合计 433 项。另通过 workbench 的 Electron 阶段、sandbox、task-ui、storage-ui、project-activity-ui、navigation-ui（含 composer）。UI 脚本使用临时配置和模拟接口，不启动真实定时计划。项目测试在临时目录验证代码编辑、测试失败修复、取消、审批拒绝与故障恢复。

基线 c9c50cf 的权限测试假设任务默认询问，原代码默认自动，已在基线单独复现。测试显式选择任务询问模式，保留产品默认值。导航断言按 87c6ce8 的无边框项目选择器、单层焦点样式与流式计时更新，未改产品 UI。

### 仍需独立验收

- 真实 ChatGPT 登录、目录、额度、模型调用及各供应商实际能力。离线 HTTP 只验证协议。
- 完整打包、macOS、Linux、Windows ARM64 及真实断电、休眠恢复。未对用户目录执行迁移演练。
- SQLite 仅保障本地事务。外部副作用未知时继续要求核对。任务快照按整批保存，尚无增量存储性能结论。
- 当前仅 Ollama 工具聊天采用 AI SDK 低层适配器。项目原生参数、订阅、其他在线协议保留各自实现。没有新增常驻服务、远程 worker 或自动长期记忆。