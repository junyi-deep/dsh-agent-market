# Agent Market 界面布局

这是 DSH 内的全局面板。侧栏入口固定为 `Agent Market`，侧栏与会话区沿用 DSH 宿主组件。第一次进入直接显示 MCP 列表。面板的主要任务是找出某项资源在哪些 Agent 和范围生效，并在修改前知道会写到哪里。

## 用户级与项目级

```text
DSH 侧栏        Agent Market                                      [刷新]
▸ Agent Market  用户级  [项目级]

                [搜索项目…]         inventory-app
                选择目录  输入路径  /work/inventory-app
                ▸ inventory-app     MCP  Skills  插件  提示词  会话
                  notes             [搜索 MCP…] [全部状态] [导入] [新建 MCP]

                                    名称      DSH  Claude Code  Codex  OpenCode  Pi
                                    docs      ✓    未发布       ✓      停用      未发布
```

- 初始显示用户级配置。项目搜索、工作区列表和目录选择只出现在项目级的左栏。可按名称或路径搜索。每个名称下显示路径末尾两级，便于区分同名项目。选定项目后，右侧显示完整路径并加载该项目的资源和会话。较窄时，项目列表放在内容上方。
- MCP 和 Skills 保留五个 Agent 的矩阵。表头、窄区摘要、来源详情、插件选择器、发布目标和会话列表均使用 Agent 图标。DSH 使用宿主鱼标，Claude Code、Codex、OpenCode 和 Pi 使用 CC Switch 中的对应图标。项目矩阵默认显示选定目录的声明，可通过「资产库」筛选项查看和发布未部署的资产。
- 绿色圆形勾表示配置在当前范围内生效。「已停用」「已覆盖」「待本机启用」「不支持」和「未发布」各有文字状态。连接状态在 MCP 详情显示。
- MCP 的详情按 Agent 列出配置范围、路径、状态和优先级。Claude Code 的项目配置优先于同名用户配置。DSH 当前 profile 保留用户级 MCP 名称。支持启停的 MCP 声明通过开关打开变更预览。DSH 项目 MCP 需用项目页的开关另行在本机启用。
- 打开资源详情后，宽区可并排查看列表及详情，窄区切换到详情，关闭后恢复原来的键盘焦点。

## 变更预览

```text
发布 docs MCP                                               [关闭]
项目  inventory-app    范围  项目级

目标           物理位置                         操作
✓ Claude Code  .mcp.json                        新增 docs
✓ Codex        .codex/config.toml               更新 docs
  DSH          .dsh/agent-market/mcp.json        等待本机启用

Codex  .codex/config.toml
  [mcp_servers.docs]
− url = "https://old.example/mcp"
+ url = "https://docs.example/mcp"

                                            [返回] [应用到 2 个目标]
```

目标、范围、旧值、新值和可写状态都在应用前可见。DSH 与其他 Agent 使用同一套发布界面。共享物理路径下显示受影响的所有 Agent。写入后的界面保留这份名单，把每行切到「已更新」「需要重新加载」「需要原生授权」「配置已变更，请重新预览」等可操作的结果。重试只作用于本次失败项。MCP 测试与发布是两个操作。DSH 项目文件由 Agent Market 管理。

## 各标签的操作入口

| 标签 | 主区 | 详情和主要操作 |
| --- | --- | --- |
| MCP | 统一资产矩阵，筛选资源、来源和状态 | 连接配置、原生位置、继承关系、测试与发布 |
| Skills | 统一资产矩阵，显示名称、版本和来源 | SKILL.md 预览、包文件、安装目标及本地变更 |
| 插件 | 单选 Agent 再显示已安装、可用来源和原生配置范围 | 版本、来源、资源组成、原生支持的启停、更新、卸载。可跳到 DSH 原生 Plugins 页 |
| 提示词 | 「模板库」和「指令文件」二级入口 | 模板编辑及复制。指令文件展示来源链、已应用段落、差异与应用目标 |
| 会话 | 按时间或项目浏览，支持 Agent 筛选、搜索及原生归档状态 | 阅读、会话内查找、Markdown 导出、原生续接。搜索旁可开启本机正文索引 |

## 会话阅读器

```text
[返回列表]   排查同步冲突                                      [继续会话]
OpenCode    inventory-app  ·  最近更新 14:32                  [导出 Markdown]
──────────────────────────────────────────────────────────────────────────
[搜索当前会话…]  [全部 | 对话 | 改动]

用户        为什么项目里还是旧版本？
助手        我检查了共享目录和项目覆盖。
            ▸ 执行过程 · 3 步
            ▸ 修改文件 · 1 个
助手        项目级配置覆盖了用户级配置……
```

桌面宽度允许时左侧保留会话列表，窄区显示单独阅读页。对话默认可读，工具调用和改动折叠，明示未知事件和加载失败。继续 DSH 会话使用宿主导航。外部会话显示原 Agent 和项目目录，支持的本机环境可直接打开，否则可复制恢复命令。用户级可搜索所有本机会话，项目级按选定目录筛选。默认搜索会话元数据，开启正文索引后显示建立进度和命中摘录。

## 组件、状态和可访问性

- 直接使用 DSH 的 Button、Input、Menu、Switch、Checkbox、Modal 和 SegmentedTabs。布局使用 DSH 语义色和官方设置页的文字尺寸。矩阵状态有文字，键盘可进入目标详情和预览。失去焦点或返回详情后恢复到原操作入口。
- 加载只影响正在刷新的区域，保留上一次成功数据并标记过期。有未保存变更时，离开项目或范围前提供保留或放弃选项。
- Agent 未安装、版本未知、尚未获得项目信任、配置无法解析分别解释。项目未信任时提供原生信任入口。某个 Agent 出错时仍可查看其他 Agent 的结果。
- 设计稿中的名称、路径和会话内容均为示例。验收以 DSH 主区的常规宽度和侧栏展开后的窄宽度为准。

[DSH 原生全局面板入口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-plugin-manager/src/client/index.ts) · [DSH 样式约定](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/web-styling.md)
