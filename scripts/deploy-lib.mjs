// preflight / deploy / verify 三个脚本共用的小工具库。
// 刻意不引任何依赖：env 解析手写，HTTP 用 fetch（Node 18+ 自带）。
import {readFileSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 解析 .env.local。与 Next dev 的行为一致：已存在的真实环境变量优先，文件只补缺。
export function loadEnv(file = '.env.local') {
    try {
        const text = readFileSync(path.join(repoRoot, file), 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
            if (m) {
                process.env[m[1]] ??= m[2].split(/\s+#/)[0].trim().replace(/^["']|["']$/g, '');
            }
        }
    } catch {
        // 没有 .env.local 就完全依赖真实环境变量
    }
}

// 极简参数解析：--key value / --flag。布尔开关写 --flag 即可。
export function parseArgs(argv) {
    const args = {_: []};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                args[key] = true;
            } else {
                args[key] = next;
                i++;
            }
        } else {
            args._.push(a);
        }
    }
    return args;
}

export const log = (msg) => console.log(msg);
export const ok = (msg) => console.log(`  ✓ ${msg}`);
export const warn = (msg) => console.log(`  ! ${msg}`);
export const fail = (msg) => {
    console.error(`  ✗ ${msg}`);
    process.exitCode = 1;
};

export const mask = (value) => (value ? `${String(value).slice(0, 4)}****` : '(空)');

