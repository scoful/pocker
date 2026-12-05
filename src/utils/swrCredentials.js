import crypto from 'crypto';

// 华为云 SWR 的 docker 登录凭据可由 AK/SK 直接推导，无需用户去控制台生成"长期有效登录指令"：
//   用户名 = <region>@<AK>
//   密码   = hex(HMAC-SHA256(key=SK, message=AK))   （华为云官方给出的离线等价算法）
// 这里刻意不引入任何 SDK，方便部署脚本/测试单独复用。

export const getSwrUsername = (region) => {
    const fromEnv = process.env.NEXT_PUBLIC_HUAWEICLOUD_USERNAME;
    if (fromEnv && fromEnv.includes('@')) {
        // 兼容旧配置：只替换 @ 前面的区域部分
        return `${region}@${fromEnv.split('@')[1]}`;
    }
    return `${region}@${process.env.HUAWEICLOUD_AK || ''}`;
};

export const getSwrPassword = () => {
    if (process.env.HUAWEICLOUD_PASSWORD) {
        // 兼容旧配置
        return process.env.HUAWEICLOUD_PASSWORD;
    }
    const ak = process.env.HUAWEICLOUD_AK || '';
    const sk = process.env.HUAWEICLOUD_SK || '';
    if (!ak || !sk) return '';
    return crypto.createHmac('sha256', sk).update(ak).digest('hex');
};
