# Agent Market 发布规范

以 `package.json` 的 `version` 为准。一次发布可以包含多个开发提交。合并到 main 前统一升级版本，纯文档或测试变更可以沿用原版本。

| 变更 | 递增规则 | 示例 |
| --- | --- | --- |
| 修复或兼容性调整 | 补丁号 | 0.4.2 → 0.4.3 |
| 向后兼容的新功能 | 次版本号 | 0.4.2 → 0.5.0 |
| 不兼容的配置、接口或数据变化 | 主版本号 | 0.4.2 → 1.0.0 |

## 发布流程

1. 同步修改 package.json、README 的版本和兼容性说明，在 CHANGELOG.md 顶部添加版本及用户可见变化。仅在验证宿主兼容性后修改 engines.dsh。
2. 使用 Node.js `^24.22.3 || >=26.13.1` 和 pnpm 12.6.0，执行以下命令。基线取变更前的 main，使用完整提交哈希。检查发布信息、类型、测试及编译结果。

```bash
git fetch origin main
pnpm install --frozen-lockfile
RELEASE_BASE=$(git rev-parse FETCH_HEAD) pnpm check
```

3. 将源码和生成的 lib 下的 JavaScript 一起提交。确认 macOS 和 Windows CI 通过。在隔离的 DSH Profile 里验证 Git 直接安装、启用及打开面板。
4. 合并后从干净的 main 发布。确认本地提交与远端一致，标签未被使用。执行以下命令，记录输出的完整提交哈希。已发布的标签不得移动或覆盖。

```bash
git switch main
git pull --ff-only origin main
pnpm check
git status --short
git rev-parse HEAD
```

确认工作区干净且 main 的 CI 通过后，创建并推送标签。

```bash
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "Agent Market $tag"
git push origin "refs/tags/$tag"
```

5. 标签 CI 通过后，在完整检出且没有未发布本地版本标签的 main 上生成市场索引。索引记录已发布版本的提交哈希，必须在创建标签后单独提交。不要把标签移到索引提交上。

```bash
git fetch origin --tags
node scripts/market-index.mjs --write
node scripts/market-index.mjs
git diff -- index.json
git add index.json
git commit -m "Update DSH market index for $tag"
git push origin main
```

6. 检查 [线上索引](https://raw.githubusercontent.com/junyi-deep/dsh-agent-market/main/index.json) 最前面的版本、`engines.dsh` 和 `source.commit`。提交必须等于 `git rev-parse "$tag^{commit}"` 的输出。若缓存仍是旧内容，待其更新后再检查。在隔离 Profile 用上个兼容版本从「发现」刷新并执行更新，确认新版本已运行。
7. 在 GitHub Release 写明更新内容、兼容的 DSH 版本、索引地址，以及固定到发布提交的 Git 地址。发布流程不生成或上传 tgz 附件。

## 自动检查与更新限制

CI 在分支及 PR 上核对索引与当前提交历史中的稳定版本标签。标签构建时尚未产生该标签的索引提交，因此跳过索引同步检查。

CI 对 PR 比较目标分支，对 main 推送比较推送前的提交。插件内容发生变化时版本必须递增。标签构建还检查标签与包版本一致。建议将 CI 设为 main 的必需合并检查。直接推送触发的 CI 只能在推送后报告问题。

用户端的索引添加、旧来源迁移及更新步骤见 [README](../README.md#安装)。只有标签或 GitHub Release 而没有同步 index.json 时，「发现」不会列出该版本。
