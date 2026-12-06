const core = require('@huaweicloud/huaweicloud-sdk-core');
const swr = require('@huaweicloud/huaweicloud-sdk-swr/v2/public-api');
// 注意：IAM SDK 的 public-api 存在打包缺陷（会 require 一个不存在的 "GlobalCredentials,BasicCredentials" 文件），
// 因此这里直接引用 IamClient，凭据类用 core 的 GlobalCredentials。
//
// 另注：core 的 http/DefaultUserAgent.js 在运行时会 require('uuid')，但 SDK 自己没把它
// 声明进依赖，所以 package.json 里的 uuid 不是多余的——删掉它，所有走 SDK 的接口都会 500。
const iam = require('@huaweicloud/huaweicloud-sdk-iam/v3/IamClient');
const swrRegion = require('@huaweicloud/huaweicloud-sdk-swr/v2/SwrRegion');
import {SWR_CONSTANTS} from './constants';

// 默认区域只从 constants 取，避免同一个值散落在服务端和客户端多处
const DEFAULT_REGION = SWR_CONSTANTS.DEFAULT_REGION;
const IAM_ENDPOINT = 'https://iam.myhuaweicloud.com';
// 系统内置项目的 name 形如 cn-north-4；用于过滤掉 OBS 等非区域项目
const REGION_NAME_PATTERN = /^[a-z]{2,}-[a-z0-9-]+-\d+$/;

// 使用闭包管理 region
let currentRegion = DEFAULT_REGION;

export const setSwrRegion = (region) => {
    currentRegion = region || DEFAULT_REGION;
};

// 解析 region 对应的 SWR endpoint（欧洲站是 .myhuaweicloud.eu，不能简单拼接）
const resolveEndpoint = (region) => {
    try {
        const endpoint = swrRegion.SwrRegion.valueOf(region).endpoints[0];
        if (endpoint) return endpoint;
    } catch (e) {
        // 不在 SDK 内置区域表里，回退到标准拼接
    }
    return `https://swr-api.${region}.myhuaweicloud.com`;
};

// 初始化指定 region 的 SWR 客户端（不修改全局 region，便于探测多个区域）
const buildSwrClient = (region, projectId) => {
    const ak = process.env.HUAWEICLOUD_AK;
    const sk = process.env.HUAWEICLOUD_SK;

    if (!ak || !sk) {
        throw new Error('华为云认证信息未配置，请检查环境变量');
    }

    const credentials = new core.BasicCredentials()
        .withAk(ak)
        .withSk(sk)
        .withProjectId(projectId || process.env.HUAWEICLOUD_PROJECT_ID || '');

    return swr.SwrClient.newBuilder()
        .withCredential(credentials)
        .withEndpoint(resolveEndpoint(region || currentRegion))
        .build();
};

// 初始化 SWR 客户端
const initSwrClient = () => buildSwrClient(currentRegion);

// docker 登录凭据由 AK/SK 推导（实现见 swrCredentials.js，刻意不依赖 SDK 以便复用）
export {getSwrUsername, getSwrPassword} from './swrCredentials';

// 初始化 IAM 客户端（全局 endpoint，无需先知道 region）
const initIamClient = () => {
    const ak = process.env.HUAWEICLOUD_AK;
    const sk = process.env.HUAWEICLOUD_SK;

    if (!ak || !sk) {
        throw new Error('华为云认证信息未配置，请检查环境变量');
    }

    const credentials = new core.GlobalCredentials().withAk(ak).withSk(sk);
    return iam.IamClient.newBuilder()
        .withCredential(credentials)
        .withEndpoint(IAM_ENDPOINT)
        .build();
};

// 列出该账号已启用（存在项目）的区域，返回 [{region, projectId}]
export const listAccountRegions = async () => {
    const client = initIamClient();
    const result = await client.keystoneListProjects({perPage: 5000});
    const projects = (result && result.projects) || [];
    return projects
        .filter(item => item && item.name && REGION_NAME_PATTERN.test(item.name))
        .map(item => ({region: item.name, projectId: item.id}));
};

// 区域代码 -> 中文名（如 cn-north-4 -> 华北-北京四）
// 注意：SDK 的 locales.zhCn getter 取不到值，需直接读原始 key "zh-cn"
export const listRegionNames = async () => {
    const client = initIamClient();
    const result = await client.keystoneListRegions();
    const regions = (result && result.regions) || [];
    return regions.reduce((acc, item) => {
        if (item && item.id) {
            const locales = item.locales || {};
            acc[item.id] = locales['zh-cn'] || locales['en-us'] || item.id;
        }
        return acc;
    }, {});
};

