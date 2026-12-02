export const normalizeEntityName = (value = "") =>
  String(value).trim().replace(/\s+/g, " ");

export const entityNameKey = (value = "") =>
  normalizeEntityName(value).toLowerCase();

export const isReservedCategoryName = (name = "") => {
  const key = entityNameKey(name);
  return key === "all notes" || key === "__general__";
};

export const isReservedFolderName = (name = "") =>
  entityNameKey(name) === "__general__";

export const isDuplicateCategoryName = (categories = [], name = "", excludeId = null) => {
  const key = entityNameKey(name);
  if (!key) return false;
  return categories.some(
    (cat) => cat._id !== excludeId && entityNameKey(cat.name) === key
  );
};

export const isDuplicateFolderName = (categories = [], categoryId = "", name = "") => {
  const key = entityNameKey(name);
  if (!key) return false;
  const targetCat = categories.find((cat) => cat._id === categoryId);
  if (!targetCat) return false;
  return (targetCat.folders || []).some(
    (folder) => entityNameKey(folder.name) === key
  );
};
