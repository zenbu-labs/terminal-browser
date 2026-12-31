#[cfg(target_os = "macos")]
mod keychain;
#[cfg(target_os = "linux")]
mod keyring;

use std::os::fd::IntoRawFd;
use std::os::unix::net::UnixStream;

use napi_derive::napi;

#[napi]
pub fn socket_pair() -> napi::Result<Vec<i32>> {
    let (one, other) = UnixStream::pair().map_err(|error| napi::Error::from_reason(error.to_string()))?;
    Ok(vec![one.into_raw_fd(), other.into_raw_fd()])
}

#[cfg(target_os = "macos")]
mod macos {
    use napi::bindgen_prelude::*;
    use napi_derive::napi;

    use crate::keychain;

    pub struct KeychainTask {
        service: String,
        account: String,
    }

    #[napi(object)]
    pub struct KeychainItem {
        pub status: i32,
        pub password: Option<Buffer>,
    }

    impl Task for KeychainTask {
        type Output = std::result::Result<Vec<u8>, i32>;
        type JsValue = KeychainItem;

        fn compute(&mut self) -> Result<Self::Output> {
            Ok(keychain::generic_password(&self.service, &self.account))
        }

        fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<KeychainItem> {
            Ok(match output {
                Ok(password) => KeychainItem { status: 0, password: Some(password.into()) },
                Err(status) => KeychainItem { status, password: None },
            })
        }
    }

    #[napi(ts_return_type = "Promise<KeychainItem>")]
    pub fn read_keychain_password(service: String, account: String) -> AsyncTask<KeychainTask> {
        AsyncTask::new(KeychainTask { service, account })
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;

    use napi::bindgen_prelude::*;
    use napi_derive::napi;

    use crate::keyring::{self, Lookup};

    pub enum KeyringTask {
        SecretService(HashMap<String, String>),
        KWallet { folder: String, key: String },
    }

    #[napi(object)]
    pub struct KeyringItem {
        pub outcome: String,
        pub password: Option<Buffer>,
        pub detail: Option<String>,
    }

    impl Task for KeyringTask {
        type Output = Lookup;
        type JsValue = KeyringItem;

        fn compute(&mut self) -> Result<Lookup> {
            Ok(match self {
                KeyringTask::SecretService(attributes) => keyring::secret_service(attributes),
                KeyringTask::KWallet { folder, key } => keyring::kwallet(folder, key),
            })
        }

        fn resolve(&mut self, _env: Env, output: Lookup) -> Result<KeyringItem> {
            let item = |outcome: &str, password: Option<Vec<u8>>, detail: Option<String>| KeyringItem {
                outcome: outcome.into(),
                password: password.map(Into::into),
                detail,
            };
            Ok(match output {
                Lookup::Found(password) => item("found", Some(password), None),
                Lookup::Missing => item("missing", None, None),
                Lookup::Denied => item("denied", None, None),
                Lookup::Unavailable(reason) => item("unavailable", None, Some(reason)),
            })
        }
    }

    #[napi(ts_return_type = "Promise<KeyringItem>")]
    pub fn read_secret_service_password(attributes: HashMap<String, String>) -> AsyncTask<KeyringTask> {
        AsyncTask::new(KeyringTask::SecretService(attributes))
    }

    #[napi(ts_return_type = "Promise<KeyringItem>")]
    pub fn read_kwallet_password(folder: String, key: String) -> AsyncTask<KeyringTask> {
        AsyncTask::new(KeyringTask::KWallet { folder, key })
    }
}
