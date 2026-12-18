/**
 * Edit commands. Every project mutation is one of these; the same schema will be the
 * basis of the AI tool schema later. Add new variants here — the label table below and the
 * handler table in main/project/edit-engine.ts will then fail to compile until they handle them.
 */
import { TranscriptionLanguageSchema } from '../transcription';
import { z } from 'zod';

import {
  CollectionNameSchema,
  DERIVED_KINDS,
  DERIVED_STATUSES,
  DisplayNameSchema,
  MediaRecordSchema,
  TagSchema,
} from '../model/media';
import { ProjectNameSchema } from '../model/project';
import { RecipeSchema, StoredRecipeSchema } from '../model/recipe';
import { StyleProfileSchema } from '../model/style-profile';
import {
  GenerateSequenceCommandSchema,
  RestoreSequenceCommandSchema,
  RestoreTimelineCommandSchema,
  USER_SEQUENCE_COMMAND_SCHEMAS,
  USER_TIMELINE_COMMAND_SCHEMAS,
} from './timeline-commands';

const MAX_BATCH = 10_000;

const MediaIds = z.array(z.uuid()).min(1).max(MAX_BATCH).readonly();

export const RenameProjectCommandSchema = z
  .object({ type: z.literal('project.rename'), name: ProjectNameSchema })
  .readonly();

export const SetFavouriteCommandSchema = z
  .object({
    type: z.literal('media.setFavourite'),
    changes: z
      .array(z.object({ mediaId: z.uuid(), favourite: z.boolean() }).readonly())
      .min(1)
      .max(MAX_BATCH)
      .readonly(),
  })
  .readonly();

/** What clips are spoken in, for transcription (several at once). */
export const SetLanguageCommandSchema = z
  .object({
    type: z.literal('media.setLanguage'),
    changes: z
      .array(z.object({ mediaId: z.uuid(), language: TranscriptionLanguageSchema }).readonly())
      .min(1)
      .max(MAX_BATCH)
      .readonly(),
  })
  .readonly();

/** Names an item in the app (null: back to its file name). The file is never renamed. */
export const RenameMediaCommandSchema = z
  .object({
    type: z.literal('media.rename'),
    mediaId: z.uuid(),
    name: DisplayNameSchema.nullable(),
  })
  .readonly();

export const SetTagsCommandSchema = z
  .object({
    type: z.literal('media.setTags'),
    changes: z
      .array(
        z
          .object({
            mediaId: z.uuid(),
            /** The complete tag set for this item (set semantics make undo exact). */
            tags: z.array(TagSchema).max(100).readonly(),
          })
          .readonly(),
      )
      .min(1)
      .max(MAX_BATCH)
      .readonly(),
  })
  .readonly();

export const CreateCollectionCommandSchema = z
  .object({
    type: z.literal('collection.create'),
    collectionId: z.uuid(),
    name: CollectionNameSchema,
    mediaIds: z.array(z.uuid()).max(MAX_BATCH).readonly(),
  })
  .readonly();

export const DeleteCollectionCommandSchema = z
  .object({ type: z.literal('collection.delete'), collectionId: z.uuid() })
  .readonly();

export const RenameCollectionCommandSchema = z
  .object({
    type: z.literal('collection.rename'),
    collectionId: z.uuid(),
    name: CollectionNameSchema,
  })
  .readonly();

export const AddToCollectionCommandSchema = z
  .object({ type: z.literal('collection.addMedia'), collectionId: z.uuid(), mediaIds: MediaIds })
  .readonly();

export const RemoveFromCollectionCommandSchema = z
  .object({
    type: z.literal('collection.removeMedia'),
    collectionId: z.uuid(),
    mediaIds: MediaIds,
  })
  .readonly();

export const CreateRecipeCommandSchema = z
  .object({ type: z.literal('recipe.create'), recipeId: z.uuid(), recipe: RecipeSchema })
  .readonly();

/** Replaces a recipe's contents (whole-recipe semantics keep undo exact). */
export const UpdateRecipeCommandSchema = z
  .object({ type: z.literal('recipe.update'), recipeId: z.uuid(), recipe: RecipeSchema })
  .readonly();

export const DeleteRecipeCommandSchema = z
  .object({ type: z.literal('recipe.delete'), recipeId: z.uuid() })
  .readonly();

/** Internal inverse of recipe.delete (keeps the original creation time). */
export const RestoreRecipeCommandSchema = z
  .object({ type: z.literal('recipe.restore'), stored: StoredRecipeSchema })
  .readonly();

/** Removes items from the project (never touches files). Sent by main after confirmation. */
export const RemoveMediaCommandSchema = z
  .object({ type: z.literal('media.remove'), mediaIds: MediaIds })
  .readonly();

/**
 * Internal inverse of media.remove: re-inserts complete records. Never accepted from the renderer
 * (it carries file paths) — see UserEditCommandSchema.
 */
