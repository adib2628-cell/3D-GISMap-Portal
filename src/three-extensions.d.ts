declare module 'three' {
  export * from 'three/src/Three.js'
}
declare module 'three/examples/jsm/loaders/OBJLoader.js' {
  import { Group, LoadingManager } from 'three'
  export class OBJLoader {
    constructor(manager?: LoadingManager)
    setMaterials(materials: any): this
    parse(text: string): Group
  }
}
declare module 'three/examples/jsm/loaders/MTLLoader.js' {
  import { LoadingManager } from 'three'
  export class MTLLoader {
    constructor(manager?: LoadingManager)
    parse(text: string, path: string): any
  }
}
declare module 'three/examples/jsm/exporters/GLTFExporter.js' {
  import { Object3D } from 'three'
  export class GLTFExporter {
    parseAsync(input: Object3D, options?: Record<string, unknown>): Promise<ArrayBuffer | object>
  }
}
