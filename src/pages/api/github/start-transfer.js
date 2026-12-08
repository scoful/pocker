import {ensureTransferSecrets, ensureTransferWorkflow, triggerTransfer} from '@/utils/github';
import {withAuth} from '@/utils/withAuth';
import {verifySourceImage} from '@/utils/sourceImageCheck';
import {validateImageAddress} from '@/utils/validation';

const handler = async (req, res) => {
    if (req.method !== 'POST') {
        return res.status(405).json({message: '方法不允许'});
    }

    const {sourceImage, sourceRegistry, targetImage} = req.body;

    if (!sourceImage || !sourceRegistry || !targetImage) {
        return res.status(400).json({
            success: false,
            message: '源仓库类型、源镜像、目标镜像不能为空'
        });
    }

    const region = req.headers['x-region']; // 默认值由 withAuth 补齐
    const targetValidation = validateImageAddress(targetImage);

    if (!targetValidation.isValid) {
        return res.status(400).json({
            success: false,
            message: targetValidation.error
        });
    }

    const expectedTargetRegistry = `swr.${region}.myhuaweicloud.com`;
    if (targetValidation.parsed.registry !== expectedTargetRegistry) {
        return res.status(400).json({
            success: false,
            message: '目标镜像地址与当前区域不匹配'
        });
    }

    try {
        // 后端再校验一次源镜像，避免把不存在的镜像推进转存任务
        const sourceCheckResult = await verifySourceImage({
            image: sourceImage,
            sourceRegistry
        });

        if (sourceCheckResult.verdict !== 'allow') {
            return res.status(400).json({
                success: false,
                message: sourceCheckResult.message || '源镜像校验失败，已阻止触发转存',
                data: sourceCheckResult
            });
        }

        // 先把凭据写进仓库 Secrets，再确保工作流内容（只与区域有关）最新，最后带着
        // 本次的镜像地址触发。三步放在一个请求里，避免中间被打断留下半成品状态
        await ensureTransferSecrets(region);
        const workflow = await ensureTransferWorkflow(region);

        // digest 固定：校验阶段从 registry 拿到的清单摘要随 payload 传给工作流，
        // 转存按摘要拉取——源 tag 在校验与拉取之间漂移也不影响内容（拿不到 digest 时退化为按 tag）
        const transfer = await triggerTransfer({
            source: sourceCheckResult.normalizedImage,
            target: targetImage.trim(),
            sourceDigest: sourceCheckResult.digest || ''
        });

        res.status(200).json({
            success: true,
            data: {
                ...transfer,
                workflowUpdated: workflow.updated
            }
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export default withAuth(handler);
