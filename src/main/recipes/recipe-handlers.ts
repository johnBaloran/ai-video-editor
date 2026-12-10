/** Edit-command handlers for recipes: whole-recipe semantics, so every inverse is exact. */
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { Db } from '../db/sqlite';
import type { CommandHandler } from '../project/command-handler';
import { deleteStored, getStored, insertStored, updateStored } from './recipe-repository';

function requireRecipe(db: Db, id: string): Result<void> {
  return getStored(db, 'recipes', id) === undefined
    ? err(appError('NOT_FOUND', 'That recipe no longer exists'))
    : ok(undefined);
}

function requireNew(db: Db, id: string): Result<void> {
  return getStored(db, 'recipes', id) === undefined
    ? ok(undefined)
    : err(appError('VALIDATION', 'That recipe already exists'));
}

function current(db: Db, id: string): NonNullable<ReturnType<typeof getStored>> {
  const stored = getStored(db, 'recipes', id);
  if (stored === undefined) {
    throw new Error('Recipe vanished after validation');
  }
  return stored;
}

export const createRecipeHandler: CommandHandler<'recipe.create'> = {
  validate: (db, command) => requireNew(db, command.recipeId),
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'recipe.delete', recipeId: command.recipeId }),
  execute: (db, command) => {
    insertStored(db, 'recipes', {
      id: command.recipeId,
      recipe: command.recipe,
      createdAt: new Date().toISOString(),
    });
  },
};

export const updateRecipeHandler: CommandHandler<'recipe.update'> = {
  validate: (db, command) => requireRecipe(db, command.recipeId),
  isNoOp: (db, command) =>
    JSON.stringify(current(db, command.recipeId).recipe) === JSON.stringify(command.recipe),
  invert: (db, command) => ({
    type: 'recipe.update',
    recipeId: command.recipeId,
    recipe: current(db, command.recipeId).recipe,
  }),
  execute: (db, command) => {
    updateStored(db, 'recipes', command.recipeId, command.recipe);
  },
};

export const deleteRecipeHandler: CommandHandler<'recipe.delete'> = {
  validate: (db, command) => requireRecipe(db, command.recipeId),
  isNoOp: () => false,
  invert: (db, command) => ({ type: 'recipe.restore', stored: current(db, command.recipeId) }),
  execute: (db, command) => {
    deleteStored(db, 'recipes', command.recipeId);
  },
};

export const restoreRecipeHandler: CommandHandler<'recipe.restore'> = {
  validate: (db, command) => requireNew(db, command.stored.id),
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'recipe.delete', recipeId: command.stored.id }),
  execute: (db, command) => {
    insertStored(db, 'recipes', command.stored);
  },
};
