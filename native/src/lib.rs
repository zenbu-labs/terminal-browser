#[cfg(target_os = "macos")]
mod keychain;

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
