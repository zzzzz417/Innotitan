import { zipSync } from 'fflate';
import { openBrowserBinaryFile } from '../../../ui/src/platform/openBinaryFile';
export type {
  PlatformBridge,
  PlatformCapabilities,
  FileOpenResult,
  FileExportCompanion,
  FileFilter,
  ConfirmDialogOptions,
  ExportFormat,
} from '../../../ui/src/platform/types';
export { eventBus } from '../../../ui/src/platform/eventBus';
export type { EventMap } from '../../../ui/src/platform/eventBus';
export { historyService } from '../../../ui/src/platform/historyService';
export type {
  EditorCheckpoint,
  CheckpointDiff,
  Diagnostic,
  ChangeType,
} from '../../../ui/src/platform/historyService';

import {
  isOpenScadProjectFilePath,
  OPENSCAD_RENDERABLE_FILE_EXTENSIONS,
} from '../../../../packages/shared/src/openscadProjectFiles';
import type {
  ConfirmDialogOptions,
  FileFilter,
  FileOpenResult,
  FileExportCompanion,
  PlatformBridge,
  PlatformCapabilities,
} from '../../../ui/src/platform/types';
import { clearBrowserData as clearStoredBrowserData } from '../../../ui/src/platform/browserDataCleanup';
import { confirmDialog } from './dialogService.web';

interface PickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

interface FilePickerOptions {
  types?: PickerAcceptType[];
  multiple?: boolean;
  suggestedName?: string;
}

interface FileSystemFileHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableFileStream>;
  readonly name: string;
}

interface FileSystemWritableFileStream extends WritableStream {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    showOpenFilePicker(options?: FilePickerOptions): Promise<FileSystemFileHandle[]>;
    showSaveFilePicker(options?: FilePickerOptions): Promise<FileSystemFileHandle>;
    __closeHandler?: () => Promise<boolean>;
  }
}

const capabilities: PlatformCapabilities = {
  multiFile: true,
  hasNativeMenu: false,
  hasFileSystem: false,
  canSetWindowTitle: true,
};

function filtersToAccept(filters?: FileFilter[]): string {
  if (!filters?.length) return '';
  return filters.flatMap((filter) => filter.extensions.map((ext) => `.${ext}`)).join(',');
}

function hasFileSystemAccess(): boolean {
  return 'showOpenFilePicker' in window;
}

function filtersToPickerTypes(filters?: FileFilter[]): PickerAcceptType[] {
  return filters?.length
    ? filters.map((filter) => ({
        description: filter.name,
        accept: { 'text/plain': filter.extensions.map((ext) => `.${ext}`) },
      }))
    : [];
}

class WebDialogBridge implements PlatformBridge {
  readonly capabilities = capabilities;
  private hasDirtyState = false;

  async clearBrowserData(): Promise<void> {
    await clearStoredBrowserData();
    window.location.reload();
  }

  setDirtyState(dirty: boolean): void {
    this.hasDirtyState = dirty;
  }

  async fileRead(): Promise<FileOpenResult | null> {
    return null;
  }

  async fileExists(): Promise<boolean> {
    return false;
  }

  async readTextFile(): Promise<string | null> {
    return null;
  }

  async readDirectoryFiles(): Promise<Record<string, string>> {
    return {};
  }

  async getLibraryPaths(): Promise<string[]> {
    return [];
  }

  async pickDirectory(): Promise<string | null> {
    return null;
  }

  async writeTextFile(): Promise<void> {
    // Web files live in the in-memory project store.
  }

  async deleteFile(): Promise<void> {
    // Web files live in the in-memory project store.
  }

  async renameFile(): Promise<void> {
    // Web files live in the in-memory project store.
  }

  async readSubdirectories(): Promise<string[]> {
    return [];
  }

  async createDirectory(): Promise<void> {
    // Web directories are virtual.
  }

  async removeDirectory(): Promise<void> {
    // Web directories are virtual.
  }

  async watchDirectory(): Promise<() => void> {
    return () => {};
  }

  async getDefaultProjectsDirectory(): Promise<string | null> {
    return null;
  }

  async createProjectDirectory(): Promise<string | null> {
    return null;
  }

  fileOpenBinary(filters: FileFilter[], maxBytes: number) {
    return openBrowserBinaryFile(filters, maxBytes);
  }

  async fileOpen(filters?: FileFilter[]): Promise<FileOpenResult | null> {
    if (hasFileSystemAccess()) {
      return this.fileOpenNative(filters);
    }
    return this.fileOpenFallback(filters);
  }

