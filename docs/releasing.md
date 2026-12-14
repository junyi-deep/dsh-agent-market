# Agent Market 发布规范

以 `package.json` 的 `version` 为准。一次发布可以包含多个开发提交。合并到 main 前统一升级版本，纯文档或测试变更可以沿用原版本。

| 变更 | 递增规则 | 示例 |
| --- | --- | --- |
| 修复或兼容性调整 | 补丁号 | 0.4.2 → 0.4.3 |
| 向后兼容的新功能 | 次版本号 | 0.4.2 → 0.5.0 |
| 不兼容的配置、接口或数据变化 | 主版本号 | 0.4.2 → 1.0.0 |

## 发布流程

1. 同步修改 package.json、README 的安装说明和包名，在 CHANGELOG.md 顶部添加版本及用户可见变化。仅在验证宿主兼容性后修改 engines.dsh。
2. 使用 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 12.6.0，执行以下命令。基线取变更前的 main，使用完整提交哈希。先检查类型、测试及构建，再检查打包内容。

```bash
git fetch origin main
pnpm install --frozen-lockfile
RELEASE_BASE=$(git rev-parse FETCH_HEAD) pnpm check
pnpm pack
```

3. 将源码和生成的 lib 下的 JavaScript 一起提交。确认 macOS 和 Windows CI 通过。在隔离的 DSH Profile 里验证 Git 安装、本地包安装、启用及打开面板。
4. 合并后从干净的 main 发布。确认本地提交与远端一致，标签未被使用。执行以下命令，记录输出的完整提交哈希。已发布的标签不得移动或覆盖。

```bash
git switch main
git pull --ff-only origin main
pnpm check
pnpm pack
git status --short
git rev-parse HEAD
```

确认工作区干净并核对安装包后再执行：

```bash
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "Agent Market $tag"
git push origin "refs/tags/$tag"
```

5. 在 GitHub Release 附上对应的 tgz、更新说明、兼容的 DSH 版本及完整提交哈希。核对标签所指提交和压缩包内 package.json 的版本。

## 自动检查与更新限制

CI 对 PR 比较目标分支，对 main 推送比较推送前的提交。插件内容发生变化时版本必须递增。标签构建还检查标签与包版本一致。建议将 CI 设为 main 的必需合并检查。直接推送触发的 CI 只能在推送后报告问题。

DSH 0.3.0-rc.1 的插件管理器只为注册表来源列出新版。Git 更新需要更高的精确版本和同仓库同目录的固定提交，例如 `git+https://github.com/junyi-deep/dsh-agent-market.git#<40位提交哈希>`。版本标签用于定位发布，不能单独触发桌面端更新提示。

### 通过 GitHub Actions 上传安装包

若本地无法直传附件，先在 GitHub 为已有版本标签创建 Release 草稿。在 main 上手动运行「Upload verified Agent Market package」，填写版本标签和实测 tgz 的 SHA-256（使用 `sha256sum` 或 `shasum -a 256`）。工作流从标签重新构建，只有校验值相同才会向草稿添加安装包，不覆盖已有附件。确认附件后再发布草稿。
