// Orchestaff's screen helper: sees one app's window and sends input to it, for electron/screen.js.
// Usage: orin-screen   reads one JSON request on stdin, prints one JSON reply, and exits.
// Requests: status, allow, look, activate, act. A failed request replies { "error": message }.
// It makes no decision about consent: electron/screen.js asks the user first. It does check, just before each input,
// that the input still goes to the window that the user approved.
import AppKit
import ApplicationServices
import Carbon

func reply(_ object: [String: Any]) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"error\":\"The reply was not valid.\"}".utf8)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  exit(0)
}
func fail(_ message: String) -> Never { reply(["error": message]) }

guard let request = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String: Any] else { fail("The request was not valid.") }
let own = Set((request["own"] as? [NSNumber] ?? []).map { $0.int32Value } + [getpid()])
func int(_ key: String, in object: [String: Any] = request) -> Int? { (object[key] as? NSNumber)?.intValue }
func number(_ key: String, in object: [String: Any]) -> Double? { (object[key] as? NSNumber)?.doubleValue }

// MARK: Windows

struct Window {
  let id: CGWindowID, pid: pid_t, layer: Int, frame: CGRect
}
// Front to back. The Window Server and the Dock keep clear windows over the whole screen that take no clicks.
// everywhere adds the windows that are not showing: on another desktop, behind a full-screen app, minimized, or closed but kept.
func windows(everywhere: Bool = false) -> [Window] {
  let list = CGWindowListCopyWindowInfo([everywhere ? .optionAll : .optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return list.compactMap { info in
    guard let id = info[kCGWindowNumber as String] as? CGWindowID, let pid = info[kCGWindowOwnerPID as String] as? pid_t,
      let bounds = info[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
      (info[kCGWindowAlpha as String] as? Double ?? 1) > 0, !["Window Server", "Dock"].contains(info[kCGWindowOwnerName as String] as? String ?? "") else { return nil }
    return Window(id: id, pid: pid, layer: info[kCGWindowLayer as String] as? Int ?? 0, frame: frame)
  }
}
// A full-screen browser draws its toolbar in a wide, low window of its own, which is not the window that people mean.
func normal(_ w: Window) -> Bool { w.layer == 0 && w.frame.width >= 120 && w.frame.height >= 120 && w.frame.width <= 6 * w.frame.height }
func describe(_ r: CGRect) -> [String: Any] { ["x": r.minX, "y": r.minY, "width": r.width, "height": r.height] }

// MARK: Accessibility

func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var result: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
}
func text(_ element: AXUIElement, _ name: String) -> String { (value(element, name) as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
  guard let found = value(parent, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
  return (found as! AXUIElement)
}
func frame(_ element: AXUIElement) -> CGRect? {
  guard let p = value(element, kAXPositionAttribute), let s = value(element, kAXSizeAttribute), CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
  var point = CGPoint.zero, size = CGSize.zero
  guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
  return CGRect(origin: point, size: size)
}
func near(_ a: CGRect, _ b: CGRect) -> Bool { abs(a.minX - b.minX) < 2 && abs(a.minY - b.minY) < 2 && abs(a.width - b.width) < 2 && abs(a.height - b.height) < 2 }
func application(_ pid: pid_t) -> AXUIElement {
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.5)
  return app
}
func accessible(_ window: Window) -> AXUIElement? {
  let app = application(window.pid)
  let all = (value(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []
  return all.first { frame($0).map { near($0, window.frame) } ?? false }
}

let roles = ["AXButton": "button", "AXLink": "link", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXPopUpButton": "popup", "AXMenuButton": "menu button", "AXMenuItem": "menu item",
  "AXTab": "tab", "AXSwitch": "switch", "AXTextField": "text field", "AXTextArea": "text area", "AXSearchField": "search field", "AXComboBox": "combo box", "AXSlider": "slider", "AXDisclosureTriangle": "disclosure"]
let unnamed = ["AXCloseButton": "Close", "AXMinimizeButton": "Minimize", "AXZoomButton": "Zoom", "AXFullScreenButton": "Full screen"]
func title(_ node: AXUIElement, _ kind: String, _ subrole: String) -> String {
  var name = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute].lazy.map { text(node, $0) }.first { !$0.isEmpty } ?? unnamed[subrole] ?? ""
  if name.isEmpty, let label = element(node, kAXTitleUIElementAttribute) { name = text(label, kAXValueAttribute) }
  if name.isEmpty, kind == "AXLink", let child = (value(node, kAXChildrenAttribute) as? [AXUIElement])?.first { name = text(child, kAXValueAttribute) }
  return String(name.prefix(80))
}
// Whether the control that the user approved is still at this point. The point can be on an icon or a text inside it.
func holds(_ name: String, at point: CGPoint, in pid: pid_t) -> Bool {
  var found: AXUIElement?
  guard AXUIElementCopyElementAtPosition(application(pid), Float(point.x), Float(point.y), &found) == .success else { return false }
  for _ in 0..<6 {
    guard let node = found else { return false }
    let kind = text(node, kAXRoleAttribute)
    if roles[kind] != nil { return title(node, kind, text(node, kAXSubroleAttribute)) == name }
    found = element(node, kAXParentAttribute)
  }
  return false
}
// Names of the controls, never the text inside a field: a field can hold a password or a private message.
// page tells whether the window lists a web page.
func scan(_ window: Window) -> (found: [[String: Any]], page: Bool) {
  guard let root = accessible(window) else { return ([], false) }
  var queue = [(root, [Int](), false)], next = 0, found: [[String: Any]] = [], page = false
  let deadline = Date().addingTimeInterval(2.5)
  while next < queue.count, next < 4000, found.count < 150, Date() < deadline {
    let (node, ancestors, heading) = queue[next]; next += 1
    let kind = text(node, kAXRoleAttribute)
    if kind == "AXWebArea" { page = true }
    if let role = roles[kind], let box = frame(node), box.width > 1, box.height > 1, window.frame.contains(CGPoint(x: box.midX, y: box.midY)) {
      let subrole = text(node, kAXSubroleAttribute)
      let name = title(node, kind, subrole)
      if !name.isEmpty || kind.hasPrefix("AXText") {
        var control: [String: Any] = ["role": subrole == kAXSecureTextFieldSubrole ? "password field" : role, "name": name, "x": box.midX, "y": box.midY]
        if kind == "AXLink" {
          control["ancestors"] = ancestors
          control["heading"] = heading
        }
        found.append(control)
      }
    }
    // Local indices only. Related links share a prefix without exposing URLs or surrounding text.
    let children = (value(node, kAXVisibleChildrenAttribute) ?? value(node, kAXChildrenAttribute)) as? [AXUIElement] ?? []
    let path = Array(ancestors.suffix(31)) + [next]
    for child in children.prefix(max(0, 4000 - queue.count)) { queue.append((child, path, heading || kind == "AXHeading")) }
  }
  return (found, page)
}
// Whether the app is a Chromium browser or an Electron app: both carry a helper app that draws the pages.
func chromium(_ pid: pid_t) -> Bool {
  guard let bundle = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return false }
  let frameworks = bundle.appendingPathComponent("Contents/Frameworks")
  func names(_ folder: URL) -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] }
  let inside = names(frameworks)
  return (inside + inside.filter { $0.hasSuffix(" Framework.framework") }.flatMap { names(frameworks.appendingPathComponent("\($0)/Versions/Current/Helpers")) }).contains { $0.hasSuffix("Helper (Renderer).app") }
}
// Chromium lists the controls of a page only after something reads the role of the application, and it needs a moment then.
func controls(of window: Window) -> [[String: Any]] {
  guard chromium(window.pid) else { return scan(window).found }
  _ = value(application(window.pid), kAXRoleAttribute)
  var last = scan(window)
  if last.page { return last.found }
  let deadline = Date().addingTimeInterval(3)
  while Date() < deadline {
    settle(0.25)
    let now = scan(window)
    if now.page, now.found.count == last.found.count { return now.found }
    last = now
  }
  return last.found
}

// MARK: Picture

// The newest SDKs hide this function, but macOS 12 has no replacement for it, so it is looked up when it is needed.
typealias ImageFromArray = @convention(c) (CGRect, CFArray, UInt32) -> Unmanaged<CGImage>?
func picture(of ids: [CGWindowID], in area: CGRect, maxWidth: Int) -> (Data, Int, Int)? {
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImageFromArray") else { return nil }
  var pointers: [UnsafeRawPointer?] = ids.map { UnsafeRawPointer(bitPattern: UInt($0)) }
  guard let list = CFArrayCreate(nil, &pointers, pointers.count, nil),
    let image = unsafeBitCast(symbol, to: ImageFromArray.self)(area, list, CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue() else { return nil }
  let scale = min(1, Double(maxWidth) / Double(area.width), Double(maxWidth) / Double(area.height))
  let width = max(1, Int(area.width * scale)), height = max(1, Int(area.height * scale))
  guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
  context.interpolationQuality = .high
  context.setFillColor(CGColor(gray: 0.5, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  guard let small = context.makeImage(), let data = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: 0.75]) else { return nil }
  return (data, width, height)
}

// MARK: Input

// Keys that the person presses. Input from this helper enters after the hardware, so it does not count.
func strokes() -> UInt32 { CGEventSource.counterForEventType(.hidSystemState, eventType: .keyDown) }
func send(_ event: CGEvent?) { event?.post(tap: .cgSessionEventTap) }
// A new mouse event takes the modifier keys of the last shortcut, and a click with Cmd does something else in most apps.
func sendMouse(_ event: CGEvent?) { event?.flags = []; send(event) }
func settle(_ seconds: Double) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

// Stops unless the approved window is still in front, in the same place, and the person has not taken over.
func guardTarget(_ pid: pid_t, _ id: CGWindowID, _ area: CGRect, _ start: UInt32, at point: CGPoint? = nil) {
  if strokes() != start { fail("Stopped: you pressed a key.") }
  if own.contains(pid) { fail("Orchestaff cannot control itself.") }
  if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { fail("Another app came to the front.") }
  let all = windows()
  guard let front = all.first(where: { $0.pid == pid && normal($0) }), let target = all.first(where: { $0.id == id }), near(target.frame, area) else { fail("The window changed.") }
  // The suggestions of an address bar are a window in front of the browser, and the keyboard stays in the browser.
  // A dialog takes the keyboard, so keys stop there. A click always needs its own window in front.
  if front.id != id {
    guard point == nil, let focus = element(application(pid), kAXFocusedWindowAttribute).flatMap(frame), near(focus, area) else { fail("The window changed.") }
  }
  if let point = point {
    guard area.contains(point), let top = all.first(where: { $0.frame.contains(point) }), top.pid == pid else { fail("Another window covers the target.") }
  }
}

let named: [String: CGKeyCode] = ["enter": 36, "return": 36, "tab": 48, "space": 49, "escape": 53, "backspace": 51, "delete": 117, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121]
let modifiers: [String: (CGKeyCode, CGEventFlags)] = ["cmd": (55, .maskCommand), "shift": (56, .maskShift), "alt": (58, .maskAlternate), "ctrl": (59, .maskControl)]
// The key that makes this character on the user's own keyboard layout.
func keyCode(for character: String) -> CGKeyCode? {
  guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(), let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
  let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
  return data.withUnsafeBytes { bytes -> CGKeyCode? in
    guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
    for code in CGKeyCode(0)..<CGKeyCode(51) {
      var dead: UInt32 = 0, length = 0, chars = [UniChar](repeating: 0, count: 4)
      UCKeyTranslate(layout, code, UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &length, &chars)
      if length == 1, String(utf16CodeUnits: chars, count: 1).lowercased() == character { return code }
    }
    return nil
  }
}
// Modifiers go down and up like real keys. Without the last key up, macOS keeps them held for a second or more.
func press(_ code: CGKeyCode, holding held: [(CGKeyCode, CGEventFlags)] = []) {
  func key(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags) {
    let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
    event?.flags = flags
    send(event)
    usleep(8000)
  }
  var flags = CGEventFlags()
  for (modifier, flag) in held { flags.insert(flag); key(modifier, true, flags) }
  key(code, true, flags)
  key(code, false, flags)
  for (modifier, flag) in held.reversed() { flags.remove(flag); key(modifier, false, flags) }
}

switch request["do"] as? String ?? "" {
case "status":
  reply(["accessibility": AXIsProcessTrusted(), "capture": CGPreflightScreenCaptureAccess()])

case "allow":
  // Each call shows the macOS prompt one time and adds Orchestaff to the list in System Settings.
  if !AXIsProcessTrusted() { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
  if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
  reply(["accessibility": AXIsProcessTrusted(), "capture": CGPreflightScreenCaptureAccess()])

case "find":
  // A named app is also found when its window is not showing (away). The caller shows it after the user approved the look.
  let wanted = (request["app"] as? String ?? "").lowercased()
  func matches(_ app: NSRunningApplication) -> Bool {
    app.activationPolicy == .regular && !own.contains(app.processIdentifier) && (wanted.isEmpty || app.localizedName?.lowercased() == wanted || app.bundleIdentifier?.lowercased() == wanted)
  }
  for away in wanted.isEmpty ? [false] : [false, true] {
    for window in windows(everywhere: away) where normal(window) {
      guard let app = NSRunningApplication(processIdentifier: window.pid), matches(app) else { continue }
      reply(["pid": window.pid, "window": window.id, "frame": describe(window.frame), "name": app.localizedName ?? "", "bundle": app.bundleIdentifier ?? "", "away": away])
    }
  }
  if wanted.isEmpty { fail("No app window shows behind Orchestaff. Name the app.") }
  fail(NSWorkspace.shared.runningApplications.contains(where: matches) ? "That app is open, but it has no window. Set open to true." : "That app is not open. Set open to true to start it.")

case "look":
  guard let pid = int("pid").map({ pid_t($0) }), let id = int("window"), !own.contains(pid) else { fail("The request was not valid.") }
  let all = windows()
  guard let window = all.first(where: { $0.id == CGWindowID(id) && $0.pid == pid }) else { fail("The window closed.") }
  var out: [String: Any] = ["frame": describe(window.frame), "controls": AXIsProcessTrusted() ? controls(of: window) : []]
  if request["image"] as? Bool != false, CGPreflightScreenCaptureAccess() {
    // The app's own windows only: its menus and sheets show, and another app's window in front does not.
    let ids = all.filter { $0.pid == pid && $0.frame.intersects(window.frame) }.map { $0.id }
    if let (data, width, height) = picture(of: ids, in: window.frame, maxWidth: int("maxWidth") ?? 1280) {
      out["image"] = data.base64EncodedString(); out["width"] = width; out["height"] = height
    }
  }
  reply(out)

case "activate":
  guard let pid = int("pid").map({ pid_t($0) }), let id = int("window"), !own.contains(pid), let app = NSRunningApplication(processIdentifier: pid) else { fail("The app closed.") }
  app.activate(options: [.activateIgnoringOtherApps])
  if let window = windows().first(where: { $0.id == CGWindowID(id) }), let target = accessible(window) { AXUIElementPerformAction(target, kAXRaiseAction as CFString) }
  let deadline = Date().addingTimeInterval(2)
  while NSWorkspace.shared.frontmostApplication?.processIdentifier != pid, Date() < deadline { settle(0.05) }
  settle(0.15)
  reply(["strokes": strokes()])

case "act":
  guard AXIsProcessTrusted() else { fail("macOS does not allow Orchestaff to control the screen yet. Allow it in Settings → General → Screen control.") }
  guard let pid = int("pid").map({ pid_t($0) }), let id = int("window").map({ CGWindowID($0) }), let start = int("strokes").map({ UInt32(truncatingIfNeeded: $0) }),
    let box = request["frame"] as? NSDictionary, let step = request["step"] as? [String: Any] else { fail("The request was not valid.") }
  let edges = box as? [String: Any] ?? [:]
  let area = CGRect(x: number("x", in: edges) ?? 0, y: number("y", in: edges) ?? 0, width: number("width", in: edges) ?? 0, height: number("height", in: edges) ?? 0)
  let point = number("x", in: step).flatMap { x in number("y", in: step).map { CGPoint(x: x, y: $0) } }
  settle(0.01)
  guardTarget(pid, id, area, start, at: point)
  switch step["action"] as? String ?? "" {
  case "click":
    guard let point = point else { fail("The click has no position.") }
    let right = step["button"] as? String == "right"
    sendMouse(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
    settle(0.06)
    guardTarget(pid, id, area, start, at: point)
    if let name = step["name"] as? String {
      // Chromium answers the first question about a point after a scroll with what was there before.
      var there = holds(name, at: point, in: pid), tries = 0
      while !there, tries < 5 { settle(0.1); there = holds(name, at: point, in: pid); tries += 1 }
      if !there { fail("The control is not there any more.") }
      guardTarget(pid, id, area, start, at: point)
    }
    for count in 1...max(1, min(2, int("count", in: step) ?? 1)) {
      for type in right ? [CGEventType.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
        let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: right ? .right : .left)
        event?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
        sendMouse(event)
        usleep(15000)
      }
    }
  case "scroll":
    guard let point = point else { fail("The scroll has no position.") }
    sendMouse(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
    settle(0.06)
    guardTarget(pid, id, area, start, at: point)
    sendMouse(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(-(int("amount", in: step) ?? 0)), wheel2: 0, wheel3: 0))
  case "type", "press":
    // Keys go to the window with the focus, which can be a small dialog on top of the approved window.
    if let focus = element(application(pid), kAXFocusedWindowAttribute).flatMap(frame), !near(focus, area) { fail("The window changed.") }
    // macOS turns this on while a password field has the keyboard, in every app.
    if IsSecureEventInputEnabled() { fail("A password field has the keyboard. Type passwords yourself.") }
    if let focus = element(application(pid), kAXFocusedUIElementAttribute), text(focus, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { fail("A password field has the keyboard. Type passwords yourself.") }
    if let keys = step["keys"] as? [String] {
      guard let last = keys.last, let code = named[last] ?? keyCode(for: last) else { fail("This keyboard has no such key.") }
      press(code, holding: keys.dropLast().compactMap { modifiers[$0] })
    } else {
      for character in step["text"] as? String ?? "" {
        guardTarget(pid, id, area, start)
        if character == "\n" { press(36) } else if character == "\t" { press(48) } else {
          let units = Array(String(character).utf16)
          for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            event?.flags = []
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            send(event)
          }
          usleep(4000)
        }
      }
    }
  default: fail("The action is unknown.")
  }
  settle(0.12)
  reply(["ok": true])

default: fail("The request is unknown.")
}
