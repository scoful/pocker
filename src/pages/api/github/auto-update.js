import {withAuth} from '@/utils/withAuth';
import {checkWorkflowFile, writeWorkflowFile, deleteWorkflowFile} from '@/utils/github';

const AUTO_UPDATE_FILE = '.github/workflows/auto-update.yml';
const UPSTREAM_REPO = 'scoful/pocker';

// 读取部署代码仓库的 owner/name。由 deploy.mjs 写入环境变量（旧版部署没有它）。
// 自动更新工作流在代码仓库里（不在中转仓库），所以站点必须知道它才能开关
const getDeployRepo = () => {
    const repo = process.env.DEPLOY_REPO || '';
    if (!repo || !repo.includes('/')) return null;
    return repo.split('/');
};

// 内置兜底模板：上游仓库还没有这个文件（新版本未发布）或拉取失败时使用。
// 内容与 .github/workflows/auto-update.yml 保持一致，改动任何一份都要同步另一份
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
const fetchUpstreamTemplate = async () => {
    try {
        const response = await fetch(`https://api.github.com/repos/${UPSTREAM_REPO}/contents/${AUTO_UPDATE_FILE}`, {
            headers: {
                'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        });
        if (response.ok) {
            const data = await response.json();
            return Buffer.from(data.content, 'base64').toString('utf-8');
        }
    } catch {
        // 上游不可达，走下面的兜底
    }
    return BUNDLED_TEMPLATE;
};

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
    const isUpstreamRepo = deployRepo[0].toLowerCase() === UPSTREAM_REPO.split('/')[0]
        && repoName.toLowerCase() === UPSTREAM_REPO.split('/')[1];

    try {
        if (req.method === 'GET') {
            const workflow = await checkWorkflowFile(AUTO_UPDATE_FILE, repoName);
            return res.status(200).json({
                success: true,
                data: {configured: true, repo: deployRepo.join('/'), enabled: workflow.exists}
            });
        }

        // POST：切换开关
        const {enabled} = req.body || {};
        if (isUpstreamRepo) {
            return res.status(409).json({
                success: false,
                message: '部署仓库是公开上游 scoful/pocker，拒绝直接改动。请先部署到自己的独立仓库再配置自动更新'
            });
        }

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
