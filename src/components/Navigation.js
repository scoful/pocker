import {useRouter} from 'next/router';
import {clearAuth, isAuthenticated} from '@/utils/auth';
import {useTheme} from '@/utils/themeContext';
import {useVersionCheck} from '@/hooks/useVersionCheck';
import {UpdateNotification} from './UpdateNotification';
import {useEffect, useRef, useState} from 'react';
import {SWR_CONSTANTS} from '@/utils/constants';
import {apiRequest} from '@/utils/api';
import {useRegion} from '@/utils/regionContext';

// 区域不再硬编码：列表与中文名都由 /api/swr/regions 从华为云接口获取
const DEFAULT_REGION = SWR_CONSTANTS.DEFAULT_REGION;
const REGION_STORAGE_KEY = SWR_CONSTANTS.CURRENT_REGION_KEY;
// 区域探测要逐区域请求，冷启动时有十几秒。把上次结果缓存下来先渲染，再后台刷新。
// v2：返回体字段变了（namespaces -> namespaceCount/imageCount），旧缓存要作废
const REGION_CACHE_KEY = 'pocker:regions:v2';
const REGION_CACHE_TTL_MS = 60 * 60 * 1000;
// 单个请求就给足预算（实测冷连接最坏约 28s），不再拆成"先要个半份、稍后再补"。
// 服务端对应路由的 maxDuration 已放到 90s，留出余量
const REGION_PROBE_BUDGET_MS = 60000;
// 只有在"结果不完整"或"请求失败"时才补一次
const RETRY_DELAY_MS = 3000;

const readRegionCache = () => {
    try {
        const raw = localStorage.getItem(REGION_CACHE_KEY);
        if (!raw) return null;

        const cached = JSON.parse(raw);
        if (!cached?.at || Date.now() - cached.at > REGION_CACHE_TTL_MS) {
            return null;
        }
        return cached.payload || null;
    } catch (error) {
        return null;
    }
};

const writeRegionCache = (payload) => {
    try {
        localStorage.setItem(REGION_CACHE_KEY, JSON.stringify({at: Date.now(), payload}));
    } catch (error) {
        // 存不下就算了，不影响功能
    }
};

