import {APP_CONFIG} from "@/config/version";
import {getSwrUsername, getSwrPassword} from "@/utils/swrCredentials";

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
// 系统默认中转仓库名
const TRANSFER_REPO_NAME = 'myDockerHub';
// SWR 登录凭据存在中转仓库的 Actions Secrets 里（由 ensureTransferSecrets 自动写入），
// 不写进工作流文件：github 会把 uses 步骤的 with 块明文打印进构建日志。
const SWR_USERNAME_SECRET = 'SWR_USERNAME';
const SWR_PASSWORD_SECRET = 'SWR_PASSWORD';

// 写仓库 Secrets 必须用仓库公钥做密封盒加密。Node 自带 crypto 没有 XSalsa20，
// 用 libsodium 官方实现（WASM 以 base64 内联在 JS 里，不涉及单独加载 .wasm）
let sodiumPromise = null;
const getSodium = () => {
    if (!sodiumPromise) {
        const sodium = require('libsodium-wrappers');
        sodiumPromise = sodium.ready.then(() => sodium);
    }
    return sodiumPromise;
};

// 获取当前github用户信息
// 一次转存会走到这里 3 次（写 Secrets、写工作流、触发各一次），每次都是一个 /user 请求，
// 而进程生命周期内 token 不会变，所以把登录名缓存在进程里。只在成功时缓存，
// 失败就把缓存清空，避免一次网络抖动把这个实例永久钉死。
let usernamePromise = null;
const getUsername = async () => {
    if (!GITHUB_TOKEN) {
        throw new Error('GitHub Token未设置,请在环境变量中配置GITHUB_TOKEN');
    }

    if (!usernamePromise) {
        usernamePromise = (async () => {
            const response = await fetch('https://api.github.com/user', {
                headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'Accept': 'application/vnd.github.v3+json'
                }
            });

            if (!response.ok) {
                throw new Error('获取用户信息失败');
            }

            const data = await response.json();
            return data.login;
        })();

        usernamePromise.catch(() => {
            usernamePromise = null;
        });
    }

    return usernamePromise;
};

export const checkGithubRepo = async (repoName = TRANSFER_REPO_NAME) => {
    try {
        // 先获取用户名
        const username = await getUsername();

        const response = await fetch(`https://api.github.com/repos/${username}/${repoName}`, {
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        });

        if (response.status === 404) {
            return {exists: false};
        }

        if (response.ok) {
            const data = await response.json();
            return {exists: true, data};
        }

        throw new Error('获取仓库信息失败');
    } catch (error) {
        throw error;
    }
};

export const createGithubRepo = async () => {
    try {
        const response = await fetch('https://api.github.com/user/repos', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                name: TRANSFER_REPO_NAME,
                private: true,
                auto_init: true,
                description: '我的Docker Hub镜像私服中转仓库 - by pocker'
            })
        });

        if (!response.ok) {
            throw new Error('创建仓库失败');
        }

        return await response.json();
    } catch (error) {
        throw error;
    }
};

// 系统默认中转工作流
const TRANSFER_WORKFLOW_FILE = '.github/workflows/docker-publish.yml';

export const checkWorkflowFile = async (workflowFile = TRANSFER_WORKFLOW_FILE, repo = TRANSFER_REPO_NAME) => {
    try {
        const username = await getUsername();
        const response = await fetch(`https://api.github.com/repos/${username}/${repo}/contents/${workflowFile}`, {
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        });

        if (response.status === 404) {
            return {exists: false};
        }

        if (response.ok) {
            const data = await response.json();
            // 解码 base64 内容
            const content = Buffer.from(data.content, 'base64').toString('utf-8');
            return {exists: true, content, sha: data.sha};
        }

        throw new Error('获取工作流文件失败');
    } catch (error) {
        throw error;
    }
};

