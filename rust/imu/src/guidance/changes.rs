//! Send only changes since the last successful synchronous call. Compare
//! actual snapshots so adding a new decision never needs an action-specific
//! list of fields to invalidate. An explicit JSON null clears an old value.
use super::{Effects, History, Notice};
use serde::{Serialize, Serializer, ser::SerializeMap};

struct Changes<'a> {
    before: &'a History,
    after: &'a History,
}

impl Serialize for Changes<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.before == self.after {
            return serializer.serialize_none();
        }
        let mut map = serializer.serialize_map(None)?;
        macro_rules! changed {
            ($($field:ident => $key:literal),+) => {
                // Exhaustive so new fields cannot silently disappear on rollback.
                let History { epoch, arrived, $($field),+ } = self.after;
                map.serialize_entry("epoch", epoch)?;
                map.serialize_entry("arrived", arrived)?;
                $(
                    if $field != &self.before.$field {
                        map.serialize_entry($key, $field)?;
                    }
                )+
            };
        }
        changed!(
            route => "route",
            position => "position",
            approach => "approach",
            visit => "visit",
            departure => "departure",
            manual_at => "manualAt",
            last_arrival => "lastArrival",
            outside => "outside",
            direction => "direction",
            notified => "notified"
        );
        map.end()
    }
}

pub(super) fn encode(
    before: &History,
    after: &History,
    reason: &'static str,
    effects: Effects,
) -> Result<String, String> {
    #[derive(Serialize)]
    struct Update<'a> {
        changes: Changes<'a>,
        notices: Vec<Notice>,
        // Keep in sync with decodeDecision in rideGuidance/wire.ts.
        result: (
            &'static str,
            bool,
            bool,
            bool,
            Option<f64>,
            Option<&'static str>,
        ),
    }
    let Effects {
        notices,
        near,
        accept_fix,
        mark_eta,
        wake_at,
        hold,
    } = effects;
    serde_json::to_string(&Update {
        changes: Changes { before, after },
        notices,
        result: (reason, near, accept_fix, mark_eta, wake_at, hold),
    })
    .map_err(|e| e.to_string())
}
