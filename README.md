<p align="center">
  <img src="build/icon.png" width="80" alt="Sage 标志">
</p>

<h1 align="center">Sage</h1>

<p align="center"><strong>本地优先的桌面 AI 工作台</strong></p>
<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#使用场景">使用场景</a> ·
  <a href="docs/user-guide.md">使用指南</a> ·
  <a href="docs/agent-permissions.md">工具权限</a> ·
  <a href="docs/README.md">文档导航</a>
</p>

用 Sage 阅读文档、修改本地项目，或把每周都要做的工作设成定时任务。你可以用 Ollama 在本机推理，也可以接入兼容 OpenAI 的在线服务。日常对话、Agent 任务和知识库问答共用界面选定的模型。知识库的向量检索服务可单独配置。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-dark.png">
  <img src="docs/screenshots/project-light.png" alt="Sage 项目对话，展示添加文章搜索的需求、测试摘要和三个文件的增删行数">
</picture>

*项目对话中可以逐个查看文件变更，确认差异后再决定是否撤销。本文截图使用示例项目和模拟数据。*

## 快速开始

### 1. 从源码启动

以下说明对应 `dev` 分支（Sage 2.0 内核改造）。准备 Node.js 22.13 或更高版本（推荐 24 LTS）、npm 11.17.0 和 Git，在终端运行以下命令。

```bash
git clone --branch dev https://github.com/fangzhouzhu/sage.git
cd sage
npm ci
npm run dev
```

### 2. 连接模型

打开 **设置 → 模型设置**，任选一种方式开始。

| 方式 | 配置步骤 |
| --- | --- |
| 本地推理 | 安装并启动 Ollama，在另一个终端运行 `ollama pull qwen2.5:3b`，然后在 Sage 中选择该聊天模型。 |
| 在线服务 | 点击「新增配置」，填写兼容 OpenAI Chat Completions 的接口地址和 API Key，点击「获取模型」，保存后选择模型。使用这种方式无需安装 Ollama。 |

### 3. 试一次文档问答

点击 **新对话**，添加本仓库的 [PRODUCT.md](PRODUCT.md)，然后发送下面的问题。

> 根据这份文档，Sage 面向哪些用户？请为每类用户举一个使用场景，并区分原文描述和你的推断。

普通附件在本机解析，提问时会把选取的文字交给聊天模型。经常查阅的资料可以从 **更多 → 知识库** 导入，默认使用本地关键词检索，无需下载向量模型。

## 使用场景

| 你想做什么 | 从哪里开始 | 可以这样问 |
| --- | --- | --- |
| 熟悉代码库 | 在侧栏「项目」旁点 ＋，选择本地目录 | 只读检查这个项目，列出启动入口、主要模块和测试命令。 |
| 修改功能 | 在项目对话中选择审批方式，完成后打开「查看变更」 | 给文章列表加一个搜索框，按标题和标签筛选，再补上测试。 |
| 对照长期资料 | 在对话中选中知识库，或把知识库绑定到项目 | 对照两版需求文档，列出新增、删除和仍需确认的条目。 |
| 复用工作方法 | 在「更多 → 插件中心 → 技能」创建技能或导入 `SKILL.md` | 把会议记录整理成决策、负责人和截止日期，缺失信息标为待确认。 |

### 把重复工作交给任务中心

在 **任务中心 → 新建 → 新建计划** 设置每小时、每天或每周执行的任务。比如每周五整理一次开发周报，在「定时计划」查看下次运行时间，任务启动后可查看结果、执行记录和验收情况。生成的报告和文件也能在 **资料空间** 搜索、预览和收藏。

![深色模式下的任务中心，左侧为任务列表，右侧展示开发周报、下周计划和成果验收状态](docs/screenshots/tasks.png)

定时任务需要客户端保持运行，可以最小化到托盘。遇到需要确认的操作或中断的任务，到「需处理」查看并继续。

### 继续上次的工作

不同对话可以同时生成回复。遇到中断时，在项目对话输入 `/checkpoint` 查看记录，核对文件后用 `/resume` 继续。阅读文档时，点击回答中的引用编号可核对当时的原文快照。更多操作见[使用指南](docs/user-guide.md)。

## 数据与权限

