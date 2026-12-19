//! The offline profile migrator never opens a user Keychain or Electron's safeStorage.
#[derive(Debug, PartialEq, Eq)]
pub enum TransferError {
    Reentry,
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "only the mock vault can report a conflict today")
    )]
    Conflict,
    Unavailable,
}

pub trait NativeVault {
    // Copy between the adapter's scoped services. Keep bytes inside the
    // adapter and fail atomically if the destination account exists.
    fn copy_new(&mut self, provider: &str) -> Result<(), TransferError>;
}

pub fn transfer(
    electron_safe_storage: bool,
    vault: Option<&mut dyn NativeVault>,
    provider: &str,
) -> Result<(), TransferError> {
    if electron_safe_storage {
        return Err(TransferError::Reentry);
    }
    if !matches!(
        provider,
        "google" | "fal" | "elevenlabs" | "openai" | "runway"
    ) {
        return Err(TransferError::Unavailable);
    }
    vault.ok_or(TransferError::Unavailable)?.copy_new(provider)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct MockKeychain {
        source: BTreeMap<String, u8>,
        destination: BTreeMap<String, u8>,
        denied: bool,
    }

    impl NativeVault for MockKeychain {
        fn copy_new(&mut self, provider: &str) -> Result<(), TransferError> {
            if self.denied {
                return Err(TransferError::Unavailable);
            }
            let value = self
                .source
                .get(provider)
                .ok_or(TransferError::Unavailable)?;
            match self.destination.entry(provider.into()) {
                std::collections::btree_map::Entry::Vacant(entry) => {
                    entry.insert(*value);
                    Ok(())
                }
                std::collections::btree_map::Entry::Occupied(_) => Err(TransferError::Conflict),
            }
        }
    }

    #[test]
    fn fails_closed_and_only_copies_a_supported_native_item_exclusively() {
        let mut vault = MockKeychain {
            source: BTreeMap::from([("fal".into(), 7)]),
            ..Default::default()
        };
        assert_eq!(
            transfer(true, Some(&mut vault), "fal"),
            Err(TransferError::Reentry)
        );
        assert_eq!(
            transfer(false, None, "fal"),
            Err(TransferError::Unavailable)
        );
        assert_eq!(
            transfer(false, Some(&mut vault), "unknown"),
            Err(TransferError::Unavailable)
        );
        assert!(vault.destination.is_empty());
        assert_eq!(transfer(false, Some(&mut vault), "fal"), Ok(()));
        vault.source.insert("fal".into(), 9);
        assert_eq!(
            transfer(false, Some(&mut vault), "fal"),
            Err(TransferError::Conflict)
        );
        vault.denied = true;
        assert_eq!(
            transfer(false, Some(&mut vault), "fal"),
            Err(TransferError::Unavailable)
        );
        assert_eq!(vault.source["fal"], 9);
        assert_eq!(vault.destination["fal"], 7);
    }
}
