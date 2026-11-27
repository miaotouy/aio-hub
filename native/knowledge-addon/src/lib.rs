mod web_distillery;
mod image_capture;
mod raster_image;
mod code_formatter;
mod file_metadata;

#[cfg(feature = "electron-host")]
mod deduplicator;
#[cfg(feature = "electron-host")]
mod dir_search;
#[cfg(feature = "electron-host")]
mod symlink_mover;
#[cfg(feature = "electron-host")]
mod system_pulse;
#[cfg(feature = "electron-host")]
mod window_automation;
#[cfg(feature = "electron-host")]
mod external_player;
#[cfg(feature = "electron-host")]
mod system_wallpaper;
#[cfg(feature = "electron-host")]
mod regex_files;
#[cfg(feature = "electron-host")]
mod color_picker;
#[cfg(feature = "electron-host")]
mod desktop_input;
#[cfg(feature = "electron-host")]
mod data_directory_lock;
#[cfg(feature = "electron-host")]
#[path = "../../../src-tauri/src/file_operation_types.rs"]
mod file_operation_types;
#[cfg(feature = "electron-host")]
mod recall;
#[cfg(feature = "electron-host")]
pub use recall::RecallRuntime;

#[cfg(feature = "electron-host")]
#[path = "../../../src-tauri/src/knowledge/repository.rs"]
mod repository;
#[cfg(feature = "electron-host")]
#[path = "../../../src-tauri/src/knowledge/types.rs"]
pub(crate) mod types;

#[cfg(feature = "electron-host")]
mod knowledge {
    pub(crate) use crate::repository::KnowledgeRepository;
    pub(crate) use crate::types;
}
#[cfg(feature = "electron-host")]
#[path = "../../../src-tauri/src/knowledge/archive.rs"]
mod knowledge_archive;

#[cfg(feature = "electron-host")]
mod knowledge_runtime;