// 中转工作流模板。
//
// 为什么不用 docker pull/tag/push：
//   docker pull 只会拉取 runner 所在的 linux/amd64 变体，push 上去的也就只有 amd64，
//   原镜像的 arm64 等变体被静默丢弃（在 arm 服务器上拉取会报 no matching manifest）。
// 为什么首选 --format v2s2：
//   Docker Hub 现在多数镜像返回 OCI image index，SWR 会以
//   "Invalid image, fail to parse manifest.json" 拒绝，需要改写成 Docker schema2 清单列表。
//
// 三级降级，避免某一个环节不被接受时整个中转失败：
//   1. skopeo --all               —— 多架构 + 保留源格式（正常路径）
//   2. skopeo --all --format v2s2 —— 多架构 + 改写成 Docker 清单列表（目标仓库不收 OCI 时的兜底）
//   3. docker pull/tag/push       —— 兜底，只能转存当前平台，日志里会给出 warning
//
// 顺序不能反。实测（cn-north-4，转存 docker.io/library/nginx:1.30.8-alpine3.24-perl）：
//   - SWR 接受 OCI image index，第 1 级复制完清单列表后，SWR 侧能读到
//     386/amd64/arm/arm64/ppc64le/riscv64/s390x 共 8 个架构；
//   - 把 --format v2s2 放前面会直接失败："Unknown media type during manifest conversion:
//     application/vnd.in-toto+json" —— 官方镜像的清单里带 in-toto 构建证明清单，转不成 v2s2，
//     于是每次转存都白跑一遍才落到第 1 级。
//
// 模板内容与"某一次转存"无关：源镜像/目标镜像由触发时的 client_payload 传入。
// 所以这个文件只在区域或凭据变化时才需要重写（见 ensureTransferWorkflow），
// 并发转存不会互相覆盖，也不会为每次转存留一条 commit。
// 说明：SWR 登录凭据不在这里写死，走中转仓库的 Actions Secrets（见 ensureTransferSecrets），
// 否则 github 会把 with 块里的用户名/密码明文打进构建日志。
const buildTransferWorkflow = ({registry}) => `
name: Docker Image CI

# 运行标题里带上本次转存的镜像：既让《构建日志》列表直接可读，
# 也是把某一次转存和某个 run 精确对应起来的依据（API 的 display_title 即 run-name）。
run-name: "转存 \${{ github.event.client_payload.source || inputs.source }} → \${{ github.event.client_payload.target || inputs.target }}"

on:
  repository_dispatch:
    types:
      - startTransfer
  workflow_dispatch:
    inputs:
      source:
        description: 源镜像地址
        required: true
      target:
        description: "目标镜像地址，形如 swr.<区域>.myhuaweicloud.com/<组织>/<仓库>:<标签>"
        required: true
      source_digest:
        description: 源镜像 digest（可选；提供后按摘要拉取，防止 tag 漂移）
        required: false

jobs:
  docker:
    runs-on: ubuntu-latest
    # 多架构镜像的推送量是单架构的数倍，给足时间，同时避免卡死时一直挂着
    timeout-minutes: 120
    env:
      SOURCE_IMAGE: \${{ github.event.client_payload.source || inputs.source }}
      TARGET_IMAGE: \${{ github.event.client_payload.target || inputs.target }}
      SOURCE_DIGEST: \${{ github.event.client_payload.source_digest || inputs.source_digest || '' }}
    steps:
      - name: Check image addresses
        run: |
          set -euo pipefail
          if [ -z "\${SOURCE_IMAGE}" ] || [ -z "\${TARGET_IMAGE}" ]; then
            echo "::error::没有拿到源镜像或目标镜像地址（client_payload 为空？）"
            exit 1
          fi
          # digest 固定：优先按摘要拉取——源 tag 在"校验"与"拉取"之间漂移也不影响转存内容
          if [ -n "\${SOURCE_DIGEST}" ]; then
            case "\${SOURCE_IMAGE}" in
              *@*) SRC_REF="\${SOURCE_IMAGE}" ;;                              # 地址本身已带 digest
              *)   SRC_REF="\${SOURCE_IMAGE%:*}@\${SOURCE_DIGEST}" ;;         # 去掉 tag，换成摘要
            esac
            echo "源镜像已按 digest 固定：\${SRC_REF}"
          else
            SRC_REF="\${SOURCE_IMAGE}"
            echo "未提供 digest，按 tag 拉取：\${SRC_REF}"
          fi
          echo "SRC_REF=\${SRC_REF}" >> "\${GITHUB_ENV}"
          echo "目标镜像: \${TARGET_IMAGE}"

      - name: Login to HuaWei SWR
        uses: docker/login-action@v3
        with:
          registry: ${registry}
          username: \${{ secrets.${SWR_USERNAME_SECRET} }}
          password: \${{ secrets.${SWR_PASSWORD_SECRET} }}

      - name: Copy image (all platforms)
        id: copy_all
        continue-on-error: true
        run: |
          set -euo pipefail
          # ubuntu-latest 自带 skopeo；万一以后镜像里没有了，就地装一个
          if ! command -v skopeo >/dev/null 2>&1; then
            sudo apt-get update -qq
            sudo apt-get install -y -qq skopeo
          fi
          skopeo --version
          # 登录凭据由登录步骤写入 docker 的 config.json，skopeo 复用同一份
          skopeo copy --all \\
            --authfile "\${DOCKER_CONFIG:-$HOME/.docker}/config.json" \\
            "docker://\${SRC_REF}" \\
            "docker://\${TARGET_IMAGE}"

      - name: Copy image (all platforms, docker manifest list)
        id: copy_v2s2
        if: steps.copy_all.outcome == 'failure'
        continue-on-error: true
        run: |
          set -euo pipefail
          echo "::warning::源清单格式未被目标仓库接受，改写为 Docker 清单列表后重试"
          skopeo copy --all --format v2s2 \\
            --authfile "\${DOCKER_CONFIG:-$HOME/.docker}/config.json" \\
            "docker://\${SRC_REF}" \\
            "docker://\${TARGET_IMAGE}"

      - name: Copy image (current platform only)
        id: copy_single
        if: steps.copy_all.outcome == 'failure' && steps.copy_v2s2.outcome == 'failure'
        run: |
          set -euo pipefail
          echo "::warning::多架构转存失败，退化为只转存当前平台，arm64 等其它架构会缺失"
          docker pull "\${SRC_REF}"
          # 用镜像 ID 打标签，避免源地址带 digest 时 docker tag 解析失败
          docker tag "$(docker inspect --format='{{.Id}}' "\${SRC_REF}")" "\${TARGET_IMAGE}"
          docker push "\${TARGET_IMAGE}"

      - name: Show image platforms
        if: steps.copy_all.outcome == 'success' || steps.copy_v2s2.outcome == 'success'
        continue-on-error: true
        run: |
          set -euo pipefail
          echo -n "已转存的架构: "
          skopeo inspect --raw \\
            --authfile "\${DOCKER_CONFIG:-$HOME/.docker}/config.json" \\
            "docker://\${TARGET_IMAGE}" \\
            | tr ',' '\\n' | grep -o '"architecture": *"[^"]*"' | cut -d'"' -f4 | sort -u | tr '\\n' ' '
          echo
          echo "（unknown 是镜像自带的构建证明清单，不是可运行的平台）"
`;

