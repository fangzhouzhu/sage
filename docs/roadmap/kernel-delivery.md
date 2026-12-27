# Sage 执行与交付改造

基线 dev f869cd4。原目录干净，旧版 433 项是部分套件，不能作为性能基线。所有自动化使用临时目录，禁止真实账户、密钥、计划、付费调用和用户数据目录。各阶段需在检查后提交，最终核对 origin/dev。

- [x] 1 · AgentRuntime、agent、projectAgent、taskWorkflow、delegation。共用轮次和模型步骤、暂停取消、预算与脱敏事件，测试失败、重复写入与恢复。
- [x] 2 · database/tasks、taskRunner、automation。独立本机进程、持久事件、任务租约、窗口关闭、崩溃、重复槽、错过策略、旧数据与未决操作测试。保留主进程权限及凭据边界。
- [x] 3 · TaskSpec。目标、约束、预算、步骤依赖、证据和验收。无产物或无证据不得声称成功，测试阻塞与部分完成。
- [x] 4 · chatContext、memory、ragRetriever。分层预算、按需召回、编辑删除和隔离，测试来源与检索排序。
- [x] 5 · modelGateway、Codex App Server。保留原供应商、订阅回放与审批边界，测试能力、事件、取消、用量和协议。
- [ ] 6 · scripts、CI、锁文件。干净安装、原生模块及隔离入口、全量测试和合成评测，列出未验证的真实推理与平台。
- [ ] 文档与发布。README、技术架构、迁移、可靠性、测试与变更记录，复核差异、提交及远端。
