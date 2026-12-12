import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import readline from 'node:readline/promises';
import {stdin as input, stdout as output} from 'node:process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const versionConfigRelativePath = 'src/config/version.js';
const packageJsonRelativePath = 'package.json';
// 这是"冻结文件"：GitHub 不允许 GITHUB_TOKEN 创建/更新 .github/workflows 下的文件
// （workflows 是 GitHub App 权限，permissions: 里声明不了），所以部署副本既改不动它，
// 也无法在它被上游改过之后继续同步——那次 force push 会被 GitHub 拒绝，副本永久卡在
// 旧版本（用户侧毫无感知）。唯一能修的角色是站点自己（持 PAT，见 alignAutoUpdateWorkflow）。
// 所以默认拦住对它的改动，要放行得显式确认
const autoUpdateWorkflowRelativePath = '.github/workflows/auto-update.yml';
const versionConfigPath = path.join(repoRoot, versionConfigRelativePath);
const packageJsonPath = path.join(repoRoot, packageJsonRelativePath);
const releaseTrackedFiles = [versionConfigRelativePath, packageJsonRelativePath];

function logStep(message) {
  console.log(`[release] ${message}`);
}

function fail(message) {
  console.error(`[release] 错误：${message}`);
  process.exit(1);
}

function runGit(args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8'
  });

  const stdout = (result.stdout || '').trim();
  const stderr = (result.stderr || '').trim();

  if (stderr) {
    console.warn(stderr);
  }

  if (result.status !== 0) {
    const parts = [stdout, stderr].filter(Boolean);
    throw new Error(parts.join('\n') || `git ${args.join(' ')} 执行失败`);
  }

  return stdout;
}

function readFileOrFail(filePath, displayPath) {
  if (!fs.existsSync(filePath)) {
    fail(`未找到 ${displayPath}`);
  }
  return fs.readFileSync(filePath, 'utf8');
}

function parseCurrentVersions() {
  const versionConfigContent = readFileOrFail(versionConfigPath, versionConfigRelativePath);
  const packageJsonContent = readFileOrFail(packageJsonPath, packageJsonRelativePath);

  const appVersionMatch = versionConfigContent.match(/version:\s*'([^']+)'/);
  const packageVersionMatch = packageJsonContent.match(/"version"\s*:\s*"([^"]+)"/);

  if (!appVersionMatch) {
    fail(`无法在 ${versionConfigRelativePath} 中找到 version 字段`);
  }

  if (!packageVersionMatch) {
    fail(`无法在 ${packageJsonRelativePath} 中找到 version 字段`);
  }

  return {
    versionConfigContent,
    packageJsonContent,
    currentAppVersion: appVersionMatch[1],
    currentPackageVersion: packageVersionMatch[1]
  };
}

function updateVersionConfig(content, nextVersion) {
  return content.replace(/version:\s*'[^']+'/, `version: '${nextVersion}'`);
}

function updatePackageJsonVersion(content, nextPackageVersion) {
  return content.replace(/"version"\s*:\s*"[^"]+"/, `"version": "${nextPackageVersion}"`);
}

function getArgState() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('-DryRun') || args.includes('--dry-run');
  const allowWorkflowChange = args.includes('--allow-workflow-change');
  const positionalArgs = args.filter((arg) => !['-DryRun', '--dry-run', '--allow-workflow-change'].includes(arg));
  return {
    dryRun,
    allowWorkflowChange,
    version: positionalArgs[0] || ''
  };
}

