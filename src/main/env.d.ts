/** electron-vite: `import path from './worker?modulePath'` gives the bundled worker's path. */
declare module '*?modulePath' {
  const path: string;
  export default path;
}
