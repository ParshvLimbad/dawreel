// macOS: screen and system sound with ScreenCaptureKit, the microphone and the files with AVFoundation.
// Everything is stamped with the host clock in 100 ns units. mac.rs calls these functions.
#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AVFoundation/AVFoundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <arpa/inet.h>
#import <ifaddrs.h>
#import <net/if.h>
#import <stdatomic.h>

static const int RATE = 48000, FPS = 60;

static void put(char *out, int size, NSString *text) { if (out && size > 0) strlcpy(out, text.UTF8String ?: "", size); }
static int64_t units(CMTime t) { return CMTimeConvertScale(t, 10000000, kCMTimeRoundingMethod_Default).value; }
int64_t dr_now(void) { return units(CMClockGetTime(CMClockGetHostTimeClock())); }

/* ---------- capture ---------- */

@interface Packet : NSObject
@property int64_t at;
@property NSData *data; // interleaved stereo float
@end
@implementation Packet
@end

@interface Capture : NSObject <SCStreamOutput, SCStreamDelegate, AVCaptureAudioDataOutputSampleBufferDelegate> {
@public
    CVPixelBufferRef current;
    CFMutableArrayRef pictures;       // pixel buffers that are waiting
    NSMutableArray<NSNumber *> *times;
    NSMutableArray<Packet *> *sound, *voice;
    dispatch_semaphore_t first;
    BOOL seen, wait;                  // wait: a test acts as if the screen never sends a picture
    int statuses[8];                  // how often each SCFrameStatus came, for error messages
    NSString *ended;
}
@property SCStream *stream;
@property AVCaptureSession *session;
@property id activity;
@end

@implementation Capture
- (instancetype)init {
    if ((self = [super init])) {
        pictures = CFArrayCreateMutable(NULL, 0, &kCFTypeArrayCallBacks);
        times = [NSMutableArray new]; sound = [NSMutableArray new]; voice = [NSMutableArray new];
        first = dispatch_semaphore_create(0);
    }
    return self;
}
- (void)dealloc { if (current) CVPixelBufferRelease(current); CFRelease(pictures); }

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error { @synchronized(self) { ended = error.localizedDescription ?: @"The screen capture stopped."; } }

