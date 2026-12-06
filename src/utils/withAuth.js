import {verifyAccessKey} from '@/utils/accessKey';
import {clearFailures, getClientId, getLimitStatus, recordFailure} from '@/utils/attemptLimiter';
import {SWR_CONSTANTS} from '@/utils/constants';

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

        // 区域默认值统一在这里补齐。下游处理函数直接读 req.headers['x-region'] 就够了，
        // 不必每个路由各写一遍 'cn-north-4'（原来分散在 14 个文件里，改一次要动 14 处）
        if (!req.headers['x-region']) {
            req.headers['x-region'] = SWR_CONSTANTS.DEFAULT_REGION;
        }

        return handler(req, res);
    };
}