// 写入工作流文件（幂等）：内容一致就不写，避免无意义的 commit；不一致才带 sha 整体覆盖。
// 内容比较时统一行尾，避免因为 CRLF/LF 差异反复重写。
// 写入工作流文件（幂等）：内容一致就不写，避免无意义的 commit；不一致才带 sha 整体覆盖。
// 内容比较时统一行尾，避免因为 CRLF/LF 差异反复重写。
export const writeWorkflowFile = async ({content, message, repo = TRANSFER_REPO_NAME, workflowFile = TRANSFER_WORKFLOW_FILE, attempt = 0}) => {
    const username = await getUsername();
    const existing = await checkWorkflowFile(workflowFile, repo);
    const normalize = (text) => (text || '').replace(/\r\n/g, '\n').trim();

    if (existing.exists && normalize(existing.content) === normalize(content)) {
        return {updated: false};
    }

    const body = {
        message,
        content: Buffer.from(content).toString('base64')
    };

    // 文件已存在时必须带上旧 sha，否则 GitHub 会拒绝
    if (existing.exists) {
        body.sha = existing.sha;
    }

    const response = await fetch(`https://api.github.com/repos/${username}/${repo}/contents/${workflowFile}`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });

    if (!response.ok) {
        // 409 = 读到的 sha 已经过期（有并发的写入），重读一次再试一次
        if (response.status === 409 && attempt < 1) {
            return writeWorkflowFile({content, message, repo, workflowFile, attempt: attempt + 1});
        }
        // 带上状态码，404 通常意味着中转仓库还没创建
        throw new Error(`写入工作流文件失败（HTTP ${response.status}）`);
    }

    return {updated: true, data: await response.json()};
};

