import {ensureTransferWorkflow} from '@/utils/github';
import {withAuth} from '@/utils/withAuth';

const handler = async (req, res) => {
    if (req.method !== 'POST') {
        return res.status(405).json({message: '方法不允许'});
    }

    // 工作流内容只与区域和凭据有关，与具体某次转存无关，因此可以幂等地重复创建
    const region = req.headers['x-region']; // 默认值由 withAuth 补齐

    try {
        const result = await ensureTransferWorkflow(region);
        res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
