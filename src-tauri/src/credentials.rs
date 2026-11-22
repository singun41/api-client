use crate::workspace::StoreResult;

pub(crate) trait CredentialStore {
    fn read(&self, id: &str) -> StoreResult<Option<String>>;
    fn write(&self, id: &str, value: &str) -> StoreResult<()>;
    fn remove(&self, id: &str) -> StoreResult<()>;
}

pub(crate) struct SystemCredentialStore {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    service: String,
}

impl SystemCredentialStore {
    pub(crate) fn new(identifier: &str) -> Self {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            Self {
                service: format!("{identifier}.environment-secrets"),
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = identifier;
            Self {}
        }
    }
}

#[cfg(target_os = "macos")]
impl CredentialStore for SystemCredentialStore {
    fn read(&self, id: &str) -> StoreResult<Option<String>> {
        match security_framework::passwords::get_generic_password(&self.service, id) {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| keychain_error()),
            Err(error) if error.code() == -25300 => Ok(None), // errSecItemNotFound
            Err(_) => Err(keychain_error()),
        }
    }

    fn write(&self, id: &str, value: &str) -> StoreResult<()> {
        security_framework::passwords::set_generic_password(&self.service, id, value.as_bytes())
            .map_err(|_| keychain_error())
    }

    fn remove(&self, id: &str) -> StoreResult<()> {
        match security_framework::passwords::delete_generic_password(&self.service, id) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(_) => Err(keychain_error()),
        }
    }
}

#[cfg(target_os = "macos")]
fn keychain_error() -> String {
    "macOS 키체인에 접근할 수 없습니다. 키체인 잠금 및 앱 접근 권한을 확인하세요.".into()
}

#[cfg(target_os = "windows")]
mod windows {
    use std::{iter, ptr, slice, str};
    use windows_sys::Win32::{
        Foundation::{ERROR_NOT_FOUND, GetLastError, WIN32_ERROR},
        Security::Credentials::{
            CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
        },
    };

    use super::{CredentialStore, StoreResult, SystemCredentialStore};

    impl SystemCredentialStore {
        fn target_name(&self, id: &str) -> Vec<u16> {
            format!("{}:{id}", self.service)
                .encode_utf16()
                .chain(iter::once(0))
                .collect()
        }
    }

    impl CredentialStore for SystemCredentialStore {
        fn read(&self, id: &str) -> StoreResult<Option<String>> {
            let target_name = self.target_name(id);
            let mut credential = ptr::null_mut();
            if unsafe { CredReadW(target_name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) }
                == 0
            {
                return match unsafe { GetLastError() } {
                    ERROR_NOT_FOUND => Ok(None),
                    code => Err(credential_error(code)),
                };
            }

            // CredReadW returns one allocation that owns both the credential and its blob.
            let value = unsafe {
                let data = &*credential;
                let bytes = if data.CredentialBlobSize == 0 {
                    &[]
                } else {
                    slice::from_raw_parts(data.CredentialBlob, data.CredentialBlobSize as usize)
                };
                let value = str::from_utf8(bytes)
                    .map(ToOwned::to_owned)
                    .map_err(|_| "저장된 비밀값의 형식을 읽을 수 없습니다.".to_owned());
                CredFree(credential.cast());
                value
            };
            value.map(Some)
        }

        fn write(&self, id: &str, value: &str) -> StoreResult<()> {
            if value.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
                return Err(format!(
                    "Windows 자격 증명 관리자에 저장할 비밀값은 UTF-8 기준 {CRED_MAX_CREDENTIAL_BLOB_SIZE}바이트 이하여야 합니다."
                ));
            }

            let mut target_name = self.target_name(id);
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: target_name.as_mut_ptr(),
                CredentialBlobSize: value.len() as u32,
                CredentialBlob: value.as_ptr().cast_mut(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..CREDENTIALW::default()
            };
            // CredWriteW reads the input credential and its buffers during the call.
            if unsafe { CredWriteW(&credential, 0) } == 0 {
                return Err(credential_error(unsafe { GetLastError() }));
            }
            Ok(())
        }

        fn remove(&self, id: &str) -> StoreResult<()> {
            let target_name = self.target_name(id);
            if unsafe { CredDeleteW(target_name.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
                return Ok(());
            }
            match unsafe { GetLastError() } {
                ERROR_NOT_FOUND => Ok(()),
                code => Err(credential_error(code)),
            }
        }
    }

    fn credential_error(code: WIN32_ERROR) -> String {
        format!("Windows 자격 증명 관리자 작업에 실패했습니다 (오류 {code}).")
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl CredentialStore for SystemCredentialStore {
    fn read(&self, _: &str) -> StoreResult<Option<String>> {
        Err(unsupported())
    }
    fn write(&self, _: &str, _: &str) -> StoreResult<()> {
        Err(unsupported())
    }
    fn remove(&self, _: &str) -> StoreResult<()> {
        Err(unsupported())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn unsupported() -> String {
    "비밀 변수 저장은 macOS와 Windows에서 지원합니다.".into()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
    };

    #[derive(Default)]
    pub(crate) struct Vault {
        pub values: RefCell<HashMap<String, String>>,
        pub fail_delete: Cell<bool>,
    }

    impl CredentialStore for Vault {
        fn read(&self, id: &str) -> StoreResult<Option<String>> {
            Ok(self.values.borrow().get(id).cloned())
        }

        fn write(&self, id: &str, value: &str) -> StoreResult<()> {
            self.values.borrow_mut().insert(id.into(), value.into());
            Ok(())
        }

        fn remove(&self, id: &str) -> StoreResult<()> {
            if self.fail_delete.get() {
                return Err("잠긴 키체인".into());
            }
            self.values.borrow_mut().remove(id);
            Ok(())
        }
    }
}