  private async fileOpenNative(filters?: FileFilter[]): Promise<FileOpenResult | null> {
    try {
      const types = filtersToPickerTypes(filters);
      const [handle] = await window.showOpenFilePicker({
        types: types.length ? types : undefined,
        multiple: false,
      });

      const file = await handle.getFile();
      const content = await file.text();
      return { path: null, name: file.name, content };
    } catch {
      return null;
    }
  }

  private async fileOpenFallback(filters?: FileFilter[]): Promise<FileOpenResult | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = filtersToAccept(filters);

      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }

        const content = await file.text();
        resolve({ path: null, name: file.name, content });
      };

      input.oncancel = () => resolve(null);
      input.click();
    });
  }

  async fileSave(
    content: string,
    _path?: string | null,
    filters?: FileFilter[],
    defaultFilename?: string
  ): Promise<string | null> {
    return this.fileSaveAs(content, filters, defaultFilename);
  }

  async fileSaveAs(
    content: string,
    filters?: FileFilter[],
    defaultFilename?: string
  ): Promise<string | null> {
    const filename = this.ensureExtension(defaultFilename || 'untitled', filters);
    if (hasFileSystemAccess()) {
      return this.fileSaveNative(content, filters, filename);
    }

    this.downloadFile(content, filename, 'text/plain');
    return filename;
  }

  private async fileSaveNative(
    content: string,
    filters?: FileFilter[],
    suggestedName?: string
  ): Promise<string | null> {
    try {
      const types = filtersToPickerTypes(filters);
      const handle = await window.showSaveFilePicker({
        types: types.length ? types : undefined,
        suggestedName: suggestedName || 'untitled.scad',
      });

      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return handle.name;
    } catch {
      return null;
    }
  }

  async fileExport(
    data: Uint8Array,
    defaultFilename: string,
    filters?: FileFilter[],
    companions: FileExportCompanion[] = []
  ): Promise<void> {
    void filters;
    if (companions.length > 0) {
      // Keep OBJ and its required MTL together in one browser download.
      const archiveEntries: Record<string, Uint8Array> = Object.create(null);
      archiveEntries[defaultFilename] = data;
      for (const companion of companions) {
        const filename = companion.filename.replace(/\\/g, '/').split('/').pop()?.trim();
        if (!filename || Object.prototype.hasOwnProperty.call(archiveEntries, filename)) {
          throw new Error(`Invalid or duplicate export companion filename: ${companion.filename}`);
        }
        archiveEntries[filename] = companion.data;
      }
      const archiveFilename = defaultFilename.replace(/\.[^.]+$/, '') + '.zip';
      this.downloadBinaryFile(
        zipSync(archiveEntries, { level: 0 }),
        archiveFilename,
        'application/zip'
      );
      return;
    }

    this.downloadBinaryFile(data, defaultFilename);
  }

  private downloadBinaryFile(
    data: Uint8Array,
    filename: string,
    mimeType = 'application/octet-stream'
  ): void {
    const blob = new Blob([data], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }

  async confirm(message: string, options?: ConfirmDialogOptions): Promise<boolean> {
    return confirmDialog(message, options);
  }

  async ask(message: string, options?: ConfirmDialogOptions): Promise<boolean> {
    return confirmDialog(message, options);
  }

  setWindowTitle(): void {
    document.title = 'INNO Studio 基于自然语言的AI CAD构建器';
  }

  onCloseRequested(handler: () => Promise<boolean>): () => void {
    const hasDirty = () => this.hasDirtyState;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (hasDirty()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', beforeUnload);
    window.__closeHandler = handler;

    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      delete window.__closeHandler;
    };
  }

  private ensureExtension(name: string, filters?: FileFilter[]): string {
    if (isOpenScadProjectFilePath(name)) {
      return name;
    }

    const primaryExtension =
      filters?.[0]?.extensions?.[0] ?? OPENSCAD_RENDERABLE_FILE_EXTENSIONS[0];
    const normalizedExtension = primaryExtension.startsWith('.')
      ? primaryExtension
      : `.${primaryExtension}`;

    return name.endsWith(normalizedExtension) ? name : `${name}${normalizedExtension}`;
  }

  private downloadFile(content: string, filename: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }
}

let bridge: PlatformBridge | null = null;
const bootstrapBridge = new WebDialogBridge();

export async function initializePlatform(): Promise<PlatformBridge> {
  if (!bridge) {
    bridge = new WebDialogBridge();
  }

  if (bridge.initialize) {
    await bridge.initialize();
  }

  return bridge;
}

export function getPlatform(): PlatformBridge {
  return bridge ?? bootstrapBridge;
}
