import UIKit
import Capacitor
import Photos

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // 隐私口径：本机数据（草稿 / 偏好 / 缩略图缓存）不进 iCloud / iTunes 备份。
        // Android 侧对应 AndroidManifest 的 android:allowBackup="false"。
        let fm = FileManager.default
        for dir in [FileManager.SearchPathDirectory.documentDirectory,
                    FileManager.SearchPathDirectory.libraryDirectory] {
            guard let url = fm.urls(for: dir, in: .userDomainMask).first else { continue }
            var resource = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? resource.setResourceValues(values)
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

// 一键存相册：写入 Photos 后仍可走系统分享兜底（见 js/native.js 的 saveToAlbum）。
@objc(QfsAlbumPlugin)
public class QfsAlbumPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QfsAlbumPlugin"
    public let jsName = "QfsAlbum"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]

    @objc func save(_ call: CAPPluginCall) {
        // 优先接收图片字节，兼容旧的 file:// URI 传法
        var imageData: Data?
        if let base64 = call.getString("data"), let decoded = Data(base64Encoded: base64) {
            imageData = decoded
        } else if let uriText = call.getString("uri"),
                  let url = URL(string: uriText),
                  let loaded = try? Data(contentsOf: url) {
            imageData = loaded
        }
        guard let data = imageData, let image = UIImage(data: data) else {
            call.reject("导出文件不可读")
            return
        }
        guard let access = (Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") as? String),
              !access.isEmpty else {
            call.reject("缺少相册写入权限说明")
            return
        }
        PHPhotoLibrary.shared().performChanges({
            PHAssetChangeRequest.creationRequestForAsset(from: image)
        }) { saved, error in
            if saved {
                call.resolve()
            } else {
                call.reject(error?.localizedDescription ?? "保存到相册失败")
            }
        }
    }
}