// .env 行解析：与 loadEnv 保持一致（行首允许 BOM/空格/export；值去掉尾部注释和成对引号）
const envLinePattern = (key) => new RegExp(`^(\\ufeff?[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=)(.*)$`, 'm');
const parseEnvValue = (raw) => (raw || '').split(/\s+#/)[0].trim().replace(/^["']|["']$/g, '');
const envFile = (file) => (path.isAbsolute(file) ? file : path.join(repoRoot, file));

// 读 .env.local 里某个键的当前值（行不存在或值为空都返回 undefined）。
// 用途：落盘后回读校验，确保"脚本里的值"和"文件里的值"是同一个
export function readEnvLocalValue(key, file = '.env.local') {
    let text = '';
    try {
        text = readFileSync(envFile(file), 'utf8');
    } catch {
        return undefined;
    }
    const m = text.match(envLinePattern(key));
    return m ? (parseEnvValue(m[2]) || undefined) : undefined;
}

// 把键补进 .env.local。两种"缺"都算缺：整行不存在，或存在但值为空——
// preflight --init-env 生成的正是 `KEY=` 这种占位行，只判"行存在"会把它误当成"已配置"
// （历史 bug：生成的 ACCESS_KEY 因此既没落盘也没打印，Vercel 上留了个谁也不知道的值）。
// 已有非空值一律不动：尊重用户填的值。返回 true 表示文件被改写
export function ensureEnvLocal(key, value, file = '.env.local') {
    const filePath = envFile(file);
    let text = '';
    try {
        text = readFileSync(filePath, 'utf8');
    } catch {
        text = '';
    }
    const linePattern = envLinePattern(key);
    const existing = text.match(linePattern);
    if (existing) {
        if (parseEnvValue(existing[2])) return false;
        // 就地把空的占位行填上，保留注释与原有顺序（替换函数写法，避免值里的 $ 被当成替换模式）
        writeFileSync(filePath, text.replace(linePattern, (_all, head) => `${head}${value}`), 'utf8');
        return true;
    }
    if (text && !text.endsWith('\n')) text += '\n';
    text += `${key}=${value}\n`;
    writeFileSync(filePath, text, 'utf8');
    return true;
}

// 机器管理的键（DEPLOY_REPO）：无条件写成本次部署的真实值。
// 与 ensureEnvLocal 的分工：那个尊重用户已填的值，只补空；这个用"脚本刚刚确定的事实"覆盖旧值——
// 上一套部署留下的 DEPLOY_REPO 会让站点的自动更新开关去改错的仓库。返回 true 表示文件被改写
export function setEnvLocal(key, value, file = '.env.local') {
    const filePath = envFile(file);
    let text = '';
    try {
        text = readFileSync(filePath, 'utf8');
    } catch {
        text = '';
    }
    const linePattern = envLinePattern(key);
    const existing = text.match(linePattern);
    if (existing) {
        if (parseEnvValue(existing[2]) === value) return false;
        writeFileSync(filePath, text.replace(linePattern, (_all, head) => `${head}${value}`), 'utf8');
        return true;
    }
    if (text && !text.endsWith('\n')) text += '\n';
    writeFileSync(filePath, `${text}${key}=${value}\n`, 'utf8');
    return true;
}

// 站点登录密钥的取用规则。不变量：返回的 accessKey 一定"本地和 Vercel 都知道"。
//   环境变量有值 → 用它；文件里有值（环境变量被显式置空的情况）→ 用文件里的；
//   dry-run → 不生成不落盘；其余情况生成强随机值，并回读确认真的写进了 .env.local。
// 回读校验不是多余的：密钥不打印到终端，一旦本地没留下它，Vercel 上就是个谁也不知道的值
// （站点等于被锁死）。宁可这里直接失败，也不要做出那样一个部署
export function resolveAccessKey({dryRun = false, secret} = {}) {
    if (process.env.ACCESS_KEY) return {accessKey: process.env.ACCESS_KEY, generated: false};
    const onDisk = readEnvLocalValue('ACCESS_KEY');
    if (onDisk) return {accessKey: onDisk, generated: false};
    if (dryRun) return {accessKey: '', generated: false};

    const accessKey = secret || randomBytes(32).toString('hex');
    ensureEnvLocal('ACCESS_KEY', accessKey);
    if (readEnvLocalValue('ACCESS_KEY') !== accessKey) {
        throw new Error('生成的 ACCESS_KEY 没能写进 .env.local。密钥不打印到终端，'
            + '为避免在 Vercel 上留下一个谁也不知道的值，这里直接停止。\n'
            + '  处理：打开 .env.local，删掉 ACCESS_KEY 那一行（或把值清空）后重跑本脚本；\n'
            + '  顺带确认该文件不是只读、路径可写');
    }
    return {accessKey, generated: true};
}

// ---------- GitHub ----------

const ghHeaders = (token) => ({
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github.v3+json',
    'X-GitHub-Api-Version': '2022-11-28'
});

export async function ghGetUser(token) {
    const res = await apiFetch('https://api.github.com/user', {headers: ghHeaders(token)});
    if (!res.ok) {
        throw new Error(`GET /user 失败（HTTP ${res.status}）${res.status === 401 ? '：token 无效或已过期' : ''}`);
    }
    const data = await res.json();
    // classic token 会回 x-oauth-scopes；fine-grained token 不回（为空不代表没权限，只能靠实际操作验证）
    const scopes = res.headers.get('x-oauth-scopes') || '';
    return {login: data.login, scopes: scopes.split(',').map(s => s.trim()).filter(Boolean)};
}

export async function ghGetRepo(token, owner, repo) {
    const res = await apiFetch(`https://api.github.com/repos/${owner}/${repo}`, {headers: ghHeaders(token)});
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET /repos/${owner}/${repo} 失败（HTTP ${res.status}）`);
    return res.json();
}

export async function ghCreateRepo(token, {name, autoInit}) {
    const res = await apiFetch('https://api.github.com/user/repos', {
        method: 'POST',
        headers: {...ghHeaders(token), 'Content-Type': 'application/json'},
        body: JSON.stringify({
            name,
            private: true,
            auto_init: autoInit,
            description: 'Pocker 部署仓库 - 由 scripts/deploy.mjs 创建'
        })
    });
    if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const hint = res.status === 403
            ? '：token 缺 repo 权限（创建令牌时必须勾选 repo）'
            : (body.message ? `：${body.message}` : '');
        throw new Error(`创建仓库 ${name} 失败（HTTP ${res.status}）${hint}`);
    }
    return res.json();
}

export async function ghGetSecrets(token, owner, repo) {
    const res = await apiFetch(`https://api.github.com/repos/${owner}/${repo}/actions/secrets?per_page=100`, {
        headers: ghHeaders(token)
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data.secrets || []).map(s => s.name);
}

