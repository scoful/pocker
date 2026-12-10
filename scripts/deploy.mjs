// 一条命令完成部署（幂等，重复跑安全）：
//   1. 确保用户的私有代码仓库存在，并把上游 master 推上去
//   2. 确保远端 master = master（分支从这里固定，历史乱象不管）
//   3. 确保 Vercel 项目存在：框架/环境变量/Git 关联/访问控制一次到位
//   4. 部署：优先等 push 触发的 Vercel 自动构建（等不到才显式触发），等到 READY
//   5. 确保中转仓库 myDockerHub 存在（工作流与 Secrets 由网站在首次转存时自动补齐）
//
// 用法：
//   node scripts/deploy.mjs --sso none                # 关闭 Vercel 认证墙（自用推荐）
//   node scripts/deploy.mjs --sso all                 # 所有部署都要 Vercel 登录
//   node scripts/deploy.mjs --auto-update on          # 开启自动更新（上游发版每 6 小时自动同步）
//   node scripts/deploy.mjs --dry-run                 # 只检查和打印计划，不做任何变更
// 可选：--repo <代码仓库名>（默认 pocker）  --project <Vercel 项目名>（默认 pocker）
//       --ref <git 引用>（部署哪个提交，默认 origin/master；--ref HEAD 部署当前分支）
//       --proxy <代理地址>（网络直连失败时用，地址问用户要）
//       --auto-update on|off（自动更新；不传则交互询问，非交互必须显式选择）
//       --skip-transfer（不建中转仓库）  --force（推送分叉时强制覆盖远端 master）
//
// ssoProtection 在部署过程中由 AI 向用户确认后传入：站点要不要"仅 Vercel 登录可见"。
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import readline from 'node:readline/promises';
import {stdin as input, stdout as output} from 'node:process';
import path from 'node:path';
import {
    loadEnv, parseArgs, setProxy, resolveAccessKey, setEnvLocal, repoRoot, ok, warn, fail, mask,
    ghGetUser, ghGetRepo, ghCreateRepo, ghPutFile, ghDeleteFile,
    vGetUser, vResolveTeam, vGetProject, vCreateProject, vPatchProject, vUpsertEnv,
    vDeployFromGit, vWaitDeployment, vListDeployments, vGetGitNamespaces, vSearchGitRepository,
    normalizeSso, SSO_DEPLOYMENT_TYPES
} from './deploy-lib.mjs';

loadEnv();
const args = parseArgs(process.argv.slice(2));
// 代理地址因人而异：网络不通时 AI 应问用户，用 --proxy <url> 传入
if (args.proxy) setProxy(String(args.proxy));
const DRY = Boolean(args['dry-run']);
const FORCE = Boolean(args.force);
const SKIP_TRANSFER = Boolean(args['skip-transfer']);

const GITHUB_REPO = String(args.repo || 'pocker');
const VERCEL_PROJECT = String(args.project || GITHUB_REPO);
const BRANCH = 'master'; // 分支在此固定：无论上游/历史怎么乱，部署永远跟 master 走

const step = (msg) => console.log(`\n==> ${msg}`);
const runGit = (gitArgs) => {
    const result = spawnSync('git', gitArgs, {cwd: repoRoot, encoding: 'utf8'});
    if (result.status !== 0) {
        const message = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
        throw new Error(`git ${gitArgs.join(' ')} 失败\n${message}`);
    }
    return (result.stdout || '').trim();
};

// ---------- 0. 前置检查 ----------

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const VERCEL_TOKEN = process.env.VERCEL_TOKEN;
const VERCEL_TEAM_ID = process.env.VERCEL_TEAM_ID;
if (!GITHUB_TOKEN) fail('GITHUB_TOKEN 未设置（先跑 node scripts/preflight.mjs 看缺什么）');
if (!VERCEL_TOKEN) fail('VERCEL_TOKEN 未设置（https://vercel.com/account/tokens 创建，写进 .env.local）');
if (process.exitCode) process.exit(process.exitCode);