// 删除仓库文件（幂等）：不存在就直接返回成功
export const deleteWorkflowFile = async (workflowFile = TRANSFER_WORKFLOW_FILE, repo = TRANSFER_REPO_NAME) => {
    const username = await getUsername();
    const existing = await checkWorkflowFile(workflowFile, repo);
    if (!existing.exists) {
        return {deleted: false};
    }

    const response = await fetch(`https://api.github.com/repos/${username}/${repo}/contents/${workflowFile}`, {
        method: 'DELETE',
        headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({message: 'chore: 移除工作流文件', sha: existing.sha})
    });

    if (!response.ok) {
        throw new Error(`删除 ${workflowFile} 失败（HTTP ${response.status}）`);
    }

    return {deleted: true, data: await response.json()};
};

// 确保中转工作流存在，并且与当前区域一致。
// 模板里既不含某一次转存的镜像地址，也不含凭据，因此只有区域变化时才需要重写。
export const ensureTransferWorkflow = async (region) => {
    const content = buildTransferWorkflow({
        registry: `swr.${region}.myhuaweicloud.com`
    });
    return writeWorkflowFile({content, message: 'chore(transfer): 更新镜像中转工作流'});
};

// 把 SWR 登录凭据写进中转仓库的 Actions Secrets，让工作流用 ${{ secrets.* }} 取，
// 凭据就不会出现在仓库文件、git 历史和构建日志里。
// GitHub 读不回 secret 的值，无法比对是否变化，所以每次转存前都重写一遍（幂等）。
export const ensureTransferSecrets = async (region) => {
    const username = getSwrUsername(region);
    const password = getSwrPassword();

    if (!username || username.endsWith('@') || !password) {
        throw new Error('华为云认证信息未配置，无法写入仓库 Secrets，请检查 HUAWEICLOUD_AK / HUAWEICLOUD_SK');
    }

    const login = await getUsername();
    const keyResponse = await fetch(
        `https://api.github.com/repos/${login}/${TRANSFER_REPO_NAME}/actions/secrets/public-key`,
        {
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        }
    );

    if (!keyResponse.ok) {
        throw new Error(`获取中转仓库公钥失败（HTTP ${keyResponse.status}）`);
    }

    const {key, key_id: keyId} = await keyResponse.json();
    const sodium = await getSodium();

    const putSecret = async (name, value) => {
        const sealed = sodium.crypto_box_seal(Buffer.from(value, 'utf8'), Buffer.from(key, 'base64'));
        const response = await fetch(
            `https://api.github.com/repos/${login}/${TRANSFER_REPO_NAME}/actions/secrets/${name}`,
            {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    encrypted_value: Buffer.from(sealed).toString('base64'),
                    key_id: keyId
                })
            }
        );

        if (!response.ok) {
            // 403 通常是 token 缺 repo 权限；422 一般是加密值不合法
            throw new Error(`写入仓库 Secrets 失败（HTTP ${response.status}）`);
        }
    };

    await putSecret(SWR_USERNAME_SECRET, username);
    await putSecret(SWR_PASSWORD_SECRET, password);

    return {updated: true};
};

// 触发一次转存。源镜像/目标镜像/digest 走 client_payload，不再靠重写工作流文件传递，
// 因此并发触发不会互相覆盖（返回的 dispatchedAt 用于把这次触发和某个 run 对应起来）
export const triggerTransfer = async ({source, target, sourceDigest = ''}) => {
    const username = await getUsername();

    // 先取时间戳再发请求：run 的 created_at 必然不早于它，便于按时间筛出本次触发的 run
    const dispatchedAt = new Date().toISOString();

    const response = await fetch(
        `https://api.github.com/repos/${username}/${TRANSFER_REPO_NAME}/dispatches`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                event_type: 'startTransfer',
                client_payload: {source, target, source_digest: sourceDigest}
            })
        }
    );

    if (!response.ok) {
        throw new Error(`触发工作流失败（HTTP ${response.status}）`);
    }

    return {dispatchedAt, target};
};

