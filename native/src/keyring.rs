// used for importing cookies from browsers on linux
use std::collections::HashMap;

use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

const SECRETS: &str = "org.freedesktop.secrets";
const SECRETS_PATH: &str = "/org/freedesktop/secrets";
const SERVICE: &str = "org.freedesktop.Secret.Service";
const APP_ID: &str = "terminal-browser";
const NO_PROMPT: &str = "/";

pub enum Lookup {
    Found(Vec<u8>),
    Missing,
    Denied,
    Unavailable(String),
}

fn settle(result: zbus::Result<Lookup>) -> Lookup {
    result.unwrap_or_else(|error| Lookup::Unavailable(error.to_string()))
}

pub fn secret_service(attributes: &HashMap<String, String>) -> Lookup {
    settle(read_secret_service(attributes))
}

fn read_secret_service(attributes: &HashMap<String, String>) -> zbus::Result<Lookup> {
    let connection = Connection::session()?;
    let service = Proxy::new(&connection, SECRETS, SECRETS_PATH, SERVICE)?;
    let (_, session): (OwnedValue, OwnedObjectPath) = service.call("OpenSession", &("plain", Value::from("")))?;
    let (unlocked, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = service.call("SearchItems", &(attributes,))?;
    let items = if !unlocked.is_empty() {
        unlocked
    } else if locked.is_empty() {
        return Ok(Lookup::Missing);
    } else {
        let (now_unlocked, prompt): (Vec<OwnedObjectPath>, OwnedObjectPath) = service.call("Unlock", &(&locked,))?;
        if !now_unlocked.is_empty() {
            now_unlocked
        } else if prompt.as_str() == NO_PROMPT {
            return Ok(Lookup::Denied);
        } else {
            match run_prompt(&connection, &prompt)? {
                Some(paths) if !paths.is_empty() => paths,
                _ => return Ok(Lookup::Denied),
            }
        }
    };
    let secrets: HashMap<OwnedObjectPath, (OwnedObjectPath, Vec<u8>, Vec<u8>, String)> =
        service.call("GetSecrets", &(&items, &session))?;
    let _ = Proxy::new(&connection, SECRETS, session.as_str(), "org.freedesktop.Secret.Session")
        .and_then(|proxy| proxy.call_method("Close", &()));
    Ok(items
        .iter()
        .find_map(|item| secrets.get(item))
        .map_or(Lookup::Missing, |(_, _, value, _)| Lookup::Found(value.clone())))
}

fn run_prompt(connection: &Connection, prompt: &OwnedObjectPath) -> zbus::Result<Option<Vec<OwnedObjectPath>>> {
    let proxy = Proxy::new(connection, SECRETS, prompt.as_str(), "org.freedesktop.Secret.Prompt")?;
    let mut completed = proxy.receive_signal("Completed")?;
    proxy.call_method("Prompt", &("",))?;
    let Some(message) = completed.next() else {
        return Ok(None);
    };
    let (dismissed, result): (bool, OwnedValue) = message.body().deserialize()?;
    if dismissed {
        return Ok(None);
    }
    Ok(Vec::<OwnedObjectPath>::try_from(result).ok())
}

pub fn kwallet(folder: &str, key: &str) -> Lookup {
    let mut last = Lookup::Unavailable("no KWallet service on the session bus".into());
    for (service, path) in [("org.kde.kwalletd6", "/modules/kwalletd6"), ("org.kde.kwalletd5", "/modules/kwalletd5")] {
        match settle(read_kwallet(service, path, folder, key)) {
            Lookup::Unavailable(reason) => last = Lookup::Unavailable(reason),
            found => return found,
        }
    }
    last
}

fn read_kwallet(service: &str, path: &str, folder: &str, key: &str) -> zbus::Result<Lookup> {
    let connection = Connection::session()?;
    let wallet = Proxy::new(&connection, service, path, "org.kde.KWallet")?;
    let name: String = wallet.call("networkWallet", &())?;
    let handle: i32 = wallet.call("open", &(name.as_str(), 0i64, APP_ID))?;
    if handle < 0 {
        return Ok(Lookup::Denied);
    }
    let has: bool = wallet.call("hasEntry", &(handle, folder, key, APP_ID))?;
    let found = if has {
        let password: String = wallet.call("readPassword", &(handle, folder, key, APP_ID))?;
        Lookup::Found(password.into_bytes())
    } else {
        Lookup::Missing
    };
    let _: zbus::Result<i32> = wallet.call("close", &(handle, false, APP_ID));
    Ok(found)
}