- (void)add:(CMSampleBufferRef)buffer at:(CMTime)at to:(NSMutableArray<Packet *> *)list {
    const AudioStreamBasicDescription *f = CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(buffer));
    CMItemCount n = CMSampleBufferGetNumSamples(buffer);
    if (!f || n <= 0 || !(f->mFormatFlags & kAudioFormatFlagIsFloat) || f->mBitsPerChannel != 32) return;
    size_t size = 0;
    if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(buffer, &size, NULL, 0, NULL, NULL, 0, NULL) != noErr) return;
    AudioBufferList *list2 = malloc(size);
    CMBlockBufferRef block = NULL;
    if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(buffer, NULL, list2, size, NULL, NULL, kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &block) == noErr && list2->mNumberBuffers > 0) {
        NSMutableData *data = [NSMutableData dataWithLength:n * 8];
        float *out = data.mutableBytes;
        BOOL split = list2->mNumberBuffers > 1;
        const float *l = list2->mBuffers[0].mData, *r = split ? list2->mBuffers[1].mData : NULL;
        int ch = split ? 1 : MAX(1, (int)list2->mBuffers[0].mNumberChannels);
        n = MIN(n, (CMItemCount)(list2->mBuffers[0].mDataByteSize / 4 / ch));
        for (CMItemCount i = 0; i < n; i++) { out[i * 2] = l[i * ch]; out[i * 2 + 1] = split ? r[i] : l[i * ch + (ch > 1)]; }
        data.length = n * 8;
        Packet *p = [Packet new]; p.at = units(at); p.data = data;
        @synchronized(self) { [list addObject:p]; }
    }
    if (block) CFRelease(block);
    free(list2);
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)buffer ofType:(SCStreamOutputType)type {
    if (!CMSampleBufferIsValid(buffer)) return;
    if (type == SCStreamOutputTypeAudio) { [self add:buffer at:CMSampleBufferGetPresentationTimeStamp(buffer) to:sound]; return; }
    if (type != SCStreamOutputTypeScreen) return;
    CVPixelBufferRef picture = CMSampleBufferGetImageBuffer(buffer);
    NSArray *all = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(buffer, false);
    NSNumber *status = [all.firstObject objectForKey:SCStreamFrameInfoStatus];
    NSInteger what = status ? status.integerValue : SCFrameStatusComplete;
    @synchronized(self) {
        if (what >= 0 && what < 7) statuses[what]++; else statuses[7]++;
        // Complete is a new picture. On a still screen the only one can be marked Started, so until there is a
        // picture anything that has one will do.
        if (!picture || wait || (seen && what != SCFrameStatusComplete && what != SCFrameStatusStarted)) return;
        [self show:picture at:units(CMSampleBufferGetPresentationTimeStamp(buffer))];
    }
}
- (void)show:(CVPixelBufferRef)picture at:(int64_t)at {
    @synchronized(self) {
        CFArrayAppendValue(pictures, picture);
        [times addObject:@(at)];
        if (!seen) { seen = YES; dispatch_semaphore_signal(first); }
    }
}
- (int)heard { @synchronized(self) { int n = 0; for (int i = 0; i < 8; i++) n += statuses[i]; return n; } }
- (NSString *)details {
    @synchronized(self) {
        return [NSString stringWithFormat:@"(complete %d, idle %d, blank %d, suspended %d, started %d, stopped %d, other %d; macOS %@)", statuses[SCFrameStatusComplete], statuses[SCFrameStatusIdle], statuses[SCFrameStatusBlank], statuses[SCFrameStatusSuspended], statuses[SCFrameStatusStarted], statuses[SCFrameStatusStopped], statuses[7], NSProcessInfo.processInfo.operatingSystemVersionString];
    }
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)buffer fromConnection:(AVCaptureConnection *)connection {
    CMTime at = CMSampleBufferGetPresentationTimeStamp(buffer);
    CMClockRef own = self.session.synchronizationClock;
    if (own) at = CMSyncConvertTime(at, own, CMClockGetHostTimeClock());
    [self add:buffer at:at to:voice];
}
@end

static NSArray<AVCaptureDevice *> *inputs(void) {
    // Not @available: Rust links without the clang helper that needs.
    BOOL sonoma = [NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){ 14, 0, 0 }];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
    NSArray *kinds = sonoma ? @[AVCaptureDeviceTypeMicrophone, AVCaptureDeviceTypeExternal] : @[AVCaptureDeviceTypeBuiltInMicrophone, AVCaptureDeviceTypeExternalUnknown];
#pragma clang diagnostic pop
    return [AVCaptureDeviceDiscoverySession discoverySessionWithDeviceTypes:kinds mediaType:AVMediaTypeAudio position:AVCaptureDevicePositionUnspecified].devices;
}
// One "id<tab>name" line per microphone.
void dr_microphones(char *out, int size) {
    @autoreleasepool {
        NSMutableString *all = [NSMutableString new];
        for (AVCaptureDevice *d in inputs()) [all appendFormat:@"%@\t%@\n", d.uniqueID, d.localizedName];
        put(out, size, all);
    }
}

