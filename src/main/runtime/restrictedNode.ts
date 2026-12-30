import { app } from 'electron';
import { readFileSync, statSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { assertWorkspaceAccess } from './workspaces';

// Only source bytes cross the boundary. Neither the working directory nor
// model-supplied flags, environment or filenames reach the launcher.
export function restrictedNode(command: string, stdin?: string) {
  const match = /^node (?:(--check) )?(?:-|([^\r\n]+\.[cm]?js))$/i.exec(command.trim());
  if (!match) throw new Error('隔离模式仅支持 node --check 文件.js、node 文件.js 或 node -，不会改用宿主终端。');
  let source = stdin;
  if (match[2]) {
    if (isAbsolute(match[2]) || stdin !== undefined) throw new Error('隔离执行只接受项目内相对路径或标准输入，不能同时使用。');
    const file = assertWorkspaceAccess(match[2]);
    const stat = statSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1_000_000) throw new Error('隔离脚本需为不超过 1 MB 的普通文件。');
    source = readFileSync(file, 'utf8');
  }
  if (!source) throw new Error('请提供隔离脚本内容。');
  return { ...nodeLauncher(Boolean(match[1])), source };
}

// Python runs under the same AppContainer and job limits. Do not search
// PATH, invoke a shell with user arguments, or grant ACLs to an installation.
// A per-user installation isn't readable by AppContainer. Stage only the
// interpreter and pure standard library, never user packages, startup hooks or links.
export async function stagePython(exe: string, signal?: AbortSignal) {
  const source = dirname(exe);
  const root = await mkdtemp(join(tmpdir(), 'sage-check-'));
  const dispose = () => rm(root, { recursive: true, force: true, maxRetries: 2 });
  try {
    const version = /^Python(3\d+)$/.exec(basename(source))?.[1];
    if (!version) throw new Error('无法识别 Python 安装目录。');
    const files: string[] = [];
    for (const dir of ['', 'Lib', ...['collections', 'encodings', 'json', 're', 'urllib'].map(d => join('Lib', d))]) {
      const folder = join(source, dir);
      if (dir === join('Lib', 're') && version === '310') continue;
      if (!(await lstat(folder)).isDirectory()) throw new Error('无法复制 Python 运行库。');
      if (dir) await mkdir(join(root, dir));
      for (const name of await readdir(folder)) {
        if (dir ? /^[\w]+\.py$/.test(name) && !/^(site|user)customize\.py$/.test(name)
          : ['python.exe', 'python' + version + '.dll', 'python3.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'].includes(name))
          files.push(join(dir, name));
      }
    }
    let bytes = 0;
    for (let i = 0; i < files.length; i += 12) {
      signal?.throwIfAborted();
      // Wait for every open copy to close before cleanup on failure.
      const batch = await Promise.allSettled(files.slice(i, i + 12).map(async file => {
        const path = join(source, file);
        const stat = await lstat(path);
        if (!stat.isFile() || stat.nlink !== 1 || (bytes += stat.size) > 32 * 1024 * 1024)
          throw new Error('Python 运行库包含异常文件或超过大小限制。');
        await copyFile(path, join(root, file));
      }));
      const failure = batch.find(r => r.status === 'rejected');
      if (failure) throw failure.reason;
    }
    signal?.throwIfAborted();
    return { root, dispose };
  } catch (error) { await dispose(); throw error; }
}

export function pythonLauncher() {
  return guestLauncher('python');
}

export function nodeLauncher(syntaxOnly = false) {
  return guestLauncher('node', syntaxOnly);
}

function guestLauncher(runtime: 'python' | 'node', syntaxOnly = false) {
  if (process.platform !== 'win32') throw new Error('当前平台不支持 Windows 隔离执行，已停止。');
  const { SystemRoot, ProgramFiles, TEMP, TMP, USERPROFILE, APPDATA, LOCALAPPDATA } = process.env;
  if (!SystemRoot || !ProgramFiles) throw new Error('无法定位 Windows 隔离环境。');
  const cwd = join(SystemRoot, 'System32');
  const executable = join(cwd, 'WindowsPowerShell/v1.0/powershell.exe');
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'build');
  if (!resources) throw new Error('无法定位隔离启动器。');
  const helper = join(resources, 'sandbox/RestrictedNode.cs');
  const installed = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile();
  const guest = runtime === 'node' ? join(ProgramFiles, 'nodejs/node.exe') :
    ['314', '313', '312', '311', '310'].flatMap(version => [
      join(ProgramFiles, 'Python' + version, 'python.exe'),
      ...(LOCALAPPDATA ? [join(LOCALAPPDATA, 'Programs', 'Python', 'Python' + version, 'python.exe')] : []),
    ]).find(installed);
  if (!guest || ![guest, helper, executable].every(installed)) {
    throw new Error('隔离启动器不可用，请检查 ' + runtime + ' 安装与沙箱组件。未执行宿主命令。');
  }
  return {
    cwd, executable,
    env: { SystemRoot, TEMP, TMP, USERPROFILE, APPDATA, LOCALAPPDATA, SAGE_HELPER: helper, SAGE_EXE: guest, SAGE_GUEST: runtime },
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -LiteralPath $env:SAGE_HELPER; exit [RestrictedNode]::Run($env:SAGE_EXE," +
      (syntaxOnly ? '$true' : '$false') + ')'],
  };
}
