import UIKit

/**
 * Keeps keys out of the phone's own backups (iCloud, and a computer's): marks the files in
 * scripts/backup-exclusions.mjs, whose names patch-ios-scanner.mjs fills in below. A mark
 * belongs to a file and is lost when the file is replaced, so it is set at launch, whenever
 * something appears in the data folder, and when the app is left.
 *
 * It also covers the screen when the app is left: iOS keeps a picture of it for the app
 * switcher, and the 24 words must not be in that.
 */
enum BackupExclusions {
    private static let agentData: [String] = [/*AGENT_DATA*/]
    private static let library: [String] = [/*IOS_LIBRARY*/]
    private static var watcher: DispatchSourceFileSystemObject?
    private static var covers: [UIView] = []

    private static func folder(_ kind: FileManager.SearchPathDirectory) -> URL {
        FileManager.default.urls(for: kind, in: .userDomainMask)[0]
    }

    static func start() {
        guard watcher == nil else { return }
        let home = folder(.documentDirectory).appendingPathComponent("p2pts", isDirectory: true)
        try? FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        mark()

        let fd = open(home.path, O_EVTONLY)
        if fd >= 0 {
            let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: .global(qos: .utility))
            source.setEventHandler { mark() }
            source.setCancelHandler { close(fd) }
            source.resume()
            watcher = source
        }
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            mark()
            cover()
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            covers.forEach { $0.removeFromSuperview() }
            covers = []
        }
    }

    private static func mark() {
        let urls = agentData.map { folder(.documentDirectory).appendingPathComponent("p2pts/" + $0) }
            + library.map { folder(.libraryDirectory).appendingPathComponent($0) }
        for var url in urls where FileManager.default.fileExists(atPath: url.path) {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            do { try url.setResourceValues(values) } catch {
                NSLog("[coactos] could not keep %@ out of backups: %@", url.lastPathComponent, error.localizedDescription)
            }
        }
    }

    private static func cover() {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows {
                let view = UIView(frame: window.bounds)
                view.backgroundColor = .systemBackground
                view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                window.addSubview(view)
                covers.append(view)
            }
        }
    }
}
