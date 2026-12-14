# Agent Market

Agent Market 是一个 DeepSeek Harness 插件，用来在同一处管理本机 DSH、Claude Code、Codex、OpenCode 和 Pi 的 MCP、Skills、插件、提示词、命令、Hooks、自定义代理和会话。

## 安装

Agent Market `0.6.1` 对应 DSH `0.3.0-rc.1`，支持 macOS 和原生 Windows。请先升级 DSH 核心。仍在使用 DSH `0.2.3-alpha.4` 时请保留 Agent Market [`0.5.0`](https://github.com/junyi-deep/dsh-agent-market/tree/86c93461b2bfa0a4bbae8a9112615f4ce0ae8263)。使用 DSH `0.2.2-rc.5` 时可安装 Agent Market `0.1.0`。

在 DSH 桌面版的「插件」页添加 `https://github.com/junyi-deep/dsh-agent-market`，安装后启用 Agent Market。如果之前安装的版本提示找不到 `lib/host/index.js`，请移除旧插件后重新添加。

使用 Web Profile 时可通过 Git 安装。启用后，侧栏会出现 **Agent Market**。

```sh
dsh plugin --profile web add git+https://github.com/junyi-deep/dsh-agent-market.git
```

按钮、输入框、下拉菜单、开关和弹窗使用 DSH 自己的组件。Agent Market 的布局样式由 DSH 客户端随插件加载，可与 Tauri 自带的 Tailwind 插件同时启用。

如果插件切换后，DSH 设置导航横向展开并显示为浏览器默认按钮，可以用「视图 → 刷新页面」恢复。本机验证中，完整重载恢复了设置页样式，插件依然启用。隔离环境中的冷启动和插件启停测试未复现该故障。

## 使用

- **项目与范围。** 用户级直接管理个人配置。项目级从左栏搜索 DSH 工作区或选择本机目录，右侧显示所选项目的配置。绿色圆形勾表示该范围内生效的配置，将指针移到勾选框上可查看配置来源。
- **MCP。** 通过表格勾选或取消应用到对应 Agent。支持新建、粘贴导入和编辑 stdio、Streamable HTTP 配置。每行的「更多操作」可检查连通性、复制 JSON、批量应用或移除。
- **Skills。** 从本地目录或 Git 添加，并通过同样的复选框安装或取消应用。行末可打开目录、打开 SKILL.md 或卸载。共用目录的变更会先显示受影响的 Agent。
- **插件。** 列出各 Agent 已安装或可发现的插件。安装、卸载、启停和更新按 Agent 版本及范围提供。DSH 自带插件由当前 profile 管理。
- **提示词。** 在表格中新建或编辑 Markdown 提示词。勾选会将内容添加到对应 Agent 的指令文件，取消勾选会移除该段落。已有指令文件可从同一张表直接打开。
- **命令、Hooks、自定义代理。** 选择 Agent 后可搜索原生定义、查看文件路径和预览更改。仅发现的来源显示为只读。检查 Hooks 不执行脚本。详见[各 Agent 能力、文件位置及限制](https://github.com/junyi-deep/dsh-agent-market/blob/main/docs/native-resources.md)。
- **会话。** 按 Agent、时间和可用的归档状态筛选。按项目分组时，左侧选择项目，右侧显示该项目的会话。支持阅读、导出 Markdown 和原生续接。正文索引默认关闭，开启后仅保存在本机。


## Windows 导入 Git 技能

填写仓库的 HTTPS 地址、分支或标签、仓库内包含 `SKILL.md` 的相对目录。导入和更新使用独立 Git 配置，不读取系统和用户 Git 配置。

若 Windows Schannel 返回 `CRYPT_E_NO_REVOCATION_CHECK` 或 `CRYPT_E_REVOCATION_OFFLINE`，插件仅对本次拉取用 Git 的 OpenSSL 后端重试一次。OpenSSL 校验证书链和主机名，但不执行 Schannel 的在线吊销查询。重试优先使用 `GIT_SSL_CAINFO` 指定的 CA 文件，未指定时使用 Node.js 默认信任的 CA。不会修改全局 Git 配置。

若重试仍失败，请检查 Git for Windows 是否支持 OpenSSL、代理证书链和证书吊销服务的网络可达性。也可从可信渠道获取代码并选择本地技能目录导入。本地目录来源不会自动关联原远程仓库。

## 项目级 MCP

Claude Code、Codex、OpenCode 和 Pi 使用各自的原生项目配置与原生信任规则。对于 DSH，Agent Market 读取项目内 `.dsh/agent-market/mcp.json`，经本机用户启用后把 MCP 连接挂载到该项目的 Agent scope。修改项目声明后需要重新启用。DSH 个人 MCP 使用原生 profile 的 MCP 管理器。

## 开发

从源码构建需要 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 12.6.0。Git 安装直接使用仓库中的 `lib/**/*.js`。运行以下检查后，将生成的 JavaScript 文件与源码一并提交。

```sh
pnpm install --frozen-lockfile
pnpm check
```

[产品范围](PRODUCT.md) · [CC Switch 调研](docs/cc-switch-research.md) · [实现方案](docs/implementation-plan.md) · [界面布局](docs/ui-layout.md)

## 版本与更新

DSH `0.3.0-rc.1` 的插件管理器不为 Git 来源列出可用版本。刷新后若没有更新提示，可移除旧插件后重新添加 GitHub 仓库地址。Git 原地更新需要提供更高的版本号及同一仓库目录的完整提交哈希。

参阅[更新日志](CHANGELOG.md)和[发布规范](docs/releasing.md)。