// 反查"各仓库各标签是从哪转存来的"：扫中转仓库的 Actions 运行记录，
// run-name 固定为"转存 {源} → {目标}"（见 buildTransferWorkflow 的 run-name），
// 相当于不用落库的来源账本。只覆盖本站转存过的标签；运行记录默认保留 90 天，
// 手动 docker push 的查不到。运行按时间倒序，同一标签保留最近一次的来源。
// 返回 { '命名空间/仓库': { 标签: 源地址 } }
const getTransferSourceIndex = async () => {
    const username = await getUsername();
    const index = {};

    // 每页 100 条、最多翻 3 页：个人版转存频次下足够覆盖最近半年的记录
    for (let page = 1; page <= 3; page++) {
        const response = await fetch(
            `https://api.github.com/repos/${username}/${TRANSFER_REPO_NAME}/actions/runs?event=repository_dispatch&per_page=100&page=${page}`,
            {
                headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'Accept': 'application/vnd.github.v3+json'
                }
            }
        );
        if (!response.ok) {
            throw new Error(`读取转存记录失败（HTTP ${response.status}）`);
        }
        const data = await response.json();
        const runs = data.workflow_runs || [];
        for (const run of runs) {
            const match = /^转存 (.+) → (.+)$/.exec(run.display_title || '');
            if (!match) continue;
            const [, source, target] = match;
            // 目标形如 registry/命名空间/仓库:标签，键取"命名空间/仓库"两段
            const lastSlash = target.lastIndexOf('/');
            const prevSlash = lastSlash > 0 ? target.lastIndexOf('/', lastSlash - 1) : -1;
            const colon = target.lastIndexOf(':');
            if (prevSlash < 0 || colon < lastSlash) continue;
            const repoKey = target.slice(prevSlash + 1, colon);
            const tag = target.slice(colon + 1);
            index[repoKey] = index[repoKey] || {};
            if (!index[repoKey][tag]) index[repoKey][tag] = source;
        }
        if (runs.length < 100 || page * 100 >= (data.total_count || 0)) break;
    }

    return index;
};

export const getRepoTagSources = async (namespace, repository) => {
    const index = await getTransferSourceIndex();
    return index[`${namespace}/${repository}`] || {};
};

// 仓库级来源平台：'docker.io' | 'ghcr.io' | 'mixed'（同一仓库两种来源都转过）
export const getRepoSourcePlatforms = async () => {
    const index = await getTransferSourceIndex();
    const result = {};
    for (const [repoKey, tags] of Object.entries(index)) {
        const platforms = new Set(Object.values(tags).map(source => source.split('/')[0]));
        result[repoKey] = platforms.size > 1 ? 'mixed' : [...platforms][0];
    }
    return result;
};

// 检查某一次转存对应的 run。
// GitHub 的 run 列表不返回 client_payload，但会返回 display_title（即工作流的 run-name），
// 我们把"源 → 目标"写进 run-name，因此可以按目标镜像精确匹配，不会再把上一次的 run 当成本次结果。
const CLOCK_SKEW_MS = 2 * 60 * 1000;
const RECENT_RUNS_LIMIT = 20;

const toRunSummary = (run) => ({
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    displayTitle: run.display_title || null,
    createdAt: run.created_at,
    htmlUrl: run.html_url
});

