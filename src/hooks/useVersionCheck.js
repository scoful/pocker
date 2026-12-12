import {useEffect, useRef, useState} from 'react';
import {apiRequest} from '@/utils/api';
import {VERSION_CONSTANTS} from '@/utils/constants';
import {isAuthenticated} from '@/utils/auth';

// 自动更新是否已开启：决定提示里给的是"立即更新"还是"去开启"
const fetchAutoUpdate = async () => {
    try {
        const response = await apiRequest('/api/github/auto-update');
        const data = await response.json();
        return data && data.success ? data.data : {configured: false, enabled: false, repo: null};
    } catch {
        return {configured: false, enabled: false, repo: null};
    }
};

// 站点自愈：部署仓库里的工作流文件落后于上游时，用站点手里的 PAT 把它对齐。
//
// 为什么必须由站点做：GitHub 不允许 GITHUB_TOKEN 创建/更新 .github/workflows 下的文件
// （workflows 是 GitHub App 权限，工作流里根本声明不了），所以部署副本自己的定时同步
// 永远改不动那份文件；一旦它和上游不一致，副本的同步就会被 GitHub 拒绝并永久卡住，
// 而用户完全无感。持有 workflow 权限又不需要用户出手的角色只有站点自己。
//
// 只在"确实检测到新版本"时才调用（那是唯一会出现不一致的时刻），正常浏览不会写仓库
const repairAutoUpdateWorkflow = async () => {
    try {
        const response = await apiRequest('/api/github/auto-update', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({action: 'repair'})
        });
        const data = await response.json();
        return Boolean(data && data.success);
    } catch {
        return false;
    }
};

// 版本检查：拿部署代码里的版本号去比上游最新 tag（只比"已发布版本"）。
// 除了"要不要提示"，还要把版本号和自动更新状态交给提示组件，它才知道该渲染哪个按钮
export function useVersionCheck() {
    const [state, setState] = useState({
        needsUpdate: false,
        currentVersion: null,
        latestVersion: null,
        autoUpdate: {configured: false, enabled: false, repo: null}
    });
    const isChecking = useRef(false);

    useEffect(() => {
        const checkVersion = async () => {
            // 如果已经在检查中，则跳过
            if (isChecking.current) return;

            // 未登录就别问了：登录页也会渲染导航栏（loading 分支），
            // 而这时请求注定 401，白刷一条控制台报错
            if (!isAuthenticated()) return;

            // 检查是否在24小时内关闭过
            const dismissedAt = localStorage.getItem(VERSION_CONSTANTS.NOTIFICATION_DISMISS_KEY);
            if (dismissedAt) {
                const dismissedTime = parseInt(dismissedAt, 10);
                const now = Date.now();
                if (now - dismissedTime < VERSION_CONSTANTS.DISMISS_DURATION) {
                    return; // 在禁止提醒时间内，直接返回
                }
            }

            try {
                isChecking.current = true;
                const response = await apiRequest('/api/github/latest-tag');
                const data = await response.json();
                if (!data.currentVersion || !data.latestVersion) return;

                const currentParts = data.currentVersion.replace('v', '').split('.');
                const latestParts = data.latestVersion.replace('v', '').split('.');

                let needsUpdate = false;
                for (let i = 0; i < 3; i++) {
                    const current = parseInt(currentParts[i], 10);
                    const latest = parseInt(latestParts[i], 10);
                    if (current < latest) {
                        needsUpdate = true;
                        break;
                    } else if (current > latest) {
                        break;
                    }
                }

                // 没有新版本就不用再去问自动更新状态（省一次请求）
                const autoUpdate = needsUpdate
                    ? await fetchAutoUpdate()
                    : {configured: false, enabled: false, repo: null};

                // 落后于上游时顺手自愈（幂等，文件本来就一致就什么都不写）
                if (needsUpdate && autoUpdate.enabled && autoUpdate.stale) {
                    if (await repairAutoUpdateWorkflow()) {
                        autoUpdate.stale = false;
                    }
                }

                setState({
                    needsUpdate,
                    currentVersion: data.currentVersion,
                    latestVersion: data.latestVersion,
                    autoUpdate
                });
            } catch (error) {
                console.error('Failed to check version:', error);
            } finally {
                isChecking.current = false;
            }
        };

        checkVersion();
    }, []);

    return state;
}
