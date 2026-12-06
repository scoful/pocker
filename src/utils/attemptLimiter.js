// 尽力而为的失败次数限制。
//
// 局限必须说清楚：在 Vercel 上每个 API 路由都是独立实例，内存各自一份，冷启动还会清零，
// 所以它挡不住跨实例、分布式的持续爆破，只能压制"落在同一个实例上连续猛试"。
// 真正的防线是边缘身份（如 Vercel Authentication）和足够强的 ACCESS_KEY，这里是第二层。
const WINDOW_MS = 60 * 1000;      // 统计窗口
const MAX_FAILURES = 10;          // 窗口内允许的失败次数
const BLOCK_MS = 5 * 60 * 1000;   // 超限后的封禁时长
const MAX_TRACKED = 5000;         // 内存里最多记多少来源，避免被撑爆

const buckets = new Map();

// 取来源标识。Vercel 会在边缘写 x-forwarded-for；本地开发没有，就退到同一只桶。
export const getClientId = (req) => {
    const forwarded = req.headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const ip = (raw || '').split(',')[0].trim() || req.headers['x-real-ip'] || '';
    return ip || 'unknown';
};

const pruneIfNeeded = (now) => {
    if (buckets.size <= MAX_TRACKED) {
        return;
    }
    for (const [id, bucket] of buckets) {
        const expired = now - bucket.windowStart > WINDOW_MS && bucket.blockedUntil < now;
        if (expired) {
            buckets.delete(id);
        }
    }
};

const retryAfterSeconds = (bucket, now) => Math.max(0, Math.ceil((bucket.blockedUntil - now) / 1000));

export const getLimitStatus = (clientId) => {
    const now = Date.now();
    const bucket = buckets.get(clientId);

    if (bucket && bucket.blockedUntil > now) {
        return {blocked: true, retryAfterSeconds: retryAfterSeconds(bucket, now)};
    }

    return {blocked: false, retryAfterSeconds: 0};
};

export const recordFailure = (clientId) => {
    const now = Date.now();
    let bucket = buckets.get(clientId);

    // 窗口过期就重新开一个，避免长期累积
    if (!bucket || now - bucket.windowStart > WINDOW_MS) {
        bucket = {windowStart: now, failures: 0, blockedUntil: 0};
        buckets.set(clientId, bucket);
    }

    bucket.failures += 1;

    if (bucket.failures >= MAX_FAILURES) {
        bucket.blockedUntil = now + BLOCK_MS;
    }

    pruneIfNeeded(now);

    return {blocked: bucket.blockedUntil > now, retryAfterSeconds: retryAfterSeconds(bucket, now)};
};

// 校验通过就清掉计数，免得正常用户自己的手误长期累积
export const clearFailures = (clientId) => {
    buckets.delete(clientId);
};
