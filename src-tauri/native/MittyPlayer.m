// Rust resolves paths and visible intervals. One AVPlayer decodes the originals
// and owns the clock for all three tracks. No per-frame work crosses the bridge.
#import <AVFoundation/AVFoundation.h>
#import <WebKit/WebKit.h>

typedef void (*MittyCallback)(const char *json);

// Round absolute boundaries, not clip durations. Adjacent edits share an exact
// boundary even on a mixed frame rate / audio sample rate timeline.
static CMTime Time(double seconds) {
    return CMTimeMakeWithSeconds(seconds, 600000);
}

static void SetGain(AVMutableAudioMixInputParameters *mix, NSDictionary *span) {
    // Rust has already clipped the envelope to this visible interval.
    // Reset unity on a hard cut even when the preceding span ended at zero.
    NSArray<NSArray<NSNumber *> *> *points = span[@"gain"];
    if (points.count < 2) {
        [mix setVolume:1 atTime:Time([span[@"start"] doubleValue])];
        return;
    }
    for (NSUInteger i = 1; i < points.count; i++) {
        NSArray<NSNumber *> *a = points[i - 1], *b = points[i];
        CMTimeRange range = CMTimeRangeFromTimeToTime(Time(a[0].doubleValue), Time(b[0].doubleValue));
        if (!CMTIMERANGE_IS_EMPTY(range))
            [mix setVolumeRampFromStartVolume:a[1].floatValue toEndVolume:b[1].floatValue timeRange:range];
    }
}

@interface MittyShot : NSObject
@property CMTimeRange range;
@property CGSize size;
@property CGAffineTransform transform;
@end
@implementation MittyShot
@end

// Uniform shots go straight to the hardware-backed layer. A track has just one
// preferred transform, so mixed formats need per-interval geometry instead.
static AVVideoComposition *VideoLayout(AVMutableCompositionTrack *video,
                                       NSArray<MittyShot *> *shots, CMTime duration) {
    MittyShot *first = shots.firstObject;
    BOOL uniform = YES;
    CGFloat longEdge = 0;
    for (MittyShot *shot in shots) {
        if (!CGSizeEqualToSize(first.size, shot.size) ||
            !CGAffineTransformEqualToTransform(first.transform, shot.transform)) uniform = NO;
        longEdge = MAX(longEdge, MAX(shot.size.width, shot.size.height));
    }
    if (uniform) {
        video.preferredTransform = first.transform;
        return nil;
    }

    AVMutableVideoComposition *layout = [AVMutableVideoComposition videoComposition];
    CGFloat unit = ceil(longEdge / 32) * 2;
    layout.renderSize = CGSizeMake(unit * 16, unit * 9);
    layout.sourceTrackIDForFrameTiming = video.trackID;
    layout.frameDuration = CMTimeMake(1, 30);
    NSMutableArray *instructions = [NSMutableArray array];
    CMTime cursor = kCMTimeZero;
    for (NSUInteger i = 0; i <= shots.count; i++) {
        MittyShot *shot = i < shots.count ? shots[i] : nil;
        CMTime next = shot ? shot.range.start : duration;
        if (CMTimeCompare(next, cursor) > 0) {
            AVMutableVideoCompositionInstruction *gap = [AVMutableVideoCompositionInstruction videoCompositionInstruction];
            gap.timeRange = CMTimeRangeFromTimeToTime(cursor, next);
            gap.layerInstructions = @[];
            [instructions addObject:gap];
        }
        if (!shot) break;
        CGAffineTransform t = shot.transform;
        CGRect bounds = CGRectApplyAffineTransform((CGRect){CGPointZero, shot.size}, t);
        CGFloat scale = MIN(layout.renderSize.width / bounds.size.width,
                            layout.renderSize.height / bounds.size.height);
        t = CGAffineTransformConcat(t, CGAffineTransformMakeScale(scale, scale));
        t.tx += layout.renderSize.width / 2 - CGRectGetMidX(bounds) * scale;
        t.ty += layout.renderSize.height / 2 - CGRectGetMidY(bounds) * scale;
        AVMutableVideoCompositionLayerInstruction *layer =
            [AVMutableVideoCompositionLayerInstruction videoCompositionLayerInstructionWithAssetTrack:video];
        [layer setTransform:t atTime:shot.range.start];
        AVMutableVideoCompositionInstruction *step = [AVMutableVideoCompositionInstruction videoCompositionInstruction];
        step.timeRange = shot.range;
        step.layerInstructions = @[layer];
        [instructions addObject:step];
        cursor = CMTimeRangeGetEnd(shot.range);
    }
    layout.instructions = instructions;
    return layout;
}

