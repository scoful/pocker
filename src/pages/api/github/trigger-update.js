import {withAuth} from '@/utils/withAuth';
import {getDeployRepo, isUpstreamDeployRepo, getAutoUpdateState, triggerAutoUpdate} from '@/utils/github';

// 站点"立即更新"按钮的后端：触发部署仓库里的自动更新工作流。
//
// 为什么需要它：自动更新原本只靠工作流里的 cron，而 GitHub 的 schedule 是 best-effort，
// 高峰期会延迟甚至整次丢掉触发（实测有部署仓库十几个小时一次都没跑）。
// workflow_dispatch 走 API 立即入队，不受那个调度器影响——用户看到"有新版本"就能自己催一次。
//
// POST = 触发；GET = 查状态（前端用它判断"进行中"，也在同步过程中轮询进度）
const handler = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
        return res.status(405).json({success: false, message: '方法不允许'});
    }

    const deployRepo = getDeployRepo();
    if (!deployRepo) {
        // 旧版部署没有 DEPLOY_REPO：站点定位不到部署仓库。
        // GET 如实回 configured:false（页面据此把按钮降级成"去开启"）；
        // POST 必须回失败，否则前端会以为"已触发"而空转
        if (req.method === 'GET') {
            return res.status(200).json({
                success: true,
                data: {configured: false, exists: false, upstream: false, state: null, run: null}
            });
        }
        return res.status(200).json({
            success: false,
            code: 'legacy_deploy',
            message: '未检测到部署仓库配置（旧版部署），重跑部署脚本（deploy.mjs）后才能在页面上直接更新'
        });
    }
    const repoName = deployRepo[1];
    const upstream = isUpstreamDeployRepo(deployRepo);

    try {
        if (req.method === 'GET') {
            // 上游本身没有"副本同步"这回事，不必去查它的工作流
            const state = upstream
                ? {exists: false, workflowState: null, run: null}
                : await getAutoUpdateState(repoName);
            return res.status(200).json({
                success: true,
                data: {
                    configured: true,
                    repo: deployRepo.join('/'),
                    upstream,
                    exists: state.exists,
                    state: state.workflowState,
                    run: state.run
                }
            });
        }

        if (upstream) {
            return res.status(409).json({
                success: false,
                code: 'upstream',
                message: '部署仓库是公开上游 scoful/pocker，拒绝触发改动'
            });
        }

        const result = await triggerAutoUpdate(repoName);
        if (!result.ok) {
            // in_progress 是"状态冲突"（已有一次在跑），其余按正常响应返回带 code 的原因
            return res.status(result.code === 'in_progress' ? 409 : 200).json({
                success: false,
                code: result.code,
                message: result.message,
                data: {run: result.run || null}
            });
        }
        return res.status(200).json({
            success: true,
            data: {
                repo: deployRepo.join('/'),
                run: result.run,
                previousRunId: result.previousRunId,
                // 触发前是否顺带对齐了部署仓库的工作流文件（站点自愈，正常情况是 false）
                aligned: Boolean(result.aligned),
                alignState: result.alignState || null
            }
        });
    } catch (error) {
        return res.status(500).json({success: false, code: 'error', message: error.message});
    }
};

export default withAuth(handler);
