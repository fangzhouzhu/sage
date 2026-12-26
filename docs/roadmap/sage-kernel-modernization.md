# Sage 2.0 执行计划

基线 dev c9c50cf，工作树干净，Node 24.19。上游报告 tsc 与核心离线 56 项通过。每阶段均需检查差异、独立提交、验证 origin/dev。保留 UI、品牌、账户、对话、权限与日程。

- [x] runtime/chatgptPlanResponses.ts 与 test-chatgpt-plan。按账号和模型原序回放完整工具轮，17*19 回执 323，压缩、跨域与取消不得泄漏推理。
- [ ] runtime/modelGateway、agent、projectAgent、openaiCompatible。SDK 标准协议接入，模拟 HTTP 验证图片、流、工具 ID、模型、用量、结束、取消、超时和 thinking。核对 Ollama、模型发现、任务快照及独立订阅路径，禁止付费降级。
- [ ] tools、rag、ragIndexer 与依赖。Zod 注册和分片兼容回归后移除 LangChain，保留混合检索、索引和引用。
- [ ] runtime/agentRuntime、ToolExecutor、delegation、MCP。共享预算、事件和回执，整批验证、拒绝、取消、恢复、读写冲突及命令网络目录限制。
- [ ] taskScheduler、persistence、projectCheckpoint。SQLite 事务迁移与备份、意图及完成、未知副作用核对、停机刷新、无 UI 调度边界。验证旧计划 ID、历史、筛选、漏跑、预览和开关。
- [ ] modelContext、memory、projectContext。动态预算、保留目标约束和证据、长结果外置、调用配对、隔离及不可信输入测试。
- [ ] package、install-sqlite、preload、主窗口。核对支持版本、ABI、沙箱和构建。仅在隔离 profile 排除 Sage/Centibot 迁移后运行模拟 UI。
- [ ] scripts。typecheck/build 和 runtime、model-settings、chatgpt-plan、messages、projects、recovery、tasks、workbench、knowledge、storage、system、trust。合成代码验证、日报搜索、文档引用、取消恢复及拒绝审批。
- [ ] README、docs/README、technical-architecture 与架构图。核对实际测试和限制、敏感信息、提交与远端一致性。

真实账号、额度、用户目录、真实定时任务及跨平台安装不纳入本地模拟。独立常驻进程、远程 worker、桌面操作与新增原生供应商为后续可选扩展。