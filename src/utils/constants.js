// 版本更新通知相关常量
export const VERSION_CONSTANTS = {
    NOTIFICATION_DISMISS_KEY: 'pocker_update_notification_dismissed_at',
    DISMISS_DURATION: 24 * 60 * 60 * 1000, // 24小时的毫秒数 (86,400,000毫秒)
};

// GitHub相关常量
export const GITHUB_CONSTANTS = {
    VERCEL_REPO_NAME_KEY: 'vercelRepoName', // localStorage中保存Vercel仓库名的key
};

// SWR相关常量
export const SWR_CONSTANTS = {
    CURRENT_REGION_KEY: 'currentRegion', // localStorage中保存当前region的key
    // 区域默认值只在这里定义一处：
    // 服务端由 withAuth 补进请求头，客户端不写死，统一从这里兜底
    DEFAULT_REGION: 'cn-north-4',
};

// 首次访问（本地还没有区域缓存）时要逐区域探测，耗时十几秒。
// 这期间整页只显示 loading，并把等待的原因说清楚，别让用户以为卡住了
export const REGION_LOADING_HINT = '首次使用需要先识别你账号下的区域（约十几秒，冷启动最慢半分钟），请稍候…'; 