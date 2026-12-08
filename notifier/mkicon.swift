import Cocoa
let dir = CommandLine.arguments[1]
let set = NSTemporaryDirectory() + "AppIcon.iconset"
try? FileManager.default.removeItem(atPath: set)
try! FileManager.default.createDirectory(atPath: set, withIntermediateDirectories: true)
for s in [16, 32, 64, 128, 256, 512, 1024] {
  let img = NSImage(size: NSSize(width: s, height: s))
  img.lockFocus()
  let r = NSRect(x: 0, y: 0, width: s, height: s).insetBy(dx: CGFloat(s) * 0.08, dy: CGFloat(s) * 0.08)
  NSColor(calibratedRed: 0.36, green: 0.42, blue: 0.95, alpha: 1).setFill()
  NSBezierPath(roundedRect: r, xRadius: r.width * 0.22, yRadius: r.width * 0.22).fill()
  let cfg = NSImage.SymbolConfiguration(pointSize: CGFloat(s) * 0.5, weight: .semibold)
  if let sym = NSImage(systemSymbolName: "bell.badge.fill", accessibilityDescription: nil)?.withSymbolConfiguration(cfg) {
    let tinted = NSImage(size: sym.size); tinted.lockFocus(); sym.draw(at: .zero, from: .zero, operation: .sourceOver, fraction: 1)
    NSColor.white.set(); NSRect(origin: .zero, size: sym.size).fill(using: .sourceAtop); tinted.unlockFocus()
    tinted.draw(in: NSRect(x: (CGFloat(s) - sym.size.width) / 2, y: (CGFloat(s) - sym.size.height) / 2, width: sym.size.width, height: sym.size.height))
  }
  img.unlockFocus()
  let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
  let png = rep.representation(using: .png, properties: [:])!
  let names = s == 1024 ? ["icon_512x512@2x"] : ["icon_\(s)x\(s)"] + (s >= 32 ? ["icon_\(s/2)x\(s/2)@2x"] : [])
  for n in names { try! png.write(to: URL(fileURLWithPath: "\(set)/\(n).png")) }
}
let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
p.arguments = ["-c", "icns", set, "-o", "\(dir)/AppIcon.icns"]; try! p.run(); p.waitUntilExit()
