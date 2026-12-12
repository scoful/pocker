import {withAuth} from '@/utils/withAuth';
import {
    checkWorkflowFile,
    writeWorkflowFile,
    deleteWorkflowFile,
    getDeployRepo,
    isUpstreamDeployRepo,
    getUpstreamAutoUpdateTemplate,
    getAutoUpdateWorkflowState,
    alignAutoUpdateWorkflow,
    AUTO_UPDATE_FILE
} from '@/utils/github';

// ⚠️ 这份工作流文件的内容默认不能改（除非你已经想清楚下面这件事）：
//
// GitHub 不允许 GITHUB_TOKEN 创建或更新 .github/workflows 下的文件——workflows 是
// GitHub App 权限，permissions: 里声明不了，Actions 的安装令牌永远拿不到。于是：
//   1. 部署副本的定时同步最后要 force push，只要这次推送包含工作流文件的改动，
//      就会被 GitHub 拒掉（refusing to allow a GitHub App to create or update workflow ...）；
//   2. 副本自己改不动这个文件，所以它会永久卡在旧版本上——而用户侧毫无感知。
// 一旦这么发生，唯一的自动修复途径是站点自愈（站点持有带 workflow 权限的 PAT，
// 见 alignAutoUpdateWorkflow 与 POST action=repair）。
//
// 换句话说：这个文件的内容是"冻结"的——改了它，所有副本的自动同步都会卡住，
// 直到各自的站点被打开一次把文件对齐回来。scripts/release.mjs 也加了守卫，
// 改它必须显式加 --allow-workflow-change。
//
// 内置兜底模板：上游仓库还没有这个文件（新版本未发布）或拉取失败时使用。
// 必须与现网已部署的那份逐字节一致（就是 .github/workflows/auto-update.yml 的内容），
// 改动任何一份都要同步另一份，并想清楚上面那段话。
const BUNDLED_TEMPLATE = `name: Auto Update

# 上游发新版本后，把本仓库镜像到上游 master 并触发部署。
# 两个约束：
#   1. 只同步"已发布版本"——信号是上游 src/config/version.js 的内容，
#      作者没发版（只是往 master 推代码）就不会波及任何部署副本
#   2. 在上游仓库自身上永远不运行（见 job 的 if 条件）
# 本工作流文件也在上游仓库里，每次同步会一起更新到最新版（自愈）。
# 注意：站点开关接口里有一份本文件的内置兜底副本
# （src/pages/api/github/auto-update.js 的 BUNDLED_TEMPLATE），改动要两份同步

permissions:
  contents: write

on:
  schedule:
    - cron: '0 */6 * * *'
  workflow_dispatch:

jobs:
  sync:
    name: Sync released version from upstream
    runs-on: ubuntu-latest
    if: github.repository != 'scoful/pocker'
    steps:
      - uses: actions/checkout@v4

      - name: Sync released version from upstream
        run: |
          set -euo pipefail
          git remote add upstream https://github.com/scoful/pocker.git
          git fetch upstream master

          # 同步信号 = 上游 version.js 的内容（只有作者发版才会变）。
          # 一致就不做任何事，避免无意义的空部署
          UPSTREAM_HASH=$(git show upstream/master:src/config/version.js | sha256sum | awk '{print $1}')
          LOCAL_HASH=$(git show HEAD:src/config/version.js | sha256sum | awk '{print $1}')
          if [ "$UPSTREAM_HASH" = "$LOCAL_HASH" ]; then
            echo "::notice::上游没有发布新版本，跳过同步"
            exit 0
          fi

          # 镜像式同步：完全对齐上游 master（本工作流文件也随之更新到最新，自愈）。
          # force push 是"镜像"语义的一部分：用户部署仓库不承载本地改动，
          # 环境变量都在 Vercel 上，不在仓库里
          git reset --hard upstream/master
          git push origin HEAD:master --force
`;

// 从上游仓库拉取最新工作流模板：单一事实来源，开关动作永远写入上游最新版。
// 上游拉不到（未发版 404、限流、网络失败）时退回内置兜底模板，保证开关始终可用
const fetchUpstreamTemplate = async () => (await getUpstreamAutoUpdateTemplate()) || BUNDLED_TEMPLATE;

const handler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
        return res.status(405).json({message: '方法不允许'});
    }

    const deployRepo = getDeployRepo();
    if (!deployRepo) {
        // 旧版部署没有这个环境变量：如实告知，别让页面开一个无效的开关
        return res.status(200).json({
            success: true,
            data: {configured: false, enabled: false, repo: null}
        });
    }
    const repoName = deployRepo[1];
    // 公开上游本身不允许被开关改动（"部署仓库=上游"只在作者拿自己账号测试时出现）
    const isUpstreamRepo = isUpstreamDeployRepo(deployRepo);

    try {
        if (req.method === 'GET') {
            const workflow = await checkWorkflowFile(AUTO_UPDATE_FILE, repoName);
            // stale = 部署仓库里那份工作流文件落后于上游。落后就等于它的定时同步
            // 必然被 GitHub 拒绝（副本自己写不了 .github/workflows/，只有站点能写），
            // 前端看到 stale 会调一次 POST action=repair 让站点自愈
            const workflowState = workflow.exists ? await getAutoUpdateWorkflowState(repoName) : null;
            return res.status(200).json({
                success: true,
                data: {
                    configured: true,
                    repo: deployRepo.join('/'),
                    enabled: workflow.exists,
                    stale: workflowState === 'stale',
                    workflowState
                }
            });
        }

        // POST：两个动作——切换开关（enabled）或站点自愈（action:'repair'）
        const body = req.body || {};

        if (isUpstreamRepo) {
            return res.status(409).json({
                success: false,
                message: '部署仓库是公开上游 scoful/pocker，拒绝直接改动。请先部署到自己的独立仓库再配置自动更新'
            });
        }

        if (body.action === 'repair') {
            // 站点自愈：用站点手里的 PAT 把部署仓库的工作流文件对齐上游。
            // 前端在"检测到新版本"时自动调用，不需要用户点任何东西、也不需要他懂这些；
            // 幂等——文件本来就一致时什么都不写
            const result = await alignAutoUpdateWorkflow(repoName);
            return res.status(200).json({
                success: true,
                data: {
                    configured: true,
                    repo: deployRepo.join('/'),
                    enabled: true,
                    repaired: result.aligned,
                    state: result.state
                }
            });
        }

        const {enabled} = body;
        if (enabled === true) {
            const template = await fetchUpstreamTemplate();
            await writeWorkflowFile({
                content: template,
                message: 'chore: 开启自动更新',
                repo: repoName,
                workflowFile: AUTO_UPDATE_FILE
            });
        } else if (enabled === false) {
            await deleteWorkflowFile(AUTO_UPDATE_FILE, repoName);
        } else {
            return res.status(400).json({success: false, message: 'enabled 必须为 true 或 false'});
        }

        return res.status(200).json({
            success: true,
            data: {configured: true, repo: deployRepo.join('/'), enabled: Boolean(enabled)}
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