// Runs off the main queue. Coalesce contiguous splits from a single original
// into one decoder segment, while preserving independent gain edits above.
static AVPlayerItem *MakeItem(NSDictionary *plan, NSMutableArray<MittyShot *> *shots,
                              BOOL (^cancelled)(void)) {
    AVMutableComposition *cut = [AVMutableComposition composition];
    NSMutableDictionary<NSString *, AVURLAsset *> *assets = [NSMutableDictionary dictionary];
    NSMutableArray *inputs = [NSMutableArray array];
    AVMutableCompositionTrack *video = nil;
    CMTime duration = Time([plan[@"duration"] doubleValue]);

    // Nested clips can add voices after A1 and A2.
    NSMutableOrderedSet<NSString *> *lanes = [NSMutableOrderedSet orderedSetWithArray:@[@"v1", @"a1", @"a2"]];
    for (NSDictionary *span in plan[@"spans"]) [lanes addObject:span[@"track"]];
    for (NSString *lane in lanes) {
        BOOL visual = [lane isEqual:@"v1"];
        AVMediaType type = visual ? AVMediaTypeVideo : AVMediaTypeAudio;
        AVMutableCompositionTrack *track = nil;
        AVMutableAudioMixInputParameters *mix = nil;
        NSMutableArray<NSDictionary *> *spans = [NSMutableArray array];
        for (NSDictionary *span in plan[@"spans"])
            if ([span[@"track"] isEqual:lane]) [spans addObject:span];

        for (NSUInteger i = 0; i < spans.count; ) {
            if (cancelled()) return nil;
            NSDictionary *span = spans[i++];
            NSString *path = span[@"path"];
            double start = [span[@"start"] doubleValue], end = [span[@"end"] doubleValue];
            double source = [span[@"source"] doubleValue];
            if (!assets[path]) {
                NSURL *url = [NSURL fileURLWithPath:path];
                assets[path] = [AVURLAsset URLAssetWithURL:url options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
            }
            AVURLAsset *asset = assets[path];
            AVAssetTrack *original = [asset tracksWithMediaType:type].firstObject;
            if (!original && !visual && [asset tracksWithMediaType:AVMediaTypeVideo].count) continue;
            if (!original.playable || !asset.composable) return nil;
            if (!track) {
                track = [cut addMutableTrackWithMediaType:type preferredTrackID:kCMPersistentTrackID_Invalid];
                if (!track) return nil;
                track.naturalTimeScale = Time(0).timescale;
                if (visual) video = track;
                else {
                    mix = [AVMutableAudioMixInputParameters audioMixInputParametersWithTrack:track];
                    [inputs addObject:mix];
                }
            }
            if (mix) SetGain(mix, span);
            while (i < spans.count) {
                NSDictionary *next = spans[i];
                if (![next[@"path"] isEqual:path] || fabs([next[@"start"] doubleValue] - end) > 1e-6 ||
                    fabs([next[@"source"] doubleValue] - (source + end - start)) > 1e-6) break;
                if (mix) SetGain(mix, next);
                end = [next[@"end"] doubleValue];
                i++;
            }
            // Keep the full edit in the container's clock. AVFoundation
            // supplies silence if an audio stream starts late or ends early.
            CMTime at = Time(start);
            CMTimeRange range = CMTimeRangeMake(Time(source), CMTimeSubtract(Time(end), at));
            if (!CMTIMERANGE_IS_VALID(range) || CMTIMERANGE_IS_EMPTY(range)) return nil;
            if (![track insertTimeRange:range ofTrack:original atTime:at error:nil]) return nil;
            if (visual) {
                MittyShot *shot = [MittyShot new];
                shot.range = CMTimeRangeMake(at, range.duration);
                shot.size = original.naturalSize;
                shot.transform = original.preferredTransform;
                if (!(shot.size.width > 0 && shot.size.height > 0)) return nil;
                [shots addObject:shot];
            }
        }
    }
    // AVComposition discards trailing empty edits. Fall back if the only
    // remaining source is an A1/A2 clip backed by a video with no audio.
    if (!CMTIME_IS_NUMERIC(cut.duration) || CMTimeCompare(cut.duration, duration) != 0) return nil;
    AVVideoComposition *layout = shots.count ? VideoLayout(video, shots, duration) : nil;
    AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:cut];
    item.videoComposition = layout;
    if (inputs.count) {
        AVMutableAudioMix *mix = [AVMutableAudioMix audioMix];
        mix.inputParameters = inputs;
        item.audioMix = mix;
    }
    return item;
}

