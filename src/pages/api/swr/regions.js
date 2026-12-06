import {withAuth} from '@/utils/withAuth';
import {detectRegions, REGION_PROBE_DEFAULT_BUDGET_MS, REGION_PROBE_MAX_BUDGET_MS} from '@/utils/swr';

// 自动识别账号可用的区域，以及哪些区域已有组织（命名空间）
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        return res.status(405).json({message: '方法不允许'});
    }

    try {
        const force = req.query.force === '1';

        // 探测预算由调用方指定，默认给足 30s（实测冷连接最坏约 28s）。
        // 这里夹在 [5s, 上限] 之间，避免被传成 0 或 10 分钟
        const requested = Number.parseInt(req.query.budget, 10);
        const budgetMs = Number.isFinite(requested)
            ? Math.min(Math.max(requested, 5000), REGION_PROBE_MAX_BUDGET_MS)
            : REGION_PROBE_DEFAULT_BUDGET_MS;

        const result = await detectRegions({force, budgetMs});
        res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        console.error('自动识别区域失败:', error);
        res.status(500).json({
            success: false,
            message: '自动识别区域失败',
            error: error.message
        });
    }
};

export default withAuth(handler);
