# 自主执行与交付验收记录

基线 dev fc204fa。使用 Windows x64 临时配置、合成数据、本机测试窗口和固定模型响应。操作示例见[使用指南](../agent-upgrade.md)。

## 变更记录

| 提交 | 交付与验证 |
| --- | --- |
| 86fd052 | 任务预算和定向修订。错误 JSON 经无工具修复得到 [323]，检查阻塞和停止 |
| 4b563c4 | 项目操作。真实回环页面、指定 WinForms 窗口、输入、点击、PNG、拒绝、停止和跨站拦截 |
| 1cf9796 | 结果评测。独立核对表达式、汇总数字、引用、写出的 Markdown、恢复回执和浏览器步骤 |
| 1c1f06b | 专业子任务。角色、读写范围、本地模型、证据与父运行审核 |
| 35c0368 | 本机任务监控。计划界面、去重、暂停、次数与游标 |
| f0c0de7 | 确认式记忆和检查点写失败保护。工作区入口、作用域、过期、拒绝不可信输入 |
| b66a8c9 | 资料空间。实际文件读写、版本恢复、只读预览及恶意包拒绝，界面测试使用模拟 IPC |
| b243dc8 | 自动召回前核验本地模型来源。补测云端别名、嵌入模型和 /operate 项目命令 |

## 命令与结果

完整入口为 `npm run verify`。本轮按阶段分组执行 typecheck、build、全部 32 个 test:* 脚本或等价子命令及五组 evals，均通过。加固召回后复跑 typecheck、build、test:system、test:readiness、test:entry、test:worker、test:projects、test:coding-p2 和 test:operate。单项可用 `npm run test:delivery` 等命令复现。界面回归包括定时计划、工作区、导航和隔离启动。操作测试要求 Windows、Edge 和 .NET Framework，使用专用窗口，不连接个人浏览器。

| 评测 | 本轮结果 |
| --- | --- |
| evals:kernel | 7/7，恢复 1/1 |
| evals:outcomes | 首轮 5/6，最终 6/6，一次预设失败修复 1/1 |
| evals:coding | 30/30 |
| evals:engineering | 120/120，报告首轮比例 81.25%，修复比例 100%，520 次模拟调用，141833 ms |

固定响应只检验执行和验收逻辑，不能推断真实模型质量或速度。浏览器评测只回放符合预期的步骤，编码表达式通过白名单和多组输入检查。真实推理未验证，本机未发现可用 Ollama，回环 11434 端口拒绝连接。安装并确认非云端模型后，可在 PowerShell 运行下列命令，将占位值换成已安装的完整名称。

```powershell
$env:SAGE_EVAL_MODEL = '本机模型名称:标签'
npm run evals:outcomes -- --live
```

查看 `out/outcomes-ollama.json` 或 `out/outcomes-fixture.json`。每题最多两次，记录请求模型、实际返回模型、耗时和可用输入输出 token。未知用量留空，费用不估算。未使用付费接口和真实账号。

## Windows 发布边界

使用 electron-builder --win --dir --publish never，本地 Electron 45.8.2，禁用签名与可执行文件编辑。通过 `node scripts/probe-worker.mjs <win-unpacked目录>` 核验原生模块。将两个不同版本的目录分别设为 SAGE_TEST_PACKAGE_A 与 SAGE_TEST_PACKAGE_B，运行下列命令。

```powershell
node --test --test-name-pattern='old worker' scripts/test-task-process.mjs
```

旧 Worker 保持租约，新版本在迁移前被拒绝。旧进程退出后重新启动，保留原事件，到期槽只执行一次。两个目录包的 Worker 实际执行 SELECT sqlite_version() 均为 3.54.1。此项覆盖目录包进程交接，未运行真实安装器、自动升级、签名、其他系统安装或远程 CI。