const gh = await ghGetUser(GITHUB_TOKEN).catch(error => fail(error.message));
const vc = await vGetUser(VERCEL_TOKEN).catch(error => fail(error.message));
if (process.exitCode) process.exit(process.exitCode);
console.log(`GitHub 账号 ${gh.login} / Vercel 账号 ${vc.username || vc.uid}`);

// 团队自动解析：VERCEL_TEAM_ID 没给时，账号下只有一个团队就自动用它
let teamId;
try {
    const team = await vResolveTeam(VERCEL_TOKEN, VERCEL_TEAM_ID);
    teamId = team.teamId;
    if (team.autoDetected) console.log(`部署目标团队（自动识别）：${team.teamName}`);
    else if (!teamId) console.log('账号下没有团队，部署到个人空间');
} catch (error) {
    fail(error.message);
    process.exit(1);
}

// ---------- 1. 访问控制：由 AI 向用户确认 ----------

let ssoChoice = args.sso;
if (ssoChoice === undefined || ssoChoice === true) {
    if (input.isTTY) {
        const rl = readline.createInterface({input, output});
        console.log('\n部署完成后，站点访问控制（Vercel Authentication）怎么设？');
        console.log('  1. 不开启 —— 知道网址的人都能访问（自用推荐，配合强 ACCESS_KEY）');
        console.log('  2. all —— 所有部署都要 Vercel 登录才能访问');
        console.log('  3. preview —— 只有预览部署要求登录');
        console.log(`  4. ${SSO_DEPLOYMENT_TYPES[2]}`);
        console.log(`  5. ${SSO_DEPLOYMENT_TYPES[3]}`);
        const answer = await rl.question('请选择 [1-5，默认 1]: ');
        rl.close();
        const map = {'1': 'none', '2': 'all', '3': 'preview', '4': SSO_DEPLOYMENT_TYPES[2], '5': SSO_DEPLOYMENT_TYPES[3]};        ssoChoice = map[answer.trim()] || 'none';
    } else {
        fail('没有交互终端，也没有 --sso 参数。AI 应先向用户确认"站点是否仅 Vercel 登录可见"，然后传 --sso none 或 --sso all');
        process.exit(process.exitCode);
    }
}
const sso = normalizeSso(ssoChoice);
console.log(`访问控制：${sso ? sso.deploymentType : '不开启（公开访问）'}`);

// ---------- 1b. 自动更新：同样由用户决定（opt-in，绝不静默开启） ----------

let autoUpdateChoice = args['auto-update'];
if (autoUpdateChoice === undefined || autoUpdateChoice === true) {
    if (input.isTTY) {
        const rl = readline.createInterface({input, output});
        console.log('\n要不要开启自动更新？');
        console.log('  1. 开启 —— 上游发布新版本后，每 6 小时自动同步到你的站点（工作流可在仓库里禁用）');
        console.log('  2. 不开启 —— 以后想更新时重跑本脚本即可');
        const answer = await rl.question('请选择 [1-2，默认 2]: ');
        rl.close();
        autoUpdateChoice = answer.trim() === '1' ? 'on' : 'off';
    } else {
        fail('没有交互终端，也没有 --auto-update 参数。AI 必须先向用户确认是否开启自动更新，然后传 --auto-update on 或 --auto-update off');
        process.exit(1);
    }
} else if (autoUpdateChoice !== 'on' && autoUpdateChoice !== 'off') {
    fail(`--auto-update 取值不合法：${autoUpdateChoice}。可用：on / off`);
    process.exit(1);
}
const autoUpdateEnabled = autoUpdateChoice === 'on';
console.log(`自动更新：${autoUpdateEnabled ? '开启（上游发版后每 6 小时自动同步）' : '不开启'}`);

// ---------- 2. ACCESS_KEY ----------
// 安全约定：密钥值绝不打印到终端（会进 AI 会话日志）。真实部署只写 .env.local，
// 由用户自己打开文件查看；dry-run 不生成、不写入、不显示。
// resolveAccessKey 保证"生成的值一定落盘了"：空占位行（模板里的 `ACCESS_KEY=`）会被填上，
// 回读不一致就直接退出——绝不在 Vercel 上留下一个本地查不到的值（那样站点等于被锁死）

