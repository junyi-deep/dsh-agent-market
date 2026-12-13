# 命令、Hooks 与自定义代理

选择「用户级」或「项目级」，打开「命令」「Hooks」或「自定义代理」（窄窗口显示「代理」），再选择 Agent。三个页签会保留当前 Agent。项目级文件只扫描所选目录，不合并上级目录或用户配置。DSH 的共享项会单独说明。

有编辑按钮的条目支持差异预览。**仅发现 · 只读**表示只能查看描述、声明或扩展线索。文件存在不代表已加载。冲突优先级、信任、审批和重载由各 Agent 处理。这里不创建额外的 Profile，不向其他 Agent 同步定义，也不运行或调度会话。

## 原生配置对照

表内路径相对于各自的用户或项目配置目录。下文列出默认目录与可覆盖路径的环境变量。

| Agent | 命令 | Hooks | 自定义代理 |
| --- | --- | --- | --- |
| DSH | 只读，活跃会话的命令注册表 | 只读，已声明的兼容桥接插件 | 只读，当前环境已有的预设 |
| Claude Code | 编辑 `commands/**/*.md`，只读列出可手动调用的 Skills | 编辑 `settings.json` 中的 `hooks`，项目还可单独编辑 `settings.local.json` | 编辑 `agents/**/*.md` |
| Codex | 旧版 `/prompts:名称`，仅用户级 `prompts/*.md` | 编辑 `hooks.json` 中的 `hooks`，只读查看 `config.toml` 内事件 | 编辑 `agents/*.toml`，只读查看 `config_file` 引用 |
| OpenCode | 编辑 `commands/**/*.md` | 只读，插件文件、包和配置引用 | 编辑 `agents/**/*.md`，可指定 `mode: subagent` |
| Pi | 编辑 `prompts/*.md`，只读查看扩展注册线索 | 只读，扩展事件和包引用 | 只读，`agents/*.md` 是扩展可能读取的文件 |

### DSH

用户级汇总已创建的 Agent 实例可见的命令，项目级按会话当前工作目录筛选。未打开会话时可能为空。预设元数据来自已有注册表。若宿主声明了 `@deepseek-ai/dsh-hooks-claude-code` 或 `@deepseek-ai/dsh-hooks-codex`，只列出插件及配置路径。未配置桥接时不会把其他 Agent 的 Hooks 计入 DSH。预设及桥接声明在项目间共享，管理入口沿用宿主。参见 [DSH 命令注册机制](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/interaction/commands)和 [Hooks 桥接插件](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/hooks)。

### Claude Code

用户目录为 `CLAUDE_CONFIG_DIR` 或 `~/.claude`，项目目录为 `.claude`。命令列表也检查 `skills/<目录>/SKILL.md`，跳过声明了 `user-invocable: false` 的 Skill。Skill 和代理 YAML 头中的 Hooks 仅在 Hooks 页列出事件名。代理文件应包含 `name`、`description` 及正文。参见 [Skills 与旧版命令](https://code.claude.com/docs/en/skills)、[子代理](https://code.claude.com/docs/en/sub-agents)和 [Hooks](https://code.claude.com/docs/en/hooks)。

### Codex

用户目录为 `CODEX_HOME` 或 `~/.codex`，项目目录为 `.codex`。独立代理需填写 `name`、`description` 和 `developer_instructions`。`config.toml` 内的代理文件引用不会被展开或重写。Hooks 列表不将 `[hooks.state]` 视为事件。项目配置由 Codex 判断信任，多个来源可能重复触发。旧版自定义命令已弃用，新命令建议使用 Skills。参见 [自定义提示命令](https://developers.openai.com/codex/custom-prompts/)、[子代理](https://developers.openai.com/codex/subagents/)和 [Hooks](https://developers.openai.com/codex/hooks/)。

### OpenCode

用户目录从 `OPENCODE_CONFIG_DIR`、`$XDG_CONFIG_HOME/opencode`、`~/.config/opencode` 依次选择，项目目录为 `.opencode`。嵌套路径保留命名空间，如 `commands/team/review.md` 对应 `/team/review`。单数目录 `command/`、`agent/` 只读。读取配置目录和项目根目录的 `opencode.json(c)`，用户级还检查 `OPENCODE_CONFIG`。单数及复数键均按配置引用展示，具体版本决定支持的格式。`plugins/` 和旧版 `plugin/` 仅静态列出模块、包及疑似事件名。参见 [命令](https://opencode.ai/docs/commands/)、[代理](https://opencode.ai/docs/agents/)和 [插件](https://opencode.ai/docs/plugins/)。

### Pi

用户目录为 `PI_CODING_AGENT_DIR` 或 `~/.pi/agent`，项目目录为 `.pi`。扫描 `extensions/` 下的直接 JS、TS 文件和一级目录中的入口，静态查找字面量 `pi.registerCommand`、`pi.on`。列出包清单的 `pi.extensions` 和 `settings.json` 中相关来源引用。子代理需要具体扩展支持，不能从文件名推断已启用。参见 [提示命令](https://docs.pi.dev/latest/prompt-templates)、[扩展](https://docs.pi.dev/latest/extensions)和 [Pi 项目说明](https://github.com/earendil-works/pi)。

## 编辑和验证边界

- 环境变量仅接受绝对路径。新建命令、代理时填写不含后缀的文件名。保存和删除前预览差异。配置根目录下的符号链接或联接点不作为编辑目标。
- Hooks 编辑器只填写事件对象，例如空的事件组 `{"PreToolUse":[]}`。移除操作只移除 `hooks` 字段，保留同一文件的其他设置。替换该字段会重新格式化它，字段内部注释不会保留。写入前重新比较完整文件的版本，冲突时请重新打开。
- 检查只解析本机文件和已有描述。不会导入扩展、执行 Hook 或改变信任状态。保存后 Agent 可能在下次加载时执行处理程序，提交项目配置前请检查命令及敏感信息。
- 只校验基本格式和必填字段。静态匹配可能命中注释，也可能遗漏动态名称。不会跟踪外部包、远程配置、系统策略或所有插件内置定义。单次文件扫描最多检查 1,500 个文件或目录，嵌套定义最多八层。解析失败时显示路径，其他来源继续扫描。
