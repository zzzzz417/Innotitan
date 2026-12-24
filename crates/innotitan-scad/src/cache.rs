//! 算过的实体。改一处代码再编译时，没变的部分不用重算；同一个模型里重复的零件也只算一次。

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use manifold_rust::manifold::Manifold;

/// 实体的指纹：由怎么生成它决定，相同的一定是同一个形状。
pub type Key = u128;

/// 最多留这么多个三角形（每个约 300 字节），超出后先扔最久没用的。
const MAX_TRIANGLES: usize = 1_500_000;

/// 可以在多次编译之间共用，克隆的是同一份。
#[derive(Clone, Default)]
pub struct Cache(Arc<Mutex<Store>>);

#[derive(Default)]
struct Store {
    entries: HashMap<Key, Entry>,
    /// 同一个结果的另一个指纹 → 存着的那个。
    aliases: HashMap<Key, Key>,
    /// Manifold 给每个来源的编号 → 面的颜色。大块的结果里还带着这些编号，所以不跟着网格一起淘汰。
    sources: HashMap<u32, Paint>,
    triangles: usize,
    clock: u64,
}

struct Entry {
    mesh: Arc<Manifold>,
    used: u64,
}

#[derive(Debug, Clone, Copy)]
pub enum Paint {
    Color([f64; 4]),
    /// 切割体留下的面。
    Cut,
}

pub fn digest(operation: &str, input: impl Hash) -> Key {
    let half = |seed: u8| {
        let mut hasher = DefaultHasher::new();
        (seed, operation, &input).hash(&mut hasher);
        u128::from(hasher.finish())
    };
    half(0) << 64 | half(1)
}

/// 浮点数没有 `Hash`，按位取。
pub fn bits<'a>(numbers: impl IntoIterator<Item = &'a f64>) -> Vec<u64> {
    numbers.into_iter().map(|x| x.to_bits()).collect()
}

impl Cache {
    fn store(&self) -> MutexGuard<'_, Store> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn get(&self, key: Key) -> Option<Arc<Manifold>> {
        let mut store = self.store();
        store.clock += 1;
        let now = store.clock;
        let key = store.aliases.get(&key).copied().unwrap_or(key);
        let entry = store.entries.get_mut(&key)?;
        entry.used = now;
        Some(entry.mesh.clone())
    }

    pub(crate) fn put(&self, key: Key, mesh: Manifold) -> Arc<Manifold> {
        let mesh = Arc::new(mesh);
        let size = mesh.num_tri();
        let mut store = self.store();
        store.clock += 1;
        let used = store.clock;
        if let Some(old) = store.entries.insert(key, Entry { mesh: mesh.clone(), used }) {
            store.triangles -= old.mesh.num_tri();
        }
        store.triangles += size;
        if store.triangles > MAX_TRIANGLES {
            store.shrink(MAX_TRIANGLES / 4 * 3);
        }
        mesh
    }

    /// `key` 和已经存着的 `known` 是同一个结果。
    pub(crate) fn alias(&self, key: Key, known: Key) {
        self.store().aliases.insert(key, known);
    }

    pub(crate) fn get_or(&self, key: Key, make: impl FnOnce() -> Manifold) -> Arc<Manifold> {
        // 计算时不占着锁，别的编译可以同时进行。
        self.get(key).unwrap_or_else(|| self.put(key, make()))
    }
}

impl Cache {
    /// 整块当成一个新来源，它的面都用 `paint`。返回新的指纹和网格。
    pub(crate) fn paint(&self, id: Key, mesh: &Manifold, paint: Paint) -> (Key, Arc<Manifold>) {
        let id = match paint {
            Paint::Color(rgba) => digest("color", (id, bits(&rgba))),
            Paint::Cut => digest("cut", id),
        };
        let painted = self.get(id).unwrap_or_else(|| {
            let painted = mesh.as_original();
            self.store().sources.insert(painted.original_id() as u32, paint);
            self.put(id, painted)
        });
        (id, painted)
    }

    pub(crate) fn paint_of(&self, source: u32) -> Option<Paint> {
        self.store().sources.get(&source).copied()
    }
}

impl Store {
    fn shrink(&mut self, target: usize) {
        let mut ages: Vec<(u64, Key)> = self.entries.iter().map(|(key, e)| (e.used, *key)).collect();
        ages.sort_unstable();
        for (_, key) in ages {
            if self.triangles <= target {
                break;
            }
            if let Some(entry) = self.entries.remove(&key) {
                self.triangles -= entry.mesh.num_tri();
            }
        }
        let entries = &self.entries;
        self.aliases.retain(|_, known| entries.contains_key(known));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_entries_are_dropped_first() {
        let cache = Cache::default();
        let big = || crate::geom::sphere(1.0, 200);
        let size = big().num_tri();
        let fit = MAX_TRIANGLES / size;
        cache.put(0, big());
        for key in 1..=fit as u128 {
            cache.get(0);
            cache.put(key, big());
        }
        let store = cache.store();
        assert!(store.triangles <= MAX_TRIANGLES);
        assert_eq!(store.triangles, store.entries.len() * size);
        assert!(store.entries.contains_key(&0), "一直在用的不能扔");
        assert!(!store.entries.contains_key(&1));
        assert!(store.entries.contains_key(&(fit as u128)));
    }

    /// 上色的零件被淘汰后，包含它的大块可能还在，颜色不能丢。
    #[test]
    fn colours_outlive_their_mesh() {
        let cache = Cache::default();
        let (id, mesh) = cache.paint(1, &crate::geom::sphere(1.0, 8), Paint::Color([1.0, 0.0, 0.0, 1.0]));
        cache.store().shrink(0);
        assert!(cache.get(id).is_none());
        assert!(matches!(cache.paint_of(mesh.original_id() as u32), Some(Paint::Color(_))));
    }
}
