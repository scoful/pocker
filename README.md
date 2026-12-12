# Pocker

**_让每个人都有自己的 Docker 私服，Make Docker Great Again。_**

一个基于 Next.js 开发的全栈 Docker 镜像仓库管理系统，专为将 Docker Hub
镜像高效转存至华为云容器镜像服务（SWR）而设计。

支持一键部署，彻底解决镜像拉取缓慢问题，保障数据安全，让您完全掌控自己的 Docker
数据，我的 Docker 我做主。

<div align="center">
  <img src=".github/screenShots/3.png" alt="3" width="800" />
</div>

## 体验地址
- https://pocker4u.vercel.app/
- 访问密钥：pocker4u

## 快速开始

### 方式一：交给 AI 自动部署（推荐）

把仓库拉到本地，用你的 AI 编码工具（支持仓库内指引文件的都可以）打开这个目录，直接说：

> **帮我部署这个项目**

AI 会按仓库内置的 [SKILL.md](SKILL.md) 引导你准备凭据（GitHub Token、华为云 AK/SK、Vercel
Token），自动完成环境体检 → 创建部署仓库与 Vercel 项目 → 上线 → 验收，全流程幂等、可随时重跑。
获取凭据前先看[环境变量获取图文指南](https://pocker-doc.vercel.app/quickStart/stepTwo)；密钥只由你填写在本地 `.env.local`，不要发到 AI 对话里。网络参数、命名冲突、登录墙取舍等说明见 [docs/DEPLOY.md](docs/DEPLOY.md)。

### 方式二：手动 Vercel 一键部署

点击下方按钮在浏览器里完成，环境变量说明见下一步简化版本或[详细图文步骤在线文档](https://pocker-doc.vercel.app/)

[![](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fscoful%2Fpocker&env=ACCESS_KEY,GITHUB_TOKEN,HUAWEICLOUD_AK,HUAWEICLOUD_SK&envDescription=%E4%B8%8A%E9%9D%A2%E7%9A%84%E7%8E%AF%E5%A2%83%E5%8F%98%E9%87%8F%E8%8E%B7%E5%8F%96%E6%96%B9%E6%B3%95%E8%AF%B7%E7%9C%8B%E2%86%92&envLink=https%3A%2F%2Fpocker-doc.vercel.app%2FquickStart%2FstepTwo&project-name=pocker&repository-name=pocker)

### 获取环境变量
**建议查看[获取环境变量在线文档](https://pocker-doc.vercel.app/quickStart/stepTwo)**
- ACCESS_KEY，系统登录凭证，请设置一个安全的密钥值，用于系统身份验证和访问控制。**建议用 32 位以上的随机串**（`openssl rand -hex 32`）——密钥偏弱时登录成功后会提示一次，但不阻止使用
- GITHUB_TOKEN，访问[GitHub令牌设置](https://github.com/settings/tokens/new)创建一个新的访问令牌（classic token），有效期建议设置为永久，**_注意：必须勾选 `repo` 和 `workflow` 两项权限_**。只勾 `workflow` 会导致创建中转仓库返回 403、页面卡在"创建中转仓库"这一步
- HUAWEICLOUD_AK，访问[华为云控制台](https://console.huaweicloud.com/iam/)获取ak，创建一个新的“用户组”并只授予**SWR FullAccess**权限，然后在这个用户组下创建一个新的“用户”，**_注意：创建时只需授予 SWR FullAccess 权限即可_**
- HUAWEICLOUD_SK，访问[华为云控制台](https://console.huaweicloud.com/iam/)获取sk，**_注意：与HUAWEICLOUD_AK配套使用，同样只需授予 SWR FullAccess 权限_**

> 只需要上面 4 个变量。区域会自动识别，SWR 的 docker 登录用户名与密码会由 AK/SK 自动推导，
> 因此**不需要**再去控制台生成"长期有效登录指令"。（旧版的 `NEXT_PUBLIC_HUAWEICLOUD_USERNAME` 与
> `HUAWEICLOUD_PASSWORD` 仍然兼容，但可以留空不配。）

### 自动更新

部署时 AI 会询问是否开启（也可用 `--auto-update on/off` 指定）。开启后：上游发布新版本时，你的部署仓库每 6 小时自动同步一次并触发重新部署（只同步已发布版本；运行记录在部署仓库的 Actions 页）。

**想立刻更新，不用等**：站点检测到上游发布新版本时会弹提示，点提示里的「立即更新」就会立刻触发一次同步（走 GitHub 的 `workflow_dispatch`，立即入队）。为什么需要这个按钮：GitHub 的定时任务（cron）是"尽力而为"的调度，高峰期会迟到几小时甚至整次丢掉触发——所以自动更新开启后也可能延后，急着更新就点按钮或重跑 `deploy.mjs`。

**同步失败了？站点会自己修好，你不用管。** 同步工作流文件（`.github/workflows/auto-update.yml`）受一条 GitHub 平台限制：部署仓库自己拿到的 `GITHUB_TOKEN` 不允许创建/修改 `.github/workflows/` 下的文件（`workflows` 是 GitHub App 权限，工作流里声明不了）。所以这份文件必须与上游逐字节一致，否则副本的同步会被 GitHub 拒绝、永久卡住。站点持有带 `workflow` 权限的令牌，检测到新版本时（或你点「立即更新」时）会先把这份文件对齐回上游，同步随即恢复正常——全程不需要你做任何事。相关说明与排查见 [docs/DEPLOY.md](docs/DEPLOY.md) 第九节。

部署后也可以随时在站点的"GitHub 配置"页开关自动更新。

### 修改 Vercel 环境变量（可选）
**每次修改后要重新部署才能生效**
1. 在 Vercel 项目控制面板中，进入 Settings → Environment Variables 页面
2. 可以看到上述配置的所有环境变量
3. 修改后，点击 Redeploy 重新部署项目
4. 部署完成后即可开始使用系统，尽情体验吧！

## 系统截图

<div align="center">
  <img src=".github/screenShots/1.png" alt="1" width="1500" />
  <img src=".github/screenShots/2.png" alt="2" width="1500" />
</div>

## 详细文档

- [在线文档](https://pocker-doc.vercel.app/)

## 主要功能

- 🔐 密钥验证登录
- 🤖 AI 自动部署：preflight 体检 / 一条命令部署 / 端到端验收，全流程幂等可重跑（入口见根目录 [SKILL.md](SKILL.md)）
- 🌍 区域自动识别：读取账号下已启用的区域并按已有镜像的组织数量排序，无需自己查区域代码
- 📦 镜像仓库管理
    - 创建/删除镜像仓库
    - 搜索镜像
    - 按公开/私有筛选
    - 按转存来源平台筛选（Docker Hub / GHCR）并显示来源徽章
    - 公开/私有仓库切换
- 🏷️ 标签管理
    - 查看镜像标签列表
    - 标签显示来源平台并跳回原始页面（Docker Hub / GHCR，仅限本站转存过的标签）
    - 创建新标签（基于已有镜像）
    - 删除标签
    - 搜索标签
    - 复制标签pull地址
- 👥 命名空间管理
    - 创建/删除命名空间
    - 查看命名空间列表
- 📊 用量统计查看
    - 查看命名空间数量、镜像仓库数量、标签数量、存储空间大小、下行流量大小
- ⚙️ GitHub Actions 自动化
    - 自动创建/配置用于中转的 GitHub 仓库
    - 自动配置用于中转的工作流
    - 完整转存多架构镜像（skopeo 复制清单列表，arm64 等架构不会被压成 amd64）
    - SWR 登录凭据自动写入中转仓库的 Actions Secrets，不落在工作流文件和构建日志里
    - 查看构建日志
- 🌓 支持暗黑模式
- 🎯 新手引导功能
- 🔄 新版本提醒与一键更新：自动检测上游发布的新版本，提示里可直接点「立即更新」；开启自动更新的站点还会由上游发版自动同步（GitHub 定时调度是 best-effort，可能延迟，见下方「自动更新」）

## 技术栈

- Next.js (Pages Router)
- Tailwind CSS
- Driver.js (新手引导)
- GitHub API
- 华为云 SDK

## 环境要求

- Node.js 18.18+（Next.js 15 的要求）
- 华为云账号密钥
- GitHub 账号密钥

## 开发

```bash
# 安装依赖
pnpm install

# 开发环境运行
pnpm dev

# 构建
pnpm build

# 生产环境运行
pnpm start
```

## TODO

- ~~开发阿里云版本(已放弃,因阿里云免费版不支持SDK调用)~~
- ~~开发腾讯云版本（已完成，但发现速度受限，已放弃）~~
- 开发华为云版（已完成）


## 许可证

MIT

## ❤️ 支持项目

如果这个项目对你有帮助，欢迎请作者喝杯瑞幸，一杯在手，幸运共有 ☕

<div align="center">
  <img src="http://scoful-picgo.oss-ap-southeast-1.aliyuncs.com/picgo/wx.jpg" alt="微信" width="300" />
  <img src="http://scoful-picgo.oss-ap-southeast-1.aliyuncs.com/picgo/zfb.jpg" alt="支付宝" width="300" />
</div>

## Star 趋势

[![Stargazers over time](https://starchart.cc/scoful/pocker.svg?variant=adaptive)](https://starchart.cc/scoful/pocker)

You are my ![Visitor Count](https://profile-counter.glitch.me/scoful/count.svg)th visitor