export async function ghGetWorkflowFile(token, owner, repo, file) {
    const res = await apiFetch(`https://api.github.com/repos/${owner}/${repo}/contents/${file}`, {headers: ghHeaders(token)});
    if (res.status === 404) return {exists: false};
    if (!res.ok) throw new Error(`读取 ${file} 失败（HTTP ${res.status}）`);
    const data = await res.json();
    return {exists: true, sha: data.sha, content: Buffer.from(data.content, 'base64').toString('utf-8')};
}

// 写仓库文件（幂等）：内容一致就不写；不一致才带旧 sha 整体覆盖（GitHub 要求）。
// 行尾统一后再比较，避免 CRLF/LF 差异反复重写
export async function ghPutFile(token, owner, repo, file, content, message) {
    const existing = await ghGetWorkflowFile(token, owner, repo, file);
    const normalize = (text) => (text || '').replace(/\r\n/g, '\n').trim();
    if (existing.exists && normalize(existing.content) === normalize(content)) {
        return {updated: false};
    }

    const body = {message, content: Buffer.from(content, 'utf8').toString('base64')};
    if (existing.exists) body.sha = existing.sha;

    const res = await apiFetch(`https://api.github.com/repos/${owner}/${repo}/contents/${file}`, {
        method: 'PUT',
        headers: {...ghHeaders(token), 'Content-Type': 'application/json'},
        body: JSON.stringify(body)
    });
    if (!res.ok) {
        const hint = res.status === 403 ? '：token 缺 workflow 或 repo 权限'
            : (res.status === 404 ? '：仓库不存在' : '');
        throw new Error(`写入 ${file} 失败（HTTP ${res.status}）${hint}`);
    }
    return {updated: true};
}

// 删除仓库文件（幂等）：不存在就直接返回成功
export async function ghDeleteFile(token, owner, repo, file, message) {
    const existing = await ghGetWorkflowFile(token, owner, repo, file);
    if (!existing.exists) return {deleted: false};

    const res = await apiFetch(`https://api.github.com/repos/${owner}/${repo}/contents/${file}`, {
        method: 'DELETE',
        headers: {...ghHeaders(token), 'Content-Type': 'application/json'},
        body: JSON.stringify({message, sha: existing.sha})
    });
    if (!res.ok) {
        throw new Error(`删除 ${file} 失败（HTTP ${res.status}）`);
    }
    return {deleted: true};
}

// ---------- 网络与代理 ----------
//
// 实测结论（记录下来，这是部署脚本的既定策略）：
// 1. 直连优先：能直连就不走代理（有些人的代理没开，走了反而失败）
// 2. 直连失败且配了代理，才走代理
// 3. 代理地址因人而异（Clash 常见 http://127.0.0.1:7890，V2Ray 常见 10809 端口），
//    脚本绝不写死：用户通过 --proxy <url> 或标准环境变量（HTTPS_PROXY 等）提供。
//    AI 的正确做法是问用户"你本机有代理吗？地址多少"，再把地址传给脚本
// 4. 另一个实测现象：直连和代理从不同出口访问 Vercel API，个别 GET（如 git-namespaces）
//    可能拿到不同新鲜度的数据（边缘缓存），所以探测类接口都带重试、空结果不作数
// 5. Node 的 fetch 不认系统代理环境变量；且它与 npm undici 的 dispatcher 对象不互通
//    （版本不同会报 UND_ERR_INVALID_ARG），走代理时必须用 undici 自己的 fetch

let proxyOverride = '';

// 脚本入口用 --proxy 参数调这个，优先级最高
export const setProxy = (url) => { proxyOverride = url || ''; };

const proxyUrl = () => proxyOverride
    || process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy;

export async function apiFetch(url, init) {
    try {
        return await fetch(url, init);
    } catch (error) {
        const proxy = proxyUrl();
        if (!proxy) {
            throw new Error('网络错误：直连失败，且没有配置代理。'
                + '如果你本机有代理（Clash/V2Ray 等），把地址告诉 AI 或加 --proxy <代理地址> 重跑；'
                + '原始错误：' + (error.cause ? (error.cause.code || error.cause.message) : error.message));
        }
        try {
            const {fetch: undiciFetch, ProxyAgent} = await import('undici');
            return await undiciFetch(url, {...init, dispatcher: new ProxyAgent(proxy)});
        } catch (proxyError) {
            throw new Error('网络错误：直连与代理（' + proxy + '）都失败。'
                + '确认代理可用后重试；原始错误：'
                + (proxyError.cause ? (proxyError.cause.code || proxyError.cause.message) : proxyError.message));
        }
    }
}