static NSString *listen_to(Capture *c, NSString *wanted) {
    dispatch_semaphore_t asked = dispatch_semaphore_create(0);
    __block BOOL allowed = NO;
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL ok) { allowed = ok; dispatch_semaphore_signal(asked); }];
    dispatch_semaphore_wait(asked, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC));
    if (!allowed) return @"DawReel may not use the microphone yet. Allow it in System Settings > Privacy & Security > Microphone, then pick it again.";
    AVCaptureDevice *device = nil;
    for (AVCaptureDevice *d in inputs()) if ([d.uniqueID isEqualToString:wanted]) device = d;
    NSError *error = nil;
    AVCaptureDeviceInput *input = device ? [AVCaptureDeviceInput deviceInputWithDevice:device error:&error] : nil;
    AVCaptureSession *s = [AVCaptureSession new];
    AVCaptureAudioDataOutput *output = [AVCaptureAudioDataOutput new];
    if (!input || ![s canAddInput:input] || ![s canAddOutput:output]) return @"The microphone could not be opened. Pick another one.";
    [s addInput:input];
    output.audioSettings = @{ AVFormatIDKey: @(kAudioFormatLinearPCM), AVSampleRateKey: @(RATE), AVNumberOfChannelsKey: @2, AVLinearPCMBitDepthKey: @32, AVLinearPCMIsFloatKey: @YES, AVLinearPCMIsBigEndianKey: @NO, AVLinearPCMIsNonInterleaved: @NO };
    [output setSampleBufferDelegate:c queue:dispatch_queue_create("dawreel.voice", DISPATCH_QUEUE_SERIAL)];
    [s addOutput:output];
    c.session = s;
    [s startRunning];
    return nil;
}

// A still picture for when the stream has none yet. Needs macOS 14.
static BOOL still(Capture *c, SCContentFilter *filter, SCStreamConfiguration *how) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
    if (!NSClassFromString(@"SCScreenshotManager")) return NO;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL ok = NO;
    [SCScreenshotManager captureSampleBufferWithFilter:filter configuration:how completionHandler:^(CMSampleBufferRef b, NSError *e) {
        CVPixelBufferRef p = b ? CMSampleBufferGetImageBuffer(b) : NULL;
        if (p && CVPixelBufferGetPixelFormatType(p) == kCVPixelFormatType_32BGRA && CVPixelBufferGetWidth(p) == how.width && CVPixelBufferGetHeight(p) == how.height) { [c show:p at:dr_now()]; ok = YES; }
        else NSLog(@"DawReel: no still picture: %@", e);
        dispatch_semaphore_signal(done);
    }];
#pragma clang diagnostic pop
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
    return ok;
}

static NSString *DENIED = @"macOS has not allowed DawReel to record the screen yet. Open System Settings > Privacy & Security > Screen & System Audio Recording, switch DawReel on, then quit DawReel and open it again.";

