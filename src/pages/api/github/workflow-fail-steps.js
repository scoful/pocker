import {withAuth} from '@/utils/withAuth';
import {getWorkflowFailedSteps} from '@/utils/github';

// 读取某次构建运行失败在哪些步骤（构建日志页失败行的辅助信息）
const handler = async (req, res) => {
    if (req.method !== 'GET') {
        return res.status(405).json({message: '方法不允许'});
    }

    const {runId} = req.query;
    if (!runId) {
        return res.status(400).json({success: false, message: 'runId 不能为空'});
    }

    try {
        const steps = await getWorkflowFailedSteps(runId);
        res.status(200).json({success: true, steps});
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
