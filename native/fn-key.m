// Monitors the macOS Fn / Globe key (kVK_Function, keyCode 63) for Orchestaff's focused windows.
// Chromium drops Fn flagsChanged events, so DOM keydown/keyup never sees Fn on macOS.
// A local NSEvent monitor needs no Accessibility or Input Monitoring permission because it
// only observes events already delivered to this app. Events are always returned untouched.
#define NAPI_VERSION 8
#include <node_api.h>
#import <AppKit/AppKit.h>

static const unsigned short kFnKeyCode = 63; // kVK_Function (0x3F)
static const NSEventModifierFlags kOtherModifiers =
  NSEventModifierFlagShift | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand;

@interface OrinFnMonitor : NSObject
@property (nonatomic, strong) id monitor;
@property (nonatomic, strong) id resignObserver;
@property (nonatomic, assign) BOOL fnDown;
@property (nonatomic, assign) napi_threadsafe_function tsfn;
@property (nonatomic, assign) napi_env env;
@end

@implementation OrinFnMonitor
@end

static OrinFnMonitor *gMonitor = nil;
static void cleanupHook(void *arg);

static void callJs(napi_env env, napi_value jsCb, void *context, void *data) {
  (void)context;
  if (!env || !jsCb || !data) return;
  napi_value recv, arg;
  if (napi_get_undefined(env, &recv) != napi_ok) return;
  if (napi_create_string_utf8(env, (const char *)data, NAPI_AUTO_LENGTH, &arg) != napi_ok) return;
  napi_status status = napi_call_function(env, recv, jsCb, 1, &arg, NULL);
  if (status == napi_pending_exception) {
    napi_value ignored;
    napi_get_and_clear_last_exception(env, &ignored);
  }
}

static void emitEvent(OrinFnMonitor *monitor, const char *kind) {
  if (!monitor || !monitor.tsfn) return;
  napi_call_threadsafe_function(monitor.tsfn, (void *)kind, napi_tsfn_nonblocking);
}

static void stopMonitor(BOOL removeHook) {
  OrinFnMonitor *monitor = gMonitor;
  if (!monitor) return;
  gMonitor = nil;
  if (monitor.monitor) {
    [NSEvent removeMonitor:monitor.monitor];
    monitor.monitor = nil;
  }
  if (monitor.resignObserver) {
    [[NSNotificationCenter defaultCenter] removeObserver:monitor.resignObserver];
    monitor.resignObserver = nil;
  }
  napi_env env = monitor.env;
  napi_threadsafe_function tsfn = monitor.tsfn;
  monitor.env = NULL;
  monitor.tsfn = NULL;
  monitor.fnDown = NO;
  if (removeHook && env) {
    napi_remove_env_cleanup_hook(env, cleanupHook, NULL);
  }
  if (tsfn) {
    napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
  }
}

static void cleanupHook(void *arg) {
  (void)arg;
  stopMonitor(NO);
}

static napi_value start(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  napi_valuetype type = napi_undefined;
  if (argc < 1 || napi_typeof(env, args[0], &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, NULL, "Expected a callback function.");
    return NULL;
  }
  if (![NSThread isMainThread]) {
    napi_throw_error(env, NULL, "Fn key monitoring must start on the main thread.");
    return NULL;
  }

  stopMonitor(YES);

  napi_value name;
  if (napi_create_string_utf8(env, "orin-fn-key", NAPI_AUTO_LENGTH, &name) != napi_ok) return NULL;
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, args[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs, &tsfn) != napi_ok) {
    napi_throw_error(env, NULL, "Could not create Fn key callback.");
    return NULL;
  }
  napi_unref_threadsafe_function(env, tsfn);

  OrinFnMonitor *monitor = [[OrinFnMonitor alloc] init];
  monitor.tsfn = tsfn;
  monitor.env = env;
  gMonitor = monitor;
  napi_add_env_cleanup_hook(env, cleanupHook, NULL);

  __weak OrinFnMonitor *weakMonitor = monitor;
  NSEventMask mask = NSEventMaskFlagsChanged | NSEventMaskKeyDown;
  monitor.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent *(NSEvent *event) {
    OrinFnMonitor *current = weakMonitor;
    if (!current || current != gMonitor) return event;
    if (event.type == NSEventTypeFlagsChanged) {
      NSEventModifierFlags flags = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
      BOOL hasFn = (flags & NSEventModifierFlagFunction) != 0;
      BOOL hasOtherMod = (flags & kOtherModifiers) != 0;
      if (event.keyCode == kFnKeyCode) {
        if (hasFn && !hasOtherMod && !current.fnDown) {
          current.fnDown = YES;
          emitEvent(current, "down");
        } else if (!hasFn && current.fnDown) {
          current.fnDown = NO;
          emitEvent(current, "up");
        }
      } else if (current.fnDown && hasOtherMod) {
        current.fnDown = NO;
        emitEvent(current, "cancel");
      }
    } else if (event.type == NSEventTypeKeyDown && current.fnDown && event.keyCode != kFnKeyCode) {
      current.fnDown = NO;
      emitEvent(current, "cancel");
    }
    return event;
  }];

  monitor.resignObserver = [[NSNotificationCenter defaultCenter]
    addObserverForName:NSApplicationDidResignActiveNotification
                object:nil
                 queue:nil
            usingBlock:^(__unused NSNotification *note) {
              OrinFnMonitor *current = weakMonitor;
              if (!current || current != gMonitor || !current.fnDown) return;
              current.fnDown = NO;
              emitEvent(current, "up");
            }];

  if (!monitor.monitor) {
    stopMonitor(YES);
    napi_throw_error(env, NULL, "Could not install local Fn key monitor.");
    return NULL;
  }

  napi_value undef;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value stop(napi_env env, napi_callback_info info) {
  (void)info;
  stopMonitor(YES);
  napi_value undef;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
    { "start", NULL, start, NULL, NULL, NULL, napi_default, NULL },
    { "stop", NULL, stop, NULL, NULL, NULL, napi_default, NULL }
  };
  if (napi_define_properties(env, exports, 2, props) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(orin_fn, init)
