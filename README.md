# Agent Market

Agent Market 是一个 DeepSeek Harness 插件，用来在同一处管理本机 DSH、Claude Code、Codex、OpenCode 和 Pi 的 MCP、Skills、插件、提示词、命令、Hooks、自定义代理和会话。

[功能地图与边界用例](docs/ux-audit.md) · [交互与布局](docs/ui-layout.md) · [更新日志](CHANGELOG.md)

## 0.9.2 使用要点

- 添加 Skill 时可粘贴 GitHub 仓库、目录、`SKILL.md` 网页或 `owner/repo`。检查自动识别的仓库、分支和目录。分支名含斜杠时可手动调整。仓库内有多个技能时先选择目标目录。
- 在「插件」或「Skills」点击「检查更新」，可筛选出有新版的条目。插件行末的循环箭头用于更新，检测到新版时会同时显示「更新」文字。批量更新会先列出目标。插件以原生管理器实际安装的版本为准。Pi 项目操作保留单独授权，涉及共享路径的技能要先核对影响范围。
- 插件市场内可搜索名称、标识、来源、版本或简介。大市场按每页 80 项显示，搜索覆盖所选市场的全部条目。
- 会话阅读器可在已加载的消息中查找，按 Esc 返回列表。此功能无需启用跨会话正文索引。

## 安装

Agent Market `0.9.2` 对应 DSH `>=0.4.0-rc.1 <0.5.0-0`，支持 macOS 和原生 Windows。兼容范围从 0.4.0-rc.1 开始，包含后续 0.4 系列的预发布版和正式版。