export const checkWorkflowRun = async ({since, target} = {}) => {
    try {
        const username = await getUsername();
        const response = await fetch(
            `https://api.github.com/repos/${username}/${TRANSFER_REPO_NAME}/actions/runs?event=repository_dispatch&exclude_pull_requests=false&per_page=${RECENT_RUNS_LIMIT}`,
            {
                headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'Accept': 'application/vnd.github.v3+json'
                }
            }
        );

        if (!response.ok) {
            throw new Error('检查工作流状态失败');
        }

        const data = await response.json();
        const runs = data.workflow_runs || [];

        // 没有 since（兼容旧调用）时退回"最新一条"
        if (!since) {
            return runs.length ? toRunSummary(runs[0]) : null;
        }

        const sinceMs = Date.parse(since) - CLOCK_SKEW_MS;
        const candidates = runs
            .filter(run => Date.parse(run.created_at) >= sinceMs)
            .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

        if (!candidates.length) {
            return null;
        }

        const matched = target
            ? candidates.filter(run => (run.display_title || '').includes(target))
            : [];

        if (matched.length) {
            return {...toRunSummary(matched[0]), matchedBy: 'title'};
        }

        // 标题匹配不上（例如仓库里还是旧版工作流，没有 run-name）时，
        // 只有在候选唯一的情况下才敢认，宁可让前端继续等，也不要错认成别人的 run
        return candidates.length === 1 ? {...toRunSummary(candidates[0]), matchedBy: 'time'} : null;
    } catch (error) {
        throw error;
    }
};

export const getWorkflowList = async ({page = 1, per_page = 10} = {}) => {
    try {
        const username = await getUsername();
        const response = await fetch(
            `https://api.github.com/repos/${username}/${TRANSFER_REPO_NAME}/actions/runs?event=repository_dispatch&exclude_pull_requests=false&page=${page}&per_page=${per_page}`,
            {
                headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'Accept': 'application/vnd.github.v3+json'
                }
            }
        );

        if (!response.ok) {
            throw new Error('获取工作流列表失败：ResourceNotFound');
        }

        return await response.json();
    } catch (error) {
        throw error;
    }
};

// 读取一次运行的失败步骤：run → jobs → steps，筛出 conclusion = failure 的名字。
// 用于构建日志页在失败的 run 下直接展示"死在哪一步"
export const getWorkflowFailedSteps = async (runId) => {
    const username = await getUsername();
    const response = await fetch(
        `https://api.github.com/repos/${username}/${TRANSFER_REPO_NAME}/actions/run/${runId}/jobs?per_page=20`,
        {
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        }
    );

    if (!response.ok) {
        throw new Error(`获取运行任务失败（HTTP ${response.status}）`);
    }

    const data = await response.json();
    return (data.jobs || [])
        .map(job => ({
            job: job.name,
            failedSteps: (job.steps || [])
                .filter(step => step.conclusion === 'failure')
                .map(step => step.name)
        }))
        .filter(job => job.failedSteps.length > 0);
};

export const getLatestTag = async () => {
    try {
        const response = await fetch('https://api.github.com/repos/scoful/pocker/tags', {
            headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        });
        const data = await response.json();

        // 仓库没有 tag（空数组）、或接口返回 {message: ...} 时，data[0] 取不到值。
        // 以前这里直接读 data[0].name 会抛异常，被上层 catch 吞掉，
        // 表现就是"更新提醒永远不出现"。
        const latestVersion = Array.isArray(data) && data[0] ? data[0].name : null;

        return {
            currentVersion: APP_CONFIG.version,
            latestVersion
        };
    } catch (error) {
        console.error('Failed to fetch version:', error);
        throw error;
    }
}

// ---------- 自动更新（部署仓库里的镜像同步工作流） ----------
// 部署代码仓库由 deploy.mjs 写进环境变量 DEPLOY_REPO。旧版部署没有这个值，
// 站点就既不能开关自动更新，也不能"立即更新"（接口回 configured:false）
export const AUTO_UPDATE_FILE = '.github/workflows/auto-update.yml';
const UPSTREAM_REPO = 'scoful/pocker';
// 与 deploy.mjs 的分支约定一致：部署远端永远叫 master
const AUTO_UPDATE_BRANCH = 'master';
// 尚未结束的运行状态：用来防止连点两次触发两遍同步
const RUN_ACTIVE_STATUSES = new Set(['queued', 'requested', 'waiting', 'pending', 'in_progress']);

export const getDeployRepo = () => {
    const repo = process.env.DEPLOY_REPO || '';
    if (!repo || !repo.includes('/')) return null;
    return repo.split('/');
};

