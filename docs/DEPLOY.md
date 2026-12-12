# 部署指南（面向人和 AI）

目标是：**第一次接触本项目的人，把仓库交给 AI，AI 能带着 TA 完成一次完整部署。**

分工原则：凡是能在浏览器里一键办的事（注册、创建令牌、授权），只能由人来做；其余全部由 AI 通过脚本完成。

```
node scripts/preflight.mjs   # 体检：缺什么会直接告诉你
node scripts/deploy.mjs --sso none
node scripts/verify.mjs
```

三个脚本都是幂等的：重复跑安全，中途失败修好后重跑即可。

## 一、人要做的事（一次性，约 15 分钟）

**第一句话先把图文指南发给用户**（这是必做步骤，不要只描述“去看文档”）：[环境变量获取图文步骤](https://pocker-doc.vercel.app/quickStart/stepTwo)。然后再说明需准备的变量；若用户问“这些值怎么获取”，回答开头仍先给该链接。

| # | 要办什么 | 去哪办 | 注意 |
|---|---|---|---|
| 1 | 华为云 AK/SK | [IAM 控制台](https://console.huaweicloud.com/iam/)：建一个用户组，只授予 **SWR FullAccess**；在该组下建子用户，取 AK/SK | 权限多了不安全，少了区域识别会失败；SK 只在创建时显示一次 |
| 2 | GitHub Token（classic） | [github.com/settings/tokens/new](https://github.com/settings/tokens/new)：勾 **repo** 和 **workflow**，有效期选永久 | 只勾 workflow 会导致创建仓库 403；fine-grained token 权限模型不同，建议 classic |
| 3 | Vercel Token | [vercel.com/account/tokens](https://vercel.com/account/tokens) | API 部署的凭据。**Scope 选 Full Account**——选了某个具体项目会导致建项目/部署接口 403。只有账号下有多个团队时才需要在 `.env.local` 指定 `VERCEL_TEAM_ID`（单团队/个人账号自动识别） |
| 4 | 安装/检查 Vercel GitHub App | [安装入口](https://github.com/apps/vercel/installations/new) / [已安装应用设置](https://github.com/settings/installations) | 它是 Vercel 发布在 GitHub 上的仓库集成（不是手机应用）：装上后 Vercel 才能收到你的 push 并自动部署。**Repository access 选 All repositories**，或确认所选仓库包含部署仓库。预检 API 可能受网络/缓存影响，仅作提示；在 GitHub Settings → Vercel → Configure 检查授权范围，最终以 Vercel 是否能拉取并构建目标仓库为准。 |
| 5 | （可选）`ACCESS_KEY` | 交给 AI 生成即可（`openssl rand -hex 32`） | 站点登录密钥；不提供（含模板里的空行 `ACCESS_KEY=`）则 deploy.mjs 自动生成并**填入那一行** |

备齐后**不要把密钥发给 AI**——让 AI 跑 `node scripts/preflight.mjs --init-env` 生成 `.env.local` 模板（只补缺失的键，不覆盖已有值），然后你用编辑器自行填写：

```
GITHUB_TOKEN=      # 第 2 步创建的
VERCEL_TOKEN=      # 第 3 步创建的
HUAWEICLOUD_AK=    # 第 1 步创建的
HUAWEICLOUD_SK=    # 第 1 步创建的
ACCESS_KEY=        # 可留空，由 deploy.mjs 生成
# VERCEL_TEAM_ID=  # 多团队账号才需要；单团队/个人账号会自动识别
```

> ⚠️ 密钥一旦发进 AI 对话就应视为泄露，建议立即撤销重建。填完让 AI 重跑 preflight 复检——复检只输出 ✓/✗ 和掩码，不需要看到值。

## 二、AI 执行流程

### 第 1 步：安装依赖并体检

```bash
pnpm install               # 新 clone 的仓库必须先装依赖：preflight 要用 node_modules 里的华为云 SDK
node scripts/preflight.mjs # 机器上没有 pnpm？npm install 一样可以，脚本只认 node_modules
```

验收标准：最后输出"全部通过"。任何 ✗ 都按提示补齐后重跑。
这一步会探测 Vercel GitHub 命名空间并给出提示；查询结果不作为安装与否的最终结论，授权范围可在 GitHub Settings → Vercel → Configure 查看。实际能否读取目标仓库以部署构建结果为准。

### 第 2 步：确认两个部署决策（都要问用户）

**① 站点访问控制（Vercel Authentication）开不开？**

- 不开：知道网址的人都能访问。自用推荐——反正还有 ACCESS_KEY 挡着功能入口。
- 开 `all`：打开站点要先登录 Vercel 账号（适合"不想让任何人看到"）。

问完后传给脚本：`--sso none`（不开）或 `--sso all`（全开）。
不传参数且无交互终端时，deploy.mjs 会拒绝执行并提示这一步。

**② 自动更新开不开？**

- 开：上游发新版本时，部署仓库每 6 小时自动同步并重部署（只同步已发布版本）→ `--auto-update on`
- 关：以后手动更新（重跑 deploy.mjs）→ `--auto-update off`

**必须问用户，且非交互下必须显式传参**：没有交互终端又没传 `--auto-update` 时，deploy.mjs 会报错退出，不再静默默认关闭。部署仓库是公开上游本身时（复用 origin 的情况），deploy 会自动跳过自动更新配置：开/关都会直接改公开仓库，绝不自动发生。

### 第 3 步：部署

```bash
node scripts/deploy.mjs --sso none
```

脚本做的事（全部幂等）：

1. 创建你的 GitHub 私有代码仓库（默认名 `pocker`），把上游 `master` 推上去
2. 创建 Vercel 项目（默认名 `pocker`）：框架 Next.js、写入环境变量、关联 Git 仓库、按第 2 步的决定设置访问控制
3. 部署：push 已触发 Vercel 自动构建，脚本按 commit 找到它并等 READY（首次部署等不到时才显式触发；通常 2-5 分钟）
4. 创建中转仓库 `myDockerHub`（私有）；转存工作流与 SWR Secrets 由网站在**首次转存时自动写入**，不需要提前手动配

验收标准：输出"部署完成"和站点地址。

分支约定：**部署远端永远叫 `master`**。脚本默认推 `origin/master`（发布过的代码，不是当前分支）；要部署本地其他提交用 `--ref`。Vercel 生产分支应为 master（verify 会检查）。

### 第 4 步：验证

```bash
node scripts/verify.mjs --url <第 3 步输出的站点地址>
```

验收标准：输出"全部通过，部署可用"。
它实际验证：站点 200、ACCESS_KEY 能登录、区域识别接口可用（等于验证了 AK/SK 在生产环境生效）、中转仓库三件套状态。
**第 2 步开了访问控制也不影响自动验证**：verify 会以项目所有者身份生成 Vercel 的"自动化绕过"密钥（Protection Bypass for Automation，官方给 CI/E2E 用的机制），带上它照常过墙检查；只有生成失败时才转人工。

### 第 5 步（人）：登录使用

打开站点 → 输入 ACCESS_KEY → 完成。之后所有功能（创建命名空间、镜像转存等）都在站点内完成。

## 三、命名与冲突

| 资源 | 默认名 | 改名方式 | 已存在时 |
|---|---|---|---|
| GitHub 代码仓库 | `pocker` | `--repo <名>` | 复用：把上游 master 推到它的 master 分支（分叉会拒绝，`--force` 才覆盖） |
| Vercel 项目 | `pocker` | `--project <名>` | 复用：改写它的 4 个环境变量与访问控制（其他变量不动）；Git 关联对不上会拒绝 |
| GitHub 中转仓库 | `myDockerHub` | ❌ 不可改 | 复用：工作流与 SWR Secrets 由网站在首次转存时自动刷新（自愈） |

`myDockerHub` 与站内逻辑（`src/utils/github.js` 的 `TRANSFER_REPO_NAME`）是同一个常量语义，两边必须一致，所以不提供改名。
Vercel 分配的站点域名（`<项目名>.vercel.app`，被占用时会自动加后缀）不需要你操心，verify 会输出真实地址。

## 四、网络与代理（AI 必读）

部署脚本的既定策略：**直连优先，失败才走代理**（有些人的代理没开，走了反而失败）。

- 代理地址**因人而异**，脚本绝不写死。网络不通时，AI 应先问用户："你本机有代理吗？地址是多少？"（Clash 常见 `http://127.0.0.1:7890`，V2Ray 常见 `10809` 端口），然后用 `--proxy <地址>` 传入，或让用户写进环境变量 `HTTPS_PROXY`
- 华为云检查用的是华为云官方 SDK，**不走 `--proxy` 封装**：SDK 请求 DNS/网络抖动失败时，换网络环境（切 Wi-Fi/热点）重跑即可。`NODE_USE_ENV_PROXY=1` 前缀可让 Node 原生 fetch 走系统代理（对 GitHub/Vercel 接口有效），对华为云 SDK 无效
- Vercel 的 git-namespaces 响应是**顶层数组**（`id` 为数字），别按 `{items: []}` 解析——按错形状会永远读到空数组、把已连接误报成未连接（历史 bug，已修）。该接口不接受 `teamId` 参数
- 仓库级授权用 `GET /v1/integrations/search-repo`（需要 `namespaceId` + `provider=github`）做正向探测：精确命中即说明 Vercel 能看到该仓库；**空结果可能是新建仓库的索引延迟，不能当作未授权结论**，所以只提示不阻断
- **100% 可靠的人工确认**（零网络依赖）：浏览器打开 https://github.com/settings/installations → 找到 Vercel → Configure → 看 Repository access 是否覆盖部署仓库。API 查询只是预警，**deploy + verify 本身才是最终确认**：部署构建若因仓库无权访问失败，deploy 会给出针对性排查指引

## 五、常用参数

| 参数 | 用在哪 | 说明 |
|---|---|---|
| `--sso none/all/preview/prod_deployment_urls_and_all_previews/all_except_custom_domains` | deploy | 访问控制；`none` = 不开启 |
| `--repo <名字>` / `--project <名字>` | deploy/verify | 代码仓库 / Vercel 项目名（默认都是 pocker）。**deploy 改过名，verify 要传同样的参数**，否则 verify 找不到项目 |
| `--ref <引用>` | deploy | 部署哪个提交，默认 `origin/master`（发布过的代码）；`--ref HEAD` 部署本地当前分支 |
| `--proxy <地址>` | 全部 | 网络直连失败时的代理地址（地址问用户要） |
| `--skip-transfer` | deploy | 不创建中转仓库 |
| `--force` | deploy | 远端 master 与本地分叉时强制覆盖（会丢掉远端独有提交，慎用） |
| `--dry-run` | deploy | 只打印计划不执行 |
| `--url <地址>` | verify | 手动指定站点地址（默认自动取最新生产部署） |

## 六、已有部署怎么更新

```bash
git fetch origin
node scripts/deploy.mjs --sso <与首次一致>
node scripts/verify.mjs
```

deploy.mjs 幂等：仓库已存在就重新推送 master，项目已存在就只对齐环境变量和访问控制，然后触发新部署。

## 七、两种部署路径（为什么需要装 Vercel GitHub App）

- **Git 联动（本指南默认）**：Vercel 项目关联 GitHub 仓库，push 到 master 自动部署。要求 Vercel GitHub App 已安装——这是唯一无法用 API 代办的浏览器操作。预检的 API 查询只作提示（网络/缓存会造成假阴性），**最终以能否拉到仓库并构建成功为准**：deploy 会在创建仓库后用 repo 搜索做正向探测，构建失败时按上面 `repo_not_found` 一条排查。
- **纯 API 上传（备选）**：`POST /v13/deployments` 直接上传文件部署，完全不依赖 GitHub App。但更新不再由 push 自动触发，需要另行设计触发机制。当前脚本未实现此路径；如果用户装不了 GitHub App，先按人工方式在 Vercel 控制台导入仓库。

## 八、故障排查

| 症状 | 原因与处理 |
|---|---|
| 创建仓库 403 | GitHub token 缺 `repo` 权限，重新生成并勾选 |
| 写工作流文件 403 | 缺 `workflow` 权限，重新生成并勾选 |
| 创建 Vercel 项目报 `repo_not_found` | Vercel 侧没拿到你仓库的授权：打开 github.com/settings/installations → Vercel → Configure，把 Repository access 改成 All repositories 并 Save（若页面出现"Review request"权限更新提示，一并批准），然后重跑 deploy |
| 直连超时 / 网络错误 | 问用户是否有代理及地址，用 `--proxy <地址>` 重跑（详见"网络与代理"） |
| 打开站点跳到 Vercel 登录页 | 部署时开了 `--sso`；用 Vercel 账号登录即可，或重新 deploy 时选不开启 |
| verify 报登录失败 / 两项 401 | 本地与 Vercel 上的 ACCESS_KEY 不一致（改过环境变量必须重新部署）。**跑过 `deploy.mjs` 会自动对齐**：它用本地值覆盖 Vercel。若本地是空行请重跑 deploy.mjs——空占位行会被填入生成值（历史 bug：只判"行存在"导致生成的值既不落盘也不打印，Vercel 上留了个谁也不知道的值，站点等于锁死；已修） |
| verify 报区域识别失败 | 华为云子用户权限不是 SWR FullAccess，或 AK/SK 写错；对照第一节第 1 条 |
| 部署分支不对 / 更新不生效 | Vercel 的 Production Branch 不是 master，Settings → Git 改回 master |
| 自动更新运行报 `refusing to allow a GitHub App to create or update workflow ... without workflows permission` | 部署仓库里的 `auto-update.yml` 与上游不一致。GitHub 不允许 `GITHUB_TOKEN` 改 `.github/workflows/` 下的文件（`workflows` 是 GitHub App 权限，工作流里声明不了），所以每次同步里只要带上这份文件的改动就会被拒。**正常情况站点会自愈**：打开站点（登录后）→ 检测到新版本时站点用 PAT 把这份文件对齐回上游 → 下一次定时同步或点「立即更新」即恢复。彻底手动修也行：站点的「GitHub 配置」页把自动更新关掉再打开，或重跑 `deploy.mjs` |
| 转存镜像失败 | 先看网站《构建日志》里的工作流输出；多数是源镜像地址写错或目标仓库不存在（先在网站里创建镜像仓库） |

## 九、自动更新（opt-in）

deploy.mjs 会询问是否开启（`--auto-update on|off`，非交互下必须显式传参）。开启后写入 `.github/workflows/auto-update.yml` 到你的部署仓库：

- 每 6 小时对比上游 `version.js`，**只有上游发布新版本才动作**——未发布的 master 提交不会波及你的站点
- 镜像式同步到上游 master 并 force push → Vercel 自动重新部署
- 工作流文件本身也随上游更新（自愈）；运行记录在部署仓库的 Actions 页，随时禁用
- 在上游仓库自身上永不运行（自检）

**定时不可靠，所以还有「立即更新」**：GitHub 的 `schedule` 是 best-effort——实测会迟到几小时，也会整次丢掉触发（某次发版后 3 个槽位只跑了 1 个）。因此站点检测到新版本时会在右下角弹提示，**点「立即更新」即刻触发一次同步**（后端走 `workflow_dispatch`：`POST /api/github/trigger-update`，立即入队；前端每 8 秒轮询运行状态，完成后提示刷新页面）。没开自动更新的站点，提示里的按钮会变成「去开启」。
（曾经把 cron 挪到 `17 */6 * * *` 避开整点拥堵，后来回退了——原因见下面"冻结文件"一节：这份工作流文件的内容不能改。）

**部署后随时开关**：站点的"GitHub 配置"页有自动更新卡片，可直接开启/关闭，无需重跑脚本。它依赖部署仓库定位（`DEPLOY_REPO` 环境变量，deploy.mjs 自动写入）和上游工作流模板（每次开启都拉取上游最新版）。

老用户注意：此前通过站内"GitHub 配置"页配置的旧版工作流仍可工作，但不再进化；重跑 deploy.mjs 选择开启即可切换到新版。

### 九之二、冻结文件：`auto-update.yml` 的内容不能随便改

**平台限制**：GitHub 不允许 `GITHUB_TOKEN` 创建或更新 `.github/workflows/` 下的文件。`workflows` 是 GitHub App 权限，工作流自己的 `permissions:` 里**声明不了**它，Actions 的安装令牌永远拿不到，报错原文：

```
! [remote rejected] HEAD -> master (refusing to allow a GitHub App to create or update workflow
  `.github/workflows/auto-update.yml` without `workflows` permission)
```

**后果**：同步的收尾动作是 `git reset --hard upstream/master && git push --force`。只要这次推送**包含这份工作流文件的改动**，整个 push 会被原子拒绝（分支一点都不动）。而部署副本自己改不动这份文件，所以它会**永久卡在旧版本**上，且用户侧完全无感：没有报错、没有提示，只是版本再也不更新了。2026-12-11 就因为把 cron 从 `0 */6` 改成 `17 */6` 踩过一次，pocker4u 卡在 v1.0.0。

**所以这份文件的内容是冻结的**，两份副本（`.github/workflows/auto-update.yml` 与 `src/pages/api/github/auto-update.js` 的 `BUNDLED_TEMPLATE`）必须一致、且与现网已部署内容一致。`scripts/release.mjs` 会拦住对它的改动（要放行得显式加 `--allow-workflow-change`）。

**唯一能修它的角色是站点**：站点跑在部署环境里，手上有带 `workflow` 权限的 PAT（部署时同一枚 token 写进 Vercel 环境变量）。因此站点负责对齐：

- 站内检测到"有新版本"时（`GET /api/github/auto-update` 返回 `stale: true`），前端自动调 `POST /api/github/auto-update {action:'repair'}`，站点用 PAT 把部署仓库那份对齐回上游 → 下一次定时同步（或点「立即更新」）恢复正常
- 点「立即更新」时也会先对齐，再 `workflow_dispatch`

这条自愈路径的存在理由就是"不要让用户/开发者去排查"：上游即使改了这个文件，用户打开站点一次就会自动修好，不需要重跑脚本、更不需要本地仓库（很多人部署完就把 clone 删了）。剩下的唯一空窗期 = 从发版到该副本被访问一次之间，这段时间它的自动同步是失败的。
