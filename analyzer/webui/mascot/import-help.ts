import {MAX_MODEL_IMPORT_BYTES, MAX_ZIP_ENTRIES, MAX_ZIP_ENTRY_BYTES, MIB} from '../../../components/mascot/import-limits';

const single = `${MAX_ZIP_ENTRY_BYTES / MIB} MiB`;
const total = `${MAX_MODEL_IMPORT_BYTES / MIB} MiB`;

/** Shared by the lazy import panel, control hints and searchable manual. */
export const zipImportHelp = [
  `可多选 ZIP，也可拖到看板娘设置窗口的任意位置。每包最多 ${MAX_ZIP_ENTRIES} 项，解压后单个文件最多 ${single}，与散文件合计最多 ${total}。导入不会更换记住的文件夹。`,
  `Select multiple ZIPs or drop them anywhere in Mascot settings. Each ZIP can have up to ${MAX_ZIP_ENTRIES} entries, with ${single} per extracted file and ${total} per batch including loose files. The remembered folder stays unchanged.`,
] as const;

export const folderImportHelp = [
  `选择文件夹时会读取各级模型和根目录 ZIP。散文件与 ZIP 解压内容每批合计最多 ${total}，散文件不另设单项上限。开启看板娘后，刷新网页会尝试重新读取上次授权的文件夹。`,
  `Choose a folder to import models in subfolders and ZIPs at the root. Each batch can contain up to ${total} of loose files and extracted data. Loose files have no separate per-file limit. Reloading the page with the mascot enabled checks the last authorized folder.`,
] as const;