void dr_close(void *p);
// x and y are the display's top left corner in points. own: keep this app's windows out of the picture.
void *dr_open(double x, double y, const char *mic, int own, int *width, int *height, char *info, char *why, int size) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess()) { put(why, size, DENIED); return NULL; }
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block SCShareableContent *content = nil;
        __block NSError *failed = nil;
        [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *c, NSError *e) { content = c; failed = e; dispatch_semaphore_signal(done); }];
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC));
        if (!content) { put(why, size, failed.code == SCStreamErrorUserDeclined ? DENIED : failed.localizedDescription ?: @"macOS did not answer. Try again."); return NULL; }

        SCDisplay *display = content.displays.firstObject;
        for (SCDisplay *d in content.displays) if (CGRectContainsPoint(CGDisplayBounds(d.displayID), CGPointMake(x + 1, y + 1))) display = d;
        if (!display) { put(why, size, @"No display found."); return NULL; }
        NSMutableArray *hide = [NSMutableArray new];
        if (own) for (SCRunningApplication *a in content.applications) if (a.processID == getpid()) [hide addObject:a];
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingApplications:hide exceptingWindows:@[]];

        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display.displayID);
        double scale = mode ? (double)CGDisplayModeGetPixelWidth(mode) / MAX(1, CGDisplayModeGetWidth(mode)) : 1;
        if (mode) CGDisplayModeRelease(mode);
        double fit = MIN(1, 3840 / (display.width * scale)); // the most every Mac's H.264 encoder takes
        *width = (int)(display.width * scale * fit) & ~1;
        *height = (int)(display.height * scale * fit) & ~1;
        SCStreamConfiguration *how = [SCStreamConfiguration new];
        how.width = *width; how.height = *height;
        how.minimumFrameInterval = CMTimeMake(1, FPS);
        how.pixelFormat = kCVPixelFormatType_32BGRA;
        how.colorSpaceName = kCGColorSpaceSRGB;
        how.queueDepth = 8;
        how.showsCursor = YES;
        how.capturesAudio = YES; how.sampleRate = RATE; how.channelCount = 2;
        how.excludesCurrentProcessAudio = YES;

        Capture *c = [Capture new];
        c.activity = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical reason:@"Showing and recording the screen"];
        c->wait = getenv("DAWREEL_STILL") != NULL;
        dispatch_queue_t queue = dispatch_queue_create("dawreel.capture", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
        NSString *trouble = nil;
        BOOL ok = NO;
        for (int attempt = 0; attempt < 2 && !ok; attempt++) {
            NSError *error = nil;
            SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:how delegate:c];
            if (![stream addStreamOutput:c type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&error] || ![stream addStreamOutput:c type:SCStreamOutputTypeAudio sampleHandlerQueue:queue error:&error]) { trouble = error.localizedDescription ?: @"The screen capture could not be set up."; break; }
            c.stream = stream;
            dispatch_semaphore_t started = dispatch_semaphore_create(0);
            __block NSError *e2 = nil;
            [stream startCaptureWithCompletionHandler:^(NSError *e) { e2 = e; dispatch_semaphore_signal(started); }];
            // macOS may be asking the user something right now, so this can take as long as they do.
            if (dispatch_semaphore_wait(started, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC)) != 0) { trouble = [@"macOS did not start the screen capture. If it is asking for permission, allow it and press Record. " stringByAppendingString:[c details]]; break; }
            if (e2) { trouble = e2.code == SCStreamErrorUserDeclined ? DENIED : [NSString stringWithFormat:@"%@ (code %ld)", e2.localizedDescription, (long)e2.code]; break; }
            // The first picture has to be there before anything can be recorded.
            ok = dispatch_semaphore_wait(c->first, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) == 0;
            if (!ok) {
                NSLog(@"DawReel: no picture yet %@", [c details]);
                // It says that nothing changes on screen: take a still one, the stream follows as soon as something moves.
                if ([c heard] > 0) ok = still(c, filter, how);
                c->wait = NO;
            }
            if (!ok) {
                trouble = [@"macOS did not send a picture of the screen. Press Record to try again. " stringByAppendingString:[c details]];
                dispatch_semaphore_t stopped = dispatch_semaphore_create(0);
                [stream stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_semaphore_signal(stopped); }];
                dispatch_semaphore_wait(stopped, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
                @synchronized(c) { c->ended = nil; }
            }
        }
        if (ok) { trouble = nil; NSLog(@"DawReel: capturing %@", [c details]); }
        if (ok && mic) trouble = listen_to(c, @(mic));
        void *p = (void *)CFBridgingRetain(c);
        if (trouble) { put(why, size, trouble); dr_close(p); return NULL; }
        put(info, size, [NSString stringWithFormat:@"%dx%d; recorded %d Hz, 2 ch, 32 bit float", *width, *height, RATE]);
        return p;
    }
}

void dr_close(void *p) {
    @autoreleasepool {
        Capture *c = CFBridgingRelease(p);
        [c.session stopRunning];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [c.stream stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_semaphore_signal(done); }];
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
        if (c.activity) [NSProcessInfo.processInfo endActivity:c.activity];
    }
}

