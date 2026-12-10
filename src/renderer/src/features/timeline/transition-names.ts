import type { TransitionKind } from '../../../../shared/model/timeline';

/** Names shown for each transition. */
export const TRANSITION_NAMES: Readonly<Record<TransitionKind, string>> = {
  dissolve: 'Cross-dissolve',
  dipBlack: 'Dip to black',
  dipWhite: 'Dip to white',
  flash: 'Flash',
  zoom: 'Zoom blur',
  blocks: 'Block reveal',
  crossfade: 'Crossfade',
};
