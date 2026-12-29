//! Track visibility and gain, independent of media files and decoders.
use crate::Timing;

/// Volumes in decibels. The lowest one is silence rather than a faint sound.
pub const SILENT_DB: f64 = -60.;
pub const LOUDEST_DB: f64 = 12.;

pub fn linear(db: f64) -> f64 {
    if db <= SILENT_DB {
        0.
    } else {
        10f64.powf(db / 20.)
    }
}

/// Piecewise linear (seconds, gain) points. An empty envelope means unity.
/// The monitor samples in clip time so an interrupted fade keeps its clock.
pub type GainEnvelope = Vec<(f64, f64)>;

impl Timing {
    pub fn gain_envelope(&self) -> GainEnvelope {
        if self.fade_in_sec == 0. && self.fade_out_sec == 0. {
            return match self.level {
                1. => Vec::new(),
                level => vec![(0., level), (self.duration_sec, level)],
            };
        }
        let mut points = Vec::with_capacity(4);
        let incoming = self.fade_in_sec.min(self.duration_sec);
        let outgoing = (self.duration_sec - self.fade_out_sec).max(incoming);
        if incoming > 0. {
            points.push((0., 0.));
        }
        points.push((incoming, self.level));
        if outgoing > incoming {
            points.push((outgoing, self.level));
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

/// One fade over a piece of media, from its own clip or a clip around it.
/// The offset places the start of the piece on that fade's clock.
#[derive(Clone, Debug, PartialEq)]
pub struct Gain {
    pub points: GainEnvelope,
    pub offset_sec: f64,
}

impl Gain {
    fn at(&self, seconds: f64) -> f64 {
        let at = seconds + self.offset_sec;
        for pair in self.points.windows(2) {
            let ((left, from), (right, to)) = (pair[0], pair[1]);
            if at >= right {
                continue;
            }
            return if at <= left {
                from
            } else {
                from + (to - from) * ((at - left) / (right - left))
            };
        }
        self.points.last().map_or(1., |point| point.1)
    }
}

/// Multiply every fade over one piece. Two ramps at once are not linear, so
/// sample them closely enough for the monitor and the native mixer.
pub fn combined_envelope(gains: &[Gain], duration: f64) -> GainEnvelope {
    if let [Gain { points, offset_sec }] = gains {
        if *offset_sec == 0. && points.last().is_some_and(|point| point.0 == duration) {
            return points.clone();
        }
    }
    let mut times = vec![0., duration];
    for gain in gains {
        times.extend(
            gain.points
                .iter()
                .map(|point| point.0 - gain.offset_sec)
                .filter(|at| *at > 0. && *at < duration),
        );
    }
    times.sort_by(f64::total_cmp);
    times.dedup();
    let total = |at: f64| gains.iter().map(|gain| gain.at(at)).product::<f64>();
    let mut result = Vec::new();
    for pair in times.windows(2) {
        let (left, right) = (pair[0], pair[1]);
        let ramps = gains.iter().filter(|g| g.at(left) != g.at(right)).count();
        let steps = if ramps > 1 { 8 } else { 1 };
        for step in 0..steps {
            let at = left + (right - left) * f64::from(step) / f64::from(steps);
            result.push((at, total(at)));
        }
    }
    result.push((duration, total(duration)));
    if result.iter().all(|point| (point.1 - 1.).abs() < 1e-9) {
        result.clear();
    }
    result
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
            level: 1.,
        }
        .gain_envelope()
    }

    #[test]
    fn a_volume_holds_across_the_clip_and_scales_its_fades() {
        assert_eq!((linear(0.), linear(SILENT_DB)), (1., 0.));
        assert!((linear(-6.) - 0.501).abs() < 0.001 && (linear(LOUDEST_DB) - 3.981).abs() < 0.001);
        let mut clip = Timing {
            start_sec: 7.,
            in_sec: 0.25,
            duration_sec: 4.,
            fade_in_sec: 0.,
            fade_out_sec: 0.,
            level: 2.,
        };
        assert_eq!(clip.gain_envelope(), [(0., 2.), (4., 2.)]);
        assert_eq!(
            span_envelope(&clip.gain_envelope(), 7., 8., 9.),
            [(8., 2.), (9., 2.)]
        );
        clip.fade_in_sec = 1.;
        clip.fade_out_sec = 2.;
        assert_eq!(
            clip.gain_envelope(),
            [(0., 0.), (1., 2.), (2., 2.), (4., 0.)]
        );
        clip.level = 0.;
        assert!(clip.gain_envelope().iter().all(|point| point.1 == 0.));
        // A block at half volume around a clip at double volume is unity.
        let gain = |level| Gain {
            points: vec![(0., level), (4., level)],
            offset_sec: 0.,
        };
        assert!(combined_envelope(&[gain(2.), gain(0.5)], 4.).is_empty());
        assert_eq!(
            combined_envelope(&[gain(2.), gain(2.)], 4.),
            [(0., 4.), (4., 4.)]
        );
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
    fn nested_fades_multiply_on_their_own_clocks() {
        let inner = Gain {
            points: envelope(4., 2., 0.),
            offset_sec: 0.,
        };
        assert_eq!(combined_envelope(&[inner.clone()], 4.), inner.points);
        // This piece starts one second into a two second outer fade.
        let outer = Gain {
            points: envelope(10., 2., 0.),
            offset_sec: 1.,
        };
        assert_eq!(
            combined_envelope(&[outer.clone()], 3.),
            [(0., 0.5), (1., 1.), (3., 1.)]
        );
        let both = combined_envelope(&[inner, outer.clone()], 4.);
        let at = |seconds: f64| both.iter().find(|p| p.0 == seconds).unwrap().1;
        assert_eq!((at(0.), at(0.5), at(1.), at(2.)), (0., 0.1875, 0.5, 1.));
        assert!(combined_envelope(
            &[Gain {
                offset_sec: 5.,
                ..outer
            }],
            2.
        )
        .is_empty());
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