let accessKey = '';
let generatedKey = false;
try {
    ({accessKey, generated: generatedKey} = resolveAccessKey({dryRun: DRY}));
} catch (error) {
    fail(error.message);
    process.exit(1);
}
if (generatedKey) {
    console.log('已生成站点登录密钥并写入 .env.local（值不打印，请打开文件查看，登录网站时用）');
} else if (accessKey) {
    console.log(`站点登录密钥：使用 .env.local 现有值（${mask(accessKey)}）`);
} else {
    console.log('站点登录密钥：dry-run 未生成（正式部署时会生成并写入 .env.local，不在终端显示）');
}

const envVars = [
    {key: 'ACCESS_KEY', value: accessKey || (DRY ? 'dry-run-placeholder' : '')},
    {key: 'GITHUB_TOKEN', value: GITHUB_TOKEN},
    {key: 'HUAWEICLOUD_AK', value: process.env.HUAWEICLOUD_AK || ''},
    {key: 'HUAWEICLOUD_SK', value: process.env.HUAWEICLOUD_SK || ''},
    // 站点内的"自动更新开关"要靠它定位代码仓库（自动更新工作流在代码仓库里，不在中转仓库）
    {key: 'DEPLOY_REPO', value: `${gh.login}/${GITHUB_REPO}`}
];
// 本地开发也保持一致。DEPLOY_REPO 是脚本确定的事实值，必须覆盖旧部署留下的值
// （否则站点的自动更新开关会指着上一套部署的仓库去改）
if (!DRY && setEnvLocal('DEPLOY_REPO', `${gh.login}/${GITHUB_REPO}`)) {
    console.log(`  已更新 .env.local 的 DEPLOY_REPO = ${gh.login}/${GITHUB_REPO}`);
}
const missingCloud = envVars.filter(item => !item.value);
if (missingCloud.length) {
    fail(`缺少 ${missingCloud.map(item => item.key).join(' / ')}，Vercel 项目建不起来。先跑 preflight.mjs`);
    process.exit(1);
}

// 防呆（放在 dry-run 之前，让预演也能看到）：目标仓库正好是本仓库的 origin
// （比如作者拿上游账号自己测试）。这时"复用"逻辑会认领上游本身——推送是 no-op，
// 但 Vercel 会去关联公开上游，部署出来的就不是"私有拷贝"了。名字冲突用 --repo 换一个
const originUrl = (() => {
    try { return runGit(['remote', 'get-url', 'origin']); } catch { return ''; }
})();
const originParts = originUrl.match(/[:\/]([^\/:]+)\/([^\/]+?)(?:\.git)?\/?$/i);
const originIsTarget = Boolean(originParts
    && originParts[1].toLowerCase() === gh.login.toLowerCase()
    && originParts[2].replace(/\.git$/i, '').toLowerCase() === GITHUB_REPO.toLowerCase());
if (originIsTarget) {
    warn(`目标仓库 ${gh.login}/${GITHUB_REPO} 就是本仓库的 origin（上游本身）。`
        + '继续的话 Vercel 会直接关联公开上游来部署，而不是私有拷贝。'
        + `想避免请加 --repo <别的名字>（同账号下仓库名不分公私，"${GITHUB_REPO}" 已被占用）`);
}

const AUTO_UPDATE_FILE = '.github/workflows/auto-update.yml';
// 开启自动更新要往部署仓库写这份工作流。任何 GitHub/Vercel 副作用发生前先确认
// 本地有模板——否则会一路做到最后一步才报 ENOENT，白建一堆资源
const willWriteAutoUpdate = autoUpdateEnabled && !originIsTarget;
if (willWriteAutoUpdate) {
    try {
        readFileSync(path.join(repoRoot, AUTO_UPDATE_FILE), 'utf8');
    } catch {
        fail(`开启自动更新需要在本地找到 ${AUTO_UPDATE_FILE}，但当前 checkout 里没有。\n`
            + '  解决：git fetch origin && git checkout origin/master -- .github/workflows/auto-update.yml（或重新完整 clone 最新 master）后重跑；\n'
            + '  或者先不开启自动更新：--auto-update off');
        process.exit(1);
    }
}

