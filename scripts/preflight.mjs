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

// --init-env：生成 .env.local 模板（只补缺失的键，绝不覆盖已有值）。
// 密钥由用户本人编辑填写，不要发到 AI 对话里——发过即视为泄露，应撤销重建
if (args['init-env']) {
    const {existsSync, readFileSync, writeFileSync} = await import('node:fs');
    const entries = [
        ['GITHUB_TOKEN', '# GitHub Token（classic）：https://github.com/settings/tokens/new 勾选 repo 和 workflow，建议永久'],
        ['HUAWEICLOUD_AK', '# 华为云 AK：子用户只授予 SWR FullAccess。图文步骤：https://pocker-doc.vercel.app/quickStart/stepTwo'],
        ['HUAWEICLOUD_SK', '# 华为云 SK：与 AK 配套，只在创建时显示一次，注意立即保存'],
        ['VERCEL_TOKEN', '# Vercel Token：https://vercel.com/account/tokens —— Scope 选 Full Account，建议不过期'],
        ['ACCESS_KEY', '# 站点登录密钥：留空则 deploy.mjs 自动生成强随机值（也可自己 openssl rand -hex 32）'],
    ];
    let existing = '';
    if (existsSync('.env.local')) existing = readFileSync('.env.local', 'utf8');
    const have = new Set([...existing.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(m => m[1]));
    const missing = entries.filter(([k]) => !have.has(k));
    if (!missing.length) {
        console.log('.env.local 已包含全部所需键，无需生成');
    } else {
        let block;
        if (existing) {
            block = ['', ...missing.flatMap(([k, c]) => [c, `${k}=`, ''])].join('\n');
        } else {
            block = [
                '# Pocker 部署凭据（本文件已被 .gitignore 忽略，不会提交）',
                '# ⚠️ 密钥由你本人填写，不要发到 AI 对话里；填完重跑 node scripts/preflight.mjs 复检',
                '# 图文步骤：https://pocker-doc.vercel.app/quickStart/stepTwo',
                '',
                ...missing.flatMap(([k, c]) => [c, `${k}=`, '']),
            ].join('\n');
        }
        writeFileSync('.env.local', existing && !existing.endsWith('\n') ? `${existing}\n${block}` : existing + block);
        const action = existing ? `追加 ${missing.length} 个待填键` : `生成模板（${missing.length} 个待填键）`;
        console.log(`已在 .env.local ${action}：${missing.map(([k]) => k).join(' / ')}`);
    }
    console.log('请用编辑器自行填写值（不要把密钥发到 AI 对话里），然后重跑：node scripts/preflight.mjs');
    process.exit(0);
}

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
    if (!ak || !sk) throw new Error('HUAWEICLOUD_AK / HUAWEICLOUD_SK 未设置。需在华为云控制台创建子用户，只授予 SWR FullAccess。图文步骤：https://pocker-doc.vercel.app/quickStart/stepTwo');

    let result;
    try {
        result = await huaweiCheck({ak, sk});
    } catch (error) {
        // 华为云 SDK 用自带的 HTTP 客户端，不走 apiFetch 的 --proxy 封装：
        // DNS/网络抖动失败时，换网络环境（切 Wi-Fi/热点）重跑即可
        throw new Error(`${error.message}\n  ↳ 华为云 SDK 请求不走 --proxy：网络抖动时换个网络环境（切 Wi-Fi/热点）重跑即可`);
    }
    const {projectCount, regions} = result;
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
        throw new Error('VERCEL_TOKEN 未设置。创建：https://vercel.com/account/tokens —— Scope 选 Full Account（选具体项目会导致建项目/部署 403），建议不过期');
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

// 4. Vercel GitHub App：git 联动部署依赖它。
// 注意：Vercel 的 git 集成接口有边缘缓存，直连出口偶尔拿到旧数据（显示"未连接"，实际已装好）。
// 该项只警告、不阻断——deploy.mjs 主流程不依赖它，部署后 verify 会最终确认
console.log('\n[Vercel GitHub App 连接（git 联动部署的前提）]');
if (!vercelUser) {
    warn('跳过：VERCEL_TOKEN 还没通过');
} else {
    try {
        const items = await vGetGitNamespaces(process.env.VERCEL_TOKEN);
        if (!items.length) {
            warn('查询结果为空。两种可能：\n'
                + '  ① 确实还没装 Vercel GitHub App——浏览器打开 https://github.com/apps/vercel/installations/new 安装（Repository access 选 All repositories）\n'
                + '  ② 已装但 Vercel 边缘缓存没刷新（不同网络出口看到的数据不同）\n'
                + '  人工确认（100% 可靠，零网络依赖）：https://github.com/settings/installations → Vercel → Configure → 看 Repository access\n'
                + '  不阻断：deploy 后 verify 会最终确认。重试可换出口：NODE_USE_ENV_PROXY=1 前缀重跑本脚本');
        } else {
            ok(`已连接 ${items.length} 个 GitHub 命名空间：${items.map(i => i.slug || i.name).join(', ')}`);
        }
    } catch (error) {
        warn(`查询失败（${error.message.split('\n')[0]}）。不阻断：deploy 后 verify 会最终确认`);
    }
}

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
