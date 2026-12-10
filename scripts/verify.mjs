// 部署后的端到端体检："部署完成"不等于"能用"。
//
//   node scripts/verify.mjs                 # 自动从 Vercel 找最新的生产部署
//   node scripts/verify.mjs --url https://xxx.vercel.app
//
// 检查项：
//   Vercel 侧：项目存在、最新生产部署 READY、生产分支是否 master、访问控制状态
//   站点侧  ：GET / 可达；POST /api/verify-key 登录成功；GET /api/swr/regions 区域识别成功
//             （站点开了 Vercel Authentication 时，verify 用所有者的"自动化绕过"密钥过墙检查）
//   GitHub 侧：中转仓库存在、工作流文件、SWR Secrets 是否已就位
import {loadEnv, parseArgs, setProxy, mask, ok, warn, fail, apiFetch, ghGetUser, ghGetRepo, ghGetWorkflowFile, ghGetSecrets, vGetProject, vListEnv, vListDeployments, vEnsureProtectionBypass, vResolveTeam} from './deploy-lib.mjs';

loadEnv();
const args = parseArgs(process.argv.slice(2));
// 代理地址因人而异：网络不通时 AI 应问用户，用 --proxy <url> 传入
if (args.proxy) setProxy(String(args.proxy));
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const VERCEL_TOKEN = process.env.VERCEL_TOKEN;
const VERCEL_TEAM_ID = process.env.VERCEL_TEAM_ID;
const ACCESS_KEY = process.env.ACCESS_KEY;
const GITHUB_REPO = String(args.repo || 'pocker');
const VERCEL_PROJECT = String(args.project || GITHUB_REPO);
const TRANSFER_REPO = 'myDockerHub';

// Vercel token 是这个脚本的骨架：没有它连"站点地址"都拿不到，直接给出明确指引
if (!VERCEL_TOKEN) {
    console.error('VERCEL_TOKEN 未设置（.env.local），无法定位你的 Vercel 部署。创建：https://vercel.com/account/tokens');
    process.exit(1);
}
if (!GITHUB_TOKEN) {
    console.error('GITHUB_TOKEN 未设置（.env.local），无法检查中转仓库。');
    process.exit(1);
}

// 团队自动解析（与 deploy.mjs 同一逻辑）：没给 VERCEL_TEAM_ID 且账号只有一个团队时自动用它
let teamId;
try {
    const team = await vResolveTeam(VERCEL_TOKEN, VERCEL_TEAM_ID);
    teamId = team.teamId;
    if (team.autoDetected) console.log(`部署目标团队（自动识别）：${team.teamName}`);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}

let failures = 0;
const check = (label, fn) => {
    console.log(`\n[${label}]`);
    return fn().catch(error => {
        fail(error.message);
        failures++;
        return null;
    });
};

// ---------- Vercel 侧 ----------

const project = await check('Vercel 项目', async () => {
    if (!VERCEL_TOKEN) throw new Error('VERCEL_TOKEN 未设置，Vercel 侧检查跳过不了');
    const p = await vGetProject(VERCEL_TOKEN, VERCEL_PROJECT, teamId);
    if (!p) throw new Error(`项目 ${VERCEL_PROJECT} 不存在（还没部署？先跑 deploy.mjs）`);
    ok(`项目存在：${p.name}`);
    const branch = (p.link || {}).productionBranch;
    if (branch && branch !== 'master') {
        fail(`生产分支是 ${branch}，不是 master —— 上游的更新会静默失效，去 Vercel 控制台 Settings → Git 改成 master`);
    } else if (branch) {
        ok(`生产分支：${branch}`);
    }
    // DEPLOY_REPO：站点内"自动更新开关"靠它定位部署仓库（旧版部署没有，重跑 deploy 可补）
    try {
        const envKeys = await vListEnv(VERCEL_TOKEN, teamId, p.id);
        if (envKeys.includes('DEPLOY_REPO')) {
            ok('DEPLOY_REPO 已设置（站点内自动更新开关可用）');
        } else {
            warn('DEPLOY_REPO 环境变量未设置 —— 站点内的自动更新开关不可用，重跑 deploy.mjs 可补上');
        }
    } catch (error) {
        warn(`读取项目环境变量失败：${error.message}`);
    }
    return p;
});

