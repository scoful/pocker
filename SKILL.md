---
name: deploy-pocker
description: Deploy the Pocker project (a self-hosted Docker registry UI on Vercel + Huawei Cloud SWR) autonomously. Use when the user asks to deploy, set up, publish, or update a Pocker instance — covers credential collection, preflight checks, GitHub/Vercel provisioning, deployment and post-deploy verification. 用户要求部署/上线/发布/更新 Pocker 站点时使用。
---

# Pocker 自动部署

目标：让第一次接触本项目的人，在 AI 协助下完成一次完整部署。
故障排查与参数细节见 [docs/DEPLOY.md](docs/DEPLOY.md)；本文件只保留执行程序。

## 铁律

- 脚本幂等：任何一步失败，修复后重跑同一命令即可，不会留下半成品。
- 凡是浏览器里办的事（注册账号、创建令牌、GitHub App 授权）只能用户做，AI 负责引导并等待。
- **密钥绝不进对话**：绝不让用户把任何密钥粘贴到对话里。先 `node scripts/preflight.mjs --init-env` 生成 `.env.local` 模板，由用户自行编辑填写，AI 只靠 preflight 复检（掩码输出）确认。
- **步骤指引给官方文档**：凭据获取的图文步骤在 https://pocker-doc.vercel.app/quickStart/stepTwo 与 docs/DEPLOY.md 第一节——把链接给用户，AI 不要凭记忆转述步骤。
- 未经用户明确要求，绝不 push 到 origin（上游仓库）。
- 网络直连失败时，先问用户"你本机有代理吗？地址多少？"，再用 `--proxy <地址>` 重跑。

## 流程

### 1. 引导用户备齐凭据（唯一的人工环节）

**先把获取环境变量的图文指南发给用户**（这是必做步骤，不能只说“去看文档”）：https://pocker-doc.vercel.app/quickStart/stepTwo。然后跑 `node scripts/preflight.mjs --init-env` 生成 `.env.local` 模板（只补缺失键，不覆盖已有值），让用户**自己编辑填写**——密钥绝不能进对话。若用户问“这些值怎么获取”，回答第一行仍先给这个链接，再补充简要说明。

| 凭据 | 要点 |
|---|---|
| `HUAWEICLOUD_AK/SK` | 子用户只授 SWR FullAccess；SK 只在创建时显示一次 |
| `GITHUB_TOKEN` | classic，勾 `repo` + `workflow`，建议永久 |
| `VERCEL_TOKEN` | Scope 选 **Full Account**（选具体项目会导致建项目/部署 403），建议不过期 |
| `ACCESS_KEY` | 可留空，deploy.mjs 会生成强随机值并**填入 `.env.local` 那一行**（模板里的空占位行 `ACCESS_KEY=` 同样会被填上，不用手改） |

用户填完 → preflight 复检。另有一个浏览器动作：安装 Vercel GitHub App（preflight 给链接；该项只警告不阻断——接口查询受网络/索引延迟影响可能漏报，**"未连接"不是结论**，最终以 deploy 的仓库探测和真实构建结果为准；人工核对在 GitHub Settings → Vercel → Configure）。

### 2. 体检

```bash
pnpm install               # 没有 pnpm 就 npm install
node scripts/preflight.mjs
```

验收：输出"全部通过"。任何 ✗ 按提示补齐后重跑。

### 3. 问用户两个决策（别漏问任何一个）

- **站点访问控制（Vercel Authentication）**：不开（知道网址即可访问，ACCESS_KEY 把守功能入口）还是开 `all`（访客需 Vercel 登录）？→ `--sso none/all`
- **自动更新开不开**：开启后上游发新版本时，部署仓库每 6 小时自动同步并重部署（只同步已发布版本）→ `--auto-update on/off`。**必须问，且非交互下必须显式传参**：不传脚本会直接报错退出，不会静默落默认值。

> 部署仓库是公开上游本身时（AI 复用了 origin），deploy 会自动跳过自动更新配置——开/关都会直接改公开仓库，绝不自动发生。

### 4. 部署

```bash
node scripts/deploy.mjs --sso none        # 或 all，按用户选择
```

脚本自动完成：建私有代码仓库 → 推 master → 建 Vercel 项目（环境变量/Git 关联/访问控制）→ 触发部署等 READY → 建中转仓库 `myDockerHub`。
验收：输出"部署完成"和站点地址。

### 5. 验证

```bash
node scripts/verify.mjs --url <站点地址> --repo <仓库名>
```

验收：输出"全部通过，部署可用"。deploy 改过名时 verify 必须带同样的 `--repo/--project`。

### 6. 交付

告诉用户：站点地址、`ACCESS_KEY` 在 `.env.local` 的哪一行（**不要把值打印到对话里**，让用户自己打开文件看）、以及"首次转存时网站会自动写入中转工作流与 Secrets，无需手动配置"。另外说明更新方式：站内检测到新版本会弹提示，点「立即更新」即可同步；开了自动更新的站点还会由 GitHub 定时任务自动同步（该调度是 best-effort，可能延迟数小时）。

## 更新已有部署

```bash
git fetch origin
node scripts/deploy.mjs --sso <与首次一致>
node scripts/verify.mjs
```
