//! Clip timing rules shared by previews and edits. All times are seconds.
pub mod lanes;
pub mod playback;

pub const MIN_DURATION: f64 = 0.2;

/// All times share one microsecond grid. Most video frames start between two
/// milliseconds, where a coarser cut would show a frame of the next shot.
pub fn rounded(t: f64) -> f64 {
    (t * 1e6).round() / 1e6
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Timing {
    pub start_sec: f64,
    pub in_sec: f64,
    pub duration_sec: f64,
    pub fade_in_sec: f64,
    pub fade_out_sec: f64,
    /// Linear gain between the fades. One leaves the source as it is.
    pub level: f64,
}

impl Timing {
    pub fn move_with(&mut self, selected_start: f64, to: f64) {
        self.start_sec = rounded((self.start_sec + to - selected_start).max(0.0));
    }

    pub fn trim_left(&mut self, delta: f64) {
        let min = self.duration_sec.min(MIN_DURATION);
        let dt = delta.clamp(-self.in_sec.min(self.start_sec), self.duration_sec - min);
        self.start_sec = rounded(self.start_sec + dt);
        self.in_sec = rounded(self.in_sec + dt);
        self.duration_sec = rounded(self.duration_sec - dt);
        fit_fades(
            self.duration_sec,
            &mut self.fade_out_sec,
            &mut self.fade_in_sec,
        );
    }

    pub fn trim_right(&mut self, delta: f64, source_ms: Option<u64>) {
        let min = self.duration_sec.min(MIN_DURATION);
        let max = source_ms
            .filter(|n| *n > 0)
            .map(|ms| ms as f64 / 1000.)
            .unwrap_or(3600.);
        self.duration_sec =
            rounded((self.duration_sec + delta).clamp(min, (max - self.in_sec).max(min)));
        fit_fades(
            self.duration_sec,
            &mut self.fade_in_sec,
            &mut self.fade_out_sec,
        );
    }

    /// Follow a source whose own length changed. Both fades stay on their edge.
    pub fn resize(&mut self, duration_sec: f64) {
        self.duration_sec = duration_sec;
        fit_fades(
            self.duration_sec,
            &mut self.fade_in_sec,
            &mut self.fade_out_sec,
        );
    }

    /// A split creates a hard cut at the seam. Keep only the outer fades.
    pub fn split(self, at: f64) -> Option<(Self, Self)> {
        let at = rounded(at);
        if !(at > self.start_sec + MIN_DURATION
            && at < self.start_sec + self.duration_sec - MIN_DURATION)
        {
            return None;
        }
        let left = rounded(at - self.start_sec);
        let right = rounded(self.duration_sec - left);
        Some((
            Self {
                duration_sec: left,
                fade_in_sec: self.fade_in_sec.min(left),
                fade_out_sec: 0.,
                ..self
            },
            Self {
                start_sec: at,
                in_sec: rounded(self.in_sec + left),
                duration_sec: right,
                fade_in_sec: 0.,
                fade_out_sec: self.fade_out_sec.min(right),
                level: self.level,
            },
        ))
    }
}

// Allow one rounding step for sums such as 0.1 + 0.2.
fn fit_fades(duration: f64, fixed: &mut f64, moved: &mut f64) {
    if *fixed + *moved > duration.next_up() {
        *fixed = fixed.min(duration);
        *moved = duration - *fixed;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLIP: Timing = Timing {
        start_sec: 0.5,
        in_sec: 0.25,
        duration_sec: 3.,
        fade_in_sec: 1.5,
        fade_out_sec: 0.5,
        level: 0.5,
    };

    #[test]
    fn linked_offsets_and_source_bounds() {
        let mut clip = CLIP;
        clip.move_with(0.75, 0.03);
        assert_eq!(clip.start_sec, 0.);
        clip.trim_left(-8.);
        assert_eq!(clip.in_sec, 0.25);
        clip.move_with(0., 1.2509);
        clip.trim_left(-8.);
        assert_eq!(
            (clip.start_sec, clip.in_sec, clip.duration_sec),
            (1.0009, 0., 3.25)
        );
        clip.trim_right(2., Some(3400));
        assert_eq!(clip.duration_sec, 3.4);
    }

    #[test]
    fn trims_favor_the_stationary_fade_and_keep_short_sources_short() {
        let mut clip = CLIP;
        clip.trim_left(2.);
        assert_eq!((clip.fade_in_sec, clip.fade_out_sec), (0.5, 0.5));
        clip.trim_right(-2., None);
        assert_eq!(
            (clip.duration_sec, clip.fade_in_sec, clip.fade_out_sec),
            (0.2, 0.2, 0.)
        );
        let mut short = Timing {
            duration_sec: 0.08,
            fade_in_sec: 0.,
            fade_out_sec: 0.,
            ..CLIP
        };
        short.trim_right(-1., Some(330));
        short.trim_left(1.);
        assert_eq!(short.duration_sec, 0.08);
    }

    #[test]
    fn split_rounds_to_microseconds_and_only_retains_outer_fades() {
        assert!(CLIP.split(0.700_000_1).is_none());
        assert!(CLIP.split(3.3).is_none());
        let (a, b) = CLIP.split(1.500_000_2).unwrap();
        assert_eq!(
            (a.duration_sec, a.fade_in_sec, a.fade_out_sec),
            (1., 1., 0.)
        );
        assert_eq!((b.start_sec, b.in_sec, b.duration_sec), (1.5, 1.25, 2.));
        assert_eq!((b.fade_in_sec, b.fade_out_sec), (0., 0.5));
        assert_eq!((a.level, b.level), (0.5, 0.5));
    }
}
