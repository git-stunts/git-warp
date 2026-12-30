/**
 * HookInstaller — Installs and manages the post-merge Git hook.
 *
 * Follows hexagonal architecture: all I/O is injected via constructor.
 * The service executes a strategy decided by the caller (CLI handler).
 *
 * @module domain/services/HookInstaller
 */

import WarpError from '../errors/WarpError.ts';
import { textDecode } from '../utils/bytes.ts';
import ExistingHook from './ExistingHook.ts';
import { classifyExistingHook, VERSION_PLACEHOLDER } from './HookClassification.ts';
import HookErrorCodes from './HookErrorCodes.ts';
import type HookPathPort from '../../ports/HookPathPort.ts';

export interface FsAdapter {
  writeFileSync(path: string, content: string | Uint8Array, options?: { mode?: number; flag?: string }): void;
  chmodSync(path: string, mode: number): void;
  readFileSync(path: string): Uint8Array;
  existsSync(path: string): boolean;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

export interface PathUtils {
  join(...segments: string[]): string;
  resolve(...segments: string[]): string;
}

export type InstallStrategy = 'install' | 'upgrade' | 'append' | 'replace';

export interface InstallResult {
  /** What was done. `unchanged` means that the hook was current already and nothing was written. */
  action: 'installed' | 'upgraded' | 'appended' | 'replaced' | 'unchanged';
  hookPath: string;
  version: string;
  backupPath?: string;
}

export interface HookStatus {
  installed: boolean;
  version?: string;
  current?: boolean;
  foreign?: boolean;
  hookPath: string;
}

export class HookInstaller {
  private readonly _fs: FsAdapter;
  private readonly _hookPathPort: HookPathPort;
  private readonly _templateDir: string;
  private readonly _version: string;
  private readonly _path: PathUtils;

  /**
   * Creates a new HookInstaller.
   */
  constructor({
    fs,
    hookPathPort,
    version,
    templateDir,
    path,
  }: {
    fs: FsAdapter;
    hookPathPort: HookPathPort;
    version: string;
    templateDir: string;
    path: PathUtils;
  }) {
    this._fs = fs;
    this._hookPathPort = hookPathPort;
    this._templateDir = templateDir;
    this._version = version;
    this._path = path;
  }

  /**
   * Returns the version string this installer stamps hooks with.
   */
  get version(): string {
    return this._version;
  }

  /**
   * Get the current hook status for a repo.
   */
  async getHookStatus(repoPath: string): Promise<HookStatus> {
    const hookPath = await this._resolveHookPath(repoPath);
    const bytes = this._readFile(hookPath);
    const classification = classifyExistingHook(bytes === null ? null : textDecode(bytes));

    if (classification.kind === 'none') {
      return { installed: false, hookPath };
    }

    if (classification.kind === 'foreign') {
      return { installed: false, foreign: true, hookPath };
    }

    const current = classification.version === this._version;
    return {
      installed: true,
      ...(classification.version !== undefined ? { version: classification.version } : {}),
      current,
      hookPath,
    };
  }

  /**
   * Installs the post-merge hook. No strategy loses or changes what another owner wrote in an existing hook: it
   * keeps those bytes in the hook, copies them to a backup, or refuses and writes nothing (#1656, #1658).
   *
   * @param repoPath - Path to git repo
   * @param opts - Install options
   * @throws {WarpError} If the strategy is not recognized, or would lose an existing hook
   */
  async install(repoPath: string, { strategy }: { strategy: InstallStrategy }): Promise<InstallResult> {
    const hooksDir = await this._resolveHooksDir(repoPath);
    const hookPath = this._path.join(hooksDir, 'post-merge');
    const template = this._loadTemplate();
    const stamped = this._stampVersion(template);

    const existing = this._existingHook(hookPath, strategy);

    if (strategy === 'install') {
      return this._freshInstall(hookPath, stamped, existing);
    }
    if (strategy === 'upgrade') {
      return this._upgradeInstall(hookPath, stamped, existing);
    }
    if (strategy === 'append') {
      return this._appendInstall(hookPath, stamped, existing);
    }
    if (strategy === 'replace') {
      return this._replaceInstall(hookPath, stamped, existing);
    }

    const unsupportedStrategy: never = strategy;
    throw new WarpError(
      'Unsupported install strategy',
      'E_HOOK_UNKNOWN_STRATEGY',
      { context: { strategy: unsupportedStrategy } },
    );
  }

  /** The hook file, empty when there is none. A hook that cannot be read is refused: nothing could keep it. */
  private _existingHook(hookPath: string, strategy: InstallStrategy): ExistingHook {
    const bytes = this._readFile(hookPath);
    if (bytes === null && this._fs.existsSync(hookPath)) {
      throw hookWouldBeLost(hookPath, strategy, 'unreadable');
    }
    return new ExistingHook(bytes ?? new Uint8Array());
  }

  /** Writes a fresh hook file, only where there is none. */
  private _freshInstall(hookPath: string, stamped: string, existing: ExistingHook): InstallResult {
    if (existing.kind !== 'none') {
      throw hookWouldBeLost(hookPath, 'install', existing.kind);
    }
    return this._write(hookPath, stamped, 'installed');
  }