- **本机保存**　会话、知识库和配置保存在本机。在「设置 → 数据与存储」查看目录、迁移数据或导出备份。备份包含正文和文件，未加密。
- **联网范围**　在线模型会收到请求中的对话、附件摘录或显式选取的检索片段。仅当聊天、Agent、检索模型均使用回环地址的 Ollama 时，才自动附加启用的手工记忆和项目知识库。在线向量服务会收到待索引的文档片段和检索问题。联网工具也会访问外部服务。
- **操作审批**　在聊天框或「设置 → 权限审批」选择审批方式。终端命令和 MCP 工具可能修改项目外的数据，执行前请核对参数。详见[工具权限与文件保护](docs/agent-permissions.md)。

## 自主执行与交付

任务验收失败时可分开修正格式或补充证据。项目支持 `/delegate` 专业分工和默认关闭的 `/operate` 受控交互。定时计划可监控本机任务结果，工作区的记忆页支持确认用户偏好。资料空间支持受限的 Office 正文预览和副本版本管理。参阅[设置与使用步骤](docs/agent-upgrade.md)及[实测范围](docs/testing/agent-upgrade.md)。

## 开发与验证

Sage 使用 Electron 45、React 和 TypeScript。主窗口启用沙箱。Sage Agent Kernel 管理工具授权、执行预算、回执和恢复。Ollama 工具聊天通过 Vercel AI SDK 的 OpenAI 兼容接口连接本机服务，项目和图片保留原生接口。在线模型沿用已选配置，ChatGPT 订阅与 API Key 分开，订阅失败不会切换计费接口。

对话和后台任务分别使用 SQLite，知识库索引使用 LanceDB。首次访问任务时导入旧 `tasks.json`，后续保留兼容副本。升级前请退出正在运行的开发实例并备份数据，再执行 `npm ci`。安装脚本会在 Electron 中验证内存数据库。任务只在桌面应用运行时推进，异常中断后需要核对未确认的写入。

任务工作流和检查点写入由本机子进程处理。关窗后 Sage 留在托盘，完全退出、休眠或关机期间无法执行。计划可选择默认迟到超过 90 秒跳过，或恢复时补跑一次。遇到旧进程占用时请先退出旧版，保留原数据。

可选的项目命令 `/codex 审查文本` 需独立配置并逐次确认，可能消耗该服务额度。详见[安装、验收与变更记录](docs/testing/kernel-release.md)。

参阅[架构与数据流](docs/technical-architecture.md)和[实施清单与测试范围](docs/roadmap/sage-kernel-modernization.md)。

| 命令 | 用途 |
| --- | --- |
| `npm run verify` | 顺序执行类型检查、构建、全部 test 脚本和固定响应评测 |
| `npm run dev:inspect` | 启动开发环境并调试主进程 |
| `npm run typecheck` | 检查主进程与渲染进程的 TypeScript 类型 |
| `npm run test:runtime` / `npm run test:chatgpt-plan` | 离线模型协议、调用配对、权限和恢复 |
| `npm run test:tasks` / `npm run test:recovery` | 日报证据、任务迁移与中断核对 |
| `npm run build` 后运行 `npm run test:sandbox` | 以隔离配置检查编译后的预加载脚本与模拟 IPC |
| `npm run test:projects` / `npm run test:changes` | 验证项目执行、权限、文件变更与撤销 |
| `npm run test:workbench` | 验证工作区、MCP 和定时任务 |
| `npm run build` / `npm run preview` | 构建应用并预览产物 |
| `npm run dist:win` / `npm run dist:mac` / `npm run dist:linux` | 按目标平台打包 |

- **开发参考**　[技术架构](docs/technical-architecture.md) · [系统可靠性](docs/system-reliability.md) · [OpenClaw 接入](docs/openclaw-sage-agent.md)
- **编码能力**　[开发路线图](docs/roadmap/coding-agent-roadmap.md) · [交付进度](docs/roadmap/agent-delivery-roadmap.md) · [编码评估](evals/coding/README.md)
- **产品与设计**　[产品定位](PRODUCT.md) · [设计规范](DESIGN.md) · [产品评审](docs/archive/agent-product-review-2026-10.md)

修改[品牌图标源文件](src/renderer/src/assets/brand/sage.svg)后，运行 `npm run icons:generate` 更新各平台图标。
