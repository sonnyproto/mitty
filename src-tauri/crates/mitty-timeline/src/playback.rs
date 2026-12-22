//! Visibility on a single track, independent of media files and decoders.

/// Inclusive start, exclusive end (seconds), and index in the original cut.
pub type Span = (f64, f64, usize);

/// Earlier entries in the document win overlaps, regardless of start time.
/// Return ordered, disjoint spans. A clip can reappear after an interruption.
pub fn visible_spans(clips: impl IntoIterator<Item = Span>) -> Vec<Span> {
    let mut events = Vec::new();
    for (start, end, index) in clips {
        if end > start {
            events.push((start, index, true));
            events.push((end, index, false));
        }
    }
    events.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut active = std::collections::BTreeSet::new();
    let mut result = Vec::new();
    let mut current = None;
    let mut start = 0.;
    for (at, index, entering) in events {
        if entering {
            active.insert(index);
        } else {
            active.remove(&index);
        }
        let next = active.first().copied();
        if next == current {
            continue;
        }
        if let Some(previous) = current.filter(|_| at > start) {
            result.push((start, at, previous));
        }
        current = next;
        start = at;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsorted_clips_overlap_resume_and_leave_gaps() {
        let clips = [
            (3., 4., 0),
            (8., 9., 2),
            (1., 6., 3),
            (1., 2., 4),
            (4., 5., 8),
        ];
        assert_eq!(
            visible_spans(clips),
            [(1., 3., 3), (3., 4., 0), (4., 6., 3), (8., 9., 2)]
        );
    }

    #[test]
    fn touching_edges_and_equal_starts_have_one_winner() {
        let clips = [(2., 4., 1), (0., 2., 2), (2., 5., 3), (3., 3., 0)];
        assert_eq!(
            visible_spans(clips),
            [(0., 2., 2), (2., 4., 1), (4., 5., 3)]
        );
        assert!(visible_spans([]).is_empty());
    }
}