  /** Upgrades the part of git-warp in an existing hook, and leaves the rest as it is. */
  private _upgradeInstall(hookPath: string, stamped: string, existing: ExistingHook): InstallResult {
    if (existing.kind === 'none') {
      return this._write(hookPath, stamped, 'upgraded');
    }
    if (existing.kind === 'foreign') {
      throw hookWouldBeLost(hookPath, 'upgrade', 'foreign');
    }
    const text = requireText(hookPath, 'upgrade', existing);
    const upgraded = ExistingHook.upgrade(text, stamped);
    if (upgraded === null) {
      throw hookWouldBeLost(hookPath, 'upgrade', 'damaged-markers');
    }
    return upgraded === text ? this._result(hookPath, 'unchanged') : this._write(hookPath, upgraded, 'upgraded');
  }

  /** Appends the part of git-warp to an existing hook. */
  private _appendInstall(hookPath: string, stamped: string, existing: ExistingHook): InstallResult {
    const text = requireText(hookPath, 'append', existing);
    return this._write(hookPath, ExistingHook.append(text, stripShebang(stamped)), 'appended');
  }

  /** Replaces an existing hook, after a copy of its bytes to a backup with a new name. */
  private _replaceInstall(hookPath: string, stamped: string, existing: ExistingHook): InstallResult {
    if (existing.bytes.length === 0) {
      return this._write(hookPath, stamped, 'replaced');
    }
    if (existing.text === stamped) {
      return this._result(hookPath, 'unchanged');
    }
    const backupPath = this._freeBackupPath(hookPath);
    // `wx` fails when the name was taken in the meantime. The hook is still in place then.
    this._fs.writeFileSync(backupPath, existing.bytes, { mode: 0o755, flag: 'wx' });
    this._fs.chmodSync(backupPath, 0o755);
    return { ...this._write(hookPath, stamped, 'replaced'), backupPath };
  }

  /** `<hook>.backup`, or the first of `<hook>.backup.1`, `.2` and so on that no file has. */
  private _freeBackupPath(hookPath: string): string {
    const first = `${hookPath}.backup`;
    let candidate = first;
    for (let index = 1; this._fs.existsSync(candidate); index += 1) {
      candidate = `${first}.${String(index)}`;
    }
    return candidate;
  }

  private _write(hookPath: string, content: string, action: InstallResult['action']): InstallResult {
    this._ensureDir(this._path.resolve(hookPath, '..'));
    this._fs.writeFileSync(hookPath, content, { mode: 0o755 });
    this._fs.chmodSync(hookPath, 0o755);
    return this._result(hookPath, action);
  }

  private _result(hookPath: string, action: InstallResult['action']): InstallResult {
    return { action, hookPath, version: this._version };
  }

  /**
   * Loads the post-merge hook template from the configured template directory.
   */
  private _loadTemplate(): string {
    const templatePath = this._path.join(this._templateDir, 'post-merge.sh');
    return textDecode(this._fs.readFileSync(templatePath));
  }

  /**
   * Replaces version placeholders in the template with the actual version string.
   */
  private _stampVersion(template: string): string {
    return template.replaceAll(VERSION_PLACEHOLDER, this._version);
  }

  /**
   * Resolves the hooks directory, respecting core.hooksPath and custom git-dir config.
   */
  private async _resolveHooksDir(repoPath: string): Promise<string> {
    return await this._hookPathPort.resolveHooksDir(repoPath);
  }

  /**
   * Resolves the full path to the post-merge hook file.
   */
  private async _resolveHookPath(repoPath: string): Promise<string> {
    const hooksDir = await this._resolveHooksDir(repoPath);
    return this._path.join(hooksDir, 'post-merge');
  }

  /**
   * Reads a file, returning null if it does not exist or cannot be read.
   */
  private _readFile(filePath: string): Uint8Array | null {
    try {
      return this._fs.readFileSync(filePath);
    } catch {
      return null;
    }
  }

  /**
   * Creates the directory if it does not already exist.
   */
  private _ensureDir(dirPath: string): void {
    if (!this._fs.existsSync(dirPath)) {
      this._fs.mkdirSync(dirPath, { recursive: true });
    }
  }
}

/** The text that a strategy edits. A hook that is not text would not keep its bytes. */
function requireText(hookPath: string, strategy: InstallStrategy, { text }: ExistingHook): string {
  if (text === null) {
    throw hookWouldBeLost(hookPath, strategy, 'not-text');
  }
  return text;
}

/** The refusal of a strategy that would lose or damage what another owner wrote. */
function hookWouldBeLost(hookPath: string, strategy: InstallStrategy, existing: string): WarpError {
  return new WarpError(
    `The strategy '${strategy}' would lose or damage the hook at ${hookPath} (${existing})`,
    HookErrorCodes.E_HOOK_WOULD_BE_LOST,
    { context: { hookPath, strategy, existing } },
  );
}

/**
 * Strips the shebang line from hook content.
 *
 * @param content - Hook file content
 * @returns Content without the shebang line
 */
function stripShebang(content: string): string {
  const lines = content.split('\n');
  if (lines[0] !== undefined && lines[0].startsWith('#!')) {
    return lines.slice(1).join('\n');
  }
  return content;
}
