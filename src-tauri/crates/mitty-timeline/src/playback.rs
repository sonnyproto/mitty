//! Track visibility and gain, independent of media files and decoders.
use crate::Timing;

/// Piecewise linear (seconds, gain) points. An empty envelope means unity.
/// The monitor samples in clip time so an interrupted fade keeps its clock.
pub type GainEnvelope = Vec<(f64, f64)>;

impl Timing {
    pub fn gain_envelope(&self) -> GainEnvelope {
        if self.fade_in_sec == 0. && self.fade_out_sec == 0. {
            return Vec::new();
        }
        let mut points = Vec::with_capacity(4);
        let incoming = self.fade_in_sec.min(self.duration_sec);
        let outgoing = (self.duration_sec - self.fade_out_sec).max(incoming);
        if incoming > 0. {
            points.push((0., 0.));
        }
        points.push((incoming, 1.));
        if outgoing > incoming {
            points.push((outgoing, 1.));
        }
        if outgoing < self.duration_sec {
            points.push((self.duration_sec, 0.));
        }
        points
    }
}

/// A native mixer works in absolute timeline time. Clip each linear segment
/// at the visible boundaries and interpolate both ends, including the hold.
pub fn span_envelope(points: &[(f64, f64)], origin: f64, start: f64, end: f64) -> GainEnvelope {
    let mut visible = Vec::with_capacity(points.len());
    for pair in points.windows(2) {
        let (left, from) = pair[0];
        let (right, to) = pair[1];
        let (a, b) = (origin + left, origin + right);
        let (begin, stop) = (a.max(start), b.min(end));
        if begin >= stop {
            continue;
        }
        let gain = |at: f64| from + (to - from) * ((at - a) / (b - a));
        if visible.is_empty() {
            visible.push((begin, gain(begin)));
        }
        visible.push((stop, gain(stop)));
    }
    visible
}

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

    fn envelope(duration: f64, fade_in: f64, fade_out: f64) -> GainEnvelope {
        Timing {
            start_sec: 7.,
            in_sec: 0.25,
            duration_sec: duration,
            fade_in_sec: fade_in,
            fade_out_sec: fade_out,
        }
        .gain_envelope()
    }

    #[test]
    fn gain_points_cover_the_clip_once_and_omit_unity() {
        assert!(envelope(3., 0., 0.).is_empty());
        assert_eq!(envelope(3., 1., 0.), [(0., 0.), (1., 1.), (3., 1.)]);
        assert_eq!(envelope(3., 0., 3.), [(0., 1.), (3., 0.)]);
        assert_eq!(envelope(3., 3., 0.), [(0., 0.), (3., 1.)]);
        assert_eq!(envelope(0.3, 0.1, 0.2), [(0., 0.), (0.1, 1.), (0.3, 0.)]);
        assert_eq!(envelope(3., 1., 2.), [(0., 0.), (1., 1.), (3., 0.)]);
    }

    #[test]
    fn partial_fades_use_the_original_clock_after_interruption() {
        let points = envelope(8., 4., 2.);
        assert_eq!(
            span_envelope(&points, 7., 8., 10.),
            [(8., 0.25), (10., 0.75)]
        );
        assert_eq!(
            span_envelope(&points, 7., 10., 14.),
            [(10., 0.75), (11., 1.), (13., 1.), (14., 0.5)]
        );
        assert_eq!(
            span_envelope(&points, 7., 14., 15.),
            [(14., 0.5), (15., 0.)]
        );
        assert!(span_envelope(&points, 7., 15., 16.).is_empty());
        assert!(span_envelope(&[], 7., 8., 10.).is_empty());
    }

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
