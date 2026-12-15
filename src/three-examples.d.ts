declare module 'three/examples/jsm/loaders/OBJLoader.js' {
  import type { Group, Material } from 'three'

  export interface MaterialCreatorLike {
    preload(): void
  }

  export class OBJLoader {
    setMaterials(materials: MaterialCreatorLike | Material | Material[]): this
    parse(text: string): Group
  }
}

declare module 'three/examples/jsm/loaders/MTLLoader.js' {
  export interface MaterialCreator {
    preload(): void
  }

  export class MTLLoader {
    parse(text: string, path?: string): MaterialCreator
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
