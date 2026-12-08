// AgentNotify.app —— 可点击的 macOS 通知。
// 发通知:  AgentNotify post '<json>'   json: {title, subtitle, body, sound, group, cmd:[argv...]}
// 点击通知时 macOS 会（必要时重新启动本 app）回调 didReceive，执行 cmd 打开对应窗口。
import Cocoa
import UserNotifications

func log(_ msg: String) {
    let path = NSHomeDirectory() + "/.agent-notify/notifier.log"
    let line = "\(Date()) \(msg)\n"
    if let h = FileHandle(forWritingAtPath: path) {
        h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile()
    } else {
        try? line.write(toFile: path, atomically: true, encoding: .utf8)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let center = UNUserNotificationCenter.current()

    func applicationWillFinishLaunching(_ notification: Notification) {
        center.delegate = self  // 必须在启动完成前设置，才能收到"点击启动"的回调
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if args.count >= 3 && args[1] == "post" {
            post(args[2])
        } else if args.count >= 2 && args[1] == "status" {
            // 输出权限状态: authorized / denied / notDetermined / provisional / alertsDisabled
            center.getNotificationSettings { s in
                print(Self.describe(s))
                exit(Self.usable(s) ? 0 : 3)
            }
        } else if args.count >= 2 && args[1] == "auth" {
            center.requestAuthorization(options: [.alert, .sound]) { ok, err in
                log("auth: \(ok) \(String(describing: err))")
                exit(ok ? 0 : 1)
            }
        } else {
            // 由点击通知启动：等待 didReceive，超时退出
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) { exit(0) }
        }
    }

    func post(_ json: String) {
        guard let data = json.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            FileHandle.standardError.write("invalid json\n".data(using: .utf8)!)
            exit(2)
        }
        // 只检查、不在这里请求权限：未授权时以退出码 3 告知调用方改用系统脚本通知
        center.getNotificationSettings { s in
            guard Self.usable(s) else {
                log("未获得通知权限(\(Self.describe(s)))，由调用方改用系统通知")
                exit(3)
            }
            let c = UNMutableNotificationContent()
            c.title = o["title"] as? String ?? ""
            c.subtitle = o["subtitle"] as? String ?? ""
            c.body = o["body"] as? String ?? ""
            if let g = o["group"] as? String { c.threadIdentifier = g }
            if let cmd = o["cmd"] as? [String] { c.userInfo = ["cmd": cmd] }
            let sound = o["sound"] as? String ?? ""
            let req = UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil)
            self.center.add(req) { err in
                if let err = err {
                    log("post 失败: \(err)")
                    exit(4)
                }
                DispatchQueue.main.async {
                    if !sound.isEmpty, let s = NSSound(named: NSSound.Name(sound)) {
                        s.play()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { exit(0) }
                    } else {
                        exit(0)
                    }
                }
            }
        }
    }

    static func usable(_ s: UNNotificationSettings) -> Bool {
        let ok = s.authorizationStatus == .authorized || s.authorizationStatus == .provisional
        return ok && s.alertSetting != .disabled
    }

    static func describe(_ s: UNNotificationSettings) -> String {
        switch s.authorizationStatus {
        case .notDetermined: return "notDetermined"
        case .denied: return "denied"
        case .provisional: return "provisional"
        case .authorized: return s.alertSetting == .disabled ? "alertsDisabled" : "authorized"
        default: return "unknown"
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let cmd = response.notification.request.content.userInfo["cmd"] as? [String], !cmd.isEmpty {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: cmd[0])
            p.arguments = Array(cmd.dropFirst())
            do { try p.run(); log("click -> \(cmd)") } catch { log("click 执行失败: \(error)") }
        }
        completionHandler()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { exit(0) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list])
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
