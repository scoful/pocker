import {describeAccessKeyStrength, verifyAccessKey} from '@/utils/accessKey';
import {clearFailures, getClientId, getLimitStatus, recordFailure} from '@/utils/attemptLimiter';

// 失败请求稍微拖一下，抬高枚举成本；成功路径不受影响
const FAILURE_DELAY_MS = 500;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({message: '方法不允许'});
    }

    const clientId = getClientId(req);
    const limit = getLimitStatus(clientId);

    if (limit.blocked) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({
            success: false,
            message: `尝试过于频繁，请 ${Math.ceil(limit.retryAfterSeconds / 60)} 分钟后再试`
        });
    }

    const {key} = req.body || {};

    if (!verifyAccessKey(key)) {
        recordFailure(clientId);
        await sleep(FAILURE_DELAY_MS);
        // 保持 200 + success:false 的返回形状，不向未通过校验的人透露更多信息
        return res.status(200).json({success: false});
    }

    clearFailures(clientId);

    // 密钥强度只提醒、不阻断；且只在验证通过后返回，免得把强度告诉别人
    const strength = describeAccessKeyStrength(process.env.ACCESS_KEY);

    res.status(200).json({
        success: true,
        ...(strength.weak ? {keyWarning: strength.message} : {})
    });
}
