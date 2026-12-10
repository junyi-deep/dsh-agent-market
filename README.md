# Agent Market

Agent Market 是一个 DeepSeek Harness 插件，用来在同一处管理本机 DSH、Claude Code、Codex、OpenCode 和 Pi 的 MCP、Skills、插件、提示词和会话。

## 安装

Agent Market `0.3.0` 对应 DSH `0.2.3-alpha.4`，支持 macOS 和原生 Windows。使用 DSH `0.2.2-rc.5` 时可安装 Agent Market `0.1.0`。从源码构建需要 Node.js 24.9 或更新版本，以及 pnpm 12.6。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pack
```

在 DSH Tauri 的「插件」页添加生成的 `dsh-agent-market-0.3.0.tgz`，然后启用 Agent Market。侧栏会出现 **Agent Market**。使用 Web profile 也可以通过 `dsh plugin --profile web add <绝对路径>` 安装包，再通过该 profile 的插件管理界面启用。

按钮、输入框、下拉菜单、开关和弹窗使用 DSH 自己的组件。Agent Market 的布局样式由 DSH 客户端随插件加载，可与 Tauri 自带的 Tailwind 插件同时启用。

如果插件切换后，DSH 设置导航横向展开并显示为浏览器默认按钮，可以用「视图 → 刷新页面」恢复。本机验证中，完整重载恢复了设置页样式，插件依然启用。隔离环境中的冷启动和插件启停测试未复现该故障。

## 使用

- **项目与范围。** 用户级直接管理个人配置。项目级从左栏搜索 DSH 工作区或选择本机目录，右侧显示所选项目的配置。绿色圆形勾表示该范围内生效的配置，详情显示来源与覆盖情况。
- **MCP。** 从现有声明导入，粘贴兼容配置，或新建 stdio 与 Streamable HTTP 定义。选择目标和范围，查看逐目标差异后再应用。连接测试由用户单独触发。
- **Skills。** 按 Agent 查看本机技能，从目录或 Git 导入完整技能包。按目标发布和更新，移除前校验本地副本。
- **插件。** 列出各 Agent 已安装或可发现的插件。安装、卸载、启停和更新按 Agent 版本及范围提供。DSH 自带插件由当前 profile 管理。
- **提示词。** 保存、复制和编辑 Markdown 模板，预览后把模板内容写入受管理段落，或者明确替换选中的指令文件。支持撤销最近一次写入。
- **会话。** 按 Agent、项目、时间和可用的归档状态筛选。阅读后导出 Markdown 或通过原 Agent 继续会话。正文索引默认关闭，开启后仅保存在本机。

## 项目级 MCP

Claude Code、Codex、OpenCode 和 Pi 使用各自的原生项目配置与原生信任规则。对于 DSH，Agent Market 读取项目内 `.dsh/agent-market/mcp.json`，经本机用户启用后把 MCP 连接挂载到该项目的 Agent scope。修改项目声明后需要重新启用。DSH 个人 MCP 使用原生 profile 的 MCP 管理器。

## 开发

```sh
pnpm check
npm pack --dry-run
```

[产品范围](PRODUCT.md) · [CC Switch 调研](docs/cc-switch-research.md) · [实现方案](docs/implementation-plan.md) · [界面布局](docs/ui-layout.md)
