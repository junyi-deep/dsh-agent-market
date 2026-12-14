# DSH Agent Market 实现方案

Agent Market 运行在 DSH 内，统一管理本机 DSH、Claude Code、Codex、OpenCode 和 Pi。首版目标平台为 macOS 和原生 Windows。项目级从当前 DSH Workspace 或手动选定的目录进入。MCP 与 Skills 进入统一资产库，再按 Agent 和范围发布。插件使用 Agent 原生机制。提示词同时提供模板库和指令文件的差异预览。

## 首版功能

| 功能 | 首版交付 | 从 CC Switch 复用 |
| --- | --- | --- |
| MCP | 从现有配置导入、粘贴 JSON／TOML 或自建 stdio、Streamable HTTP 条目。按目标和范围发布、停用或移除，显示来源、覆盖关系、配置状态以及有依据的运行状态。 | 复刻跨 Agent 发布流程、转换规则、局部更新与冲突处理。移植五个目标有关的原生配置夹具。 |
| Skills | 扫描本机技能并导入目录，保留整个技能包。支持从 Git 仓库指定目录和版本导入，预览后安装、更新、移除插件管理的副本。 | 复刻统一库与多目标同步。复用来源定位、版本校验、目录同步和冲突判断的用例。 |
| 插件 | 显示已安装、声明来源和当前状态，支持各 Agent 原生的来源浏览、添加、启停、更新和卸载，按版本展示实际可用动作。 | 移植 Claude Code、Codex、Pi 的 CLI 输出解析规则和夹具。参考 CC Switch 的能力表和依赖状态处理。 |
| 提示词 | 本地保存可复制的 Markdown 模板。单独展示指令文件及来源，手动选择文件或受管理段落，预览差异后应用，可恢复插件上一次变更。 | 复刻预设和原生指令文件之间的投影流程、切换前保存现状及回读校验。 |
| 会话 | 按 Agent、项目、时间和已有归档状态筛选，支持搜索、按轮阅读、Markdown 导出及原生续接。默认搜索标题、ID、摘要和路径，可开启本机正文索引。外部会话源只读，归档及删除保留在对应原生 Agent 中。 | 移植消息归一化、分轮、OpenCode 两代存储识别、JSONL 边界处理和可重建索引策略。 |

Provider、代理路由、账号、云同步、配置快照切换、用量计费和全量插件聚合榜单列入后续评估。CC Switch 的 Projects 是 Claude Code、Codex 等用户级配置的命名快照，当前插件的项目级直接读写各 Agent 在所选目录实际使用的文件及声明。[CC Switch 源码调研](cc-switch-research.md)

## 五个 Agent 的接入边界

| Agent | MCP | Skills 与指令 | 插件 | 会话 |
| --- | --- | --- | --- | --- |
| DSH | 用户级走当前 profile 的 ConfigEditor 和原生 MCP 管理器。项目级由 Agent Market 读取项目文件，只在目标项目的 Agent scope 挂载，须先验证隔离。 | `$DSH_HOME/skills`、`<project>/.dsh/skills`；读取宿主的 AGENTS.md／CLAUDE.md 指令链。共享根另行标记。 | 复用当前 profile 的 PluginManager 及原生页面。同一 profile 的各项目使用同一批插件，项目页显示继承来源。 | 通过 `ctx.sessionQuery` 读取及搜索，通过 DSH Workspace 导航打开原生会话。 |
| Claude Code | 用户级 `~/.claude.json`，可共享的项目级 `<project>/.mcp.json`。检测原生的 local 私有项目层与托管配置，保留原生项目批准。 | `~/.claude/skills`、`<project>/.claude/skills`；读写明确选中的 CLAUDE.md，展示额外继承文件。 | 使用 `claude plugin` 的用户与项目 scope；按来源区分托管条目和可管理条目。 | 优先使用 SDK 的会话 API；版本缺少时移植 JSONL 只读解析；以原项目目录恢复。 |
| Codex | 用户 `$CODEX_HOME/config.toml` 和受信任项目的 `.codex/config.toml`。按实际加载链显示生效条目。 | 用用户和项目的 `.agents/skills` 作为公开原生入口，仅列出版本确认支持的其他来源。显示 `AGENTS.md`、override 及其所在层。 | 用户级通过 `codex plugin`。项目级是否能修改已安装插件或只读声明由本机 CLI、App Server 和项目配置语义决定。 | 优先 App Server 的列表与分页读取接口。CLI 版本缺少接口时读取 JSONL，保留已归档标记。 |
| OpenCode | 对实际的 JSON 或 JSONC 文档做局部修改，按 V1／V2 schema 映射本地、远程条目与启停。 | 支持 `.opencode/skills` 及检测到的兼容路径；读取 AGENTS.md 和配置中的指令附加路径。 | 优先原生安装命令及受版本约束的原生声明。识别本地自动发现插件；V1 的 `plugin` 与 V2 的 `plugins` 分开处理。 | 优先支持版本的原生列表、导出或 SDK；需要兼容旧数据时按 CC Switch 的 JSON、SQLite V1／V2 识别策略读。 |
| Pi | `$PI_CODING_AGENT_DIR/mcp.json`（默认在 `~/.pi/agent`）和受信任项目 `.pi/mcp.json`。识别项目覆盖、旧版本和替代 MCP 扩展。 | 用户／项目 Skills 和 AGENTS.md；Pi 原生 Markdown 提示词模板提供可选发布路径。 | 用 `pi install/remove/list` 等原生命令管理 npm、Git、路径来源，项目级用 `--local`。启停按版本能力和原生资源过滤处理。 | 读取原生树状 JSONL；阅读当前分支，保留分叉标识，提供原生恢复命令。 |

