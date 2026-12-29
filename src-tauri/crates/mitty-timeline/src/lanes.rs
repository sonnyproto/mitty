//! Clips on one track never overlap. A move or a new clip lands in the nearest
//! place with room, and an edge stops at its neighbour. Cuts saved before this
//! rule may still overlap. They keep playing as before until a clip is moved.
use super::MIN_DURATION;

/// Track, start and end.
pub type Span<'a> = (&'a str, f64, f64);

/// Two steps of the time grid, so clips that touch have room.
const TOUCH: f64 = 2e-6;

/// Clips in a row act as one, which keeps a large selection cheap.
fn occupied<'a>(spans: &[Span<'a>]) -> Vec<Span<'a>> {
    let mut spans = spans.to_vec();
    spans.sort_by(|a, b| a.0.cmp(b.0).then(a.1.total_cmp(&b.1)));
    let mut result: Vec<Span> = Vec::new();
    for span in spans {
        match result.last_mut() {
            Some(last) if last.0 == span.0 && span.1 < last.2 + TOUCH => {
                last.2 = last.2.max(span.2)
            }
            _ => result.push(span),
        }
    }
    result
}

/// The shift nearest to `wanted` that puts every moving clip on free ground.
/// They keep their distance from each other and never start before zero.
pub fn fit(wanted: f64, moving: &[Span], fixed: &[Span]) -> f64 {
    let first = moving.iter().map(|m| m.1).fold(f64::INFINITY, f64::min);
    let floor = if first.is_finite() { -first } else { 0. };
    let fixed = occupied(fixed);
    let mut blocked: Vec<(f64, f64)> = occupied(moving)
        .iter()
        .flat_map(|m| {
            let lane = fixed.iter().filter(|f| f.0 == m.0);
            lane.map(|f| (f.1 - m.2, f.2 - m.1))
        })
        .collect();
    blocked.sort_by(|a, b| a.0.total_cmp(&b.0));
    let wanted = wanted.max(floor);
    let mut current: Option<(f64, f64)> = None;
    let settle = |(from, to): (f64, f64)| {
        (from < wanted && wanted < to).then(|| {
            if from >= floor && wanted - from <= to - wanted {
                from
            } else {
                to
            }
        })
    };
    for (from, to) in blocked {
        match &mut current {
            Some(range) if from < range.1 - TOUCH => range.1 = range.1.max(to),
            _ => {
                if let Some(shift) = current.and_then(settle) {
                    return shift;
                }
                current = Some((from, to));
            }
        }
    }
    current.and_then(settle).unwrap_or(wanted)
}

/// How far the edges of a clip can go: up to the clips beside it.
pub fn room(clip: Span, fixed: &[Span]) -> (f64, f64) {
    let lane = || fixed.iter().filter(|f| f.0 == clip.0);
    let left = lane()
        .filter(|f| f.1 <= clip.1)
        .map(|f| f.2.min(clip.1))
        .fold(0., f64::max);
    let right = lane()
        .filter(|f| f.2 >= clip.2)
        .map(|f| f.1.max(clip.2))
        .fold(f64::INFINITY, f64::min);
    (left, right)
}

/// The same when the clips beside it give way, down to their shortest length.
pub fn room_beyond(clip: Span, fixed: &[Span]) -> (f64, f64) {
    let lane = || fixed.iter().filter(|f| f.0 == clip.0);
    let least = |f: &Span| (f.2 - f.1).min(MIN_DURATION);
    let left = lane()
        .filter(|f| f.1 <= clip.1)
        .map(|f| (f.1 + least(f)).min(clip.1))
        .fold(0., f64::max);
    let right = lane()
        .filter(|f| f.2 >= clip.2)
        .map(|f| (f.2 - least(f)).max(clip.2))
        .fold(f64::INFINITY, f64::min);
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXED: [Span; 4] = [
        ("v1", 0., 4.),
        ("v1", 4., 7.),
        ("v1", 9., 12.),
        ("a2", 0., 100.),
    ];

    #[test]
    fn a_clip_lands_in_the_nearest_place_with_room() {
        let short = [("v1", 20., 22.)];
        let start = |to: f64, moving: &[Span]| moving[0].1 + fit(to - moving[0].1, moving, &FIXED);
        assert_eq!(start(30., &short), 30.);
        assert_eq!(
            start(11.5, &short),
            12.,
            "stops at the end of the last clip"
        );
        assert_eq!(
            start(7.4, &short),
            7.,
            "an exact gap takes a clip of its length"
        );
        assert_eq!(start(6., &short), 7.);
        assert_eq!(start(1., &short), 7., "there is no room before zero");
        assert_eq!(start(8.9, &[("v1", 20., 23.)]), 12., "too long for the gap");
        assert_eq!(start(5., &[("a1", 20., 23.)]), 5., "another track is free");
        assert_eq!(fit(-50., &[("v1", 20., 22.)], &[]), -20.);
        assert_eq!(fit(3., &[], &FIXED), 3.);
    }

    #[test]
    fn several_clips_keep_their_distance() {
        // A linked pair whose sound starts early must fit on both tracks.
        let pair = [("v1", 20., 22.), ("a1", 19.5, 22.)];
        let fixed = [("v1", 0., 4.), ("a1", 0., 4.)];
        assert_eq!(fit(-17., &pair, &fixed), -15.5);
        let spread = [("v1", 20., 21.), ("v1", 23., 24.)];
        assert_eq!(fit(-20., &spread, &[("v1", 1.5, 2.5)]), -20.);
        assert_eq!(fit(-19., &spread, &[("v1", 1.5, 2.5)]), -19.5);
    }

    #[test]
    fn rounding_does_not_close_an_exact_gap() {
        let fixed = [("v1", 0., 10.875), ("v1", 12.958_334, 15.042)];
        let shot = [("v1", 29.971_501, 29.971_501 + 2.083_334)];
        let start = shot[0].1 + fit(11. - shot[0].1, &shot, &fixed);
        assert!((start - 10.875).abs() < TOUCH, "{start}");
    }

    #[test]
    fn edges_stop_at_the_next_clip() {
        assert_eq!(room(("v1", 4., 7.), &[FIXED[0], FIXED[2]]), (4., 9.));
        assert_eq!(
            room_beyond(("v1", 4., 7.), &[FIXED[0], FIXED[2]]),
            (0.2, 11.8)
        );
        assert_eq!(room(("a1", 4., 7.), &FIXED), (0., f64::INFINITY));
        // An older cut may overlap already. It can shrink but not grow.
        assert_eq!(room(("v1", 3., 8.), &FIXED), (3., 9.));
    }
}