export const RestoreMediaCommandSchema = z
  .object({
    type: z.literal('media.restore'),
    items: z
      .array(
        z
          .object({
            record: MediaRecordSchema,
            tags: z.array(z.string()).readonly(),
            collectionIds: z.array(z.uuid()).readonly(),
            /** A reference's measured profile (absent in history written before references existed). */
            styleProfile: StyleProfileSchema.nullable().optional(),
            derived: z
              .array(
                z
                  .object({
                    kind: z.enum(DERIVED_KINDS),
                    status: z.enum(DERIVED_STATUSES),
                    file: z.string().nullable(),
                    error: z.string().nullable(),
                  })
                  .readonly(),
              )
              .readonly(),
          })
          .readonly(),
      )
      .min(1)
      .readonly(),
  })
  .readonly();

const USER_COMMAND_SCHEMAS = [
  RenameProjectCommandSchema,
  SetFavouriteCommandSchema,
  SetLanguageCommandSchema,
  RenameMediaCommandSchema,
  SetTagsCommandSchema,
  CreateCollectionCommandSchema,
  DeleteCollectionCommandSchema,
  RenameCollectionCommandSchema,
  AddToCollectionCommandSchema,
  RemoveFromCollectionCommandSchema,
  ...USER_TIMELINE_COMMAND_SCHEMAS,
  ...USER_SEQUENCE_COMMAND_SCHEMAS,
  CreateRecipeCommandSchema,
  UpdateRecipeCommandSchema,
  DeleteRecipeCommandSchema,
] as const;

/** Commands the renderer may send through `edit:apply`. */
export const UserEditCommandSchema = z.discriminatedUnion('type', USER_COMMAND_SCHEMAS);
export type UserEditCommand = z.infer<typeof UserEditCommandSchema>;

/** Every command the edit engine understands (user commands + main-only commands). */
export const EditCommandSchema = z.discriminatedUnion('type', [
  ...USER_COMMAND_SCHEMAS,
  RemoveMediaCommandSchema,
  RestoreMediaCommandSchema,
  RestoreTimelineCommandSchema,
  RestoreSequenceCommandSchema,
  RestoreRecipeCommandSchema,
  GenerateSequenceCommandSchema,
]);
export type EditCommand = z.infer<typeof EditCommandSchema>;

export const EDIT_ORIGINS = ['user', 'ai'] as const;
export type EditOrigin = (typeof EDIT_ORIGINS)[number];

export type EditCommandType = EditCommand['type'];

/** Maps each command type to its variant, e.g. EditCommandOf<'project.rename'>. */
export type EditCommandOf<T extends EditCommandType> = Extract<EditCommand, { type: T }>;

/** Short human labels for menus and history ("Undo Rename Project"). Missing type = compile error. */
const COMMAND_LABELS: Readonly<Record<EditCommandType, string>> = {
  'project.rename': 'Rename Project',
  'media.setFavourite': 'Favourite',
  'media.setLanguage': 'Transcription Language',
  'media.rename': 'Rename Media',
  'media.setTags': 'Edit Tags',
  'collection.create': 'New Collection',
  'collection.delete': 'Delete Collection',
  'collection.rename': 'Rename Collection',
  'collection.addMedia': 'Add to Collection',
  'collection.removeMedia': 'Remove from Collection',
  'media.remove': 'Remove Media',
  'media.restore': 'Restore Media',
  'timeline.addClips': 'Add to Timeline',
  'timeline.place': 'Fill Slots',
  'clip.transform': 'Transform',
  'clip.colour': 'Colour',
  'clip.opacity': 'Opacity',
  'clip.transition': 'Transition',
  'clip.speed': 'Speed',
  'clip.effects': 'Effects',
  'clip.audio': 'Sound',
  'clip.person': 'Person Mask',
  'timeline.cutRanges': 'Tighten Speech',
  'timeline.roll': 'Roll',
  'timeline.slip': 'Slip',
  'text.add': 'Add Text',
  'text.update': 'Edit Text',
  'text.remove': 'Delete Text',
  'timeline.move': 'Move Clips',
  'timeline.trim': 'Trim',
  'timeline.split': 'Split',
  'timeline.delete': 'Delete Clips',
  'timeline.setLink': 'Link Clips',
  'track.add': 'Add Track',
  'track.remove': 'Remove Track',
  'track.update': 'Change Track',
  'timeline.restore': 'Restore Timeline',
  'marker.add': 'Add Marker',
  'marker.update': 'Change Marker',
  'marker.remove': 'Remove Marker',
  'sequence.create': 'New Sequence',
  'sequence.update': 'Sequence Settings',
  'sequence.delete': 'Delete Sequence',
  'sequence.restore': 'Restore Sequence',
  'recipe.create': 'New Recipe',
  'recipe.update': 'Edit Recipe',
  'recipe.delete': 'Delete Recipe',
  'recipe.restore': 'Restore Recipe',
  'sequence.generate': 'Generate from Recipe',
};

export function describeCommand(command: EditCommand): string {
  return COMMAND_LABELS[command.type];
}
