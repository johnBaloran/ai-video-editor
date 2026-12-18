import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { StoredRecipe } from '../../../../shared/model/recipe';
import { applyEdit } from '../../state/actions';
import { call, setRecipeDialog, useAppState } from '../../state/store';
import { RecipeEditor } from './RecipeEditor';

function slotSummary(stored: StoredRecipe): string {
  const { recipe } = stored;
  return `${String(recipe.slots.length)} slots · ${recipe.shape === 'footage' ? 'footage shape' : `${String(recipe.width)}×${String(recipe.height)}`}`;
}

/** This project's recipes, plus templates saved for every project. */
function RecipeLibrary(): ReactElement {
  const recipes = useAppState((state) => state.recipes);
  const [templates, setTemplates] = useState<readonly StoredRecipe[]>([]);
  const refresh = (): void => {
    void call('templates:list', {}).then((result) => {
      if (result.ok) {
        setTemplates(result.value);
      }
    });
  };
  useEffect(refresh, []);

  const row =
    'flex items-center gap-2 rounded px-2 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800';
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setRecipeDialog(null);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recipes"
        className="w-[520px] rounded-lg border border-neutral-700 bg-neutral-900 p-4 shadow-2xl"
      >
        <h2 className="mb-2 text-sm font-semibold text-neutral-100">Recipes in this project</h2>
        {recipes.length === 0 ? (
          <p className="mb-3 text-xs text-neutral-500">
            None yet. Analyse a reference, then choose “Make recipe” in its Inspector.
          </p>
        ) : (
          <ul className="mb-3">
            {recipes.map((stored) => (
              <li key={stored.id} className={row}>
                <span className="flex-1 truncate">{stored.recipe.name}</span>
                <span className="text-neutral-500">{slotSummary(stored)}</span>
                <button
                  type="button"
                  className="rounded px-2 py-0.5 text-sky-300 hover:bg-neutral-700"
                  onClick={() => {
                    setRecipeDialog({ kind: 'editor', recipeId: stored.id });
                  }}
                >
                  Open
                </button>
              </li>
            ))}
          </ul>
        )}
        <h2 className="mb-2 text-sm font-semibold text-neutral-100">Templates</h2>
        {templates.length === 0 ? (
          <p className="text-xs text-neutral-500">
            Save a recipe as a template to use it in every project.
          </p>
        ) : (
          <ul>
            {templates.map((template) => (
              <li key={template.id} className={row}>
                <span className="flex-1 truncate">{template.recipe.name}</span>
                <span className="text-neutral-500">{slotSummary(template)}</span>
                <button
                  type="button"
                  className="rounded px-2 py-0.5 text-sky-300 hover:bg-neutral-700"
                  onClick={() => {
                    const recipeId = crypto.randomUUID();
                    void applyEdit({
                      type: 'recipe.create',
                      recipeId,
                      recipe: template.recipe,
                    }).then((done) => {
                      if (done) {
                        setRecipeDialog({ kind: 'editor', recipeId });
                      }
                    });
                  }}
                >
                  Use
                </button>
                <button
                  type="button"
                  aria-label={`Delete template ${template.recipe.name}`}
                  className="rounded px-1.5 py-0.5 text-neutral-500 hover:text-red-300"
                  onClick={() => {
                    void call('templates:delete', { id: template.id }).then(refresh);
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 text-right">
          <button
            type="button"
            className="rounded px-3 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
            onClick={() => {
              setRecipeDialog(null);
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/** Whichever recipe dialog is open (the editor resets when the saved recipe changes, e.g. undo). */
export function RecipeDialogs(): ReactElement | null {
  const dialog = useAppState((state) => state.recipeDialog);
  const recipes = useAppState((state) => state.recipes);
  if (dialog === null) {
    return null;
  }
  if (dialog.kind === 'library') {
    return <RecipeLibrary />;
  }
  const stored = recipes.find((candidate) => candidate.id === dialog.recipeId);
  return stored === undefined ? null : (
    <RecipeEditor key={JSON.stringify(stored.recipe)} stored={stored} />
  );
}
