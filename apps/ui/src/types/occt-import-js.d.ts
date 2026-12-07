/**
 * Shared STEP reference import and export round-trip reader, pinned to 0.0.23.
 */
declare module 'occt-import-js' {
  export interface OcctImportMesh {
    name: string;
    attributes: { position: { array: number[] } };
    index: { array: number[] };
    color?: number[];
    brep_faces?: Array<{ first: number; last: number; color: number[] | null }>;
  }

  export interface OcctImportNode {
    name: string;
    meshes: number[];
    children: OcctImportNode[];
  }

  export interface OcctImportResult {
    success: boolean;
    root: OcctImportNode;
    meshes: OcctImportMesh[];
  }

  export interface OcctImportApi {
    ReadStepFile(content: Uint8Array, params: unknown): OcctImportResult;
    ReadBrepFile(content: Uint8Array, params: unknown): OcctImportResult;
    ReadIgesFile(content: Uint8Array, params: unknown): OcctImportResult;
  }

  const occtimportjs: (options?: {
    locateFile?: (path: string) => string;
    print?: (message: string) => void;
    printErr?: (message: string) => void;
  }) => Promise<OcctImportApi>;
  export default occtimportjs;
}
