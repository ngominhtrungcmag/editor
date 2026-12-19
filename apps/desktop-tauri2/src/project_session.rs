use super::{Project, Result, Session};
use serde_json::Value;
use std::path::Path;

impl Session {
    pub(super) fn open_recent(&self, dir: &Path) -> Result<Project> {
        match Project::open_draft(&self.data, dir)? {
            Some(draft) => Ok(draft),
            None => Project::open(dir.to_path_buf()),
        }
    }

    pub(super) fn get_project(&mut self, dir: &Path) -> Result<Value> {
        if self
            .project
            .as_ref()
            .is_some_and(|project| project.path == dir)
        {
            return self.active(dir)?.info();
        }
        Ok(Value::Null)
    }

    pub(super) fn active(&mut self, dir: &Path) -> Result<&mut Project> {
        let project = self
            .project
            .as_mut()
            .ok_or("Open a project through the native picker first.")?;
        project.authorize(dir)?;
        Ok(project)
    }

    pub(super) fn switch_ready(&self) -> Result<()> {
        #[cfg(target_os = "macos")]
        if self.exports.busy() {
            return Err("Finish or cancel the export before switching projects.".into());
        }
        if !self.asset_writes.is_empty() {
            return Err("Finish or cancel asset writes before switching projects.".into());
        }
        if !self.imports.is_empty() {
            return Err("Finish or cancel media imports before switching projects.".into());
        }
        if self
            .project
            .as_ref()
            .is_some_and(|project| project.write_failed)
        {
            return Err("A project write failed. Reload before switching projects.".into());
        }
        Ok(())
    }

    pub(super) fn replace_project(&mut self, project: Project) {
        #[cfg(target_os = "macos")]
        self.exports.reset();
        self.project = Some(project);
        self.save = None;
        self.watch = None;
        self.transfer = None;
    }
}
