import {useEffect, useState} from 'react';
import {isAuthenticated} from '@/utils/auth';
import {useRouter} from 'next/router';
import Navigation from '@/components/Navigation';
import {useTour} from '@/hooks/useTour';
import withPageAuth from '@/utils/withPageAuth';
import {APP_CONFIG} from '@/config/version';
import {apiRequest} from '@/utils/api';
import {REGION_LOADING_HINT} from '@/utils/constants';
import {useRegion} from '@/utils/regionContext';

// "构建内容"列取 run 的标题。实测 GitHub 返回：
// - 新工作流设置了 run-name，此时 API 的 name 与 display_title 都是它（例如
//   "转存 docker.io/library/nginx:x → swr.cn-north-4.myhuaweicloud.com/pocker/nginx:x"）
// - 旧工作流没有 run-name：name 是工作流名（Docker Image CI），display_title 是事件类型
//   （startTransfer），镜像名写在 workflow 文件的 commit message 里
const getRunTitle = (run) => {
    if (run.display_title && run.name === run.display_title) {
        return run.display_title;
    }
    return run.head_commit?.message || run.display_title || '-';
};

// 展示时去掉区域域名前缀：页面本身已经绑定当前区域，留着只是占宽度（欧洲站是 .eu 结尾）
const shortenRunTitle = (title) => title.replace(/swr\.[a-z0-9-]+\.myhuaweicloud\.(com|eu)\//g, '');

function WorkflowLogsPage() {
    const router = useRouter();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [logs, setLogs] = useState(null);
    const [failSteps, setFailSteps] = useState({});
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [totalPages, setTotalPages] = useState(1);
    const [isAuth, setIsAuth] = useState(false);
    const {startTour} = useTour('workflow-logs');
    const {regionReady} = useRegion();

    useEffect(() => {
        const authed = isAuthenticated();
        setIsAuth(authed);
        // 已登录时先不关 loading：等区域确定、取数完成后再关，
        // 免得先拿服务端默认区域拉一遍、区域定了又拉一遍
        if (!authed) setLoading(false);
    }, []);

    useEffect(() => {
        if (isAuth && regionReady) {
            fetchLogs(currentPage);
        }
    }, [isAuth, regionReady, currentPage, pageSize]);

    const fetchLogs = async (page) => {
        setLoading(true);
        setError("");
        try {
            const response = await apiRequest(
                `/api/github/workflow-logs?page=${page}&per_page=${pageSize}`);
            const data = await response.json();

            if (data.workflow_runs) {
                setLogs(data);
                setTotalPages(Math.ceil(data.total_count / pageSize));
            } else if (data.error && data.error.includes("ResourceNotFound")) {
                setError('获取构建日志失败：ResourceNotFound');
            } else {
                setError('获取构建日志失败');
            }
        } catch (error) {
            setError('获取构建日志失败');
        } finally {
            setLoading(false);
        }
    };

    const convertUTCToLocal = (utcDate) => {
        const date = new Date(utcDate);
        return date.toLocaleString();
    };

    // 失败的 run 逐个查询"死在哪一步"（构建日志页的辅助信息，查询失败静默忽略）
    useEffect(() => {
        if (!logs?.workflow_runs) return;
        logs.workflow_runs
            .filter(run => run.status === 'completed' && run.conclusion === 'failure')
            .forEach(run => {
                if (failSteps[run.id] !== undefined) return;
                apiRequest(`/api/github/workflow-fail-steps?runId=${run.id}`)
                    .then(response => response.json())
                    .then(data => {
                        if (data.success) {
                            const text = (data.steps || [])
                                .map(item => `${item.job}：${item.failedSteps.join('、')}`)
                                .join('；') || '（未获取到步骤详情，点运行编号看 GitHub 日志）';
                            setFailSteps(prev => ({...prev, [run.id]: text}));
                        }
                    })
                    .catch(() => {});
            });
    }, [logs]);

    const handlePageChange = (page) => {
        setCurrentPage(page);
    };

    const handlePageSizeChange = (e) => {
        const newSize = parseInt(e.target.value);
        setPageSize(newSize);
        setCurrentPage(1);
    };

    const getStatusColor = (status, conclusion) => {
        if (status === 'completed') {
            switch (conclusion) {
                case 'success':
                    return 'bg-green-100 text-green-800 dark:bg-green-900/20 dark:text-green-400';
                case 'failure':
                    return 'bg-red-100 text-red-800 dark:bg-red-900/20 dark:text-red-400';
                default:
                    return 'bg-gray-100 text-gray-800 dark:bg-gray-900/20 dark:text-gray-400';
            }
        }
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-400';
    };

    // 已登录时要等区域确定、并且首屏数据到位，期间统一按 loading 处理，
    // 否则登录那一刻会先渲染出空列表
    const waitingForFirstLoad = isAuth && (!regionReady || (!logs && !error));

    if (loading || waitingForFirstLoad) {
        return (
            <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
                <Navigation/>
                <div className="container mx-auto p-4 mt-0">
                    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
                        <div className="flex justify-center items-center h-64">
                            <div className="flex flex-col items-center">
                                <div
                                    className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 dark:border-blue-500 mb-4"></div>
                                <p className="text-gray-500 dark:text-gray-400">
                                    {regionReady ? '正在加载构建日志...' : REGION_LOADING_HINT}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
            <Navigation/>
            <div className="container mx-auto p-4 mt-0">
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
                    <div className="flex justify-between items-center mb-6">
                        <span className="text-sm text-gray-600 dark:text-gray-300">
                            日志总数：
                            <span className="font-medium text-blue-600 dark:text-blue-400">
                                {logs?.total_count || 0}
                            </span>
                        </span>
                        <div className="flex items-center space-x-4">
                            <div className="flex items-center space-x-2">
                                <label className="text-sm text-gray-600 dark:text-gray-300">每页显示：</label>
                                <select
                                    value={pageSize}
                                    onChange={handlePageSizeChange}
                                    className="border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                >
                                    <option value="5">5</option>
                                    <option value="10">10</option>
                                    <option value="20">20</option>
                                    <option value="50">50</option>
                                </select>
                            </div>
                            <div className="flex items-center space-x-2">
                                <button
                                    onClick={startTour}
                                    className="text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400"
                                >
                                    查看引导
                                </button>
                                <span className="text-gray-300 dark:text-gray-600">|</span>
                                <a
                                    href={APP_CONFIG.docs}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400"
                                >
                                    查看文档
                                </a>
                            </div>
                        </div>
                    </div>

                    {error && (
                        <div
                            className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-md mb-4">
                            <p className="font-medium">错误提示</p>
                            <p className="text-sm mt-1">{error}</p>
                            {error.includes('ResourceNotFound') && (
                                <a
                                    href={`${window.location.origin}/github-config`}
                                    rel="noopener noreferrer"
                                    className="text-blue-600 hover:text-blue-800 underline mt-2 inline-block dark:text-blue-400 dark:hover:text-blue-600"
                                >
                                    请先配置您的GitHub仓库，点击此处前往配置
                                </a>
                            )}
                        </div>
                    )}

                    {logs?.workflow_runs?.length > 0 ? (
                        <div className="overflow-x-auto">
                            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                                <thead className="bg-gray-50 dark:bg-gray-700">
                                <tr>
                                    <th id="workflow-link"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        运行
                                    </th>
                                    <th id="workflow-content"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        构建内容
                                    </th>
                                    <th id="workflow-status"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        状态
                                    </th>
                                    <th id="workflow-result"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        结果
                                    </th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        构建时间
                                    </th>
                                </tr>
                                </thead>
                                <tbody
                                    className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                                {logs.workflow_runs.map((run) => (
                                    <tr key={run.id} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-blue-600 dark:text-blue-400">
                                            <a
                                                href={run.html_url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="hover:underline"
                                                title={run.name}
                                            >
                                                #{run.run_number}
                                            </a>
                                        </td>
                                        <td className="px-6 py-4 text-sm text-gray-900 dark:text-gray-300">
                                            <span className="block max-w-[38rem] truncate" title={getRunTitle(run)}>
                                                {shortenRunTitle(getRunTitle(run))}
                                            </span>
                                            {run.status === 'completed' && run.conclusion === 'failure' && failSteps[run.id] && (
                                                <span
                                                    className="block text-xs text-red-500 dark:text-red-400 mt-1"
                                                    title={failSteps[run.id]}
                                                >
                                                    失败步骤：{failSteps[run.id]}
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-300">
                                            {{
                                                completed: '已完成',
                                                action_required: '需人工介入',
                                                cancelled: '已取消',
                                                failure: '失败',
                                                neutral: '中立',
                                                skipped: '已跳过',
                                                stale: '已过期',
                                                success: '成功',
                                                timed_out: '超时',
                                                in_progress: '进行中',
                                                queued: '队列中',
                                                requested: '已请求',
                                                waiting: '等待中',
                                                pending: '待处理'
                                            }[run.status] || run.status}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap">
                                            <span
                                                className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getStatusColor(run.status, run.conclusion)}`}
                                            >
                                                {run.status === 'completed'
                                                    ? (run.conclusion === 'success' ? '成功' : '失败')
                                                    : '进行中'}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">
                                            {convertUTCToLocal(run.created_at)}
                                        </td>
                                    </tr>
                                ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                                <thead className="bg-gray-50 dark:bg-gray-700">
                                <tr>
                                    <th id="workflow-link"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        运行
                                    </th>
                                    <th id="workflow-content"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        构建内容
                                    </th>
                                    <th id="workflow-status"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        状态
                                    </th>
                                    <th id="workflow-result"
                                        className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        结果
                                    </th>
                                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">
                                        构建时间
                                    </th>
                                </tr>
                                </thead>
                            </table>
                            <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                                暂无构建日志
                            </div>
                        </div>
                    )}

                    {/* 分页控件 */}
                    {logs?.workflow_runs?.length > 0 && (
                        <div className="mt-4 flex items-center justify-between">
                            <div className="flex items-center space-x-2">
                                <button
                                    onClick={() => handlePageChange(currentPage - 1)}
                                    disabled={currentPage === 1}
                                    className={`px-3 py-1 rounded-md text-sm ${
                                        currentPage === 1
                                            ? 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500'
                                            : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/30'
                                    }`}
                                >
                                    上一页
                                </button>
                                {[...Array(totalPages)].map((_, i) => (
                                    <button
                                        key={i}
                                        onClick={() => handlePageChange(i + 1)}
                                        className={`px-3 py-1 rounded-md text-sm ${
                                            currentPage === i + 1
                                                ? 'bg-blue-600 text-white dark:bg-blue-600 dark:text-white'
                                                : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/30'
                                        }`}
                                    >
                                        {i + 1}
                                    </button>
                                ))}
                                <button
                                    onClick={() => handlePageChange(currentPage + 1)}
                                    disabled={currentPage === totalPages}
                                    className={`px-3 py-1 rounded-md text-sm ${
                                        currentPage === totalPages
                                            ? 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500'
                                            : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/30'
                                    }`}
                                >
                                    下一页
                                </button>
                            </div>
                            <div className="text-sm text-gray-500 dark:text-gray-400">
                                第 {currentPage} 页，共 {totalPages} 页
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

export default withPageAuth(WorkflowLogsPage); 