// All state below belongs to the main queue. Completions hold a weak session,
// and a replaced or closed session cannot issue another transport or callback.
@interface MittyPlayer : NSObject {
    __weak WKWebView *_web;
    NSView *_surface;
    NSDictionary *_rect;
    NSColor *_previousBackground;
    AVPlayer *_player;
    id _clock, _ended, _failed;
    dispatch_block_t _preroll;
    NSArray<MittyShot *> *_shots;
    MittyCallback _callback;
    NSUInteger _seq, _seeks;
    double _target;
    BOOL _playing, _needsSeek, _seeking, _closed;
}
@property (nonatomic, copy) NSString *session;
- (void)open:(NSDictionary *)plan inView:(WKWebView *)web callback:(MittyCallback)callback;
- (void)resize:(NSDictionary *)rect;
- (void)transport:(NSDictionary *)command;
- (void)close;
@end

@implementation MittyPlayer

- (void)send:(NSString *)status error:(NSString *)error {
    if (_closed) return;
    if (_playing && [status isEqual:@"ready"] &&
        _player.timeControlStatus == AVPlayerTimeControlStatusWaitingToPlayAtSpecifiedRate)
        status = @"loading";
    double time = _player && !_needsSeek && !_seeking ? CMTimeGetSeconds(_player.currentTime) : _target;
    if (!isfinite(time)) time = _target;
    NSMutableDictionary *event = [@{
        @"session": _session, @"seq": @(_seq), @"status": status, @"time": @(time),
        @"playing": @(_playing), @"seeks": @(_seeks)
    } mutableCopy];
    if (error) event[@"error"] = error;
    CMTime at = Time(time);
    NSUInteger lo = 0, hi = _shots.count;
    while (lo < hi) {
        NSUInteger mid = lo + (hi - lo) / 2;
        if (CMTimeCompare(CMTimeRangeGetEnd(_shots[mid].range), at) <= 0) lo = mid + 1;
        else hi = mid;
    }
    if (lo < _shots.count && CMTimeRangeContainsTime(_shots[lo].range, at)) {
        event[@"width"] = @(_shots[lo].size.width);
        event[@"height"] = @(_shots[lo].size.height);
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    _callback([[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] UTF8String]);
}

// At most one delayed or running preroll. Transport and teardown never wait
// for it, and completing a preroll must never change playback intent.
- (void)cancelPreroll {
    if (_preroll) {
        dispatch_block_cancel(_preroll);
        _preroll = nil;
    }
    [_player cancelPendingPrerolls];
}

- (void)preparePausedSeek {
    __weak MittyPlayer *weak = self;
    _preroll = dispatch_block_create(0, ^{
        MittyPlayer *owner = weak;
        if (!owner || owner->_closed || owner->_playing || owner->_seeking || owner->_needsSeek) return;
        owner->_preroll = nil;
        AVPlayer *player = owner->_player;
        if (player.status != AVPlayerStatusReadyToPlay || player.rate != 0 ||
            player.currentItem.status != AVPlayerItemStatusReadyToPlay ||
            CMTimeCompare(player.currentTime, player.currentItem.duration) >= 0) return;
        // A decoder failure between the status check and this optional call
        // can raise an exception. The item observer owns playback errors.
        @try {
            [player prerollAtRate:1 completionHandler:nil];
        } @catch (NSException *exception) {
            return;
        }
    });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), _preroll);
}