int dr_ended(void *p, char *why, int size) {
    Capture *c = (__bridge Capture *)p;
    @synchronized(c) { if (c->ended) put(why, size, c->ended); return c->ended != nil; }
}
int dr_next(void *p, int64_t *at) {
    Capture *c = (__bridge Capture *)p;
    @synchronized(c) { if (!c->times.count) return 0; *at = c->times.firstObject.longLongValue; return 1; }
}
void dr_take(void *p) {
    Capture *c = (__bridge Capture *)p;
    @synchronized(c) {
        if (!c->times.count) return;
        CVPixelBufferRef next = (CVPixelBufferRef)CFArrayGetValueAtIndex(c->pictures, 0);
        CVPixelBufferRetain(next);
        if (c->current) CVPixelBufferRelease(c->current);
        c->current = next;
        CFArrayRemoveValueAtIndex(c->pictures, 0);
        [c->times removeObjectAtIndex:0];
    }
}
// Hands over one packet; returns its number of frames, 0 if there is none. Free the data with free().
int dr_sound(void *p, int voice, int64_t *at, float **data) {
    @autoreleasepool {
        Capture *c = (__bridge Capture *)p;
        Packet *packet;
        @synchronized(c) {
            NSMutableArray<Packet *> *list = voice ? c->voice : c->sound;
            packet = list.firstObject;
            if (!packet) return 0;
            [list removeObjectAtIndex:0];
        }
        *at = packet.at;
        *data = malloc(MAX(packet.data.length, 8));
        memcpy(*data, packet.data.bytes, packet.data.length);
        return (int)(packet.data.length / 8);
    }
}
// Locks the current picture for reading; call dr_unlock afterwards.
const uint8_t *dr_lock(void *p, int *pitch) {
    Capture *c = (__bridge Capture *)p;
    if (!c->current || CVPixelBufferLockBaseAddress(c->current, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) return NULL;
    *pitch = (int)CVPixelBufferGetBytesPerRow(c->current);
    return CVPixelBufferGetBaseAddress(c->current);
}
void dr_unlock(void *p) { CVPixelBufferUnlockBaseAddress(((__bridge Capture *)p)->current, kCVPixelBufferLock_ReadOnly); }

/* ---------- the file ---------- */

@interface Film : NSObject
@property AVAssetWriter *writer;
@property AVAssetWriterInput *video, *audio;
@property AVAssetWriterInputPixelBufferAdaptor *adaptor;
@property CMFormatDescriptionRef format;
@property int w, h;
@end
@implementation Film
- (void)dealloc { if (_format) CFRelease(_format); }
@end

static int trouble(Film *f, char *why, int size) { put(why, size, f.writer.error.localizedDescription ?: @"The video could not be written."); return 0; }

void *dr_film(const char *path, int w, int h, int bitrate, char *why, int size) {
    @autoreleasepool {
        NSURL *file = [NSURL fileURLWithPath:@(path)];
        [NSFileManager.defaultManager removeItemAtURL:file error:nil];
        NSError *error = nil;
        Film *f = [Film new];
        f.w = w; f.h = h;
        f.writer = [AVAssetWriter assetWriterWithURL:file fileType:AVFileTypeMPEG4 error:&error];
        if (!f.writer) { put(why, size, error.localizedDescription); return NULL; }
        f.video = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{
            AVVideoCodecKey: AVVideoCodecTypeH264, AVVideoWidthKey: @(w), AVVideoHeightKey: @(h),
            AVVideoColorPropertiesKey: @{ AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2 },
            AVVideoCompressionPropertiesKey: @{ AVVideoAverageBitRateKey: @(bitrate), AVVideoExpectedSourceFrameRateKey: @(FPS), AVVideoMaxKeyFrameIntervalKey: @(FPS), AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel, AVVideoAllowFrameReorderingKey: @NO },
        }];
        f.audio = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio outputSettings:@{ AVFormatIDKey: @(kAudioFormatMPEG4AAC), AVSampleRateKey: @(RATE), AVNumberOfChannelsKey: @2, AVEncoderBitRateKey: @192000 }];
        f.video.expectsMediaDataInRealTime = f.audio.expectsMediaDataInRealTime = YES;
        f.adaptor = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:f.video sourcePixelBufferAttributes:@{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA), (id)kCVPixelBufferWidthKey: @(w), (id)kCVPixelBufferHeightKey: @(h), (id)kCVPixelBufferIOSurfacePropertiesKey: @{} }];
        [f.writer addInput:f.video];
        [f.writer addInput:f.audio];
        AudioStreamBasicDescription pcm = { RATE, kAudioFormatLinearPCM, kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, 8, 1, 8, 2, 32, 0 };
        CMFormatDescriptionRef format = NULL;
        CMAudioFormatDescriptionCreate(NULL, &pcm, 0, NULL, 0, NULL, NULL, &format);
        f.format = format;
        if (![f.writer startWriting]) { trouble(f, why, size); return NULL; }
        [f.writer startSessionAtSourceTime:kCMTimeZero];
        return (void *)CFBridgingRetain(f);
    }
}

