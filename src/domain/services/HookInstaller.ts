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
  statSync(path: string): { readonly mode: number };
  existsSync(path: string): boolean;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

/** The mode of a hook file that git-warp creates. */
const NEW_HOOK_MODE = 0o755;
/** Without this bit, the owner of a file cannot write to it. */
const OWNER_WRITE = 0o200;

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

/** The new text of an existing hook, and the action that a change reports. */
type HookEdit = Readonly<{ content: string; action: InstallResult['action'] }>;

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
  private readonly _hostHasExecutableBits: boolean;

  /**
   * Creates a new HookInstaller.
   */
  constructor({
    fs,
    hookPathPort,
    version,
    templateDir,
    path,
    hostHasExecutableBits,
  }: {
    fs: FsAdapter;
    hookPathPort: HookPathPort;
    version: string;
    templateDir: string;
    path: PathUtils;
    /** `false` for a host whose files have no executable bit, as Windows. */
    hostHasExecutableBits: boolean;
  }) {
    this._fs = fs;
    this._hookPathPort = hookPathPort;
    this._templateDir = templateDir;
    this._version = version;
    this._path = path;
    this._hostHasExecutableBits = hostHasExecutableBits;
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
   * keeps those bytes in the hook, copies them to a backup, or refuses and writes nothing (#1656, #1658). None
   * switches on a hook of another owner that is not executable, and none opens a hook to more readers.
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

  /** The hook file, or `null` when there is none. A hook that cannot be read is refused: nothing could keep it. */
  private _existingHook(hookPath: string, strategy: InstallStrategy): ExistingHook | null {
    const bytes = this._readFile(hookPath);
    if (bytes !== null) {
      const { mode } = this._fs.statSync(hookPath);
      return new ExistingHook(bytes, { mode, hostHasExecutableBits: this._hostHasExecutableBits });
    }
    if (this._fs.existsSync(hookPath)) {
      throw hookWouldBeLost(hookPath, strategy, 'unreadable');
    }
    return null;
  }

  /** Writes a fresh hook file, only where there is no file. */
  private _freshInstall(hookPath: string, stamped: string, existing: ExistingHook | null): InstallResult {
    if (existing !== null) {
      throw hookWouldBeLost(hookPath, 'install', existing.kind === 'none' ? 'empty' : existing.kind);
    }
    return this._create(hookPath, stamped, 'installed');
  }

  /** Upgrades the part of git-warp in an existing hook, and leaves the rest as it is. */
  private _upgradeInstall(hookPath: string, stamped: string, existing: ExistingHook | null): InstallResult {
    if (existing === null) {
      return this._create(hookPath, stamped, 'upgraded');
    }
    const upgraded = upgradedText(hookPath, stamped, existing);
    // Only a hook that git-warp wrote alone may be switched on.
    if (upgraded !== stamped) {
      requireExecutable(hookPath, 'upgrade', existing);
    }
    return this._edit(hookPath, existing, { content: upgraded, action: 'upgraded' });
  }

  /** Appends the part of git-warp to an existing hook. */
  private _appendInstall(hookPath: string, stamped: string, existing: ExistingHook | null): InstallResult {
    const body = stripShebang(stamped);
    if (existing === null) {
      return this._create(hookPath, ExistingHook.append('', body), 'appended');
    }
    const text = requireText(hookPath, 'append', existing);
    if (existing.kind !== 'none') {
      requireExecutable(hookPath, 'append', existing);
    }
    return this._edit(hookPath, existing, { content: ExistingHook.append(text, body), action: 'appended' });
  }

  /** Replaces an existing hook, after a copy of its bytes and its mode to a backup with a new name. */
  private _replaceInstall(hookPath: string, stamped: string, existing: ExistingHook | null): InstallResult {
    if (existing === null) {
      return this._create(hookPath, stamped, 'replaced');
    }
    if (existing.bytes.length === 0 || existing.text === stamped) {
      return this._edit(hookPath, existing, { content: stamped, action: 'replaced' });
    }
    const backupPath = this._freeBackupPath(hookPath);
    // The hook is still in place when this fails.
    this._writeNew(backupPath, existing.bytes, existing.mode);
    return { ...this._edit(hookPath, existing, { content: stamped, action: 'replaced' }), backupPath };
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

  private _create(hookPath: string, content: string, action: InstallResult['action']): InstallResult {
    this._ensureDir(this._path.resolve(hookPath, '..'));
    this._writeNew(hookPath, content, NEW_HOOK_MODE);
    return this._result(hookPath, action);
  }

  /** Writes a file that does not exist: `wx` fails when another process made it in the meantime. */
  private _writeNew(filePath: string, content: string | Uint8Array, mode: number): void {
    this._fs.writeFileSync(filePath, content, { mode, flag: 'wx' });
    // The umask can have removed bits.
    this._fs.chmodSync(filePath, mode);
  }

  /** Gives an existing hook this text and keeps its mode, but for the executable bits when it has none. */
  private _edit(hookPath: string, existing: ExistingHook, edit: HookEdit): InstallResult {
    const { content, action } = edit;
    const sameText = existing.text === content;
    if (!sameText) {
      this._overwrite(hookPath, content, existing.mode);
    }
    if (!existing.executable) {
      this._fs.chmodSync(hookPath, existing.executableMode);
    }
    return this._result(hookPath, sameText && existing.executable ? 'unchanged' : action);
  }

  /** Writes in place, which keeps the mode. A read-only hook is writable only during the write. */
  private _overwrite(hookPath: string, content: string, mode: number): void {
    if ((mode & OWNER_WRITE) !== 0) {
      this._fs.writeFileSync(hookPath, content);
      return;
    }
    this._fs.chmodSync(hookPath, mode | OWNER_WRITE);
    try {
      this._fs.writeFileSync(hookPath, content);
    } finally {
      this._fs.chmodSync(hookPath, mode);
    }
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

/** The text of the hook with the current part of git-warp in it. */
function upgradedText(hookPath: string, stamped: string, existing: ExistingHook): string {
  if (existing.kind === 'none') {
    return stamped;
  }
  if (existing.kind === 'foreign') {
    throw hookWouldBeLost(hookPath, 'upgrade', 'foreign');
  }
  const upgraded = ExistingHook.upgrade(requireText(hookPath, 'upgrade', existing), stamped);
  if (upgraded === null) {
    throw hookWouldBeLost(hookPath, 'upgrade', 'damaged-markers');
  }
  return upgraded;
}

/** Git does not run a hook that is not executable. Its owner can have switched it off, so git-warp does not switch it on. */
function requireExecutable(hookPath: string, strategy: InstallStrategy, { executable }: ExistingHook): void {
  if (!executable) {
    throw new WarpError(
      `The hook at ${hookPath} is not executable, so Git does not run it, and the strategy '${strategy}' does not switch it on. `
      + "To use the hook, make it executable (chmod +x) and try again. To put the hook of git-warp in its place, with a backup, use the strategy 'replace'.",
      HookErrorCodes.E_HOOK_NOT_EXECUTABLE,
      { context: { hookPath, strategy, existing: 'not-executable' } },
    );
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