DSH 参考 [MCP 管理器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/mcp/mcp-manager/README.md)、[Agent scope MCP Client](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/mcp/mcp-client/src/index.ts)、[Skills](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/skill/skill-filesystem/README.md)、[指令链](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/context/agent-instructions/README.md)、[插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/plugin-manager/README.md)、[Session Query](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/session-query/session-query/README.md)。

外部 Agent 参考 [Claude MCP](https://code.claude.com/docs/en/mcp)、[Claude 指令](https://code.claude.com/docs/en/memory)、[Claude 插件](https://code.claude.com/docs/en/plugins/manifest-reference)、[Codex 配置](https://learn.chatgpt.com/docs/config-file/config-basic)、[Codex Skills](https://learn.chatgpt.com/docs/build-skills)、[Codex 指令](https://learn.chatgpt.com/docs/agent-configuration/agents-md)、[Codex CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli)、[Codex App Server](https://learn.chatgpt.com/docs/app-server)、[OpenCode 配置](https://opencode.ai/docs/config/)、[OpenCode 插件](https://opencode.ai/docs/plugins/)、[Pi MCP](https://docs.pi.dev/latest/mcp)、[Pi Packages](https://docs.pi.dev/latest/packages)、[Pi 会话格式](https://docs.pi.dev/latest/session-format)。

Claude Code 本机历史的 SDK 入口为 `listSessions` 和 `getSessionMessages`。[Claude 会话 SDK](https://platform.claude.com/cookbook/claude-agent-sdk-05-building-a-session-browser)

### 五个 Agent 共用的项目 MCP 语义

发布时始终选定项目与目标 Agent。例如给项目 A 发布一个 MCP，可以同时更新 Claude Code 的 `.mcp.json`、Codex 的 `.codex/config.toml`、OpenCode 的 `opencode.json(c)`、Pi 的 `.pi/mcp.json`，以及 DSH 的项目配置。项目 B 的配置不受这次变更影响。每个 Agent 保留自己的配置优先级、信任和授权流程。Claude Code 的个人项目层作为已有来源在详情中区分。[Claude Code 的 MCP 范围](https://code.claude.com/docs/en/mcp#project-scope) · [Codex 项目 MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml) · [OpenCode MCP](https://opencode.ai/docs/mcp-servers/) · [Pi 项目 MCP](https://docs.pi.dev/latest/mcp#configure-servers)

### DSH 项目 MCP 隔离

功能上对齐其他 Agent 的项目隔离。Agent Market 在项目目录提供 `.dsh/agent-market/mcp.json`，以便随项目共享声明。这个路径属于插件；装有 Agent Market 的 DSH 才会解析并挂载。读取或切换项目仅展示声明；启动连接前需要本机使用者启用该项目，配置变化时按新条目复核。凭据由本机提供，项目文件只保存引用。

DSH 原生 MCP 管理器面向整个 Host。项目级入口参考 DSH ACP 的做法，使用普通 `dsh-mcp-client` 挂在 Agent scope 上。Web／Desktop 后端根据会话的 Workspace、项目和经过验证的实际工作目录确定作用范围。会话没有明确项目归属，或工作目录离开所属项目时，跳过或释放项目连接。创建、续接和切换工作目录均重新判定。全局和项目同名时，首版在预览阶段阻止含混的发布。原型中同时打开项目 A 和 B，确认 A 的 MCP 工具在 B 的运行时不可见，B 无法触发 A 的连接。验证范围还包括同名目录、工作树和子 Agent。[ACP 的 scoped MCP 装配](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/acp/acp/src/session.ts) · [原生工具作用域](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/tools/src/index.ts) · [工作目录服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/session/working-directory/README.md)

## 技术栈与包结构

| 层 | 方案 |
| --- | --- |
| DSH 集成 | 一个 Cordis bundle，`cordis.patch.yml` 声明 Host 和 Web Client。以本机 DSH `0.2.2-rc.5` 为首个验证目标，通过 `sidebar.panellist` 和 `main` 插槽挂载 Agent Market。 |
| Host | TypeScript、Node.js、pnpm。使用 DSH Typert Remote 定义面向登录所有者的类型化操作。各 Agent 适配器通过 Host 调用原生服务、CLI 或局部编辑器。 |
| Client | React 19、TypeScript、esbuild、DSH 组件和语义主题变量。本机基线先锁 `dsh-taiwind@0.3.6`，声明 `dsh.taiwind` 的 CSS 入口，使用 bundle 的子入口解析该依赖。npm 公共包名为 `dsh-taiwind`，`0.3.9` 的最低 DSH 要求高于当前基线。 |
| 存储 | 持久化库和应用记录使用 `ctx.storageDomain`。技能文件内容以插件自有目录存储。原生配置与原生会话留在原路径。正文索引用独立的 SQLite FTS5 缓存，关闭索引时清理缓存。验证 FTS5 在两个 DSH 桌面运行时均可用。 |
| 文档编辑 | JSON／JSONC 用 `jsonc-parser` 局部修改，保留未涉及字段及注释。TOML 先用原生写入口，项目层缺少入口时用 `toml-eslint-parser` 的节点位置做局部补丁和回读校验。DSH profile 修改走 ConfigEditor。 |
| 测试 | 使用临时用户目录和测试项目，覆盖解析、变更计划、目标文件写入及真实 Agent 回读。在 macOS 与 Windows 原生环境跑同一组验收。 |

[DSH 自带 Plugins 面板](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-plugin-manager/src/client/index.ts) · [Host 存储](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/README.md) · [dsh-taiwind 公开包](https://www.npmjs.com/package/dsh-taiwind/v/0.3.6)

```text
src/
  host/           Cordis 生命周期、原生调用、资产存储、变更协调、会话读取
  host/adapters/  dsh / claude / codex / opencode / pi
  shared/         Remote 契约、范围、配置来源、操作结果
  client/         DSH 全局面板、列表、详情、变更预览和会话阅读器
```

适配器只实现它实际支持的读取和变更能力。Host 返回来源、写入位置、是否可修改以及不可修改的原因。页面复用同一个目标选择器，发布决策由目标能力和当前真实配置共同得出。

## 配置与操作语义

- **范围。** 用户级是当前 Agent 的个人配置根，项目级是一次明确选择的目录及其原生配置层，生效视图是当前项目的只读解释。DSH profile 是额外标明的维度。手动选择目录后，各 Agent 自己的根解析和信任状态仍然适用。
- **MCP 和 Skills。** 库条目、Agent 里的原生实例各自有身份。已有条目可明确导入或关联。发布前列出每个实际目标和差异，相同物理文件只写一次。原生状态有独立生命周期，外部变化会使关联变为待复核。
- **Skills 文件。** 同步完整目录并校验入口路径，默认复制以适配 Windows。目标优先使用 Agent 专属且原生扫描的路径。Codex 等只支持共享目标或启用共享发现时，预览显示共享效果。共享技能只显示一个物理来源及多个 Agent 消费者。只删除本插件创建且内容仍匹配记录的副本，外部条目交给对应原生机制处理。
- **提示词。** 默认只增改模板拥有的标记段落，支持用户明确采用整文件变更。DSH、Codex 等 Agent 读取同一个 AGENTS.md 时，一次改动列出所有受影响方。按范围显示多个来源及顺序，已运行会话的刷新行为由 Agent 决定。
- **写入顺序。** 预览时记录配置版本及修订，执行时按目标重读并校验，完成后回读原生结果。直接写文件用同目录暂存及原子替换，保留权限和未触及内容。并行写同一物理目标时串行化。应用日志按目标记账，遇到重启或结果未知时先回读再给出可重试范围。原生 CLI 操作没有确认过撤销方式时只提供结果复核。
- **执行边界。** Host 接受已登记的资源标识和有类型的参数。CLI 使用验证过的可执行文件、固定子命令和独立参数。扫描只读，用户点击连接测试时才启动对应的 MCP 进程或发起网络连接。项目凭据以 Agent 支持的引用表示，预览和日志遮蔽敏感值。
- **会话。** 基于原生 ID、来源和项目匹配。读取按需分页，未知事件降级展示，坏记录单独报错。开启正文索引后只增量索引本地用户及助手正文，保留命中摘录，验证中文与短关键词。外部 Agent 的续接始终以原项目目录为上下文，并提供复制命令作为降级。

## 代码复用清单

1. **直接复用数据与验证用例。** Claude、Codex、Pi 的插件 CLI fixtures，OpenCode 两代会话与 Pi 树状日志样本，MCP 转换、配置保留和失败恢复测试用例。清理样本中的真实路径和凭据，保留 MIT 版权和许可文本。[插件 fixtures](https://github.com/farion1231/cc-switch/tree/v4.0.51/src-tauri/src/services/plugin_manager/fixtures) · [MIT 许可](https://github.com/farion1231/cc-switch/blob/v4.0.51/LICENSE)
2. **移植纯逻辑。** Rust 的外部会话投影、CLI stdout/stderr 结果分类、OpenCode 版本分流和路径识别。可直接使用与 Tauri 无关、且符合数据语义的 TypeScript 小模块，例如转录内容的格式化逻辑。页面、写入桥及宿主集成由 DSH 接管。[读取器代码](https://github.com/farion1231/cc-switch/tree/v4.0.51/src/components/sessions/reader) · [OpenCode 适配器](https://github.com/farion1231/cc-switch/blob/v4.0.51/src-tauri/src/session_manager/providers/opencode.rs)
3. **用宿主已有的功能。** DSH 的 profile 插件事务、全局 MCP、Skills 扫描、指令链、当前会话读取及打开都有原生入口。需新增的是多 Agent 管理、真正的项目范围、统一资产库和差异预览。

## 实现和验收顺序

1. **打通宿主。** 锁定 DSH 基线装载 bundle，验证侧栏、Remote、主题和 Git 直接安装。以临时项目 A／B 验证 DSH 项目 MCP 只进入指定 Agent scope，验证切换目录、清理、重启和同名规则。只有隔离得到验证才开放运行时启用操作。
2. **验证发布闭环。** 用 Claude Code 与 Codex 先跑通“导入 → 预览 → 逐目标发布 → 回读”，再交叉验证 OpenCode V1／V2、Pi 1.x 和 DSH。用一个 stdio、一个 HTTP、一个带附属文件的 Skill、一个共享 AGENTS.md 作为贯穿样本。
3. **接原生插件与会话。** 给五个 Agent 建立版本能力表和实测矩阵。插件状态由原生来源复核。会话先验证列表、详情、导出和打开，再接正文搜索等确认范围内的进阶能力。
4. **过双平台验收。** Windows 覆盖空格、中文、盘符、大小写、命令 shim、重解析点和占用文件，macOS 覆盖由桌面宿主启动时的 PATH 和自定义 Agent home。两端均验证项目继承、外部并发写入、发生部分失败时的逐项结果及无 CLI 时的降级。

## 验证记录

- 在 macOS 的独立 DSH `0.2.2-rc.5` Web profile 安装构建包并验证侧栏。通过真实浏览器发布 MCP 到五个 Agent 的项目文件、发布含附属文件的 Skills、去重写入共享 AGENTS.md／CLAUDE.md，以及读取外部会话并下载 Markdown。
- 真实 DSH 会话中，项目 A 的 MCP 工具只出现在 A 的 Agent scope。项目 B、全局工具列表，以及 A 的会话切换到 B 后的工具列表均无该工具。
- 测试套件覆盖项目隔离、变更预览过期、Windows 目录联接的写入边界、原生插件参数、OpenCode V1／V2 SQLite、Pi 分支和可清理的本地正文索引。在 macOS 和 Windows 执行同一构建及测试工作流。
