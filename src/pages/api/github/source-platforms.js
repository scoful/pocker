import {withAuth} from '@/utils/withAuth';
import {getRepoSourcePlatforms} from '@/utils/github';

// 各仓库的转存来源平台（'docker.io' | 'ghcr.io' | 'mixed'），首页列表徽章与
// "来源平台"筛选的数据源。来自中转仓库的转存记录，只覆盖本站转存过的仓库
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        return res.status(405).json({message: '方法不允许'});
    }

    try {
        const platforms = await getRepoSourcePlatforms();
        res.status(200).json({success: true, data: {platforms}});
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
