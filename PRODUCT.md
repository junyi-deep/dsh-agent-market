# DSH Agent Market

<!-- impeccable:product-schema 1 -->

## Platform

web

运行在本机 DeepSeek Harness 的 Web Client 内，目标操作系统为 macOS 和 Windows。

## Users

在同一台电脑上使用多个 Agent、需要检查和管理各 Agent 的个人及项目配置的开发者。

## Stack

单个 DSH Cordis bundle。Host 使用 Node.js 与 TypeScript，Client 使用 React 和 DSH 原生 UI 组件。

## Product Purpose

在 DSH 中统一管理 MCP、Skills、插件、提示词和会话。使用者可以按 Agent 和配置范围查看来源，确认改动会作用到哪个位置，并在同一入口查找历史会话。

DSH 提供界面和本机 Host。DSH、Claude Code、Codex、OpenCode 和 Pi 都是管理目标，使用同一套项目和范围选择。

## Capabilities and Constraints

- 首版覆盖 DSH、Claude Code、Codex、OpenCode 和 Pi。
- 首版包含用户级和项目级。每项操作以目标 Agent 及版本实际支持的范围为准。
- 用户级直接列出个人配置。项目级左栏可以搜索 DSH Workspace 和选中的本机目录，右侧显示该项目的资源。两种范围直接标记当前配置的生效状态。
- MCP、Skills 和提示词使用同一种表格，通过复选框应用到各 Agent。共用配置显示影响范围和差异。插件由各 Agent 的原生机制管理。
- 五个 Agent 的项目级 MCP 均只在指定项目使用。外部 Agent 读各自的原生项目配置。DSH 由 Agent Market 提供项目级配置接入。DSH 用户级 MCP 和当前 profile 安装的插件在同一运行环境内跨项目生效，项目页显示这些来源。
- 外部会话支持跨 Agent 搜索、阅读、Markdown 导出和原生续接。会话源为只读，原生归档状态可见。正文索引默认关闭，可由用户在本机开启。
- CC Switch 是功能和实现参考。插件界面沿用宿主 DSH 的组件与主题。
- DSH 侧栏入口命名为 `Agent Market`。
- 用户级目录、项目、Agent 版本和 DSH profile 是独立的上下文。

## Evidence on Hand

CC Switch 的本地参考代码位于 `references/cc-switch`，对照发布版 `v4.0.51`。功能和源码依据见 [CC Switch 调研](docs/cc-switch-research.md)。
