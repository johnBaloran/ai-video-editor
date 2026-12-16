/**
 * Owns the open project (the single source of truth). Electron-free so it
 * can be tested in plain Node; dialogs live in the IPC layer.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { backup } from 'node:sqlite';

import type { EditOrigin } from '../../shared/commands/edit-command';
import { appError, toAppError } from '../../shared/errors';
import { DEFAULT_PROJECT_SETTINGS, ProjectNameSchema } from '../../shared/model/project';
import type { ProjectSnapshot } from '../../shared/model/project';
import type { StoredRecipe } from '../../shared/model/recipe';
import type { TimelineSnapshot } from '../../shared/model/timeline';
import { listStored } from '../recipes/recipe-repository';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { AppStore } from '../app-store';
import { PROJECT_MIGRATIONS } from '../db/migrations';
import { checkSupportedVersion, migrate } from '../db/migrate';
import { getUserVersion, openDatabase } from '../db/sqlite';
import type { Db } from '../db/sqlite';
import { applyEdit, redo, undo } from './edit-engine';
import type { EditTarget } from './edit-engine';
import {
  BACKUPS_DIR,
  backupFileName,
  ensureProjectDirs,
  isProjectDir,
  isUsableNewProjectDir,
  MAX_BACKUPS,
  projectDbPath,
  resolveProjectDir,
} from './project-files';
import { ensureDefaultSequence, timelineSnapshot } from '../timeline/timeline-repository';
import { insertProject, readHistoryState, readProject } from './project-repository';

interface OpenProject {
  readonly dir: string;
  readonly db: Db;
}

export type ProjectListener = (snapshot: ProjectSnapshot | null) => void;

export class ProjectService {
  private current: OpenProject | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly appStore: AppStore,
    private readonly onChange: ProjectListener,
  ) {}

  /** Serialises operations so two IPC calls can never interleave on the same project. */
  private exclusive<T>(operation: () => Promise<Result<T>>): Promise<Result<T>> {
    const run = this.queue.then(operation, operation);
    this.queue = run.catch(() => undefined);
    return run.then(
      (result) => result,
      (caught: unknown) => err(toAppError(caught)),
    );
  }

  snapshot(): ProjectSnapshot | null {
    if (this.current === null) {
      return null;
    }
    const { dir, db } = this.current;
    const record = readProject(db);
    return {
      id: record.id,
      path: dir,
      name: record.name,
      schemaVersion: getUserVersion(db),
      createdAt: record.createdAt,
      settings: record.settings,
      history: readHistoryState(db),
    };
  }

  /** Every sequence of the open project (the renderer's read-only timeline mirror). */
  timeline(): TimelineSnapshot {
    return this.current === null ? { sequences: [] } : timelineSnapshot(this.current.db);
  }

  /** The open project's recipes. */
  recipes(): StoredRecipe[] {
    return this.current === null ? [] : listStored(this.current.db, 'recipes');
  }

  currentDir(): string | null {
    return this.current?.dir ?? null;
  }

  /**
   * The open project, but only if it is still `expectedDir` — background jobs use this so they
   * never write into a project that was closed or switched while they ran.
   */
  /**
   * The open project, if it's still the one in `expectedDir` and its folder is still there — work
   * started earlier never writes into a folder that has since been moved, renamed or closed.
   */
  targetFor(expectedDir: string): EditTarget | null {
    return this.current !== null && this.current.dir === expectedDir && isProjectDir(expectedDir)
      ? this.current
      : null;
  }

  /**
   * Closes the project if its folder was moved or renamed outside the app (it would otherwise
   * keep writing to the old path). Returns the closed project's name.
   */
  closeIfMoved(): Promise<Result<string | null>> {
    return this.exclusive(() => {
      const current = this.current;
      if (current === null || isProjectDir(current.dir)) {
        return Promise.resolve(ok(null));
      }
      const name = basename(current.dir);
      current.db.close();
      this.current = null;
      this.appStore.removeRecent(current.dir);
      this.onChange(null);
      return Promise.resolve(ok(name));
    });
  }

  currentTarget(): EditTarget | null {
    return this.current;
  }

  create(targetDir: string, now: Date = new Date()): Promise<Result<ProjectSnapshot>> {
    return this.exclusive(() => {
      const dir = resolve(targetDir);
      const name = ProjectNameSchema.safeParse(basename(dir));
      if (!name.success) {
        return Promise.resolve(err(appError('VALIDATION', 'Choose a name for the project folder')));
      }
      if (!isUsableNewProjectDir(dir)) {
        return Promise.resolve(
          err(
            appError(
              'VALIDATION',
              `"${basename(dir)}" already exists and isn't empty. Choose a new name or an empty folder.`,
            ),
          ),
        );
      }
      mkdirSync(dir, { recursive: true });
      ensureProjectDirs(dir);
      const db = openDatabase(projectDbPath(dir));
      const migrated = migrate(db, PROJECT_MIGRATIONS, 'project');
      if (!migrated.ok) {
        db.close();
        return Promise.resolve(migrated);
      }
      insertProject(db, {
        id: randomUUID(),
        name: name.data,
        createdAt: now.toISOString(),
        settings: DEFAULT_PROJECT_SETTINGS,
      });
      ensureDefaultSequence(db, DEFAULT_PROJECT_SETTINGS, now);
      return Promise.resolve(ok(this.activate(dir, db)));
    });
  }

  open(selectedPath: string): Promise<Result<ProjectSnapshot>> {
    return this.exclusive(async () => {
      const dir = resolve(resolveProjectDir(selectedPath));
      if (this.current?.dir === dir) {
        const snapshot = this.snapshot();
        if (snapshot !== null) {
          this.appStore.touchRecent(dir, snapshot.name);
          return ok(snapshot);
        }
      }
      if (!isProjectDir(dir)) {
        return err(appError('NOT_FOUND', `No project found in "${basename(dir)}".`));
      }
      const db = openDatabase(projectDbPath(dir));
      try {
        const supported = checkSupportedVersion(db, PROJECT_MIGRATIONS, 'project');
        if (!supported.ok) {
          db.close();
          return supported;
        }
        ensureProjectDirs(dir);
        await backupProject(db, dir);
        const migrated = migrate(db, PROJECT_MIGRATIONS, 'project');
        if (!migrated.ok) {
          db.close();
          return migrated;
        }
        // Validates the project record before switching; projects made before sequences existed get one.
        ensureDefaultSequence(db, readProject(db).settings);
      } catch (caught) {
        db.close();
        throw caught;
      }
      return ok(this.activate(dir, db));
    });
  }

  /** Copies the project database into a new folder and switches to the copy. */
  saveAs(targetDir: string): Promise<Result<ProjectSnapshot>> {
    return this.exclusive(async () => {
      const current = this.current;
      if (current === null) {
        return err(appError('VALIDATION', 'No project is open'));
      }
      const dir = resolve(targetDir);
      if (!isUsableNewProjectDir(dir)) {
        return err(appError('VALIDATION', `"${basename(dir)}" already exists and isn't empty.`));
      }
      mkdirSync(dir, { recursive: true });
      ensureProjectDirs(dir);
      await backup(current.db, projectDbPath(dir));
      const db = openDatabase(projectDbPath(dir));
      return ok(this.activate(dir, db));
    });
  }

  close(): Promise<Result<null>> {
    return this.exclusive(() => {
      if (this.current !== null) {
        this.current.db.close();
        this.current = null;
        this.onChange(null);
      }
      return Promise.resolve(ok(null));
    });
  }

  /** Synchronous close for app shutdown (the queue is bypassed because the app is exiting). */
  shutdown(): void {
    this.current?.db.close();
    this.current = null;
  }

  applyEdit(
    command: unknown,
    origin: EditOrigin,
    label?: string,
  ): Promise<Result<ProjectSnapshot>> {
    return this.mutate((target) => applyEdit(target, command, origin, label));
  }

  undo(): Promise<Result<ProjectSnapshot>> {
    return this.mutate((target) => undo(target));
  }

  redo(): Promise<Result<ProjectSnapshot>> {
    return this.mutate((target) => redo(target));
  }

  private mutate(
    operation: (target: EditTarget) => Result<unknown>,
  ): Promise<Result<ProjectSnapshot>> {
    return this.exclusive(() => {
      const current = this.current;
      if (current === null) {
        return Promise.resolve(err(appError('VALIDATION', 'No project is open')));
      }
      const before = readProject(current.db).name;
      const result = operation(current);
      if (!result.ok) {
        return Promise.resolve(result);
      }
      return Promise.resolve(ok(this.publish(this.folderFollowsName(current, before))));
    });
  }

  /**
   * After the project is renamed (or the rename is undone), its folder takes the new name — if it
   * had the old one and nothing else has the new one. Otherwise the folder keeps its name.
   */
  private folderFollowsName(current: OpenProject, before: string): OpenProject {
    const name = readProject(current.db).name;
    const target = join(dirname(current.dir), name);
    if (name === before || basename(current.dir) !== before || existsSync(target)) {
      return current;
    }
    current.db.close();
    let dir = current.dir;
    try {
      renameSync(current.dir, target);
      dir = target;
    } catch {
      // The folder couldn't be renamed (in use, permissions): it keeps its old name.
    }
    const project: OpenProject = { dir, db: openDatabase(projectDbPath(dir)) };
    this.current = project;
    if (dir !== current.dir) {
      this.appStore.removeRecent(current.dir);
    }
    return project;
  }

  private activate(dir: string, db: Db): ProjectSnapshot {
    if (this.current !== null) {
      this.current.db.close();
    }
    const project: OpenProject = { dir, db };
    this.current = project;
    return this.publish(project);
  }

  private publish(project: OpenProject): ProjectSnapshot {
    const snapshot = this.snapshot();
    if (snapshot === null) {
      throw new Error('Project disappeared while publishing');
    }
    if (project.dir === this.current?.dir) {
      this.appStore.touchRecent(project.dir, snapshot.name);
    }
    this.onChange(snapshot);
    return snapshot;
  }
}

/** Writes a consistent copy of project.sqlite into backups/ and keeps the newest MAX_BACKUPS. */
export async function backupProject(db: Db, dir: string, now: Date = new Date()): Promise<string> {
  const backupsDir = join(dir, BACKUPS_DIR);
  mkdirSync(backupsDir, { recursive: true });
  const target = join(backupsDir, backupFileName(now));
  await backup(db, target);
  const backups = readdirSync(backupsDir)
    .filter((file) => file.startsWith('project-') && file.endsWith('.sqlite'))
    .sort();
  for (const old of backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS))) {
    rmSync(join(backupsDir, old), { force: true });
  }
  return target;
}