async function ask(question) {
  const rl = readline.createInterface({input, output});
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  const {versionConfigContent, packageJsonContent, currentAppVersion, currentPackageVersion} = parseCurrentVersions();
  console.log(`[release] 当前版本：${currentAppVersion} / ${currentPackageVersion}`);

  let {dryRun, allowWorkflowChange, version} = getArgState();

  if (!dryRun) {
    const dryRunAnswer = await ask('是否先执行 dry-run 预检查？(Y/n): ');
    if (!dryRunAnswer || /^(y|yes)$/i.test(dryRunAnswer)) {
      dryRun = true;
    }
  }

  if (!version) {
    version = await ask('请输入新版本号（例如 v0.2.4）: ');
  }

  if (!/^v\d+\.\d+\.\d+$/.test(version)) {
    fail('版本号格式不正确，应为 v主版本.次版本.修订版本，例如 v0.2.4');
  }

  const packageVersion = version.slice(1);
  const commitMessage = `chore(release): 发布 ${version}`;

  if (dryRun) {
    logStep('当前为 dry-run 模式：只做检查和输出，不写文件、不提交、不打 tag、不推送');
  }

  logStep('检查暂存区状态');
  const stagedChanges = runGit(['diff', '--cached', '--name-only']);
  const stagedFiles = stagedChanges ? stagedChanges.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) : [];
  const unexpectedStagedFiles = stagedFiles.filter((file) => !releaseTrackedFiles.includes(file));

  if (unexpectedStagedFiles.length > 0) {
    fail(`检测到暂存区已有与发布无关的改动，请先清理暂存区后再执行发布。\n${unexpectedStagedFiles.join('\n')}`);
  }

  if (stagedFiles.length > 0) {
    logStep('检测到仅版本文件已暂存，按上次中断后的状态继续执行');
  }

  logStep('检查当前分支');
  const currentBranch = runGit(['branch', '--show-current']);
  if (!currentBranch) {
    fail('无法识别当前分支');
  }

  // 发布必须在 master：tag 要指向 master 上的提交，自动更新（对比上游 master 的 version.js）
  // 和 Vercel 生产部署都只认 master，在别的分支上发布等于白发
  if (currentBranch !== 'master') {
    fail(`当前分支是 ${currentBranch}。发布必须在 master 上进行（tag 指向的提交要进入 master，自动更新和 Vercel 生产部署才生效）。请先合并到 master 再发布`);
  }

  const dirtyLines = runGit(['status', '--porcelain']).split(/\r?\n/).filter(Boolean);
  const dirtyOthers = dirtyLines.filter((line) => !releaseTrackedFiles.includes(line.slice(3).trim()));
  if (dirtyOthers.length > 0) {
    logStep(`工作区还有 ${dirtyOthers.length} 个与发布无关的未提交改动（不影响发布，本次只发布已提交内容）`);
  }

  logStep('同步远端并检查分叉');
  runGit(['fetch', 'origin']);
  const localHead = runGit(['rev-parse', 'HEAD']);
  const remoteHead = (() => {
    try {
      return runGit(['rev-parse', '--verify', `origin/${currentBranch}`]);
    } catch {
      return '';
    }
  })();
  if (remoteHead && remoteHead !== localHead) {
    const behindCount = runGit(['rev-list', '--count', `HEAD..${remoteHead}`]);
    if (behindCount !== '0') {
      fail(`本地落后 origin/${currentBranch} ${behindCount} 个提交，先 git pull --rebase 再发布`);
    }
    const aheadCount = runGit(['rev-list', '--count', `${remoteHead}..HEAD`]);
    if (aheadCount === '0') {
      fail(`本地没有领先 origin/${currentBranch} 的提交，没有可发布的内容`);
    }
    logStep(`本地领先 ${aheadCount} 个提交，将随本次发布一起推送`);
  }

  logStep('检查冻结文件（自动更新工作流）是否被改动');
  if (!allowWorkflowChange) {
    const previousTag = (() => {
      try {
        return runGit(['describe', '--tags', '--abbrev=0', 'HEAD']);
      } catch {
        return '';
      }
    })();
    if (previousTag) {
      const changedWorkflow = runGit(['diff', '--name-only', `${previousTag}..HEAD`, '--', autoUpdateWorkflowRelativePath]);
      if (changedWorkflow) {
        fail(`检测到 ${autoUpdateWorkflowRelativePath} 被改动（相对上一个 tag ${previousTag}）。\n`
          + '这个文件是冻结的，原因见文件顶部注释与 docs/DEPLOY.md 第九节：GitHub 不允许 GITHUB_TOKEN\n'
          + '创建/更新 .github/workflows 下的文件（workflows 是 GitHub App 权限），所以它一旦与部署副本里\n'
          + '现有的不同，副本的定时同步就会被 GitHub 拒绝，副本会永久卡在旧版本且用户毫无感知。\n'
          + '现在唯一的自动修复途径是站点自愈：用户打开站点、检测到新版本时，站点用 PAT 把这份文件对齐回上游。\n'
          + '空窗期 = 从发版到每个副本被访问一次之间，这段时间它的自动同步是失败的。\n'
          + '确认要改并且接受这段空窗期，就重跑并显式加上 --allow-workflow-change');
      }
      logStep(`${autoUpdateWorkflowRelativePath} 与 ${previousTag} 一致（冻结文件未被改动）`);
    }
  }

  logStep('检查 tag 是否已存在');
  const existingTag = runGit(['tag', '-l', version]);
  let tagNeedsPush = false;
  if (existingTag) {
    // 本地有、远端没有 = 上次发布在推送 tag 之前中断，复用它继续；两边都有 = 已发布过
    const remoteTag = runGit(['ls-remote', '--tags', 'origin', `refs/tags/${version}`]);
    if (remoteTag.trim()) {
      fail(`tag ${version} 已存在于远端（已发布过），请更换版本号`);
    }
    tagNeedsPush = true;
    logStep(`本地已有 tag ${version}（上次发布中断的残留），稍后将只推送它`);
  }

  logStep('读取当前版本文件');
  const latestVersionState = parseCurrentVersions();
  const releaseFileWorktreeChanges = runGit(['diff', '--name-only', '--', versionConfigRelativePath, packageJsonRelativePath]);

  if (latestVersionState.currentAppVersion === version && latestVersionState.currentPackageVersion === packageVersion) {
    if (stagedFiles.length > 0 || releaseFileWorktreeChanges || tagNeedsPush) {
      logStep('版本文件已是目标版本，继续执行后续流程');
    } else {
      fail(`当前版本已经是 ${version}，无需重复发布`);
    }
  }

  logStep(`目标版本：${version} / ${packageVersion}`);
  const newVersionConfigContent = updateVersionConfig(versionConfigContent, version);
  const newPackageJsonContent = updatePackageJsonVersion(packageJsonContent, packageVersion);

  if (dryRun) {
    logStep('dry-run：跳过写入版本文件');
  } else {
    logStep('更新版本文件');
    fs.writeFileSync(versionConfigPath, newVersionConfigContent, 'utf8');
    fs.writeFileSync(packageJsonPath, newPackageJsonContent, 'utf8');
  }

  logStep('校验版本文件状态');
  const updatedVersionConfigContent = dryRun ? newVersionConfigContent : fs.readFileSync(versionConfigPath, 'utf8');
  const updatedPackageJsonContent = dryRun ? newPackageJsonContent : fs.readFileSync(packageJsonPath, 'utf8');

  if (!updatedVersionConfigContent.includes(`version: '${version}'`)) {
    fail(`${versionConfigRelativePath} 版本号更新失败`);
  }

  if (!updatedPackageJsonContent.includes(`"version": "${packageVersion}"`)) {
    fail(`${packageJsonRelativePath} 版本号更新失败`);
  }

  if (dryRun) {
    logStep(`dry-run：将会执行 git add -- ${versionConfigRelativePath} ${packageJsonRelativePath}`);
    logStep(`dry-run：将会执行 git commit -m "${commitMessage}"（提交已存在时跳过）`);
    logStep(`dry-run：将会执行 git push origin ${currentBranch}`);
    logStep(`dry-run：将会执行 git tag ${version}（已存在时复用）`);
    logStep(`dry-run：将会执行 git push origin ${version}`);
    console.log(`[release] dry-run 完成：${version}`);
    return;
  }

  logStep('暂存版本文件');
  runGit(['add', '--', versionConfigRelativePath, packageJsonRelativePath]);

  logStep('创建发布提交');
  // 上次发布可能已经把这个提交建好了（在推送阶段中断），这时跳过而不是报错
  const commit = spawnSync('git', ['commit', '-m', commitMessage], {cwd: repoRoot, encoding: 'utf8'});
  const commitOutput = [commit.stdout, commit.stderr].filter(Boolean).join('\n').trim();
  if (commit.status !== 0) {
    if (/nothing to commit/i.test(commitOutput)) {
      logStep('发布提交已存在，跳过');
    } else {
      fail(`git commit 失败：\n${commitOutput}`);
    }
  }

  // 推送分支放在 tag 之前：push 失败时本地还没有 tag，重跑不会留下残留
  logStep(`推送分支 ${currentBranch}`);
  runGit(['push', 'origin', currentBranch]);

  logStep(`创建 tag ${version}`);
  if (!existingTag) {
    runGit(['tag', version]);
  }

  logStep(`推送 tag ${version}`);
  runGit(['push', 'origin', version]);

  console.log(`[release] 发布完成：${version}`);
}

main().catch((error) => {
  fail(error.message || String(error));
});