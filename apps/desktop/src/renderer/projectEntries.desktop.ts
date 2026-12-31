// 桌面端一个目录一个项目：项目列表里每个目录只列入口文件，零件、库文件不单独算。

export { importedProjectName, isGeneratedProjectLibrary } from '../../../ui/src/services/projectEntries';
export { listEntries as listProjectEntryPaths } from './desktop/projectPaths';
