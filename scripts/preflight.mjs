// 部署前体检：把"动手"需要的 4 项凭据逐个验一遍，缺什么直接说人话。
// AI 的正确用法：先跑这个，全部 ✓ 再跑 deploy.mjs。
//
//   node scripts/preflight.mjs
//
// 凭据默认从 .env.local 读（与本地 dev 一致），真实环境变量优先。
// VERCEL_TOKEN 是本地部署脚本新增的要求：在 https://vercel.com/account/tokens 创建。
import {loadEnv, parseArgs, setProxy, ghGetUser, vGetUser, vGetGitNamespaces, vResolveTeam, huaweiCheck, mask, ok, warn, fail} from './deploy-lib.mjs';

loadEnv();
const args = parseArgs(process.argv.slice(2));
// 代理地址因人而异：网络不通时 AI 应问用户"你本机有代理吗？地址多少"，用 --proxy 传入
if (args.proxy) setProxy(String(args.proxy));

let blockers = 0;
const check = (label, fn) => {
    console.log(`\n[${label}]`);
    return fn().catch(error => {
        fail(error.message);
        blockers++;
        return null;
    });
};

console.log(`Node ${process.version}（需要 >= 18.18）`);
if (process.versions.node.split('.').map(Number)[0] < 18) {
    fail('Node 版本过低');
    blockers++;
}

// 1. GitHub token：有效性 + 权限
const gh = await check('GitHub Token（GITHUB_TOKEN）', async () => {
    const token = process.env.GITHUB_TOKEN;
    if (!token) throw new Error('GITHUB_TOKEN 未设置。创建：https://github.com/settings/tokens/new（classic，勾选 repo 和 workflow）');

    const {login, scopes} = await ghGetUser(token);
    ok(`token 有效，账号 ${login}${scopes.length ? `，scopes: ${scopes.join(', ')}` : '（fine-grained token 不回显 scopes，权限以实际操作为准）'}`);

    if (scopes.length) {
        if (!scopes.includes('repo')) {
            fail('token 缺 repo 权限：创建中转仓库、写工作流都会 403。请重新生成并勾选 repo');
            blockers++;
        }
        if (!scopes.includes('workflow')) {
            fail('token 缺 workflow 权限：写中转工作流文件会 403。请重新生成并勾选 workflow');
            blockers++;
        }
    }
    return {login};
});

// 2. 华为云 AK/SK：能列出账号区域就算通过
await check('华为云 AK/SK（HUAWEICLOUD_AK / HUAWEICLOUD_SK）', async () => {
    const ak = process.env.HUAWEICLOUD_AK;
    const sk = process.env.HUAWEICLOUD_SK;
    if (!ak || !sk) throw new Error('HUAWEICLOUD_AK / HUAWEICLOUD_SK 未设置。需在华为云控制台创建子用户，只授予 SWR FullAccess');

    const {projectCount, regions} = await huaweiCheck({ak, sk});
    ok(`认证有效，账号已启用 ${projectCount} 个项目，其中区域项目 ${regions.length} 个`);
    if (!regions.length) {
        warn('没有识别到任何区域项目——转存时可能无法自动识别区域');
    }
});

// 3. Vercel token：有效性 + 团队归属
let vercelUser = null;
await check('Vercel Token（VERCEL_TOKEN）', async () => {
    const token = process.env.VERCEL_TOKEN;
    if (!token) {
        throw new Error('VERCEL_TOKEN 未设置。创建：https://vercel.com/account/tokens（部署脚本要通过 API 建项目/触发部署）');
    }
    vercelUser = await vGetUser(token);
    ok(`token 有效，账号 ${vercelUser.username || vercelUser.uid}`);
    const team = await vResolveTeam(token, process.env.VERCEL_TEAM_ID);
    if (team.autoDetected) {
        ok(`部署目标团队（自动识别）：${team.teamName}`);
    } else if (team.teamId) {
        ok(`部署目标团队（.env.local 指定）：${team.teamId}`);
    } else {
        ok('账号下没有团队，部署到个人空间');
    }
});

// 4. Vercel GitHub App：git 联动部署依赖它；没装就要人工点一次浏览器授权
await check('Vercel GitHub App 连接（决定能否自动关联仓库部署）', async () => {
    if (!vercelUser) throw new Error('跳过：VERCEL_TOKEN 还没通过');
    const items = await vGetGitNamespaces(process.env.VERCEL_TOKEN);
    if (!items.length) {
        throw new Error('还没有连接任何 GitHub 集成。需要人工在浏览器里装一次 Vercel GitHub App：'
            + 'https://github.com/apps/vercel/installations/new'
            + '（装完重跑本脚本确认；只想跳过可先用纯 API 上传方式部署，见 docs/DEPLOY.md）');
    }
    ok(`已连接 ${items.length} 个 GitHub 命名空间：${items.map(i => i.slug || i.name).join(', ')}`);
});

// 5. ACCESS_KEY：只提醒，不阻断
console.log('\n[ACCESS_KEY（站点登录密钥）]');
const accessKey = process.env.ACCESS_KEY;
if (!accessKey) {
    warn('未设置。deploy.mjs 会自动生成一个强随机值并写进 .env.local / Vercel 环境变量');
} else if (accessKey.length < 32) {
    warn(`当前密钥偏弱（${accessKey.length} 位）。建议换成 32 位以上随机串：openssl rand -hex 32。不阻断`);
} else {
    ok(`已设置（${mask(accessKey)}，${accessKey.length} 位）`);
}

console.log('\n========== 体检结果 ==========');
if (blockers) {
    console.log(`有 ${blockers} 项不通过。补齐后重跑：node scripts/preflight.mjs`);
    process.exit(1);
}
console.log('全部通过。可以部署了：node scripts/deploy.mjs');
