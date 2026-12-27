# 内核发布验收与变更记录

对应 dev，从 f869cd4 开始。参阅[实施清单](../roadmap/kernel-delivery.md)、[进程图](../technical-architecture.md)和[升级步骤](../system-reliability.md)。

## 本地运行

使用 Node 24、npm 11.17.0，在干净目录执行下列命令。旧版 npm 可能不识别包级安装脚本策略。

```sh
npm ci
npm run verify
```

锁文件不变。npm 的 allowScripts 禁用 better-sqlite3 的隐式 node-gyp 编译和非必需的 lang-core 安装脚本，保留 esbuild、electron-winstaller 和项目 postinstall。缺预构建文件或事务探针失败时安装应报错。不要全局禁用安装脚本。Windows 本机验证使用已下载的 Electron 发行目录作为 ELECTRON_OVERRIDE_DIST_PATH，新建目录仅复制 package.json、package-lock.json 和 scripts/install-sqlite.mjs 后安装 885 个包。未验证空缓存联网下载。

`npm run verify` 顺序运行类型检查、生产构建、所有 test 系列脚本和四组离线评测。单独运行 test:entry、test:worker、test:native 和 test:sandbox 前先构建。入口测试在导入主进程前重定向 appData、userData、会话与常用路径，禁止外部请求和服务监听，检查真实预加载 IPC、空计划及隐藏窗口后的进程锁。不要将真实配置复制进测试目录。

## 本次变更

- 55bd0a0 共用内核轮次、模型调用和工具回执。各入口保留原有交互和审批策略。后台任务可暂停，聊天仍通过停止和项目检查点等已有操作控制。
- b5ba092 本机任务子进程、配置目录独占锁、事务事件、计划跳过或补跑。完全退出后进程结束。
- 63d19df 任务规格、阶段依赖、来源和独立验收。补充检查明确的移动、复制、删除文件命令是否有成功回执。回执仅证明工具曾报告操作成功。文字判断和格式检查不能证明所有内容正确或符合主观要求。
- a6b21e8 历史摘录、手动记忆时间与范围、检索重排和命中位置。未启用自动写入长期记忆。
- 08593f4 模型调用事件和独立的 Codex 文本审查。3b4d76f 发布检查增加 Windows 截图等待、干净安装、隔离入口、打包探针与 CI 矩阵。

## 可选 Codex 文本审查

仅配置可信的独立服务。SAGE_CODEX_BIN 指向官方可执行文件绝对路径，SAGE_CODEX_HOME 指向专用配置目录。不要复用包含私密配置、插件或外部工具的日常目录。默认关闭。项目会话输入 `/codex 待审查内容`，每次确认后向服务提交本条文本。独立服务可能使用其配置的模型和额度。仅本机模式或权限禁止时拒绝请求。

适配器按[官方协议](https://developers.openai.com/codex/app-server/)通过标准输入输出初始化，创建临时只读线程，接收对应轮次的文本增量。命令和文件变更请求均拒绝，未知请求拒绝，停止时尝试中断并关闭进程。临时工作目录不挂载项目。只读模式不是操作系统级文件隔离，需信任外部可执行程序及其配置。未实现自动改写项目、共享 Sage 账户、后台自动调用或服务间计费切换。使用本机 CLI 0.180.0-alpha.5.1 导出协议结构，交互以模拟服务验证，未验证实际登录、额度或模型目录。

## Windows 验收

本次分组运行脚本。以下计数包含套件间重复测试，不能与基线 433 项部分测试直接相减。

| 检查 | 结果 |
| --- | --- |
| 类型检查、生产构建 | 均通过 |
| 30 个 test 脚本 | 逐组通过，含 542 个 Node 测试通过记录及独立 UI、IPC 和原生探针 |
| npm run evals | 路由、模拟调用、附件引用和无证据拒答通过 |
| npm run evals:kernel | 7/7，故障后恢复 1/1。每次成功模拟响应固定报告 12 tokens，用于验证计量，真实用量未知 |
| npm run evals:coding | 固定 SSE 回放 30/30 |
| npm run evals:engineering | 固定 SSE 回放 120/120，样例耗时合计 151,760 毫秒，模拟模型调用 520 次。首轮通过率 81.25%，修复率 100% |
| SQLite | Electron 45.8.2，ABI 150，better-sqlite3 13.2.0。开发及 Windows 未签名目录包 Worker 实际查询均为 3.54.1 |

工程回放包含故意注入的失败。以上计数衡量固定输入下的实现行为。实际模型质量、主观完成度、服务稳定性和费用需要另行评测。Ollama 回环服务不可用，未运行 live 模式，未使用 ChatGPT 账户或付费 API。

## 打包和交接复现

```powershell
npm run build
npx --no-install electron-builder --win --dir --publish never
node scripts/probe-worker.mjs dist/win-unpacked
npm run test:worker
```

本次使用两份不同构建的 Windows 目录包执行交接模拟，两端均报告 SQLite 3.54.1，保留 1 条事件、同一槽分发 1 次。两份构建使用相同的租约协议。复现时可将 SAGE_TEST_PACKAGE_A 和 SAGE_TEST_PACKAGE_B 分别设为两份 win-unpacked 的绝对路径，再运行 test:worker。交接场景会从各自的 Sage.exe 启动 ASAR 内的任务入口。测试只创建临时配置与模拟计划，旧进程占用期间新版必须在加载任务库前失败。释放后检查持久化事件及同一时间槽只分发一次。该测试模拟升级顺序，未执行安装器替换、签名或真实自动更新。Windows 目录包本机使用已有 Electron 发行目录并关闭签名和可执行文件编辑。线上 CI、macOS 和 Linux 包尚未验证。