if (DRY) {
    console.log('\n[dry-run] 计划如下，未做任何变更：');
    console.log(`  1. 确保 GitHub 私有仓库 ${gh.login}/${GITHUB_REPO}，推送 origin/master → master`);
    console.log(`  2. 确保 Vercel 项目 ${VERCEL_PROJECT}（framework=nextjs，git=${gh.login}/${GITHUB_REPO}，sso=${sso ? sso.deploymentType : '无'}，环境变量 5 个）`);
    console.log('  3. 部署：优先等 push 触发的自动构建（等不到则显式触发），直到 READY');
    console.log('  4. 确保 GitHub 私有仓库 myDockerHub（中转仓库，工作流由网站首次转存时自动写）');
    console.log(`  5. 自动更新工作流：${originIsTarget
        ? '跳过（部署仓库是公开上游，写/删都会改公开仓库，不允许自动发生）'
        : autoUpdateEnabled ? '写入用户仓库（上游发版每 6 小时自动同步）' : '移除仓库里的自动更新工作流（若存在），确保处于关闭状态'}`);
    process.exit(0);
}

// ---------- 3. GitHub 代码仓库 ----------

step(`确保代码仓库 ${gh.login}/${GITHUB_REPO}`);
let repo = await ghGetRepo(GITHUB_TOKEN, gh.login, GITHUB_REPO);
if (!repo) {
    console.log(`  仓库不存在，创建私有仓库 ${GITHUB_REPO} ...`);
    repo = await ghCreateRepo(GITHUB_TOKEN, {name: GITHUB_REPO, autoInit: false});
    ok(`已创建：${repo.html_url}`);
} else {
    ok(`仓库已存在：${repo.html_url}${repo.private ? '（私有）' : '（注意：是公开的！中转仓库必须私有，代码仓库公开不影响安全）'}`);
    warn(`将复用它：把本地 origin/${BRANCH} 推到该仓库的 ${BRANCH} 分支。如果里面的内容和上游分叉，推送会被拒绝（确认覆盖加 --force）`);
}

// 推送哪个提交：默认 origin/master（发布过的代码）；--ref 可指定任意本地引用
// （如 --ref HEAD 部署当前工作分支）。远端分支永远固定为 master。
// 本地不一定在 master 上（AI 可能在特性分支），所以默认不推 HEAD。
const sourceInput = String(args.ref || `origin/${BRANCH}`);
let sourceRef;
try {
    sourceRef = runGit(['rev-parse', '--verify', sourceInput]);
} catch {
    try {
        await new Promise((resolve, reject) => {
            const child = spawnSync('git', ['fetch', 'origin'], {cwd: repoRoot, encoding: 'utf8'});
            if (child.status === 0) resolve(); else reject(new Error(child.stderr));
        });
        sourceRef = runGit(['rev-parse', '--verify', sourceInput]);
    } catch (error) {
        fail(`本地找不到引用 ${sourceInput}（${error.message.split('\n')[0]}）。先 git fetch origin 或用 --ref 指定要部署的提交`);
        process.exit(1);
    }
}

// 浅克隆（git clone --depth=1）缺父提交对象，推送会被远端拒绝。
// 推之前先把历史补全；这一步只补本地对象，不动远端
const isShallow = (() => {
    const result = spawnSync('git', ['rev-parse', '--is-shallow-repository'], {cwd: repoRoot, encoding: 'utf8'});
    return result.status === 0 && result.stdout.trim() === 'true';
})();
if (isShallow) {
    step('检测到浅克隆，补全 Git 历史（否则推送会被远端拒绝）');
    const fetchAll = spawnSync('git', ['fetch', '--unshallow', 'origin'], {cwd: repoRoot, encoding: 'utf8'});
    if (fetchAll.status !== 0) {
        const message = [fetchAll.stdout, fetchAll.stderr].filter(Boolean).join('\n').trim();
        fail(`补全历史失败：${message}\n`
            + '  解决：删掉当前目录重新完整 clone（不要用 --depth），或手动执行 git fetch --unshallow origin 后重跑');
        process.exit(1);
    }
    ok('历史已补全');
}