// 公开上游本身不是"某人的部署副本"：它的工作流是给副本用的（工作流里也有同样的自检）
export const isUpstreamDeployRepo = (deployRepo) => Boolean(deployRepo
    && deployRepo[0].toLowerCase() === UPSTREAM_REPO.split('/')[0]
    && deployRepo[1].toLowerCase() === UPSTREAM_REPO.split('/')[1]);

const ghJson = async (path, options = {}) => {
    const response = await fetch(`https://api.github.com${path}`, {
        ...options,
        headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            ...(options.body ? {'Content-Type': 'application/json'} : {})
        }
    });
    // dispatch 成功返回 204，没有响应体
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    return {ok: response.ok, status: response.status, data};
};

const toRun = (run) => (run ? {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    url: run.html_url,
    createdAt: run.created_at
} : null);

// 读部署仓库里自动更新工作流的注册情况 + 最近一次手动触发的运行。
// 用 actions/workflows 列表而不是 contents 接口：一次请求同时拿到"是否存在"、
// 数字 id（dispatch 要用）和状态（active / disabled_manually）
export const getAutoUpdateState = async (repoName) => {
    const username = await getUsername();
    const workflows = await ghJson(`/repos/${username}/${repoName}/actions/workflows?per_page=100`);
    // 该接口回的是 {total_count, workflows: [...]}（不是顶层数组）。
    // 兼容旧写法：按错形状解析会永远读到空，把"已开启"误判成"没开启"——踩过一次的坑
    const list = Array.isArray(workflows.data)
        ? workflows.data
        : ((workflows.data && workflows.data.workflows) || []);
    const workflow = list.find(item => item.path === AUTO_UPDATE_FILE);
    if (!workflow) return {exists: false, workflowId: null, workflowState: null, run: null};

    const runs = await ghJson(`/repos/${username}/${repoName}/actions/workflows/${workflow.id}/runs?event=workflow_dispatch&per_page=1`);
    return {
        exists: true,
        workflowId: workflow.id,
        workflowState: workflow.state,
        run: toRun(((runs.data && runs.data.workflow_runs) || [])[0])
    };
};

// 读上游仓库里的自动更新工作流模板。部署副本里那份必须与它逐字节一致，
// 这是它的定时同步能被 GitHub 放行的前提（原因见 alignAutoUpdateWorkflow）
export const getUpstreamAutoUpdateTemplate = async () => {
    const result = await ghJson(`/repos/${UPSTREAM_REPO}/contents/${AUTO_UPDATE_FILE}?ref=${AUTO_UPDATE_BRANCH}`);
    if (!result.ok || !result.data || !result.data.content) return null;
    return Buffer.from(result.data.content, 'base64').toString('utf-8');
};

// 部署仓库里的工作流文件与上游是否一致。
//
// 为什么必须一致：GitHub 不允许 GITHUB_TOKEN 创建或更新 .github/workflows 下的文件——
// workflows 是 GitHub App 权限，permissions: 里根本声明不了它，Actions 的安装令牌拿不到，
// 报错原文是 "refusing to allow a GitHub App to create or update workflow
// `.github/workflows/auto-update.yml` without `workflows` permission"。
// 后果：只要部署副本里现有的工作流文件与上游不同，它自己的定时同步就会在最后那次
// force push 上被拒，而且会永远卡在旧版本——它根本改不动自己的工作流文件。
// 持有 workflow 权限、又不需要用户出手的角色只有一个：站点自己（跑在部署环境里，
// 手上有自动化用的 PAT）。所以对齐这份文件是站点的责任（见 alignAutoUpdateWorkflow）。
const compareAutoUpdateWorkflow = async (repoName) => {
    const [local, upstream] = await Promise.all([
        checkWorkflowFile(AUTO_UPDATE_FILE, repoName),
        getUpstreamAutoUpdateTemplate()
    ]);
    if (!upstream) return {state: 'upstream_unavailable'};
    if (!local.exists) return {state: 'not_enabled'};
    // 行尾统一后再比：CRLF/LF 差异不该被当成"不一致"（写入时同理，见 writeWorkflowFile）
    const normalize = (text) => (text || '').replace(/\r\n/g, '\n').trim();
    return {state: normalize(local.content) === normalize(upstream) ? 'up_to_date' : 'stale', upstream};
};

