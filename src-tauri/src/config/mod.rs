//! Конфигурация: схема, миграция, хранилище.

mod chat_overlay;
pub use chat_overlay::*;
pub mod migrate;
pub mod schema;
pub mod store;

pub use schema::*;

/// Конфиг, разделяемый между подсистемами.
pub type SharedConfig = std::sync::Arc<parking_lot::RwLock<Config>>;