step(`推送 ${sourceRef.slice(0, 7)} → ${gh.login}/${GITHUB_REPO} 的 ${BRANCH} 分支`);
const pushUrl = `https://x-access-token:${encodeURIComponent(GITHUB_TOKEN)}@github.com/${gh.login}/${GITHUB_REPO}.git`;
const pushArgs = ['push', pushUrl, `${sourceRef}:refs/heads/${BRANCH}`];
if (FORCE) pushArgs.push('--force');
const pushStartedAt = Date.now();
const pushed = spawnSync('git', pushArgs, {cwd: repoRoot, encoding: 'utf8'});
if (pushed.status !== 0) {
    const message = [pushed.stdout, pushed.stderr].filter(Boolean).join('\n');
    if (!FORCE && /non-fast-forward|fetch first/i.test(message)) {
        fail(`远端 ${BRANCH} 与本地 origin/${BRANCH} 分叉了。确认要覆盖远端历史的话加 --force 重跑；否则先在 Vercel/GitHub 上处理旧仓库`);
    } else if (/shallow update not allowed|shallow/i.test(message)) {
        fail(`推送被拒：本地是浅克隆（缺父提交对象）。执行 git fetch --unshallow origin 后重跑本脚本`);
    } else {
        fail(`推送失败：\n${message}`);
    }
    process.exit(1);
}
ok(`已推送（远端 ${BRANCH} = ${sourceRef.slice(0, 7)}），默认分支即 ${BRANCH}`);
// git 对"远端已是这个提交"的推送输出 up-to-date：没有 push 事件，Vercel 不会自动构建，
// 部署阶段只能显式触发（也正好让改动过的环境变量生效）
const pushCreatedNewRef = !/everything up-to-date/i.test(pushed.stdout || '');

// ---------- 4. Vercel 项目 ----------

step(`确保 Vercel 项目 ${VERCEL_PROJECT}`);
let project = await vGetProject(VERCEL_TOKEN, VERCEL_PROJECT, teamId);
if (!project) {
    console.log('  项目不存在，创建中（框架/环境变量/Git 关联/访问控制一次到位）...');
    project = await vCreateProject(VERCEL_TOKEN, teamId, {
        name: VERCEL_PROJECT,
        githubOrg: gh.login,
        githubRepo: GITHUB_REPO,
        sso,
        envVars
    });
    // 重新读一次：创建响应里不一定带 link（含 productionBranch），要拿它核对生产分支
    project = await vGetProject(VERCEL_TOKEN, VERCEL_PROJECT, teamId);
    ok(`已创建项目 ${project.name}`);
} else {
    ok(`项目已存在（id=${project.id}）`);
    // 已存在的项目只能"对齐"，不能在 API 里补建 Git 关联（PATCH 不支持 gitRepository）
    const link = project.link || {};
    const linkedOk = (link.org || '').toLowerCase() === gh.login.toLowerCase() && link.repo === GITHUB_REPO && link.type === 'github';
    if (!linkedOk) {
        fail(`项目已存在但没有关联到 ${gh.login}/${GITHUB_REPO}（当前 link=${JSON.stringify(link.org ? link.org + '/' + link.repo : '无')}）。`
            + '请到 Vercel 控制台 Project Settings → Git 手动关联，或删除该项目让脚本重建');
        process.exit(1);
    }
    // 对齐访问控制与环境变量（upsert 不会动别的变量）
    warn('将复用它：改写它的 5 个环境变量（ACCESS_KEY / GITHUB_TOKEN / HUAWEICLOUD_AK / HUAWEICLOUD_SK / DEPLOY_REPO，其他变量不动）并重设访问控制');
    await vPatchProject(VERCEL_TOKEN, teamId, VERCEL_PROJECT, {ssoProtection: sso});
    for (const item of envVars) {
        await vUpsertEnv(VERCEL_TOKEN, teamId, project.id, item);
    }
    ok('访问控制与环境变量已对齐（环境变量改动需要新部署才生效，下面会触发）');
}