- (void)close {
    if (_closed) return;
    _closed = YES;
    [self cancelPreroll];
    [_player pause];
    if (_clock) [_player removeTimeObserver:_clock];
    if (_ended) [NSNotificationCenter.defaultCenter removeObserver:_ended];
    if (_failed) [NSNotificationCenter.defaultCenter removeObserver:_failed];
    [_player.currentItem removeObserver:self forKeyPath:@"status"];
    [_player.currentItem cancelPendingSeeks];
    [(AVPlayerLayer *)_surface.layer setPlayer:nil];
    [_surface removeFromSuperview];
    if (@available(macOS 12.0, *)) {
        if (_previousBackground) _web.underPageBackgroundColor = _previousBackground;
    }
    _player = nil;
    _surface = nil;
    _shots = nil;
}

- (void)fail:(NSString *)error {
    _playing = NO;
    [self send:@"error" error:error];
    [self close];
}

- (void)resize:(NSDictionary *)rect {
    _rect = rect;
    if (!_surface) return;
    WKWebView *web = _web;
    CGFloat zoom = 1;
    if (@available(macOS 11.0, *)) zoom = web.pageZoom;
    NSRect frame = NSMakeRect([rect[@"x"] doubleValue] * zoom, [rect[@"y"] doubleValue] * zoom,
                              [rect[@"width"] doubleValue] * zoom, [rect[@"height"] doubleValue] * zoom);
    if (!web.isFlipped) frame.origin.y = NSHeight(web.bounds) - NSMaxY(frame);
    _surface.hidden = NSIsEmptyRect(frame);
    _surface.frame = [web convertRect:frame toView:web.superview];
    _surface.layer.cornerRadius = 16 * zoom;
}

// Coalesce seeks to the latest target. A pause or resume during preparation
// updates the intent without discarding the pending seek or restarting audio.
- (void)applyTransport {
    if (_closed || _seeking || _player.currentItem.status != AVPlayerItemStatusReadyToPlay) return;
    if (!_needsSeek) {
        if (_playing) [_player play];
        else [_player pause];
        [self send:@"ready" error:nil];
        return;
    }
    [_player pause];
    _needsSeek = NO;
    _seeking = YES;
    _seeks++;
    __weak MittyPlayer *weak = self;
    [_player seekToTime:Time(_target) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero
        completionHandler:^(BOOL finished) {
            dispatch_async(dispatch_get_main_queue(), ^{
                MittyPlayer *owner = weak;
                if (!owner || owner->_closed) return;
                owner->_seeking = NO;
                if (!finished && !owner->_needsSeek) [owner fail:@"Could not seek in the native timeline."];
                else {
                    [owner applyTransport];
                    if (!owner->_closed && !owner->_playing && !owner->_seeking && !owner->_needsSeek)
                        [owner preparePausedSeek];
                }
            });
        }];
}

- (void)transport:(NSDictionary *)command {
    if (_closed || [command[@"seq"] unsignedIntegerValue] < _seq) return;
    [self cancelPreroll];
    _seq = [command[@"seq"] unsignedIntegerValue];
    _playing = [command[@"playing"] boolValue];
    if (!command[@"seek"] || [command[@"seek"] boolValue]) {
        _target = [command[@"time"] doubleValue];
        _needsSeek = YES;
    }
    [self applyTransport];
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object
                        change:(NSDictionary *)change context:(void *)context {
    __weak MittyPlayer *weak = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        MittyPlayer *owner = weak;
        if (!owner || owner->_closed) return;
        if (owner->_player.currentItem.status == AVPlayerItemStatusFailed)
            [owner fail:@"The native player could not decode this timeline."];
        else if (owner->_needsSeek) [owner applyTransport];
    });
}

- (void)attachSurface:(WKWebView *)web {
    // Wry disables background drawing for our configured window color. Clear
    // its under-page fill while the monitor is showing, leaving WebKit above
    // the player for pointer handling, captions, opacity and other overlays.
    if (@available(macOS 12.0, *)) {
        _previousBackground = web.underPageBackgroundColor;
        web.underPageBackgroundColor = NSColor.clearColor;
    }
    AVPlayerLayer *layer = [AVPlayerLayer playerLayerWithPlayer:nil];
    layer.videoGravity = AVLayerVideoGravityResizeAspect;
    layer.backgroundColor = NSColor.blackColor.CGColor;
    layer.masksToBounds = YES;
    _surface = [[NSView alloc] initWithFrame:NSZeroRect];
    _surface.layer = layer;
    _surface.wantsLayer = YES;
    [web.superview addSubview:_surface positioned:NSWindowBelow relativeTo:web];
    [self resize:_rect];
}