// ---------- Vercel ----------

const vHeaders = (token) => ({
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json'
});

const vTeam = (teamId) => (teamId ? `teamId=${encodeURIComponent(teamId)}` : '');

export async function vGetUser(token) {
    const res = await apiFetch('https://api.vercel.com/v2/user', {headers: vHeaders(token)});
    if (!res.ok) {
        throw new Error(`GET /v2/user 失败（HTTP ${res.status}）${res.status === 403 ? '：token 无效或已过期' : ''}`);
    }
    const data = await res.json();
    return data.user || {};
}

export async function vListTeams(token) {
    const res = await apiFetch('https://api.vercel.com/v2/teams?limit=100', {headers: vHeaders(token)});
    if (!res.ok) throw new Error(`GET /v2/teams 失败（HTTP ${res.status}）`);
    const data = await res.json();
    return data.teams || [];
}

// 团队解析：显式给了 VERCEL_TEAM_ID 就用它；否则账号下恰好只有一个团队时自动用那个。
// 现在 Vercel 把个人账号也迁成了团队（"xxx's Projects"），项目基本都挂在团队下，
// 不自动解析的话，手动抄 Team ID 这一步会卡住大部分新人
export async function vResolveTeam(token, teamId) {
    if (teamId) return {teamId};
    const teams = await vListTeams(token);
    if (teams.length === 0) return {teamId: undefined};
    if (teams.length === 1) {
        return {teamId: teams[0].id, teamName: teams[0].name || teams[0].slug, autoDetected: true};
    }
    throw new Error(`这个 token 能看到 ${teams.length} 个团队，不确定部署到哪个。`
        + '请在 .env.local 写 VERCEL_TEAM_ID（团队 Settings → General → Team ID）');
}

// 列出账号上已连接的 git 命名空间（仅作预检提示，不代表某个仓库已获授权）。
// 注意：这个接口不接受 teamId/slug 参数（传了会 400），别画蛇添足。
// Vercel 文档响应是顶层数组；兼容包装对象以防旧响应格式。
export async function vGetGitNamespaces(token, attempts = 3) {
    for (let i = 0; i < attempts; i++) {
        const res = await apiFetch('https://api.vercel.com/v1/integrations/git-namespaces?provider=github', {
            headers: vHeaders(token)
        });
        if (!res.ok) {
            throw new Error(`GET /v1/integrations/git-namespaces 失败（HTTP ${res.status}）`);
        }
        const data = await res.json();
        // Vercel 文档示例为顶层数组；兼容旧响应包装 {items: []}，否则会把已连接误判为空
        const items = Array.isArray(data) ? data : (data.items || []);
        if (items.length || i === attempts - 1) return items;
        await new Promise(resolve => setTimeout(resolve, 3000));
    }
    return [];
}

// 查询 Vercel 当前能否看到某个 GitHub 仓库。正向命中是有效证据；空结果可能是索引/缓存延迟，调用方不得据此阻断部署
export async function vSearchGitRepository(token, namespace, owner, repository, teamId) {
    if (!namespace || !namespace.id) return {found: false, reason: 'namespace_not_found', repos: []};
    const params = new URLSearchParams({
        provider: 'github',
        namespaceId: String(namespace.id),
        query: repository
    });
    if (namespace.installationId) params.set('installationId', String(namespace.installationId));
    if (teamId) params.set('teamId', teamId);

    const res = await apiFetch(`https://api.vercel.com/v1/integrations/search-repo?${params}`, {
        headers: vHeaders(token)
    });
    if (!res.ok) throw new Error(`GET /v1/integrations/search-repo 失败（HTTP ${res.status}）`);
    const data = await res.json();
    const repos = Array.isArray(data) ? data : (data.repos || []);
    const expected = `${owner}/${repository}`.toLowerCase();
    const found = repos.some(repo => {
        const slug = String(repo.slug || '').toLowerCase().replace(/\.git$/, '');
        const namespaceName = String(repo.namespace || '').toLowerCase();
        const repoOwner = String(repo.owner || '').toLowerCase();
        const repoName = String(repo.name || '').toLowerCase();
        return slug === expected
            || `${namespaceName}/${repoName}` === expected
            || `${repoOwner}/${repoName}` === expected;
    });
    return {found, repos};
}

