import {useRouter} from 'next/router';
import {clearAuth} from '@/utils/auth';
import {useTheme} from '@/utils/themeContext';
import {useVersionCheck} from '@/hooks/useVersionCheck';
import {UpdateNotification} from './UpdateNotification';
import {useEffect, useState} from 'react';
import {SWR_CONSTANTS} from '@/utils/constants';
import {apiRequest} from '@/utils/api';

// 区域不再硬编码：列表与中文名都由 /api/swr/regions 从华为云接口获取
const DEFAULT_REGION = 'cn-north-4';
const REGION_STORAGE_KEY = SWR_CONSTANTS.CURRENT_REGION_KEY;
// 区域探测要逐区域请求，冷启动时有十几秒。把上次结果缓存下来先渲染，再后台刷新。
const REGION_CACHE_KEY = 'pocker:regions:v1';
const REGION_CACHE_TTL_MS = 60 * 60 * 1000;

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
    const {needsUpdate} = useVersionCheck();
    const [currentRegion, setCurrentRegion] = useState('');
    const [regions, setRegions] = useState([]);
    const [multipleRegions, setMultipleRegions] = useState(false);
    const [regionsLoading, setRegionsLoading] = useState(true);

    useEffect(() => {
        initRegion();
    }, []);

    const applyRegion = (region) => {
        setCurrentRegion(region);
        localStorage.setItem(REGION_STORAGE_KEY, region);
    };

    const initRegion = async () => {
        const savedRegion = localStorage.getItem(REGION_STORAGE_KEY);

        // 已有保存的区域时先用它渲染，不阻塞界面；区域列表在后台补齐
        if (savedRegion) {
            setCurrentRegion(savedRegion);
        }

        // 有上次的探测结果就先把下拉填上，不必每次都干等一轮。
        // 注意这里在 await 之前就把 state 设好了，所以首次渲染用的是缓存，
        // 网络结果回来后再覆盖。
        const cached = readRegionCache();
        if (cached?.regions?.length) {
            setRegions(cached.regions);
            setMultipleRegions((cached.withNamespaces?.length || 0) > 1);
            setRegionsLoading(false);
        }

        try {
            // 让服务端根据 AK/SK 自动识别区域，无需用户理解区域概念
            const response = await apiRequest('/api/swr/regions');
            const data = await response.json();
            const payload = data.success ? data.data : null;

            if (payload?.regions?.length) {
                setRegions(payload.regions);
                writeRegionCache(payload);
            }

            if (savedRegion) return;

            const fallback = payload?.detected
                || payload?.withNamespaces?.[0]?.region
                || payload?.regions?.[0]?.region
                || DEFAULT_REGION;

            setMultipleRegions((payload?.withNamespaces?.length || 0) > 1);
            applyRegion(fallback);
            // 首次自动识别出的区域如果不是页面默认用的那个，重新加载一次以拉取正确区域的数据
            if (fallback !== DEFAULT_REGION) {
                router.reload();
            }
        } catch (error) {
            console.error('自动识别区域失败:', error);
            applyRegion(savedRegion || DEFAULT_REGION);
        } finally {
            setRegionsLoading(false);
        }
    };

    const handleRegionChange = (event) => {
        applyRegion(event.target.value);
        // 刷新页面，应用新的region设置
        router.reload();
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
            list.unshift({region: currentRegion, name: currentRegion, namespaces: []});
        }
        if (!list.length) {
            list.push({region: DEFAULT_REGION, name: DEFAULT_REGION, namespaces: []});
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
                                            {item.name}{item.namespaces?.length ? `（${item.namespaces.length} 个组织）` : ''}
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
            <UpdateNotification show={needsUpdate}/>
        </>
    );
} 