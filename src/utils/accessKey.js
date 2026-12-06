import crypto from 'crypto';

// 比较前先做定长摘要：两个缓冲区长度恒为 32 字节，因此
// 既不泄露密钥长度，也不受字符串逐字节比较的时间差影响。
const digest = (value) => crypto.createHash('sha256')
    .update(typeof value === 'string' ? value : '')
    .digest();

// 未配置 ACCESS_KEY 时一律不通过。否则空串会被判成"匹配"，等于门开着。
export const verifyAccessKey = (provided) => {
    const configured = process.env.ACCESS_KEY;

    if (!configured || typeof provided !== 'string' || !provided) {
        return false;
    }

    return crypto.timingSafeEqual(digest(provided), digest(configured));
};

const RECOMMENDED_LENGTH = 32;
// 只是提示用的黑名单，命中就说明基本等于没设防
const COMMON_WEAK_KEYS = new Set([
    'pocker', 'pocker4u', 'password', 'passw0rd', 'admin', 'administrator',
    'test', '123456', '12345678', '123456789', 'abc123', 'qwerty', 'secret'
]);

// 只做提醒，不阻断登录：密钥强度是部署者自己的取舍
export const describeAccessKeyStrength = (key) => {
    if (!key) {
        return {weak: true, message: 'ACCESS_KEY 未配置，任何人都能打开这个面板'};
    }

    if (COMMON_WEAK_KEYS.has(key.toLowerCase())) {
        return {weak: true, message: `ACCESS_KEY 是常见值（${key.length} 位），基本等于没有防护`};
    }

    if (key.length < RECOMMENDED_LENGTH) {
        return {weak: true, message: `ACCESS_KEY 只有 ${key.length} 位，建议至少 ${RECOMMENDED_LENGTH} 位的随机串`};
    }

    if (new Set(key).size < 8) {
        return {weak: true, message: 'ACCESS_KEY 用到的字符种类过少，建议换成随机串'};
    }

    return {weak: false, message: ''};
};