export async function vGetProject(token, name, teamId) {
    const res = await apiFetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(name)}?${vTeam(teamId)}`, {
        headers: vHeaders(token)
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET /v9/projects/${name} 失败（HTTP ${res.status}）`);
    return res.json();
}

// sso 参数取值：'none' = 关闭认证墙；其余必须落在 Vercel 的枚举里
export const SSO_DEPLOYMENT_TYPES = [
    'all',
    'preview',
    'prod_deployment_urls_and_all_previews',
    'all_except_custom_domains'
];

export function normalizeSso(value) {
    if (value === undefined || value === null || value === 'none') return null;
    if (SSO_DEPLOYMENT_TYPES.includes(value)) return {deploymentType: value};
    throw new Error(`--sso 取值不合法：${value}。可用：none / ${SSO_DEPLOYMENT_TYPES.join(' / ')}`);
}

export async function vCreateProject(token, teamId, {name, githubOrg, githubRepo, sso, envVars}) {
    const res = await apiFetch(`https://api.vercel.com/v11/projects?${vTeam(teamId)}`, {
        method: 'POST',
        headers: vHeaders(token),
        body: JSON.stringify({
            name,
            framework: 'nextjs',
            gitRepository: {type: 'github', repo: `${githubOrg}/${githubRepo}`},
            ssoProtection: sso,
            environmentVariables: envVars.map(item => ({
                key: item.key,
                value: item.value,
                type: 'encrypted',
                target: ['production', 'preview', 'development']
            }))
        })
    });
    if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const code = body.error ? `（code=${body.error.code}）` : '';
        throw new Error(`创建 Vercel 项目 ${name} 失败（HTTP ${res.status}）${code} ${body.message || ''}`.trim());
    }
    return res.json();
}

export async function vPatchProject(token, teamId, name, body) {
    const res = await apiFetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(name)}?${vTeam(teamId)}`, {
        method: 'PATCH',
        headers: vHeaders(token),
        body: JSON.stringify(body)
    });
    if (!res.ok) {
        throw new Error(`PATCH /v9/projects/${name} 失败（HTTP ${res.status}）`);
    }
    return res.json();
}

export async function vUpsertEnv(token, teamId, projectId, {key, value}) {
    const res = await apiFetch(`https://api.vercel.com/v10/projects/${projectId}/env?upsert=true&${vTeam(teamId)}`, {
        method: 'POST',
        headers: vHeaders(token),
        body: JSON.stringify({
            key,
            value,
            type: 'encrypted',
            target: ['production', 'preview', 'development']
        })
    });
    if (!res.ok) {
        throw new Error(`写入环境变量 ${key} 失败（HTTP ${res.status}）`);
    }
}

export async function vListEnv(token, teamId, projectId) {
    const res = await apiFetch(`https://api.vercel.com/v9/projects/${projectId}/env?${vTeam(teamId)}`, {
        headers: vHeaders(token)
    });
    if (!res.ok) throw new Error(`读取项目环境变量失败（HTTP ${res.status}）`);
    const data = await res.json();
    return (data.envs || []).map(e => e.key);
}

// 用已连接的 git 仓库触发一次生产部署
export async function vDeployFromGit(token, teamId, {project, githubOrg, githubRepo, ref}) {
    const res = await apiFetch(`https://api.vercel.com/v13/deployments?${vTeam(teamId)}`, {
        method: 'POST',
        headers: vHeaders(token),
        body: JSON.stringify({
            name: project,
            target: 'production',
            gitSource: {type: 'github', org: githubOrg, repo: githubRepo, ref}
        })
    });
    if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const code = body.error ? `（code=${body.error.code}）` : '';
        throw new Error(`触发部署失败（HTTP ${res.status}）${code} ${body.message || ''}`.trim());
    }
    return res.json();
}

export async function vGetDeployment(token, teamId, id) {
    const res = await apiFetch(`https://api.vercel.com/v13/deployments/${id}?${vTeam(teamId)}`, {
        headers: vHeaders(token)
    });
    if (!res.ok) throw new Error(`GET /v13/deployments/${id} 失败（HTTP ${res.status}）`);
    return res.json();
}

