const fs = require("fs");
const path = require("path");
const { dataDir, ensureDir } = require("./paths");

const pendingFeishuDir = path.join(dataDir, "pending_feishu");

function pendingDirectory(stateDirectory) {
  return stateDirectory ? path.join(stateDirectory, "pending_feishu") : pendingFeishuDir;
}

function pendingFile(bookId, stateDirectory) {
  return path.join(pendingDirectory(stateDirectory), `${String(bookId)}.json`);
}

function writeAtomic(file, value) {
  ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, file);
}

function savePendingFeishu(task, stateDirectory) {
  const value = {
    ...task,
    bookId: String(task.bookId),
    updatedAt: new Date().toISOString(),
    createdAt: task.createdAt || new Date().toISOString(),
  };
  writeAtomic(pendingFile(value.bookId, stateDirectory), value);
  return value;
}

function readPendingFeishu(bookId, stateDirectory) {
  try {
    return JSON.parse(fs.readFileSync(pendingFile(bookId, stateDirectory), "utf8"));
  } catch {
    return null;
  }
}

function listPendingFeishu(stateDirectory) {
  const directory = pendingDirectory(stateDirectory);
  try {
    return fs.readdirSync(directory)
      .filter((name) => /^\d+\.json$/.test(name))
      .flatMap((name) => {
        try { return [JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"))]; }
        catch { return []; }
      });
  } catch {
    return [];
  }
}

function removePendingFeishu(bookId, stateDirectory) {
  try { fs.unlinkSync(pendingFile(bookId, stateDirectory)); } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

module.exports = {
  listPendingFeishu,
  pendingFeishuDir,
  readPendingFeishu,
  removePendingFeishu,
  savePendingFeishu,
};
