// 文件夹分组:函数列表分组的纯逻辑(不依赖 DOM,可在 Node 中测试)
// 数据模型:folders = [{id, name, collapsed}];fn.folderId 指向文件夹 id,null/缺省表示未分组
// 折叠仅影响列表显示,不影响绘图;解散文件夹只移出成员,不删除函数

export const MAX_FOLDERS = 20;

/**
 * 新建文件夹并 push 到 folders;返回新文件夹,数量达上限返回 null。
 * 未指定名称时生成唯一默认名「文件夹 N」(N 为最小未占用序号);id 为现有最大 id + 1。
 */
export function createFolder(folders, name) {
  if (folders.length >= MAX_FOLDERS) return null;
  const id = folders.reduce((m, f) => Math.max(m, f.id || 0), 0) + 1;
  let finalName = typeof name === 'string' ? name.trim() : '';
  if (!finalName) {
    const names = new Set(folders.map((f) => f.name));
    let n = 1;
    while (names.has(`文件夹 ${n}`)) n++;
    finalName = `文件夹 ${n}`;
  }
  const folder = { id, name: finalName, collapsed: false };
  folders.push(folder);
  return folder;
}

/** 重命名;名称为空或文件夹不存在时返回 null(不改名),成功返回该文件夹 */
export function renameFolder(folders, id, name) {
  const folder = folders.find((f) => f.id === id);
  const finalName = typeof name === 'string' ? name.trim() : '';
  if (!folder || !finalName) return null;
  folder.name = finalName;
  return folder;
}

/**
 * 解散文件夹:从 folders 移除,成员函数的 folderId 置为 null(不删除函数)。
 * 返回 { found, moved, name? }:moved 为移出的成员数。
 */
export function dissolveFolder(folders, functions, id) {
  const i = folders.findIndex((f) => f.id === id);
  if (i < 0) return { found: false, moved: 0 };
  const [folder] = folders.splice(i, 1);
  let moved = 0;
  for (const fn of functions) {
    if (fn.folderId === id) {
      fn.folderId = null;
      moved++;
    }
  }
  return { found: true, moved, name: folder.name };
}

/** 把函数移入文件夹(folderId 为 null 表示移出为未分组);id 不存在时返回 false 且不改动 */
export function moveFnToFolder(fn, folderId, folders) {
  if (folderId == null) {
    fn.folderId = null;
    return true;
  }
  if (!folders.some((f) => f.id === folderId)) return false;
  fn.folderId = folderId;
  return true;
}

/**
 * 设置文件夹全部成员的 visible;visible 省略时自动取反(有隐藏成员则全部显示,否则全部隐藏)。
 * 返回 { count, changed, visible }:成员数、实际改动数、目标可见性。
 */
export function toggleFolderVisibility(functions, id, visible) {
  const members = functions.filter((fn) => fn.folderId === id);
  const target = typeof visible === 'boolean' ? visible : members.some((fn) => !fn.visible);
  let changed = 0;
  for (const fn of members) {
    if (fn.visible !== target) {
      fn.visible = target;
      changed++;
    }
  }
  return { count: members.length, changed, visible: target };
}
