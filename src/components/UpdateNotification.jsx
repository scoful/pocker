import {useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import ConfirmModal from '@/components/ConfirmModal';
import {VERSION_CONSTANTS} from '@/utils/constants';
import {apiRequest} from '@/utils/api';

// 同步过程中的轮询：每 8 秒查一次工作流运行状态，最多 12 次（约 1.5 分钟）。
// 之后不再轮询——Vercel 重建还要 2-5 分钟，文案已经告诉用户稍后刷新页面
const POLL_INTERVAL_MS = 8000;
const POLL_MAX_ATTEMPTS = 12;
const RUN_FAILED_CONCLUSIONS = ['failure', 'cancelled', 'timed_out', 'startup_failure', 'stale'];

// 有新版本时的提示卡片。
// 为什么带"立即更新"按钮：自动更新工作流的 cron 是 GitHub 的 best-effort 调度，
// 高峰期会延迟甚至整次丢掉（实测有部署仓库十几个小时一次都没跑）。
// 手动触发走 workflow_dispatch，立即入队，用户看到提示就能自己催一次
export function UpdateNotification({show, currentVersion, latestVersion, autoUpdate}) {
    const [isVisible, setIsVisible] = useState(false);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [phase, setPhase] = useState('idle'); // idle | syncing | done | error
    const [message, setMessage] = useState('');
    const [runUrl, setRunUrl] = useState(null);
    // 触发时才发现自动更新其实没开（例如别的标签页刚关掉）：就地降级成"去开启"
    const [needEnable, setNeedEnable] = useState(false);
    const pollTimer = useRef(null);
    const attempts = useRef(0);

    useEffect(() => {
        if (!show) return;

        // 检查是否在24小时内关闭过
        const dismissedAt = localStorage.getItem(VERSION_CONSTANTS.NOTIFICATION_DISMISS_KEY);
        if (dismissedAt) {
            const dismissedTime = parseInt(dismissedAt, 10);
            const now = Date.now();
            if (now - dismissedTime < VERSION_CONSTANTS.DISMISS_DURATION) {
                setIsVisible(false);
                return;
            }
        }
        setIsVisible(true);
    }, [show]);

    // 组件卸载时停掉轮询，别让定时器打到已卸载的组件上
    useEffect(() => () => clearTimeout(pollTimer.current), []);

    const handleDismiss = () => {
        clearTimeout(pollTimer.current);
        setIsVisible(false);
        localStorage.setItem(VERSION_CONSTANTS.NOTIFICATION_DISMISS_KEY, Date.now().toString());
    };

    // 轮询运行状态：只要拿到"已结束"就给出结果，失败要让人知道，而不是无限等
    const pollStatus = async (previousRunId) => {
        if (attempts.current >= POLL_MAX_ATTEMPTS) return;
        attempts.current += 1;
        try {
            const response = await apiRequest('/api/github/trigger-update');
            const data = await response.json();
            const run = data && data.success ? data.data.run : null;
            if (run && (previousRunId === null || run.id !== previousRunId)) {
                if (run.url) setRunUrl(run.url);
                if (run.status === 'completed') {
                    if (RUN_FAILED_CONCLUSIONS.includes(run.conclusion)) {
                        setPhase('error');
                        setMessage('同步工作流运行失败，请打开运行记录看日志');
                    } else {
                        setPhase('done');
                        setMessage(`同步完成，Vercel 正在重新部署（约 2-5 分钟），之后刷新页面即可用上 ${latestVersion}`);
                    }
                    return;
                }
            }
        } catch {
            // 网络抖动不影响结论，下一轮再试
        }
        pollTimer.current = setTimeout(() => pollStatus(previousRunId), POLL_INTERVAL_MS);
    };

    const handleUpdate = async () => {
        setConfirmOpen(false);
        setPhase('syncing');
        setMessage('正在触发同步…');
        setRunUrl(null);
        try {
            const response = await apiRequest('/api/github/trigger-update', {method: 'POST'});
            const result = await response.json();
            if (result && result.success) {
                attempts.current = 0;
                // previousRunId 是"触发前那一条"，用它就能认出新出现的运行
                const previousRunId = result.data ? result.data.previousRunId : null;
                if (result.data && result.data.run && result.data.run.url) setRunUrl(result.data.run.url);
                setMessage('已触发同步，正在把上游已发布版本镜像到部署仓库…');
                pollTimer.current = setTimeout(() => pollStatus(previousRunId), POLL_INTERVAL_MS);
                return;
            }
            if (result && (result.code === 'not_enabled' || result.code === 'legacy_deploy')) {
                setNeedEnable(true);
            }
            setPhase('error');
            setMessage((result && result.message) || '触发失败');
        } catch (error) {
            setPhase('error');
            setMessage(`触发失败：${error.message}`);
        }
    };

    if (!show || !isVisible) return null;

    const enabled = Boolean(autoUpdate && autoUpdate.enabled) && !needEnable;
    const actionsUrl = autoUpdate && autoUpdate.repo
        ? `https://github.com/${autoUpdate.repo}/actions/workflows/auto-update.yml`
        : null;
    const versionLine = latestVersion
        ? `最新 ${latestVersion}${currentVersion ? `，当前 ${currentVersion}` : ''}`
        : '已发布新版本';

    const actionButtonClass = 'px-3 py-1.5 rounded-md text-sm font-medium bg-white text-blue-600 hover:bg-blue-50 disabled:opacity-60 disabled:cursor-not-allowed';

    return (
        <>
            <div
                className="fixed bottom-4 right-4 bg-blue-500 dark:bg-blue-600 text-white px-6 py-3 rounded-lg shadow-lg flex items-start space-x-4 z-50 max-w-md">
                <div className="flex items-start space-x-2">
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 shrink-0" fill="none"
                         viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                              d="M13 10V3L4 14h7v7l9-11h-7z"/>
                    </svg>
                    <div className="space-y-1">
                        <p className="font-medium">有新版本可用</p>
                        <p className="text-sm">{versionLine}</p>
                        {phase === 'idle' && (
                            <p className="text-xs text-blue-100">
                                {enabled
                                    ? '立即同步上游已发布版本，Vercel 会自动重新部署'
                                    : '自动更新未开启。去《GitHub 配置》页开启后，就能在这里一键同步'}
                            </p>
                        )}
                        {phase !== 'idle' && message && (
                            <p className="text-xs text-blue-100">{message}</p>
                        )}
                        {actionsUrl && phase !== 'idle' && (
                            <a href={actionsUrl} target="_blank" rel="noopener noreferrer"
                               className="text-xs underline text-blue-100 hover:text-white">
                                运行记录 ↗
                            </a>
                        )}
                    </div>
                </div>

                <div className="flex items-start space-x-2 shrink-0">
                    {phase === 'idle' && (enabled ? (
                        <button onClick={() => setConfirmOpen(true)} className={actionButtonClass}>
                            立即更新
                        </button>
                    ) : (
                        <Link href="/github-config" className={actionButtonClass}>
                            去开启
                        </Link>
                    ))}
                    {phase === 'syncing' && (
                        <button disabled className={actionButtonClass}>同步中…</button>
                    )}
                    {phase === 'done' && (
                        <button onClick={() => window.location.reload()} className={actionButtonClass}>
                            刷新页面
                        </button>
                    )}
                    {phase === 'error' && (
                        <button onClick={() => (enabled ? setConfirmOpen(true) : setNeedEnable(true))}
                                className={actionButtonClass}>
                            重试
                        </button>
                    )}
                    <button
                        onClick={handleDismiss}
                        className="p-1 hover:bg-blue-600 dark:hover:bg-blue-700 rounded-full transition-colors duration-200"
                        title="24小时内不再提示"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20"
                             fill="currentColor">
                            <path fillRule="evenodd"
                                  d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                                  clipRule="evenodd"/>
                        </svg>
                    </button>
                </div>
            </div>

            <ConfirmModal
                isOpen={confirmOpen}
                onClose={() => setConfirmOpen(false)}
                onConfirm={handleUpdate}
                title={`更新到 ${latestVersion || '最新版本'}`}
                message={'会在部署仓库里触发自动更新：把上游已发布版本镜像过来并重新部署。\n注意：这一步会强制覆盖部署仓库的 master，如果你在部署仓库里直接改过代码，那些改动会被覆盖。同步期间站点仍可正常使用。'}
                confirmText="确认更新"
                confirmButtonClass="bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white font-semibold py-2 px-4 rounded"
            />
        </>
    );
}