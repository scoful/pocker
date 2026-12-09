// 版本更新通知相关常量
export const VERSION_CONSTANTS = {
    NOTIFICATION_DISMISS_KEY: 'pocker_update_notification_dismissed_at',
    DISMISS_DURATION: 24 * 60 * 60 * 1000, // 24小时的毫秒数 (86,400,000毫秒)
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

// 转存来源平台徽章：按平台配色（Docker Hub 蓝 = 品牌色、GHCR 紫 = GitHub Packages、
// 多来源琥珀）。仓库列表和标签弹窗两处共用，改配色在这里改一处
export const SOURCE_PLATFORM_BADGES = {
    'docker.io': {label: 'Docker Hub', className: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'},
    'ghcr.io': {label: 'GHCR', className: 'bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300'},
    mixed: {label: '多来源', className: 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'},
}; 