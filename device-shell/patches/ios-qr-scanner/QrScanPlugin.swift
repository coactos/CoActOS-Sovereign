import AVFoundation
import Capacitor
import UIKit

/**
 * Reading a QR code on iOS, with AVFoundation instead of the WebView.
 *
 * The WebView's own camera (`getUserMedia`) cannot carry a multi-code exchange on iOS.
 * In WKWebView — not in Safari — the capture starts, delivers a frame or two, and then
 * fails: the track goes muted and the preview freezes on its last frame (WebKit bug
 * 275527: "We only reproduced in iOS WKWebview", the track "is in muted state"). Worse,
 * the failure sticks for the rest of the launch: a fresh stream, a page reload and a
 * reinstall do not clear it — only a relaunch, a device restart or an iOS update does
 * (WebKit bug 252465, `A MediaStreamTrack ended due to a capture failure`, reported on
 * iOS 18.0.x; WebKit 284232 fixed the GPU process failing to resolve the app bundle id
 * for the camera permission check). `gruhn/vue-qrcode-reader#298` reached the same wall
 * and closed it as "no known fix available". That is exactly a multi-code exchange stuck
 * at "1 of N": the first fresh stream delivers a frame, and nothing after it ever does.
 *
 * Android's WebView has no such problem, so only iOS takes this path: `qr-scanner.tsx`
 * keeps `getUserMedia` + jsQR everywhere else. Here the camera runs in the app's own
 * process — a full-screen preview (the phone is held at the other phone's screen, so the
 * whole screen is the viewfinder), `AVCaptureMetadataOutput` reading QR codes several
 * times a second, and every read reported to JS as a `scan` event. JS decides what is
 * news (it deduplicates, as it does for the WebView feed) and drives the one line of
 * text on the overlay through `setMessage`, so the ceremony's "Captured 1 of 3" stays in
 * sight while the camera is up.
 *
 * Registered by the app's own bridge view controller (`SceneDelegate.swift`): this class
 * is compiled into the App target, which `cap sync`'s generated `packageClassList`
 * (built from the plugin sources it finds in `node_modules`) can never name.
 */
@objc(QrScanPlugin)
public class QrScanPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QrScanPlugin"
    public let jsName = "QrScan"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMessage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private var scanner: QrScanViewController?

    /**
     * Open the scanner over everything. `message` is the line shown while it looks.
     * Rejects with `not_allowed` when the camera has been refused and `unavailable` when
     * there is no camera to open, so JS can say which — the same split as the browser's
     * `NotAllowedError` / `NotFoundError`.
     */
    @objc func start(_ call: CAPPluginCall) {
        let message = call.getString("message") ?? QrScanViewController.defaultMessage
        DispatchQueue.main.async { [weak self] in
            guard let self else {
                call.reject("The scanner is no longer available.", "unavailable")
                return
            }
            if self.scanner != nil { call.resolve(); return }
            self.authorize { granted in
                guard granted else {
                    call.reject("CoActOS is not allowed to use the camera.", "not_allowed")
                    return
                }
                guard let presenter = self.bridge?.viewController else {
                    call.reject("The scanner has nowhere to show.", "unavailable")
                    return
                }
                guard let scanner = QrScanViewController.make(message: message) else {
                    call.reject("This device has no camera CoActOS can use.", "unavailable")
                    return
                }
                scanner.onScan = { [weak self] text in
                    self?.notifyListeners("scan", data: ["text": text])
                }
                scanner.onCancel = { [weak self] in
                    self?.takeDown(tellJs: true)
                }
                self.scanner = scanner
                presenter.present(scanner, animated: true) { call.resolve() }
            }
        }
    }

    /** The line of text on the overlay: what to point at, or how many codes are in. */
    @objc func setMessage(_ call: CAPPluginCall) {
        let message = call.getString("message") ?? ""
        DispatchQueue.main.async { [weak self] in
            self?.scanner?.setMessage(message)
            call.resolve()
        }
    }

    /** Take the overlay down: the codes are in, or the person left the step. */
    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.takeDown(tellJs: false)
            call.resolve()
        }
    }

    /** Ask for the camera if it has never been asked; the answer arrives on the main queue. */
    private func authorize(_ done: @escaping (Bool) -> Void) {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            done(true)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async { done(granted) }
            }
        default:
            done(false)
        }
    }

    /** Dismiss the overlay; a cancel is the person's own doing, so JS is told about it. */
    private func takeDown(tellJs: Bool) {
        guard let scanner else { return }
        self.scanner = nil
        scanner.dismiss(animated: true)
        if tellJs { notifyListeners("cancel", data: [:]) }
    }
}