- (void)install:(AVPlayerItem *)item shots:(NSArray<MittyShot *> *)shots {
    if (_closed) return;
    if (!item) {
        [self fail:@"The native player cannot compose one or more media sources."];
        return;
    }
    _shots = shots;
    // WebKit owns the complete picture on layered cuts. In audio-only
    // sessions leave both the view hierarchy and the page background alone.
    if (shots.count) {
        if (!_web.superview) {
            [self fail:@"The native monitor is unavailable."];
            return;
        }
        [self attachSurface:_web];
    }
    _player = [AVPlayer playerWithPlayerItem:item];
    [(AVPlayerLayer *)_surface.layer setPlayer:_player];
    __weak MittyPlayer *weak = self;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    _failed = [center addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification
                                 object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        [weak fail:@"The native player stopped decoding this timeline."];
    }];
    _ended = [center addObserverForName:AVPlayerItemDidPlayToEndTimeNotification
                                object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        MittyPlayer *owner = weak;
        if (!owner || owner->_closed || owner->_seeking || !owner->_playing) return;
        owner->_playing = NO;
        [owner send:@"ended" error:nil];
    }];
    _clock = [_player addPeriodicTimeObserverForInterval:CMTimeMake(1, 10)
                                                  queue:dispatch_get_main_queue() usingBlock:^(CMTime time) {
        MittyPlayer *owner = weak;
        if (owner && owner->_playing && !owner->_seeking && !owner->_needsSeek)
            [owner send:@"ready" error:nil];
    }];
    [item addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionInitial context:NULL];
}

- (void)open:(NSDictionary *)plan inView:(WKWebView *)web callback:(MittyCallback)callback {
    _session = [plan[@"session"] copy];
    _callback = callback;
    _web = web;
    _rect = plan[@"rect"];
    [self transport:plan];
    [self send:@"loading" error:nil];

    static dispatch_queue_t preparation;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        preparation = dispatch_queue_create("com.sonnyproto.mitty.timeline", DISPATCH_QUEUE_SERIAL);
    });
    __weak MittyPlayer *weak = self;
    dispatch_async(preparation, ^{
        @autoreleasepool {
            if (!weak) return;
            NSMutableArray *shots = [NSMutableArray array];
            AVPlayerItem *item;
            @try {
                item = MakeItem(plan, shots, ^BOOL{ return weak == nil; });
            } @catch (NSException *exception) {
                item = nil;
            }
            dispatch_async(dispatch_get_main_queue(), ^{ [weak install:item shots:shots]; });
        }
    });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        MittyPlayer *owner = weak;
        if (owner && !owner->_closed && (owner->_seeks == 0 || (owner->_seeks == 1 && owner->_seeking)))
            [owner fail:@"The native player timed out preparing the timeline."];
    });
}
@end

// Called on the main queue by Tauri. Parse before returning so no borrowed
// input pointers escape. Shutdown is also valid after the window is detached.
void mitty_player_command(void *wkWebView, const char *json, MittyCallback callback) {
    static MittyPlayer *current;
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json length:strlen(json)];
        NSDictionary *command = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSString *op = command[@"op"];
        if ([op isEqual:@"open"] || [op isEqual:@"shutdown"]) {
            [current close];
            current = nil;
            if ([op isEqual:@"open"]) {
                current = [MittyPlayer new];
                [current open:command inView:(__bridge WKWebView *)wkWebView callback:callback];
            }
        } else if ([current.session isEqual:command[@"session"]]) {
            if ([op isEqual:@"close"]) {
                [current close];
                current = nil;
            } else if ([op isEqual:@"rect"]) {
                [current resize:command[@"rect"]];
            } else if ([op isEqual:@"transport"]) {
                [current transport:command];
            }
        }
    }
}
