/** Shape of `window.api`, exposed by the preload bridge. Single definition for both sides. */
export interface RendererApi {
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
}
