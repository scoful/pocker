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
  const positionalArgs = args.filter((arg) => arg !== '-DryRun' && arg !== '--dry-run');
  return {
    dryRun,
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

  let {dryRun, version} = getArgState();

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

  logStep('检查 tag 是否已存在');
  const existingTag = runGit(['tag', '-l', version]);
  if (existingTag) {
    fail(`Tag ${version} 已存在，请更换版本号`);
  }

  logStep('读取当前版本文件');
  const latestVersionState = parseCurrentVersions();
  const releaseFileWorktreeChanges = runGit(['diff', '--name-only', '--', versionConfigRelativePath, packageJsonRelativePath]);

  if (latestVersionState.currentAppVersion === version && latestVersionState.currentPackageVersion === packageVersion) {
    if (stagedFiles.length > 0 || releaseFileWorktreeChanges) {
      logStep('版本文件已是目标版本，继续执行后续提交流程');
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
    logStep(`dry-run：将会执行 git commit -m "${commitMessage}"`);
    logStep(`dry-run：将会执行 git tag ${version}`);
    logStep(`dry-run：将会执行 git push origin ${currentBranch}`);
    logStep(`dry-run：将会执行 git push origin ${version}`);
    console.log(`[release] dry-run 完成：${version}`);
    return;
  }

  logStep('暂存版本文件');
  runGit(['add', '--', versionConfigRelativePath, packageJsonRelativePath]);

  logStep('创建发布提交');
  runGit(['commit', '-m', commitMessage]);

  logStep(`创建 tag ${version}`);
  runGit(['tag', version]);

  logStep(`推送分支 ${currentBranch}`);
  runGit(['push', 'origin', currentBranch]);

  logStep(`推送 tag ${version}`);
  runGit(['push', 'origin', version]);

  console.log(`[release] 发布完成：${version}`);
}

main().catch((error) => {
  fail(error.message || String(error));
});