export async function vListDeployments(token, teamId, project, limit = 10) {
    const query = new URLSearchParams({projectId: project, limit: String(limit), target: 'production'});
    const res = await apiFetch(`https://api.vercel.com/v6/deployments?${query.toString()}&${vTeam(teamId)}`, {
        headers: vHeaders(token)
    });
    if (!res.ok) throw new Error(`GET /v6/deployments 失败（HTTP ${res.status}）`);
    const data = await res.json();
    return data.deployments || [];
}

// 登录墙（Vercel Authentication）的"自动化绕过"：项目所有者用 API token 生成一个
// 一次性密钥，请求带 x-vercel-protection-bypass 头即可过墙（Vercel 给 CI/E2E 用的官方机制）。
// 项目已有 bypass 就复用（secret 是 protectionBypass 映射的 key），没有才生成新的
export async function vEnsureProtectionBypass(token, teamId, projectIdOrName) {
    const project = await vGetProject(token, projectIdOrName, teamId);
    const existing = Object.keys((project && project.protectionBypass) || {});
    if (existing.length) return existing[0];

    const res = await apiFetch(`https://api.vercel.com/v1/projects/${encodeURIComponent(projectIdOrName)}/protection-bypass?${vTeam(teamId)}`, {
        method: 'PATCH',
        headers: vHeaders(token),
        body: JSON.stringify({generate: {}})
    });
    if (!res.ok) {
        throw new Error(`生成自动化绕过密钥失败（HTTP ${res.status}）`);
    }
    const data = await res.json();
    const secret = Object.keys(data.protectionBypass || {})[0];
    if (!secret) throw new Error('生成自动化绕过密钥失败：响应里没有 secret');
    return secret;
}

// 等一次部署走到终态。Vercel 构建一个 Next.js 项目通常 2-5 分钟，给 20 分钟上限
export async function vWaitDeployment(token, teamId, id, {timeoutMs = 20 * 60 * 1000, onTick} = {}) {
    const startedAt = Date.now();
    for (;;) {
        const d = await vGetDeployment(token, teamId, id);
        const state = d.readyState;
        if (onTick) onTick(state, Math.round((Date.now() - startedAt) / 1000));
        if (state === 'READY') return d;
        if (state === 'ERROR' || state === 'CANCELED') {
            throw new Error(`部署没有成功：readyState=${state}${d.errorMessage ? `，原因：${d.errorMessage}` : ''}。可在 Vercel 控制台看构建日志`);
        }
        if (Date.now() - startedAt > timeoutMs) {
            throw new Error(`等待部署超时（${Math.round(timeoutMs / 60000)} 分钟），当前状态 ${state}。可稍后用 verify.mjs 再查`);
        }
        await new Promise(resolve => setTimeout(resolve, 10000));
    }
}

// ---------- 华为云 ----------

// 轻量校验 AK/SK：能列出账号已启用的区域项目就算通过（与站点 regions 探测同源）。
// 用项目已有的 SDK（CommonJS），通过 createRequire 引入。
export async function huaweiCheck({ak, sk}) {
    const {createRequire} = await import('node:module');
    const require = createRequire(import.meta.url);
    let core, iam;
    try {
        core = require('@huaweicloud/huaweicloud-sdk-core');
        iam = require('@huaweicloud/huaweicloud-sdk-iam/v3/IamClient');
    } catch {
        throw new Error('找不到华为云 SDK —— 依赖还没装？先在项目根目录装依赖（pnpm install，没有 pnpm 就 npm install）');
    }

    const client = iam.IamClient.newBuilder()
        .withCredential(new core.GlobalCredentials().withAk(ak).withSk(sk))
        .withEndpoint('https://iam.myhuaweicloud.com')
        .build();

    const result = await client.keystoneListProjects({perPage: 5000});
    const projects = (result && result.projects) || [];
    // 与 src/utils/swr.js 的 REGION_NAME_PATTERN 保持一致：过滤 OBS 等非区域项目
    const regionPattern = /^[a-z]{2,}-[a-z0-9-]+-\d+$/;
    const regions = projects.filter(p => p && p.name && regionPattern.test(p.name)).map(p => p.name);
    return {projectCount: projects.length, regions};
}