// Vercel 能否看到这个仓库：正向命中即为有效证据（说明 GitHub App 已覆盖它）；
// 空结果是索引/授权延迟，不能当"没装 App"的结论——所以这里只提示，不阻断。
// 最终裁决交给下面的真实构建：Vercel 拉不到仓库会在构建阶段明确失败
try {
    const namespaces = await vGetGitNamespaces(VERCEL_TOKEN);
    const ns = namespaces.find(item => String(item.slug || item.name || '').toLowerCase() === gh.login.toLowerCase());
    if (!ns) {
        warn('Vercel 未返回你的 GitHub 命名空间——如果这里是首次部署且从没装过 Vercel GitHub App，'
            + '浏览器打开 https://github.com/apps/vercel/installations/new 安装（Repository access 选 All repositories）。'
            + '也可能是查询延迟，不阻断，继续部署由构建结果验证');
    } else {
        const probe = await vSearchGitRepository(VERCEL_TOKEN, ns, gh.login, GITHUB_REPO, teamId);
        if (probe.found) {
            ok(`Vercel 已能访问仓库 ${gh.login}/${GITHUB_REPO}（GitHub App 授权正常）`);
        } else {
            warn(`Vercel 暂未列出仓库 ${gh.login}/${GITHUB_REPO}。若构建阶段报仓库拉取失败，'
                + '打开 https://github.com/settings/installations → Vercel → Configure，确认 Repository access 覆盖该仓库。'
                + '也可能是索引延迟，不阻断，继续部署`);
        }
    }
} catch (error) {
    warn(`仓库访问预检查询失败（${error.message.split('\n')[0]}）。不阻断，由构建结果验证`);
}

const productionBranch = (project.link || {}).productionBranch;
if (productionBranch && productionBranch !== BRANCH) {
    warn(`Vercel 生产分支是 ${productionBranch}，不是 ${BRANCH}！这会导致更新静默失效。`
        + '请在 Vercel 控制台 Project Settings → Git → Production Branch 改成 master');
}

// ---------- 5. 部署：优先等 push 触发的自动构建，等不到才显式触发 ----------
// Vercel 的 git 关联对每次 push 自动构建；deploy.mjs 再显式触发会造成同一 commit
// 构建两次。所以先按 commit 短轮询找 webhook 的那次部署，找到就只等它；找不到
// （首次部署时 push 早于 git 关联建立、push 无新提交、自动构建被关闭）再显式触发

step('部署（优先等 push 触发的自动构建）');
const WEBHOOK_WAIT_MS = 60 * 1000;
let deployment = null;
if (pushCreatedNewRef) {
    const waitStart = Date.now();
    while (Date.now() - waitStart < WEBHOOK_WAIT_MS) {
        const list = await vListDeployments(VERCEL_TOKEN, teamId, project.id, 10);
        // 列表按创建时间倒序，find 即最新一次；只认本次 push 之后创建且 commit 对得上的
        deployment = list.find(d =>
            (d.meta || {}).githubCommitSha === sourceRef
            && d.createdAt >= pushStartedAt - 2 * 60 * 1000);
        if (deployment) break;
        await new Promise(resolve => setTimeout(resolve, 10 * 1000));
    }
}

if (deployment) {
    ok(`push 触发的自动构建已找到：${deployment.url || deployment.id}${deployment.readyState === 'READY' ? '（已完成）' : ''}`);
} else {
    warn('没等到 push 触发的自动构建（首次部署 / push 无新提交 / 自动构建被关），显式触发一次');
    deployment = await vDeployFromGit(VERCEL_TOKEN, teamId, {
        project: VERCEL_PROJECT,
        githubOrg: gh.login,
        githubRepo: GITHUB_REPO,
        ref: BRANCH
    });
    ok(`部署已排队：${deployment.url || deployment.id}`);
}

step('等待部署完成（通常 2-5 分钟）');
let lastState = '';
let ready;
try {
    ready = await vWaitDeployment(VERCEL_TOKEN, teamId, deployment.id, {
        onTick: (state) => {
            if (state !== lastState) {
                console.log(`  状态：${state}`);
                lastState = state;
            }
        }
    });
} catch (error) {
    fail(error.message
        + '\n排查顺序：\n'
        + '  ① Vercel 控制台打开这次部署看构建日志，按日志里的具体报错处理\n'
        + '  ② 构建日志是仓库拉取失败（repository not found / fatal...）≈ Vercel GitHub App 未安装或没覆盖这个仓库：\n'
        + '     浏览器打开 https://github.com/settings/installations → Vercel → Configure，确认 Repository access 覆盖了部署仓库，处理完重跑同一命令');
    process.exit(1);
}
const siteUrl = (ready.alias && ready.alias[0]) || ready.url;
ok(`部署成功：${ready.url}`);
if (ready.alias && ready.alias.length) ok(`访问地址：${ready.alias.slice(0, 3).join(' / ')}`);