/**
 * The overlay: a full-screen live preview, one line of text, and Cancel.
 *
 * One `AVCaptureSession` for the overlay's life. It stops when the app leaves the
 * foreground (the system takes the camera back) and starts again on return, and a runtime
 * error or an interruption is answered by starting it again — an interrupted session does
 * not restart by itself.
 */
final class QrScanViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    static let defaultMessage = "Point the camera at the QR code…"

    var onScan: ((String) -> Void)?
    var onCancel: (() -> Void)?

    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "org.coactos.sovereign.qrscan.session")
    private var preview: AVCaptureVideoPreviewLayer?
    private let messageLabel = UILabel()
    private var observers: [NSObjectProtocol] = []

    private init(message: String) {
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
        messageLabel.text = message
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /** A scanner ready to run, or nil when this device has no camera to read with. */
    static func make(message: String) -> QrScanViewController? {
        let scanner = QrScanViewController(message: message)
        return scanner.configure() ? scanner : nil
    }

    /** Build the capture graph once: back camera in, QR metadata out. */
    private func configure() -> Bool {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device) else { return false }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        session.sessionPreset = .high
        guard session.canAddInput(input) else { return false }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return false }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
        output.metadataObjectTypes = [.qr]
        return true
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        preview = layer
        buildControls()
        observe()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
        orientPreview()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        startSession()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopSession()
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    /** The one line of text JS wants on screen (the ceremony's progress, if any). */
    func setMessage(_ text: String) {
        messageLabel.text = text
    }

    // MARK: - Capture

    private func startSession() {
        sessionQueue.async { [session] in
            guard !session.isRunning else { return }
            session.startRunning()
        }
    }

    private func stopSession() {
        sessionQueue.async { [session] in
            guard session.isRunning else { return }
            session.stopRunning()
        }
    }

    private func observe() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.stopSession() })
        observers.append(center.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            // Only if the overlay is still up and nothing is presented over it.
            guard let self, self.viewIfLoaded?.window != nil, self.presentedViewController == nil else { return }
            self.startSession()
        })
        observers.append(center.addObserver(
            forName: .AVCaptureSessionRuntimeError, object: session, queue: .main
        ) { [weak self] _ in self?.startSession() })
        observers.append(center.addObserver(
            forName: .AVCaptureSessionInterruptionEnded, object: session, queue: .main
        ) { [weak self] _ in self?.startSession() })
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput,
                        didOutput metadataObjects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        for object in metadataObjects {
            guard let code = object as? AVMetadataMachineReadableCodeObject,
                  code.type == .qr,
                  let text = code.stringValue,
                  !text.isEmpty else { continue }
            onScan?(text)
        }
    }

    // MARK: - Chrome

    private func buildControls() {
        let panel = UIView()
        panel.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        panel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(panel)

        messageLabel.textColor = .white
        messageLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        messageLabel.textAlignment = .center
        messageLabel.numberOfLines = 0
        messageLabel.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(messageLabel)

        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.setTitleColor(.white, for: .normal)
        cancel.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        cancel.backgroundColor = UIColor.white.withAlphaComponent(0.2)
        cancel.layer.cornerRadius = 22
        cancel.accessibilityLabel = "Cancel scanning"
        cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        cancel.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(cancel)

        NSLayoutConstraint.activate([
            panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            panel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            messageLabel.topAnchor.constraint(equalTo: panel.topAnchor, constant: 16),
            messageLabel.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 24),
            messageLabel.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -24),
            cancel.topAnchor.constraint(equalTo: messageLabel.bottomAnchor, constant: 14),
            cancel.centerXAnchor.constraint(equalTo: panel.centerXAnchor),
            cancel.widthAnchor.constraint(equalToConstant: 140),
            cancel.heightAnchor.constraint(equalToConstant: 44),
            cancel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16)
        ])
    }

    @objc private func cancelTapped() {
        onCancel?()
    }

    /**
     * Keep the preview upright when the interface is in landscape. QR detection does not
     * care about orientation; this is only so the picture does not read sideways.
     */
    private func orientPreview() {
        guard let connection = preview?.connection else { return }
        let orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
        if #available(iOS 17.0, *) {
            let angle: CGFloat
            switch orientation {
            case .landscapeLeft: angle = 0
            case .landscapeRight: angle = 180
            case .portraitUpsideDown: angle = 270
            default: angle = 90
            }
            if connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
        } else if connection.isVideoOrientationSupported {
            switch orientation {
            case .landscapeLeft: connection.videoOrientation = .landscapeRight
            case .landscapeRight: connection.videoOrientation = .landscapeLeft
            case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
            default: connection.videoOrientation = .portrait
            }
        }
    }
}

