/** Edit-command handlers for the media library: favourites, tags, collections, remove/restore. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { appError } from '../../shared/errors';
import type { DerivedKind } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { Db } from '../db/sqlite';
import type { CommandHandler } from '../project/command-handler';
import { mediaInUse } from '../timeline/timeline-repository';
import {
  addToCollection,
  collectionMediaIds,
  deleteCollection,
  deleteMedia,
  findCollectionByName,
  getCollection,
  getMediaRecord,
  getStyleProfile,
  getTags,
  insertCollection,
  insertMedia,
  isFavourite,
  listDerived,
  mediaCollectionIds,
  mediaExists,
  normaliseTags,
  removeFromCollection,
  renameCollection,
  setDisplayName,
  setDerived,
  setFavourite,
  setLanguage,
  setStyleProfile,
  setTags,
} from './media-repository';

function requireMedia(db: Db, mediaIds: readonly string[]): Result<void> {
  const missing = mediaIds.filter((id) => !mediaExists(db, id));
  return missing.length === 0
    ? ok(undefined)
    : err(appError('NOT_FOUND', `${String(missing.length)} media item(s) no longer exist`));
}

function requireCollection(db: Db, collectionId: string): Result<void> {
  return getCollection(db, collectionId) === undefined
    ? err(appError('NOT_FOUND', 'That collection no longer exists'))
    : ok(undefined);
}

function requireUniqueName(db: Db, name: string, exceptId?: string): Result<void> {
  const existing = findCollectionByName(db, name);
  return existing !== undefined && existing !== exceptId
    ? err(appError('VALIDATION', `A collection named "${name}" already exists`))
    : ok(undefined);
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export const setFavouriteHandler: CommandHandler<'media.setFavourite'> = {
  validate: (db, command) =>
    requireMedia(
      db,
      command.changes.map((change) => change.mediaId),
    ),
  isNoOp: (db, command) =>
    command.changes.every((change) => isFavourite(db, change.mediaId) === change.favourite),
  invert: (db, command) => ({
    type: 'media.setFavourite',
    changes: command.changes.map((change) => ({
      mediaId: change.mediaId,
      favourite: isFavourite(db, change.mediaId),
    })),
  }),
  execute: (db, command) => {
    for (const change of command.changes) {
      setFavourite(db, change.mediaId, change.favourite);
    }
  },
};

export const setLanguageHandler: CommandHandler<'media.setLanguage'> = {
  validate: (db, command) =>
    requireMedia(
      db,
      command.changes.map((change) => change.mediaId),
    ),
  isNoOp: (db, command) =>
    command.changes.every(
      (change) => getMediaRecord(db, change.mediaId)?.language === change.language,
    ),
  invert: (db, command) => ({
    type: 'media.setLanguage',
    changes: command.changes.map((change) => ({
      mediaId: change.mediaId,
      language: getMediaRecord(db, change.mediaId)?.language ?? 'auto',
    })),
  }),
  execute: (db, command) => {
    for (const change of command.changes) {
      setLanguage(db, change.mediaId, change.language);
    }
  },
};

export const renameMediaHandler: CommandHandler<'media.rename'> = {
  validate: (db, command) => requireMedia(db, [command.mediaId]),
  isNoOp: (db, command) => getMediaRecord(db, command.mediaId)?.displayName === command.name,
  invert: (db, command) => ({
    type: 'media.rename',
    mediaId: command.mediaId,
    name: getMediaRecord(db, command.mediaId)?.displayName ?? null,
  }),
  execute: (db, command) => {
    setDisplayName(db, command.mediaId, command.name);
  },
};

export const setTagsHandler: CommandHandler<'media.setTags'> = {
  validate: (db, command) =>
    requireMedia(
      db,
      command.changes.map((change) => change.mediaId),
    ),
  isNoOp: (db, command) =>
    command.changes.every((change) =>
      sameSet(getTags(db, change.mediaId), normaliseTags(change.tags)),
    ),
  invert: (db, command) => ({
    type: 'media.setTags',
    changes: command.changes.map((change) => ({
      mediaId: change.mediaId,
      tags: getTags(db, change.mediaId),
    })),
  }),
  execute: (db, command) => {
    for (const change of command.changes) {
      setTags(db, change.mediaId, change.tags);
    }
  },
};

export const createCollectionHandler: CommandHandler<'collection.create'> = {
  validate: (db, command) => {
    if (getCollection(db, command.collectionId) !== undefined) {
      return err(appError('VALIDATION', 'Collection id already in use'));
    }
    const unique = requireUniqueName(db, command.name);
    return unique.ok ? requireMedia(db, command.mediaIds) : unique;
  },
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'collection.delete', collectionId: command.collectionId }),
  execute: (db, command) => {
    insertCollection(db, command.collectionId, command.name);
    addToCollection(db, command.collectionId, command.mediaIds);
  },
};

export const deleteCollectionHandler: CommandHandler<'collection.delete'> = {
  validate: (db, command) => requireCollection(db, command.collectionId),
  isNoOp: () => false,
  invert: (db, command) => ({
    type: 'collection.create',
    collectionId: command.collectionId,
    name: getCollection(db, command.collectionId)?.name ?? 'Collection',
    mediaIds: collectionMediaIds(db, command.collectionId),
  }),
  execute: (db, command) => {
    deleteCollection(db, command.collectionId);
  },
};

export const renameCollectionHandler: CommandHandler<'collection.rename'> = {
  validate: (db, command) => {
    const exists = requireCollection(db, command.collectionId);
    return exists.ok ? requireUniqueName(db, command.name, command.collectionId) : exists;
  },
  isNoOp: (db, command) => getCollection(db, command.collectionId)?.name === command.name,
  invert: (db, command) => ({
    type: 'collection.rename',
    collectionId: command.collectionId,
    name: getCollection(db, command.collectionId)?.name ?? command.name,
  }),
  execute: (db, command) => {
    renameCollection(db, command.collectionId, command.name);
  },
};

function newMembers(db: Db, collectionId: string, mediaIds: readonly string[]): string[] {
  const current = new Set(collectionMediaIds(db, collectionId));
  return [...new Set(mediaIds)].filter((id) => !current.has(id));
}

function existingMembers(db: Db, collectionId: string, mediaIds: readonly string[]): string[] {
  const current = new Set(collectionMediaIds(db, collectionId));
  return [...new Set(mediaIds)].filter((id) => current.has(id));
}

export const addToCollectionHandler: CommandHandler<'collection.addMedia'> = {
  validate: (db, command) => {
    const exists = requireCollection(db, command.collectionId);
    return exists.ok ? requireMedia(db, command.mediaIds) : exists;
  },
  isNoOp: (db, command) => newMembers(db, command.collectionId, command.mediaIds).length === 0,
  invert: (db, command) => ({
    type: 'collection.removeMedia',
    collectionId: command.collectionId,
    mediaIds: newMembers(db, command.collectionId, command.mediaIds),
  }),
  execute: (db, command) => {
    addToCollection(db, command.collectionId, command.mediaIds);
  },
};

export const removeFromCollectionHandler: CommandHandler<'collection.removeMedia'> = {
  validate: (db, command) => requireCollection(db, command.collectionId),
  isNoOp: (db, command) => existingMembers(db, command.collectionId, command.mediaIds).length === 0,
  invert: (db, command) => ({
    type: 'collection.addMedia',
    collectionId: command.collectionId,
    mediaIds: existingMembers(db, command.collectionId, command.mediaIds),
  }),
  execute: (db, command) => {
    removeFromCollection(db, command.collectionId, command.mediaIds);
  },
};

export const removeMediaHandler: CommandHandler<'media.remove'> = {
  validate: (db, command) => {
    const exists = requireMedia(db, command.mediaIds);
    if (!exists.ok) {
      return exists;
    }
    const used = mediaInUse(db, command.mediaIds).length;
    return used === 0
      ? ok(undefined)
      : err(
          appError(
            'VALIDATION',
            `${String(used)} of these item(s) are used in the timeline. Delete their clips first.`,
          ),
        );
  },
  isNoOp: () => false,
  invert: (db, command) => ({
    type: 'media.restore',
    items: command.mediaIds.flatMap((id) => {
      const record = getMediaRecord(db, id);
      return record === undefined
        ? []
        : [
            {
              record,
              tags: getTags(db, id),
              collectionIds: mediaCollectionIds(db, id),
              styleProfile: getStyleProfile(db, id) ?? null,
              derived: listDerived(db, id).map((row) => ({
                kind: row.kind,
                status: row.status,
                file: row.file,
                error: row.error,
              })),
            },
          ];
    }),
  }),
  execute: (db, command) => {
    for (const id of command.mediaIds) {
      deleteMedia(db, id); // cascades tags, collection membership, derived rows
    }
  },
};

/**
 * Restoring needs the project folder to check whether cached files survived; anything missing is
 * marked pending so the media service regenerates it (proxies are only recreated on request).
 */