const deployment = await check('最新生产部署', async () => {
    if (!project) throw new Error('跳过：项目不存在');
    const list = await vListDeployments(VERCEL_TOKEN, teamId, project.id, 5);
    const latest = list.find(d => d.state === 'READY' || d.readyState === 'READY') || list[0];
    if (!latest) throw new Error('没有任何生产部署记录');
    const state = latest.state || latest.readyState;
    if (state !== 'READY') throw new Error(`最新部署状态是 ${state}，不是 READY`);
    ok(`READY：${latest.url}（${new Date(latest.createdAt).toLocaleString()}）`);
    return latest;
});

// ---------- 站点侧 ----------

let siteUrl = args.url && args.url !== true ? String(args.url) : '';
if (!siteUrl && deployment) {
    siteUrl = (deployment.alias && deployment.alias[0]) || deployment.url;
}

// 登录墙（Vercel Authentication）挡不住所有者：用项目 token 生成"自动化绕过"密钥，
// 请求带上就能过墙（Vercel 给 CI/E2E 用的官方机制）。生成失败才退回人工检查
let siteHeaders = {};
if (project) {
    if (project.ssoProtection) {
        console.log('\n[访问控制]');
        ok(`登录墙已开启（${project.ssoProtection.deploymentType}）。站点检查将使用自动化绕过密钥过墙`);
    }
    try {
        const bypassSecret = await vEnsureProtectionBypass(VERCEL_TOKEN, teamId, project.id);
        siteHeaders = {'x-vercel-protection-bypass': bypassSecret};
        ok('自动化绕过密钥就绪');
    } catch (error) {
        warn(`生成自动化绕过密钥失败（${error.message}）——开启登录墙时，站点检查将转人工`);
    }
}

if (!siteUrl) {
    console.log('\n[站点侧]');
    warn('没有拿到站点地址（传 --url 可手动指定），站点检查跳过');
} else {
    const base = `https://${siteUrl.replace(/^https?:\/\//, '')}`;

    await check('站点可访问性', async () => {
        const res = await apiFetch(`${base}/`, {headers: siteHeaders, signal: AbortSignal.timeout(30000)});
        if (res.status === 200 || res.status === 304) {
            ok(`GET / → ${res.status}`);
        } else if (res.status === 302 || res.status === 307) {
            throw new Error(`GET / → ${res.status}（被重定向到登录墙，且自动化绕过没生效）。人工确认：浏览器打开 ${base}，用 Vercel 账号登录后应看到 Pocker 页面`);
        } else {
            throw new Error(`GET / → HTTP ${res.status}（预期 200）`);
        }
    });

    await check('登录接口（/api/verify-key）', async () => {
        if (!ACCESS_KEY) throw new Error('本地 .env.local 里没有 ACCESS_KEY，没法验证登录。\n'
            + '  ↳ 跑一次 node scripts/deploy.mjs：它会生成密钥写进 .env.local 并把同一个值推到 Vercel；\n'
            + '  ↳ 模板里留下的空行 `ACCESS_KEY=` 也会被自动填入，不用手改');
        const res = await apiFetch(`${base}/api/verify-key`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', ...siteHeaders},
            body: JSON.stringify({key: ACCESS_KEY}),
            signal: AbortSignal.timeout(30000)
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) throw new Error('被限流了（429），稍后再试');
        if (!data.success) throw new Error(`登录失败：HTTP ${res.status} ${data.message || ''}。`
            + '本地与 Vercel 上的 ACCESS_KEY 不一致：重跑 node scripts/deploy.mjs 会用本地值覆盖 Vercel（改过环境变量必须重新部署）');
        ok(`ACCESS_KEY ${mask(ACCESS_KEY)} 验证通过${data.keyWarning ? '（密钥强度提醒：' + data.keyWarning + '）' : ''}`);
    });

    await check('区域识别（/api/swr/regions，验证 AK/SK 在生产环境可用）', async () => {
        // 本地没有密钥时直接说清楚，别让一个 401 冒充成"AK/SK 有问题"
        if (!ACCESS_KEY) throw new Error('本地 .env.local 里没有 ACCESS_KEY，请求会以未授权被拒（401），先把密钥补上再验证');
        const res = await apiFetch(`${base}/api/swr/regions?budget=30000`, {
            headers: {'x-access-key': ACCESS_KEY, 'x-region': '', ...siteHeaders},
            signal: AbortSignal.timeout(120000)
        });
        const data = await res.json().catch(() => ({}));
        if (!data.success || !data.data) throw new Error(`区域识别失败：HTTP ${res.status} ${data.message || ''}`);
        const d = data.data;
        const withData = (d.withData || []).map(item => `${item.region}:${item.imageCount}`);
        ok(`识别到 ${d.regions.length} 个区域，有镜像的：${withData.join(', ') || '（无）'}`);
        if (d.partial) warn('这次探测被预算截断（partial=true），结果可能不完整，稍后再验一次');
    });
}

