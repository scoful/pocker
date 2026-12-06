import {verifyAccessKey} from '@/utils/accessKey';
import {clearFailures, getClientId, getLimitStatus, recordFailure} from '@/utils/attemptLimiter';

// 失败请求稍微拖一下，抬高枚举成本；成功路径不受影响
const FAILURE_DELAY_MS = 500;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export function withAuth(handler) {
    return async (req, res) => {
        const clientId = getClientId(req);
        const limit = getLimitStatus(clientId);

        if (limit.blocked) {
            res.setHeader('Retry-After', String(limit.retryAfterSeconds));
            return res.status(429).json({message: '尝试过于频繁，请稍后再试'});
        }

        if (!verifyAccessKey(req.headers['x-access-key'])) {
            recordFailure(clientId);
            await sleep(FAILURE_DELAY_MS);
            return res.status(401).json({message: '未授权访问'});
        }

        clearFailures(clientId);
        return handler(req, res);
    };
}
