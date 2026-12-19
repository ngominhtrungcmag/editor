use crate::startup::Document;
use std::{
    sync::{mpsc::SyncSender, Mutex},
    time::Duration,
};
use uuid::Uuid;

use super::Window;

#[derive(Default)]
pub(super) struct Navigation {
    pub(super) admission: Mutex<DocumentAdmission>,
    pub(super) load: Mutex<Option<(tauri::Url, SyncSender<u64>)>>,
    pub(super) acknowledgement: Mutex<Option<(Uuid, SyncSender<()>)>>,
}

#[derive(Default)]
pub(super) struct DocumentAdmission {
    pub(super) generation: u64,
    pub(super) clear_generation: u64,
    token: Option<Uuid>,
    pub(super) stopped: bool,
}

impl DocumentAdmission {
    pub(super) fn invalidate(&mut self) -> u64 {
        self.generation += 1;
        self.token = None;
        self.generation
    }

    pub(super) fn cancel_chat_history(&mut self) {
        self.clear_generation += 1;
    }

    pub(super) fn publish(&mut self, generation: u64, token: Uuid) {
        if !self.stopped && self.generation == generation {
            self.token = Some(token);
        }
    }

    #[cfg(unix)]
    pub(super) fn check_chat_history(
        &self,
        token: Uuid,
        generation: u64,
    ) -> crate::scoped_fs::Result<()> {
        if self.clear_generation != generation || !self.admits(Some(token)) {
            return Err("The desktop document is no longer active.".into());
        }
        Ok(())
    }

    #[cfg(unix)]
    pub(super) fn send_chat_history(
        &self,
        token: Uuid,
        generation: u64,
        send: &mut dyn FnMut() -> std::io::Result<usize>,
    ) -> Option<std::io::Result<usize>> {
        self.check_chat_history(token, generation)
            .is_ok()
            .then(send)
    }

    pub(super) fn admits(&self, token: Option<Uuid>) -> bool {
        token.is_some() && self.token == token
    }
}

impl Navigation {
    pub(super) fn acknowledge(&self, token: Option<Uuid>) -> bool {
        let mut pending = self.acknowledgement.lock().unwrap();
        if !pending
            .as_ref()
            .is_some_and(|(expected, _)| Some(*expected) == token)
        {
            return false;
        }
        pending
            .take()
            .is_some_and(|(_, ready)| ready.try_send(()).is_ok())
    }

    pub(super) fn handoff(
        &self,
        document: &Document,
        window: &Window,
        url: &tauri::Url,
    ) -> crate::scoped_fs::Result<()> {
        let (send, ready) = std::sync::mpsc::sync_channel(1);
        *self.acknowledgement.lock().unwrap() = Some((document.token(), send));
        let delivered = document.deliver(window, url, true);
        let acknowledged = delivered.is_ok() && ready.recv_timeout(Duration::from_secs(3)).is_ok();
        *self.acknowledgement.lock().unwrap() = None;
        delivered?;
        if !acknowledged {
            return Err("The new project document did not acknowledge the handoff.".into());
        }
        Ok(())
    }
}
