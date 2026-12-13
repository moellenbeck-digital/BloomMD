#import <AppKit/AppKit.h>
#include <atomic>
#include <cstdlib>
#include <cstring>

// AppKit runs on the host's main thread; Bun only starts the dialog and collects its result.
static std::atomic<bool> active(false);
static std::atomic<char *> completed(nullptr);

static void finish(id value) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    NSString *text = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    completed.store(strdup(text.UTF8String));
}

extern "C" bool bloommdOpenFolder(const char *startingFolder) {
    if (active.exchange(true)) return false;
    NSString *path = [NSString stringWithUTF8String:startingFolder];
    dispatch_async(dispatch_get_main_queue(), ^{
        @try {
            NSOpenPanel *panel = [NSOpenPanel openPanel];
            panel.canChooseFiles = NO;
            panel.canChooseDirectories = YES;
            panel.canCreateDirectories = YES;
            panel.allowsMultipleSelection = NO;
            panel.directoryURL = [NSURL fileURLWithPath:path];
            [panel beginWithCompletionHandler:^(NSModalResponse response) {
                finish(response == NSModalResponseOK ? @[panel.URL.path] : @[]);
            }];
        } @catch (NSException *exception) {
            finish(@{@"error": exception.reason ?: @"The folder dialog could not be opened."});
        }
    });
    return true;
}

extern "C" char *bloommdTakeFolderResult() {
    char *result = completed.exchange(nullptr);
    if (result) active.store(false);
    return result;
}

extern "C" void bloommdFreeFolderResult(char *result) {
    free(result);
}
