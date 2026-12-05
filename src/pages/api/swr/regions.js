import {withAuth} from '@/utils/withAuth';
import {detectRegions} from '@/utils/swr';

// 自动识别账号可用的区域，以及哪些区域已有组织（命名空间）
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        return res.status(405).json({message: '方法不允许'});
    }

    try {
        const force = req.query.force === '1';
        const result = await detectRegions({force});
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