使用 DSH 0.3 系列时请保留 Agent Market [`0.9.1`](https://github.com/junyi-deep/dsh-agent-market/releases/tag/v0.9.1)。仍在使用 DSH `0.2.3-alpha.4` 时请保留 Agent Market [`0.5.0`](https://github.com/junyi-deep/dsh-agent-market/tree/86c93461b2bfa0a4bbae8a9112615f4ce0ae8263)。使用 DSH `0.2.2-rc.5` 时可安装 Agent Market `0.1.0`。

### 通过「发现」安装和更新

1. 打开 **DSH 侧栏 → 插件 → 实验性插件**，启用 **自定义插件索引**。已有「发现」标签页时可跳过。
2. 进入 **发现 → 添加索引源**。已有其他索引时，从索引菜单选择 **管理索引源…**。添加以下 JSON 地址。

   ```text
   https://raw.githubusercontent.com/junyi-deep/dsh-agent-market/main/index.json
   ```

   也可使用 Git 仓库源 `https://github.com/junyi-deep/dsh-agent-market`，索引文件路径填 `index.json`，Git 引用填 `main`。两种方式任选一种。
3. 选中 **Agent Market** 索引，点击 **安装**，确认后启用。以后在 **发现** 页选中该索引，点击该页的 **刷新 → 更新**，核对新旧版本和仓库，再确认更新。若提示需要重启，请重启 DSH。

### 从旧安装方式迁移

如果「发现」显示 **有新版本**，但无法点击 **更新**，先确认新版本与当前 DSH 兼容。以前用不带提交哈希的仓库地址、分支、标签或本地文件安装时，DSH 可能无法原地更新。请先确认「发现」能看到目标版本并备份重要设置，再到「已安装」卸载旧副本，回到「发现」安装并启用一次。后续可在「发现」更新。

DSH `0.3.0-rc.1` 的「已安装」页只为注册表来源查询版本。Git 来源由「发现」读取索引。Git 原地更新要求已安装版本和新版本的来源都固定到同一仓库、同一目录的完整提交哈希，且版本号递增。刷新 Agent Market 自己的资源列表不会触发 DSH 的更新检查。

### 手动指定 Git 提交

未启用索引时，可从 [GitHub Releases](https://github.com/junyi-deep/dsh-agent-market/releases) 复制对应版本的完整 Git 安装地址，在 DSH「添加插件」中粘贴。Web Profile 可使用以下命令，将占位符替换为发布提交的 40 位哈希。要接收后续更新，仍需添加上面的索引源。

```sh
dsh plugin --profile web add "git+https://github.com/junyi-deep/dsh-agent-market.git#<40位提交哈希>"
```

按钮、输入框、下拉菜单、开关和弹窗使用 DSH 自己的组件。Agent Market 的布局样式由 DSH 客户端随插件加载，可与 Tauri 自带的 Tailwind 插件同时启用。

如果插件切换后，DSH 设置导航横向展开并显示为浏览器默认按钮，可以用「视图 → 刷新页面」恢复。本机验证中，完整重载恢复了设置页样式，插件依然启用。隔离环境中的冷启动和插件启停测试未复现该故障。

## 使用

- **项目与范围。** 用户级直接管理个人配置。项目级从左栏搜索 DSH 工作区或选择本机目录，右侧显示所选项目的配置。工作区使用默认环境的主目录，其他目录可手动选择。绿色圆形勾表示该范围内生效的配置，将指针移到勾选框上可查看配置来源。
- **MCP。** 通过表格勾选或取消应用到对应 Agent。支持新建、粘贴导入和编辑 stdio、Streamable HTTP 配置。每行的「更多操作」可检查连通性、复制 JSON、批量应用或移除。
- **Skills。** 从本地目录或 Git 添加，并通过同样的复选框安装或取消应用。行末可打开目录、打开 SKILL.md 或卸载。共用目录的变更会先显示受影响的 Agent。
- **插件。** 列出各 Agent 已安装或可发现的插件。安装、卸载、启停和更新按 Agent 版本及范围提供。DSH 自带插件由当前 profile 管理。
- **提示词。** 在表格中新建或编辑 Markdown 提示词。勾选会将内容添加到对应 Agent 的指令文件，取消勾选会移除该段落。已有指令文件可从同一张表直接打开。
- **命令、Hooks、自定义代理。** 选择 Agent 后可搜索原生定义、查看文件路径和预览更改。仅发现的来源显示为只读。检查 Hooks 不执行脚本。详见[各 Agent 能力、文件位置及限制](https://github.com/junyi-deep/dsh-agent-market/blob/main/docs/native-resources.md)。
- **会话。** 按 Agent、时间和可用的归档状态筛选。按项目分组时，左侧选择项目，右侧显示该项目的会话。支持阅读、导出 Markdown 和原生续接。正文索引默认关闭，开启后仅保存在本机。


## Skills 的安装和恢复

- 勾选框表示该 Agent 自己目录里的安装状态。「共享」表示仍有其他目录可提供同名技能，取消勾选后该 Agent 仍可能读到共享版本。用户级 Codex 只写 `~/.codex/skills`，共享的 `~/.agents/skills` 要在「来源」中单独操作。项目级 Codex 使用项目的 `.agents/skills`，修改前确认受影响的 Agent。Claude Code 目录也可被 OpenCode 读取。
- 通过技能名称右侧的「导入」查看路径、链接目标和内容摘要。选择一个版本作为托管源，原安装不变。每个范围按名称保存一份托管源，存放在 `$DSH_HOME/agent-market/skills/<ID>/<内容摘要>`。新增安装优先使用目录软链接，Windows 使用目录联接，系统不允许链接时回退为复制。项目链接指向本机，请勿提交到共享仓库。
- 停用外部链接、外部目录或有本地修改的副本时，先预览实际路径和备份位置。确认后原件移到 `$DSH_HOME/agent-market/backups`，链接目标保持原样。跨卷移动失败时保留原件。重新勾选可恢复，若原位置被占用会停止。也可在「来源」选择「同步托管版」，原备份继续保留，需手动恢复。
- 卸载只处理托管安装。先恢复已备份的原件或同步托管版，再卸载。托管源的历史版本会保留在本机，避免破坏其他工具引用的文件。直接编辑托管软链接里的文件会影响同一版本的其他链接，Git 升级会检查内容并阻止覆盖。

## Windows 导入 Git 技能

粘贴 GitHub 链接或仓库 HTTPS 地址，核对分支、标签和目录。导入和更新使用独立 Git 配置，不读取系统和用户 Git 配置。

若 Windows Schannel 返回 `CRYPT_E_NO_REVOCATION_CHECK` 或 `CRYPT_E_REVOCATION_OFFLINE`，插件仅对本次拉取用 Git 的 OpenSSL 后端重试一次。OpenSSL 校验证书链和主机名，但不执行 Schannel 的在线吊销查询。重试优先使用 `GIT_SSL_CAINFO` 指定的 CA 文件，未指定时使用 Node.js 默认信任的 CA。不会修改全局 Git 配置。

若重试仍失败，请检查 Git for Windows 是否支持 OpenSSL、代理证书链和证书吊销服务的网络可达性。也可从可信渠道获取代码并选择本地技能目录导入。本地目录来源不会自动关联原远程仓库。

## 项目级 MCP

Claude Code、Codex、OpenCode 和 Pi 使用各自的原生项目配置与原生信任规则。对于 DSH，Agent Market 读取项目内 `.dsh/agent-market/mcp.json`，经本机用户启用后把 MCP 连接挂载到该项目的 Agent scope。会话切换到远端执行时会卸载本机项目 MCP，切回本机后重新核验目录和信任状态。修改项目声明后需要重新启用。DSH 个人 MCP 使用原生 profile 的 MCP 管理器。

## 检查更新

- **插件。** 选择 Agent，点击「检查更新」。已确认有新版时显示「可更新」和目标版本。Claude Code 和 Codex 的「插件市场」还会标出 GitHub 上游提交有变化的市场。市场有变更时，某个已安装插件的版本可能保持不变。点击「更新市场」刷新整个目录，或在某个插件上点击「更新」并确认，交给原生 CLI 处理。
- **版本来源。** DSH 查询宿主注册表的兼容版本，Git 安装的 DSH 插件仍使用「发现」。Claude Code 和 Codex 读取市场清单、插件清单及可用的安装记录，GitHub 检查使用公共 API。OpenCode 和 Pi 只比对有明确版本的 npm 包。私有来源、缺少版本、网络失败或限流可能导致无法判断。检查不会安装更新。
- **Skills。** 在对应范围点击「检查更新」，通过 Git 添加的技能沿用原仓库、分支或标签和子目录。选择「升级」查看目标提交和所有已托管副本的路径。确认后再拉取核对，一并更新这些目录。本地修改、缺失的副本或上游再次变化都会阻止覆盖。固定到提交的技能不会自动跟随默认分支。仅从本机目录添加的技能没有可查询的 Git 来源。

## 开发

从源码构建需要 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 12.6.0。Git 安装直接使用仓库中的 `lib/**/*.js`。运行以下检查后，将生成的 JavaScript 文件与源码一并提交。

```sh
pnpm install --frozen-lockfile
pnpm check
```

[产品范围](PRODUCT.md) · [CC Switch 调研](docs/cc-switch-research.md) · [实现方案](docs/implementation-plan.md) · [界面布局](docs/ui-layout.md)

参阅[更新日志](CHANGELOG.md)和[发布规范](docs/releasing.md)。