static BOOL ready(Film *f, AVAssetWriterInput *input) {
    for (int i = 0; i < 3000 && f.writer.status == AVAssetWriterStatusWriting; i++) { if (input.readyForMoreMediaData) return YES; usleep(1000); }
    return NO;
}

int dr_film_picture(void *p, void *screen, int x, int y, int64_t n, char *why, int size) {
    @autoreleasepool {
        Film *f = (__bridge Film *)p;
        CVPixelBufferRef from = ((__bridge Capture *)screen)->current, to = NULL;
        if (!from || !ready(f, f.video)) return trouble(f, why, size);
        if (CVPixelBufferPoolCreatePixelBuffer(NULL, f.adaptor.pixelBufferPool, &to) != kCVReturnSuccess) return trouble(f, why, size);
        CVPixelBufferLockBaseAddress(from, kCVPixelBufferLock_ReadOnly);
        CVPixelBufferLockBaseAddress(to, 0);
        size_t a = CVPixelBufferGetBytesPerRow(from), b = CVPixelBufferGetBytesPerRow(to);
        const uint8_t *s = CVPixelBufferGetBaseAddress(from);
        uint8_t *d = CVPixelBufferGetBaseAddress(to);
        for (int row = 0; row < f.h; row++) memcpy(d + row * b, s + (row + y) * a + x * 4, f.w * 4);
        CVPixelBufferUnlockBaseAddress(to, 0);
        CVPixelBufferUnlockBaseAddress(from, kCVPixelBufferLock_ReadOnly);
        CVBufferPropagateAttachments(from, to);
        BOOL ok = [f.adaptor appendPixelBuffer:to withPresentationTime:CMTimeMake(n, FPS)];
        CVPixelBufferRelease(to);
        return ok ? 1 : trouble(f, why, size);
    }
}

int dr_film_sound(void *p, const float *x, int frames, int64_t at, char *why, int size) {
    @autoreleasepool {
        Film *f = (__bridge Film *)p;
        if (!ready(f, f.audio)) return trouble(f, why, size);
        CMBlockBufferRef block = NULL;
        CMSampleBufferRef sample = NULL;
        OSStatus s = CMBlockBufferCreateWithMemoryBlock(NULL, NULL, frames * 8, NULL, NULL, 0, frames * 8, kCMBlockBufferAssureMemoryNowFlag, &block);
        if (!s) s = CMBlockBufferReplaceDataBytes(x, block, 0, frames * 8);
        if (!s) s = CMAudioSampleBufferCreateReadyWithPacketDescriptions(NULL, block, f.format, frames, CMTimeMake(at, RATE), NULL, &sample);
        BOOL ok = !s && [f.audio appendSampleBuffer:sample];
        if (sample) CFRelease(sample);
        if (block) CFRelease(block);
        return ok ? 1 : trouble(f, why, size);
    }
}

