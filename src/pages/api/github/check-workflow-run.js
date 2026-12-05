import {checkWorkflowRun} from '@/utils/github';
import {withAuth} from '@/utils/withAuth';

const handler = async (req, res) => {
    if (req.method !== 'GET') {
        return res.status(405).json({message: '方法不允许'});
    }

    // since：本次触发的时间点；target：本次的目标镜像地址。
    // 两者一起用于从最近的 run 里挑出"这一次"的 run，而不是盲目取最新一条。
    const {since, target} = req.query;

    try {
        const result = await checkWorkflowRun({
            since: typeof since === 'string' ? since : undefined,
            target: typeof target === 'string' ? target : undefined
        });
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