// 只读状态：stale = 部署仓库的工作流文件落后于上游，此时它的定时同步必然失败。
// 前端拿到 stale 就调一次 POST action=repair 让站点自愈
export const getAutoUpdateWorkflowState = async (repoName) => (await compareAutoUpdateWorkflow(repoName)).state;

// 站点自愈：把部署仓库的工作流文件对齐到上游。
// 不做这件事的后果很隐蔽：上游只要改过这个文件，所有部署副本的自动同步都会永久失败，
// 而用户侧没有任何提示——不报错、不告警，只是版本再也不更新了
export const alignAutoUpdateWorkflow = async (repoName) => {
    const {state, upstream} = await compareAutoUpdateWorkflow(repoName);
    if (state !== 'stale') return {aligned: false, state};

    await writeWorkflowFile({
        content: upstream,
        message: 'chore(update): 对齐上游自动更新工作流（站点自愈）',
        repo: repoName,
        workflowFile: AUTO_UPDATE_FILE
    });
    return {aligned: true, state: 'aligned'};
};

// 站点上的"立即更新"：触发部署仓库里的自动更新工作流。
// 为什么需要它：GitHub 的 schedule 是 best-effort，高峰期会延迟甚至整次丢掉触发
// （实测有部署仓库十几个小时一次都没跑），而 workflow_dispatch 走 API 立即入队。
// dispatch 只回 204、不返回运行 id，所以触发后再读一次运行列表捞新那条（捞不到不影响触发成功）
export const triggerAutoUpdate = async (repoName) => {
    const before = await getAutoUpdateState(repoName);
    if (!before.exists) {
        return {ok: false, code: 'not_enabled', message: '部署仓库里没有自动更新工作流，请先在《GitHub 配置》页开启自动更新'};
    }

    // 触发前先对齐工作流文件：这条 dispatch 出来的运行最后要 force push，
    // 只要本次同步包含工作流文件的改动就会被 GitHub 拒掉（见上面的注释），
    // 所以先让部署仓库里那份与上游一致。对齐失败不拦着触发——真出问题时
    // 运行记录里会有明确的报错，比在这里猜更有用
    let align = {aligned: false, state: 'skipped'};
    try {
        align = await alignAutoUpdateWorkflow(repoName);
    } catch (error) {
        align = {aligned: false, state: 'align_failed', message: error.message};
    }

    if (before.run && RUN_ACTIVE_STATUSES.has(before.run.status)) {
        return {ok: false, code: 'in_progress', message: '上一次同步还在进行中，等它跑完再试', run: before.run};
    }

    const username = await getUsername();
    const dispatch = await ghJson(`/repos/${username}/${repoName}/actions/workflows/${before.workflowId}/dispatches`, {
        method: 'POST',
        body: JSON.stringify({ref: AUTO_UPDATE_BRANCH})
    });

    if (!dispatch.ok) {
        // 把 GitHub 的状态码翻成用户能动手的原因，不要只报"失败了"
        if (dispatch.status === 403) {
            return {ok: false, code: 'forbidden', message: 'GitHub Token 权限不足：需要在 token 上勾选 workflow 权限后才能手动触发'};
        }
        if (dispatch.status === 404) {
            return {ok: false, code: 'not_found', message: '工作流不在 master 分支上，或该仓库的 Actions 被禁用'};
        }
        if (dispatch.status === 422) {
            return {ok: false, code: 'bad_ref', message: '部署仓库没有 master 分支（与部署约定不一致）'};
        }
        return {ok: false, code: 'dispatch_failed', message: `触发失败：GitHub 返回 HTTP ${dispatch.status}`};
    }

    const after = await getAutoUpdateState(repoName);
    const previousRunId = before.run ? before.run.id : null;
    const isNewRun = after.run && after.run.id !== previousRunId;
    return {
        ok: true,
        code: 'triggered',
        message: align.aligned ? '已对齐部署仓库的工作流文件，并触发同步' : '已触发同步',
        run: isNewRun ? after.run : null,
        previousRunId,
        aligned: align.aligned,
        alignState: align.state
    };
}