int dr_film_finish(void *p, int64_t frames, char *why, int size) {
    @autoreleasepool {
        Film *f = CFBridgingRelease(p);
        if (f.writer.status != AVAssetWriterStatusWriting) return trouble(f, why, size);
        [f.video markAsFinished];
        [f.audio markAsFinished];
        if (frames > 0) [f.writer endSessionAtSourceTime:CMTimeMake(frames, FPS)];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [f.writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
        dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
        return f.writer.status == AVAssetWriterStatusCompleted ? 1 : trouble(f, why, size);
    }
}

/* ---------- AAC for exports ---------- */
// Safari's engine only learned to encode sound in version 26, so macOS does it for the page.

typedef struct { const float *x; UInt32 left; } Feed;
static OSStatus feed(AudioConverterRef c, UInt32 *packets, AudioBufferList *data, AudioStreamPacketDescription **d, void *user) {
    Feed *f = user;
    *packets = MIN(*packets, f->left);
    data->mNumberBuffers = 1;
    data->mBuffers[0] = (AudioBuffer){ 2, *packets * 8, (void *)f->x };
    f->x += *packets * 2; f->left -= *packets;
    return noErr;
}
// Writes [u32 size][packet] for every packet; returns the bytes used, or -1.
int64_t dr_aac(const float *x, int frames, int rate, int bitrate, uint8_t *out, int64_t room) {
    AudioStreamBasicDescription in = { rate, kAudioFormatLinearPCM, kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, 8, 1, 8, 2, 32, 0 }, aac = { rate, kAudioFormatMPEG4AAC, 0, 0, 1024, 0, 2, 0, 0 };
    AudioConverterRef c = NULL;
    if (AudioConverterNew(&in, &aac, &c) != noErr) return -1;
    UInt32 bits = (UInt32)bitrate, best = kAudioConverterQuality_Max, most = 0, size = sizeof most;
    AudioConverterSetProperty(c, kAudioConverterEncodeBitRate, sizeof bits, &bits);
    AudioConverterSetProperty(c, kAudioConverterCodecQuality, sizeof best, &best);
    AudioConverterGetProperty(c, kAudioConverterPropertyMaximumOutputPacketSize, &size, &most);
    Feed f = { x, (UInt32)frames };
    int64_t used = 0;
    while (used + 4 + most <= room) {
        UInt32 one = 1;
        AudioStreamPacketDescription d;
        AudioBufferList list = { 1, { { 2, most, out + used + 4 } } };
        if (AudioConverterFillComplexBuffer(c, feed, &f, &one, &list, &d) != noErr) { used = -1; break; }
        if (!one) break;
        UInt32 n = list.mBuffers[0].mDataByteSize;
        memcpy(out + used, &n, 4);
        used += 4 + n;
    }
    AudioConverterDispose(c);
    return used;
}

/* ---------- small things ---------- */

void dr_pick_folder(const char *from, char *out, int size) {
    out[0] = 0;
    NSString *start = @(from);
    void (^ask)(void) = ^{
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.canChooseDirectories = YES; panel.canChooseFiles = NO; panel.canCreateDirectories = YES; panel.prompt = @"Choose";
        if (start.length) panel.directoryURL = [NSURL fileURLWithPath:start isDirectory:YES];
        if ([panel runModal] == NSModalResponseOK && panel.URL) put(out, size, panel.URL.path);
    };
    if (NSThread.isMainThread) ask(); else dispatch_sync(dispatch_get_main_queue(), ask);
}
void dr_clock(uint32_t *out) {
    time_t t = time(NULL);
    struct tm m;
    localtime_r(&t, &m);
    uint32_t all[] = { m.tm_year + 1900, m.tm_mon + 1, m.tm_mday, m.tm_hour, m.tm_min, m.tm_sec };
    memcpy(out, all, sizeof all);
}
// One "name<tab>address" line per Wi-Fi or Ethernet address. VPNs use utun adapters, which are left out.
void dr_addresses(char *out, int size) {
    @autoreleasepool {
        NSMutableString *all = [NSMutableString new];
        struct ifaddrs *list = NULL;
        if (getifaddrs(&list) == 0) {
            for (struct ifaddrs *a = list; a; a = a->ifa_next) {
                if (!a->ifa_addr || a->ifa_addr->sa_family != AF_INET || strncmp(a->ifa_name, "en", 2) || !(a->ifa_flags & IFF_UP) || !(a->ifa_flags & IFF_RUNNING)) continue;
                char text[INET_ADDRSTRLEN];
                inet_ntop(AF_INET, &((struct sockaddr_in *)a->ifa_addr)->sin_addr, text, sizeof text);
                if (strncmp(text, "169.254.", 8)) [all appendFormat:@"%s\t%s\n", a->ifa_name, text];
            }
            freeifaddrs(list);
        }
        put(out, size, all);
    }
}