// ---------- 6. 中转仓库 ----------

if (!SKIP_TRANSFER) {
    step('确保中转仓库 myDockerHub');
    const transfer = await ghGetRepo(GITHUB_TOKEN, gh.login, 'myDockerHub');
    if (!transfer) {
        // auto_init：先有个初始提交，网站才能往里写工作流文件和 Actions Secrets
        await ghCreateRepo(GITHUB_TOKEN, {name: 'myDockerHub', autoInit: true});
        ok('已创建（私有）。转存工作流与 SWR Secrets 会在网站首次转存时自动写入');
    } else {
        ok('中转仓库已存在');
        if (!transfer.private) {
            warn('中转仓库是公开的！里面虽然不含明文凭据，但仍应改回私有：仓库 Settings → Danger Zone');
        }
    }
}

// ---------- 7. 自动更新工作流（opt-in） ----------

// 部署仓库是公开上游时，写/删工作流都是直接改公开仓库（曾因此把 chore 提交
// 推到公开 master）——绝不自动发生，要用自动更新请换私有仓库部署
if (originIsTarget) {
    step('自动更新');
    warn('部署仓库是公开上游本身，跳过自动更新配置（无论开或关都会直接改公开仓库）。'
        + '要用自动更新：--repo 换一个私有仓库名重新部署');
} else if (autoUpdateEnabled) {
    step('配置自动更新工作流');
    const workflowContent = readFileSync(path.join(repoRoot, AUTO_UPDATE_FILE), 'utf8');
    const result = await ghPutFile(GITHUB_TOKEN, gh.login, GITHUB_REPO, AUTO_UPDATE_FILE, workflowContent, 'chore: 配置自动更新工作流');
    ok(result.updated
        ? '已写入（上游发版后每 6 小时自动同步到本仓库 master 并触发部署；可在仓库 Actions 里禁用）'
        : '已是最新，无需改动');
} else {
    step('自动更新');
    // off 是期望状态：仓库里若还留着上次开启时的工作流，删掉才算真正关闭
    const result = await ghDeleteFile(GITHUB_TOKEN, gh.login, GITHUB_REPO, '.github/workflows/auto-update.yml', 'chore: 关闭自动更新，移除同步工作流');
    ok(result.deleted
        ? '已移除仓库里的自动更新工作流（自动更新已关闭）'
        : '未开启（仓库里也没有自动更新工作流）。以后想开启：重跑 deploy 选开启，或 --auto-update on');
}

// ---------- 8. 收尾 ----------

console.log('\n========== 部署完成 ==========');
console.log(`站点地址：${siteUrl}`);
console.log(`登录密钥：${generatedKey ? '本次新生成，已写入本地 .env.local（值不在终端显示，请打开文件查看）' : '使用你 .env.local 里的 ACCESS_KEY'}`);
if (sso) {
    console.log('访问控制已开启：普通访客要 Vercel 登录才能看到站点。verify.mjs 会生成"自动化绕过"密钥照常自动验证');
}
console.log('下一步：');
console.log(`  1. node scripts/verify.mjs --url ${siteUrl}${GITHUB_REPO === 'pocker' ? '' : ' --repo ' + GITHUB_REPO}`);
console.log('  2. 打开站点 → 输入 ACCESS_KEY 登录 → 首次转存（中转工作流与 Secrets 会自动写入）');
console.log(autoUpdateEnabled
    ? '  3. 自动更新已开启：上游发版后 6 小时内自动同步；运行记录在仓库的 Actions 页'
    : '  3. 以后想更新这个站点：重跑 deploy.mjs 即可（也可用 --auto-update on 开启自动更新）');