export default function Navigation() {
    const router = useRouter();
    const {isDark, toggleTheme} = useTheme();
    const versionCheck = useVersionCheck();
    // 区域由 RegionProvider 统一持有：初值是它从 localStorage 恢复的，
    // 换区域时由它递增 regionVersion 驱动页面重新取数
    const {region: currentRegion, switchRegion, previewRegion} = useRegion();
    const [regions, setRegions] = useState([]);
    const [multipleRegions, setMultipleRegions] = useState(false);
    const [regionsLoading, setRegionsLoading] = useState(true);
    const mounted = useRef(true);
    const retryTimer = useRef(null);

    useEffect(() => {
        // reactStrictMode 下开发环境会把 effect 跑两次（mount → cleanup → mount）。
        // 这里必须重新置为 true，否则第二次挂载后 mounted 一直是 false，所有 setState 都会被跳过
        mounted.current = true;
        initRegion();
        return () => {
            mounted.current = false;
            if (retryTimer.current) clearTimeout(retryTimer.current);
        };
    }, []);

    const applyRegion = (region) => {
        if (mounted.current) switchRegion(region);
    };

    // 失败时的兜底只影响当前这次渲染，不写 localStorage：
    // 一旦写进去就会被当成"用户选过的区域"，补跑回来后就再也不敢自动识别了
    const showFallbackRegion = (region) => {
        if (mounted.current) previewRegion(region);
    };

    const fetchRegions = async ({budgetMs, force}) => {
        const params = new URLSearchParams({budget: String(budgetMs)});
        if (force) params.set('force', '1');

        const response = await apiRequest(`/api/swr/regions?${params.toString()}`);
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !data.data) {
            const error = new Error(data.message || `自动识别区域失败（HTTP ${response.status}）`);
            error.status = response.status;
            throw error;
        }
        return data.data;
    };

    // 从一份探测结果里选区域：有镜像的区域中取镜像最多的那个（服务端已按镜像数降序排好）；
    // 真有并列时优先默认区域，免得按接口顺序把用户从常用区域上挪走
    const pickRegion = (payload) => {
        const topImages = payload.withData?.[0]?.imageCount || 0;
        const preferredOnTie = payload.withData?.find(
            item => item.imageCount === topImages && item.region === DEFAULT_REGION
        );

        return payload.detected
            || preferredOnTie?.region
            || payload.withData?.[0]?.region
            || payload.regions?.[0]?.region
            || DEFAULT_REGION;
    };

    // 把"选中哪个区域"落实到界面与请求头。persist=true 表示这个结论是可靠的
    // （完整探测结果或本地缓存），落盘；只有"探测被截断"的临时结论才用 preview
    const resolveRegion = (region, {persist}) => {
        // 这里以前有个特判：结论正好等于默认区域、且本地还没落盘时就不写 localStorage，
        // 想省掉一次重挂载。副作用是 currentRegion 永远留不下来 —— 于是每次区域缓存
        // （1 小时）一过期，下次打开又按"首次访问"整页等一遍探测（十几秒）。
        // 完整结论和"用户自己选的区域"一样可靠，就该落盘，不该每小时重来一次
        if (persist) {
            // switchRegion 会递增 regionVersion，_app 随即给页面换 key 让它重挂载，
            // mount 里的取数 effect 就会用新区域重新拉一遍 —— 不必再整页 reload
            applyRegion(region);
        } else {
            showFallbackRegion(region);
        }
    };

    // 把一次探测结果落到界面；返回 true 表示还需要补一次（结果被预算截断）
    const applyRegionsPayload = (payload, savedRegion) => {
        if (!mounted.current) return false;

        if (payload.regions?.length) {
            setRegions(payload.regions);
        }
        setMultipleRegions((payload.withData?.length || 0) > 1);

        // 只有完整结果才写 1 小时缓存：残缺结果只值这几十秒，不能缓存住
        if (!payload.partial) {
            writeRegionCache(payload);
        }

        // 用户已选过区域：一切照旧，只等完整列表把下拉补齐
        if (savedRegion) {
            return payload.partial === true;
        }

        // 截断的结果只用来把页面先跑起来，不落盘，等补跑拿到完整列表还能改
        resolveRegion(pickRegion(payload), {persist: !payload.partial});
        return payload.partial === true;
    };

    const initRegion = async () => {
        // 未登录（含首帧 loading 分支会先挂载一次导航栏的情况）就别探测：
        // 没有 accessKey 时这个请求注定 401，纯属白发一次请求 + 刷一条报错
        if (!isAuthenticated()) return;

        const savedRegion = localStorage.getItem(REGION_STORAGE_KEY);

        // 已有保存的区域时立刻同步到内存（值没变时 switchRegion 不会触发重新取数）
        if (savedRegion) {
            switchRegion(savedRegion);
        }

        // 有上次的探测结果就先把下拉填上，并且直接沿用缓存里的结论定区域：
        // 这样有缓存的访问完全不用等网络，页面立刻就能取数
        const cached = readRegionCache();
        if (cached?.regions?.length) {
            setRegions(cached.regions);
            setMultipleRegions((cached.withData?.length || 0) > 1);
            setRegionsLoading(false);

            if (!savedRegion) {
                resolveRegion(pickRegion(cached), {persist: true});
            }
        }

        let needFullProbe = false;
        try {
            // 让服务端根据 AK/SK 自动识别区域，无需用户理解区域概念
            const payload = await fetchRegions({budgetMs: REGION_PROBE_BUDGET_MS});
            needFullProbe = applyRegionsPayload(payload, savedRegion);
        } catch (error) {
            // 以前这里把区域写成默认值就结束了：探测一超时，用户就永久停在
            // cn-north-4，下拉里也没有别的区域可选。现在只保证界面能用，然后补一次
            console.error('自动识别区域失败:', error);
            if (!savedRegion) {
                showFallbackRegion(DEFAULT_REGION);
            }
            // 401 就别重试了，再试还是 401；登录后导航栏会重新挂载并重新探测
            needFullProbe = error.status !== 401;
        } finally {
            if (mounted.current) {
                setRegionsLoading(false);
            }
        }

        if (!needFullProbe || !mounted.current) return;

        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(async () => {
            if (!mounted.current) return;
            try {
                const payload = await fetchRegions({
                    budgetMs: REGION_PROBE_BUDGET_MS,
                    force: true
                });
                // 补跑期间用户可能自己选了区域，重新读一次，别把用户的选择盖掉
                applyRegionsPayload(payload, localStorage.getItem(REGION_STORAGE_KEY));
            } catch (error) {
                console.error('区域探测补跑失败:', error);
            }
        }, RETRY_DELAY_MS);
    };

    const handleRegionChange = (event) => {
        // 切换区域后由 regionVersion 驱动页面重新取数，不再整页刷新
        applyRegion(event.target.value);
    };

    const menuItems = [
        {path: '/', label: '镜像仓库'},
        {path: '/workflow-logs', label: '构建日志'},
        {path: '/namespaces', label: '命名空间'},
        {path: '/github-config', label: 'GitHub配置'},
        {path: '/quota', label: '用量统计'},
        {path: '/donate', label: '支持项目'},
    ];

    // 下拉选项：以接口返回的区域为准，并保证当前区域一定在列表里
    const regionOptions = (() => {
        const list = [...regions];
        if (currentRegion && !list.some(item => item.region === currentRegion)) {
            list.unshift({region: currentRegion, name: currentRegion, namespaceCount: 0, imageCount: 0});
        }
        if (!list.length) {
            list.push({region: DEFAULT_REGION, name: DEFAULT_REGION, namespaceCount: 0, imageCount: 0});
        }
        return list;
    })();

    const handleLogout = () => {
        clearAuth();
        router.replace('/').then(() => {
            window.location.reload();
        });
    };

    const handleMenuClick = (path) => {
        if (router.pathname === path) {
            router.reload();
        } else {
            router.push(path);
        }
    };

    return (
        <>
            <style jsx global>{`
                .dark select::-webkit-scrollbar {
                    width: 8px;
                    height: 8px;
                }

                .dark select::-webkit-scrollbar-track {
                    background: #374151;
                    border-radius: 4px;
                }

                .dark select::-webkit-scrollbar-thumb {
                    background: #4B5563;
                    border-radius: 4px;
                }

                .dark select::-webkit-scrollbar-thumb:hover {
                    background: #6B7280;
                }
            `}</style>
            <nav className="bg-white dark:bg-gray-800 shadow-md">
                <div className="container mx-auto px-4">
                    <div className="flex items-center justify-between h-16">
                        <div className="flex-shrink-0 flex items-center space-x-4">
                            <span className="text-xl font-bold text-gray-800 dark:text-white">Pocker - 镜像私服</span>
                            <select
                                id="区域选择"
                                value={currentRegion}
                                onChange={handleRegionChange}
                                title={multipleRegions ? '检测到多个区域已有镜像，可在此切换' : '当前区域（根据账号自动识别）'}
                                disabled={regionsLoading}
                                className="bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 rounded-md px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                {regionsLoading ? (
                                    <option value="">正在获取区域列表...</option>
                                ) : (
                                    regionOptions.map((item) => (
                                        <option key={item.region} value={item.region}>
                                            {item.name}
                                        </option>
                                    ))
                                )}
                            </select>
                        </div>
                        <div className="flex items-center space-x-4">
                            <div className="flex space-x-0">
                                {menuItems.map((item) => (
                                    <button
                                        id={item.label}
                                        key={item.path}
                                        onClick={() => handleMenuClick(item.path)}
                                        className={`px-2 py-2 rounded-md text-sm font-medium ${
                                            router.pathname === item.path
                                                ? 'bg-blue-600 text-white'
                                                : 'text-gray-600 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700 hover:text-blue-600 dark:hover:text-blue-400'
                                        }`}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            <button
                                onClick={toggleTheme}
                                className="p-2 rounded-md text-gray-600 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                                title={isDark ? '切换到亮色模式' : '切换到暗色模式'}
                            >
                                {isDark ? (
                                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                              d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"/>
                                    </svg>
                                ) : (
                                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                              d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/>
                                    </svg>
                                )}
                            </button>
                            <button
                                onClick={handleLogout}
                                className="ml-4 px-3 py-2 rounded-md text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/50 dark:bg-red-900/20"
                            >
                                退出登录
                            </button>
                        </div>
                    </div>
                </div>
            </nav>
            <UpdateNotification
                show={versionCheck.needsUpdate}
                currentVersion={versionCheck.currentVersion}
                latestVersion={versionCheck.latestVersion}
                autoUpdate={versionCheck.autoUpdate}
            />
        </>
    );
} 