declare module 'three/examples/jsm/loaders/OBJLoader.js' {
  import type { Group } from 'three'

  export class OBJLoader {
    parse(text: string): Group
  }
}

declare module 'three/examples/jsm/exporters/GLTFExporter.js' {
  import type { Object3D } from 'three'

  export class GLTFExporter {
    parseAsync(
      input: Object3D,
      options?: {
        binary?: boolean
        onlyVisible?: boolean
        trs?: boolean
        truncateDrawRange?: boolean
        embedImages?: boolean
        maxTextureSize?: number
      }
    ): Promise<ArrayBuffer | object>
  }
}
