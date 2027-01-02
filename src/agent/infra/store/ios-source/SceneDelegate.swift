import UIKit
import Capacitor
import WebKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    var window: UIWindow?
    private let entry = URL(string: "https://www.mycellios.com/agent/app")!
    private let privacyPolicy = "https://www.mycellios.com/privacy"
    private let accountDeletion = URL(string: "https://www.mycellios.com/agent/app?delete-account=1")!
    private let deletionShortcut = "com.mycellios.store.accountDeletion"
    private var openDeletion = false
    private weak var local: WKWebView?
    private var remote: WKWebView?
    private var deadline: DispatchWorkItem?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        openDeletion = connectionOptions.shortcutItem?.type == deletionShortcut
        let spanish = Locale.preferredLanguages.first?.hasPrefix("es") == true
        UIApplication.shared.shortcutItems = [UIApplicationShortcutItem(
            type: deletionShortcut, localizedTitle: spanish ? "Eliminar cuenta" : "Delete account",
            localizedSubtitle: nil, icon: UIApplicationShortcutIcon(systemImageName: "person.crop.circle.badge.minus"), userInfo: nil)]

        // Capacitor owns only the bundled page. Keep the hosted app outside its view hierarchy.
        let container = UIViewController()
        let shell = CAPBridgeViewController()
        container.addChild(shell)
        shell.loadViewIfNeeded()
        local = shell.webView
        local?.configuration.userContentController.add(self, name: "connect")
        attach(shell.view, to: container.view)
        shell.didMove(toParent: container)

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = container
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    // The shortcut only navigates to Profile. Confirmation and proof stay in Agent.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard shortcutItem.type == deletionShortcut else { completionHandler(false); return }
        if let remote {
            remote.load(URLRequest(url: accountDeletion))
        } else {
            openDeletion = true
            local?.evaluateJavaScript("document.querySelector('button').click()")
        }
        completionHandler(true)
    }

    private func attach(_ view: UIView, to parent: UIView) {
        view.frame = parent.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        parent.addSubview(view)
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        local?.configuration.userContentController.removeScriptMessageHandler(forName: "connect")
        discardRemote()
        window = nil
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let local, message.webView === local, message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, url.scheme == "capacitor", url.host == "shell.mycellios.invalid",
              remote == nil, let parent = local.superview else { return }

        // A fresh configuration has no Capacitor scripts, message handlers or URL scheme handlers.
        let configuration = WKWebViewConfiguration()
        // Presentation flag only. No message handler, credentials or native capabilities.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "Object.defineProperty(window, '__mycelliosStore', {value: true})",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.websiteDataStore = .default()
        configuration.suppressesIncrementalRendering = false
        let webView = WKWebView(frame: .zero, configuration: configuration)
        remote = webView
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isHidden = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        attach(webView, to: parent)

        let timeout = DispatchWorkItem { [weak self, weak webView] in
            guard let webView, webView.isHidden else { return }
            self?.fail(webView)
        }
        deadline = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: timeout)
        webView.load(URLRequest(url: openDeletion ? accountDeletion : entry))
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    private func trusted(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme?.lowercased() == "https" && url.host?.lowercased() == entry.host
            && (url.port == nil || url.port == 443) && url.user == nil && url.password == nil
    }

    // Turnstile may load in a child frame during email sign-in, never as the app.
    private func challenge(_ url: URL?, main: Bool) -> Bool {
        guard !main, let url else { return false }
        return url.scheme == "https" && url.host == "challenges.cloudflare.com"
            && (url.port == nil || url.port == 443) && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
           let url = action.request.url,
           [privacyPolicy, "https://www.mycellios.com/terms"].contains(url.absoluteString) {
            decisionHandler(.cancel)
            UIApplication.shared.open(url)
            return
        }
        guard let frame = action.targetFrame,
              trusted(action.request.url) || challenge(action.request.url, main: frame.isMainFrame), !action.shouldPerformDownload else {
            decisionHandler(.cancel)
            if action.targetFrame?.isMainFrame == true && webView.isHidden { fail(webView) }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard trusted(response.response.url) || challenge(response.response.url, main: response.isForMainFrame), response.canShowMIMEType,
              let http = response.response as? HTTPURLResponse, (200..<400).contains(http.statusCode) else {
            decisionHandler(.cancel)
            if response.isForMainFrame { fail(webView) }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === remote else { return }
        webView.isHidden = true
        local?.isHidden = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === remote, trusted(webView.url) else { return }
        // Older hosted clients still expose checkout. Keep the local page until
        // the loaded client confirms it has applied the store presentation.
        // The exact OAuth consent document is a separate first-party login bundle.
        // Recheck the current origin in case navigation changed after didFinish.
        let canShow = "location.origin === 'https://www.mycellios.com' && (location.pathname === '/oauth/consent' || document.documentElement.dataset.storePurchases === 'hidden')"
        webView.evaluateJavaScript(canShow) {
            [weak self, weak webView] result, _ in
            guard let self, let webView, self.remote === webView, !webView.isLoading else { return }
            guard result as? Bool == true else {
                self.fail(webView, incompatible: true)
                return
            }
            self.deadline?.cancel()
            self.deadline = nil
            self.local?.isHidden = true
            webView.isHidden = false
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { fail(webView) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { fail(webView) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail(webView)
    }

    private func fail(_ webView: WKWebView, incompatible: Bool = false) {
        guard webView === remote else { return }
        discardRemote()
        local?.isHidden = false
        local?.evaluateJavaScript(incompatible ? "window.showConnectionError(true)" : "window.showConnectionError()")
    }

    private func discardRemote() {
        deadline?.cancel()
        deadline = nil
        remote?.uiDelegate = nil
        remote?.navigationDelegate = nil
        remote?.stopLoading()
        remote?.removeFromSuperview()
        remote = nil
    }
}
