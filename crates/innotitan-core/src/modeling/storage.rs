//! 建模台账的本机存储，对应 Web 端 `storage.ts` 的 localStorage。
//!
//! 每个"项目目录 + 渲染目标"一份 JSON，文件名是两者的 SHA-256。保存用乐观版本号：
//! 读到的 revision 和磁盘上的不一致就拒绝，避免覆盖别处（另一个对话、客户端）刚写的内容。

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{Draft, validate_draft};

const MAX_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone)]
pub struct ModelingStore {
    dir: PathBuf,
}

impl ModelingStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// 同 `modelingScopeKey`：项目目录和渲染目标一起决定一份台账。
    pub fn scope_key(project_root: &Path, target: &str) -> String {
        let identity = format!("workspace:{}\u{0}{target}", project_root.display());
        let digest = Sha256::digest(identity.as_bytes());
        digest.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn path(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.json"))
    }

    /// 读台账。没有、损坏或超限都当作空台账（坏数据永远不能成为输入）。
    pub fn read(&self, key: &str) -> Draft {
        self.read_strict(key).unwrap_or_default()
    }

    /// 区分"没有"和"损坏"：保存前用这个，坏文件不会被悄悄覆盖成新的 revision 1。
    fn read_strict(&self, key: &str) -> Result<Draft, String> {
        let raw = match std::fs::read(self.path(key)) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Draft::default()),
            Err(error) => return Err(format!("Cannot read modeling ledger: {error}")),
        };
        if raw.len() > MAX_BYTES {
            return Err("本机建模记录超过大小限制 / Modeling ledger exceeds 512 KiB".into());
        }
        let mut draft: Draft = serde_json::from_slice(&raw)
            .map_err(|_| "本机建模记录已损坏或包含不支持的字段 / Modeling ledger is corrupt".to_string())?;
        validate_draft(&mut draft).map_err(|_| "本机建模记录已损坏或包含不支持的字段 / Modeling ledger is corrupt".to_string())?;
        Ok(draft)
    }

    /// 保存，revision 加一。`expected_revision` 与磁盘上的不同时拒绝。
    pub fn save(&self, key: &str, draft: &Draft, expected_revision: u64) -> Result<Draft, String> {
        let current = self.read_strict(key)?;
        if current.revision != expected_revision {
            return Err("Specification changed. Reload before saving / 规格已变更，请刷新后重试".into());
        }
        let mut next = draft.clone();
        next.revision = expected_revision + 1;
        validate_draft(&mut next)?;
        let raw = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        if raw.len() > MAX_BYTES {
            return Err("Modeling review exceeds local storage limit / 建模报告超出本地大小限制".into());
        }
        std::fs::create_dir_all(&self.dir).map_err(|e| format!("Cannot write modeling ledger: {e}"))?;
        // 先写临时文件再改名，中途失败不会留下半个文件。
        let mut file = tempfile::NamedTempFile::new_in(&self.dir).map_err(|e| format!("Cannot write modeling ledger: {e}"))?;
        std::io::Write::write_all(&mut file, &raw).map_err(|e| format!("Cannot write modeling ledger: {e}"))?;
        file.persist(self.path(key)).map_err(|e| format!("Cannot write modeling ledger: {e}"))?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_with_optimistic_revisions() {
        let dir = tempfile::tempdir().unwrap();
        let store = ModelingStore::new(dir.path());
        let key = ModelingStore::scope_key(Path::new("/p"), "main.scad");
        assert_ne!(key, ModelingStore::scope_key(Path::new("/p"), "other.scad"));
        let draft = store.read(&key);
        assert_eq!(draft.revision, 0);
        let mut next = draft.clone();
        next.specification.title = "Box".into();
        let saved = store.save(&key, &next, 0).unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(store.read(&key).specification.title, "Box");
        assert!(store.save(&key, &next, 0).unwrap_err().contains("Specification changed"));

        // 损坏的文件读成空台账，但不会被覆盖。
        std::fs::write(dir.path().join(format!("{key}.json")), "{oops").unwrap();
        assert_eq!(store.read(&key).revision, 0);
        assert!(store.save(&key, &next, 0).unwrap_err().contains("corrupt"));
    }
}
