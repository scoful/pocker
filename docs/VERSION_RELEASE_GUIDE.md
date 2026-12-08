# Pocker 版本发布与自动更新指南

## 📋 目录
- [作者发布新版本流程](#作者发布新版本流程)
- [自动更新底层逻辑](#自动更新底层逻辑)
- [用户自动更新配置](#用户自动更新配置)
- [故障排除](#故障排除)

## 🚀 作者发布新版本流程

> 以下步骤可用 `scripts/release.mjs`（或 `scripts/release.bat`）一键完成：自动改双版本号、提交、打 tag、推送，支持 dry-run 预检。

### 1. 版本号更新
作者需要同时更新两个文件中的版本号：

```bash
# 1. 更新应用版本号
src/config/version.js
export const APP_CONFIG = {
    version: 'v0.2.3', // 更新这里
    // ...
};

# 2. 更新包版本号
package.json
{
    "version": "0.2.3", // 更新这里
    // ...
}
```

### 2. 创建Git Tag
```bash
# 提交代码
git add .
git commit -m "Release v0.2.3: 新功能描述"

# 创建并推送tag
git tag v0.2.3
git push origin v0.2.3
git push origin master
```

### 3. 版本发布检查清单
- [ ] 更新 `src/config/version.js` 中的版本号
- [ ] 更新 `package.json` 中的版本号
- [ ] 确保版本号格式为 `v主版本.次版本.修订版本`
- [ ] 创建对应的Git Tag
- [ ] 推送代码和Tag到GitHub
- [ ] 验证GitHub Tags页面显示新版本

## 🔄 自动更新底层逻辑

### 架构概览
```
作者发版（release.mjs 改 version.js 并推送 master）
    ↓ 6 小时内
用户部署仓库的 auto-update 工作流（schedule 触发）
    ↓ 检测到上游 version.js 变化
git reset --hard 到上游 master → force push → Vercel 自动重新部署
```

### 1. 版本检查机制（更新提醒）

- 用户访问应用时，`useVersionCheck` Hook 调用 `/api/github/latest-tag`
- 读取上游仓库最新 tag 与本地 `APP_CONFIG.version` 做语义化比较
- 有新版本且 24 小时内没关闭过通知时，显示更新提示

### 2. 自动同步工作流

文件位置：用户部署仓库的 `.github/workflows/auto-update.yml`（由 deploy.mjs 在部署时写入，opt-in）。

触发条件：每 6 小时定时 + 手动（workflow_dispatch）。

核心逻辑（镜像式同步）：
```bash
# 1. 同步信号 = 上游 version.js 的内容：作者没发版就什么都不做
#    （未发布的 master 提交不会波及任何部署副本）
git fetch upstream master
比较 upstream/master 与 HEAD 的 src/config/version.js

# 2. 有新版本才镜像同步：完全对齐上游 master 并 force push
#    工作流文件本身也在上游仓库里，随之更新到最新（自愈）
git reset --hard upstream/master
git push origin HEAD:master --force
```

### 3. 关键设计原则

- **防自引用**：在上游仓库自身上永不运行（job 级 `if: github.repository != 'scoful/pocker'`）
- **只同步已发布版本**：version.js 不变就不动作，避免无意义的空部署
- **分支固定**：只推 master（deploy.mjs 管控分支纪律，verify 检查生产分支）
- **无第三方依赖**：不使用任何第三方 Action；失败直接体现在 Actions 运行状态

## 👥 用户自动更新配置

### 1. 开启方式

- **部署时**：deploy.mjs 会询问"要不要开启自动更新"，选开启即可
- **已部署的站点**：重跑 `node scripts/deploy.mjs`（选择开启，或加 `--auto-update on`）

### 2. 配置验证

- 跑 `node scripts/verify.mjs` 会检查自动更新工作流是否就位、内容是否与上游一致
- 运行记录在部署仓库的 Actions 页可见；不需要时在仓库里禁用该工作流即可

## 🔧 故障排除

### 常见问题

#### 1. 版本检查失败
**症状**：不显示更新通知
**原因**：
- GitHub API限制
- 网络连接问题
- Token权限不足

**解决方案**：
```javascript
// 检查控制台错误日志
console.error('Failed to check version:', error);
```

#### 2. 自动更新失败
**症状**：GitHub Actions工作流失败
**原因**：
- 权限不足
- 仓库不存在
- 网络问题

**解决方案**：
- 检查GitHub Actions日志
- 验证Token权限
- 重跑 deploy.mjs 可对齐工作流（或先跑 verify.mjs 看工作流是否与上游一致）

#### 3. 版本号不匹配
**症状**：显示错误的版本信息
**原因**：
- `src/config/version.js` 与 `package.json` 版本不一致
- Git Tag格式错误

**解决方案**：
```bash
# 确保版本号格式一致
src/config/version.js: 'v0.2.3'
package.json: '0.2.3'
Git Tag: v0.2.3
```

### 调试工具

#### 1. 版本检查API
```bash
# 手动测试版本检查
curl -X GET "https://your-app.vercel.app/api/github/latest-tag"
```

#### 2. 本地测试
```javascript
// 在浏览器控制台测试
localStorage.removeItem('pocker_update_notification_dismissed_at');
// 刷新页面查看是否显示更新通知
```

#### 3. 工作流日志
- 访问GitHub仓库的Actions页面
- 查看具体的工作流执行日志
- 检查失败步骤的详细信息

## 📝 最佳实践

### 作者发布
1. 遵循语义化版本规范
2. 每次发布都要创建对应的Git Tag
3. 确保版本号在所有文件中保持一致
4. 发布前在测试环境验证功能

### 用户配置
1. 使用私有仓库保护代码安全
2. 定期检查自动更新工作流状态
3. 关注GitHub Issues中的同步失败通知
4. 备份重要的自定义配置

### 监控维护
1. 定期检查GitHub API使用限制
2. 监控自动更新工作流的成功率
3. 及时处理用户反馈的更新问题
4. 保持文档的及时更新