// 逐区域探测账号在该区域的使用情况。一次 showDomainOverview 就能同时拿到
// 组织数/仓库数/镜像数，请求数与原来逐个 listNamespaces 一样，但信号强得多。
//
// 排序用"镜像数"而不是"组织数"：组织数极易在多个区域打平（各 1 个），一打平就只能
// 按接口返回顺序瞎挑；镜像数才能真正区分"哪个区域是我在用的"。
// 实测某账号：cn-north-4 有 77 个镜像 / 35 个仓库，其余 20 个区域全是 0。
//
// 另外这一步要防着贴住函数上限：实测 23 个区域并发 12 探测，冷连接时总墙钟约 28s
// （单个 la-north-2 就要 23s），所以带一个总预算，到点就返回已拿到的部分并标记 partial。
const probeRegionOverview = async (regionPlan, {concurrency = 12, budgetMs = 0} = {}) => {
    const results = new Array(regionPlan.length).fill(null);
    let cursor = 0;

    const worker = async () => {
        while (cursor < regionPlan.length) {
            const index = cursor++;
            const {region, projectId} = regionPlan[index];

            try {
                const client = buildSwrClient(region, projectId);
                const res = await client.showDomainOverview(new swr.ShowDomainOverviewRequest());
                results[index] = {
                    region,
                    projectId,
                    // 字段名就是接口里的拼写 namspace_num，别改
                    namespaceCount: (res && res.namspace_num) || 0,
                    repoCount: (res && res.repo_num) || 0,
                    imageCount: (res && res.image_num) || 0
                };
            } catch (error) {
                // 该区域未开通 SWR 或账号无权限（IAM user is forbidden in this region）
                results[index] = null;
            }
        }
    };

    const workers = Promise.all(
        Array.from({length: Math.min(concurrency, regionPlan.length)}, () => worker())
    );

    if (budgetMs > 0) {
        let timer;
        const deadline = new Promise((resolve) => {
            timer = setTimeout(() => resolve('timeout'), budgetMs);
        });
        // 两个 then 参数都要接住：预算先到点时 workers 还在跑，
        // 它之后若失败会产生未处理的 rejection（Node 下直接终止进程）
        const outcome = await Promise.race([workers.then(() => 'done', () => 'done'), deadline]);
        clearTimeout(timer);

        if (outcome === 'timeout') {
            return {probed: results.filter(Boolean), partial: true};
        }
    } else {
        await workers;
    }

    return {probed: results.filter(Boolean), partial: false};
};

// 探测开销较大（逐区域请求），进程内缓存一段时间，避免每次打开页面都重跑
const DETECT_CACHE_TTL = 5 * 60 * 1000;
let detectCache = {at: 0, data: null};

// 单个请求的探测预算：实测冷连接最坏约 28s。给到 60s 是为了让结果几乎总是完整的
// （被截断时只能先拿半份列表定区域，等补跑回来会再刷一次）。到点仍未跑完就返回部分结果
export const REGION_PROBE_DEFAULT_BUDGET_MS = 60000;
export const REGION_PROBE_MAX_BUDGET_MS = 120000;

export const detectRegions = async ({force = false, budgetMs = REGION_PROBE_DEFAULT_BUDGET_MS} = {}) => {
    if (!force && detectCache.data && Date.now() - detectCache.at < DETECT_CACHE_TTL) {
        return detectCache.data;
    }

    const [accountRegions, nameMap] = await Promise.all([
        listAccountRegions(),
        listRegionNames().catch(() => ({}))
    ]);

    const {probed, partial} = await probeRegionOverview(accountRegions, {budgetMs});
    const regions = probed
        .map(item => ({...item, name: nameMap[item.region] || item.region}))
        // 主序是镜像数；镜像全为 0 时用组织数兜底排序，
        // 这样"完全没有镜像"的账号也能落到"组织最多的那个区域"上
        .sort((a, b) => (b.imageCount - a.imageCount) || (b.namespaceCount - a.namespaceCount));

    // "在用"= 该区域有镜像；其余区域仍列在下拉里，但没有内容可显示
    const withData = regions.filter(item => item.imageCount > 0);
    // 允许用 HUAWEICLOUD_REGION 强制指定区域（自动识别不理想时的兜底）
    const forced = process.env.HUAWEICLOUD_REGION;
    const data = {
        regions,
        withData,
        partial,
        forced: forced || null,
        // 只有一个区域有镜像时可直接采用；多个时不猜，交给客户端按镜像数取最多的那个。
        // 结果不完整时同样不猜——凭一份残缺列表猜区域，会把用户钉在错误的区域上
        detected: forced || (!partial && withData.length === 1 ? withData[0].region : null)
    };

    // 只有完整的探测结果才进缓存：残缺结果几十秒后就该被推翻，不能占着这 5 分钟
    if (!partial) {
        detectCache = {at: Date.now(), data};
    }
    return data;
};