export function restoreMediaHandler(projectDir: () => string): CommandHandler<'media.restore'> {
  return {
    validate: (db, command) => {
      const clash = command.items.find((item) => mediaExists(db, item.record.id));
      return clash === undefined
        ? ok(undefined)
        : err(appError('VALIDATION', `"${clash.record.fileName}" is already in the project`));
    },
    isNoOp: () => false,
    invert: (_db, command) => ({
      type: 'media.remove',
      mediaIds: command.items.map((item) => item.record.id),
    }),
    execute: (db, command) => {
      for (const item of command.items) {
        insertMedia(db, item.record);
        setTags(db, item.record.id, item.tags);
        for (const collectionId of item.collectionIds) {
          if (getCollection(db, collectionId) !== undefined) {
            addToCollection(db, collectionId, [item.record.id]);
          }
        }
        const profile = item.styleProfile ?? null;
        if (profile !== null) {
          setStyleProfile(db, item.record.id, profile);
        }
        for (const asset of item.derived) {
          const fileExists = asset.file !== null && existsSync(join(projectDir(), asset.file));
          const kind: DerivedKind = asset.kind;
          // An analysis is only ready with its profile (re-analyse if the profile wasn't kept).
          const usable = fileExists && (kind !== 'analysis' || profile !== null);
          if (asset.status === 'ready' && !usable) {
            if (kind !== 'proxy') {
              setDerived(db, item.record.id, kind, 'pending', null, null);
            }
          } else {
            setDerived(db, item.record.id, kind, asset.status, asset.file, asset.error);
          }
        }
      }
    },
  };
}
