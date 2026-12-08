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

// 从上游仓库拉取最新工作流模板：单一事实来源，开关动作永远写入上游最新版
const fetchUpstreamTemplate = async () => {
    const response = await fetch(`https://api.github.com/repos/${UPSTREAM_REPO}/contents/${AUTO_UPDATE_FILE}`, {
        headers: {
            'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json'
        }
    });
    if (!response.ok) {
        throw new Error(`获取上游工作流模板失败（HTTP ${response.status}）`);
    }
    const data = await response.json();
    return Buffer.from(data.content, 'base64').toString('utf-8');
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
