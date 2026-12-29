use anyhow::{Result, bail, ensure};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Running,
    Paused,
    Cancelled,
    Committing,
}

static ACTIVE: LazyLock<Mutex<HashMap<String, watch::Sender<State>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn validate_key(key: &str) -> Result<()> {
    if key.starts_with("motion:") {
        crate::motion::validate_key(key)?;
    } else if !crate::spotlight::valid_id(key) {
        let _: chrono::NaiveDate = key.parse()?;
    }
    Ok(())
}

pub fn begin(date: &str) -> Result<()> {
    validate_key(date)?;
    let mut jobs = ACTIVE.lock().unwrap();
    ensure!(!jobs.contains_key(date), "该日期已有下载任务");
    jobs.insert(date.to_owned(), watch::channel(State::Running).0);
    Ok(())
}

pub fn control(date: &str) -> watch::Sender<State> {
    ACTIVE
        .lock()
        .unwrap()
        .get(date)
        .cloned()
        .unwrap_or_else(|| watch::channel(State::Running).0)
}

pub fn finish(date: &str) {
    ACTIVE.lock().unwrap().remove(date);
}

/// Exclude carousel and viewer-only readers from download centre samples.
pub(crate) fn running_originals() -> Vec<String> {
    ACTIVE
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .iter()
        .filter(|(key, tx)| key.starts_with("spotlight-") && *tx.borrow() == State::Running)
        .map(|(key, _)| key.clone())
        .collect()
}

/// Return whether the worker still owns the transfer. A late stop cannot
/// interrupt publication or make the caller discard a worker's partial file.
pub fn stop(date: &str, cancel: bool) -> Result<bool> {
    let jobs = ACTIVE
        .lock()
        .map_err(|_| anyhow::anyhow!("下载队列不可用"))?;
    let Some(tx) = jobs.get(date) else {
        return Ok(false);
    };
    tx.send_if_modified(|state| {
        *state = match (*state, cancel) {
            (State::Running, false) => State::Paused,
            (State::Running | State::Paused, true) => State::Cancelled,
            // Once commit wins the race, the worker reports its actual
            // success or failure. Repeated stops must not wake a waiter.
            _ => return false,
        };
        true
    });
    Ok(true)
}

pub fn check(state: State) -> Result<()> {
    match state {
        State::Paused => bail!("queue:paused"),
        State::Cancelled => bail!("queue:cancelled"),
        _ => Ok(()),
    }
}

pub fn commit(tx: &watch::Sender<State>) -> Result<()> {
    let claimed = tx.send_if_modified(|state| {
        if *state != State::Running {
            return false;
        }
        *state = State::Committing;
        true
    });
    check(*tx.borrow())?;
    ensure!(claimed, "下载已经提交");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_reservation_allows_exactly_one_publisher() {
        let (tx, _rx) = watch::channel(State::Running);
        let barrier = std::sync::Barrier::new(8);
        let wins = std::thread::scope(|s| {
            let racers: Vec<_> = (0..8)
                .map(|_| {
                    s.spawn(|| {
                        barrier.wait();
                        commit(&tx).is_ok()
                    })
                })
                .collect();
            racers
                .into_iter()
                .map(|r| usize::from(r.join().unwrap()))
                .sum::<usize>()
        });
        assert_eq!(wins, 1, "one transfer cannot produce two final files");
        assert_eq!(*tx.borrow(), State::Committing);
    }

    #[test]
    fn late_stop_keeps_the_worker_in_charge_until_it_finishes_saving() {
        let key = "2089-01-02";
        begin(key).unwrap();
        let tx = control(key);
        commit(&tx).unwrap();
        let rx = tx.subscribe();
        for cancel in [false, true] {
            assert!(stop(key, cancel).unwrap());
            assert_eq!(*rx.borrow(), State::Committing);
            assert!(!rx.has_changed().unwrap());
        }
        finish(key);
        assert!(!stop(key, true).unwrap());
    }

    #[test]
    fn pause_wins_before_commit_and_cancel_cannot_be_downgraded() {
        let key = "2089-01-03";
        begin(key).unwrap();
        let tx = control(key);
        assert!(stop(key, false).unwrap());
        assert_eq!(commit(&tx).unwrap_err().to_string(), "queue:paused");
        let rx = tx.subscribe();
        assert!(stop(key, false).unwrap());
        assert!(!rx.has_changed().unwrap());
        assert!(stop(key, true).unwrap());
        assert!(stop(key, false).unwrap());
        assert_eq!(commit(&tx).unwrap_err().to_string(), "queue:cancelled");
        finish(key);
    }
}