// 确保 SWR 服务内部委托已创建（首次在某区域使用时控制台会自动做的初始化动作）。
// checkAgency 的返回体不可靠（实测 isAgency 取不到），因此这里尽力而为地调用并忽略失败。
export const ensureAgency = async () => {
    try {
        await initSwrClient().createAgency();
        return {success: true};
    } catch (error) {
        return {success: false, message: error.message};
    }
};

// 获取命名空间列表
export const listNamespaces = async () => {
    try {
        const client = initSwrClient();
        const request = new swr.ListNamespacesRequest();
        const result = await client.listNamespaces(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('获取命名空间列表失败:', error);
        throw error;
    }
};

// 创建命名空间
export const createNamespace = async (namespace) => {
    try {
        const client = initSwrClient();
        const request = new swr.CreateNamespaceRequest();
        request.withBody({
            namespace: namespace
        });
        const result = await client.createNamespace(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('创建命名空间失败:', error);
        throw error;
    }
};

// 删除命名空间
export const deleteNamespace = async (namespace) => {
    try {
        const client = initSwrClient();
        const request = new swr.DeleteNamespacesRequest();
        request.withNamespace(namespace);
        const result = await client.deleteNamespaces(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('删除命名空间失败:', error);
        throw error;
    }
};

// 获取仓库列表
export const listRepositories = async (namespace, params = {}) => {
    try {
        const client = initSwrClient();
        const request = new swr.ListReposDetailsRequest();
        if (namespace) request.withNamespace(namespace);

        // 添加可选参数
        if (params.limit) request.withLimit(params.limit);
        if (params.offset) request.withOffset(params.offset);
        if (params.name) request.withName(params.name);
        request.withOrderColumn("updated_time")
        request.withOrderType("desc")

        const result = await client.listReposDetails(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('获取仓库列表失败:', error);
        throw error;
    }
};

// 创建仓库
export const createRepository = async (namespace, repository, description = '', category = 'other', isPublic = false) => {
    try {
        const client = initSwrClient();
        const request = new swr.CreateRepoRequest();
        request.withNamespace(namespace);
        const body = new swr.CreateRepoRequestBody();
        body.withRepository(repository);
        body.withDescription(description);
        body.withCategory(category);
        body.withIsPublic(isPublic);
        request.withBody(body);

        const result = await client.createRepo(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('创建仓库失败:', error);
        throw error;
    }
};

// 删除仓库
export const deleteRepository = async (namespace, repository) => {
    try {
        const client = initSwrClient();
        const request = new swr.DeleteRepoRequest();
        request.withNamespace(namespace);
        request.withRepository(repository);

        const result = await client.deleteRepo(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('删除仓库失败:', error);
        throw error;
    }
};

// 更新仓库信息
export const updateRepository = async (namespace, repository, updateInfo) => {
    try {
        const client = initSwrClient();
        const request = new swr.UpdateRepoRequest();
        request.withNamespace(namespace);
        request.withRepository(repository);
        const body = new swr.UpdateRepoRequestBody();
        body.withDescription(updateInfo.description);
        body.withIsPublic(updateInfo.is_public);
        request.withBody(body);

        const result = await client.updateRepo(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('更新仓库信息失败:', error);
        throw error;
    }
};

// 获取镜像标签列表
export const listImageTags = async (namespace, repository, params = {}) => {
    try {
        const client = initSwrClient();
        const request = new swr.ListRepositoryTagsRequest();
        request.withNamespace(namespace);
        request.withRepository(repository);

        // 添加可选参数
        if (params.limit) request.withLimit(params.limit);
        request.withOffset(params.offset);
        if (params.tag) request.withTag(params.tag);
        // 默认按更新时间倒序
        request.withOrderColumn("updated_at")
        request.withOrderType("desc")

        const result = await client.listRepositoryTags(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('获取镜像标签列表失败:', error);
        throw error;
    }
};

// 删除镜像标签
export const deleteImageTag = async (namespace, repository, tag) => {
    try {
        const client = initSwrClient();
        const request = new swr.DeleteRepoTagRequest();
        request.withNamespace(namespace);
        request.withRepository(repository);
        request.withTag(tag);

        const result = await client.deleteRepoTag(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('删除镜像标签失败:', error);
        throw error;
    }
};

// 获取配额信息
export const getQuota = async () => {
    try {
        const client = initSwrClient();
        const request = new swr.ShowDomainOverviewRequest();
        const result = await client.showDomainOverview(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('获取配额信息失败:', error);
        throw error;
    }
};

// 获取 API 版本信息
export const listApiVersions = async () => {
    try {
        const client = initSwrClient();
        const request = new swr.ListApiVersionsRequest();
        const result = await client.listApiVersions(request);
        return {
            success: true,
            data: result
        };
    } catch (error) {
        console.error('获取 API 版本信息失败:', error);
        throw error;
    }
};