// ---------- GitHub 侧 ----------

await check('GitHub 中转仓库', async () => {
    if (!GITHUB_TOKEN) throw new Error('GITHUB_TOKEN 未设置');
    const {login} = await ghGetUser(GITHUB_TOKEN);
    const repo = await ghGetRepo(GITHUB_TOKEN, login, TRANSFER_REPO);
    if (!repo) {
        warn(`中转仓库 ${TRANSFER_REPO} 还不存在 —— 在网站上（GitHub 配置页）点一次"创建中转仓库"即可，或重跑 deploy.mjs`);
        return;
    }
    ok(`中转仓库存在：${repo.html_url}${repo.private ? '' : '（公开的！必须改回私有）'}`);

    const workflow = await ghGetWorkflowFile(GITHUB_TOKEN, login, TRANSFER_REPO, '.github/workflows/docker-publish.yml');
    if (!workflow.exists) {
        warn('转存工作流尚未写入 —— 首次转存时网站会自动写入，不用手动处理');
    } else {
        ok('转存工作流已就位（.github/workflows/docker-publish.yml）');
    }

    const secrets = await ghGetSecrets(GITHUB_TOKEN, login, TRANSFER_REPO);
    if (secrets === null) {
        warn('读不到仓库 Secrets 列表（token 权限不足或仓库还没建好）');
    } else {
        const need = ['SWR_USERNAME', 'SWR_PASSWORD'];
        const missing = need.filter(name => !secrets.includes(name));
        if (missing.length) {
            warn(`Actions Secrets 缺 ${missing.join(' / ')} —— 首次转存时网站会自动写入`);
        } else {
            ok('SWR Secrets 已就位（SWR_USERNAME / SWR_PASSWORD）');
        }
    }
});

await check('自动更新工作流', async () => {
    const {login} = await ghGetUser(GITHUB_TOKEN);
    const repo = await ghGetRepo(GITHUB_TOKEN, login, GITHUB_REPO);
    if (!repo) throw new Error(`代码仓库 ${login}/${GITHUB_REPO} 不存在`);

    const au = await ghGetWorkflowFile(GITHUB_TOKEN, login, GITHUB_REPO, '.github/workflows/auto-update.yml');
    if (!au.exists) {
        warn('自动更新未开启 —— 需要时重跑 deploy.mjs 并选择开启（或 --auto-update on）');
        return;
    }
    ok('已就位：上游发版后每 6 小时自动同步到本仓库 master 并触发部署');

    // 与上游仓库里的工作流版本比对，不一致说明该重新部署一次对齐
    const upstream = await ghGetWorkflowFile(GITHUB_TOKEN, 'scoful', 'pocker', '.github/workflows/auto-update.yml');
    if (upstream.exists && upstream.content !== au.content) {
        warn('本地工作流与上游最新版不一致，重跑 deploy.mjs 可对齐');
    }
});

console.log('\n========== 体检结果 ==========');
if (failures) {
    console.log(`有 ${failures} 项不通过，按上面的提示处理后重跑：node scripts/verify.mjs`);
    process.exit(1);
}
console.log('全部通过，部署可用。');
